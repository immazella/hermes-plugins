"""Backfill subagents from ``state.db`` + reconcile stuck ``running`` rows.

Pure: the caller opens the connection (read-only ``state.db``). Existing rows (written by live hooks) are never
touched.

A child session (``parent_session_id`` set) is classified as:
- ``model_config._delegate_from`` equals the parent → subagent.
- ``_delegate_from`` points at another session → compaction continuation (a continuation inherits model_config).
- no marker + parent ``end_reason='compression'`` → compaction continuation (incl. continuations of the main session).
- no marker + title ``Subagent:`` → legacy subagent.
Continuations are not subagents, but they are scanned (to find subagents spawned from them) and aliased to their
parent.

Reconciliation: a ``running`` row whose (latest continuation) session has ended becomes ``unknown``. A session that
ended with ``compression`` continues, so it does not count. A child closed with ``agent_close`` gets no
``subagent_stop`` until its parallel siblings finish; it is given ``FINALIZE_GRACE`` of slack.
"""

from __future__ import annotations

import json
import sqlite3
import time
from typing import Iterable, Optional

from .store import Store

_PREFIX = "Subagent:"
_MAX_CHILDREN = 1000
FINALIZE_GRACE = 30 * 60  # seconds


def _columns(conn: sqlite3.Connection) -> set[str]:
    return {row[1] for row in conn.execute("PRAGMA table_info(sessions)")}


def _first(conn: sqlite3.Connection, sql: str, args: tuple):
    try:
        row = conn.execute(sql, args).fetchone()
    except sqlite3.Error:
        return None
    return row[0] if row else None


def _delegate_from(model_config: Optional[str]) -> Optional[str]:
    if not model_config or "_delegate_from" not in model_config:
        return None
    try:
        value = json.loads(model_config).get("_delegate_from")
    except (ValueError, TypeError, AttributeError):
        return None
    return str(value) if value else None


def _kind(parent_id: str, title: Optional[str], model_config: Optional[str], parent_end: Optional[str]) -> str:
    """'subagent' | 'continuation' | 'other'."""
    delegate = _delegate_from(model_config)
    if delegate is not None:
        return "subagent" if delegate == parent_id else "continuation"
    if parent_end == "compression":
        return "continuation"
    if (title or "").startswith(_PREFIX):
        return "subagent"
    return "other"


def _goal(conn: sqlite3.Connection, child_id: str, title: Optional[str]) -> str:
    if title:
        return title[len(_PREFIX):].strip() if title.startswith(_PREFIX) else title
    text = _first(conn, "SELECT content FROM messages WHERE session_id = ? AND role = 'user' "
                        "AND content IS NOT NULL AND content != '' ORDER BY id LIMIT 1", (child_id,))
    return str(text or "")[:500]


def _is_finished(ended_at, end_reason: Optional[str], now: float) -> bool:
    if ended_at is None or end_reason == "compression":
        return False
    return end_reason != "agent_close" or now - float(ended_at) > FINALIZE_GRACE


def sync_from_state(store: Store, conn: sqlite3.Connection, ids: Iterable[str], *,
                    now: Optional[float] = None) -> None:
    cols = _columns(conn)
    if not {"parent_session_id", "ended_at"} <= cols:
        return
    now = time.time() if now is None else now
    config_col = "c.model_config" if "model_config" in cols else "NULL"
    parent_end = "p.end_reason" if "end_reason" in cols else "NULL"
    child_end = "c.end_reason" if "end_reason" in cols else "NULL"
    frontier = list(dict.fromkeys(i for i in ids if i))
    seen: set[str] = set(frontier)
    finished: list[str] = []
    discovered = 0
    while frontier and discovered < _MAX_CHILDREN:
        found: list[tuple] = []
        for start in range(0, len(frontier), 500):
            chunk = frontier[start:start + 500]
            marks = ",".join("?" * len(chunk))
            found += conn.execute(
                f"SELECT c.id, c.parent_session_id, c.title, c.started_at, c.ended_at, {config_col}, {parent_end}, "
                f"{child_end} FROM sessions c LEFT JOIN sessions p ON p.id = c.parent_session_id "
                f"WHERE c.parent_session_id IN ({marks})", chunk).fetchall()
        frontier = []
        for child_id, parent_id, title, started_at, ended_at, config, p_end, c_end in found:
            if child_id in seen:
                continue
            kind = _kind(parent_id, title, config, p_end)
            if kind == "other":
                continue
            seen.add(child_id)
            frontier.append(child_id)
            discovered += 1
            if kind == "continuation":
                store.add_alias(child_id, parent_id)
                if store.is_subagent(child_id) and _is_finished(ended_at, c_end, now):
                    finished.append(store.resolve(child_id))
                continue
            if _is_finished(ended_at, c_end, now):
                finished.append(child_id)
            if store.is_subagent(child_id):
                continue
            summary = _first(conn, "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' "
                                   "AND content IS NOT NULL AND content != '' ORDER BY id DESC LIMIT 1", (child_id,))
            tools = _first(conn, "SELECT COUNT(*) FROM messages WHERE session_id = ? AND role = 'tool'", (child_id,))
            store.import_subagent({
                "child_session_id": child_id, "parent_session_id": parent_id, "goal": _goal(conn, child_id, title),
                "status": "completed" if ended_at is not None else "unknown", "summary": summary,
                "tool_count": tools or 0, "started_at": started_at, "ended_at": ended_at,
            })
    store.mark_subagents_unknown(finished)
