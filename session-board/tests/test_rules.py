"""Rule tests: one passing and one rejected case per rule.

The rule rejection texts are stable English source strings (the desktop translates them); validators also accept the
old Turkish ids as input aliases.
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import rules  # noqa: E402


def card(**kw):
    base = {"stage": "in-review", "substate": "written-not-reviewed", "delegation": None, "risk": None,
            "verification": None, "work_type": None, "rounds": 0, "substate_changed_at": 0.0}
    base.update(kw)
    return base


class LabelRules(unittest.TestCase):
    def test_high_risk_with_autonomous_is_rejected(self):
        err = rules.validate_labels(card(), {"risk": "high", "delegation": "autonomous"})
        self.assertIsNotNone(err)
        self.assertIn("autonomous", err)

    def test_autonomous_with_medium_risk_passes(self):
        self.assertIsNone(rules.validate_labels(card(), {"risk": "medium", "delegation": "autonomous"}))

    def test_raising_risk_on_autonomous_card_is_rejected(self):
        self.assertIsNotNone(rules.validate_labels(card(delegation="autonomous"), {"risk": "high"}))

    def test_unknown_label_value_is_rejected(self):
        self.assertIsNotNone(rules.validate_labels(card(), {"verification": "falan"}))


class HighRiskCannotSkipReview(unittest.TestCase):
    def test_high_risk_done_from_review_passes(self):
        c = card(risk="high", stage="in-review")
        self.assertIsNone(rules.validate_transition(c, "done", actor="user"))

    def test_high_risk_done_skipping_review_is_rejected(self):
        c = card(risk="high", stage="with-ai", substate="writing")
        err = rules.validate_transition(c, "done", actor="user")
        self.assertIsNotNone(err)
        self.assertIn("in-review", err)


class AutoDoneRule(unittest.TestCase):
    def test_low_risk_test_verification_passed_tests_auto_done(self):
        c = card(risk="low", verification="test", stage="with-ai", substate="writing")
        self.assertIsNone(rules.validate_transition(c, "done", actor="auto", tests_passed=True))

    def test_auto_done_rejected_for_medium_risk(self):
        c = card(risk="medium", verification="test", stage="with-ai", substate="writing")
        self.assertIsNotNone(rules.validate_transition(c, "done", actor="auto", tests_passed=True))

    def test_auto_done_rejected_when_tests_did_not_pass(self):
        c = card(risk="low", verification="test", stage="with-ai", substate="writing")
        self.assertIsNotNone(rules.validate_transition(c, "done", actor="auto", tests_passed=False))

    def test_auto_done_rejected_for_eye_verification(self):
        c = card(risk="low", verification="visual", stage="with-ai", substate="writing")
        self.assertIsNotNone(rules.validate_transition(c, "done", actor="auto", tests_passed=True))


class DoneNeedsUserApproval(unittest.TestCase):
    def test_user_can_mark_done(self):
        self.assertIsNone(rules.validate_transition(card(risk="medium"), "done", actor="user"))

    def test_agent_cannot_mark_done(self):
        err = rules.validate_transition(card(risk="medium"), "done", actor="agent")
        self.assertIsNotNone(err)
        self.assertIn("approval", err)

    def test_unknown_stage_rejected(self):
        self.assertIsNotNone(rules.validate_transition(card(), "uzayda", actor="user"))


class Stale(unittest.TestCase):
    def test_read_not_written_over_threshold_is_stale(self):
        c = card(stage="with-ai", substate="read-not-written", substate_changed_at=1000.0)
        self.assertTrue(rules.is_stale(c, now=1000.0 + 16 * 60, minutes=15))

    def test_read_not_written_under_threshold_is_not_stale(self):
        c = card(stage="with-ai", substate="read-not-written", substate_changed_at=1000.0)
        self.assertFalse(rules.is_stale(c, now=1000.0 + 14 * 60, minutes=15))

    def test_other_substate_never_stale(self):
        c = card(stage="with-ai", substate="writing", substate_changed_at=0.0)
        self.assertFalse(rules.is_stale(c, now=10_000_000.0, minutes=15))


class SubstateStage(unittest.TestCase):
    def test_active_substate_keeps_fix_stage(self):
        self.assertEqual(rules.stage_for_substate(card(stage="fixing"), "writing"), "fixing")

    def test_active_substate_moves_idle_card_to_ai(self):
        self.assertEqual(rules.stage_for_substate(card(stage="defined"), "reading"), "with-ai")

    def test_waiting_substate_keeps_stage(self):
        self.assertEqual(rules.stage_for_substate(card(stage="in-review"), "awaiting-info"), "in-review")

    def test_review_and_done_substates(self):
        self.assertEqual(rules.stage_for_substate(card(stage="with-ai"), "changes-requested"), "in-review")
        self.assertEqual(rules.stage_for_substate(card(stage="in-review"), "approved"), "done")

    def test_classified_requires_three_labels(self):
        self.assertFalse(rules.is_classified(card(delegation="human", risk="low")))
        self.assertTrue(rules.is_classified(card(delegation="human", risk="low", verification="visual")))



class TurkishAliases(unittest.TestCase):
    def test_validate_labels_accepts_old_ids(self):
        self.assertIsNone(rules.validate_labels(card(), {"risk": "orta", "delegation": "otonom"}))
        self.assertEqual(rules.validate_labels(card(), {"risk": "yuksek", "delegation": "otonom"}),
                         "delegation 'autonomous' is not allowed while risk is 'high'")
        self.assertEqual(rules.validate_labels(card(delegation="otonom"), {"risk": "yuksek"}),
                         "delegation 'autonomous' is not allowed while risk is 'high'")

    def test_validate_transition_accepts_old_stage_and_card_values(self):
        c = card(risk="yuksek", stage="yapay-zekada")
        self.assertEqual(rules.validate_transition(c, "bitti", actor="user"),
                         "high risk: the session cannot skip the 'in-review' stage")
        self.assertIsNone(rules.validate_transition(card(risk="dusuk", verification="test", stage="yapay-zekada"),
                                                    "bitti", actor="auto", tests_passed=True))
        self.assertEqual(rules.validate_transition(card(risk="orta", stage="incelemede"), "done", actor="agent"),
                         "'done' needs user approval (an automatic move needs low risk + test verification + "
                         "passing tests)")

    def test_stage_for_substate_accepts_old_ids(self):
        self.assertEqual(rules.stage_for_substate(card(stage="duzeltmede"), "okunuyor"), "fixing")
        self.assertEqual(rules.stage_for_substate(card(stage="fikir"), "yazildi-incelenmedi"), "in-review")

    def test_messages_are_english(self):
        self.assertEqual(rules.REWRITE_NOTE, "acceptance criteria must be rewritten")


if __name__ == "__main__":
    unittest.main()
