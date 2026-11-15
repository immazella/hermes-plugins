"""session-board REST — /api/plugins/session-board/*.

Tek doğruluk kaynağı ajan tarafıyla paylaşılan SQLite'tır (``plugin-data/session-board/data.db``).
Oturum içeriğine dokunulmaz; ``state.db``'den yalnızca üst veri (başlık, model, klasör, arşiv bayrağı)
salt okunur açılır.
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

_PKG = Path(__file__).resolve().parent.parent
_CORE = "session_board_core"


def core(name: str):
    """Paket kökündeki ``session_board_core`` alt modülünü yükle (bu dosya paketin parçası olarak içe
    aktarılmadığı için göreli import kullanılamaz)."""
    if _CORE not in sys.modules:
        spec = importlib.util.spec_from_file_location(
            _CORE, _PKG / _CORE / "__init__.py", submodule_search_locations=[str(_PKG / _CORE)])
        if spec is None or spec.loader is None:
            raise ImportError(f"{_CORE} bulunamadı: {_PKG}")
        module = importlib.util.module_from_spec(spec)
        sys.modules[_CORE] = module
        spec.loader.exec_module(module)
    return importlib.import_module(f"{_CORE}.{name}")


rules = core("rules")
runtime = core("runtime")
backfill = core("backfill")
router = APIRouter()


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
    """Alt ajanlar: önce state.db'den eksikleri doldur / takılıları uzlaştır (salt okunur), sonra depodan oku."""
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
                if store.conn.in_transaction:  # yarım kalan yazım ajan sürecinin kancalarını kilitlemesin
                    store.conn.rollback()
            finally:
                conn.close()
    return store.subagents_for(ids)


def _decorate(card: dict, settings: dict, now: float) -> dict:
    return {
        **card,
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
    cards = {raw: _decorate(card, settings, now) for raw, card in store.cards_for(ids).items()}
    archived: list[dict] = []
    if body.get("include_archived"):
        all_cards = {c["session_id"]: c for c in store.all_cards()}
        for sid, meta in _session_meta(list(all_cards), archived_only=True).items():
            archived.append({"id": sid, **meta})
            cards.setdefault(sid, _decorate(all_cards[sid], settings, now))
    meta = _session_meta(sorted(set(ids) | {a["id"] for a in archived}))
    return {"cards": cards, "meta": meta, "archived": archived, "settings": settings,
            "subagents": _subagents(store, ids),
            "counts": {stage: store.count_stage(stage) for stage in rules.STAGES}, "now": now}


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
    return {"settings": runtime.get_store().settings()}


@router.put("/settings")
async def put_settings(body: dict = Body(...)) -> dict:
    settings, err = runtime.get_store().set_settings(body)
    if err:
        raise HTTPException(status_code=422, detail=err)
    return {"settings": settings}
