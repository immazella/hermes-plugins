"""One-time data migration v1 → v2: old Turkish identifiers → English identifiers (``ids`` tables).

``PRAGMA user_version`` < 2 marks an older database. Before anything is changed a non-empty file database is copied
with the sqlite backup API to ``<db>.bak-v1-<unix time>`` next to it. The migration then runs in one transaction
(``BEGIN IMMEDIATE``, so two processes opening the store at once cannot both migrate) and sets ``user_version = 2``.
Unknown values are left untouched. A failure rolls the transaction back, keeps the old data and is logged; the next
open tries again. Opening the store never raises because of the migration.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
from typing import Any, Callable, Optional

from . import ids

VERSION = 2
log = logging.getLogger("session-board")

_DATA_TABLES = ("cards", "turns", "activity_log", "subagents")
_LABEL_KEYS = ("delegation", "risk", "verification", "work_type")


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


def backup(conn, *, now: Callable[[], float] = time.time) -> Optional[str]:
    """Copy the database next to itself (``<db>.bak-v1-<unix>``); ``None`` for an in-memory database."""
    path = db_path(conn)
    if not path:
        return None
    target = f"{path}.bak-v1-{int(now())}"
    n = 1
    while os.path.exists(target):
        n += 1
        target = f"{path}.bak-v1-{int(now())}-{n}"
    dest = sqlite3.connect(target)
    try:
        conn.backup(dest)
    finally:
        dest.close()
    return target


# ── migration steps (each takes the connection inside the open transaction) ─────────────────────────
def _json(text: Any) -> Any:
    if not text:
        return None
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return None


def _activity(value: Any) -> Any:
    """``cards.activity`` JSON object: verb, group and (for review / board rows) the target."""
    if not isinstance(value, dict):
        return value
    out = dict(value)
    if "verb" in out:
        out["verb"] = ids.normalize_verb(out["verb"])
    if "group" in out:
        out["group"] = ids.normalize_group(out["group"])
    if out.get("kind") == "review":  # target is a "<verb>: <target>" label of the review's current tool
        out["target"] = ids.normalize_verb(out.get("target"))
    elif out.get("kind") == "board":  # target is the substate passed to session_set_substate
        out["target"] = ids.normalize_substate(out.get("target"))
    return out


def migrate_cards(conn) -> None:
    rows = conn.execute("SELECT session_id, stage, substate, delegation, risk, verification, work_type, note, activity "
                        "FROM cards").fetchall()
    for sid, stage, substate, delegation, risk, verification, work_type, note, activity in rows:
        labels = dict(zip(_LABEL_KEYS, (delegation, risk, verification, work_type)))
        new = {"stage": ids.normalize_stage(stage), "substate": ids.normalize_substate(substate),
               **{k: ids.normalize_label(k, v) for k, v in labels.items()}, "note": ids.normalize_note(note)}
        parsed = _json(activity)
        if isinstance(parsed, dict):
            migrated = _activity(parsed)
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
        migrated = {k: ids.normalize_substate(v) for k, v in parsed.items()}
        if migrated != parsed:
            conn.execute("UPDATE turns SET waiting = ? WHERE session_id = ?",
                         (json.dumps(migrated, ensure_ascii=False), sid))


def migrate_activity_log(conn) -> None:
    for row_id, kind, verb, target, grp in conn.execute(
            "SELECT id, kind, verb, target, grp FROM activity_log").fetchall():
        new_target = ids.normalize_substate(target) if kind == "board" else target
        if kind in ("read", "board"):  # only search / board rows ever carried an 'arama: ' / 'pano: ' prefix
            new_target = ids.normalize_item(new_target)
        new = (ids.normalize_verb(verb), new_target, ids.normalize_group(grp))
        if new != (verb, target, grp):
            conn.execute("UPDATE activity_log SET verb = ?, target = ?, grp = ? WHERE id = ?", (*new, row_id))


def migrate_subagents(conn) -> None:
    for child_id, last_tool in conn.execute("SELECT child_session_id, last_tool FROM subagents").fetchall():
        new = ids.normalize_verb(last_tool)
        if new != last_tool:
            conn.execute("UPDATE subagents SET last_tool = ? WHERE child_session_id = ?", (new, child_id))


STEPS: list[Callable[[Any], None]] = [migrate_cards, migrate_turns, migrate_activity_log, migrate_subagents]


def to_v2(conn) -> bool:
    """Run every step in one transaction and set ``user_version = 2``. Returns ``False`` (old data kept) on failure."""
    try:
        if conn.in_transaction:
            conn.commit()
        conn.execute("BEGIN IMMEDIATE")
    except sqlite3.Error:
        log.exception("session-board: could not start the v2 migration")
        return False
    try:
        if user_version(conn) < VERSION:  # another process may have migrated meanwhile
            tables = _tables(conn)
            for step in STEPS:
                table = step.__name__.removeprefix("migrate_")
                if table in tables or table not in _DATA_TABLES:
                    step(conn)
            conn.execute(f"PRAGMA user_version = {VERSION}")
        conn.commit()
        return True
    except Exception:  # noqa: BLE001 — never break opening the store; the old data stays
        conn.rollback()
        log.exception("session-board: v2 migration failed; rolled back, old data kept")
        return False
