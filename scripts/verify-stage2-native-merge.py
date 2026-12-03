"""Exercise the actual cutover and rollback on synthetic InnoDB tables in a disposable MySQL."""
import argparse
import contextlib
import gzip
import json
import os
import secrets
import subprocess
import tempfile
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pymysql
import stage2_native_drift as drift
import stage2_native_merge as migration

IMAGE = 'mysql:8.0@sha256:64756cc92f707eb504496d774353990bcb0f6999ddf598b6ad188f2da66bd000'


def docker(*args, env=None):
    return subprocess.run(['docker', *args], check=True, text=True, capture_output=True, env=env).stdout.strip()


def exercise(scenario, connector, scratch):
    # These two schemas exist only inside the disposable container. No real rows are read.
    with connector() as admin, admin.cursor() as cur:
        cur.execute('SELECT @@server_uuid')
        server_uuid=cur.fetchone()[0]
        for schema in ['fixture_old', 'fixture_new']:
            cur.execute('DROP DATABASE IF EXISTS '+schema)
            cur.execute('CREATE DATABASE '+schema)
            cur.execute(f'CREATE TABLE {schema}.demo (id BIGINT PRIMARY KEY AUTO_INCREMENT, code VARCHAR(32) UNIQUE, quantity INT NOT NULL) ENGINE=InnoDB')
            cur.execute(f"INSERT INTO {schema}.demo VALUES (1,'start',5),(3,'removed',6)")
    def endpoint(port, prefix):
        mapping={(3307,'ORIG_APP'):'fixture_old',(3357,'NATIVE_APP'):'fixture_new'}
        return connector(mapping[(port,prefix)])
    def state(schema):
        with connector(schema) as con, con.cursor() as cur:
            cur.execute('SELECT id,code,quantity FROM demo ORDER BY id')
            return cur.fetchall()
    work=scratch/scenario
    work.mkdir()
    man={'sourceUuid':server_uuid,'sqlSha256':'synthetic','tables':1}
    ev={'snapshotFileSha256':'synthetic','newSource':{'uuid':server_uuid}}
    with connector('fixture_old') as con, con.cursor() as cur:
        table_map,_,_=drift.inspect_state(cur)
        (work/'baseline-fingerprints.json.gz').write_bytes(gzip.compress(json.dumps({'tables':table_map,'sqlSha256':'synthetic'}).encode()))
        cur.execute('UPDATE demo SET quantity=10 WHERE id=1')
        cur.execute('DELETE FROM demo WHERE id=3')
        cur.execute("INSERT INTO demo VALUES (6,'old-insert',3)")
    with connector('fixture_new') as con, con.cursor() as cur:
        cur.execute("INSERT INTO demo VALUES (5,'candidate',8)")
        if scenario=='sameKey':
            cur.execute('UPDATE demo SET quantity=99 WHERE id=1')
        if scenario=='uniqueCollision':
            cur.execute("INSERT INTO demo VALUES (7,'old-insert',7)")
    candidate_before=state('fixture_new')
    args=SimpleNamespace(control=work/'control',snapshot=work,report=work/'report.json',lease_seconds=60)
    with patch.object(drift,'connect',side_effect=endpoint):
        thread=threading.Thread(target=migration.freeze,args=(args,man))
        thread.start()
        try:
            for _ in range(100):
                if (args.control/'ready.json').exists():break
                time.sleep(.1)
            else:raise RuntimeError('Synthetic schema fence was not acquired')
            if scenario=='merge':
                migration.merge(args,man,ev)
                assert state('fixture_new')==((1,'start',10),(5,'candidate',8),(6,'old-insert',3))
            else:
                try:migration.merge(args,man,ev)
                except (pymysql.err.IntegrityError,RuntimeError) as exc:
                    if scenario=='sameKey':assert 'Unresolved conflict' in str(exc)
                    else:assert exc.args[0]==1062
                else:raise AssertionError('Collision was silently accepted')
                assert state('fixture_new')==candidate_before, 'Partial writes survived rollback'
        finally:
            (args.control/'release').touch()
            thread.join(6)
            assert not thread.is_alive() and (args.control/'released.json').exists()
    return {'scenario':scenario,'verified':True,'sourceFixturePreserved':state('fixture_old')==((1,'start',10),(6,'old-insert',3))}


def main():
    p=argparse.ArgumentParser();p.add_argument('--report',required=True,type=Path);args=p.parse_args()
    if args.report.exists():raise FileExistsError('Choose a new audit filename')
    name='stage2-merge-fixture-'+uuid.uuid4().hex[:12]
    pw=secrets.token_hex(24)
    env={**os.environ,'MYSQL_ROOT_PASSWORD':pw,'MYSQL_ROOT_HOST':'%'}
    container=docker('run','--pull=never','--rm','--name',name,'-d','--memory','320m','--tmpfs','/var/lib/mysql:rw,size=240m','-p','127.0.0.1::3306','-e','MYSQL_ROOT_PASSWORD','-e','MYSQL_ROOT_HOST',IMAGE,'--innodb-buffer-pool-size=32M','--innodb-redo-log-capacity=8M','--performance-schema=OFF','--skip-log-bin',env=env)
    try:
        host,number=docker('port',container,'3306/tcp').split(':')
        if host!='127.0.0.1' or int(number) in (3307,3337,3338,3349,3357,3358):
            raise RuntimeError('Unexpected disposable port')
        def connect(schema=None):
            return pymysql.connect(host=host,port=int(number),user='root',password=pw,database=schema,autocommit=True,connect_timeout=2,read_timeout=15)
        for _ in range(90):
            try:
                with connect() as c,c.cursor() as cur:cur.execute('SELECT 1')
                break
            except pymysql.MySQLError:time.sleep(1)
        else:raise RuntimeError('Disposable MySQL did not start')
        with tempfile.TemporaryDirectory() as tmp:
            checks=[exercise(s,connect,Path(tmp)) for s in ('merge','sameKey','uniqueCollision')]
    finally:
        docker('stop','-t','2',container)
    report={'testedAt':datetime.now().astimezone().isoformat(),'scope':'Independent temporary MySQL; synthetic data only. Actual production freeze or rollback was not invoked.','checks':checks,'disposableContainerRemoved':True}
    args.report.write_text(json.dumps(report,indent=2),encoding='utf8')
    print(json.dumps(report))

if __name__=='__main__':main()
