"""Freeze just the enrolled schema, or merge non-conflicting original rows into a fenced candidate."""
import argparse
import gzip
import json
import os
import sys
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import stage2_native_drift as drift

DB=drift.DB
LOCK='stage2_native_original_schema_frozen'


def now():
    return datetime.now().astimezone().isoformat()


def scalar(c,sql,args=None):
    c.execute(sql,args);return c.fetchone()[0]


def checked(db,uuid):
    with db.cursor() as c:
        if scalar(c,'SELECT @@server_uuid')!=uuid: raise RuntimeError('Endpoint identity mismatch')


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))

def sequences(cursor):
    cursor.execute('SET SESSION information_schema_stats_expiry=0')
    cursor.execute('SELECT table_name, auto_increment FROM information_schema.tables '
                   'WHERE table_schema=DATABASE() AND auto_increment IS NOT NULL')
    return dict(cursor.fetchall())


def freeze(args, manifest):
    if args.control.exists():raise RuntimeError('Control directory already exists; choose a fresh private runtime directory')
    args.control.mkdir(parents=True)
    with closing(drift.connect(3307,'ORIG_APP')) as orig, orig.cursor() as c:
        checked(orig,manifest['sourceUuid'])
        c.execute('SET SESSION lock_wait_timeout=8')
        c.execute('SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name')
        tables=[r[0] for r in c.fetchall()]
        if len(tables)!=manifest['tables']:raise RuntimeError('Source schema table count changed')
        c.execute('LOCK TABLES '+','.join(drift.quote(t)+' READ' for t in tables))
        try:
            if scalar(c,"SELECT GET_LOCK(%s,0)",(LOCK,))!=1:raise RuntimeError('Another schema freeze is active')
            session=scalar(c,'SELECT CONNECTION_ID()')
            deadline=time.time()+args.lease_seconds
            ready=args.control/'ready.json'
            ready.write_text(json.dumps({'startedAt':now(),'expiresEpoch':deadline,'sourceUuid':manifest['sourceUuid'],'tables':len(tables),'connection':session},indent=2),encoding='utf8')
            print('Private original schema read fences acquired on',len(tables),'tables',flush=True)
            while time.time()<deadline and not (args.control/'release').exists():
                scalar(c,'SELECT 1');time.sleep(.4)
        finally:
            c.execute('UNLOCK TABLES')
            c.execute("SELECT RELEASE_LOCK(%s)",(LOCK,))
            (args.control/'released.json').write_text(json.dumps({'releasedAt':now()}),encoding='utf8')


def assert_guard(c,control,uuid):
    x=read_json(control/'ready.json')
    if (control/'released.json').exists() or (control/'release').exists() or x['sourceUuid']!=uuid or x['expiresEpoch']-time.time()<12:
        raise RuntimeError('The original-schema guard is not active long enough')
    if scalar(c,'SELECT IS_USED_LOCK(%s)',(LOCK,))!=x['connection']:
        raise RuntimeError('The enrolled freeze session no longer holds its lock')


def groups(values,size=80):
    for start in range(0,len(values),size):yield values[start:start+size]


