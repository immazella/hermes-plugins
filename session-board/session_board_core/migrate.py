"""Data migration v1 → v2 (old Turkish identifiers → English identifiers, ``ids`` tables) and its ongoing cleanup.

``PRAGMA user_version`` < 2 marks an older database. ``maintain`` runs on every store open (and at most every
``MAINTENANCE_INTERVAL_S`` afterwards):

* **v1 → v2, once.** ``BEGIN IMMEDIATE`` with a short busy wait (``LOCK_WAIT_MS``); if another connection holds the
  write lock the attempt is skipped (no waiting, no backup) and retried later — reads are normalized meanwhile, so
  the UI stays correct. With the lock held and the version re-checked, a non-empty file database is copied through a
  *separate read-only* connection with the sqlite backup API to ``<db>.bak-v1-<unix time>`` (created with
  ``O_CREAT | O_EXCL``; if any ``<db>.bak-v1-*`` already exists it is reused and no other copy is written). Then every
  step runs in the same transaction and ``user_version = 2`` is set. Unknown values are left untouched. A failure
  rolls back, keeps the old data and is logged; the next attempt tries again.
* **Cleanup, every time (v2).** A process still on the old version (gateway / CLI not restarted) may keep writing
  Turkish ids after the migration. A cheap read-only check looks for them; only if some exist are the steps re-run
  (same short lock wait, no backup). Idempotent.

Opening the store never raises and never waits long because of this module.
"""

from __future__ import annotations

import glob
import json
import logging
import os
import sqlite3
import time
from typing import Any, Callable, NamedTuple, Optional
from urllib.parse import quote

from . import ids

VERSION = 2
LOCK_WAIT_MS = 500  # busy wait for the migration's / cleanup's BEGIN IMMEDIATE
MAINTENANCE_INTERVAL_S = 300  # an open store re-checks (migration retry + cleanup) at most this often
log = logging.getLogger("session-board")

_DATA_TABLES = ("cards", "turns", "activity_log", "subagents")
_LABEL_KEYS = ids.LABEL_KEYS


class Result(NamedTuple):
    status: str  # "current" | "migrated" | "cleaned" | "busy" | "failed"
    backup_path: Optional[str] = None


def user_version(conn) -> int:
    return int(conn.execute("PRAGMA user_version").fetchone()[0])


def _tables(conn) -> set[str]:
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def has_data(conn) -> bool:
    tables = _tables(conn)
    return any(conn.execute(f"SELECT 1 FROM {t} LIMIT 1").fetchone() for t in _DATA_TABLES if t in tables)


def db_path(conn) -> str:
    """File of the ``main`` database; ``''`` for an in-memory / temporary database."""
    for row in conn.execute("PRAGMA database_list"):
        if row[1] == "main":
            return row[2] or ""
    return ""


def busy_timeout(conn) -> int:
    return int(conn.execute("PRAGMA busy_timeout").fetchone()[0])


def set_busy_timeout(conn, ms: int) -> None:
    conn.execute(f"PRAGMA busy_timeout = {int(ms)}")


def begin_immediate(conn, wait_ms: int = LOCK_WAIT_MS) -> bool:
    """Take the write lock, waiting at most ``wait_ms``; ``False`` when another connection holds it."""
    if conn.in_transaction:
        conn.commit()
    previous = busy_timeout(conn)
    set_busy_timeout(conn, wait_ms)
    try:
        conn.execute("BEGIN IMMEDIATE")
        return True
    except sqlite3.OperationalError:
        return False
    finally:
        set_busy_timeout(conn, previous)


def existing_backups(path: str) -> list[str]:
    return sorted(p for p in glob.glob(glob.escape(path) + ".bak-v1-*")
                  if not p.endswith(("-journal", "-wal", "-shm")))


