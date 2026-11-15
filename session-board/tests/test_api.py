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


class Api(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
