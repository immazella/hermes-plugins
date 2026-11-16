"""Session files: the per-session list of files the agent produced (write_file / patch / MEDIA:)."""

import json
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import files as sfiles  # noqa: E402
from session_board_core import hooks  # noqa: E402
from session_board_core.deriver import Deriver  # noqa: E402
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


def tmpdir(case):
    t = tempfile.TemporaryDirectory()
    case.addCleanup(t.cleanup)
    return os.path.realpath(t.name)


def touch(path, text="x"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        fh.write(text)


class DeriverFiles(unittest.TestCase):
    def setUp(self):
        self.store, self.clock = make_store(self)
        self.d = Deriver(self.store)
        self.d.on_user_message("s1", model="claude")
        self.dir = tmpdir(self)

    def kinds(self, sid="s1"):
        return {r["path"]: r["kind"] for r in self.store.files_for(sid)}

    def write(self, path, result, args=None, call="c1", sid="s1", tool="write_file", create=True):
        args = args if args is not None else {"path": path, "content": "x"}
        self.d.on_tool_start(sid, tool, args, tool_call_id=call)
        if create:
            touch(path)
        self.d.on_tool_end(sid, tool, args, json.dumps(result), tool_call_id=call)

    def test_new_file_is_created(self):
        p = os.path.join(self.dir, "new.py")
        self.write(p, {"bytes_written": 1, "files_modified": [p], "resolved_path": p})
        self.assertEqual(self.kinds(), {p: "created"})

    def test_existing_file_is_edited(self):
        p = os.path.join(self.dir, "old.py")
        touch(p)
        self.write(p, {"bytes_written": 1, "files_modified": [p], "resolved_path": p})
        self.assertEqual(self.kinds(), {p: "edited"})

    def test_patch_files_created_list(self):
        a, b = os.path.join(self.dir, "a.py"), os.path.join(self.dir, "b.py")
        touch(b)
        self.write(a, {"success": True, "files_created": [a], "files_modified": [b]}, tool="patch",
                   args={"mode": "patch", "patch": "*** Begin Patch"})
        self.assertEqual(self.kinds(), {a: "created", b: "edited"})

    def test_relative_write_uses_resolved_path_from_result(self):
        p = os.path.join(self.dir, "out", "x.md")
        self.write(p, {"bytes_written": 1, "resolved_path": p, "files_modified": [p]},
                   args={"path": "out/x.md", "content": "x"})
        self.assertEqual(list(self.kinds()), [p])

    def test_failed_or_noop_write_not_recorded(self):
        p = os.path.join(self.dir, "f.py")
        for i, result in enumerate([{"error": "boom", "files_modified": [p]}, {"success": False, "files_modified": [p]},
                                    {"success": True, "no_change": True, "files_modified": [p]}]):
            self.write(p, result, call=f"c{i}", tool="patch", args={"path": p, "old_string": "a", "new_string": "b"},
                       create=False)
        self.assertEqual(self.kinds(), {})

    def test_subagent_write_recorded_on_parent(self):
        self.d.on_user_message("p1", model="claude")
        self.store.subagent_started("c1", parent_id="p1")
        p = os.path.join(self.dir, "sub.py")
        self.write(p, {"bytes_written": 1, "files_modified": [p], "resolved_path": p}, sid="c1")
        self.assertEqual(self.kinds("p1"), {p: "created"})

    def test_media_lines(self):
        a, b = os.path.join(self.dir, "a.png"), os.path.join(self.dir, "b.pdf")
        touch(a)
        touch(b)
        self.d.on_response("s1", f"Here:\nMEDIA:{a}\nand MEDIA:{b}.")
        self.assertEqual(self.kinds(), {a: "media", b: "media"})

    def test_media_path_with_spaces(self):
        p = os.path.join(self.dir, "Application Support", "r.html")
        touch(p)
        self.d.on_response("s1", f"Rapor hazır:\nMEDIA:{p}\n")
        self.assertEqual(list(self.kinds()), [p])

    def test_media_missing_relative_ignored(self):
        self.d.on_response("s1", "MEDIA:relative/x.png and MEDIA:")
        self.assertEqual(self.kinds(), {})

    def test_relative_new_file_is_created(self):
        # Hermes resolves a relative path against the task's cwd; the pre-call check must do the same
        p = os.path.join(self.dir, "rel.py")
        with mock.patch.object(sfiles, "resolve_arg", lambda path, task_id=None: os.path.join(self.dir, path)):
            self.write(p, {"bytes_written": 1, "resolved_path": p, "files_modified": [p]},
                       args={"path": "rel.py", "content": "x"})
        self.assertEqual(self.kinds(), {p: "created"})

    def test_symlinked_new_file_is_created(self):
        real = os.path.join(self.dir, "real")
        os.makedirs(real)
        link = os.path.join(self.dir, "link")
        os.symlink(real, link)
        p = os.path.join(real, "x.md")  # what Hermes reports (fully resolved)
        self.write(p, {"bytes_written": 1, "resolved_path": p, "files_modified": [p]},
                   args={"path": os.path.join(link, "x.md"), "content": "x"})
        self.assertEqual(self.kinds(), {p: "created"})

    def test_written_then_shared_through_symlink_is_one_row(self):
        real = os.path.join(self.dir, "real")
        os.makedirs(real)
        os.symlink(real, os.path.join(self.dir, "link"))
        p = os.path.join(real, "r.md")
        self.write(p, {"bytes_written": 1, "resolved_path": p, "files_modified": [p]})
        self.d.on_response("s1", f"MEDIA:{os.path.join(self.dir, 'link', 'r.md')}")
        self.assertEqual(self.kinds(), {p: "created"})


class MediaParsing(unittest.TestCase):
    def setUp(self):
        self.dir = tmpdir(self)

    def f(self, *parts):
        p = os.path.join(self.dir, *parts)
        touch(p)
        return p

    def test_spaces_inside_path_followed_by_prose(self):
        p = self.f("My Dir", "a b.png")
        self.assertEqual(sfiles.media_paths(f"MEDIA:{p} is ready"), [p])

    def test_space_after_colon_quotes_backticks_emphasis(self):
        a, b, c, d = self.f("a.png"), self.f("b c.png"), self.f("d.png"), self.f("e.png")
        text = f"MEDIA: {a}\nMEDIA:\"{b}\"\nMEDIA:`{c}`\n**MEDIA:{d}**"
        self.assertEqual(sfiles.media_paths(text), [a, b, c, d])

    def test_two_tags_on_one_line(self):
        a, b = self.f("a.png"), self.f("b.png")
        self.assertEqual(sfiles.media_paths(f"MEDIA:{a} MEDIA:{b}"), [a, b])

    def test_missing_files_and_folders_are_not_recorded(self):
        folder = os.path.join(self.dir, "repo")
        os.makedirs(folder)
        self.assertEqual(sfiles.media_paths(f"MEDIA:{self.dir}/nope.png MEDIA:{folder}"), [])


class HookFiles(unittest.TestCase):
    def test_post_llm_call_records_media(self):
        store, _ = make_store(self)
        d = Deriver(store)
        h = hooks.make_hooks(lambda: d)
        p = os.path.join(tmpdir(self), "r.png")
        touch(p)
        h["pre_llm_call"](session_id="s1", turn_id="u1", user_message="yap", model="m")
        h["post_llm_call"](session_id="s1", turn_id="other", assistant_response=f"MEDIA:{p}", model="m")
        self.assertEqual(store.files_for("s1"), [])  # background review fork: foreign turn
        h["post_llm_call"](session_id="s1", turn_id="u1", assistant_response=f"MEDIA:{p}", model="m")
        self.assertEqual([r["path"] for r in store.files_for("s1")], [p])


if __name__ == "__main__":
    unittest.main()
