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
import os
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Request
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
editor = core("editor")
procs = core("procs")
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


# ── session files ─────────────────────────────────────────────────────────────────────────────
def _session_folders(ids: list[str]) -> list[str]:
    """Project roots for display: git repo root, then cwd, of the first of ``ids`` known to state.db."""
    state = _open_state_ro()
    if state is None:
        return []
    try:
        for sid in ids:
            row = state.execute("SELECT git_repo_root, cwd FROM sessions WHERE id = ?", (sid,)).fetchone()
            if row:
                return [f for f in row if f]
    except sqlite3.Error:
        return []
    finally:
        state.close()
    return []


def _display_dir(path: str, folders: list[str]) -> str:
    parent = Path(path).parent
    for folder in folders:
        try:
            rel = parent.relative_to(folder)
        except ValueError:
            continue
        return "" if str(rel) == "." else str(rel)
    try:
        rel = parent.relative_to(Path.home())
        return "~" if str(rel) == "." else f"~/{rel}"
    except ValueError:
        return str(parent)


@router.get("/files/{session_id}")
async def list_files(session_id: str) -> dict:
    store = runtime.get_store()
    rows = store.files_for(session_id)
    root = store.file_root(session_id) or store.resolve(session_id)
    folders = _session_folders(list(dict.fromkeys([session_id, root]))) if rows else []
    files = [{**r, "name": Path(r["path"]).name, "dir": _display_dir(r["path"], folders),
              "exists": os.path.exists(r["path"])} for r in rows]
    return {"session_id": session_id, "files": files}


@router.post("/files/{session_id}/open")
async def open_file(session_id: str, body: dict = Body(default={})) -> dict:
    path = body.get("path")
    if not isinstance(path, str) or not path:
        raise HTTPException(status_code=400, detail="path required")
    if not runtime.get_store().has_file(session_id, path):  # exact match: only paths this session produced
        raise HTTPException(status_code=404, detail="not a file of this session")
    if not os.path.exists(path):
        raise HTTPException(status_code=410, detail="file no longer exists")
    try:
        via = await run_in_threadpool(editor.open_in_vscode, path)
    except OSError:
        raise HTTPException(status_code=503, detail="editor launch failed") from None
    return {"ok": True, "via": via}


# ── project folder (project chats pane: "New project") ───────────────────────────────────────
@router.post("/project-folder")
async def project_folder(body: dict = Body(default={})) -> dict:
    """Create the folder for a new project. Only absolute or ``~`` paths strictly inside the user's home;
    ``projects.create`` itself does not create folders."""
    raw = body.get("path")
    if not isinstance(raw, str) or not raw.strip():
        raise HTTPException(status_code=400, detail="path required")
    raw = raw.strip()
    if not (raw.startswith("~") or os.path.isabs(raw)):
        raise HTTPException(status_code=400, detail="path must be absolute or start with ~")
    home = os.path.realpath(os.path.expanduser("~"))
    path = os.path.realpath(os.path.expanduser(raw))
    if os.path.commonpath([home, path]) != home or path == home:
        raise HTTPException(status_code=403, detail="path must be inside the home folder")
    if os.path.exists(path) and not os.path.isdir(path):
        raise HTTPException(status_code=409, detail="a file with this name exists")
    created = not os.path.isdir(path)
    try:
        await run_in_threadpool(os.makedirs, path, exist_ok=True)
    except OSError as e:
        raise HTTPException(status_code=500, detail=f"could not create folder: {e.strerror or e}") from None
    return {"path": path, "created": created}


# ── delete a chat (project chats pane) ────────────────────────────────────────────────────────
@router.post("/delete-session")
async def delete_session(request: Request, body: dict = Body(default={})) -> dict:
    """Delete a stored chat the way the desktop sidebar does: the core ``DELETE /api/sessions/{id}`` behind its
    mutation snapshot fence (``session.delete`` RPC is not served by the session authority). Same request, so
    the core sees the caller's own principal; the core refuses a live chat."""
    sid = body.get("session_id")
    if not isinstance(sid, str) or not sid.strip():
        raise HTTPException(status_code=400, detail="session_id required")
    sid = sid.strip()
    profile = body.get("profile") if isinstance(body.get("profile"), str) and body.get("profile").strip() else None
    try:
        from hermes_cli.web_routers.sessions import delete_session_endpoint, get_session_mutation_snapshot
    except ImportError:
        raise HTTPException(status_code=501, detail="this Hermes has no session delete route") from None
    import uuid
    snap = await get_session_mutation_snapshot(sid, request, profile)
    if not snap.get("exists"):
        return {"ok": True, "already_absent": True}
    return await delete_session_endpoint(
        sid, request, profile, request_id=str(uuid.uuid4()), expected_revision=int(snap.get("runtime_revision") or 0),
        expected_generation=snap.get("runtime_generation"))


# ── background processes ──────────────────────────────────────────────────────────────────────
def _display_cwd(cwd: str | None, folders: list[str]) -> str:
    """``cwd`` shown like a file's folder (``_display_dir`` takes a file path, so pass a child of ``cwd``)."""
    return _display_dir(os.path.join(cwd, "_"), folders) if cwd else ""


