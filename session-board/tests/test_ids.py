"""ids: old Turkish → English identifier tables and normalizers (contract: docs/english-ids-design.md)."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import activity, ids, rules  # noqa: E402


class Tables(unittest.TestCase):
    def test_new_values_are_the_rules_values(self):
        self.assertEqual(tuple(ids.STAGES.values()), rules.STAGES)
        self.assertEqual(set(ids.SUBSTATES.values()), set(rules.SUBSTATES))
        for key, table in ids.LABELS.items():
            self.assertEqual(tuple(table.values()), rules.LABEL_VALUES[key])
        self.assertEqual(tuple(ids.GROUPS.values()), activity.GROUPS)

    def test_no_turkish_letters_in_new_values(self):
        values = [*ids.STAGES.values(), *ids.SUBSTATES.values(), *ids.GROUPS.values(), *ids.VERBS.values(),
                  *ids.NOTES.values(), *(v for t in ids.LABELS.values() for v in t.values())]
        for v in values:
            self.assertFalse(set(v) & set("ğüşıöçİĞÜŞÖÇâ"), v)

    def test_legacy_stage_label_map_removed(self):
        self.assertFalse(hasattr(rules, "STAGE_LABELS"))


class Normalize(unittest.TestCase):
    def test_stage(self):
        self.assertEqual(ids.normalize_stage("yapay-zekada"), "with-ai")
        self.assertEqual(ids.normalize_stage("with-ai"), "with-ai")
        self.assertEqual(ids.normalize_stage("nope"), "nope")
        self.assertIsNone(ids.normalize_stage(None))

    def test_substate(self):
        self.assertEqual(ids.normalize_substate("bilgi-bekliyor"), "awaiting-info")
        self.assertEqual(ids.normalize_substate("yazildi-test-edilmedi"), "written-not-tested")
        self.assertEqual(ids.normalize_substate("awaiting-info"), "awaiting-info")
        self.assertIsNone(ids.normalize_substate(None))

    def test_label(self):
        self.assertEqual(ids.normalize_label("delegation", "yz-yapar-ben-onaylarim"), "ai-does-human-approves")
        self.assertEqual(ids.normalize_label("risk", "yuksek"), "high")
        self.assertEqual(ids.normalize_label("verification", "goz"), "visual")
        self.assertEqual(ids.normalize_label("work_type", "yazi"), "writing")
        self.assertEqual(ids.normalize_label("risk", "goz"), "goz")  # value of another key: unchanged
        self.assertEqual(ids.normalize_label("unknown", "ben"), "ben")
        self.assertIsNone(ids.normalize_label("risk", None))
        self.assertEqual(ids.normalize_labels({"risk": "orta", "work_type": "kod"}),
                         {"risk": "medium", "work_type": "code"})

    def test_group(self):
        self.assertEqual(ids.normalize_group("Çalıştırma"), "run")
        self.assertEqual(ids.normalize_group("Hafıza"), "memory")
        self.assertEqual(ids.normalize_group("run"), "run")

    def test_verb(self):
        self.assertEqual(ids.normalize_verb("test yazıyor"), "writing tests")
        self.assertEqual(ids.normalize_verb("araç: mystery_tool"), "tool: mystery_tool")
        self.assertEqual(ids.normalize_verb("okuyor: a.py"), "reading: a.py")
        self.assertEqual(ids.normalize_verb("test koşuyor: python -m unittest"), "running tests: python -m unittest")
        self.assertEqual(ids.normalize_verb("git status"), "git status")
        self.assertEqual(ids.normalize_verb("whatever: x"), "whatever: x")
        self.assertIsNone(ids.normalize_verb(None))

    def test_item_and_note(self):
        self.assertEqual(ids.normalize_item("arama: foo"), "search: foo")
        self.assertEqual(ids.normalize_item("pano: bilgi-bekliyor"), "board: bilgi-bekliyor")
        self.assertEqual(ids.normalize_note("kriter yeniden yazılmalı"), rules.REWRITE_NOTE)
        self.assertEqual(ids.normalize_note("user typed note"), "user typed note")


if __name__ == "__main__":
    unittest.main()
