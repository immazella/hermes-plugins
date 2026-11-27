"""Agent tools and hook adapters (Hermes kwargs → Deriver)."""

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
        out = self.call(tools.session_classify, {"delegation": "ai-assisted", "risk": "medium",
                                                 "verification": "visual", "work_type": "code"})
        self.assertTrue(out["ok"])
        card = self.store.get("s1")
        self.assertEqual((card["delegation"], card["risk"], card["verification"], card["work_type"]),
                         ("ai-assisted", "medium", "visual", "code"))

    def test_classify_rejects_autonomous_high_risk(self):
        out = self.call(tools.session_classify, {"delegation": "autonomous", "risk": "high", "verification": "test"})
        self.assertFalse(out["ok"])
        self.assertIn("autonomous", out["error"])

    def test_define_writes_criteria_and_moves_to_defined(self):
        out = self.call(tools.session_define, {"acceptance_criteria": "pytest yeşil", "context_refs": ["a.py"]})
        self.assertTrue(out["ok"])
        card = self.store.get("s1")
        self.assertEqual((card["stage"], card["acceptance_criteria"], card["context_refs"]),
                         ("defined", "pytest yeşil", ["a.py"]))

    def test_define_stores_topic_and_purpose(self):
        out = self.call(tools.session_define, {"acceptance_criteria": "özet akışı çalıştı", "context_refs": [],
                                               "topic": "  Paywall  ", "purpose": "Ücretli haberleri\n yasal özetlemek"})
        self.assertTrue(out["ok"])
        card = self.store.get("s1")
        self.assertEqual((card["topic"], card["purpose"]), ("Paywall", "Ücretli haberleri yasal özetlemek"))

    def test_define_keeps_a_long_topic_whole_on_one_line(self):
        self.call(tools.session_define, {"acceptance_criteria": "x", "context_refs": [],
                                         "topic": "  Bülten   kaynakları\nve RSS  "})
        self.assertEqual(self.store.get("s1")["topic"], "Bülten kaynakları ve RSS")

    def test_define_schema_asks_for_a_short_topic(self):
        desc = tools.SCHEMAS["session_define"]["parameters"]["properties"]["topic"]["description"]
        self.assertIn("short", desc)
        self.assertNotIn("≤", desc)

    def test_define_caps_purpose(self):
        self.call(tools.session_define, {"acceptance_criteria": "x", "context_refs": [],
                                         "topic": "Çok uzun bir konu etiketi burada", "purpose": "a" * 400})
        card = self.store.get("s1")
        self.assertEqual(card["topic"], "Çok uzun bir konu etiketi burada")
        self.assertLessEqual(len(card["purpose"]), tools.PURPOSE_MAX)

    def test_redefine_without_topic_keeps_the_old_one(self):
        self.call(tools.session_define, {"acceptance_criteria": "x", "context_refs": [], "topic": "Prototip",
                                         "purpose": "Telefonda denemek"})
        self.call(tools.session_define, {"acceptance_criteria": "y", "context_refs": []})
        card = self.store.get("s1")
        self.assertEqual((card["topic"], card["purpose"], card["acceptance_criteria"]),
                         ("Prototip", "Telefonda denemek", "y"))

    def test_define_schema_asks_for_topic(self):
        props = tools.SCHEMAS["session_define"]["parameters"]["properties"]
        self.assertIn("topic", props)
        self.assertIn("purpose", props)
        self.assertIn("topic", tools.SCHEMAS["session_define"]["parameters"]["required"])

    def test_define_requires_criteria(self):
        self.assertFalse(self.call(tools.session_define, {"acceptance_criteria": "  ", "context_refs": []})["ok"])

    def test_set_substate_with_note(self):
        out = self.call(tools.session_set_substate, {"substate": "awaiting-info", "note": "hangi DB?"})
        self.assertTrue(out["ok"])
        card = self.store.get("s1")
        self.assertEqual((card["substate"], card["note"]), ("awaiting-info", "hangi DB?"))

    def test_agent_cannot_approve(self):
        self.store.set_state("s1", substate="written-not-reviewed", actor="auto")
        out = self.call(tools.session_set_substate, {"substate": "approved"})
        self.assertFalse(out["ok"])
        self.assertEqual(self.store.get("s1")["stage"], "in-review")

    def test_missing_session_id(self):
        self.assertFalse(self.call(tools.session_set_substate, {"substate": "reading"}, sid=None)["ok"])

    def test_turkish_aliases_are_normalized(self):
        out = self.call(tools.session_classify, {"delegation": "yz-yapar-ben-onaylarim", "risk": "dusuk",
                                                 "verification": "kaynak", "work_type": "veri"})
        self.assertTrue(out["ok"])
        self.assertEqual(out["labels"], {"delegation": "ai-does-human-approves", "risk": "low",
                                         "verification": "sources", "work_type": "data"})
        out = self.call(tools.session_set_substate, {"substate": "bilgi-bekliyor"})
        self.assertEqual((out["stage"], out["substate"]), ("idea", "awaiting-info"))
        self.assertEqual(self.store.get("s1")["substate"], "awaiting-info")
        out = self.call(tools.session_classify, {"delegation": "otonom", "risk": "yuksek", "verification": "test"})
        self.assertEqual(out["error"], "delegation 'autonomous' is not allowed while risk is 'high'")
        self.assertFalse(self.call(tools.session_set_substate, {"substate": "onaylandi"})["ok"])  # alias of approved

    def test_schemas_use_english_ids_only(self):
        text = json.dumps(tools.SCHEMAS, ensure_ascii=False)
        for old in ("okunuyor", "bilgi-bekliyor", "yuksek", "otonom", "dusuk", "goz", "kaynak", "uzman", "arastirma",
                    "tasarim", "fikir", "tanimli", "yz-"):
            self.assertNotIn(old, text)
        enum = tools.SCHEMAS["session_classify"]["parameters"]["properties"]["risk"]["enum"]
        self.assertEqual(enum, ["low", "medium", "high"])
        self.assertNotIn("approved", tools.SCHEMAS["session_set_substate"]["parameters"]["properties"]["substate"]["enum"])

    def test_schemas_name_the_tools(self):
        self.assertEqual({s["name"] for s in tools.SCHEMAS.values()},
                         {"session_set_substate", "session_classify", "session_define", "session_process_note"})