async def _live_process(store, session_id: str, row: dict, folders: list[str]) -> dict:
    """A stored row with its live ``state`` and ``ports``: recorded ``running`` stays running only while the PID
    is the recorded process; a stored ``stopped``/``exited`` is never shown running (the PID may be reused).

    A PID without a recorded start time (e.g. a sandbox PID) is ``unknown``. A recorded ``running`` found dead is
    written back as ``exited`` once, so its ``ended_at`` is fixed and it is not re-checked."""
    state, ports = row["state"], []
    if row["pid"] is None or (state == "running" and row["pid_start"] is None):
        state = "unknown"
    elif state == "running":
        if await run_in_threadpool(procs.alive, row["pid"], row["pid_start"]):
            ports = await run_in_threadpool(procs.listening_ports, row["pid"])
        else:
            state = "exited"
            await run_in_threadpool(store.update_process, row["proc_id"], "exited")
            row = await run_in_threadpool(store.process, session_id, row["proc_id"]) or row
            if row["state"] != "running":  # e.g. a stop recorded meanwhile stays "stopped"
                state = row["state"]
    return {**{k: row[k] for k in ("proc_id", "command", "cwd", "started_at", "ended_at", "exit_code", "pid")},
            "dir": _display_cwd(row["cwd"], folders), "state": state, "ports": ports}


def _all_order(row: dict) -> tuple:
    """Running first (newest start first), then the rest (newest end first; no end last)."""
    if row["state"] == "running":
        return (0, -(row["started_at"] or 0))
    ended = row["ended_at"]
    return (1, 0, -ended) if ended is not None else (1, 1, -(row["started_at"] or 0))


def _focus_root(store, session_id: str) -> str:
    """The id ``GET /processes`` rows carry for ``session_id`` (a compaction alias → its lineage root)."""
    return store.file_root(session_id) or store.resolve(session_id) or session_id


FINISHED_KEEP_S = 1800  # finished processes stay in the Background list this long


@router.get("/processes")
async def list_all_processes(focus: str | None = None) -> dict:
    """Every session's running processes plus those finished within the last 30 min, with session title/project.
    ``?focus=<id>`` adds ``focus_root``: the ``session_id`` the rows of that session carry."""
    store = runtime.get_store()
    rows = await run_in_threadpool(store.processes_all, store.now(), FINISHED_KEEP_S)
    roots = list(dict.fromkeys(r["root_id"] for r in rows))
    meta = await run_in_threadpool(_session_meta, roots) if roots else {}
    folders = {root: await run_in_threadpool(_session_folders, [root]) for root in roots}
    out = []
    for r in rows:
        root, info = r["root_id"], meta.get(r["root_id"], {})
        live = await _live_process(store, root, r, folders[root])
        project = r.get("project") or info.get("project") or ""
        out.append({**live, "session_id": root, "session_title": info.get("title", ""), "project": project,
                    "description": r.get("description") or procs.describe(r["command"], project)})
    out.sort(key=_all_order)
    body = {"processes": out, "running": sum(1 for p in out if p["state"] == "running")}
    if focus:
        body["focus_root"] = await run_in_threadpool(_focus_root, store, focus)
    return body


@router.get("/processes/root/{session_id}")
async def process_root(session_id: str) -> dict:
    """``{session_id, root}``: lets the desktop match a focused (possibly compacted) session to ``GET /processes``
    rows without a second list poller."""
    store = runtime.get_store()
    return {"session_id": session_id, "root": await run_in_threadpool(_focus_root, store, session_id)}


@router.get("/processes/{session_id}")
async def list_processes(session_id: str) -> dict:
    store = runtime.get_store()
    rows = store.processes_for(session_id)
    root = store.file_root(session_id) or store.resolve(session_id)
    folders = _session_folders(list(dict.fromkeys([session_id, root]))) if rows else []
    return {"session_id": session_id, "processes": [await _live_process(store, session_id, r, folders) for r in rows]}


@router.post("/processes/{session_id}/stop")
async def stop_process(session_id: str, body: dict = Body(default={})) -> dict:
    proc_id = body.get("proc_id")
    if not isinstance(proc_id, str) or not proc_id:
        raise HTTPException(status_code=400, detail="proc_id required")
    store = runtime.get_store()
    row = store.process(session_id, proc_id)  # only a process recorded for this session's root
    if row is None:
        raise HTTPException(status_code=404, detail="not a process of this session")
    pid, start = row["pid"], row["pid_start"]
    if not await run_in_threadpool(procs.alive, pid, start):
        raise HTTPException(status_code=409, detail="process not running")
    try:
        await run_in_threadpool(procs.stop, pid, start)
    except ProcessLookupError:  # ended between the check and the signal
        raise HTTPException(status_code=409, detail="process not running") from None
    except PermissionError:
        if await run_in_threadpool(procs.alive, pid, start):
            raise HTTPException(status_code=403, detail="not permitted") from None
    store.update_process(proc_id, "stopped")
    return {"ok": True}
