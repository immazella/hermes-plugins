"""SQLite store — the single source of truth. No session content is kept; only identity + metadata.

The card key is the session's durable lineage root; new ids produced by compaction are linked to the root via
``aliases``. Every stage/substate change goes through ``set_state`` (rules live in one place).

Stage / substate / label values are English identifiers (see ``rules``); they are data keys, translated only in the
desktop UI. Old Turkish ids are accepted as input aliases (``ids``) and an older database is migrated once on open
(``migrate``).
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from typing import Any, Callable, Iterable, Optional

from . import ids, migrate, rules

DEFAULT_SETTINGS: dict[str, Any] = {
    "wip_limit_review": 3,
    "stale_minutes": 15,
    "read_tools": [
        "read_file", "search_files", "web_search", "web_extract", "session_search", "skill_view",
        "skills_list", "vision_analyze", "browser_snapshot", "browser_navigate", "read_terminal",
    ],
    "write_tools": ["write_file", "patch", "terminal", "execute_code"],
    "test_patterns": [
        r"\bpytest\b", r"\bunittest\b", r"\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b", r"\bgo\s+test\b",
        r"\bcargo\s+test\b", r"\bvitest\b", r"\bjest\b", r"\bmake\s+(?:test|check)\b",
        r"\bmanage\.py\s+test\b", r"\btox\b", r"\bplaywright\s+test\b", r"\bnode\b[^|;&\n]*\s--test\b",
    ],
    "access_error_patterns": [
        r"\b401\b", r"\b403\b", r"unauthori[sz]ed", r"forbidden", r"permission denied",
        r"invalid api key", r"api[_ ]key", r"access denied", r"operation not permitted", r"authentication",
    ],
    "default_grouping": "none",
    "badge_text": "short",
    "badge_activity": True,  # show the live action (e.g. "writing tests") on the badge while the agent works
    "language": "auto",  # UI language: auto (the computer's system language) | tr | en
}

_SETTING_CHOICES = {
    "default_grouping": ("none", "work_type", "delegation", "risk", "project"),
    "badge_text": ("short", "long"),
    "language": ("auto", "tr", "en"),
}

_CARD_COLUMNS = (
    "session_id", "stage", "substate", "delegation", "risk", "verification", "work_type",
    "acceptance_criteria", "context_refs", "model_tool", "rounds", "substate_changed_at",
    "manual_override", "needs_rewrite", "note", "created_at", "updated_at", "classify_nudges", "activity", "plan",
)
_TOPIC_COLUMNS = ("topic", "purpose")  # optional table card_topics: the row-head tag + why the chat was opened
_JSON_CARD_COLUMNS = ("activity", "plan")  # display: {kind, verb, target, active, at, result?} / [{id, content, status}]
_BOOL_COLUMNS = ("manual_override", "needs_rewrite")
_TURN_COLUMNS = ("saw_read", "saw_write", "saw_test", "tests_passed", "text_seen", "waiting",
                 "files", "tool_count", "last_test", "started_at", "ended_at")
_TURN_BOOLS = ("saw_read", "saw_write", "saw_test", "text_seen")
_TURN_JSON = {"waiting": "{}", "files": "[]", "last_test": "null"}
ACTIVITY_LOG_LIMIT = 50
_UNSET = object()

_SCHEMA = """
CREATE TABLE IF NOT EXISTS cards (
    session_id TEXT PRIMARY KEY,
    stage TEXT NOT NULL DEFAULT 'idea',
    substate TEXT,
    delegation TEXT, risk TEXT, verification TEXT, work_type TEXT,
    acceptance_criteria TEXT,
    context_refs TEXT NOT NULL DEFAULT '[]',
    model_tool TEXT,
    rounds INTEGER NOT NULL DEFAULT 0,
    substate_changed_at REAL,
    manual_override INTEGER NOT NULL DEFAULT 0,
    needs_rewrite INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    created_at REAL, updated_at REAL
);
CREATE TABLE IF NOT EXISTS turns (
    session_id TEXT PRIMARY KEY,
    saw_read INTEGER NOT NULL DEFAULT 0,
    saw_write INTEGER NOT NULL DEFAULT 0,
    saw_test INTEGER NOT NULL DEFAULT 0,
    tests_passed INTEGER,
    text_seen INTEGER NOT NULL DEFAULT 0,
    waiting TEXT NOT NULL DEFAULT '{}'
);
-- classify_nudges: in how many turns the classification reminder was injected (at most rules.CLASSIFY_NUDGE_LIMIT)
CREATE TABLE IF NOT EXISTS aliases (alias_id TEXT PRIMARY KEY, root_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Subagents: never open a card; root_id = lineage root of the top-level parent session.
CREATE TABLE IF NOT EXISTS subagents (
    child_session_id TEXT PRIMARY KEY,
    root_id TEXT NOT NULL,
    parent_session_id TEXT,
    subagent_id TEXT, parent_subagent_id TEXT,
    depth INTEGER NOT NULL DEFAULT 1,
    goal TEXT, role TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    summary TEXT, last_tool TEXT,
    tool_count INTEGER NOT NULL DEFAULT 0,
    started_at REAL, ended_at REAL, duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS subagents_root ON subagents (root_id);
CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL, at REAL, kind TEXT, verb TEXT, target TEXT, result TEXT,
    grp TEXT, ms INTEGER, ok INTEGER, added INTEGER, removed INTEGER
);
CREATE INDEX IF NOT EXISTS activity_log_session ON activity_log (session_id, id);
-- Files the agent produced in a session (write_file / patch / MEDIA:); root_id = card lineage root.
CREATE TABLE IF NOT EXISTS session_files (
    root_id TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL,
    first_at REAL, last_at REAL, count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (root_id, path)
);
CREATE INDEX IF NOT EXISTS session_files_recent ON session_files (root_id, last_at);
CREATE TABLE IF NOT EXISTS card_topics (
    session_id TEXT PRIMARY KEY,
    topic TEXT, purpose TEXT, updated_at REAL
);
-- Background processes the agent started (terminal background=true); root_id = card lineage root.
CREATE TABLE IF NOT EXISTS session_processes (
    root_id TEXT, proc_id TEXT, pid INTEGER, pid_start TEXT, command TEXT, cwd TEXT,
    started_at REAL, ended_at REAL, exit_code INTEGER, state TEXT NOT NULL DEFAULT 'running',
    description TEXT, project TEXT,
    PRIMARY KEY (root_id, proc_id)
);
CREATE INDEX IF NOT EXISTS session_processes_recent ON session_processes (root_id, started_at);
"""
FILE_KINDS = ("created", "edited", "media")
_FILE_RANK = {"media": 1, "edited": 2, "created": 3}  # a kind never downgrades
FILES_LIMIT = 500
PROC_STATES = ("running", "exited", "stopped")
PROCESSES_LIMIT = 100
_PROC_COLUMNS = ("proc_id", "pid", "pid_start", "command", "cwd", "started_at", "ended_at", "exit_code", "state")
_PROC_EXTRA = ("description", "project")
DESCRIPTION_LIMIT = 80
_OPTIONAL_MIGRATIONS = {  # optional table → {column: definition}; added like indexes (one try, never structural)
    "session_processes": {"description": "TEXT", "project": "TEXT"},
}
_MIGRATIONS = {  # table → {column: definition}; missing columns are added to older databases
    "cards": {"classify_nudges": "INTEGER NOT NULL DEFAULT 0", "activity": "TEXT", "plan": "TEXT"},
    "turns": {"files": "TEXT NOT NULL DEFAULT '[]'", "tool_count": "INTEGER NOT NULL DEFAULT 0",
              "last_test": "TEXT", "started_at": "REAL", "ended_at": "REAL"},
    "activity_log": {"grp": "TEXT", "ms": "INTEGER", "ok": "INTEGER", "added": "INTEGER", "removed": "INTEGER"},
}

SUBAGENT_STATUSES = ("running", "completed", "failed", "interrupted", "unknown")
_STATUS_ALIASES = {"error": "failed", "failure": "failed", "timeout": "failed"}  # Hermes error inputs
SUMMARY_LIMIT = 300
_SUBAGENT_COLUMNS = (
    "child_session_id", "root_id", "parent_session_id", "subagent_id", "parent_subagent_id", "depth", "goal",
    "role", "status", "summary", "last_tool", "tool_count", "started_at", "ended_at", "duration_ms",
)


def _subagent(row) -> dict:
    sub = dict(zip(_SUBAGENT_COLUMNS, row))
    sub["last_tool"] = ids.normalize_verb(sub["last_tool"])  # an old-version process may still write Turkish verbs
    return sub


class Store:
    def __init__(self, conn, *, now: Callable[[], float] = time.time,
                 on_change: Optional[Callable[[str], None]] = None):
        self.conn = conn
        self.now = now
        self.on_change = on_change
        self.lock = threading.RLock()
        self.backup_path: Optional[str] = None
        self._maintained_at = self.now()
        with self.lock:
            self._ensure_schema()
            self._maintain()  # v1 → v2 migration (backed up under the write lock) or cleanup; never waits long

    def _schema_missing(self) -> tuple[bool, bool]:
        """(a required table / column is missing, an index or an optional table is missing) — read-only, needs no
        write lock. Optional tables (``session_files``, ``session_processes``) are created like indexes: one try without waiting; their
        readers/writers tolerate the table being absent and retry creating it on the next write."""
        names = {r[0] for r in self.conn.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')")}
        tables = ("cards", "turns", "aliases", "settings", "subagents", "activity_log")
        structural = any(t not in names for t in tables)
        if not structural:
            for table, wanted in _MIGRATIONS.items():
                columns = {row[1] for row in self.conn.execute(f"PRAGMA table_info({table})")}
                if any(column not in columns for column in wanted):
                    structural = True
                    break
        optional = ("subagents_root", "activity_log_session", "session_files", "session_files_recent",
                    "session_processes", "session_processes_recent", "card_topics")
        return structural, any(i not in names for i in optional) or self._optional_columns_missing(names)

    def _optional_columns_missing(self, names) -> bool:
        """An existing optional table lacks a column (an older database); a missing table is reported elsewhere."""
        for table, wanted in _OPTIONAL_MIGRATIONS.items():
            if table in names:
                columns = {row[1] for row in self.conn.execute(f"PRAGMA table_info({table})")}
                if any(column not in columns for column in wanted):
                    return True
        return False

    def _ensure_schema(self) -> None:
        structural, index = self._schema_missing()
        if not structural and not index:
            return  # the common case: nothing to write, no lock needed
        previous = migrate.busy_timeout(self.conn)
        if not structural:  # only an index is missing: one try without waiting (the migration may wait next)
            migrate.set_busy_timeout(self.conn, 0)
        try:
            self.conn.executescript(_SCHEMA)
            for table, wanted in (*_MIGRATIONS.items(), *_OPTIONAL_MIGRATIONS.items()):
                columns = {row[1] for row in self.conn.execute(f"PRAGMA table_info({table})")}
                for column, spec in wanted.items():
                    if column not in columns:
                        self.conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {spec}")
            self.conn.commit()
        except sqlite3.OperationalError:
            if self.conn.in_transaction:
                self.conn.rollback()
            if structural:
                raise
            migrate.log.info("session-board: database busy; missing indexes/optional tables are created later")
        finally:
            migrate.set_busy_timeout(self.conn, previous)

    def _maintain(self) -> None:
        result = migrate.maintain(self.conn)
        if result.backup_path:
            self.backup_path = result.backup_path

    def maybe_maintain(self) -> None:
        """Opportunistic retry of a skipped (busy) migration + cleanup of ids written by an old-version process; at
        most every ``migrate.MAINTENANCE_INTERVAL_S``. Reads are normalized either way."""
        now = self.now()
        if now - self._maintained_at < migrate.MAINTENANCE_INTERVAL_S:
            return
        self._maintained_at = now
        with self.lock:
            self._maintain()

    # ── identity ──────────────────────────────────────────────────────────────────────────────
    def resolve(self, session_id: str) -> str:
        seen = set()
        current = session_id
        with self.lock:
            while current not in seen:
                seen.add(current)
                row = self.conn.execute("SELECT root_id FROM aliases WHERE alias_id = ?", (current,)).fetchone()
                if not row:
                    break
                current = row[0]
        return current

    def aliases_of(self, root_id: str) -> list[str]:
        with self.lock:
            return [r[0] for r in self.conn.execute("SELECT alias_id FROM aliases WHERE root_id = ?", (root_id,))]

    def add_alias(self, new_id: str, old_id: str) -> None:
        if not new_id or not old_id or new_id == old_id:
            return
        root = self.resolve(old_id)
        with self.lock:
            self.conn.execute("INSERT OR REPLACE INTO aliases (alias_id, root_id) VALUES (?, ?)", (new_id, root))
            self.conn.commit()

    # ── cards ─────────────────────────────────────────────────────────────────────────────────
    def _row_to_card(self, row) -> dict:
        card: dict[str, Any] = dict(zip(_CARD_COLUMNS, row))
        card["context_refs"] = json.loads(card["context_refs"] or "[]")
        for col in _JSON_CARD_COLUMNS:
            card[col] = json.loads(card[col]) if card[col] else None
        for col in _BOOL_COLUMNS:
            card[col] = bool(card[col])
        card.update(dict.fromkeys(_TOPIC_COLUMNS))
        return ids.normalize_card(card)  # an old-version process may still write Turkish ids

    def _has_topics_table(self) -> bool:
        return self.conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'card_topics'"
                                 ).fetchone() is not None

    def _topics(self, sid: Optional[str] = None) -> dict[str, dict]:
        """session_id → {topic, purpose}; empty while the optional table does not exist yet."""
        if not self._has_topics_table():
            return {}
        sql = f"SELECT session_id, {', '.join(_TOPIC_COLUMNS)} FROM card_topics"
        rows = self.conn.execute(sql + " WHERE session_id = ?", (sid,)) if sid else self.conn.execute(sql)
        return {r[0]: dict(zip(_TOPIC_COLUMNS, r[1:])) for r in rows.fetchall()}

    def set_topic(self, session_id: str, topic: Optional[str], purpose: Optional[str]) -> bool:
        """Upsert the row-head topic / purpose; a None value keeps the stored one. False if the table is unavailable."""
        sid = self.resolve(session_id)
        with self.lock:
            if not self._has_topics_table():
                self._ensure_schema()  # created late (the open found the database busy); one try, no waiting
                if not self._has_topics_table():
                    return False
            try:
                self.conn.execute(
                    "INSERT INTO card_topics (session_id, topic, purpose, updated_at) VALUES (?, ?, ?, ?) "
                    "ON CONFLICT(session_id) DO UPDATE SET topic = COALESCE(excluded.topic, topic), "
                    "purpose = COALESCE(excluded.purpose, purpose), updated_at = excluded.updated_at",
                    (sid, topic, purpose, self.now()))
                self.conn.commit()
            except sqlite3.OperationalError:
                if self.conn.in_transaction:
                    self.conn.rollback()
                return False
        self._changed(sid)
        return True

    def get(self, session_id: str) -> Optional[dict]:
        sid = self.resolve(session_id)
        with self.lock:
            row = self.conn.execute(f"SELECT {', '.join(_CARD_COLUMNS)} FROM cards WHERE session_id = ?",
                                    (sid,)).fetchone()
            if not row:
                return None
            card = self._row_to_card(row)
            card.update(self._topics(sid).get(sid, {}))
        return card

    def ensure(self, session_id: str) -> dict:
        sid = self.resolve(session_id)
        with self.lock:
            card = self.get(sid)
            if card is None:
                now = self.now()
                self.conn.execute(
                    "INSERT INTO cards (session_id, stage, substate_changed_at, created_at, updated_at) "
                    "VALUES (?, 'idea', ?, ?, ?)", (sid, now, now, now))
                self.conn.commit()
                self._changed(sid)
                card = self._require(sid)
        return card

    def _require(self, sid: str) -> dict:
        card = self.get(sid)
        if card is None:
            raise KeyError(sid)
        return card

    def update(self, session_id: str, **fields) -> dict:
        sid = self.resolve(session_id)
        unknown = set(fields) - set(_CARD_COLUMNS[1:])
        if unknown:
            raise ValueError(f"unknown card fields: {sorted(unknown)}")
        if "context_refs" in fields:
            fields["context_refs"] = json.dumps(list(fields["context_refs"] or []), ensure_ascii=False)
        for col in _JSON_CARD_COLUMNS:
            if col in fields:
                fields[col] = None if fields[col] is None else json.dumps(fields[col], ensure_ascii=False)
        for col in _BOOL_COLUMNS:
            if col in fields:
                fields[col] = int(bool(fields[col]))
        with self.lock:
            self.ensure(sid)
            if fields:
                fields["updated_at"] = self.now()
                assignments = ", ".join(f"{k} = ?" for k in fields)
                self.conn.execute(f"UPDATE cards SET {assignments} WHERE session_id = ?", (*fields.values(), sid))
                self.conn.commit()
                self._changed(sid)
            return self._require(sid)

    def all_cards(self) -> list[dict]:
        self.maybe_maintain()
        with self.lock:
            rows = self.conn.execute(f"SELECT {', '.join(_CARD_COLUMNS)} FROM cards").fetchall()
            topics = self._topics()
        cards = [self._row_to_card(r) for r in rows]
        for card in cards:
            card.update(topics.get(card["session_id"], {}))
        return cards

    def cards_for(self, ids: Iterable[str]) -> dict[str, dict]:
        self.maybe_maintain()
        out = {}
        for raw in ids:
            card = self.get(raw)
            if card:
                out[raw] = card
        return out

    def count_stage(self, stage: str) -> int:
        stage = ids.normalize_stage(stage)
        names = [stage, *(old for old, new in ids.STAGES.items() if new == stage and old != stage)]
        with self.lock:  # old Turkish ids an old-version process may still write count too
            return self.conn.execute(f"SELECT COUNT(*) FROM cards WHERE stage IN ({','.join('?' * len(names))})",
                                     names).fetchone()[0]

    # ── central transition ─────────────────────────────────────────────────────────────────────
    def set_state(self, session_id: str, *, stage: Optional[str] = None, substate: Any = _UNSET,
                  actor: str, tests_passed: bool = False) -> tuple[dict, Optional[str]]:
        stage = ids.normalize_stage(stage)
        if substate is not _UNSET:
            substate = ids.normalize_substate(substate)
        with self.lock:
            card = self.ensure(session_id)
            if stage is not None and stage not in rules.STAGES:
                return card, f"unknown stage: {stage}"
            if substate is _UNSET:
                substate = rules.DEFAULT_SUBSTATE[stage] if stage is not None else card["substate"]
            if substate is not None and substate not in rules.SUBSTATES:
                return card, f"unknown substate: {substate}"
            target = stage if stage is not None else rules.stage_for_substate(card, substate)
            err = rules.validate_transition(card, target, actor=actor, tests_passed=tests_passed)
            if err:
                return card, err

            fields: dict[str, Any] = {"stage": target, "substate": substate}
            rounds = card["rounds"]
            if card["stage"] == "in-review" and target == "fixing":
                rounds += 1
                fields["rounds"] = rounds
            if rounds >= rules.ROUNDS_LIMIT and target == "fixing":
                # REWRITE_NOTE is stored text the desktop maps to the active language
                fields.update(stage="idea", substate=None, needs_rewrite=True, note=rules.REWRITE_NOTE)
            elif actor == "user" and card["needs_rewrite"]:
                fields.update(needs_rewrite=False, note=None)
            if fields["stage"] != card["stage"] or fields["substate"] != card["substate"]:
                fields["substate_changed_at"] = self.now()
            return self.update(card["session_id"], **fields), None

    def set_labels(self, session_id: str, changes: dict) -> tuple[dict, Optional[str]]:
        with self.lock:
            card = self.ensure(session_id)
            changes = ids.normalize_labels({k: v for k, v in changes.items() if v is not _UNSET})
            err = rules.validate_labels(card, changes)
            if err:
                return card, err
            return self.update(card["session_id"], **changes), None

    def define(self, session_id: str, acceptance_criteria: str, context_refs: list,
               topic: Optional[str] = None, purpose: Optional[str] = None) -> dict:
        with self.lock:
            card = self.ensure(session_id)
            fields: dict[str, Any] = {"acceptance_criteria": acceptance_criteria, "context_refs": context_refs}
            if card["needs_rewrite"]:
                fields.update(needs_rewrite=False, rounds=0, note=None)
            if card["stage"] == "idea":
                fields.update(stage="defined", substate=None, substate_changed_at=self.now())
            if topic or purpose:  # a re-define without a topic keeps the old one
                self.set_topic(card["session_id"], topic, purpose)
            return self.update(card["session_id"], **fields)

    # ── user actions (desktop) ─────────────────────────────────────────────────────────────────
    def user_set_stage(self, session_id: str, stage: str) -> tuple[dict, Optional[str]]:
        return self._user(lambda: self.set_state(session_id, stage=stage, actor="user"))

    def user_set_substate(self, session_id: str, substate: Optional[str]) -> tuple[dict, Optional[str]]:
        return self._user(lambda: self.set_state(session_id, substate=substate, actor="user"))

    def user_set_labels(self, session_id: str, changes: dict) -> tuple[dict, Optional[str]]:
        return self.set_labels(session_id, changes)

    def _user(self, action) -> tuple[dict, Optional[str]]:
        with self.lock:
            card, err = action()
            if err:
                return card, err
            return self.update(card["session_id"], manual_override=True), None

    # ── subagents ─────────────────────────────────────────────────────────────────────────────
    def _subagent_row(self, child_id: str) -> Optional[dict]:
        row = self.conn.execute(f"SELECT {', '.join(_SUBAGENT_COLUMNS)} FROM subagents WHERE child_session_id = ?",
                                (child_id,)).fetchone()
        return _subagent(row) if row else None

    def _placement(self, parent_id: str) -> tuple[str, int]:
        """(root_id, depth): if the parent is a subagent (even a compacted one) its root and depth + 1,
        otherwise the lineage root."""
        parent = self._subagent_row(parent_id) or self._subagent_row(self.resolve(parent_id))
        if parent:
            return parent["root_id"], int(parent["depth"]) + 1
        return self.resolve(parent_id), 1

    def is_subagent(self, session_id: str) -> bool:
        with self.lock:
            return bool(session_id) and self._subagent_row(self.resolve(session_id)) is not None

    def subagent_started(self, child_id: str, *, parent_id: str, subagent_id: Optional[str] = None,
                         parent_subagent_id: Optional[str] = None, role: Optional[str] = None, goal: str = "",
                         started_at: Optional[float] = None) -> dict:
        with self.lock:
            root, depth = self._placement(parent_id)
            self.conn.execute(
                "INSERT INTO subagents (child_session_id, root_id, parent_session_id, subagent_id, parent_subagent_id, "
                "depth, goal, role, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?) "
                "ON CONFLICT(child_session_id) DO UPDATE SET root_id = excluded.root_id, "
                "parent_session_id = excluded.parent_session_id, subagent_id = excluded.subagent_id, "
                "parent_subagent_id = excluded.parent_subagent_id, depth = excluded.depth, goal = excluded.goal, "
                "role = excluded.role, status = 'running', started_at = excluded.started_at, ended_at = NULL",
                (child_id, root, parent_id, subagent_id, parent_subagent_id, depth, goal or "", role,
                 started_at if started_at is not None else self.now()))
            self.conn.commit()
            row = self._subagent_row(child_id)
        assert row is not None
        self._changed(root)
        return row

    def subagent_stopped(self, child_id: str, *, parent_id: Optional[str] = None, status: str,
                         summary: Optional[str] = None, duration_ms: Optional[int] = None,
                         tool_count: Optional[int] = None) -> Optional[dict]:
        status = _STATUS_ALIASES.get(status, status)
        status = status if status in SUBAGENT_STATUSES and status != "running" else "unknown"
        with self.lock:
            child_id = self.resolve(child_id)  # a compacted subagent stops under its new id
            if self._subagent_row(child_id) is None:
                if not parent_id:
                    return None
                root, depth = self._placement(parent_id)
                self.conn.execute(
                    "INSERT OR IGNORE INTO subagents (child_session_id, root_id, parent_session_id, depth, goal) "
                    "VALUES (?, ?, ?, ?, '')", (child_id, root, parent_id, depth))
            fields: dict[str, Any] = {"status": status, "ended_at": self.now()}
            if summary is not None:
                fields["summary"] = str(summary)[:SUMMARY_LIMIT]
            if duration_ms is not None:
                fields["duration_ms"] = int(duration_ms)
            if tool_count is not None:
                fields["tool_count"] = int(tool_count)
            assignments = ", ".join(f"{k} = ?" for k in fields)
            self.conn.execute(f"UPDATE subagents SET {assignments} WHERE child_session_id = ?",
                              (*fields.values(), child_id))
            self.conn.commit()
            row = self._subagent_row(child_id)
        assert row is not None
        self._changed(row["root_id"])
        return row

    def subagent_tool(self, child_id: str, tool_name: str, *, count: bool = True) -> bool:
        """Record the last tool; does not broadcast (to avoid refreshing the board on every tool; the desktop
        polls every 5 s)."""
        with self.lock:
            row = self._subagent_row(self.resolve(child_id)) if child_id else None
            if row is None:
                return False
            self.conn.execute("UPDATE subagents SET last_tool = ?, tool_count = tool_count + ? "
                              "WHERE child_session_id = ?", (tool_name, 1 if count else 0, row["child_session_id"]))
            self.conn.commit()
        return True

    def import_subagent(self, row: dict) -> bool:
        """Backfill: never overwrites an existing (live) row."""
        child_id, parent_id = row.get("child_session_id"), row.get("parent_session_id")
        if not child_id or not parent_id:
            return False
        status = row.get("status") if row.get("status") in SUBAGENT_STATUSES else "unknown"
        with self.lock:
            if self._subagent_row(self.resolve(child_id)) is not None:
                return False
            root, depth = self._placement(parent_id)
            cur = self.conn.execute(  # OR IGNORE: the agent process may have written start concurrently
                "INSERT OR IGNORE INTO subagents (child_session_id, root_id, parent_session_id, depth, goal, role, status, "
                "summary, tool_count, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (child_id, root, parent_id, depth, row.get("goal") or "", row.get("role"), status,
                 (row.get("summary") or "")[:SUMMARY_LIMIT] or None, int(row.get("tool_count") or 0),
                 row.get("started_at"), row.get("ended_at")))
            self.conn.commit()
        if cur.rowcount != 1:
            return False
        self._changed(root)
        return True

    def mark_subagents_unknown(self, child_ids: Iterable[str]) -> int:
        ids = [c for c in child_ids if c]
        if not ids:
            return 0
        with self.lock:
            marks = ",".join("?" * len(ids))
            roots = [r[0] for r in self.conn.execute(
                f"SELECT DISTINCT root_id FROM subagents WHERE status = 'running' AND child_session_id IN ({marks})",
                ids)]
            cur = self.conn.execute(
                f"UPDATE subagents SET status = 'unknown' WHERE status = 'running' AND child_session_id IN ({marks})",
                ids)
            self.conn.commit()
        for root in roots:
            self._changed(root)
        return cur.rowcount

    def subagents_for(self, ids: Iterable[str]) -> dict[str, list[dict]]:
        out: dict[str, list[dict]] = {}
        with self.lock:
            for raw in ids:
                rows = self.conn.execute(
                    f"SELECT {', '.join(_SUBAGENT_COLUMNS)} FROM subagents WHERE root_id = ? "
                    "ORDER BY COALESCE(started_at, 0), rowid", (self.resolve(raw),)).fetchall()
                if rows:
                    out[raw] = [_subagent(r) for r in rows]
        return out

    # ── turn state ────────────────────────────────────────────────────────────────────────────
    def turn(self, session_id: str) -> dict:
        sid = self.resolve(session_id)
        with self.lock:
            row = self.conn.execute(f"SELECT {', '.join(_TURN_COLUMNS)} FROM turns WHERE session_id = ?",
                                    (sid,)).fetchone()
        if not row:
            return {"saw_read": False, "saw_write": False, "saw_test": False, "tests_passed": None,
                    "text_seen": False, "waiting": {}, "files": [], "tool_count": 0, "last_test": None,
                    "started_at": None, "ended_at": None}
        t: dict[str, Any] = dict(zip(_TURN_COLUMNS, row))
        for k in _TURN_BOOLS:
            t[k] = bool(t[k])
        t["tests_passed"] = None if t["tests_passed"] is None else bool(t["tests_passed"])
        for k, empty in _TURN_JSON.items():
            t[k] = json.loads(t[k] or empty)
        t["waiting"] = ids.normalize_waiting(t["waiting"])
        t["tool_count"] = int(t["tool_count"] or 0)
        return t

    def set_turn(self, session_id: str, **fields) -> dict:
        sid = self.resolve(session_id)
        with self.lock:
            current = self.turn(sid)
            current.update(fields)
            values = []
            for k in _TURN_COLUMNS:
                v = current[k]
                values.append(json.dumps(v, ensure_ascii=False) if k in _TURN_JSON else int(v) if isinstance(v, bool) else v)
            marks = ", ".join("?" * (len(_TURN_COLUMNS) + 1))
            self.conn.execute(f"INSERT OR REPLACE INTO turns (session_id, {', '.join(_TURN_COLUMNS)}) VALUES ({marks})",
                              (sid, *values))
            self.conn.commit()
        return current

    def reset_turn(self, session_id: str) -> None:
        """New turn: counters are reset and the start time is written."""
        sid = self.resolve(session_id)
        with self.lock:
            self.conn.execute("DELETE FROM turns WHERE session_id = ?", (sid,))
            self.conn.commit()
        self.set_turn(sid, started_at=self.now())

    # ── session files ─────────────────────────────────────────────────────────────────────────
    def file_root(self, session_id: str) -> Optional[str]:
        """Where a session's files are listed: a subagent's top-level root, else the existing card, else None."""
        if not session_id:
            return None
        with self.lock:
            sub = self._subagent_row(self.resolve(session_id)) or self._subagent_row(session_id)
            if sub:
                return sub["root_id"]
            card = self.get(session_id)
            return card["session_id"] if card else None

    def _has_files_table(self) -> bool:
        return self.conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_files'"
                                 ).fetchone() is not None

    def record_file(self, session_id: str, path: str, kind: str) -> bool:
        if kind not in FILE_KINDS or not isinstance(path, str) or not os.path.isabs(path):
            return False
        with self.lock:
            root = self.file_root(session_id)
            if root is None:
                return False
            if not self._has_files_table():
                self._ensure_schema()  # created late (the open found the database busy); one try, no waiting
                if not self._has_files_table():
                    return False
            now = self.now()
            try:
                row = self.conn.execute("SELECT kind FROM session_files WHERE root_id = ? AND path = ?",
                                        (root, path)).fetchone()
                if row is None:
                    self.conn.execute("INSERT INTO session_files (root_id, path, kind, first_at, last_at, count) "
                                      "VALUES (?, ?, ?, ?, ?, 1)", (root, path, kind, now, now))
                else:
                    best = max(row[0], kind, key=lambda k: _FILE_RANK.get(k, 0))
                    self.conn.execute("UPDATE session_files SET kind = ?, last_at = ?, count = count + 1 "
                                      "WHERE root_id = ? AND path = ?", (best, now, root, path))
                self.conn.commit()
            except sqlite3.OperationalError:
                if self.conn.in_transaction:
                    self.conn.rollback()
                return False
        return True

    def files_for(self, session_id: str, limit: int = FILES_LIMIT) -> list[dict]:
        if not session_id:
            return []
        with self.lock:
            if not self._has_files_table():
                return []
            root = self.file_root(session_id) or self.resolve(session_id)
            rows = self.conn.execute(
                "SELECT path, kind, first_at, last_at, count FROM session_files WHERE root_id = ? "
                "ORDER BY last_at DESC, rowid DESC LIMIT ?", (root, int(limit))).fetchall()
        return [dict(zip(("path", "kind", "first_at", "last_at", "count"), r)) for r in rows]

    def has_file(self, session_id: str, path: str) -> bool:
        if not session_id or not path:
            return False
        with self.lock:
            if not self._has_files_table():
                return False
            root = self.file_root(session_id) or self.resolve(session_id)
            return self.conn.execute("SELECT 1 FROM session_files WHERE root_id = ? AND path = ?",
                                      (root, path)).fetchone() is not None

    # ── session processes ─────────────────────────────────────────────────────────────────────
    def _has_processes_table(self) -> bool:
        return self.conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_processes'"
                                 ).fetchone() is not None

    def _proc_extra_columns(self) -> set:
        """Which of ``description`` / ``project`` the session_processes table has (an old table may lack them)."""
        return {row[1] for row in self.conn.execute("PRAGMA table_info(session_processes)")} & set(_PROC_EXTRA)

    def record_process(self, session_id: str, proc: dict, pid_start: Optional[str]) -> bool:
        """Upsert a background process under the session's root (``file_root``); no card → False."""
        if not isinstance(proc, dict) or not proc.get("proc_id"):
            return False
        with self.lock:
            root = self.file_root(session_id)
            if root is None:
                return False
            if not self._has_processes_table() or not self._proc_extra_columns():
                self._ensure_schema()  # created late (the open found the database busy); one try, no waiting
                if not self._has_processes_table():
                    return False
            extra = self._proc_extra_columns()
            if "project" in extra:
                sql = ("INSERT OR REPLACE INTO session_processes (root_id, proc_id, pid, pid_start, command, cwd, "
                       "started_at, ended_at, exit_code, state, project) "
                       "VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'running', ?)")
                params = (root, proc["proc_id"], proc.get("pid"), pid_start, proc.get("command"), proc.get("cwd"),
                          self.now(), proc.get("project") or None)
            else:  # an older table the busy open could not extend yet: the row is kept without its project
                sql = ("INSERT OR REPLACE INTO session_processes (root_id, proc_id, pid, pid_start, command, cwd, "
                       "started_at, ended_at, exit_code, state) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'running')")
                params = (root, proc["proc_id"], proc.get("pid"), pid_start, proc.get("command"), proc.get("cwd"),
                          self.now())
            try:
                self.conn.execute(sql, params)
                self.conn.commit()
            except sqlite3.OperationalError:
                if self.conn.in_transaction:
                    self.conn.rollback()
                return False
        return True

    def update_process(self, proc_id: str, state: str, exit_code: Optional[int] = None) -> bool:
        """Set a process's state (any root). A non-running state stamps ``ended_at`` once (the first end time
        stays) and never erases a known exit code; ``stopped`` is never downgraded to ``exited`` (the exit that
        follows a stop keeps the stop)."""
        if not proc_id or state not in PROC_STATES:
            return False
        with self.lock:
            if not self._has_processes_table():
                self._ensure_schema()
                if not self._has_processes_table():
                    return False
            # Repeat terminal updates (poll/wait/notice) keep the first end time and a known exit code.
            try:
                cur = self.conn.execute(
                    "UPDATE session_processes SET state = ?, "
                    "exit_code = CASE WHEN ? = 'running' THEN ? ELSE COALESCE(?, exit_code) END, "
                    "ended_at = CASE WHEN ? = 'running' THEN NULL ELSE COALESCE(ended_at, ?) END "
                    "WHERE proc_id = ? AND NOT (state = 'stopped' AND ? = 'exited')",
                    (state, state, exit_code, exit_code, state, self.now(), proc_id, state))
                self.conn.commit()
            except sqlite3.OperationalError:
                if self.conn.in_transaction:
                    self.conn.rollback()
                return False
        return cur.rowcount > 0

    def processes_for(self, session_id: str, limit: int = PROCESSES_LIMIT) -> list[dict]:
        if not session_id:
            return []
        with self.lock:
            if not self._has_processes_table():
                return []
            root = self.file_root(session_id) or self.resolve(session_id)
            rows = self.conn.execute(
                f"SELECT {', '.join(_PROC_COLUMNS)} FROM session_processes WHERE root_id = ? "
                "ORDER BY started_at DESC, rowid DESC LIMIT ?", (root, int(limit))).fetchall()
        return [dict(zip(_PROC_COLUMNS, r)) for r in rows]

    def process(self, session_id: str, proc_id: str) -> Optional[dict]:
        if not session_id or not proc_id:
            return None
        with self.lock:
            if not self._has_processes_table():
                return None
            root = self.file_root(session_id) or self.resolve(session_id)
            row = self.conn.execute(f"SELECT {', '.join(_PROC_COLUMNS)} FROM session_processes "
                                    "WHERE root_id = ? AND proc_id = ?", (root, proc_id)).fetchone()
        return dict(zip(_PROC_COLUMNS, row)) if row else None

    def set_description(self, session_id: str, proc_id: str, text: str) -> bool:
        """Set a process's one-line description (≤ 80 characters) — only a process recorded under this session's
        root; an empty text or another session's process → False."""
        if not session_id or not proc_id or not isinstance(text, str):
            return False
        text = " ".join(text.split())
        if len(text) > DESCRIPTION_LIMIT:
            text = text[:DESCRIPTION_LIMIT - 1].rstrip() + "…"
        if not text:
            return False
        with self.lock:
            if not self._has_processes_table() or "description" not in self._proc_extra_columns():
                self._ensure_schema()
                if not self._has_processes_table() or "description" not in self._proc_extra_columns():
                    return False
            root = self.file_root(session_id) or self.resolve(session_id)
            try:
                cur = self.conn.execute("UPDATE session_processes SET description = ? WHERE root_id = ? AND proc_id = ?",
                                        (text, root, proc_id))
                self.conn.commit()
            except sqlite3.OperationalError:
                if self.conn.in_transaction:
                    self.conn.rollback()
                return False
        return cur.rowcount > 0

    def processes_all(self, now: float, keep_s: float = 86400, limit: int = 200) -> list[dict]:
        """Every session's running processes plus those that ended within ``keep_s`` seconds of ``now``; running rows
        first (before ``limit``, so newer finished rows cannot push one out), then newest start. A running row without
        ``pid_start`` (never verifiable, may never be marked ended) is listed only within ``keep_s`` of its start.
        Each row also carries ``root_id``, ``description`` and ``project`` (None on an older table)."""
        with self.lock:
            if not self._has_processes_table():
                return []
            extra = self._proc_extra_columns()
            select = ["root_id", *_PROC_COLUMNS, *(c if c in extra else f"NULL AS {c}" for c in _PROC_EXTRA)]
            since = float(now) - float(keep_s)
            rows = self.conn.execute(
                f"SELECT {', '.join(select)} FROM session_processes "
                "WHERE (state = 'running' AND (pid_start IS NOT NULL OR started_at >= ?)) "
                "OR (ended_at IS NOT NULL AND ended_at >= ?) "
                "ORDER BY (state = 'running') DESC, started_at DESC, rowid DESC LIMIT ?",
                (since, since, int(limit))).fetchall()
        keys = ("root_id", *_PROC_COLUMNS, *_PROC_EXTRA)
        return [dict(zip(keys, r)) for r in rows]

    # ── activity log ──────────────────────────────────────────────────────────────────────────
    def log_activity(self, session_id: str, entry: dict) -> int:
        """Append one action to the log and return its row id (duration / result are set later via ``update_log``)."""
        sid = self.resolve(session_id)
        ok = entry.get("ok")
        with self.lock:
            cur = self.conn.execute(
                "INSERT INTO activity_log (session_id, at, kind, verb, target, result, grp, ms, ok, added, removed) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (sid, entry.get("at"), entry.get("kind"), entry.get("verb"), entry.get("target"),
                 json.dumps(entry["result"]) if entry.get("result") is not None else None,
                 entry.get("group"), entry.get("ms"), None if ok is None else int(bool(ok)),
                 entry.get("added"), entry.get("removed")))
            row_id = int(cur.lastrowid)
            self.conn.execute(
                "DELETE FROM activity_log WHERE session_id = ? AND id NOT IN "
                "(SELECT id FROM activity_log WHERE session_id = ? ORDER BY id DESC LIMIT ?)",
                (sid, sid, ACTIVITY_LOG_LIMIT))
            self.conn.commit()
        return row_id

    def update_log(self, row_id: int, **fields) -> None:
        """Update ``ms`` / ``ok`` / ``result`` (silently skipped if the row was already trimmed by the limit)."""
        sets, values = [], []
        for key in ("ms", "ok", "result", "added", "removed"):
            if key in fields:
                v = fields[key]
                if key == "ok":
                    v = None if v is None else int(bool(v))
                elif key == "result":
                    v = json.dumps(v) if v is not None else None
                sets.append(f"{key} = ?")
                values.append(v)
        if not sets:
            return
        with self.lock:
            self.conn.execute(f"UPDATE activity_log SET {', '.join(sets)} WHERE id = ?", (*values, int(row_id)))
            self.conn.commit()

    def last_log(self, session_id: str) -> Optional[dict]:
        sid = self.resolve(session_id)
        with self.lock:
            row = self.conn.execute("SELECT id, at, kind, ms FROM activity_log WHERE session_id = ? "
                                    "ORDER BY id DESC LIMIT 1", (sid,)).fetchone()
        return None if row is None else {"id": row[0], "at": row[1], "kind": row[2], "ms": row[3]}

    def set_last_log_result(self, session_id: str, result: dict) -> None:
        sid = self.resolve(session_id)
        with self.lock:
            self.conn.execute(
                "UPDATE activity_log SET result = ? WHERE id = (SELECT MAX(id) FROM activity_log WHERE session_id = ?)",
                (json.dumps(result), sid))
            self.conn.commit()

    def activity_log(self, session_id: str, limit: int = 8) -> list[dict]:
        sid = self.resolve(session_id)
        with self.lock:
            rows = self.conn.execute(
                "SELECT at, kind, verb, target, result, grp, ms, ok, added, removed FROM activity_log "
                "WHERE session_id = ? ORDER BY id DESC LIMIT ?", (sid, int(limit))).fetchall()
        out = []
        for at, kind, verb, target, res, grp, ms, ok, added, removed in reversed(rows):
            verb, target, grp = ids.normalize_log(kind, verb, target, grp)  # old-version writers: Turkish ids
            out.append({"at": at, "kind": kind, "verb": verb, "target": target,
                        "result": json.loads(res) if res else None, "grp": grp, "ms": ms,
                        "ok": None if ok is None else bool(ok), "added": added, "removed": removed})
        return out

    # ── settings ──────────────────────────────────────────────────────────────────────────────
    def settings(self) -> dict:
        with self.lock:
            rows = self.conn.execute("SELECT key, value FROM settings").fetchall()
        stored = {k: json.loads(v) for k, v in rows if k in DEFAULT_SETTINGS}
        return {**json.loads(json.dumps(DEFAULT_SETTINGS)), **stored}

    def set_settings(self, changes: dict) -> tuple[dict, Optional[str]]:
        for key, value in changes.items():
            if key not in DEFAULT_SETTINGS:
                return self.settings(), f"unknown setting: {key}"
            default = DEFAULT_SETTINGS[key]
            if isinstance(default, bool):
                if not isinstance(value, bool):
                    return self.settings(), f"{key} must be true/false"
            elif isinstance(default, list):
                if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
                    return self.settings(), f"{key} must be a list of strings"
            elif isinstance(default, int):
                if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 1:
                    return self.settings(), f"{key} must be a positive number"
            elif key in _SETTING_CHOICES and value not in _SETTING_CHOICES[key]:
                return self.settings(), f"{key} must be one of: {', '.join(_SETTING_CHOICES[key])}"
        with self.lock:
            for key, value in changes.items():
                self.conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                                  (key, json.dumps(value)))
            self.conn.commit()
        self._changed("*settings*")
        return self.settings(), None

    def _changed(self, sid: str) -> None:
        if self.on_change:
            try:
                self.on_change(sid)
            except Exception:  # noqa: BLE001 — a broadcast failure never breaks the store
                pass