def merge(args,man,evidence):
    ledger=json.loads(gzip.decompress((args.snapshot/'baseline-fingerprints.json.gz').read_bytes()))
    if man['sqlSha256']!=ledger['sqlSha256'] or man['sqlSha256']!=evidence['snapshotFileSha256']:raise RuntimeError('Invalid baseline evidence')
    baseline=ledger['tables']
    with closing(drift.connect(3307,'ORIG_APP')) as orig,closing(drift.connect(3357,'NATIVE_APP')) as target,orig.cursor() as src,target.cursor() as dst:
        checked(orig,man['sourceUuid']);checked(target,evidence['newSource']['uuid'])
        assert_guard(src,args.control,man['sourceUuid'])
        for c in (src,dst):
            if scalar(c,'SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema=DATABASE()') or scalar(c,'SELECT COUNT(*) FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND referenced_table_name IS NOT NULL'):
                raise RuntimeError('Trigger or foreign-key behavior changed; manual review required')
            if scalar(c,"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND generation_expression!=''"):
                raise RuntimeError('Generated columns require an explicit merge plan')
        original_sequences=sequences(src)
        src.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        src.execute('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
        dst.execute('SET SESSION innodb_lock_wait_timeout=6')
        dst.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        target.begin()
        try:
            old,cols,keys=drift.inspect_state(src)
            new,newcols,newkeys=drift.inspect_state(dst,lock=True)
            if set(baseline)!=set(old) or set(old)!=set(new) or cols!=newcols or keys!=newkeys:
                raise RuntimeError('Schema tables or columns changed; no merge performed')
            changes={}; totals={}
            for table in baseline:
                a,b,c=baseline[table],old[table],new[table]
                if len({x['ddl'] for x in (a,b,c)})!=1:raise RuntimeError('Differing schema for '+table)
                n=drift.counts(a['rows'],b['rows'],c['rows'])
                if n['conflict']:raise RuntimeError(f'Unresolved conflict on {table}: {n["conflict"]} rows. No changes applied.')
                if any(n.values()):totals[table]=n
                changes[table]=[k for k in a['rows'].keys()|b['rows'].keys() if a['rows'].get(k)!=b['rows'].get(k) and a['rows'].get(k)==c['rows'].get(k)]
            for table,changed in changes.items():
                if not changed:continue
                tbl=drift.quote(table); colsql=','.join(map(drift.quote,cols[table]));pk=','.join(map(drift.quote,keys[table]))
                key_expr=f'SHA2(CAST(JSON_ARRAY({pk}) AS CHAR CHARACTER SET utf8mb4),256)'
                for batch in groups(changed):
                    slots=','.join(['%s']*len(batch))
                    dst.execute(f'DELETE FROM {tbl} WHERE {key_expr} IN ({slots})',batch)
                for batch in groups(changed):
                    slots=','.join(['%s']*len(batch))
                    src.execute(f'SELECT {colsql} FROM {tbl} WHERE {key_expr} IN ({slots})',batch)
                    payload=src.fetchall()
                    if payload:
                        row_slots=','.join(['%s']*len(cols[table]))
                        dst.executemany(f'INSERT INTO {tbl} ({colsql}) VALUES ({row_slots})',payload)
            applied,_,_=drift.inspect_state(dst,lock=True)
            for table in old:
                after=drift.counts(baseline[table]['rows'],old[table]['rows'],applied[table]['rows'])
                if after['oldOnly'] or after['conflict']:raise RuntimeError('Unmerged rows remain in '+table)
                # Every candidate-owned row must survive the merge, even for candidate-only deletions.
                for k in baseline[table]['rows'].keys()|new[table]['rows'].keys():
                    if new[table]['rows'].get(k)!=baseline[table]['rows'].get(k) and new[table]['rows'].get(k)!=applied[table]['rows'].get(k):
                        raise RuntimeError('Candidate-owned row changed in '+table)
            assert_guard(src,args.control,man['sourceUuid'])
            final_sequences=sequences(dst)
            if set(original_sequences)!=set(final_sequences):
                raise RuntimeError('Auto-increment columns changed; transaction rolled back')
            for table, floor in original_sequences.items():
                if final_sequences[table]<floor:
                    raise RuntimeError('Candidate auto-increment high-water mark is behind on '+table+'; transaction rolled back')
            target.commit()
        except Exception:
            target.rollback();raise
        finally:
            orig.rollback()
        report={'verifiedAt':now(),'schema':DB,'originalGuardHeldAtCommit':True,'sourceBusinessChanges':0,'sourceOnlyRowsMerged':sum(map(len,changes.values())),'beforeMerge':totals,'candidateOnlyRecordsPreserved':True,'conflictsOrUnmergedOriginalRowsAfterValidation':0,'autoIncrementHighWaterMarksVerified':len(original_sequences)}
        args.report.write_text(json.dumps(report,indent=2),encoding='utf8')
        print(json.dumps(report))


def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['freeze','merge']);p.add_argument('--snapshot',required=True,type=Path);p.add_argument('--candidate-evidence',required=True,type=Path);p.add_argument('--control',required=True,type=Path);p.add_argument('--report',type=Path);p.add_argument('--lease-seconds',type=int,default=300);p.add_argument('--applications-fenced',action='store_true');a=p.parse_args()
    if not a.applications_fenced or not 60<=a.lease_seconds<=1200:p.error('Only run in an explicitly coordinated, bounded maintenance window')
    man=read_json(a.snapshot/'manifest.json');ev=read_json(a.candidate_evidence)
    if man['schema']!=DB or man['sourcePort']!=3307 or ev['schema']!=DB or ev['newSource']['id']!=351:raise RuntimeError('Invalid candidate or enrolled source')
    if a.action=='freeze':freeze(a,man)
    else:
        if not a.report:p.error('Specify the evidence path')
        merge(a,man,ev)

if __name__=='__main__':main()
