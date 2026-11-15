"""REST: /api/plugins/session-board/* — board okuma, elle değişiklik (kurallar 409), ayarlar."""

import importlib.util
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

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

    def post(self, path, body):
        return self.client.post(f"/api/plugins/session-board{path}", json=body)


class Api(ApiBase):
    def test_board_returns_cards_meta_and_settings(self):
        self.store.ensure("s1")
        self.store.set_labels("s1", {"risk": "dusuk"})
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
        r = self.post("/cards/s1/stage", {"stage": "incelemede"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["card"]["stage"], "incelemede")
        self.assertTrue(self.store.get("s1")["manual_override"])

    def test_stage_drop_rejected_with_reason(self):
        self.store.ensure("s1")
        self.store.set_labels("s1", {"risk": "yuksek"})
        self.store.set_state("s1", substate="yaziliyor", actor="auto")
        r = self.post("/cards/s1/stage", {"stage": "bitti"})
        self.assertEqual(r.status_code, 409)
        self.assertIn("incelemede", r.json()["detail"])

    def test_substate_and_labels(self):
        r = self.post("/cards/s2/substate", {"substate": "duzeltme-istendi"})
        self.assertEqual(r.json()["card"]["stage"], "incelemede")
        r = self.post("/cards/s2/labels", {"delegation": "otonom", "risk": "yuksek"})
        self.assertEqual(r.status_code, 409)
        r = self.post("/cards/s2/labels", {"work_type": "veri", "risk": None})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["card"]["work_type"], "veri")

    def test_settings_roundtrip_and_validation(self):
        r = self.client.put("/api/plugins/session-board/settings", json={"wip_limit_review": 4})
        self.assertEqual(r.json()["settings"]["wip_limit_review"], 4)
        r = self.client.put("/api/plugins/session-board/settings", json={"default_grouping": "renk"})
        self.assertEqual(r.status_code, 422)
        self.assertEqual(self.client.get("/api/plugins/session-board/settings").json()["settings"]["wip_limit_review"], 4)

    def test_missing_state_db_degrades(self):
        self.api.state_db_path = lambda: Path("/nonexistent/state.db")
        self.store.ensure("s1")
        data = self.post("/board", {"ids": ["s1"]}).json()
        self.assertEqual(data["meta"], {})
        self.assertIn("s1", data["cards"])
        self.assertEqual(data["subagents"], {})


def add_children(path, children, messages=()):
    """state.db'ye alt ajan oturumları: (id, parent, title, started_at, ended_at, model_config)."""
    conn = sqlite3.connect(path)
    conn.execute("ALTER TABLE sessions ADD COLUMN parent_session_id TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN ended_at REAL")
    conn.execute("ALTER TABLE sessions ADD COLUMN model_config TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN end_reason TEXT")
    conn.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT)")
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
        self.assertEqual(set(rows), {"c1", "c2", "g1"})  # sıkıştırma devamı alt ajan değil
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
        patcher = mock.patch.object(self.api.time, "time", return_value=20.0 + 60)  # bitti, kardeşler sürüyor (1 dk)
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
        self.assertEqual(rows["c1"]["status"], "unknown")  # ended_at=20 → çok eski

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


if __name__ == "__main__":
    unittest.main()
