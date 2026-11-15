"""Rule tests: one passing and one rejected case per rule.

The rule rejection texts are stable Turkish source strings (the desktop maps them), so assertIn checks Turkish words.
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import rules  # noqa: E402


def card(**kw):
    base = {"stage": "incelemede", "substate": "yazildi-incelenmedi", "delegation": None, "risk": None,
            "verification": None, "work_type": None, "rounds": 0, "substate_changed_at": 0.0}
    base.update(kw)
    return base


class LabelRules(unittest.TestCase):
    def test_high_risk_with_autonomous_is_rejected(self):
        err = rules.validate_labels(card(), {"risk": "yuksek", "delegation": "otonom"})
        self.assertIsNotNone(err)
        self.assertIn("otonom", err)

    def test_autonomous_with_medium_risk_passes(self):
        self.assertIsNone(rules.validate_labels(card(), {"risk": "orta", "delegation": "otonom"}))

    def test_raising_risk_on_autonomous_card_is_rejected(self):
        self.assertIsNotNone(rules.validate_labels(card(delegation="otonom"), {"risk": "yuksek"}))

    def test_unknown_label_value_is_rejected(self):
        self.assertIsNotNone(rules.validate_labels(card(), {"verification": "falan"}))


class HighRiskCannotSkipReview(unittest.TestCase):
    def test_high_risk_done_from_review_passes(self):
        c = card(risk="yuksek", stage="incelemede")
        self.assertIsNone(rules.validate_transition(c, "bitti", actor="user"))

    def test_high_risk_done_skipping_review_is_rejected(self):
        c = card(risk="yuksek", stage="yapay-zekada", substate="yaziliyor")
        err = rules.validate_transition(c, "bitti", actor="user")
        self.assertIsNotNone(err)
        self.assertIn("incelemede", err)


class AutoDoneRule(unittest.TestCase):
    def test_low_risk_test_verification_passed_tests_auto_done(self):
        c = card(risk="dusuk", verification="test", stage="yapay-zekada", substate="yaziliyor")
        self.assertIsNone(rules.validate_transition(c, "bitti", actor="auto", tests_passed=True))

    def test_auto_done_rejected_for_medium_risk(self):
        c = card(risk="orta", verification="test", stage="yapay-zekada", substate="yaziliyor")
        self.assertIsNotNone(rules.validate_transition(c, "bitti", actor="auto", tests_passed=True))

    def test_auto_done_rejected_when_tests_did_not_pass(self):
        c = card(risk="dusuk", verification="test", stage="yapay-zekada", substate="yaziliyor")
        self.assertIsNotNone(rules.validate_transition(c, "bitti", actor="auto", tests_passed=False))

    def test_auto_done_rejected_for_eye_verification(self):
        c = card(risk="dusuk", verification="goz", stage="yapay-zekada", substate="yaziliyor")
        self.assertIsNotNone(rules.validate_transition(c, "bitti", actor="auto", tests_passed=True))


class DoneNeedsUserApproval(unittest.TestCase):
    def test_user_can_mark_done(self):
        self.assertIsNone(rules.validate_transition(card(risk="orta"), "bitti", actor="user"))

    def test_agent_cannot_mark_done(self):
        err = rules.validate_transition(card(risk="orta"), "bitti", actor="agent")
        self.assertIsNotNone(err)
        self.assertIn("onay", err)

    def test_unknown_stage_rejected(self):
        self.assertIsNotNone(rules.validate_transition(card(), "uzayda", actor="user"))


class Stale(unittest.TestCase):
    def test_read_not_written_over_threshold_is_stale(self):
        c = card(stage="yapay-zekada", substate="okundu-yazilmadi", substate_changed_at=1000.0)
        self.assertTrue(rules.is_stale(c, now=1000.0 + 16 * 60, minutes=15))

    def test_read_not_written_under_threshold_is_not_stale(self):
        c = card(stage="yapay-zekada", substate="okundu-yazilmadi", substate_changed_at=1000.0)
        self.assertFalse(rules.is_stale(c, now=1000.0 + 14 * 60, minutes=15))

    def test_other_substate_never_stale(self):
        c = card(stage="yapay-zekada", substate="yaziliyor", substate_changed_at=0.0)
        self.assertFalse(rules.is_stale(c, now=10_000_000.0, minutes=15))


class SubstateStage(unittest.TestCase):
    def test_active_substate_keeps_fix_stage(self):
        self.assertEqual(rules.stage_for_substate(card(stage="duzeltmede"), "yaziliyor"), "duzeltmede")

    def test_active_substate_moves_idle_card_to_ai(self):
        self.assertEqual(rules.stage_for_substate(card(stage="tanimli"), "okunuyor"), "yapay-zekada")

    def test_waiting_substate_keeps_stage(self):
        self.assertEqual(rules.stage_for_substate(card(stage="incelemede"), "bilgi-bekliyor"), "incelemede")

    def test_review_and_done_substates(self):
        self.assertEqual(rules.stage_for_substate(card(stage="yapay-zekada"), "duzeltme-istendi"), "incelemede")
        self.assertEqual(rules.stage_for_substate(card(stage="incelemede"), "onaylandi"), "bitti")

    def test_classified_requires_three_labels(self):
        self.assertFalse(rules.is_classified(card(delegation="ben", risk="dusuk")))
        self.assertTrue(rules.is_classified(card(delegation="ben", risk="dusuk", verification="goz")))


if __name__ == "__main__":
    unittest.main()
