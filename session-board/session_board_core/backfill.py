"""Alt ajanları ``state.db``'den geriye dönük doldurma + takılı ``running`` satırları uzlaştırma.

Saf: bağlantıyı çağıran açar (salt okunur). Var olan (canlı kancalarla yazılmış) satırlara dokunmaz; yalnız
``running`` kalıp oturumu ``ended_at`` taşıyanları ``unknown`` yapar. Alt ajan oturumu: ``parent_session_id`` dolu
ve ``model_config`` içinde ``_delegate_from`` ya da başlığı ``Subagent:`` ile başlıyor (sıkıştırma devamları hariç).
"""

from __future__ import annotations

import sqlite3
from typing import Iterable

from .store import Store

_PREFIX = "Subagent:"
_MAX_NODES = 500


def _columns(conn: sqlite3.Connection) -> set[str]:
    return {row[1] for row in conn.execute("PRAGMA table_info(sessions)")}


def _children(conn: sqlite3.Connection, parents: list[str], has_config: bool) -> list[tuple]:
    marks = ",".join("?" * len(parents))
    marker = "(title LIKE 'Subagent:%'" + (" OR model_config LIKE '%\"_delegate_from\"%')" if has_config else ")")
    return conn.execute(
        f"SELECT id, parent_session_id, title, started_at, ended_at FROM sessions "
        f"WHERE parent_session_id IN ({marks}) AND {marker}", parents).fetchall()


def _first(conn: sqlite3.Connection, sql: str, args: tuple):
    try:
        row = conn.execute(sql, args).fetchone()
    except sqlite3.Error:
        return None
    return row[0] if row else None


def _goal(conn: sqlite3.Connection, child_id: str, title: str | None) -> str:
    if title:
        return title[len(_PREFIX):].strip() if title.startswith(_PREFIX) else title
    text = _first(conn, "SELECT content FROM messages WHERE session_id = ? AND role = 'user' "
                        "AND content IS NOT NULL AND content != '' ORDER BY id LIMIT 1", (child_id,))
    return str(text or "")[:500]


def sync_from_state(store: Store, conn: sqlite3.Connection, ids: Iterable[str]) -> None:
    cols = _columns(conn)
    if "parent_session_id" not in cols:
        return
    has_config, has_ended = "model_config" in cols, "ended_at" in cols
    if not has_ended:
        return
    frontier = list(dict.fromkeys(i for i in ids if i))
    seen: set[str] = set(frontier)
    ended: dict[str, bool] = {}
    while frontier and len(seen) < _MAX_NODES:
        found = []
        for start in range(0, len(frontier), 500):
            found += _children(conn, frontier[start:start + 500], has_config)
        frontier = []
        for child_id, parent_id, title, started_at, ended_at in found:
            if child_id in seen:
                continue
            seen.add(child_id)
            frontier.append(child_id)
            ended[child_id] = ended_at is not None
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
    store.mark_subagents_unknown([c for c, done in ended.items() if done])
