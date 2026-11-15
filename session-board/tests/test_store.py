"""Store: SQLite persistence, alias resolution, the central transition (incl. the rounds rule), settings."""

import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core.store import DEFAULT_SETTINGS, Store  # noqa: E402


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
    store = Store(conn, now=clock, on_change=changes.append)
    return store, clock, changes


class Persistence(unittest.TestCase):
    def test_ensure_creates_unclassified_idea_card(self):
        store, _, changes = make_store(self)
        card = store.ensure("s1")
        self.assertEqual(card["stage"], "idea")
        self.assertIsNone(card["substate"])
        self.assertEqual(card["rounds"], 0)
        self.assertFalse(card["manual_override"])
        self.assertEqual(changes, ["s1"])

    def test_get_unknown_returns_none(self):
        store, _, _ = make_store(self)
        self.assertIsNone(store.get("nope"))

    def test_context_refs_roundtrip_as_list(self):
        store, _, _ = make_store(self)
        store.ensure("s1")
        store.define("s1", "Testler geçer", ["docs/a.md", "https://x"])
        self.assertEqual(store.get("s1")["context_refs"], ["docs/a.md", "https://x"])


class Aliases(unittest.TestCase):
    def test_alias_resolves_to_root_transitively(self):
        store, _, _ = make_store(self)
        store.ensure("root")
        store.add_alias("tip1", "root")
        store.add_alias("tip2", "tip1")
        self.assertEqual(store.resolve("tip2"), "root")
        self.assertEqual(store.get("tip2")["session_id"], "root")


class Transitions(unittest.TestCase):
    def test_substate_change_stamps_time(self):
        store, clock, _ = make_store(self)
        store.ensure("s1")
        clock.t = 2000.0
        card, err = store.set_state("s1", substate="reading", actor="auto")
        self.assertIsNone(err)
        self.assertEqual(card["stage"], "with-ai")
        self.assertEqual(card["substate_changed_at"], 2000.0)

    def test_rejected_transition_leaves_card(self):
        store, _, _ = make_store(self)
        store.ensure("s1")
        store.set_labels("s1", {"risk": "high"})
        store.set_state("s1", substate="writing", actor="auto")
        card, err = store.set_state("s1", stage="done", actor="user")
        self.assertIsNotNone(err)
        self.assertEqual(card["stage"], "with-ai")

    def test_review_to_fix_increments_rounds(self):
        store, _, _ = make_store(self)
        store.ensure("s1")
        store.set_state("s1", substate="written-not-reviewed", actor="auto")
        card, _ = store.set_state("s1", stage="fixing", substate="reading", actor="auto")
        self.assertEqual(card["rounds"], 1)

    def test_third_round_sends_card_back_to_idea(self):
        store, _, _ = make_store(self)
        store.ensure("s1")
        for _ in range(3):
            store.set_state("s1", substate="written-not-reviewed", actor="auto")
            card, _ = store.set_state("s1", stage="fixing", substate="reading", actor="auto")
        self.assertEqual(card["stage"], "idea")
        self.assertIsNone(card["substate"])
        self.assertTrue(card["needs_rewrite"])
        self.assertEqual(card["note"], "acceptance criteria must be rewritten")

    def test_two_rounds_stay_in_fix(self):
        store, _, _ = make_store(self)
        store.ensure("s1")
        for _ in range(2):
            store.set_state("s1", substate="written-not-reviewed", actor="auto")
            card, _ = store.set_state("s1", stage="fixing", substate="reading", actor="auto")
        self.assertEqual(card["stage"], "fixing")
        self.assertFalse(card["needs_rewrite"])

    def test_define_clears_rewrite_and_moves_idea_to_defined(self):
        store, _, _ = make_store(self)
        store.ensure("s1")
        store.update("s1", needs_rewrite=True, rounds=3)
        card = store.define("s1", "Yeni kriter", [])
        self.assertEqual(card["stage"], "defined")
        self.assertFalse(card["needs_rewrite"])
        self.assertEqual(card["rounds"], 0)


