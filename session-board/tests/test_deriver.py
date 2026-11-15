"""Otomatik türetme: her kural için bir senaryo + override, alt ajan, alias, yeniden yazım kilidi."""

import json
import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core.deriver import Deriver  # noqa: E402
from session_board_core.store import Store  # noqa: E402


def setup(case, **labels):
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    case.addCleanup(conn.close)
    store = Store(conn)
    d = Deriver(store)
    d.on_user_message("s1", model="claude")
    if labels:
        store.set_labels("s1", labels)
    return store, d


def ok(exit_code=0, output=""):
    return json.dumps({"output": output, "exit_code": exit_code, "error": None})


class ReadOnly(unittest.TestCase):
    def test_only_read_tools_means_reading(self):
        store, d = setup(self)
        d.on_tool_start("s1", "read_file", {"path": "a.py"})
        d.on_tool_start("s1", "search_files", {"pattern": "x"})
        card = store.get("s1")
        self.assertEqual((card["stage"], card["substate"]), ("yapay-zekada", "okunuyor"))

    def test_model_and_last_tool_recorded(self):
        store, d = setup(self)
        d.on_tool_start("s1", "read_file", {"path": "a.py"})
        self.assertEqual(store.get("s1")["model_tool"], "claude · read_file")


class ReadNotWritten(unittest.TestCase):
    def test_text_after_reads_without_writes(self):
        store, d = setup(self)
        d.on_tool_start("s1", "read_file", {"path": "a.py"})
        d.on_text("s1")
        self.assertEqual(store.get("s1")["substate"], "okundu-yazilmadi")

    def test_text_after_a_write_keeps_writing(self):
        store, d = setup(self)
        d.on_tool_start("s1", "write_file", {"path": "a.py"})
        d.on_text("s1")
        self.assertEqual(store.get("s1")["substate"], "yaziliyor")


class Writing(unittest.TestCase):
    def test_first_write_tool_means_writing(self):
        for tool, args in (("write_file", {"path": "a"}), ("patch", {"path": "a"}), ("terminal", {"command": "ls"})):
            store, d = setup(self)
            d.on_tool_start("s1", "read_file", {"path": "a"})
            d.on_tool_start("s1", tool, args)
            self.assertEqual(store.get("s1")["substate"], "yaziliyor", tool)

    def test_read_after_write_stays_writing(self):
        store, d = setup(self)
        d.on_tool_start("s1", "patch", {"path": "a"})
        d.on_tool_start("s1", "read_file", {"path": "a"})
        self.assertEqual(store.get("s1")["substate"], "yaziliyor")


class WrittenNotTested(unittest.TestCase):
    def test_turn_end_with_write_and_no_test_stays_in_ai(self):
        store, d = setup(self)
        d.on_tool_start("s1", "write_file", {"path": "a"})
        d.on_turn_end("s1")
        card = store.get("s1")
        self.assertEqual((card["stage"], card["substate"]), ("yapay-zekada", "yazildi-test-edilmedi"))


class Waiting(unittest.TestCase):
    def test_approval_prompt_then_restore(self):
        store, d = setup(self)
        d.on_tool_start("s1", "terminal", {"command": "rm -rf build"})
        d.on_human_input("s1", "approval", "r1")
        card = store.get("s1")
        self.assertEqual((card["stage"], card["substate"]), ("yapay-zekada", "onay-bekliyor"))
        d.on_human_input_resolved("", "r1")
        self.assertEqual(store.get("s1")["substate"], "yaziliyor")

    def test_clarify_means_info_waiting(self):
        store, d = setup(self)
        d.on_human_input("s1", "clarify", "r2")
        self.assertEqual(store.get("s1")["substate"], "bilgi-bekliyor")

    def test_api_auth_error_means_access_waiting_and_survives_turn_end(self):
        store, d = setup(self)
        d.on_api_error("s1", 401)
        d.on_turn_end("s1")
        self.assertEqual(store.get("s1")["substate"], "erisim-bekliyor")

    def test_tool_permission_error_means_access_waiting(self):
        store, d = setup(self)
        d.on_tool_start("s1", "terminal", {"command": "cat /etc/x"})
        d.on_tool_end("s1", "terminal", {"command": "cat /etc/x"}, ok(1, "cat: Permission denied"))
        self.assertEqual(store.get("s1")["substate"], "erisim-bekliyor")

    def test_server_error_is_not_access_waiting(self):
        store, d = setup(self)
        d.on_api_error("s1", 500)
        self.assertEqual(store.get("s1")["substate"], "okunuyor")


class TurnEndReview(unittest.TestCase):
    def test_turn_end_with_output_goes_to_review(self):
        store, d = setup(self)
        d.on_tool_start("s1", "read_file", {"path": "a"})
        d.on_text("s1")
        d.on_turn_end("s1")
        card = store.get("s1")
        self.assertEqual((card["stage"], card["substate"]), ("incelemede", "yazildi-incelenmedi"))

    def test_failed_tests_go_to_review(self):
        store, d = setup(self, risk="dusuk", verification="test", delegation="otonom")
        d.on_tool_start("s1", "terminal", {"command": "python -m pytest"})
        d.on_tool_end("s1", "terminal", {"command": "python -m pytest"}, ok(1, "1 failed"))
        d.on_turn_end("s1")
        self.assertEqual(store.get("s1")["stage"], "incelemede")


