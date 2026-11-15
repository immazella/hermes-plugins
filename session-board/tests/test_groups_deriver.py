"""Action groups — from hooks to the log: group, duration, ✓/✗, line delta, thinking/reply rows."""

import json
import os
import sqlite3
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import hooks  # noqa: E402
from session_board_core.deriver import Deriver  # noqa: E402
from session_board_core.store import Store  # noqa: E402


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


class Base(unittest.TestCase):
    def setUp(self):
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(conn.close)
        self.clock = Clock()
        self.store = Store(conn, now=self.clock)
        self.d = Deriver(self.store)
        self.d.on_user_message("s1", model="claude")
        self.h = hooks.make_hooks(lambda: self.d, resolve_session_key=lambda k: None)

    def log(self):
        return self.store.activity_log("s1", limit=100)


class ToolRows(Base):
    def test_group_delta_duration_and_ok_by_tool_call_id(self):
        self.h["pre_tool_call"](session_id="s1", tool_name="patch", tool_call_id="c1",
                                args={"path": "/r/app/x.py", "old_string": "a\nb", "new_string": "a\nc\nd"})
        row = self.log()[-1]
        self.assertEqual((row["grp"], row["added"], row["removed"], row["ok"], row["ms"]), ("code", 2, 1, None, None))
        self.assertEqual(self.store.get("s1")["activity"]["group"], "code")
        self.h["post_tool_call"](session_id="s1", tool_name="patch", tool_call_id="c1", args={}, result='{"success": true}',
                                 duration_ms=120, status="ok")
        row = self.log()[-1]
        self.assertEqual((row["ok"], row["ms"]), (True, 120))

    def test_failure_and_parallel_calls_matched_by_id(self):
        self.h["pre_tool_call"](session_id="s1", tool_name="terminal", tool_call_id="a", args={"command": "ls"})
        self.h["pre_tool_call"](session_id="s1", tool_name="terminal", tool_call_id="b", args={"command": "psql x"})
        self.h["post_tool_call"](session_id="s1", tool_name="terminal", tool_call_id="b", args={},
                                 result=json.dumps({"output": "", "exit_code": 2}), duration_ms=800, status="ok")
        self.h["post_tool_call"](session_id="s1", tool_name="terminal", tool_call_id="a", args={},
                                 result=json.dumps({"output": "", "exit_code": 0}), duration_ms=10, status="ok")
        rows = {r["target"]: r for r in self.log()}
        self.assertEqual((rows["ls"]["ok"], rows["ls"]["ms"], rows["ls"]["grp"]), (True, 10, "read"))
        self.assertEqual((rows["psql x"]["ok"], rows["psql x"]["ms"], rows["psql x"]["grp"]), (False, 800, "run"))

    def test_without_ids_fifo_and_clock_duration(self):
        self.d.on_tool_start("s1", "read_file", {"path": "a.py"})
        self.clock.t = 1002.5
        self.d.on_tool_end("s1", "read_file", {"path": "a.py"}, '{"content": "x"}')
        row = self.log()[-1]
        self.assertEqual((row["ok"], row["ms"]), (True, 2500))

    def test_test_row_keeps_result_and_ok(self):
        cmd = {"command": "python -m unittest"}
        self.h["pre_tool_call"](session_id="s1", tool_name="terminal", tool_call_id="t", args=cmd)
        self.h["post_tool_call"](session_id="s1", tool_name="terminal", tool_call_id="t", args=cmd,
                                 result=json.dumps({"output": "Ran 5 tests\n\nFAILED (failures=1)", "exit_code": 1}),
                                 duration_ms=4100, status="ok")
        row = self.log()[-1]
        self.assertEqual((row["grp"], row["ok"], row["ms"]), ("test", False, 4100))
        self.assertEqual(row["result"], {"passed": 4, "total": 5, "ok": False})

    def test_vault_write_is_memory(self):
        with mock.patch.dict(os.environ, {"BEYIN_VAULT": "/v/cr7"}):
            self.d.on_tool_start("s1", "write_file", {"path": "/v/cr7/Log/x.md", "content": "a"})
        self.assertEqual(self.log()[-1]["grp"], "memory")

    def test_heredoc_test_pattern_does_not_count_as_test(self):
        cmd = {"command": "cat > t.sh <<'EOF'\npython -m unittest\nEOF\nls"}
        self.d.on_tool_start("s1", "terminal", cmd)
        self.d.on_tool_end("s1", "terminal", cmd, json.dumps({"output": "", "exit_code": 0}))
        self.assertFalse(self.store.turn("s1")["saw_test"])


