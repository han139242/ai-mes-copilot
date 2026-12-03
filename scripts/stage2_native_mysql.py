"""Provision an empty, private Stage 2 GTID candidate; the enrolled source is never changed."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import time
from datetime import datetime
from pathlib import Path

DB = "mes_lamp_stage2_20261108"
SOURCE = "stage2-native-mysql-source"
REPLICA = "stage2-native-mysql-replica"
TABLE = re.compile(rb"^CREATE TABLE `([A-Za-z0-9_]+)`")
INSERT = re.compile(rb"^INSERT INTO `([A-Za-z0-9_]+)`")


def dbcall(node, sql=None, file=None, vertical=False):
    if node not in (SOURCE, REPLICA):
        raise ValueError("Only the two isolated native nodes are supported")
    cmd=["docker","exec","-i",node,"sh","-c",
         'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql -uroot --protocol=SOCKET --default-character-set=utf8mb4 --binary-mode --batch --raw '
         + ('--vertical' if vertical else '--skip-column-names')]
    result=subprocess.run(cmd,input=sql.encode("utf8") if sql is not None else None,stdin=file,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=240)
    if result.returncode:
        err=re.search(rb"ERROR\s+\d+(?:\s+\([A-Z0-9]+\))?", result.stderr)
        raise RuntimeError(f"{node} SQL failed: "+(err[0].decode("ascii") if err else "client failed"))
    return result.stdout.decode("utf8").strip()


def digests(lines):
    tables={}
    inside=None
    for raw in lines:
        line=raw.rstrip(b'\r\n')
        if inside:
            tables[inside][0].update(line+b'\n')
            if line.endswith(b';'):
                inside=None
            continue
        table=TABLE.match(line)
        if table:
            inside=table[1].decode("ascii")
            if inside in tables:
                raise RuntimeError("Duplicate table in dump")
            tables[inside]=(hashlib.sha256(),hashlib.sha256())
            tables[inside][0].update(line+b'\n')
            continue
        record=INSERT.match(line)
        if record:
            name=record[1].decode("ascii")
            if name not in tables:
                raise RuntimeError("Data preceded its table")
            tables[name][1].update(line+b'\n')
    if inside:
        raise RuntimeError("Truncated DDL")
    return {table:(x.hexdigest(),y.hexdigest()) for table,(x,y) in tables.items()}


def dump_node(port, username, password):
    cmd=["mysqldump","--protocol=TCP","--host=127.0.0.1",f"--port={port}",f"--user={username}",
         "--single-transaction","--quick","--order-by-primary","--skip-lock-tables","--no-tablespaces",
         "--set-gtid-purged=OFF","--column-statistics=0","--hex-blob","--default-character-set=utf8mb4",
         "--skip-dump-date","--skip-triggers","--databases",DB]
    with subprocess.Popen(cmd,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env={**os.environ,"MYSQL_PWD":password}) as proc:
        signatures=digests(proc.stdout)
        if proc.wait()!=0:
            raise RuntimeError("Candidate verification dump failed on port "+str(port))
    return signatures


def identity(node):
    row=dbcall(node,"SELECT @@server_id,@@server_uuid,@@gtid_mode,@@enforce_gtid_consistency,@@log_bin,@@binlog_format,@@lower_case_table_names,@@version")
    sid,uid,gtid,enforce,log,fmt,case,version=row.split("\t")
    if sid!=("351" if node==SOURCE else "352") or (gtid,enforce,log,fmt,case)!=("ON","ON","1","ROW","1"):
        raise RuntimeError("Unexpected isolated MySQL identity or GTID mode")
    return {"id":int(sid),"uuid":uid,"version":version,"gtidMode":gtid,"enforceGtidConsistency":enforce}


def status():
    fields={}
    for row in dbcall(REPLICA,"SHOW REPLICA STATUS",vertical=True).splitlines():
        match = re.match(r'^([A-Za-z][A-Za-z_0-9]*):\s*(.*)$', row.strip())
        if match:
            key, value = match.groups()
            fields[key] = value
        elif fields and key in ('Executed_Gtid_Set', 'Retrieved_Gtid_Set'):
            fields[key] += row.strip()
    return fields


def wait_state(uid):
    for _ in range(60):
        s=status()
        if s.get("Source_UUID","").lower()==uid.lower() and s.get("Replica_IO_Running")=="Yes" and s.get("Replica_SQL_Running")=="Yes" and s.get("Seconds_Behind_Source")=="0":
            return s
        if s.get("Last_SQL_Errno","0")!="0":
            raise RuntimeError("Native SQL thread error "+s["Last_SQL_Errno"])
        time.sleep(1)
    raise RuntimeError("Native replica did not catch up")


def barrier(uid):
    executed=dbcall(SOURCE,"SELECT @@GLOBAL.gtid_executed")
    if not executed or not re.fullmatch(r"[a-zA-Z0-9:,\-\s]+",executed):
        raise RuntimeError("No valid source GTID to wait for")
    if dbcall(REPLICA,f"SELECT WAIT_FOR_EXECUTED_GTID_SET('{executed}',60)")!="0":
        raise RuntimeError("GTID barrier failed")
    s=wait_state(uid)
    if s["Auto_Position"]!="1" or s["Last_IO_Errno"]!="0" or s["Last_SQL_Errno"]!="0":
        raise RuntimeError("Unexpected replication channel state")
    return {k:s.get(k) for k in ("Source_UUID","Source_Server_Id","Source_SSL_Allowed","Auto_Position","Replica_IO_Running","Replica_SQL_Running","Seconds_Behind_Source","Last_IO_Errno","Last_SQL_Errno","Retrieved_Gtid_Set","Executed_Gtid_Set")}


def initialize(source, app, reader, sync, sqlfile):
    for node in (SOURCE,REPLICA):
        count=dbcall(node,f"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='{DB}'")
        if count!="0":
            raise RuntimeError("Candidate already has business tables. No overwrite attempted")
    if status():
        raise RuntimeError("Refusing to replace an existing replication channel")
    schema=f"CREATE DATABASE IF NOT EXISTS `{DB}` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
    dbcall(SOURCE,f"""SET SESSION sql_log_bin=0; {schema}
      CREATE USER IF NOT EXISTS 'stage2_native_app'@'%' IDENTIFIED BY '{app}';
      GRANT SELECT,INSERT,UPDATE,DELETE ON `{DB}`.* TO 'stage2_native_app'@'%';
      GRANT SELECT (SCHEMA_NAME,DIGEST_TEXT,COUNT_STAR,SUM_ROWS_SENT) ON performance_schema.events_statements_summary_by_digest TO 'stage2_native_app'@'%';
      CREATE USER IF NOT EXISTS 'stage2_native_sync'@'%' IDENTIFIED BY '{sync}' REQUIRE SSL;
      ALTER USER 'stage2_native_sync'@'%' IDENTIFIED BY '{sync}' REQUIRE SSL;
      GRANT REPLICATION SLAVE ON *.* TO 'stage2_native_sync'@'%';""")
    dbcall(REPLICA,f"SET SESSION sql_log_bin=0; {schema} CREATE USER IF NOT EXISTS 'stage2_native_reader'@'%' IDENTIFIED BY '{reader}'; "
           f"GRANT SELECT ON `{DB}`.* TO 'stage2_native_reader'@'%'; GRANT REPLICATION CLIENT ON *.* TO 'stage2_native_reader'@'%';"
           +"".join(f"GRANT SELECT ON performance_schema.{t} TO 'stage2_native_reader'@'%';" for t in (
               "replication_connection_configuration","replication_connection_status","replication_applier_status","replication_applier_status_by_worker","replication_applier_status_by_coordinator")))
    dbcall(REPLICA,f"""CHANGE REPLICATION SOURCE TO SOURCE_HOST='mysql-source',SOURCE_PORT=3306,
        SOURCE_USER='stage2_native_sync',SOURCE_PASSWORD='{sync}',SOURCE_AUTO_POSITION=1,SOURCE_SSL=1,SOURCE_CONNECT_RETRY=2;
        START REPLICA; SET PERSIST super_read_only=ON;""")
    wait_state(source["uuid"])
    with sqlfile.open("rb") as stream:
        dbcall(SOURCE,file=stream)
    barrier(source["uuid"])


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['initialize','verify','status'])
    parser.add_argument('--snapshot',type=Path)
    parser.add_argument('--evidence',type=Path)
    args=parser.parse_args()
    source,replica=identity(SOURCE),identity(REPLICA)
    if source['uuid']==replica['uuid']:
        raise RuntimeError("Candidate MySQL nodes have identical identities")
    if args.action=='status':
        print(json.dumps({"source":source,"replica":replica,"channel":barrier(source["uuid"])}))
        return
    if not args.snapshot or not args.evidence:
        parser.error("Specify an approved backup and an evidence file")
    manifest=json.loads((args.snapshot/"manifest.json").read_text(encoding="utf-8-sig"))
    sqlfile=args.snapshot/"stage2.sql"
    if manifest["schema"]!=DB or manifest["sourcePort"]!=3307 or manifest["sourceServerId"]!=1:
        raise RuntimeError("Snapshot does not identify original Stage 2 database")
    with sqlfile.open("rb") as stream:
        if hashlib.file_digest(stream,"sha256").hexdigest()!=manifest["sqlSha256"]:
            raise RuntimeError("Snapshot SHA256 differs from manifest")
        stream.seek(0)
        signatures=digests(stream)
    if len(signatures)!=manifest["tables"]:
        raise RuntimeError("Incomplete snapshot schema")
    app=os.environ["STAGE2_NATIVE_APP"]
    reader=os.environ["STAGE2_NATIVE_READER"]
    sync=os.environ["STAGE2_NATIVE_SYNC"]
    if any(not re.fullmatch("[0-9a-f]{64}",v) for v in (app,reader,sync)):
        raise RuntimeError("Invalid generated private configuration")
    if args.action=="initialize":
        # MySQL 8 replication metadata accepts at most 32 characters. The hex secret retains 128 random bits.
        initialize(source,app,reader,sync[:32],sqlfile)
    channel=barrier(source["uuid"])
    checks={}
    for label,port,user,password in [("source",3357,"stage2_native_app",app),("replica",3358,"stage2_native_reader",reader)]:
        snapshot=dump_node(port,user,password)
        diffs=[t for t in sorted(set(signatures)|set(snapshot)) if signatures.get(t)!=snapshot.get(t)]
        if diffs:
            raise RuntimeError(label+" table data or DDL for "+",".join(diffs)+" differs from immutable snapshot")
        checks[label]={"tables":len(snapshot),"orderedDataHashesMatched":len(snapshot),"tableDefinitionHashesMatched":len(snapshot)}
    canary={"mode":"metadataOnly"}
    if args.action=="initialize":
        token=os.urandom(8).hex()
        table='_stage2_native_validation_'+token
        dbcall(SOURCE,f"USE `{DB}`; CREATE TABLE `{table}` (id INT PRIMARY KEY) ENGINE=InnoDB; INSERT INTO `{table}` VALUES(23);")
        try:
            barrier(source["uuid"])
            if dbcall(REPLICA,f"SELECT id FROM `{DB}`.`{table}`")!="23":
                raise RuntimeError("Candidate-only GTID row was not replicated")
        finally:
            dbcall(SOURCE,f"USE `{DB}`; DROP TABLE `{table}`;")
        channel=barrier(source["uuid"])
        if dbcall(REPLICA,f"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='{DB}' AND table_name='{table}'")!='0':
            raise RuntimeError("Candidate-only probe cleanup did not replicate")
        canary={"mode":"native GTID CREATE, INSERT and DROP on candidate source","replicaObservedValue":23,"remainingProbeTables":0}
    sourceFlags=dbcall(SOURCE,"SELECT @@read_only,@@super_read_only")
    replicaFlags=dbcall(REPLICA,"SELECT @@read_only,@@super_read_only")
    if sourceFlags!='0\t0' or replicaFlags!='1\t1':
        raise RuntimeError("Unexpected source or replica write protection")
    report={"verifiedAt":datetime.now().astimezone().isoformat(),"schema":DB,"oldSourcePort":manifest["sourcePort"],
        "snapshotFileSha256":manifest["sqlSha256"],"newSource":source,"newReplica":replica,
        "nativeChannel":channel,"restored":checks,"nativeProbe":canary,"sourceFlags":sourceFlags,"replicaFlags":replicaFlags,
        "otherDatabaseContentsCopied":False,"biometricFilesOrPostgresCopied":False}
    args.evidence.write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding="utf8")
    print(json.dumps(report,ensure_ascii=False))

if __name__=="__main__":
    main()