class HookAdapters(unittest.TestCase):
    def setUp(self):
        self.store = new_store(self)
        self.h = hooks.make_hooks(lambda: Deriver(self.store))

    def test_full_turn_through_hook_kwargs(self):
        h = self.h
        h["pre_llm_call"](session_id="s1", user_message="yap", conversation_history=[], is_first_turn=True,
                          model="m", platform="desktop", parent_session_id=None, telemetry_schema_version="x")
        h["pre_tool_call"](tool_name="read_file", args={"path": "a"}, task_id="", session_id="s1", tool_call_id="t")
        self.assertEqual(self.store.get("s1")["substate"], "reading")
        h["on_stream_delta"](delta="Tamam", kind="text", session_id="s1", turn_id="u", iteration=1)
        self.assertEqual(self.store.get("s1")["substate"], "read-not-written")
        h["post_llm_call"](session_id="s1", user_message="yap", assistant_response="done", model="m")
        self.assertEqual(self.store.get("s1")["stage"], "in-review")

    def test_reasoning_delta_is_not_text(self):
        self.h["pre_llm_call"](session_id="s1", model="m")
        self.h["on_stream_delta"](delta="hmm", kind="reasoning", session_id="s1")
        self.assertEqual(self.store.get("s1")["substate"], "reading")

    def test_human_input_and_compaction_kwargs(self):
        h = self.h
        h["pre_llm_call"](session_id="s1", model="m")
        h["on_human_input_request"](kind="clarify", request_id="r", session_id="s1", session_key="k",
                                    platform="desktop", prompt="?")
        self.assertEqual(self.store.get("s1")["substate"], "awaiting-info")
        h["on_human_input_resolved"](kind="clarify", request_id="r", session_id="s1", outcome="submitted")
        self.assertEqual(self.store.get("s1")["substate"], "reading")
        h["post_compaction"](session_id="s2", old_session_id="s1", kind="auto")
        self.assertEqual(self.store.resolve("s2"), "s1")

    def test_post_tool_call_and_api_error_kwargs(self):
        h = self.h
        h["pre_llm_call"](session_id="s1", model="m")
        h["post_tool_call"](tool_name="web_extract", args={}, result='{"error": "403 Forbidden"}', session_id="s1",
                            status="error", error_message="403 Forbidden", duration_ms=3)
        self.assertEqual(self.store.get("s1")["substate"], "awaiting-access")
        h["pre_tool_call"](tool_name="read_file", args={}, session_id="s1")
        h["api_request_error"](session_id="s1", status_code=403, reason="x")
        self.assertEqual(self.store.get("s1")["substate"], "awaiting-access")

    def test_pre_llm_call_injects_reminder_context(self):
        out = self.h["pre_llm_call"](session_id="s1", user_message="yap", model="m", is_first_turn=True)
        self.assertIn("session_classify", out["context"])
        self.store.set_labels("s1", {"delegation": "human", "risk": "low", "verification": "visual"})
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
