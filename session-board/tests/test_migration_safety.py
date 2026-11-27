"""Migration safety: concurrent opens (one backup, taken under the write lock), mixed versions (an old process keeps
writing Turkish ids after the migration → normalized on read and cleaned on open) and lock contention (opening the
store never waits long for the migration and writes no backup without the lock)."""

import glob
import json
import multiprocessing
import os
import sqlite3
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from session_board_core import migrate  # noqa: E402
from session_board_core.deriver import Deriver  # noqa: E402
from session_board_core.store import Store  # noqa: E402
from test_migration import build_v1, card_row  # noqa: E402


def _open_store(path, barrier):
    """Child process: wait for the others, then open the store (which migrates if needed)."""
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    from session_board_core.store import Store as ChildStore
    barrier.wait(timeout=30)
    conn = sqlite3.connect(path, timeout=5, check_same_thread=False)
    try:
        ChildStore(conn)
    finally:
        conn.close()


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.path = os.path.join(self.dir, "data.db")

    def open(self, **kw):
        conn = sqlite3.connect(self.path, check_same_thread=False)
        self.addCleanup(conn.close)
        return Store(conn, **kw), conn

    def backups(self):
        return sorted(glob.glob(glob.escape(self.path) + ".bak-v1-*"))

    def raw(self):
        conn = sqlite3.connect(self.path, isolation_level=None, check_same_thread=False)
        self.addCleanup(conn.close)
        return conn


class ConcurrentOpens(Base):
    def test_concurrent_processes_make_exactly_one_backup_with_v1_data(self):
        build_v1(self.path)
        self.run_concurrent_opens()

    def test_concurrent_processes_in_wal_mode(self):  # the live database is WAL (plugin_db)
        build_v1(self.path)
        conn = sqlite3.connect(self.path)
        conn.execute("PRAGMA journal_mode = WAL")
        conn.close()
        self.run_concurrent_opens()

    def run_concurrent_opens(self):
        ctx = multiprocessing.get_context("spawn")
        n = 6
        barrier = ctx.Barrier(n)
        procs = [ctx.Process(target=_open_store, args=(self.path, barrier)) for _ in range(n)]
        for p in procs:
            p.start()
        for p in procs:
            p.join(60)
        self.assertEqual([p.exitcode for p in procs], [0] * n)
        backups = self.backups()
        self.assertEqual(len(backups), 1, backups)
        old = sqlite3.connect(backups[0])
        self.addCleanup(old.close)
        self.assertEqual(old.execute("SELECT stage, risk FROM cards WHERE session_id = 's1'").fetchone(),
                         ("incelemede", "yuksek"))
        self.assertEqual(old.execute("PRAGMA user_version").fetchone()[0], 0)
        _store, conn = self.open()
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 2)
        self.assertEqual(card_row(conn, "s1")[:4], ("in-review", "written-not-reviewed", "ai-does-human-approves",
                                                    "high"))

    def test_existing_backup_is_reused(self):
        build_v1(self.path)
        earlier = self.path + ".bak-v1-1"
        with open(earlier, "wb"):
            pass
        _store, conn = self.open()
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 2)
        self.assertEqual(self.backups(), [earlier])

    def test_backup_is_taken_inside_the_write_lock(self):
        build_v1(self.path)
        seen = {}
        original = migrate.backup

        def spy(conn, **kw):
            seen["in_transaction"] = conn.in_transaction
            other = sqlite3.connect(self.path, timeout=0)
            try:  # another writer cannot get the lock while the backup is being written
                other.execute("BEGIN IMMEDIATE")
                seen["other_got_lock"] = True
                other.rollback()
            except sqlite3.OperationalError:
                seen["other_got_lock"] = False
            finally:
                other.close()
            return original(conn, **kw)

        migrate.backup = spy
        try:
            store, _conn = self.open()
        finally:
            migrate.backup = original
        self.assertEqual(seen, {"in_transaction": True, "other_got_lock": False})
        self.assertEqual(len(self.backups()), 1)
        self.assertEqual(os.path.realpath(store.backup_path), os.path.realpath(self.backups()[0]))


