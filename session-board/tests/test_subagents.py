"""Alt ajanlar: depo (subagents tablosu), kanca türetmesi."""

import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import hooks  # noqa: E402
from session_board_core.deriver import Deriver  # noqa: E402
from session_board_core.store import Store  # noqa: E402


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


def make_store(case):
    clock = Clock()
    changes = []
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    case.addCleanup(conn.close)
    return Store(conn, now=clock, on_change=changes.append), clock, changes


class StoreSubagents(unittest.TestCase):
    def setUp(self):
        self.store, self.clock, self.changes = make_store(self)

    def test_start_creates_running_row_under_parent(self):
        row = self.store.subagent_started("c1", parent_id="p1", subagent_id="sa-1", role="leaf", goal="Testleri yaz")
        self.assertEqual(row["status"], "running")
        self.assertEqual(row["root_id"], "p1")
        self.assertEqual(row["depth"], 1)
        self.assertEqual(row["goal"], "Testleri yaz")
        self.assertEqual(row["started_at"], 1000.0)
        self.assertIn("p1", self.changes)
        self.assertEqual([r["child_session_id"] for r in self.store.subagents_for(["p1"])["p1"]], ["c1"])

    def test_start_does_not_create_card(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        self.assertIsNone(self.store.get("c1"))
        self.assertIsNone(self.store.get("p1"))

    def test_stop_sets_status_summary_duration(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        self.clock.t = 1060.0
        row = self.store.subagent_stopped("c1", status="completed", summary="ö" * 500, duration_ms=60000,
                                          tool_count=7)
        self.assertEqual(row["status"], "completed")
        self.assertEqual(len(row["summary"]), 300)
        self.assertEqual(row["duration_ms"], 60000)
        self.assertEqual(row["tool_count"], 7)
        self.assertEqual(row["ended_at"], 1060.0)

    def test_stop_without_start_creates_row(self):
        row = self.store.subagent_stopped("c9", parent_id="p1", status="failed", summary="hata")
        self.assertEqual(row["status"], "failed")
        self.assertEqual(row["root_id"], "p1")

    def test_stop_without_start_or_parent_is_ignored(self):
        self.assertIsNone(self.store.subagent_stopped("c9", status="completed"))
        self.assertEqual(self.store.subagents_for(["c9"]), {})

    def test_unknown_status_becomes_unknown(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        self.assertEqual(self.store.subagent_stopped("c1", status="weird")["status"], "unknown")

    def test_nested_subagent_attaches_to_top_root(self):
        self.store.subagent_started("c1", parent_id="p1", goal="ara")
        row = self.store.subagent_started("g1", parent_id="c1", goal="torun")
        self.assertEqual(row["root_id"], "p1")
        self.assertEqual(row["depth"], 2)
        self.assertEqual([r["child_session_id"] for r in self.store.subagents_for(["p1"])["p1"]], ["c1", "g1"])

    def test_alias_parent_resolves_to_lineage_root(self):
        self.store.ensure("p1")
        self.store.add_alias("p1-compressed", "p1")
        row = self.store.subagent_started("c1", parent_id="p1-compressed", goal="x")
        self.assertEqual(row["root_id"], "p1")
        self.assertIn("p1-compressed", self.store.subagents_for(["p1-compressed"]))

    def test_tool_updates_count_and_last_tool(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        self.assertTrue(self.store.subagent_tool("c1", "read_file"))
        self.assertTrue(self.store.subagent_tool("c1", "terminal"))
        row = self.store.subagents_for(["p1"])["p1"][0]
        self.assertEqual((row["tool_count"], row["last_tool"]), (2, "terminal"))
        self.assertFalse(self.store.subagent_tool("nope", "terminal"))

    def test_is_subagent(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        self.assertTrue(self.store.is_subagent("c1"))
        self.assertFalse(self.store.is_subagent("p1"))

    def test_import_does_not_overwrite_live_row(self):
        self.store.subagent_started("c1", parent_id="p1", goal="canlı")
        self.assertFalse(self.store.import_subagent({"child_session_id": "c1", "parent_session_id": "p1",
                                                     "goal": "eski", "status": "completed"}))
        self.assertTrue(self.store.import_subagent({"child_session_id": "c2", "parent_session_id": "p1",
                                                    "goal": "eski", "status": "completed", "summary": "s",
                                                    "started_at": 5.0, "ended_at": 9.0}))
        rows = {r["child_session_id"]: r for r in self.store.subagents_for(["p1"])["p1"]}
        self.assertEqual(rows["c1"]["goal"], "canlı")
        self.assertEqual((rows["c2"]["status"], rows["c2"]["root_id"]), ("completed", "p1"))

    def test_mark_unknown_only_touches_running(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        self.store.subagent_started("c2", parent_id="p1", goal="y")
        self.store.subagent_stopped("c2", status="completed")
        self.assertEqual(self.store.mark_subagents_unknown(["c1", "c2"]), 1)
        rows = {r["child_session_id"]: r["status"] for r in self.store.subagents_for(["p1"])["p1"]}
        self.assertEqual(rows, {"c1": "unknown", "c2": "completed"})

    def test_subagents_for_skips_ids_without_children(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        self.assertEqual(set(self.store.subagents_for(["p1", "p2"])), {"p1"})

    # ── son inceleme düzeltmeleri ──
    def test_hermes_error_status_counts_as_failed(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        self.assertEqual(self.store.subagent_stopped("c1", status="error")["status"], "failed")

    def test_compressed_child_stop_updates_original_row(self):
        self.store.subagent_started("c1", parent_id="p1", goal="Testleri yaz")
        self.store.add_alias("c1b", "c1")  # post_compaction
        self.assertTrue(self.store.is_subagent("c1b"))
        self.assertTrue(self.store.subagent_tool("c1b", "patch"))
        self.store.subagent_stopped("c1b", parent_id="p1", status="completed")
        rows = self.store.subagents_for(["p1"])["p1"]
        self.assertEqual([(r["child_session_id"], r["status"], r["last_tool"]) for r in rows],
                         [("c1", "completed", "patch")])

    def test_nested_under_compressed_child_attaches_to_top_root(self):
        self.store.subagent_started("c1", parent_id="p1", goal="ara")
        self.store.add_alias("c1b", "c1")
        row = self.store.subagent_started("g1", parent_id="c1b", goal="torun")
        self.assertEqual((row["root_id"], row["depth"]), ("p1", 2))

    def test_import_race_leaves_no_open_transaction(self):
        self.store.subagent_started("c1", parent_id="p1", goal="canlı")
        original = self.store._subagent_row
        self.store._subagent_row = lambda cid: None if cid == "c1" else original(cid)  # yarış: kontrol satırı görmedi
        try:
            self.assertFalse(self.store.import_subagent({"child_session_id": "c1", "parent_session_id": "p1",
                                                         "goal": "eski", "status": "completed"}))
        finally:
            self.store._subagent_row = original
        self.assertFalse(self.store.conn.in_transaction)
        self.assertEqual(self.store.subagents_for(["p1"])["p1"][0]["goal"], "canlı")

    def test_tool_activity_does_not_broadcast(self):
        self.store.subagent_started("c1", parent_id="p1", goal="x")
        before = len(self.changes)
        self.store.subagent_tool("c1", "terminal")
        self.assertEqual(len(self.changes), before)


class HookSubagents(unittest.TestCase):
    def setUp(self):
        self.store, self.clock, _ = make_store(self)
        self.deriver = Deriver(self.store)
        self.hooks = hooks.make_hooks(lambda: self.deriver)

    def start(self, child="c1", parent="p1", **kw):
        self.hooks["subagent_start"](parent_session_id=parent, parent_turn_id="t", parent_subagent_id=None,
                                     child_session_id=child, child_subagent_id="sa-1", child_role="leaf",
                                     child_goal="Görev", **kw)

    def test_start_hook_records_running(self):
        self.start()
        row = self.store.subagents_for(["p1"])["p1"][0]
        self.assertEqual((row["status"], row["goal"], row["role"], row["subagent_id"]),
                         ("running", "Görev", "leaf", "sa-1"))

    def test_stop_hook_records_status_and_tool_count(self):
        self.start()
        self.hooks["subagent_stop"](parent_session_id="p1", parent_turn_id="t", child_session_id="c1",
                                    child_role="leaf", child_summary="Bitti.", child_status="completed",
                                    tool_call_history=[{"tool_name": "a"}, {"tool_name": "b"}], duration_ms=1234)
        row = self.store.subagents_for(["p1"])["p1"][0]
        self.assertEqual((row["status"], row["summary"], row["tool_count"], row["duration_ms"]),
                         ("completed", "Bitti.", 2, 1234))

    def test_missing_child_id_is_noop(self):
        self.hooks["subagent_start"](parent_session_id="p1", child_session_id=None, child_goal="x")
        self.assertEqual(self.store.subagents_for(["p1"]), {})

    def test_child_user_turn_without_parent_kwarg_opens_no_card(self):
        self.start()
        self.hooks["pre_llm_call"](session_id="c1")
        self.assertIsNone(self.store.get("c1"))

    def test_child_tool_call_updates_row_not_parent_card(self):
        self.hooks["pre_llm_call"](session_id="p1")
        self.store.update("p1", stage="incelemede", substate="yazildi-incelenmedi")
        self.start()
        self.hooks["pre_tool_call"](session_id="c1", tool_name="terminal", args={"command": "ls"})
        self.assertIsNone(self.store.get("c1"))
        self.assertEqual(self.store.get("p1")["substate"], "yazildi-incelenmedi")
        self.assertEqual(self.store.subagents_for(["p1"])["p1"][0]["last_tool"], "komut: ls")


if __name__ == "__main__":
    unittest.main()
