"""session-board REST — /api/plugins/session-board/*.

The single source of truth is the SQLite database shared with the agent side
(``plugin-data/session-board/data.db``). Session content is never touched; ``state.db`` is opened read-only for
metadata only (title, model, folder, archived flag).

Identifiers (stage / substate / labels) are English; request bodies may still carry the old Turkish ids, which are
normalized (``session_board_core.ids``). Responses are always English.

Settings (``GET/PUT /settings``, also returned by ``/board``) include ``language`` (``auto|tr|en``) for the desktop
UI. ``/board`` and ``GET/PUT /settings`` also carry a top-level ``system_language`` (``tr|en``, the computer's
system language; ``null`` when it cannot be determined → the desktop uses the app locale) that the desktop uses when
``language`` is ``auto``. It is detected in a worker thread (the first detection may run a subprocess for up to a few
seconds; it must not block the server's event loop) and cached for the process. Error ``detail`` strings are canonical English;
the desktop maps known rule rejections to its language.
"""

from __future__ import annotations

import importlib
import importlib.util
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException
from starlette.concurrency import run_in_threadpool

_PKG = Path(__file__).resolve().parent.parent
_CORE = "session_board_core"


def core(name: str):
    """Load a ``session_board_core`` submodule from the package root (this file is not imported as part of the
    package, so relative imports are not available)."""
    if _CORE not in sys.modules:
        spec = importlib.util.spec_from_file_location(
            _CORE, _PKG / _CORE / "__init__.py", submodule_search_locations=[str(_PKG / _CORE)])
        if spec is None or spec.loader is None:
            raise ImportError(f"{_CORE} not found: {_PKG}")
        module = importlib.util.module_from_spec(spec)
        sys.modules[_CORE] = module
        spec.loader.exec_module(module)
    return importlib.import_module(f"{_CORE}.{name}")


rules = core("rules")
runtime = core("runtime")
backfill = core("backfill")
activity = core("activity")
locale_detect = core("locale_detect")
router = APIRouter()


async def _system_language():
    """``tr`` | ``en`` | ``None``, off the event loop (cached after the first call)."""
    return await run_in_threadpool(locale_detect.system_language)


def state_db_path() -> Path:
    from hermes_constants import get_hermes_home
    return get_hermes_home() / "state.db"


def _session_meta(ids: list[str], *, archived_only: bool = False) -> dict[str, dict]:
    path = state_db_path()
    if not ids or not path.exists():
        return {}
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
    except sqlite3.Error:
        return {}
    try:
        out = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            marks = ",".join("?" * len(chunk))
            sql = (f"SELECT id, title, model, cwd, git_repo_root, archived FROM sessions WHERE id IN ({marks})"
                   + (" AND archived = 1" if archived_only else ""))
            for sid, title, model, cwd, repo, archived in conn.execute(sql, chunk):
                folder = repo or cwd or ""
                out[sid] = {"title": title or "", "model": model or "", "cwd": cwd or "",
                            "project": Path(folder).name if folder else "", "archived": bool(archived)}
        return out
    except sqlite3.Error:
        return {}
    finally:
        conn.close()


def _subagents(store, ids: list[str]) -> dict[str, list[dict]]:
    """Subagents: first backfill missing rows / reconcile stuck ones from state.db (read-only), then read the store."""
    path = state_db_path()
    if ids and path.exists():
        try:
            conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
        except sqlite3.Error:
            conn = None
        if conn is not None:
            try:
                backfill.sync_from_state(store, conn, ids, now=time.time())
            except sqlite3.Error:
                if store.conn.in_transaction:  # a half-done write must not lock the agent process's hooks
                    store.conn.rollback()
            finally:
                conn.close()
    return store.subagents_for(ids)


def _open_state_ro():
    path = state_db_path()
    if not path.exists():
        return None
    try:
        return sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
    except sqlite3.Error:
        return None


