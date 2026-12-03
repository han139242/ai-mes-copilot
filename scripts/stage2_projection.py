"""Copy only the explicitly approved Stage 2 list inputs to a dedicated MySQL reader."""
import argparse
import hashlib
import json
import logging
import os
import re
import time
from contextlib import closing
from datetime import datetime, timezone

import pymysql

SCHEMA = "mes_lamp_stage2_20261108"
SERVER_UUID = os.environ["STAGE2_PROJECTION_SOURCE_UUID"]
REPLICA_ID = 349
COLUMNS = {
    "mfg_work_order": "work_order_id,work_order_no,plan_id,product_id,bom_id,route_id,planned_quantity,completed_quantity,status,remark,version,created_by,created_time,updated_by,updated_time,deleted_flag,work_order_type,parent_work_order_id,root_work_order_id,source_requirement_id,snapshot_json,snapshot_hash,snapshot_time,planned_start_time,planned_end_time",
    "wms_inbound_order": "inbound_id,inbound_no,inbound_type,warehouse_id,source_order_type,source_order_id,audit_status,inbound_time,remark,version,created_by,created_time,updated_by,updated_time,deleted_flag",
    "trace_product_lot": "product_lot_id,lot_no,product_id,work_order_id,source_report_id,batch_quantity,qualified_quantity,defect_quantity,status,remark,version,created_by,created_time,updated_by,updated_time,deleted_flag",
    "sys_document_number_alias": "alias_id,document_type,biz_id,original_number,current_number,changed_time",
    "wms_stock_movement": "movement_id,movement_no,movement_type,source_order_type,source_order_id,material_id,batch_id,quantity,direction,operation_time,remark,version,created_by,created_time,updated_by,updated_time,deleted_flag,warehouse_id,location_id,work_order_id,pair_no",
}
FILTERS = {
    # These three ordinary list queries exclude soft-deleted rows on the primary.
    "mfg_work_order": "deleted_flag=0",
    "wms_inbound_order": "deleted_flag=0",
    "trace_product_lot": "deleted_flag=0",
    "sys_document_number_alias": "document_type='WO'",
    "wms_stock_movement": "movement_type='COMPONENT_HANDOVER' AND source_order_type='PRODUCT_LOT' AND direction='IN' AND deleted_flag=0",
}


def connect(port, prefix):
    return pymysql.connect(host="127.0.0.1", port=port, database=SCHEMA, user=os.environ[prefix + "_USER"],
                           password=os.environ[prefix + "_PASSWORD"], charset="utf8mb4", autocommit=True,
                           connect_timeout=3, read_timeout=12, write_timeout=15, init_command="SET time_zone='+08:00'")


def execute(cursor, sql, args=None):
    cursor.execute(sql, args)
    return cursor.fetchall()


def validate_nodes(src, dst):
    if execute(src, "SELECT @@server_uuid,@@server_id,DATABASE()")[0] != (SERVER_UUID, 1, SCHEMA):
        raise RuntimeError("Unexpected source identity")
    if execute(dst, "SELECT @@server_id,@@read_only,@@log_bin,DATABASE()")[0] != (REPLICA_ID, 1, 0, SCHEMA):
        raise RuntimeError("Unexpected projection identity")


def normalized_ddl(ddl):
    return re.sub(r" AUTO_INCREMENT=\d+", "", ddl)