class UserActions(unittest.TestCase):
    def test_user_stage_sets_manual_override_and_default_substate(self):
        store, _, _ = make_store(self)
        store.ensure("s1")
        card, err = store.user_set_stage("s1", "in-review")
        self.assertIsNone(err)
        self.assertTrue(card["manual_override"])
        self.assertEqual(card["substate"], "written-not-reviewed")

    def test_user_labels_rejects_autonomous_high_risk(self):
        store, _, _ = make_store(self)
        store.ensure("s1")
        card, err = store.user_set_labels("s1", {"delegation": "autonomous", "risk": "high"})
        self.assertIsNotNone(err)
        self.assertIsNone(card["delegation"])


class TurkishAliases(unittest.TestCase):
    def test_set_state_and_labels_store_english(self):
        store, _clock, _ = make_store(self)
        card, err = store.set_state("s1", substate="yaziliyor", actor="auto")
        self.assertIsNone(err)
        self.assertEqual((card["stage"], card["substate"]), ("with-ai", "writing"))
        card, err = store.user_set_stage("s1", "incelemede")
        self.assertEqual((card["stage"], card["substate"]), ("in-review", "written-not-reviewed"))
        card, err = store.set_labels("s1", {"delegation": "ben", "risk": "dusuk", "verification": "uzman",
                                            "work_type": "yazi"})
        self.assertIsNone(err)
        self.assertEqual((card["delegation"], card["risk"], card["verification"], card["work_type"]),
                         ("human", "low", "expert", "writing"))
        card, err = store.user_set_substate("s1", "erisim-bekliyor")
        self.assertEqual(card["substate"], "awaiting-access")
        self.assertEqual(store.count_stage("incelemede"), store.count_stage("in-review"))

    def test_unknown_values_still_rejected_in_english(self):
        store, _clock, _ = make_store(self)
        self.assertEqual(store.set_state("s1", stage="nope", actor="user")[1], "unknown stage: nope")
        self.assertEqual(store.set_state("s1", substate="nope", actor="user")[1], "unknown substate: nope")
        err = store.set_labels("s1", {"risk": "goz"})[1]
        self.assertEqual(err, "invalid value for risk: goz (valid: low, medium, high)")


class Settings(unittest.TestCase):
    def test_defaults(self):
        store, _, _ = make_store(self)
        s = store.settings()
        self.assertEqual(s["wip_limit_review"], 3)
        self.assertEqual(s["stale_minutes"], 15)
        self.assertIn("read_file", s["read_tools"])
        self.assertIn("terminal", s["write_tools"])
        self.assertEqual(s["default_grouping"], "none")
        self.assertEqual(s["badge_text"], "short")
        self.assertEqual(s["language"], "auto")

    def test_set_and_validate(self):
        store, _, _ = make_store(self)
        s, err = store.set_settings({"wip_limit_review": 5, "badge_text": "long"})
        self.assertIsNone(err)
        self.assertEqual(s["wip_limit_review"], 5)
        _, err = store.set_settings({"badge_text": "dev"})
        self.assertIsNotNone(err)
        _, err = store.set_settings({"read_tools": "read_file"})
        self.assertIsNotNone(err)
        self.assertEqual(set(DEFAULT_SETTINGS), set(store.settings()))

    def test_language_choices(self):
        store, _, changes = make_store(self)
        for lang in ("tr", "en", "auto"):
            s, err = store.set_settings({"language": lang})
            self.assertIsNone(err)
            self.assertEqual(s["language"], lang)
        self.assertEqual(changes[-1], "*settings*")
        for bad in ("de", "TR", "", None, 1):
            s, err = store.set_settings({"language": bad})
            self.assertIsNotNone(err, bad)
            self.assertIn("language", err)
            self.assertEqual(s["language"], "auto")


if __name__ == "__main__":
    unittest.main()
