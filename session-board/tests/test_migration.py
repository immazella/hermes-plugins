"""One-time data migration v1 (Turkish ids) → v2 (English ids): backup, idempotency, unknown values, rollback."""

import glob
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import migrate, rules  # noqa: E402
from session_board_core.store import Store  # noqa: E402

# The v1 schema exactly as older releases created it (stage default 'fikir', user_version 0).
V1_SCHEMA = """
CREATE TABLE cards (
    session_id TEXT PRIMARY KEY, stage TEXT NOT NULL DEFAULT 'fikir', substate TEXT,
    delegation TEXT, risk TEXT, verification TEXT, work_type TEXT, acceptance_criteria TEXT,
    context_refs TEXT NOT NULL DEFAULT '[]', model_tool TEXT, rounds INTEGER NOT NULL DEFAULT 0,
    substate_changed_at REAL, manual_override INTEGER NOT NULL DEFAULT 0, needs_rewrite INTEGER NOT NULL DEFAULT 0,
    note TEXT, created_at REAL, updated_at REAL, classify_nudges INTEGER NOT NULL DEFAULT 0, activity TEXT, plan TEXT
);
CREATE TABLE turns (
    session_id TEXT PRIMARY KEY, saw_read INTEGER NOT NULL DEFAULT 0, saw_write INTEGER NOT NULL DEFAULT 0,
    saw_test INTEGER NOT NULL DEFAULT 0, tests_passed INTEGER, text_seen INTEGER NOT NULL DEFAULT 0,
    waiting TEXT NOT NULL DEFAULT '{}', files TEXT NOT NULL DEFAULT '[]', tool_count INTEGER NOT NULL DEFAULT 0,
    last_test TEXT, started_at REAL, ended_at REAL
);
CREATE TABLE aliases (alias_id TEXT PRIMARY KEY, root_id TEXT NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE subagents (
    child_session_id TEXT PRIMARY KEY, root_id TEXT NOT NULL, parent_session_id TEXT, subagent_id TEXT,
    parent_subagent_id TEXT, depth INTEGER NOT NULL DEFAULT 1, goal TEXT, role TEXT,
    status TEXT NOT NULL DEFAULT 'running', summary TEXT, last_tool TEXT, tool_count INTEGER NOT NULL DEFAULT 0,
    started_at REAL, ended_at REAL, duration_ms INTEGER
);
CREATE TABLE activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, at REAL, kind TEXT, verb TEXT, target TEXT,
    result TEXT, grp TEXT, ms INTEGER, ok INTEGER, added INTEGER, removed INTEGER
);
"""

OLD_RULE = ("'bitti' yalnızca kullanıcı onayıyla olur (otomatik geçiş için risk düşük + doğrulama test + "
            "geçen testler gerekir)")


def build_v1(path):
    conn = sqlite3.connect(path)
    conn.executescript(V1_SCHEMA)
    cards = [
        ("s1", "incelemede", "yazildi-incelenmedi", "yz-yapar-ben-onaylarim", "yuksek", "goz", "arastirma",
         "kriter yeniden yazılmalı",
         {"kind": "edit", "verb": "test yazıyor", "target": "test_api.py", "group": "Sınama", "active": True}),
        ("s2", "bitti", "onaylandi", "otonom", "dusuk", "test", "kod", OLD_RULE,
         {"kind": "review", "verb": "hafıza inceliyor", "target": "okuyor: Core.md", "active": True}),
        ("s3", "yapay-zekada", "bilgi-bekliyor", "ben", "orta", "uzman", "tasarim", None,
         {"kind": "board", "verb": "pano güncelliyor", "target": "bilgi-bekliyor", "active": False}),
        ("s4", "weird-stage", "weird-substate", "someone", "extreme", "vibes", "poetry", "my own note",
         {"kind": "tool", "verb": "mystery verb", "target": "x"}),
        ("s5", "fikir", None, None, None, None, None, None, None),
    ]
    for sid, stage, sub, dele, risk, ver, wt, note, act in cards:
        conn.execute("INSERT INTO cards (session_id, stage, substate, delegation, risk, verification, work_type, note, "
                     "activity) VALUES (?,?,?,?,?,?,?,?,?)",
                     (sid, stage, sub, dele, risk, ver, wt, note, json.dumps(act) if act else None))
    conn.execute("INSERT INTO turns (session_id, waiting) VALUES ('s3', ?)",
                 (json.dumps({"r1": "okunuyor", "r2": "yaziliyor", "r3": "something-else"}),))
    log = [
        ("s1", "read", "arıyor", "arama: foo", "Okuma"),
        ("s1", "tool", "araç: mystery_tool", "", "Diğer"),
        ("s1", "board", "pano güncelliyor", "bilgi-bekliyor", "Plan"),
        ("s1", "think", "düşündü", "", "Düşünme"),
        ("s1", "command", "komut", "ls -la", "Çalıştırma"),
        ("s1", "git", "git status", "git status", "Git"),
        ("s1", "other", "unknown verb", "pano: x", "Unknown group"),
    ]
    conn.executemany("INSERT INTO activity_log (session_id, kind, verb, target, grp) VALUES (?,?,?,?,?)", log)
    subs = [("c1", "test koşuyor: python -m unittest"), ("c2", "düşünüyor"), ("c3", "araç: foo"), ("c4", "git diff"),
            ("c5", None)]
    conn.executemany("INSERT INTO subagents (child_session_id, root_id, last_tool) VALUES (?, 's1', ?)", subs)
    conn.execute("INSERT INTO settings VALUES ('language', '\"tr\"')")
    conn.commit()
    conn.close()