def validate_tables(src, dst, initialize):
    for table, columns in COLUMNS.items():
        names = [row[0] for row in execute(src, f"SHOW COLUMNS FROM `{table}`")]
        if names != columns.split(","):
            raise RuntimeError("Source columns differ from approved schema for " + table)
        ddl = normalized_ddl(execute(src, f"SHOW CREATE TABLE `{table}`")[0][1])
        if "FOREIGN KEY" in ddl or "ENGINE=InnoDB" not in ddl:
            raise RuntimeError("Unsupported source schema for " + table)
        if initialize:
            dst.execute(ddl.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ", 1))
        if normalized_ddl(execute(dst, f"SHOW CREATE TABLE `{table}`")[0][1]) != ddl:
            raise RuntimeError("Projection schema mismatch for " + table)


def row_hashes(cursor, table, columns, source):
    key = columns.split(",", 1)[0]
    predicate = " WHERE " + FILTERS[table] if source and table in FILTERS else ""
    rows = execute(cursor, f"SELECT {key}, SHA2(CAST(JSON_ARRAY({columns}) AS CHAR CHARACTER SET utf8mb4),256) "
                           f"FROM `{table}`" + predicate)
    return dict(rows)


def chunks(values, size=100):
    for index in range(0, len(values), size):
        group = values[index:index+size]
        yield group, ",".join(["%s"] * len(group))


def copy_table(src, dst, table, columns):
    source = row_hashes(src, table, columns, True)
    target = row_hashes(dst, table, columns, False)
    changed = [key for key, digest in source.items() if target.get(key) != digest]
    removed = list(target.keys() - source.keys())
    if removed or changed:
        pk = columns.split(",", 1)[0]
        # Removing all changed keys first also supports swapping two unique business numbers.
        for keys, placeholders in chunks(removed + [key for key in changed if key in target]):
            dst.execute(f"DELETE FROM `{table}` WHERE {pk} IN ({placeholders})", keys)
        for keys, placeholders in chunks(changed):
            rows = execute(src, f"SELECT {columns} FROM `{table}` WHERE {pk} IN ({placeholders})", keys)
            args = ",".join(["%s"] * len(columns.split(",")))
            dst.executemany(f"INSERT INTO `{table}` ({columns}) VALUES ({args})", rows)
        if source != row_hashes(dst, table, columns, False):
            raise RuntimeError("Row comparison failed for " + table)
    digest = hashlib.sha256()
    for key in sorted(source):
        digest.update(f"{key}:{source[key]}\n".encode("ascii"))
    return {"rows": len(source), "updated": len(changed), "removed": len(removed), "sha256": digest.hexdigest()}


def synchronize(source, target, verify_schema):
    with source.cursor() as src, target.cursor() as dst:
        validate_nodes(src, dst)
        if verify_schema:
            validate_tables(src, dst, False)
        # The time measures how old the source snapshot is, including time spent copying it.
        snapshot_time = execute(src, "SELECT UTC_TIMESTAMP(6)")[0][0]
        src.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
        target.begin()
        try:
            results = {table: copy_table(src, dst, table, cols) for table, cols in COLUMNS.items()}
            dst.execute("INSERT INTO course_replica_watermark(id,source_uuid,source_schema,checked_at) "
                        "VALUES(1,%s,%s,%s) ON DUPLICATE KEY UPDATE checked_at=VALUES(checked_at),"
                        "source_uuid=VALUES(source_uuid),source_schema=VALUES(source_schema)",
                        (SERVER_UUID, SCHEMA, snapshot_time))
            target.commit()
        except Exception:
            target.rollback()
            raise
        finally:
            source.rollback()
    return results


def run(once, initialize):
    with closing(connect(3307, "STAGE2_PROJECTION_SOURCE")) as source, closing(connect(3349, "STAGE2_PROJECTION_WRITER")) as target:
        with source.cursor() as src, target.cursor() as dst:
            validate_nodes(src, dst)
            if execute(dst, "SELECT GET_LOCK('stage2-five-table-projection',0)")[0][0] != 1:
                raise RuntimeError("Another synchronization process owns this node")
            src.execute("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            src.execute("SET SESSION TRANSACTION READ ONLY")
            validate_tables(src, dst, initialize)
            if initialize:
                dst.execute("CREATE TABLE IF NOT EXISTS course_replica_watermark (id TINYINT PRIMARY KEY, "
                            "source_uuid CHAR(36) NOT NULL, source_schema VARCHAR(64) NOT NULL, "
                            "checked_at DATETIME(6) NOT NULL) ENGINE=InnoDB")
        iteration = 0
        while True:
            result = synchronize(source, target, iteration % 12 == 0)
            if once or iteration == 0 or any(row["updated"] or row["removed"] for row in result.values()):
                print(json.dumps({"at": datetime.now(timezone.utc).isoformat(), "node": REPLICA_ID, "tables": result}), flush=True)
            if once:
                return
            iteration += 1
            time.sleep(4)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--initialize", action="store_true")
    args = parser.parse_args()
    while True:
        try:
            run(args.once, args.initialize)
            break
        except Exception as exc:
            # Do not include business rows, query values or credentials in a log.
            reason = str(exc) if type(exc) is RuntimeError else None
            if isinstance(exc, pymysql.MySQLError) and exc.args and isinstance(exc.args[0], int):
                reason = "MySQL error %d" % exc.args[0]
            logging.error("Projection unavailable (%s)%s", type(exc).__name__, ": " + reason if reason else "")
            if args.once:
                raise SystemExit(1) from None
            time.sleep(4)
