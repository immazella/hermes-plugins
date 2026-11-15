"""Activity derivation: card.activity, turn counters, plan (todo_list), log, subagent last action, migration."""

import json
import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core.deriver import Deriver  # noqa: E402
from session_board_core.store import Store  # noqa: E402


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


def setup(case):
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    case.addCleanup(conn.close)
    clock = Clock()
    store = Store(conn, now=clock)
    d = Deriver(store)
    d.on_user_message("s1", model="claude")
    return store, d, clock


def out(text, code=0):
    return json.dumps({"output": text, "exit_code": code, "error": None})


TODOS = [{"id": "1", "content": "Testleri yaz", "status": "completed"},
         {"id": "2", "content": "Depoyu yaz", "status": "in_progress"},
         {"id": "3", "content": "Masaüstü", "status": "pending"}]


class Activity(unittest.TestCase):
    def setUp(self):
        self.store, self.d, self.clock = setup(self)

    def test_edit_sets_activity_files_and_log(self):
        self.d.on_tool_start("s1", "patch", {"path": "/r/tests/a.py", "old_string": "x", "new_string": "y"})
        card = self.store.get("s1")
        self.assertEqual(card["activity"]["verb"], "writing tests")
        self.assertEqual(card["activity"]["target"], "a.py")
        self.assertTrue(card["activity"]["active"])
        self.assertEqual(card["activity"]["at"], 1000.0)
        turn = self.store.turn("s1")
        self.assertEqual((turn["files"], turn["tool_count"], turn["started_at"]), (["/r/tests/a.py"], 1, 1000.0))
        self.assertEqual([e["verb"] for e in self.store.activity_log("s1")], ["writing tests"])

    def test_same_file_counted_once(self):
        for _ in range(2):
            self.d.on_tool_start("s1", "write_file", {"path": "a.py", "content": "x"})
        turn = self.store.turn("s1")
        self.assertEqual((turn["files"], turn["tool_count"]), (["a.py"], 2))

    def test_test_result_recorded(self):
        args = {"command": "python -m unittest discover -s tests"}
        self.d.on_tool_start("s1", "terminal", args)
        self.d.on_tool_end("s1", "terminal", args, out("Ran 5 tests in 0.1s\n\nOK"))
        card = self.store.get("s1")
        self.assertEqual(card["activity"]["result"], {"passed": 5, "total": 5, "ok": True})
        self.assertEqual(self.store.turn("s1")["last_test"], {"passed": 5, "total": 5, "ok": True})
        self.assertEqual(self.store.activity_log("s1")[-1]["result"], {"passed": 5, "total": 5, "ok": True})

    def test_background_test_start_is_not_a_result(self):
        args = {"command": "python -m unittest", "background": True}
        self.d.on_tool_start("s1", "terminal", args)
        self.d.on_tool_end("s1", "terminal", args, json.dumps({"output": "Background process started",
                                                                "session_id": "proc_1", "exit_code": 0}))
        self.assertIsNone(self.store.turn("s1")["last_test"])
        self.assertNotIn("result", self.store.get("s1")["activity"])

    def test_turn_end_freezes_duration(self):
        self.d.on_tool_start("s1", "read_file", {"path": "a.py"})
        self.clock.t = 1300.0
        self.d.on_turn_end("s1")
        self.assertEqual(self.store.turn("s1")["ended_at"], 1300.0)
        self.d.on_user_message("s1")
        self.assertIsNone(self.store.turn("s1")["ended_at"])

    def test_display_failure_does_not_block_substate(self):
        def boom(*_a, **_k):
            raise RuntimeError("locked")
        self.store.log_activity = boom
        self.d.on_tool_start("s1", "write_file", {"path": "a.py", "content": "x"})
        self.assertEqual(self.store.get("s1")["substate"], "writing")

    def test_todo_result_sets_plan(self):
        self.d.on_tool_end("s1", "todo_list", {"todos": TODOS},
                           json.dumps({"todos": TODOS, "summary": {"total": 3}}))
        self.assertEqual(self.store.get("s1")["plan"], TODOS)

    def test_todo_error_keeps_plan(self):
        self.d.on_tool_end("s1", "todo_list", {"todos": TODOS}, json.dumps({"todos": TODOS}))
        self.d.on_tool_end("s1", "todo_list", {"todos": "bad"}, json.dumps({"error": "todos must be a list"}))
        self.assertEqual(self.store.get("s1")["plan"], TODOS)

    def test_turn_end_deactivates(self):
        self.d.on_tool_start("s1", "read_file", {"path": "a.py"})
        self.d.on_turn_end("s1")
        self.assertFalse(self.store.get("s1")["activity"]["active"])

    def test_new_user_message_resets_turn_and_drops_finished_plan(self):
        self.d.on_tool_start("s1", "write_file", {"path": "a.py", "content": "x"})
        done = [dict(t, status="completed") for t in TODOS[:2]] + [dict(TODOS[2], status="cancelled")]
        self.d.on_tool_end("s1", "todo_list", {"todos": done}, json.dumps({"todos": done}))
        self.clock.t = 2000.0
        self.d.on_user_message("s1")
        turn = self.store.turn("s1")
        self.assertEqual((turn["files"], turn["tool_count"], turn["started_at"]), ([], 0, 2000.0))
        self.assertIsNone(self.store.get("s1")["plan"])

    def test_open_plan_survives_new_message(self):
        self.d.on_tool_end("s1", "todo_list", {"todos": TODOS}, json.dumps({"todos": TODOS}))
        self.d.on_user_message("s1")
        self.assertEqual(self.store.get("s1")["plan"], TODOS)

    def test_subagent_tool_gets_label_not_parent_activity(self):
        self.d.on_tool_start("s1", "read_file", {"path": "a.py"})
        self.store.subagent_started("c1", parent_id="s1", goal="x")
        self.d.on_tool_start("c1", "patch", {"path": "tests/t.py"})
        self.assertEqual(self.store.get("s1")["activity"]["verb"], "reading")
        self.assertEqual(self.store.subagents_for(["s1"])["s1"][0]["last_tool"], "writing tests: t.py")

    def test_log_capped_at_50(self):
        for i in range(55):
            self.d.on_tool_start("s1", "read_file", {"path": f"f{i}.py"})
        self.assertEqual(len(self.store.activity_log("s1", limit=100)), 50)
        self.assertEqual(self.store.activity_log("s1", limit=2)[-1]["target"], "f54.py")

    def test_activity_recorded_even_with_manual_override(self):
        self.store.update("s1", manual_override=True)
        self.d.on_tool_start("s1", "read_file", {"path": "a.py"})
        self.assertEqual(self.store.get("s1")["activity"]["target"], "a.py")


