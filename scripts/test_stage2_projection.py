"""Exercise source filtering and multi-table publication with isolated, transactional SQL fixtures."""
import hashlib
import os
import re
import sqlite3
import unittest
from unittest.mock import patch

# An offline fixture never reads the machine's credentials or starts the production feeder.
os.environ.setdefault("STAGE2_PROJECTION_SOURCE_UUID", "11111111-1111-4111-8111-111111111111")
import stage2_projection as p


class FixtureCursor:
    def __init__(self, connection):
        self.connection = connection
        self.cursor = connection.db.cursor()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.cursor.close()

    def execute(self, query, args=None):
        self.connection.queries.append(query)
        if query == "SELECT UTC_TIMESTAMP(6)":
            return self.cursor.execute("SELECT ?", (self.connection.timestamp,))
        if query.startswith("START TRANSACTION"):
            return self.cursor.execute("BEGIN")
        query = re.sub(r"CAST\((JSON_ARRAY\([^)]+\)) AS CHAR CHARACTER SET utf8mb4\)", r"\1", query)
        query = query.replace("%s", "?")
        if "ON DUPLICATE KEY UPDATE" in query:
            query = query.split("ON DUPLICATE KEY UPDATE")[0] + (
                "ON CONFLICT(id) DO UPDATE SET source_uuid=excluded.source_uuid,"
                "source_schema=excluded.source_schema,checked_at=excluded.checked_at")
        return self.cursor.execute(query, args or ())

    def fetchall(self):
        return self.cursor.fetchall()

    def executemany(self, query, rows):
        return self.cursor.executemany(query.replace("%s", "?"), rows)


class FixtureConnection:
    def __init__(self):
        self.db = sqlite3.connect(":memory:", isolation_level=None)
        self.db.create_function("SHA2", 2, lambda s, bits: hashlib.sha256(s.encode("utf8")).hexdigest())
        self.timestamp = "2026-12-02 12:00:00.000000"
        self.queries = []

    def cursor(self):
        return FixtureCursor(self)

    def begin(self):
        self.db.execute("BEGIN")

    def commit(self):
        self.db.commit()

    def rollback(self):
        self.db.rollback()


class ProjectionTests(unittest.TestCase):
    columns = {"mfg_work_order": "id,number,deleted_flag",
               "wms_inbound_order": "id,number,deleted_flag",
               "sys_document_number_alias": "id,document_type,original_number"}

    def setUp(self):
        self.src, self.dst = FixtureConnection(), FixtureConnection()
        self.addCleanup(self.src.db.close)
        self.addCleanup(self.dst.db.close)
        for conn in (self.src, self.dst):
            for table in ("mfg_work_order", "wms_inbound_order"):
                conn.db.execute(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY, number TEXT UNIQUE, deleted_flag INT)")
            conn.db.execute("CREATE TABLE sys_document_number_alias (id INTEGER PRIMARY KEY, document_type TEXT, original_number TEXT)")
        self.dst.db.execute("CREATE TABLE course_replica_watermark (id INTEGER PRIMARY KEY, source_uuid TEXT, source_schema TEXT, checked_at TEXT)")
        self.ids_patch = patch.object(p, "validate_nodes")
        self.id_check = self.ids_patch.start()
        self.addCleanup(self.ids_patch.stop)
        self.column_patch = patch.object(p, "COLUMNS", self.columns)
        self.column_patch.start()
        self.addCleanup(self.column_patch.stop)
        self.src.db.executemany("INSERT INTO mfg_work_order VALUES(?,?,?)", [(1, "WO-A", 0), (2, "WO-B", 0), (3, "OLD", 1)])
        self.src.db.execute("INSERT INTO wms_inbound_order VALUES(1,'IN-A',0)")
        self.src.db.executemany("INSERT INTO sys_document_number_alias VALUES(?,?,?)", [(1,"WO","legacy"),(2,"SO","other")])

    def sync(self):
        return p.synchronize(self.src, self.dst, False)

    def work_orders(self):
        return self.dst.db.execute("SELECT id,number FROM mfg_work_order ORDER BY id").fetchall()

    def test_cold_snapshot_soft_deletes_and_undeletes(self):
        result = self.sync()
        self.assertEqual(result["mfg_work_order"]["updated"], 2)
        self.assertEqual(self.work_orders(),[(1,"WO-A"),(2,"WO-B")])
        self.assertEqual(self.dst.db.execute("SELECT document_type FROM sys_document_number_alias").fetchall(),[("WO",)])
        self.src.db.execute("UPDATE mfg_work_order SET deleted_flag=1 WHERE id=1")
        self.src.db.execute("UPDATE mfg_work_order SET deleted_flag=0 WHERE id=3")
        result = self.sync()
        self.assertEqual(self.work_orders(),[(2,"WO-B"),(3,"OLD")])
        self.assertEqual((result["mfg_work_order"]["updated"],result["mfg_work_order"]["removed"]),(1,1))

    def test_failed_second_table_rolls_back_first_table_and_watermark(self):
        self.sync()
        old_stamp = self.src.timestamp
        self.src.timestamp = "2026-12-02 12:01:00.000000"
        self.src.db.execute("UPDATE mfg_work_order SET number='CHANGED' WHERE id=1")
        self.src.db.execute("UPDATE wms_inbound_order SET number='IN-B' WHERE id=1")
        self.dst.db.execute("CREATE TRIGGER reject_write BEFORE INSERT ON wms_inbound_order BEGIN SELECT RAISE(ABORT, 'fixture'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.sync()
        self.assertEqual(self.work_orders()[0],(1,"WO-A"))
        self.assertEqual(self.dst.db.execute("SELECT checked_at FROM course_replica_watermark").fetchone()[0],old_stamp)
        self.dst.db.execute("DROP TRIGGER reject_write")
        self.sync()
        self.assertEqual(self.work_orders()[0],(1,"CHANGED"))
        self.assertEqual(self.dst.db.execute("SELECT checked_at FROM course_replica_watermark").fetchone()[0],self.src.timestamp)

    def test_a_replay_is_idempotent_and_stale_target_rows_are_removed(self):
        self.sync()
        self.dst.db.execute("INSERT INTO mfg_work_order VALUES(3,'OLD',1)")
        self.assertEqual(self.sync()["mfg_work_order"]["removed"],1)
        self.assertTrue(all(not row["updated"] and not row["removed"] for row in self.sync().values()))
        self.assertEqual(self.work_orders(),[(1,"WO-A"),(2,"WO-B")])

    def test_snapshot_age_includes_wait_for_snapshot(self):
        self.sync()
        calls=self.src.queries
        self.assertLess(calls.index("SELECT UTC_TIMESTAMP(6)"),calls.index("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY"))
        self.id_check.assert_called_once()


if __name__ == "__main__":
    unittest.main(verbosity=2)
