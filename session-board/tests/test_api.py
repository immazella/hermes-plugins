"""REST: /api/plugins/session-board/* — reading the board, manual changes (rules → 409), settings."""

import importlib.util
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

PKG = Path(__file__).resolve().parent.parent


def load_api():
    spec = importlib.util.spec_from_file_location("sb_test_api", PKG / "dashboard" / "plugin_api.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def make_state_db(path):
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, cwd TEXT, "
                 "git_repo_root TEXT, archived INTEGER NOT NULL DEFAULT 0, started_at REAL)")
    conn.executemany("INSERT INTO sessions VALUES (?,?,?,?,?,?,?)", [
        ("s1", "Birinci", "claude", "/Users/x/VaxOnVaxOff/web", "/Users/x/VaxOnVaxOff", 0, 1.0),
        ("s2", "İkinci", "gpt", "/tmp/notlar", None, 0, 2.0),
        ("old", "Arşivli", "claude", "/tmp", None, 1, 0.5),
    ])
    conn.execute("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, "
                 "timestamp REAL, reasoning TEXT, reasoning_content TEXT)")
    conn.executemany("INSERT INTO messages (session_id, role, timestamp, reasoning) VALUES (?,?,?,?)", [
        ("s1", "assistant", 103.0, "Checking whether the tooltip can stay open. More text."),
        ("s1", "assistant", 110.0, None),
        ("s1-alias", "assistant", 205.0, "Working out the API key api_key=abc123 handling."),
    ])
    conn.commit()
    conn.close()


class ApiBase(unittest.TestCase):
    def setUp(self):
        self.api = load_api()
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(self.conn.close)
        runtime = self.api.core("runtime")
        runtime.use_connection_for_tests(self.conn)
        self.addCleanup(runtime.use_connection_for_tests, None)
        self.store = runtime.get_store()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        db = os.path.join(tmp.name, "state.db")
        make_state_db(db)
        self.api.state_db_path = lambda: Path(db)
        app = FastAPI()
        app.include_router(self.api.router, prefix="/api/plugins/session-board")
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        # hermetic: never run the real detector (`defaults` subprocess / host locale) in API tests
        self.locale_detect = self.api.core("locale_detect")
        self.system_language = mock.Mock(return_value="en")
        patcher = mock.patch.object(self.locale_detect, "system_language", self.system_language)
        patcher.start()
        self.addCleanup(patcher.stop)

    def post(self, path, body):
        return self.client.post(f"/api/plugins/session-board{path}", json=body)