def write_turkish(conn):
    """What a not-yet-restarted old process writes into a migrated (v2) database."""
    conn.execute("INSERT INTO cards (session_id, stage, substate, delegation, risk, verification, work_type, note, "
                 "rounds, activity) VALUES ('old', 'incelemede', 'yazildi-incelenmedi', 'otonom', 'dusuk', 'goz', "
                 "'kod', 'kriter yeniden yazılmalı', 0, ?)",
                 (json.dumps({"kind": "edit", "verb": "test yazıyor", "target": "a.py", "group": "Sınama",
                              "active": True}, ensure_ascii=False),))
    conn.execute("INSERT INTO turns (session_id, waiting) VALUES ('old', ?)",
                 (json.dumps({"r1": "onay-bekliyor"}),))
    conn.execute("INSERT INTO activity_log (session_id, kind, verb, target, grp) VALUES "
                 "('old', 'board', 'pano güncelliyor', 'bilgi-bekliyor', 'Plan')")
    conn.execute("INSERT INTO activity_log (session_id, kind, verb, target, grp) VALUES "
                 "('old', 'read', 'arıyor', 'arama: foo', 'Okuma')")
    conn.execute("INSERT INTO subagents (child_session_id, root_id, last_tool) VALUES ('c1', 'old', 'okuyor: x.py')")


class MixedVersions(Base):
    def setUp(self):
        super().setUp()
        self.store, self.conn = self.open()  # fresh v2 database
        write_turkish(self.raw())

    def test_store_reads_english(self):
        card = self.store.get("old")
        self.assertEqual((card["stage"], card["substate"], card["delegation"], card["risk"], card["verification"],
                          card["work_type"]),
                         ("in-review", "written-not-reviewed", "autonomous", "low", "visual", "code"))
        self.assertEqual(card["note"], "acceptance criteria must be rewritten")
        self.assertEqual((card["activity"]["verb"], card["activity"]["group"]), ("writing tests", "specs"))
        self.assertEqual(self.store.all_cards()[0]["stage"], "in-review")
        self.assertEqual(self.store.turn("old")["waiting"], {"r1": "awaiting-approval"})
        log = self.store.activity_log("old")
        self.assertEqual([(e["verb"], e["target"], e["grp"]) for e in log],
                         [("updating board", "awaiting-info", "plan"), ("searching", "search: foo", "read")])
        self.assertEqual(self.store.subagents_for(["old"])["old"][0]["last_tool"], "reading: x.py")

    def test_count_stage_counts_turkish_rows(self):
        self.assertEqual(self.store.count_stage("in-review"), 1)
        self.assertEqual(self.store.count_stage("incelemede"), 1)

    def test_deriver_moves_review_card_to_fixing(self):
        Deriver(self.store).on_user_message("old")
        card = self.store.get("old")
        self.assertEqual((card["stage"], card["substate"], card["rounds"]), ("fixing", "reading", 1))
        self.assertEqual(card_row(self.conn, "old")[0], "fixing")

    def test_reopen_cleans_the_turkish_rows(self):
        _store, conn = self.open()
        self.assertEqual(card_row(conn, "old")[:6], ("in-review", "written-not-reviewed", "autonomous", "low",
                                                     "visual", "code"))
        self.assertEqual(card_row(conn, "old")[6], "acceptance criteria must be rewritten")
        self.assertEqual(json.loads(card_row(conn, "old")[7])["group"], "specs")
        self.assertEqual(json.loads(conn.execute("SELECT waiting FROM turns").fetchone()[0]),
                         {"r1": "awaiting-approval"})
        self.assertEqual(conn.execute("SELECT verb, target, grp FROM activity_log ORDER BY id").fetchall(),
                         [("updating board", "awaiting-info", "plan"), ("searching", "search: foo", "read")])
        self.assertEqual(conn.execute("SELECT last_tool FROM subagents").fetchone()[0], "reading: x.py")
        self.assertEqual(self.backups(), [])  # cleaning an already-migrated database needs no backup

    def test_periodic_maintenance_cleans_without_reopening(self):
        clock = [1000.0]
        store, conn = self.open(now=lambda: clock[0])
        write_turkish_more = self.raw()
        write_turkish_more.execute("UPDATE cards SET stage = 'duzeltmede' WHERE session_id = 'old'")
        store.cards_for(["old"])
        self.assertEqual(card_row(conn, "old")[0], "duzeltmede")  # throttled: not yet
        clock[0] += 3600
        self.assertEqual(store.cards_for(["old"])["old"]["stage"], "fixing")
        self.assertEqual(card_row(conn, "old")[0], "fixing")