class AutoDone(unittest.TestCase):
    def test_low_risk_passing_tests_go_straight_to_done(self):
        store, d = setup(self, risk="dusuk", verification="test", delegation="otonom")
        d.on_tool_start("s1", "patch", {"path": "a"})
        d.on_tool_start("s1", "terminal", {"command": "npm test"})
        d.on_tool_end("s1", "terminal", {"command": "npm test"}, ok(0, "all passed"))
        d.on_turn_end("s1")
        card = store.get("s1")
        self.assertEqual((card["stage"], card["substate"]), ("bitti", "onaylandi"))

    def test_medium_risk_passing_tests_still_need_review(self):
        store, d = setup(self, risk="orta", verification="test", delegation="otonom")
        d.on_tool_start("s1", "terminal", {"command": "pytest -q"})
        d.on_tool_end("s1", "terminal", {"command": "pytest -q"}, ok(0))
        d.on_turn_end("s1")
        self.assertEqual(store.get("s1")["stage"], "incelemede")


class Correction(unittest.TestCase):
    def test_user_message_after_review_starts_correction_round(self):
        store, d = setup(self)
        d.on_text("s1")
        d.on_turn_end("s1")
        d.on_user_message("s1", model="claude")
        card = store.get("s1")
        self.assertEqual((card["stage"], card["substate"], card["rounds"]), ("duzeltmede", "okunuyor", 1))

    def test_third_correction_returns_to_idea_and_locks(self):
        store, d = setup(self)
        for _ in range(3):
            d.on_text("s1")
            d.on_turn_end("s1")
            d.on_user_message("s1", model="claude")
        card = store.get("s1")
        self.assertEqual(card["stage"], "fikir")
        self.assertTrue(card["needs_rewrite"])
        d.on_tool_start("s1", "write_file", {"path": "a"})
        d.on_turn_end("s1")
        self.assertEqual(store.get("s1")["stage"], "fikir")


class ManualOverride(unittest.TestCase):
    def test_override_blocks_derivation_until_next_user_message(self):
        store, d = setup(self)
        store.user_set_stage("s1", "tanimli")
        d.on_tool_start("s1", "write_file", {"path": "a"})
        d.on_turn_end("s1")
        card = store.get("s1")
        self.assertEqual(card["stage"], "tanimli")
        self.assertTrue(card["manual_override"])
        d.on_user_message("s1", model="claude")
        card = store.get("s1")
        self.assertFalse(card["manual_override"])
        self.assertEqual(card["stage"], "yapay-zekada")


class Identity(unittest.TestCase):
    def test_subagent_session_gets_no_card(self):
        store, d = setup(self)
        d.on_user_message("child", parent_session_id="s1", model="claude")
        d.on_tool_start("child", "write_file", {"path": "a"})
        self.assertIsNone(store.get("child"))

    def test_compacted_session_writes_to_root(self):
        store, d = setup(self)
        d.on_compaction("s1", "s1b")
        d.on_user_message("s1b", parent_session_id="s1", model="claude")
        d.on_tool_start("s1b", "write_file", {"path": "a"})
        self.assertEqual(store.get("s1")["substate"], "yaziliyor")
        self.assertIsNone(store.conn.execute("SELECT 1 FROM cards WHERE session_id='s1b'").fetchone())

    def test_unknown_tool_is_ignored(self):
        store, d = setup(self)
        d.on_tool_start("s1", "todo", {})
        self.assertEqual(store.get("s1")["substate"], "okunuyor")

    def test_custom_tool_lists_from_settings(self):
        store, d = setup(self)
        store.set_settings({"write_tools": ["my_writer"], "read_tools": ["my_reader"]})
        d.on_tool_start("s1", "write_file", {"path": "a"})
        self.assertEqual(store.get("s1")["substate"], "okunuyor")
        d.on_tool_start("s1", "my_writer", {})
        self.assertEqual(store.get("s1")["substate"], "yaziliyor")


class ClassificationReminder(unittest.TestCase):
    def test_unclassified_session_gets_reminder(self):
        store = Store(self._conn())
        d = Deriver(store)
        text = d.on_user_message("s1", model="m")
        self.assertIn("session_classify", text)
        self.assertIn("session_define", text)

    def test_classified_with_criteria_gets_no_reminder(self):
        store = Store(self._conn())
        d = Deriver(store)
        d.on_user_message("s1", model="m")
        store.set_labels("s1", {"delegation": "ben", "risk": "dusuk", "verification": "goz"})
        store.define("s1", "kriter", [])
        self.assertIsNone(d.on_user_message("s1", model="m"))

    def test_classified_without_criteria_reminds_only_define(self):
        store = Store(self._conn())
        d = Deriver(store)
        d.on_user_message("s1", model="m")
        store.set_labels("s1", {"delegation": "ben", "risk": "dusuk", "verification": "goz"})
        text = d.on_user_message("s1", model="m")
        self.assertIn("session_define", text)
        self.assertNotIn("session_classify(", text)

    def test_reminder_stops_after_three_turns(self):
        store = Store(self._conn())
        d = Deriver(store)
        texts = [d.on_user_message("s1", model="m") for _ in range(4)]
        self.assertEqual([t is not None for t in texts], [True, True, True, False])

    def test_subagent_gets_no_reminder(self):
        store = Store(self._conn())
        d = Deriver(store)
        self.assertIsNone(d.on_user_message("child", parent_session_id="p", model="m"))

    def _conn(self):
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(conn.close)
        return conn


if __name__ == "__main__":
    unittest.main()
