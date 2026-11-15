"""Ajan araçları ve kanca adaptörleri (Hermes kwargs → Deriver)."""

import json
import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import hooks, tools  # noqa: E402
from session_board_core.deriver import Deriver  # noqa: E402
from session_board_core.store import Store  # noqa: E402


def new_store(case):
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    case.addCleanup(conn.close)
    return Store(conn)


class Tools(unittest.TestCase):
    def setUp(self):
        self.store = new_store(self)
        self.call = lambda fn, args, sid="s1": json.loads(fn(self.store, args, session_id=sid))

    def test_classify_sets_labels(self):
        out = self.call(tools.session_classify, {"delegation": "yz-destekli", "risk": "orta",
                                                 "verification": "goz", "work_type": "kod"})
        self.assertTrue(out["ok"])
        card = self.store.get("s1")
        self.assertEqual((card["delegation"], card["risk"], card["verification"], card["work_type"]),
                         ("yz-destekli", "orta", "goz", "kod"))

    def test_classify_rejects_autonomous_high_risk(self):
        out = self.call(tools.session_classify, {"delegation": "otonom", "risk": "yuksek", "verification": "test"})
        self.assertFalse(out["ok"])
        self.assertIn("otonom", out["error"])

    def test_define_writes_criteria_and_moves_to_defined(self):
        out = self.call(tools.session_define, {"acceptance_criteria": "pytest yeşil", "context_refs": ["a.py"]})
        self.assertTrue(out["ok"])
        card = self.store.get("s1")
        self.assertEqual((card["stage"], card["acceptance_criteria"], card["context_refs"]),
                         ("tanimli", "pytest yeşil", ["a.py"]))

    def test_define_requires_criteria(self):
        self.assertFalse(self.call(tools.session_define, {"acceptance_criteria": "  ", "context_refs": []})["ok"])

    def test_set_substate_with_note(self):
        out = self.call(tools.session_set_substate, {"substate": "bilgi-bekliyor", "note": "hangi DB?"})
        self.assertTrue(out["ok"])
        card = self.store.get("s1")
        self.assertEqual((card["substate"], card["note"]), ("bilgi-bekliyor", "hangi DB?"))

    def test_agent_cannot_approve(self):
        self.store.set_state("s1", substate="yazildi-incelenmedi", actor="auto")
        out = self.call(tools.session_set_substate, {"substate": "onaylandi"})
        self.assertFalse(out["ok"])
        self.assertEqual(self.store.get("s1")["stage"], "incelemede")

    def test_missing_session_id(self):
        self.assertFalse(self.call(tools.session_set_substate, {"substate": "okunuyor"}, sid=None)["ok"])

    def test_schemas_name_the_tools(self):
        self.assertEqual({s["name"] for s in tools.SCHEMAS.values()},
                         {"session_set_substate", "session_classify", "session_define"})


class HookAdapters(unittest.TestCase):
    def setUp(self):
        self.store = new_store(self)
        self.h = hooks.make_hooks(lambda: Deriver(self.store))

    def test_full_turn_through_hook_kwargs(self):
        h = self.h
        h["pre_llm_call"](session_id="s1", user_message="yap", conversation_history=[], is_first_turn=True,
                          model="m", platform="desktop", parent_session_id=None, telemetry_schema_version="x")
        h["pre_tool_call"](tool_name="read_file", args={"path": "a"}, task_id="", session_id="s1", tool_call_id="t")
        self.assertEqual(self.store.get("s1")["substate"], "okunuyor")
        h["on_stream_delta"](delta="Tamam", kind="text", session_id="s1", turn_id="u", iteration=1)
        self.assertEqual(self.store.get("s1")["substate"], "okundu-yazilmadi")
        h["post_llm_call"](session_id="s1", user_message="yap", assistant_response="bitti", model="m")
        self.assertEqual(self.store.get("s1")["stage"], "incelemede")

    def test_reasoning_delta_is_not_text(self):
        self.h["pre_llm_call"](session_id="s1", model="m")
        self.h["on_stream_delta"](delta="hmm", kind="reasoning", session_id="s1")
        self.assertEqual(self.store.get("s1")["substate"], "okunuyor")

    def test_human_input_and_compaction_kwargs(self):
        h = self.h
        h["pre_llm_call"](session_id="s1", model="m")
        h["on_human_input_request"](kind="clarify", request_id="r", session_id="s1", session_key="k",
                                    platform="desktop", prompt="?")
        self.assertEqual(self.store.get("s1")["substate"], "bilgi-bekliyor")
        h["on_human_input_resolved"](kind="clarify", request_id="r", session_id="s1", outcome="submitted")
        self.assertEqual(self.store.get("s1")["substate"], "okunuyor")
        h["post_compaction"](session_id="s2", old_session_id="s1", kind="auto")
        self.assertEqual(self.store.resolve("s2"), "s1")

    def test_post_tool_call_and_api_error_kwargs(self):
        h = self.h
        h["pre_llm_call"](session_id="s1", model="m")
        h["post_tool_call"](tool_name="web_extract", args={}, result='{"error": "403 Forbidden"}', session_id="s1",
                            status="error", error_message="403 Forbidden", duration_ms=3)
        self.assertEqual(self.store.get("s1")["substate"], "erisim-bekliyor")
        h["pre_tool_call"](tool_name="read_file", args={}, session_id="s1")
        h["api_request_error"](session_id="s1", status_code=403, reason="x")
        self.assertEqual(self.store.get("s1")["substate"], "erisim-bekliyor")

    def test_pre_llm_call_injects_reminder_context(self):
        out = self.h["pre_llm_call"](session_id="s1", user_message="yap", model="m", is_first_turn=True)
        self.assertIn("session_classify", out["context"])
        self.store.set_labels("s1", {"delegation": "ben", "risk": "dusuk", "verification": "goz"})
        self.store.define("s1", "kriter", [])
        self.assertIsNone(self.h["pre_llm_call"](session_id="s1", user_message="devam", model="m"))

    def test_adapters_never_raise(self):
        def broken():
            raise RuntimeError("db gone")
        h = hooks.make_hooks(broken)
        for name, fn in h.items():
            self.assertIsNone(fn(session_id="s1", tool_name="x", args={}, kind="text", delta="a"), name)


if __name__ == "__main__":
    unittest.main()