def card_row(conn, sid):
    return conn.execute("SELECT stage, substate, delegation, risk, verification, work_type, note, activity "
                        "FROM cards WHERE session_id = ?", (sid,)).fetchone()


class MigrationBase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.path = os.path.join(self.dir, "data.db")

    def open(self):
        conn = sqlite3.connect(self.path, check_same_thread=False)
        self.addCleanup(conn.close)
        return Store(conn), conn

    def backups(self):
        return sorted(glob.glob(self.path + ".bak-v1-*"))


class MigratesV1(MigrationBase):
    def setUp(self):
        super().setUp()
        build_v1(self.path)
        self.store, self.conn = self.open()

    def test_cards_columns(self):
        stage, sub, dele, risk, ver, wt, note, act = card_row(self.conn, "s1")
        self.assertEqual((stage, sub, dele, risk, ver, wt),
                         ("in-review", "written-not-reviewed", "ai-does-human-approves", "high", "visual", "research"))
        self.assertEqual(note, rules.REWRITE_NOTE)
        self.assertEqual(json.loads(act), {"kind": "edit", "verb": "writing tests", "target": "test_api.py",
                                           "group": "specs", "active": True})
        stage, sub, dele, risk, ver, wt, note, act = card_row(self.conn, "s2")
        self.assertEqual((stage, sub, dele, risk, ver, wt), ("done", "approved", "autonomous", "low", "test", "code"))
        self.assertEqual(note, "'done' needs user approval (an automatic move needs low risk + test verification + "
                               "passing tests)")
        self.assertEqual(json.loads(act)["verb"], "reviewing memory")
        self.assertEqual(json.loads(act)["target"], "reading: Core.md")  # review target is a "<verb>: <target>" label
        stage, sub, dele, risk, ver, wt, note, act = card_row(self.conn, "s3")
        self.assertEqual((stage, sub, dele, risk, ver, wt),
                         ("with-ai", "awaiting-info", "human", "medium", "expert", "design"))
        self.assertEqual(json.loads(act)["verb"], "updating board")
        self.assertEqual(json.loads(act)["target"], "awaiting-info")
        self.assertEqual(card_row(self.conn, "s5")[0], "idea")

    def test_unknown_values_untouched(self):
        stage, sub, dele, risk, ver, wt, note, act = card_row(self.conn, "s4")
        self.assertEqual((stage, sub, dele, risk, ver, wt, note),
                         ("weird-stage", "weird-substate", "someone", "extreme", "vibes", "poetry", "my own note"))
        self.assertEqual(json.loads(act), {"kind": "tool", "verb": "mystery verb", "target": "x"})
        row = self.conn.execute("SELECT verb, target, grp FROM activity_log WHERE kind = 'other'").fetchone()
        self.assertEqual(row, ("unknown verb", "pano: x", "Unknown group"))  # only search/board rows get prefixes
        self.assertEqual(json.loads(self.conn.execute("SELECT value FROM settings WHERE key='language'").fetchone()[0]),
                         "tr")

    def test_turns_waiting(self):
        waiting = json.loads(self.conn.execute("SELECT waiting FROM turns WHERE session_id = 's3'").fetchone()[0])
        self.assertEqual(waiting, {"r1": "reading", "r2": "writing", "r3": "something-else"})

    def test_activity_log(self):
        rows = self.conn.execute("SELECT kind, verb, target, grp FROM activity_log ORDER BY id").fetchall()
        self.assertEqual(rows[:6], [
            ("read", "searching", "search: foo", "read"),
            ("tool", "tool: mystery_tool", "", "other"),
            ("board", "updating board", "awaiting-info", "plan"),
            ("think", "thought", "", "thinking"),
            ("command", "command", "ls -la", "run"),
            ("git", "git status", "git status", "git"),
        ])

    def test_subagents_last_tool(self):
        rows = dict(self.conn.execute("SELECT child_session_id, last_tool FROM subagents"))
        self.assertEqual(rows, {"c1": "running tests: python -m unittest", "c2": "thinking", "c3": "tool: foo",
                                "c4": "git diff", "c5": None})

    def test_version_and_backup(self):
        self.assertEqual(self.conn.execute("PRAGMA user_version").fetchone()[0], 2)
        backups = self.backups()
        self.assertEqual(len(backups), 1)
        old = sqlite3.connect(backups[0])
        self.addCleanup(old.close)
        self.assertEqual(old.execute("SELECT stage, risk FROM cards WHERE session_id = 's1'").fetchone(),
                         ("incelemede", "yuksek"))
        self.assertEqual(old.execute("PRAGMA user_version").fetchone()[0], 0)

    def test_store_reads_english(self):
        self.assertEqual(self.store.get("s1")["stage"], "in-review")
        self.assertEqual(self.store.count_stage("in-review"), 1)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM cards WHERE stage = 'incelemede'").fetchone()[0], 0)

    def test_second_open_only_cleans_without_another_backup(self):
        self.conn.execute("UPDATE cards SET stage = 'incelemede' WHERE session_id = 's5'")  # an old-version writer
        self.conn.commit()
        _store, conn2 = self.open()
        self.assertEqual(card_row(conn2, "s5")[0], "in-review")  # cleaned on open (mixed versions)
        self.assertEqual(conn2.execute("PRAGMA user_version").fetchone()[0], 2)
        self.assertEqual(len(self.backups()), 1)