def backup(conn, *, now: Callable[[], float] = time.time) -> Optional[str]:
    """Copy the database next to itself (``<db>.bak-v1-<unix>``); ``None`` for an in-memory database.

    Call it holding the write lock (inside ``BEGIN IMMEDIATE``): the copy is read through a separate read-only
    connection (``conn.backup`` on the connection with the open transaction would hang). An existing
    ``<db>.bak-v1-*`` is reused; a new file is claimed atomically (``O_EXCL``) and removed again if the copy fails.
    """
    path = db_path(conn)
    if not path:
        return None
    found = existing_backups(path)
    if found:
        return found[0]
    stamp, n = int(now()), 1
    while True:
        target = f"{path}.bak-v1-{stamp}" + (f"-{n}" if n > 1 else "")
        try:
            os.close(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
            break
        except FileExistsError:
            n += 1
    try:
        src = sqlite3.connect(f"file:{quote(path)}?mode=ro", uri=True, timeout=5)
        try:
            dest = sqlite3.connect(target)
            try:
                src.backup(dest)
            finally:
                dest.close()
        finally:
            src.close()
    except BaseException:
        try:
            os.remove(target)
        except OSError:
            pass
        raise
    return target


# ── migration steps (each takes the connection inside the open transaction) ─────────────────────────
def _json(text: Any) -> Any:
    if not text:
        return None
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return None


def migrate_cards(conn) -> None:
    rows = conn.execute("SELECT session_id, stage, substate, delegation, risk, verification, work_type, note, activity "
                        "FROM cards").fetchall()
    for sid, stage, substate, delegation, risk, verification, work_type, note, activity in rows:
        labels = dict(zip(_LABEL_KEYS, (delegation, risk, verification, work_type)))
        new = {"stage": ids.normalize_stage(stage), "substate": ids.normalize_substate(substate),
               **{k: ids.normalize_label(k, v) for k, v in labels.items()}, "note": ids.normalize_note(note)}
        parsed = _json(activity)
        if isinstance(parsed, dict):
            migrated = ids.normalize_activity(parsed)
            if migrated != parsed:
                new["activity"] = json.dumps(migrated, ensure_ascii=False)
        old = {"stage": stage, "substate": substate, **labels, "note": note, "activity": activity}
        changed = {k: v for k, v in new.items() if v != old[k]}
        if changed:
            sets = ", ".join(f"{k} = ?" for k in changed)
            conn.execute(f"UPDATE cards SET {sets} WHERE session_id = ?", (*changed.values(), sid))


def migrate_turns(conn) -> None:
    for sid, waiting in conn.execute("SELECT session_id, waiting FROM turns").fetchall():
        parsed = _json(waiting)
        if not isinstance(parsed, dict):
            continue
        migrated = ids.normalize_waiting(parsed)
        if migrated != parsed:
            conn.execute("UPDATE turns SET waiting = ? WHERE session_id = ?",
                         (json.dumps(migrated, ensure_ascii=False), sid))


def migrate_activity_log(conn) -> None:
    for row_id, kind, verb, target, grp in conn.execute(
            "SELECT id, kind, verb, target, grp FROM activity_log").fetchall():
        new = ids.normalize_log(kind, verb, target, grp)
        if new != (verb, target, grp):
            conn.execute("UPDATE activity_log SET verb = ?, target = ?, grp = ? WHERE id = ?", (*new, row_id))


def migrate_subagents(conn) -> None:
    for child_id, last_tool in conn.execute("SELECT child_session_id, last_tool FROM subagents").fetchall():
        new = ids.normalize_verb(last_tool)
        if new != last_tool:
            conn.execute("UPDATE subagents SET last_tool = ? WHERE child_session_id = ?", (new, child_id))


STEPS: list[Callable[[Any], None]] = [migrate_cards, migrate_turns, migrate_activity_log, migrate_subagents]


def _run_steps(conn) -> None:
    tables = _tables(conn)
    for step in STEPS:
        table = step.__name__.removeprefix("migrate_")
        if table in tables or table not in _DATA_TABLES:
            step(conn)


def to_v2(conn, *, wait_ms: int = LOCK_WAIT_MS) -> Result:
    """Back up and migrate under the write lock; ``busy`` (nothing written, retry later) if it is held elsewhere."""
    try:
        if not begin_immediate(conn, wait_ms):
            log.info("session-board: database busy; the v2 migration is retried later")
            return Result("busy")
    except sqlite3.Error:
        log.exception("session-board: could not start the v2 migration")
        return Result("failed")
    backup_path = None
    try:
        if user_version(conn) >= VERSION:  # another process migrated meanwhile
            conn.commit()
            return Result("current")
        if has_data(conn):
            try:  # copy the v1 data before it changes; no backup → no migration
                backup_path = backup(conn)
            except Exception:  # noqa: BLE001
                conn.rollback()
                log.exception("session-board: backup before the v2 migration failed; not migrating")
                return Result("failed")
        _run_steps(conn)
        conn.execute(f"PRAGMA user_version = {VERSION}")
        conn.commit()
        return Result("migrated", backup_path)
    except Exception:  # noqa: BLE001 — never break opening the store; the old data stays
        conn.rollback()
        log.exception("session-board: v2 migration failed; rolled back, old data kept")
        return Result("failed", backup_path)


# ── cleanup of Turkish ids written by an old-version process after the migration ───────────────────
def _marks(values: list[str]) -> str:
    return ",".join("?" * len(values))


def _verb_sql(col: str) -> tuple[str, list[str]]:
    """``<col>`` is an old verb, ``<old verb>: …`` or ``araç: …`` (case-sensitive, like ``ids.normalize_verb``)."""
    verbs = ids.legacy(ids.VERBS)
    head = f"substr({col}, 1, instr({col}, ': ') - 1)"
    return (f"({col} IN ({_marks(verbs)}) OR {col} GLOB ? OR (instr({col}, ': ') > 0 AND {head} IN ({_marks(verbs)})))",
            [*verbs, ids.TOOL_TEMPLATE[0] + "*", *verbs])


def needs_cleanup(conn) -> bool:
    """Read-only: is any old Turkish id stored? (cheap; no write lock)"""
    tables = _tables(conn)
    if "cards" in tables:
        parts, args = [], []
        for col, table in (("stage", ids.STAGES), ("substate", ids.SUBSTATES), ("note", ids.NOTES),
                           *((k, ids.LABELS[k]) for k in _LABEL_KEYS)):
            old = ids.legacy(table)
            if old:
                parts.append(f"{col} IN ({_marks(old)})")
                args += old
        if conn.execute(f"SELECT 1 FROM cards WHERE {' OR '.join(parts)} LIMIT 1", args).fetchone():
            return True
        for (activity,) in conn.execute("SELECT activity FROM cards WHERE activity IS NOT NULL"):
            parsed = _json(activity)
            if isinstance(parsed, dict) and ids.normalize_activity(parsed) != parsed:
                return True
    if "turns" in tables:
        for (waiting,) in conn.execute("SELECT waiting FROM turns WHERE waiting NOT IN ('', '{}')"):
            parsed = _json(waiting)
            if isinstance(parsed, dict) and ids.normalize_waiting(parsed) != parsed:
                return True
    if "activity_log" in tables:
        verb_sql, verb_args = _verb_sql("verb")
        groups, subs = ids.legacy(ids.GROUPS), ids.legacy(ids.SUBSTATES)
        prefixes = [p + "*" for p in ids.ITEM_PREFIXES]
        sql = (f"SELECT 1 FROM activity_log WHERE {verb_sql} OR grp IN ({_marks(groups)}) "
               f"OR (kind = 'board' AND target IN ({_marks(subs)})) "
               f"OR (kind IN ('read', 'board') AND (target GLOB ? OR target GLOB ?)) LIMIT 1")
        if conn.execute(sql, [*verb_args, *groups, *subs, *prefixes]).fetchone():
            return True
    if "subagents" in tables:
        verb_sql, verb_args = _verb_sql("last_tool")
        if conn.execute(f"SELECT 1 FROM subagents WHERE {verb_sql} LIMIT 1", verb_args).fetchone():
            return True
    return False


def cleanup(conn, *, wait_ms: int = LOCK_WAIT_MS) -> Result:
    """Rewrite old Turkish ids in a v2 database (only when some exist; short lock wait, no backup)."""
    try:
        if not needs_cleanup(conn):
            return Result("current")
        if not begin_immediate(conn, wait_ms):
            return Result("busy")
    except sqlite3.Error:
        log.debug("session-board: cleanup check failed", exc_info=True)
        return Result("failed")
    try:
        _run_steps(conn)
        conn.commit()
        return Result("cleaned")
    except Exception:  # noqa: BLE001
        conn.rollback()
        log.exception("session-board: cleanup of old ids failed; rolled back")
        return Result("failed")


def maintain(conn, *, wait_ms: int = LOCK_WAIT_MS) -> Result:
    """Migration if the database is older than v2, else the cleanup. Never raises."""
    try:
        if user_version(conn) < VERSION:
            return to_v2(conn, wait_ms=wait_ms)
        return cleanup(conn, wait_ms=wait_ms)
    except Exception:  # noqa: BLE001
        log.exception("session-board: maintenance failed")
        return Result("failed")
