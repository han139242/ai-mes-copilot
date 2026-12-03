"""Read-only, per-primary-key three-way drift check for the native MySQL cutover."""
import argparse
import gzip
import hashlib
import json
import os
import re
from contextlib import closing
from datetime import datetime
from pathlib import Path

import pymysql
DB='mes_lamp_stage2_20261108'


def quote(s):
    if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*',s):raise ValueError("Unsupported identifier")
    return '`'+s+'`'


def connect(port, prefix):
    return pymysql.connect(host='127.0.0.1',port=port,user=os.environ[prefix+'_USER'],password=os.environ[prefix+'_PASSWORD'],database=DB,charset='utf8mb4',autocommit=True,connect_timeout=4,read_timeout=90,init_command="SET time_zone='+00:00'")

def read_state(port, prefix, uuid):
    with closing(connect(port,prefix)) as db, db.cursor() as c:
        c.execute('SELECT @@server_uuid')
        if c.fetchone()[0]!=uuid:raise RuntimeError('Unexpected source endpoint')
        c.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        c.execute('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
        output,_,_=inspect_state(c)
        db.rollback()
        return output

def inspect_state(c, lock=False):
        c.execute("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=DATABASE() ORDER BY table_name,ordinal_position")
        columns={}
        for name,column in c.fetchall():columns.setdefault(name,[]).append(column)
        c.execute("SELECT table_name,column_name FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND constraint_name='PRIMARY' ORDER BY table_name,ordinal_position")
        keys={}
        for name,column in c.fetchall(): keys.setdefault(name,[]).append(column)
        if set(columns)!=set(keys):raise RuntimeError('All cutover tables need a stable primary key')
        output={}
        for name,cols in columns.items():
            table=quote(name)
            c.execute('SHOW CREATE TABLE '+table)
            ddl=re.sub(r' AUTO_INCREMENT=\d+','',c.fetchone()[1])
            rendered=','.join(map(quote,cols)); keycols=','.join(map(quote,keys[name]))
            c.execute(f'SELECT SHA2(CAST(JSON_ARRAY({keycols}) AS CHAR CHARACTER SET utf8mb4),256),SHA2(CAST(JSON_ARRAY({rendered}) AS CHAR CHARACTER SET utf8mb4),256) FROM {table}' + (' FORCE INDEX (PRIMARY) FOR UPDATE' if lock else ''))
            output[name]={'ddl':hashlib.sha256(ddl.encode()).hexdigest(),'rows':dict(c.fetchall())}
        return output,columns,keys


def counts(a,b,c):
    stats={'oldOnly':0,'candidateOnly':0,'sameChange':0,'conflict':0}
    for key in a.keys()|b.keys()|c.keys():
        orig,old,new=a.get(key),b.get(key),c.get(key)
        if orig==old and old==new:continue
        field='candidateOnly' if old==orig else 'oldOnly' if new==orig else 'sameChange' if new==old else 'conflict'
        stats[field]+=1
    return stats


def main():
    p=argparse.ArgumentParser();p.add_argument('mode',choices=['baseline','compare']);p.add_argument('--snapshot',required=True,type=Path);p.add_argument('--candidate-evidence',required=True,type=Path);p.add_argument('--report',type=Path);a=p.parse_args()
    ev=json.loads(a.candidate_evidence.read_text(encoding='utf-8-sig'));man=json.loads((a.snapshot/'manifest.json').read_text(encoding='utf-8-sig'))
    ledger=a.snapshot/'baseline-fingerprints.json.gz'
    if ev['snapshotFileSha256']!=man['sqlSha256']:raise RuntimeError('Manifest mismatch')
    candidate=read_state(3357,'NATIVE_APP',ev['newSource']['uuid'])
    if a.mode=='baseline':
        if ledger.exists():raise RuntimeError('The private baseline already exists')
        if len(candidate)!=man['tables'] or ev['restored']['source']['orderedDataHashesMatched']!=len(candidate):raise RuntimeError('Unexpected baseline')
        blob=json.dumps({'sqlSha256':man['sqlSha256'],'tables':candidate},separators=(',',':')).encode()
        with ledger.open('xb') as out:out.write(gzip.compress(blob,compresslevel=4))
        print('Immutable candidate baseline recorded for',len(candidate),'tables');return
    if not a.report:p.error('Specify a non-sensitive report path')
    stored=json.loads(gzip.decompress(ledger.read_bytes()))
    if stored['sqlSha256']!=man['sqlSha256']:raise RuntimeError('Ledger does not match backup')
    original=read_state(3307,'ORIG_APP',man['sourceUuid']);baseline=stored['tables']
    schema_diffs=[];changes={}
    for name in sorted(set(original)|set(baseline)|set(candidate)):
        a0,b0,c0=baseline.get(name),original.get(name),candidate.get(name)
        if not (a0 and b0 and c0) or len({x['ddl'] for x in (a0,b0,c0)})!=1:
            schema_diffs.append(name);continue
        n=counts(a0['rows'],b0['rows'],c0['rows'])
        if any(n.values()):changes[name]=n
    report={'capturedAt':datetime.now().astimezone().isoformat(),'schema':DB,'tables':len(original),'snapshotSha256':man['sqlSha256'],'schemaDifferences':schema_diffs,'changedTables':changes,
            'unmergedOriginalRows':sum(x['oldOnly'] for x in changes.values()),'conflictRows':sum(x['conflict'] for x in changes.values()),'candidateOnlyRows':sum(x['candidateOnly'] for x in changes.values()),'sourceWritesFrozenByThisCheck':False}
    a.report.write_text(json.dumps(report,indent=2),encoding='utf8')
    print(json.dumps(report))

if __name__=='__main__': main()