class ModelRows(Base):
    def test_thinking_logged_when_tool_starts(self):
        self.h["pre_api_request"](session_id="s1")
        self.assertEqual(self.store.get("s1")["activity"]["group"], "thinking")
        self.clock.t = 1012.0
        self.h["pre_tool_call"](session_id="s1", tool_name="read_file", args={"path": "a.py"})
        think, read = self.log()
        self.assertEqual((think["kind"], think["verb"], think["grp"], think["at"], think["ms"]),
                         ("think", "thought", "thinking", 1000.0, 12000))
        self.assertEqual(read["grp"], "read")

    def test_reply_after_thinking_and_turn_end(self):
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 1005.0
        self.h["on_stream_delta"](session_id="s1", kind="text", delta="Merhaba")
        self.clock.t = 1008.0
        self.d.on_turn_end("s1")
        rows = self.log()
        self.assertEqual([(r["verb"], r["ms"]) for r in rows], [("thought", 5000), ("replied", 3000)])

    def test_consecutive_thinking_merges(self):
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 1004.0
        self.d.on_turn_end("s1")
        self.clock.t = 1006.0
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 1010.0
        self.h["pre_tool_call"](session_id="s1", tool_name="read_file", args={"path": "a.py"})
        rows = self.log()
        self.assertEqual([(r["verb"], r["ms"]) for r in rows], [("thought", 10000), ("reading", None)])

    def test_tiny_model_states_not_logged(self):
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 1000.2
        self.h["pre_tool_call"](session_id="s1", tool_name="read_file", args={"path": "a.py"})
        self.assertEqual([r["verb"] for r in self.log()], ["reading"])

    def test_loop_stopped_closes_thinking(self):
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 1003.0
        self.d.on_loop_stopped("s1")
        self.assertEqual([(r["verb"], r["ms"]) for r in self.log()], [("thought", 3000)])

    def test_subagent_thinking_not_logged(self):
        self.store.subagent_started("c1", parent_id="s1", goal="x")
        self.h["pre_api_request"](session_id="c1")
        self.clock.t = 1010.0
        self.d.on_turn_end("c1")
        self.assertEqual(self.log(), [])


class Migration(unittest.TestCase):
    def test_old_activity_log_gets_columns(self):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.executescript("""
            CREATE TABLE activity_log (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, at REAL,
              kind TEXT, verb TEXT, target TEXT, result TEXT);
            INSERT INTO activity_log (session_id, at, kind, verb, target) VALUES ('old', 1, 'read', 'okuyor', 'a.py');
        """)
        store = Store(conn)
        row = store.activity_log("old")[0]
        self.assertEqual((row["grp"], row["ms"], row["ok"], row["added"]), (None, None, None, None))
        self.assertEqual(row["verb"], "reading")  # the old Turkish verb is migrated


if __name__ == "__main__":
    unittest.main()


class ReviewFixesDeriver(Base):
    def test_no_merge_across_idle_gap(self):
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 1005.0
        self.d.on_loop_stopped("s1")
        self.clock.t = 1035.0
        self.d.on_user_message("s1")
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 1039.0
        self.h["pre_tool_call"](session_id="s1", tool_name="read_file", args={"path": "a.py"})
        self.assertEqual([(r["verb"], r["ms"]) for r in self.log()], [("thought", 5000), ("thought", 4000), ("reading", None)])

    def test_reply_after_long_idle_not_merged(self):
        self.h["on_stream_delta"](session_id="s1", kind="text", delta="a")
        self.clock.t = 1003.0
        self.d.on_turn_end("s1")
        self.clock.t = 8200.0
        self.d.on_user_message("s1")
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 8200.2
        self.h["on_stream_delta"](session_id="s1", kind="text", delta="b")
        self.clock.t = 8205.2
        self.d.on_turn_end("s1")
        self.assertEqual([r["ms"] for r in self.log()], [3000, 5000])

    def test_new_turn_drops_unclosed_model_state_and_stale_calls(self):
        self.h["pre_api_request"](session_id="s1")
        self.d.on_tool_start("s1", "terminal", {"command": "ls"})  # no post call arrived
        self.clock.t = 1600.0
        self.d.on_user_message("s1")
        self.d.on_tool_start("s1", "terminal", {"command": "pwd"})
        self.clock.t = 1601.0
        self.d.on_tool_end("s1", "terminal", {"command": "pwd"}, '{"output": "", "exit_code": 0}')
        rows = {r["target"]: r for r in self.log() if r["kind"] == "command"}
        self.assertEqual((rows["pwd"]["ms"], rows["pwd"]["ok"]), (1000, True))
        self.assertIsNone(rows["ls"]["ms"])
        self.assertEqual(self.d._calls, {})

    def test_failed_patch_delta_cleared(self):
        args = {"path": "/r/a.py", "old_string": "x", "new_string": "y\n" * 120}
        self.h["pre_tool_call"](session_id="s1", tool_name="patch", tool_call_id="p", args=args)
        self.h["post_tool_call"](session_id="s1", tool_name="patch", tool_call_id="p", args=args,
                                 result='{"success": false, "error": "old_string not found"}', status="error", duration_ms=5)
        row = self.log()[-1]
        self.assertEqual((row["ok"], row["added"], row["removed"]), (False, None, None))

    def test_quoted_test_word_in_commit_is_not_a_test_turn(self):
        cmd = {"command": 'git commit -m "fix: pytest çıktısı"'}
        self.d.on_tool_start("s1", "terminal", cmd)
        self.d.on_tool_end("s1", "terminal", cmd, '{"output": "", "exit_code": 0}')
        self.assertFalse(self.store.turn("s1")["saw_test"])