def _attach_thoughts(store, sid: str, entries: list[dict], state) -> list[dict]:
    """Attach a short snippet of what was thought to thinking rows: the reasoning text of the same session's (and its
    compaction aliases') assistant message whose timestamp falls at the end of the thinking span. Read-only; on
    error the entries are returned unchanged. Snippets stay in the model's own language."""
    thinks = [e for e in entries if e.get("kind") == "think" and not e.get("target") and e.get("at") is not None]
    if not thinks or state is None:
        return entries
    ends = [float(e["at"]) + float(e.get("ms") or 0) / 1000 for e in thinks]
    lo, hi = min(float(e["at"]) for e in thinks), max(ends) + 2
    ids = [sid] + store.aliases_of(sid)
    marks = ",".join("?" * len(ids))
    try:
        rows = state.execute(
            f"SELECT timestamp, substr(coalesce(nullif(reasoning, ''), reasoning_content, ''), 1, 600) FROM messages "
            f"WHERE session_id IN ({marks}) AND role = 'assistant' AND timestamp BETWEEN ? AND ? ORDER BY timestamp",
            (*ids, lo, hi)).fetchall()
    except sqlite3.Error:
        return entries
    for e, end in zip(thinks, ends):
        for ts, text in rows:
            if float(e["at"]) <= float(ts or 0) <= end + 2:
                snippet = activity.thought_snippet(text)
                if snippet:
                    e["target"] = snippet
                break
    return entries


def _decorate(card: dict, settings: dict, now: float, state=None) -> dict:
    store = runtime.get_store()
    turn = store.turn(card["session_id"])
    return {
        **card,
        # full file paths never reach the front end; only the count
        "turn": {"file_count": len(turn["files"]), **{k: turn[k] for k in ("tool_count", "last_test", "started_at",
                                                                          "ended_at")}},
        # badge tooltip: recent actions grouped (not a flat list); up to the store limit (50) rows are summarised
        "groups": activity.summarize(_attach_thoughts(store, card["session_id"],
                                                      store.activity_log(card["session_id"], 50), state)),
        "classified": rules.is_classified(card),
        "stale": rules.is_stale(card, now=now, minutes=settings["stale_minutes"]),
        "time_in_state": max(0.0, now - float(card.get("substate_changed_at") or now)),
    }


def _respond(card: dict, err: str | None) -> dict:
    if err:
        raise HTTPException(status_code=409, detail=err)
    store = runtime.get_store()
    return {"card": _decorate(card, store.settings(), time.time())}


@router.get("/health")
async def health() -> dict:
    return {"ok": True}


@router.post("/board")
async def board(body: dict = Body(default={})) -> dict[str, Any]:
    store = runtime.get_store()
    settings = store.settings()
    now = time.time()
    ids = [str(i) for i in (body.get("ids") or []) if i][:2000]
    state = _open_state_ro()
    try:
        cards = {raw: _decorate(card, settings, now, state) for raw, card in store.cards_for(ids).items()}
    finally:
        if state is not None:
            state.close()
    archived: list[dict] = []
    if body.get("include_archived"):
        all_cards = {c["session_id"]: c for c in store.all_cards()}
        for sid, meta in _session_meta(list(all_cards), archived_only=True).items():
            archived.append({"id": sid, **meta})
            cards.setdefault(sid, _decorate(all_cards[sid], settings, now))
    meta = _session_meta(sorted(set(ids) | {a["id"] for a in archived}))
    return {"cards": cards, "meta": meta, "archived": archived, "settings": settings,
            "subagents": _subagents(store, ids),
            "counts": {stage: store.count_stage(stage) for stage in rules.STAGES}, "now": now,
            "system_language": await _system_language()}


@router.post("/cards/{session_id}/stage")
async def set_stage(session_id: str, body: dict = Body(...)) -> dict:
    return _respond(*runtime.get_store().user_set_stage(session_id, str(body.get("stage") or "")))


@router.post("/cards/{session_id}/substate")
async def set_substate(session_id: str, body: dict = Body(...)) -> dict:
    return _respond(*runtime.get_store().user_set_substate(session_id, body.get("substate")))


@router.post("/cards/{session_id}/labels")
async def set_labels(session_id: str, body: dict = Body(...)) -> dict:
    changes = {k: body[k] for k in rules.LABEL_VALUES if k in body}
    return _respond(*runtime.get_store().user_set_labels(session_id, changes))


@router.get("/settings")
async def get_settings() -> dict:
    return {"settings": runtime.get_store().settings(), "system_language": await _system_language()}


@router.put("/settings")
async def put_settings(body: dict = Body(...)) -> dict:
    settings, err = runtime.get_store().set_settings(body)
    if err:
        raise HTTPException(status_code=422, detail=err)
    return {"settings": settings, "system_language": await _system_language()}