class FreshAndMemory(MigrationBase):
    def test_fresh_db_sets_version_without_backup(self):
        _store, conn = self.open()
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 2)
        self.assertEqual(self.backups(), [])
        self.assertEqual(os.listdir(self.dir), ["data.db"])

    def test_new_card_default_stage_is_english(self):
        store, conn = self.open()
        conn.execute("INSERT INTO cards (session_id) VALUES ('raw')")
        self.assertEqual(store.get("raw")["stage"], "idea")

    def test_memory_db_migrates_without_backup(self):
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(conn.close)
        conn.executescript(V1_SCHEMA)
        conn.execute("INSERT INTO cards (session_id, stage, risk) VALUES ('m', 'duzeltmede', 'orta')")
        conn.commit()
        store = Store(conn)
        self.assertEqual((store.get("m")["stage"], store.get("m")["risk"]), ("fixing", "medium"))
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 2)

    def test_version_1_is_migrated_too(self):
        build_v1(self.path)
        conn = sqlite3.connect(self.path)
        conn.execute("PRAGMA user_version = 1")
        conn.close()
        _store, conn = self.open()
        self.assertEqual(card_row(conn, "s1")[0], "in-review")
        self.assertEqual(len(self.backups()), 1)


class Rollback(MigrationBase):
    def test_failure_rolls_back_and_keeps_old_data(self):
        build_v1(self.path)

        def boom(conn):
            raise RuntimeError("injected")

        steps = list(migrate.STEPS) + [boom]  # fail after every real step has written
        with mock.patch.object(migrate, "STEPS", steps), self.assertLogs("session-board", level="ERROR"):
            store, conn = self.open()  # opening never raises
        self.assertEqual(card_row(conn, "s1")[:4], ("incelemede", "yazildi-incelenmedi", "yz-yapar-ben-onaylarim",
                                                    "yuksek"))
        self.assertEqual(conn.execute("SELECT verb FROM activity_log ORDER BY id").fetchone()[0], "arıyor")
        self.assertEqual(conn.execute("SELECT last_tool FROM subagents WHERE child_session_id='c2'").fetchone()[0],
                         "düşünüyor")
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 0)
        self.assertEqual(len(self.backups()), 1)
        self.assertFalse(conn.in_transaction)
        # the next open (without the failure) migrates
        _store, conn2 = self.open()
        self.assertEqual(card_row(conn2, "s1")[0], "in-review")
        self.assertEqual(conn2.execute("PRAGMA user_version").fetchone()[0], 2)


if __name__ == "__main__":
    unittest.main()