class Migration(unittest.TestCase):
    def test_old_schema_gets_new_columns(self):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.executescript("""
            CREATE TABLE cards (session_id TEXT PRIMARY KEY, stage TEXT NOT NULL DEFAULT 'fikir', substate TEXT,
              delegation TEXT, risk TEXT, verification TEXT, work_type TEXT, acceptance_criteria TEXT,
              context_refs TEXT NOT NULL DEFAULT '[]', model_tool TEXT, rounds INTEGER NOT NULL DEFAULT 0,
              substate_changed_at REAL, manual_override INTEGER NOT NULL DEFAULT 0,
              needs_rewrite INTEGER NOT NULL DEFAULT 0, note TEXT, created_at REAL, updated_at REAL);
            CREATE TABLE turns (session_id TEXT PRIMARY KEY, saw_read INTEGER NOT NULL DEFAULT 0,
              saw_write INTEGER NOT NULL DEFAULT 0, saw_test INTEGER NOT NULL DEFAULT 0, tests_passed INTEGER,
              text_seen INTEGER NOT NULL DEFAULT 0, waiting TEXT NOT NULL DEFAULT '{}');
            INSERT INTO cards (session_id) VALUES ('old');
            INSERT INTO turns (session_id) VALUES ('old');
        """)
        store = Store(conn)
        card = store.get("old")
        self.assertEqual(card["stage"], "idea")  # the old Turkish default row is migrated as well
        self.assertIsNone(card["activity"])
        self.assertIsNone(card["plan"])
        self.assertEqual(store.turn("old")["files"], [])
        store.set_turn("old", tool_count=3)
        self.assertEqual(store.turn("old")["tool_count"], 3)


if __name__ == "__main__":
    unittest.main()


class Thinking(unittest.TestCase):
    """Thinking / writing a reply / stopping (through the hooks)."""

    def setUp(self):
        from session_board_core import hooks
        self.store, self.d, self.clock = setup(self)
        self.sessions = {"agent:main:desktop:x": "s1"}
        self.h = hooks.make_hooks(lambda: self.d, resolve_session_key=self.sessions.get)

    def verb(self):
        return self.store.get("s1")["activity"]["verb"]

    def test_model_call_means_thinking_and_is_not_logged(self):
        self.h["pre_api_request"](session_id="s1", task_id="t", api_call_count=1)
        a = self.store.get("s1")["activity"]
        self.assertEqual((a["verb"], a["kind"], a["active"]), ("thinking", "think", True))
        self.assertEqual(self.store.activity_log("s1"), [])

    def test_thinking_after_tool(self):
        self.h["pre_tool_call"](session_id="s1", tool_name="read_file", args={"path": "a.py"})
        self.h["pre_api_request"](session_id="s1")
        self.assertEqual(self.verb(), "thinking")
        self.assertEqual(len(self.store.activity_log("s1")), 1)  # only the tool row

    def test_reasoning_and_text_stream(self):
        self.h["on_stream_delta"](session_id="s1", kind="reasoning", delta="hmm")
        self.assertEqual(self.verb(), "thinking")
        self.h["on_stream_delta"](session_id="s1", kind="text", delta="Merhaba")
        self.assertEqual(self.verb(), "replying")
        self.h["pre_api_request"](session_id="s1")  # new model call: the stream flag is reset
        self.h["on_stream_delta"](session_id="s1", kind="text", delta="Tekrar")
        self.assertEqual(self.verb(), "replying")

    def test_subagent_thinking_goes_to_row(self):
        self.h["pre_tool_call"](session_id="s1", tool_name="read_file", args={"path": "a.py"})
        self.store.subagent_started("c1", parent_id="s1", goal="x")
        self.h["pre_api_request"](session_id="c1")
        self.assertEqual(self.verb(), "reading")
        self.assertEqual(self.store.subagents_for(["s1"])["s1"][0]["last_tool"], "thinking")

    def test_loop_stopped_deactivates_and_freezes_turn(self):
        self.h["pre_api_request"](session_id="s1")
        self.clock.t = 1500.0
        self.h["agent_loop_stopped"](session_key="agent:main:desktop:x", platform="tui", reason="user_stop")
        self.assertFalse(self.store.get("s1")["activity"]["active"])
        self.assertEqual(self.store.turn("s1")["ended_at"], 1500.0)

    def test_loop_stopped_unknown_key_is_noop(self):
        self.h["agent_loop_stopped"](session_key="nope", reason="user_stop")
        self.assertIsNone(self.store.get("s1")["activity"])