class LockContention(Base):
    def hold_lock(self):
        holder = self.raw()
        holder.execute("BEGIN IMMEDIATE")
        return holder

    def test_v1_open_does_not_block_or_back_up_while_locked(self):
        build_v1(self.path)
        holder = self.hold_lock()
        started = time.monotonic()
        store, conn = self.open()
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual(self.backups(), [])
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 0)
        self.assertEqual(store.get("s1")["stage"], "in-review")  # normalized on read meanwhile
        self.assertEqual(store.count_stage("in-review"), 1)
        holder.rollback()
        _store, conn2 = self.open()
        self.assertEqual(conn2.execute("PRAGMA user_version").fetchone()[0], 2)
        self.assertEqual(card_row(conn2, "s1")[0], "in-review")
        self.assertEqual(len(self.backups()), 1)

    def test_repeated_opens_while_locked_stay_fast(self):
        build_v1(self.path)
        holder = self.hold_lock()
        started = time.monotonic()
        for _ in range(3):
            self.open()
        self.assertLess(time.monotonic() - started, 3.0)
        self.assertEqual(self.backups(), [])
        holder.rollback()

    def test_v2_cleanup_does_not_block_while_locked(self):
        self.open()
        write_turkish(self.raw())
        holder = self.hold_lock()
        started = time.monotonic()
        store, conn = self.open()
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual(store.get("old")["stage"], "in-review")
        holder.rollback()
        self.open()
        self.assertEqual(card_row(conn, "old")[0], "in-review")

    def test_retry_later_on_the_same_store(self):
        build_v1(self.path)
        clock = [1000.0]
        holder = self.hold_lock()
        store, conn = self.open(now=lambda: clock[0])
        holder.rollback()
        clock[0] += 3600
        store.cards_for(["s1"])
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 2)
        self.assertEqual(len(self.backups()), 1)

    def test_session_files_table_heals_after_a_locked_open(self):
        # an existing database from before session_files, opened while another process holds the write lock:
        # the open stays fast, recording is skipped without raising, and the table appears on the next write
        build_v1(self.path)
        holder = self.hold_lock()
        started = time.monotonic()
        store, conn = self.open()
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertFalse(store.record_file("s1", "/a.py", "created"))
        self.assertEqual(store.files_for("s1"), [])
        holder.rollback()
        self.assertTrue(store.record_file("s1", "/a.py", "created"))
        self.assertEqual([r["path"] for r in store.files_for("s1")], ["/a.py"])

    def test_topic_table_heals_after_a_locked_open(self):
        # the row-topic table is optional: a database opened under someone else's write lock still reads cards
        # (topic None), and the first define after the lock is gone creates the table and stores the topic
        build_v1(self.path)
        holder = self.hold_lock()
        store, _conn = self.open()
        self.assertIsNone(store.get("s1")["topic"])
        self.assertFalse(store.set_topic("s1", "Paywall", None))
        holder.rollback()
        store.define("s1", "x", [], topic="Paywall", purpose="Haberleri özetlemek")
        self.assertEqual((store.get("s1")["topic"], store.get("s1")["purpose"]), ("Paywall", "Haberleri özetlemek"))
        self.assertEqual([c["topic"] for c in store.all_cards() if c["session_id"] == "s1"], ["Paywall"])


if __name__ == "__main__":
    unittest.main()