class Api(ApiBase):
    def test_board_returns_cards_meta_and_settings(self):
        self.store.ensure("s1")
        self.store.set_labels("s1", {"risk": "low"})
        r = self.post("/board", {"ids": ["s1", "s2"]})
        self.assertEqual(r.status_code, 200)
        data = r.json()
        self.assertIn("s1", data["cards"])
        self.assertNotIn("s2", data["cards"])
        self.assertEqual(data["meta"]["s1"]["project"], "VaxOnVaxOff")
        self.assertEqual(data["meta"]["s2"]["project"], "notlar")
        self.assertEqual(data["settings"]["wip_limit_review"], 3)
        card = data["cards"]["s1"]
        for key in ("stale", "classified", "time_in_state"):
            self.assertIn(key, card)
        self.assertEqual(data["archived"], [])

    def test_board_lists_archived_cards_only_on_request(self):
        self.store.ensure("old")
        data = self.post("/board", {"ids": [], "include_archived": True}).json()
        self.assertEqual([a["id"] for a in data["archived"]], ["old"])
        self.assertIn("old", data["cards"])

    def test_stage_drop_passes(self):
        self.store.ensure("s1")
        r = self.post("/cards/s1/stage", {"stage": "in-review"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["card"]["stage"], "in-review")
        self.assertTrue(self.store.get("s1")["manual_override"])

    def test_stage_drop_rejected_with_reason(self):
        self.store.ensure("s1")
        self.store.set_labels("s1", {"risk": "high"})
        self.store.set_state("s1", substate="writing", actor="auto")
        r = self.post("/cards/s1/stage", {"stage": "done"})
        self.assertEqual(r.status_code, 409)
        self.assertIn("in-review", r.json()["detail"])

    def test_substate_and_labels(self):
        r = self.post("/cards/s2/substate", {"substate": "changes-requested"})
        self.assertEqual(r.json()["card"]["stage"], "in-review")
        r = self.post("/cards/s2/labels", {"delegation": "autonomous", "risk": "high"})
        self.assertEqual(r.status_code, 409)
        r = self.post("/cards/s2/labels", {"work_type": "data", "risk": None})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["card"]["work_type"], "data")

    def test_settings_roundtrip_and_validation(self):
        r = self.client.put("/api/plugins/session-board/settings", json={"wip_limit_review": 4})
        self.assertEqual(r.json()["settings"]["wip_limit_review"], 4)
        r = self.client.put("/api/plugins/session-board/settings", json={"default_grouping": "renk"})
        self.assertEqual(r.status_code, 422)
        self.assertEqual(self.client.get("/api/plugins/session-board/settings").json()["settings"]["wip_limit_review"], 4)

    def test_language_setting_roundtrip_and_validation(self):
        url = "/api/plugins/session-board/settings"
        self.assertEqual(self.client.get(url).json()["settings"]["language"], "auto")
        r = self.client.put(url, json={"language": "en"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["settings"]["language"], "en")
        self.assertEqual(self.client.get(url).json()["settings"]["language"], "en")
        self.assertEqual(self.post("/board", {"ids": []}).json()["settings"]["language"], "en")
        r = self.client.put(url, json={"language": "de"})
        self.assertEqual(r.status_code, 422)
        self.assertIn("language", r.json()["detail"])
        self.assertEqual(self.client.get(url).json()["settings"]["language"], "en")

    def test_system_language_on_board_and_settings(self):
        self.system_language.return_value = "tr"
        url = "/api/plugins/session-board/settings"
        self.assertEqual(self.post("/board", {"ids": []}).json()["system_language"], "tr")
        got = self.client.get(url).json()
        self.assertEqual((got["system_language"], got["settings"]["language"]), ("tr", "auto"))
        self.assertEqual(self.client.put(url, json={"language": "en"}).json()["system_language"], "tr")
        self.assertNotIn("system_language", got["settings"])  # top level only, never a stored setting

    def test_unknown_system_language_is_null(self):
        self.system_language.return_value = None
        self.assertIsNone(self.post("/board", {"ids": []}).json()["system_language"])
        self.assertIsNone(self.client.get("/api/plugins/session-board/settings").json()["system_language"])

    def test_system_language_is_detected_off_the_event_loop(self):
        import asyncio
        seen = []

        def detect():
            try:
                asyncio.get_running_loop()
                seen.append("loop")
            except RuntimeError:
                seen.append("thread")
            return "tr"

        self.system_language.side_effect = detect
        self.assertEqual(self.post("/board", {"ids": []}).json()["system_language"], "tr")
        url = "/api/plugins/session-board/settings"
        self.assertEqual(self.client.get(url).json()["system_language"], "tr")
        self.assertEqual(self.client.put(url, json={"language": "en"}).json()["system_language"], "tr")
        self.assertEqual(seen, ["thread"] * 3)  # the (up to 4 s) detection never blocks the server's loop

    def test_turkish_aliases_are_normalized(self):
        r = self.post("/cards/s1/stage", {"stage": "incelemede"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual((r.json()["card"]["stage"], r.json()["card"]["substate"]), ("in-review", "written-not-reviewed"))
        r = self.post("/cards/s1/substate", {"substate": "duzeltme-istendi"})
        self.assertEqual(r.json()["card"]["substate"], "changes-requested")
        r = self.post("/cards/s1/labels", {"delegation": "yz-destekli", "risk": "orta", "verification": "goz",
                                           "work_type": "arastirma"})
        self.assertEqual(r.status_code, 200)
        card = r.json()["card"]
        self.assertEqual((card["delegation"], card["risk"], card["verification"], card["work_type"]),
                         ("ai-assisted", "medium", "visual", "research"))
        self.assertEqual(self.store.get("s1")["risk"], "medium")
        r = self.post("/cards/s1/labels", {"delegation": "otonom", "risk": "yuksek"})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"], "delegation 'autonomous' is not allowed while risk is 'high'")
        counts = self.post("/board", {"ids": ["s1"]}).json()["counts"]
        self.assertEqual(set(counts), {"idea", "defined", "with-ai", "in-review", "fixing", "done"})

    def test_badge_activity_setting_is_bool(self):
        get = lambda: self.client.get("/api/plugins/session-board/settings").json()["settings"]  # noqa: E731
        self.assertIs(get()["badge_activity"], True)
        r = self.client.put("/api/plugins/session-board/settings", json={"badge_activity": False})
        self.assertIs(r.json()["settings"]["badge_activity"], False)
        r = self.client.put("/api/plugins/session-board/settings", json={"badge_activity": "x"})
        self.assertEqual(r.status_code, 422)

    def test_board_card_has_activity_plan_turn_and_log(self):
        self.store.ensure("s1")
        self.store.update("s1", activity={"kind": "edit", "verb": "writing tests", "target": "a.py", "active": True,
                                          "at": 5.0}, plan=[{"id": "1", "content": "x", "status": "pending"}])
        self.store.set_turn("s1", files=["a.py"], tool_count=2, started_at=1.0)
        for i in range(10):
            self.store.log_activity("s1", {"kind": "read", "verb": "reading", "target": f"f{i}.py", "at": float(i)})
        card = self.post("/board", {"ids": ["s1"]}).json()["cards"]["s1"]
        self.assertEqual(card["activity"]["verb"], "writing tests")
        self.assertEqual(card["plan"][0]["status"], "pending")
        self.assertEqual((card["turn"]["file_count"], card["turn"]["tool_count"], card["turn"]["started_at"]),
                         (1, 2, 1.0))
        self.assertNotIn("files", card["turn"])  # full paths never reach the front end
        self.assertNotIn("log", card)  # a group summary instead of a flat list
        okuma = card["groups"]["groups"][0]
        self.assertEqual((card["groups"]["total"], okuma["group"], okuma["count"]), (10, "read", 10))
        self.assertEqual([i["text"] for i in okuma["items"]], [f"f{i}.py" for i in range(9, -1, -1)])  # full history (scrollable)

    def test_board_think_rows_get_reasoning_snippet(self):
        self.store.ensure("s1")
        self.store.add_alias("s1-alias", "s1")
        for at, ms in ((100.0, 3000), (108.0, 2000), (200.0, 5000), (300.0, 1000)):
            self.store.log_activity("s1", {"kind": "think", "verb": "thought", "target": "", "at": at, "ms": ms,
                                           "group": "thinking"})
        g = self.post("/board", {"ids": ["s1"]}).json()["cards"]["s1"]["groups"]
        texts = [i["text"] for i in g["groups"][0]["items"]]
        self.assertEqual(texts[3], "Checking whether the tooltip can stay open.")
        self.assertEqual(texts[2], "thought")  # the message has no reasoning text
        self.assertNotIn("abc123", texts[1])
        self.assertTrue(texts[1].startswith("Working out the API"), texts[1])
        self.assertEqual(texts[0], "thought")  # no matching message

    def test_board_groups_cover_last_50(self):
        self.store.ensure("s1")
        for i in range(60):
            self.store.log_activity("s1", {"kind": "edit", "verb": "writing code", "target": f"f{i}.py", "at": float(i),
                                           "group": "code", "added": 1, "removed": 0, "ok": True, "ms": 5})
        g = self.post("/board", {"ids": ["s1"]}).json()["cards"]["s1"]["groups"]
        self.assertEqual((g["total"], g["groups"][0]["added"], g["failed"]), (50, 50, 0))

    def test_missing_state_db_degrades(self):
        self.api.state_db_path = lambda: Path("/nonexistent/state.db")
        self.store.ensure("s1")
        data = self.post("/board", {"ids": ["s1"]}).json()
        self.assertEqual(data["meta"], {})
        self.assertIn("s1", data["cards"])
        self.assertEqual(data["subagents"], {})


def add_children(path, children, messages=()):
    """Add subagent sessions to state.db: (id, parent, title, started_at, ended_at, model_config)."""
    conn = sqlite3.connect(path)
    conn.execute("ALTER TABLE sessions ADD COLUMN parent_session_id TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN ended_at REAL")
    conn.execute("ALTER TABLE sessions ADD COLUMN model_config TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN end_reason TEXT")
    conn.execute("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT)")
    conn.executemany("INSERT INTO sessions (id, parent_session_id, title, started_at, ended_at, model_config) "
                     "VALUES (?,?,?,?,?,?)", children)
    conn.executemany("INSERT INTO messages (session_id, role, content) VALUES (?,?,?)", messages)
    conn.commit()
    conn.close()


def state_exec(path, sql, args=()):
    conn = sqlite3.connect(path)
    conn.execute(sql, args)
    conn.commit()
    conn.close()


class ApiSubagents(ApiBase):
    def setUp(self):
        super().setUp()
        self.db = str(self.api.state_db_path())
        d = lambda parent: '{"_delegate_from": "%s"}' % parent  # noqa: E731
        add_children(self.db, [
            ("c1", "s1", "Subagent: Testleri yaz", 10.0, 20.0, d("s1")),
            ("c2", "s1", "Subagent: İnceleme", 11.0, None, d("s1")),
            ("g1", "c1", "Subagent: Torun görev", 12.0, 13.0, d("c1")),
            ("comp", "s1", "Sıkıştırılmış devam", 14.0, None, None),
            ("c3", "s2", None, 15.0, 16.0, d("s2")),
        ], [("c1", "assistant", "ilk"), ("c1", "tool", "{}"), ("c1", "assistant", "Son özet " + "x" * 400),
            ("c3", "user", "Kartı olmayan ebeveynin görevi")])

    def test_board_backfills_subagents_from_state_db(self):
        self.store.ensure("s1")
        rows = {r["child_session_id"]: r for r in self.post("/board", {"ids": ["s1"]}).json()["subagents"]["s1"]}
        self.assertEqual(set(rows), {"c1", "c2", "g1"})  # a compaction continuation is not a subagent
        self.assertEqual(rows["c1"]["goal"], "Testleri yaz")
        self.assertEqual(rows["c1"]["status"], "completed")
        self.assertEqual(rows["c1"]["summary"], ("Son özet " + "x" * 400)[:300])
        self.assertEqual(rows["c1"]["tool_count"], 1)
        self.assertEqual(rows["c2"]["status"], "unknown")
        self.assertEqual((rows["g1"]["depth"], rows["g1"]["root_id"]), (2, "s1"))

    def test_backfill_keeps_live_rows(self):
        self.store.subagent_started("c2", parent_id="s1", goal="Canlı inceleme")
        rows = {r["child_session_id"]: r for r in self.post("/board", {"ids": ["s1"]}).json()["subagents"]["s1"]}
        self.assertEqual((rows["c2"]["goal"], rows["c2"]["status"]), ("Canlı inceleme", "running"))

    def test_running_row_with_ended_session_becomes_unknown(self):
        state_exec(self.db, "UPDATE sessions SET end_reason = 'ws_orphan_reap' WHERE id = 'c1'")
        self.store.subagent_started("c1", parent_id="s1", goal="Testleri yaz")
        rows = {r["child_session_id"]: r for r in self.post("/board", {"ids": ["s1"]}).json()["subagents"]["s1"]}
        self.assertEqual(rows["c1"]["status"], "unknown")

    def test_closed_child_awaiting_batch_finalize_stays_running(self):
        from unittest import mock
        patcher = mock.patch.object(self.api.time, "time", return_value=20.0 + 60)  # finished, siblings still running (1 min)
        patcher.start()
        self.addCleanup(patcher.stop)
        state_exec(self.db, "UPDATE sessions SET end_reason = 'agent_close' WHERE id = 'c1'")
        self.store.subagent_started("c1", parent_id="s1", goal="Testleri yaz")
        rows = {r["child_session_id"]: r for r in self.post("/board", {"ids": ["s1"]}).json()["subagents"]["s1"]}
        self.assertEqual(rows["c1"]["status"], "running")

    def test_closed_child_without_stop_for_long_becomes_unknown(self):
        state_exec(self.db, "UPDATE sessions SET end_reason = 'agent_close' WHERE id = 'c1'")
        self.store.subagent_started("c1", parent_id="s1", goal="Testleri yaz")
        rows = {r["child_session_id"]: r for r in self.post("/board", {"ids": ["s1"]}).json()["subagents"]["s1"]}
        self.assertEqual(rows["c1"]["status"], "unknown")  # ended_at=20 → long ago

    def test_compression_continuation_of_child_is_not_a_subagent(self):
        state_exec(self.db, "UPDATE sessions SET end_reason = 'compression' WHERE id = 'c1'")
        state_exec(self.db, "INSERT INTO sessions (id, parent_session_id, title, started_at, ended_at, model_config) "
                            "VALUES ('c1b', 'c1', 'Subagent: Testleri yaz #2', 21.0, NULL, ?)",
                   ('{"_delegate_from": "s1"}',))
        state_exec(self.db, "INSERT INTO sessions (id, parent_session_id, title, started_at, ended_at, model_config) "
                            "VALUES ('g2', 'c1b', 'Subagent: Devamdan torun', 22.0, 23.0, ?)",
                   ('{"_delegate_from": "c1b"}',))
        self.store.subagent_started("c1", parent_id="s1", goal="Testleri yaz")
        rows = {r["child_session_id"]: r for r in self.post("/board", {"ids": ["s1"]}).json()["subagents"]["s1"]}
        self.assertNotIn("c1b", rows)
        self.assertEqual(rows["c1"]["status"], "running")
        self.assertEqual((rows["g2"]["root_id"], rows["g2"]["depth"]), ("s1", 2))

    def test_many_requested_ids_still_backfill(self):
        ids = [f"x{i}" for i in range(600)] + ["s1"]
        rows = self.post("/board", {"ids": ids}).json()["subagents"]["s1"]
        self.assertEqual({r["child_session_id"] for r in rows}, {"c1", "c2", "g1"})

    def test_parent_without_card_still_lists_subagents(self):
        data = self.post("/board", {"ids": ["s2"]}).json()
        self.assertNotIn("s2", data["cards"])
        row = data["subagents"]["s2"][0]
        self.assertEqual((row["child_session_id"], row["goal"]), ("c3", "Kartı olmayan ebeveynin görevi"))


class FilesApi(ApiBase):
    def setUp(self):
        super().setUp()
        self.editor = self.api.editor
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = os.path.realpath(tmp.name)
        self.store.ensure("s1")

    def real_file(self, name="a.py"):
        path = os.path.join(self.tmp, name)
        with open(path, "w") as fh:
            fh.write("x")
        self.store.record_file("s1", path, "created")
        return path

    def test_list_files_with_display_dir(self):
        self.store.record_file("s1", "/Users/x/VaxOnVaxOff/web/src/a.py", "created")
        self.store.record_file("s1", "/Users/x/VaxOnVaxOff/top.md", "edited")
        home = str(Path.home())
        self.store.record_file("s1", home + "/notes/b.md", "media")
        r = self.client.get("/api/plugins/session-board/files/s1")
        self.assertEqual(r.status_code, 200)
        rows = {f["path"]: f for f in r.json()["files"]}
        a = rows["/Users/x/VaxOnVaxOff/web/src/a.py"]
        self.assertEqual((a["name"], a["dir"], a["kind"], a["exists"]), ("a.py", "web/src", "created", False))
        self.assertEqual(rows["/Users/x/VaxOnVaxOff/top.md"]["dir"], "")
        self.assertEqual(rows[home + "/notes/b.md"]["dir"], "~/notes")
        self.assertEqual(r.json()["session_id"], "s1")

    def test_list_unknown_session_is_empty(self):
        r = self.client.get("/api/plugins/session-board/files/nobody")
        self.assertEqual((r.status_code, r.json()["files"]), (200, []))

    def test_open_known_file_launches_code(self):
        path = self.real_file()
        with mock.patch.object(self.editor, "open_in_vscode", mock.Mock(return_value="code")) as opener:
            r = self.post("/files/s1/open", {"path": path})
        self.assertEqual((r.status_code, r.json()), (200, {"ok": True, "via": "code"}))
        opener.assert_called_once_with(path)

    def test_open_rejects_unknown_and_traversal_paths(self):
        path = self.real_file()
        tricky = os.path.join(os.path.dirname(path), "..", os.path.basename(self.tmp), os.path.basename(path))
        with mock.patch.object(self.editor, "open_in_vscode", mock.Mock(return_value="code")) as opener:
            self.assertEqual(self.post("/files/s1/open", {"path": "/etc/passwd"}).status_code, 404)
            self.assertEqual(self.post("/files/s1/open", {"path": tricky}).status_code, 404)
            self.assertEqual(self.post("/files/other/open", {"path": path}).status_code, 404)
            self.assertEqual(self.post("/files/s1/open", {}).status_code, 400)
        opener.assert_not_called()

    def test_open_missing_file_is_410(self):
        self.store.record_file("s1", os.path.join(self.tmp, "gone.py"), "created")
        with mock.patch.object(self.editor, "open_in_vscode", mock.Mock(return_value="code")) as opener:
            r = self.post("/files/s1/open", {"path": os.path.join(self.tmp, "gone.py")})
        self.assertEqual(r.status_code, 410)
        opener.assert_not_called()

    def test_open_launch_error_is_503(self):
        path = self.real_file()
        with mock.patch.object(self.editor, "open_in_vscode", mock.Mock(side_effect=OSError("nope"))):
            r = self.post("/files/s1/open", {"path": path})
        self.assertEqual((r.status_code, r.json()["detail"]), (503, "editor launch failed"))


class Editor(unittest.TestCase):
    def setUp(self):
        self.editor = load_api().editor

    def test_open_falls_back_when_code_missing_from_path(self):
        found = self.editor.find_code(which=lambda _: None, exists=lambda p: p == "/opt/homebrew/bin/code")
        self.assertEqual(found, "/opt/homebrew/bin/code")
        self.assertIsNone(self.editor.find_code(which=lambda _: None, exists=lambda p: False))
        self.assertEqual(self.editor.find_code(which=lambda _: "/x/code", exists=lambda p: False), "/x/code")
        calls = []

        def fake(argv, **kw):
            calls.append((argv, kw))

        self.assertEqual(self.editor.open_in_vscode("/x", popen=fake, find=lambda: None), "open")
        self.assertEqual(calls[-1][0], ["/usr/bin/open", "-a", "Visual Studio Code", "/x"])
        self.assertEqual(self.editor.open_in_vscode("/x", popen=fake, find=lambda: "/c/code"), "code")
        self.assertEqual(calls[-1][0], ["/c/code", "/x"])
        self.assertTrue(calls[-1][1]["start_new_session"])
        self.assertNotIn("shell", calls[-1][1])


if __name__ == "__main__":
    unittest.main()