class BackgroundReviewFork(Base):
    """Hermes' background memory/skill review runs with the same session_id and a different turn_id and fires no
    pre_llm_call / post_llm_call. It appears on the badge as the memory (memory) group; it does not change the
    substate or turn counters; its thinking is not logged under thinking; it ends with the last (tool-free) model
    response."""

    def live_turn(self):
        self.h["pre_llm_call"](session_id="s1", turn_id="T1", user_message="merhaba")
        self.h["pre_tool_call"](session_id="s1", turn_id="T1", tool_name="read_file", args={"path": "a.py"})
        self.d.on_turn_end("s1")

    def test_review_shows_memory_activity_without_touching_state(self):
        self.live_turn()
        card = self.store.get("s1")
        tools_before = self.store.turn("s1")["tool_count"]
        self.h["pre_api_request"](session_id="s1", turn_id="R9")
        a = self.store.get("s1")["activity"]
        self.assertEqual((a["kind"], a["verb"], a["group"], a["active"]), ("review", "reviewing memory", "memory", True))
        self.h["on_stream_delta"](session_id="s1", turn_id="R9", kind="reasoning", delta="hmm")
        self.clock.t = 1002.0
        self.h["pre_tool_call"](session_id="s1", turn_id="R9", tool_name="skill_view", tool_call_id="r1",
                                args={"name": "session-board-ops"})
        self.h["post_tool_call"](session_id="s1", turn_id="R9", tool_name="skill_view", tool_call_id="r1", args={},
                                 result="{}", duration_ms=30, status="ok")
        self.assertEqual(self.store.get("s1")["activity"]["group"], "memory")
        after = self.store.get("s1")
        self.assertEqual((after["stage"], after["substate"]), (card["stage"], card["substate"]))
        self.assertEqual(self.store.turn("s1")["tool_count"], tools_before)
        row = self.log()[-1]
        self.assertEqual((row["verb"], row["target"], row["grp"], row["ms"], row["ok"]),
                         ("reading skill", "session-board-ops", "memory", 30, True))
        self.assertNotIn("thought", [r["verb"] for r in self.log()])

    def test_final_response_ends_review_with_summary_row(self):
        self.live_turn()
        self.h["pre_api_request"](session_id="s1", turn_id="R9")
        self.clock.t = 1004.0
        self.h["post_api_request"](session_id="s1", turn_id="R9", finish_reason="tool_calls")
        self.assertTrue(self.store.get("s1")["activity"]["active"])
        self.h["pre_api_request"](session_id="s1", turn_id="R9")
        self.clock.t = 1009.0
        self.h["post_api_request"](session_id="s1", turn_id="R9", finish_reason="stop")
        a = self.store.get("s1")["activity"]
        self.assertEqual((a["kind"], a["active"]), ("review", False))
        row = self.log()[-1]
        self.assertEqual((row["kind"], row["verb"], row["grp"], row["ms"]), ("review", "memory review", "memory", 9000))

    def test_live_turn_cancels_running_review(self):
        self.live_turn()
        self.h["pre_api_request"](session_id="s1", turn_id="R9")
        self.clock.t = 1003.0
        self.h["pre_llm_call"](session_id="s1", turn_id="T2", user_message="yeni")
        self.assertEqual([(r["verb"], r["ms"]) for r in self.log() if r["kind"] == "review"], [("memory review", 3000)])
        self.h["pre_api_request"](session_id="s1", turn_id="T2")
        self.assertEqual(self.store.get("s1")["activity"]["verb"], "thinking")

    def test_review_does_not_hide_waiting_or_live_turn_post_ignored(self):
        self.live_turn()
        self.h["post_llm_call"](session_id="s1", turn_id="R9")  # a turn end from the fork does not break the live turn
        self.h["pre_api_request"](session_id="s1", turn_id="R9")
        self.assertTrue(self.store.get("s1")["activity"]["active"])

    def test_group_for_review(self):
        from session_board_core import activity as act
        self.assertEqual(act.group_for({"kind": "review", "verb": "memory review"}), "memory")
        s = act.summarize([{"at": 1, "kind": "review", "verb": "memory review", "target": "", "grp": "memory",
                            "ms": 9000, "ok": None}])
        self.assertEqual(s["groups"][0]["items"][0]["text"], "memory review")

    def test_live_turn_events_still_recorded(self):
        self.h["pre_llm_call"](session_id="s1", turn_id="T1", user_message="x")
        self.h["pre_api_request"](session_id="s1", turn_id="T1")
        self.assertEqual(self.store.get("s1")["activity"]["verb"], "thinking")

    def test_unknown_live_turn_allows_events(self):  # the plugin was reloaded mid-turn
        self.h["pre_api_request"](session_id="s1", turn_id="X")
        self.assertEqual(self.store.get("s1")["activity"]["verb"], "thinking")
