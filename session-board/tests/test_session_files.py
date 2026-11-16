"""Session files: the per-session list of files the agent produced (write_file / patch / MEDIA:)."""

import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core.store import _SCHEMA, Store  # noqa: E402


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


def make_store(case):
    clock = Clock()
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    case.addCleanup(conn.close)
    return Store(conn, now=clock), clock


class StoreFiles(unittest.TestCase):
    def test_record_and_list_newest_first(self):
        store, clock = make_store(self)
        store.ensure("s1")
        clock.t = 1.0
        self.assertTrue(store.record_file("s1", "/a.py", "created"))
        clock.t = 2.0
        self.assertTrue(store.record_file("s1", "/b.py", "edited"))
        rows = store.files_for("s1")
        self.assertEqual([r["path"] for r in rows], ["/b.py", "/a.py"])
        self.assertEqual(rows[1], {"path": "/a.py", "kind": "created", "first_at": 1.0, "last_at": 1.0, "count": 1})

    def test_kind_never_downgrades(self):
        store, clock = make_store(self)
        store.ensure("s1")
        clock.t = 1.0
        store.record_file("s1", "/a.py", "created")
        clock.t = 2.0
        store.record_file("s1", "/a.py", "edited")
        clock.t = 3.0
        store.record_file("s1", "/a.py", "media")
        store.record_file("s1", "/m.png", "media")
        store.record_file("s1", "/m.png", "edited")
        rows = {r["path"]: r for r in store.files_for("s1")}
        self.assertEqual(rows["/a.py"]["kind"], "created")
        self.assertEqual(rows["/a.py"]["count"], 3)
        self.assertEqual(rows["/a.py"]["first_at"], 1.0)
        self.assertEqual(rows["/a.py"]["last_at"], 3.0)
        self.assertEqual(rows["/m.png"]["kind"], "edited")

    def test_rejects_relative_unknown_kind_and_no_card(self):
        store, _ = make_store(self)
        store.ensure("s1")
        self.assertFalse(store.record_file("s1", "rel/x.py", "created"))
        self.assertFalse(store.record_file("s1", "/x.py", "deleted"))
        self.assertFalse(store.record_file("nocard", "/x.py", "created"))
        self.assertFalse(store.record_file("s1", "", "created"))
        self.assertEqual(store.files_for("s1"), [])
        self.assertEqual(store.files_for("nocard"), [])

    def test_subagent_files_go_to_parent_root(self):
        store, _ = make_store(self)
        store.ensure("p1")
        store.subagent_started("c1", parent_id="p1")
        self.assertEqual(store.file_root("c1"), "p1")
        self.assertTrue(store.record_file("c1", "/c.py", "created"))
        self.assertEqual([r["path"] for r in store.files_for("p1")], ["/c.py"])

    def test_files_follow_alias(self):
        store, clock = make_store(self)
        store.ensure("root")
        store.add_alias("new", "root")
        clock.t = 1.0
        store.record_file("root", "/before.py", "created")
        clock.t = 2.0
        store.record_file("new", "/after.py", "created")
        self.assertEqual(len(store.files_for("root")), 2)
        self.assertEqual(store.files_for("new"), store.files_for("root"))

    def test_limit(self):
        store, clock = make_store(self)
        store.ensure("s1")
        for i, p in enumerate(["/1", "/2", "/3"]):
            clock.t = float(i)
            store.record_file("s1", p, "edited")
        self.assertEqual([r["path"] for r in store.files_for("s1", limit=2)], ["/3", "/2"])

    def test_has_file(self):
        store, _ = make_store(self)
        store.ensure("s1")
        store.record_file("s1", "/a.py", "created")
        self.assertTrue(store.has_file("s1", "/a.py"))
        self.assertFalse(store.has_file("s1", "/b.py"))
        self.assertFalse(store.has_file("other", "/a.py"))

    def test_schema_added_to_existing_db(self):
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(conn.close)
        Store(conn)
        conn.execute("DROP TABLE session_files")
        conn.commit()
        store = Store(conn)
        names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master")}
        self.assertIn("session_files", names)
        self.assertIn("session_files_recent", names)
        store.ensure("s1")
        self.assertTrue(store.record_file("s1", "/a.py", "created"))
        self.assertIn("session_files", _SCHEMA)


if __name__ == "__main__":
    unittest.main()
