"""Substate / stage derivation from agent hooks.

The hook adapter (``hooks.py``) turns Hermes hook kwargs into calls on these methods; no Hermes dependency here.
A card is only opened by a user message (``on_user_message``); other events update an existing card.
Derivation never touches cards carrying ``manual_override`` or ``needs_rewrite``.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from typing import Any, Optional

from . import activity as act
from . import files as sfiles
from . import procs
from . import rules
from .store import Store

_PLAN_DONE = ("completed", "cancelled")
# Stored activity verbs / group ids (English identifiers; the desktop maps them to the active language).
_THINK = {"kind": "think", "verb": "thinking", "target": "", "group": "thinking"}
_REPLY = {"kind": "reply", "verb": "replying", "target": "", "group": "thinking"}
_MODEL_DONE = {"think": "thought", "reply": "replied"}
_REVIEW = {"kind": "review", "verb": "reviewing memory", "target": "", "group": "memory"}
_MODEL_MIN_MS = 500  # shorter thinking/reply spans do not clutter the log
_MERGE_GAP_S = 2.0   # two thinking/reply spans of the same kind closer than this become one row
_VAULT_ENV = ("BEYIN_VAULT", "OBSIDIAN_VAULT_PATH")
log = logging.getLogger("session-board")


def _is_background(parsed: dict) -> bool:
    """terminal(background=true) returns at once: exit code 0, but the tests have not run yet."""
    return bool(parsed.get("session_id") or parsed.get("pid") or parsed.get("process_id")
                or str(parsed.get("status") or "") == "yielded_to_background"
                or str(parsed.get("output") or "").startswith("Background process"))

_ACCESS_STATUS = (401, 403)


def _parse_result(result: Any) -> dict:
    if isinstance(result, dict):
        return result
    if isinstance(result, str):
        try:
            parsed = json.loads(result)
            return parsed if isinstance(parsed, dict) else {"output": result}
        except (ValueError, TypeError):
            return {"output": result}
    return {}


class Deriver:
    def __init__(self, store: Store):
        self.store = store
        self._texting: set[str] = set()
        self._requests: dict[str, str] = {}
        self._calls: dict[str, tuple[int, float, str]] = {}       # tool_call_id → (log row, start, session)
        self._fifo: dict[tuple[str, str], list[tuple[int, float]]] = {}  # calls without id: (session, tool) queue
        self._model: dict[str, dict] = {}                          # session → {kind, start} (thinking / reply)
        self._review: dict[str, float] = {}                        # session → background review start
        self._pre_files: dict[Any, list] = {}                      # call id | (session, tool) → [(path, existed)]
        self._lock = threading.RLock()

    # ── helpers ───────────────────────────────────────────────────────────────────────────────
    def _card(self, session_id: Optional[str]) -> Optional[dict]:
        if not session_id:
            return None
        card = self.store.get(session_id)
        if card is None or card["manual_override"] or card["needs_rewrite"]:
            return None
        return card

    def _set(self, card: dict, **kw) -> None:
        self.store.set_state(card["session_id"], actor="auto", **kw)

    def _is_test(self, tool_name: str, args: dict) -> bool:
        if tool_name != "terminal":
            return False
        # quoted text (commit messages) and heredoc bodies do not count as tests
        return act.is_test_command(str((args or {}).get("command") or ""), self.store.settings()["test_patterns"])

    def _looks_like_access_error(self, text: str) -> bool:
        return any(re.search(p, text, re.IGNORECASE) for p in self.store.settings()["access_error_patterns"])

    # ── user message (turn start) ──────────────────────────────────────────────────────────────
    def on_user_message(self, session_id: str, *, parent_session_id: Optional[str] = None,
                        model: Optional[str] = None) -> Optional[str]:
        """Turn-start derivation; returns the classification reminder to inject for the main agent."""
        if not session_id:
            return None
        with self._lock:
            if not self._start_turn(session_id, parent_session_id, model):
                return None
            card = self.store.get(session_id)
            if card is None or card["classify_nudges"] >= rules.CLASSIFY_NUDGE_LIMIT:
                return None
            text = rules.classification_reminder(card)
            if text:
                self.store.update(card["session_id"], classify_nudges=card["classify_nudges"] + 1)
            return text

    def _start_turn(self, session_id: str, parent_session_id: Optional[str], model: Optional[str]) -> bool:
        with self._lock:
            card = self.store.get(session_id)
            if card is None:
                if parent_session_id or self.store.is_subagent(session_id):
                    return False  # subagent / branch session: open no card
                card = self.store.ensure(session_id)
            sid = card["session_id"]
            self._texting.difference_update((session_id, sid))
            self._forget_pending(sid)
            self.store.reset_turn(sid)
            fields: dict[str, Any] = {}
            plan = card.get("plan")
            if plan and all(item.get("status") in _PLAN_DONE for item in plan):
                fields["plan"] = None  # a finished plan is hidden on the next turn
            if card["manual_override"]:
                fields["manual_override"] = False
            if model:
                fields["model_tool"] = model
            if fields:
                card = self.store.update(sid, **fields)
            if card["needs_rewrite"]:
                return True
            if card["stage"] == "in-review":
                self._set(card, stage="fixing", substate="reading")
            else:
                self._set(card, substate="reading")
            return True

    # ── tools ─────────────────────────────────────────────────────────────────────────────────
    # ── activity (display; independent of stage rules, written even under manual_override) ────
    def _describe(self, tool_name: str, args: Optional[dict]) -> dict:
        return act.describe(tool_name, args or {}, self.store.settings()["test_patterns"])

    def _forget_pending(self, sid: str) -> None:
        """New turn: drop an unclosed model state and calls without a result (idle time must not be counted)."""
        self._model.pop(sid, None)
        for key in [k for k, v in self._calls.items() if v[2] == sid]:
            del self._calls[key]
        for key in [k for k in self._fifo if k[0] == sid]:
            del self._fifo[key]

    @staticmethod
    def _vault_roots() -> tuple[str, ...]:
        return tuple(os.path.expanduser(os.environ[k]) for k in _VAULT_ENV if os.environ.get(k))

    def _record_start(self, session_id: str, tool_name: str, args: Optional[dict],
                      call_id: Optional[str] = None) -> None:
        card = self.store.get(session_id) if session_id else None
        if card is None:
            return
        sid = card["session_id"]
        info = self._describe(tool_name, args)
        info["group"] = act.group_for(info, tool_name, args or {}, self._vault_roots())
        now = self.store.now()
        self.store.update(sid, activity={**info, "active": True, "at": now})
        turn = self.store.turn(sid)
        files = list(turn["files"])
        if info["kind"] == "edit":
            path = str((args or {}).get("path") or (args or {}).get("file_path") or "")
            if path and path not in files:
                files.append(path)
        self.store.set_turn(sid, files=files, tool_count=turn["tool_count"] + 1)
        delta = act.line_delta(tool_name, args)
        entry = {**info, "at": now}
        if delta is not None:
            entry["added"], entry["removed"] = delta
        row_id = self.store.log_activity(sid, entry)
        if call_id:
            self._calls[call_id] = (row_id, now, sid)
        else:
            self._fifo.setdefault((sid, tool_name), []).append((row_id, now))

    # ── session files (write_file / patch / MEDIA:) ──────────────────────────────────────────────
    def _files_start(self, session_id: str, tool_name: str, args: Optional[dict], call_id: Optional[str],
                     task_id: Optional[str] = None) -> None:
        if tool_name not in sfiles.WRITE_TOOLS or not session_id:
            return
        pre = sfiles.pre_existing(tool_name, args or {}, task_id)
        self._pre_files.setdefault(call_id or (session_id, tool_name), []).append(pre)

    def _files_end(self, session_id: str, tool_name: str, args: Optional[dict], parsed: dict,
                   call_id: Optional[str]) -> None:
        if tool_name not in sfiles.WRITE_TOOLS or not session_id:
            return
        key = call_id if call_id in self._pre_files else (session_id, tool_name)
        queue = self._pre_files.get(key) or []
        pre = queue.pop(0) if queue else None
        if not queue:
            self._pre_files.pop(key, None)
        for path, created in sfiles.written_paths(tool_name, args or {}, parsed):
            new = created or (pre is not None and pre[0] == path and not pre[1])
            self.store.record_file(session_id, path, "created" if new else "edited")

    def _procs_end(self, session_id: str, tool_name: str, args: Optional[dict], parsed: dict) -> None:
        if not session_id:
            return
        proc = procs.started(tool_name, args or {}, parsed)
        if proc:
            # an absolute/~ leading `cd <dir> &&` is where the command really runs: it wins over workdir
            proc["cwd"] = procs.leading_cd(proc["command"]) or proc["cwd"]
            proc["project"] = procs.project_of(proc["cwd"])  # one git call (≤ 2 s); folder name on any failure
            self.store.record_process(session_id, proc, procs.record_start(proc["pid"]))
            return
        ended = procs.managed(tool_name, args or {}, parsed)
        if ended:
            self.store.update_process(*ended)

    def on_process_notices(self, session_id: str, text) -> None:
        """Background-process completion notices Hermes injected into the user message end their rows.

        ``text`` is the user message (a str or a multimodal list of parts); never raises."""
        with self._lock:
            try:
                found = procs.notices(text or "")
            except Exception:  # noqa: BLE001 — a notice must never block the turn
                log.debug("session-board process notices failed", exc_info=True)
                return
            for proc_id, state, exit_code in found:
                self._display(self.store.update_process, proc_id, state, exit_code)

    def on_response(self, session_id: str, text: str) -> None:
        """The assistant's final reply: every ``MEDIA:`` path is listed as a shared file."""
        with self._lock:
            for path in sfiles.media_paths(text):
                self._display(self.store.record_file, session_id, path, "media")

    def _pop_call(self, sid: str, tool_name: str, call_id: Optional[str]) -> Optional[tuple[int, float]]:
        if call_id and call_id in self._calls:
            row_id, started, _sid = self._calls.pop(call_id)
            return row_id, started
        queue = self._fifo.get((sid, tool_name))
        if queue:
            item = queue.pop(0)
            if not queue:
                self._fifo.pop((sid, tool_name), None)
            return item
        return None

    def _record_end(self, session_id: str, tool_name: str, args: Optional[dict], parsed: dict,
                    call_id: Optional[str] = None, duration_ms: Any = None, status: Optional[str] = None) -> None:
        card = self.store.get(session_id) if session_id else None
        if card is None:
            return
        sid = card["session_id"]
        call = self._pop_call(sid, tool_name, call_id)
        if call is not None:
            row_id, started = call
            ms = duration_ms if isinstance(duration_ms, (int, float)) and not isinstance(duration_ms, bool) \
                and duration_ms > 0 else (self.store.now() - started) * 1000
            ok = act.outcome(status, parsed)
            fields = {"ms": int(round(ms)), "ok": ok}
            if ok is False:  # a failed edit did not change the file
                fields.update(added=None, removed=None)
            self.store.update_log(row_id, **fields)
        if tool_name == "todo_list":
            todos = parsed.get("todos")
            if isinstance(todos, list) and not parsed.get("error"):
                plan = [{"id": str(t.get("id", "")), "content": str(t.get("content", ""))[:160],
                         "status": str(t.get("status", "pending"))} for t in todos if isinstance(t, dict)]
                self.store.update(sid, plan=plan or None)
            return
        if self._is_test(tool_name, args or {}) and not _is_background(parsed):
            exit_code = parsed.get("exit_code")
            result = act.parse_test_output(parsed.get("output"), exit_code if isinstance(exit_code, int) else None)
            if result is None:
                return
            self.store.set_turn(sid, last_test=result)
            if call is not None:
                self.store.update_log(call[0], result=result, ok=bool(result.get("ok")))
            else:
                self.store.set_last_log_result(sid, result)
            current = card.get("activity") or {}
            if current.get("kind") == "test":
                self.store.update(sid, activity={**current, "result": result})

    def _set_activity(self, session_id: str, info: dict) -> None:
        """Model state (thinking / writing a reply): not logged; the same state is not rewritten."""
        card = self.store.get(session_id) if session_id else None
        if card is None:
            return
        current = card.get("activity") or {}
        if current.get("active") and current.get("kind") == info["kind"]:
            return
        self.store.update(card["session_id"], activity={**info, "active": True, "at": self.store.now()})

    # ── background memory/skill review (memory group; never touches substate or turn counters) ──────────
    def _review_card(self, session_id: str) -> Optional[dict]:
        if not session_id or self.store.is_subagent(session_id):
            return None
        return self.store.get(session_id)

    def on_review_start(self, session_id: str) -> None:
        with self._lock:
            card = self._review_card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            now = self.store.now()
            self._review.setdefault(sid, now)
            current = card.get("activity") or {}
            if not (current.get("active") and current.get("kind") == "review"):
                self._display(lambda: self.store.update(sid, activity={**_REVIEW, "active": True, "at": now}))

    def on_review_tool_start(self, session_id: str, tool_name: str, args: Optional[dict],
                             tool_call_id: Optional[str] = None) -> None:
        with self._lock:
            card = self._review_card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            now = self.store.now()
            self._review.setdefault(sid, now)
            info = self._describe(tool_name, args)
            target = act.label(info, "long")
            self._display(lambda: self.store.update(sid, activity={**_REVIEW, "target": target, "active": True, "at": now}))
            row_id = self.store.log_activity(sid, {**info, "group": "memory", "at": now})
            if tool_call_id:
                self._calls[tool_call_id] = (row_id, now, sid)
            else:
                self._fifo.setdefault((sid, tool_name), []).append((row_id, now))

    def on_review_tool_end(self, session_id: str, tool_name: str, args: Optional[dict], result: Any,
                           status: Optional[str] = None, tool_call_id: Optional[str] = None,
                           duration_ms: Any = None) -> None:
        with self._lock:
            card = self._review_card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            call = self._pop_call(sid, tool_name, tool_call_id)
            if call is None:
                return
            row_id, started = call
            ms = duration_ms if isinstance(duration_ms, (int, float)) and not isinstance(duration_ms, bool) \
                and duration_ms > 0 else (self.store.now() - started) * 1000
            self.store.update_log(row_id, ms=int(round(ms)), ok=act.outcome(status, _parse_result(result)))

    def on_review_end(self, session_id: str) -> None:
        with self._lock:
            card = self._review_card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            started = self._review.pop(sid, None)
            if started is None:
                return
            now = self.store.now()
            # "memory review" is a stored verb the desktop maps to the active language
            self.store.log_activity(sid, {"kind": "review", "verb": "memory review", "target": "", "at": started,
                                          "group": "memory", "ms": int(round((now - started) * 1000))})
            current = card.get("activity") or {}
            if current.get("kind") == "review" and current.get("active"):
                self.store.update(sid, activity={**current, "active": False, "target": ""})

    # ── thinking / reply durations (thinking group) ───────────────────────────────────────────────
    def _model_begin(self, session_id: str, kind: str) -> None:
        card = self.store.get(session_id) if session_id else None
        if card is None:
            return
        sid = card["session_id"]
        current = self._model.get(sid)
        if current and current["kind"] == kind:
            return
        self._model_close(sid)
        self._model[sid] = {"kind": kind, "start": self.store.now()}

    def _model_close(self, session_id: str) -> None:
        """Log the running thinking/reply state; merged into the previous row when that has the same kind."""
        if not session_id:
            return
        sid = self.store.resolve(session_id)
        current = self._model.pop(sid, None)
        if current is None:
            return
        now = self.store.now()
        ms = (now - current["start"]) * 1000
        if ms < _MODEL_MIN_MS:
            return
        last = self.store.last_log(sid)
        if last and last["kind"] == current["kind"] and last["at"] is not None:
            last_end = float(last["at"]) + float(last["ms"] or 0) / 1000
            if current["start"] - last_end <= _MERGE_GAP_S:  # only truly consecutive spans merge
                self.store.update_log(last["id"], ms=int(round((now - float(last["at"])) * 1000)))
                return
        self.store.log_activity(sid, {"kind": current["kind"], "verb": _MODEL_DONE[current["kind"]], "target": "",
                                      "at": current["start"], "group": "thinking", "ms": int(round(ms))})

    def on_thinking(self, session_id: str) -> None:
        """A model call starts (pre_api_request): new stream, thinking."""
        with self._lock:
            if not session_id:
                return
            self._texting.difference_update((session_id, self.store.resolve(session_id)))
            if self.store.is_subagent(session_id):
                self.store.subagent_tool(session_id, _THINK["verb"], count=False)
                return
            self._display(self._set_activity, session_id, _THINK)
            self._display(self._model_begin, session_id, "think")

    def on_reasoning(self, session_id: str) -> None:
        with self._lock:
            if session_id and not self.store.is_subagent(session_id):
                self._display(self._set_activity, session_id, _THINK)
                self._display(self._model_begin, session_id, "think")

    def on_loop_stopped(self, session_id: str) -> None:
        """The turn was interrupted (/stop): activity goes inactive, the turn duration freezes."""
        with self._lock:
            card = self.store.get(session_id) if session_id else None
            if card is None:
                return
            self._display(self._model_close, card["session_id"])
            if (card.get("activity") or {}).get("active"):
                self.store.update(card["session_id"], activity={**card["activity"], "active": False})
            self.store.set_turn(card["session_id"], ended_at=self.store.now())

    @staticmethod
    def _display(fn, *args) -> None:
        """Substate derivation continues even if a display write fails (e.g. a DB lock)."""
        try:
            fn(*args)
        except Exception:  # noqa: BLE001
            log.debug("session-board activity display failed", exc_info=True)

    def on_tool_start(self, session_id: str, tool_name: str, args: Optional[dict],
                      tool_call_id: Optional[str] = None, task_id: Optional[str] = None) -> None:
        with self._lock:
            self._display(self._files_start, session_id, tool_name, args, tool_call_id, task_id)
            if self.store.is_subagent(session_id):  # subagent: only its row's last action on the parent card changes
                self.store.subagent_tool(session_id, act.label(self._describe(tool_name, args), "long"))
                return
            self._display(self._model_close, session_id)
            self._display(self._record_start, session_id, tool_name, args, tool_call_id)
            card = self._card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            self._texting.difference_update((session_id, sid))
            settings = self.store.settings()
            is_write = tool_name in settings["write_tools"]
            is_read = tool_name in settings["read_tools"]
            if not (is_write or is_read):
                return
            model = (card["model_tool"] or "").split(" · ")[0]
            self.store.update(sid, model_tool=f"{model} · {tool_name}" if model else tool_name)
            turn = self.store.turn(sid)
            if is_write:
                self.store.set_turn(sid, saw_write=True, saw_test=turn["saw_test"] or self._is_test(tool_name, args or {}))
                self._set(card, substate="writing")
            else:
                self.store.set_turn(sid, saw_read=True)
                if not turn["saw_write"]:
                    self._set(card, substate="reading")

    def on_tool_end(self, session_id: str, tool_name: str, args: Optional[dict], result: Any,
                    status: Optional[str] = None, error_message: Optional[str] = None,
                    tool_call_id: Optional[str] = None, duration_ms: Any = None) -> None:
        with self._lock:
            parsed = _parse_result(result)
            failed_status = status not in (None, "", "ok", "success")
            checked = {**parsed, "error": parsed.get("error") or status} if failed_status else parsed
            self._display(self._files_end, session_id, tool_name, args, checked, tool_call_id)
            self._display(self._procs_end, session_id, tool_name, args, checked)
            self._display(self._record_end, session_id, tool_name, args, parsed, tool_call_id, duration_ms, status)
            card = self._card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            exit_code = parsed.get("exit_code")
            if self._is_test(tool_name, args or {}):
                turn = self.store.turn(sid)
                passed = exit_code == 0 and not parsed.get("error")
                previous = turn["tests_passed"]
                self.store.set_turn(sid, saw_test=True, tests_passed=passed if previous is None else (previous and passed))
            failed = (status not in (None, "", "ok", "success")) or bool(parsed.get("error")) or \
                (isinstance(exit_code, int) and exit_code != 0)
            if failed:
                text = " ".join(str(x) for x in (error_message, parsed.get("error"), parsed.get("output")) if x)
                if self._looks_like_access_error(text):
                    self._set(card, substate="awaiting-access")

    def on_text(self, session_id: str) -> None:
        with self._lock:
            if not session_id or session_id in self._texting:  # once per stream; never hit the DB per token
                return
            sid = self.store.resolve(session_id)
            self._texting.update((session_id, sid))
            self._display(self._set_activity, sid, _REPLY)
            self._display(self._model_begin, sid, "reply")
            card = self._card(sid)
            if card is None:
                return
            if card["substate"] == "reading" and not self.store.turn(sid)["saw_write"]:
                self._set(card, substate="read-not-written")

    # ── waiting ───────────────────────────────────────────────────────────────────────────────
    def on_human_input(self, session_id: str, kind: str, request_id: str) -> None:
        waiting = {"approval": "awaiting-approval", "sudo": "awaiting-approval", "clarify": "awaiting-info"}.get(kind)
        with self._lock:
            card = self._card(session_id)
            if card is None or waiting is None:
                return
            sid = card["session_id"]
            turn = self.store.turn(sid)
            pending = dict(turn["waiting"])
            prev = card["substate"]
            if prev in rules.WAITING_SUBSTATES:  # nested waits: keep the first real state
                prev = next(iter(pending.values()), prev)
            pending[request_id] = prev
            self.store.set_turn(sid, waiting=pending)
            self._requests[request_id] = sid
            self._set(card, substate=waiting)

    def on_human_input_resolved(self, session_id: str, request_id: str) -> None:
        with self._lock:
            sid = self._requests.pop(request_id, None) or session_id
            card = self._card(sid)
            if card is None:
                return
            sid = card["session_id"]
            pending = dict(self.store.turn(sid)["waiting"])
            prev = pending.pop(request_id, None)
            self.store.set_turn(sid, waiting=pending)
            if pending or card["substate"] not in rules.WAITING_SUBSTATES:
                return
            self._set(card, substate=prev if prev not in rules.WAITING_SUBSTATES else "reading")

    def on_api_error(self, session_id: str, status_code: Any) -> None:
        try:
            code = int(status_code)
        except (TypeError, ValueError):
            return
        if code not in _ACCESS_STATUS:
            return
        with self._lock:
            card = self._card(session_id)
            if card is not None:
                self._set(card, substate="awaiting-access")

    # ── turn end ──────────────────────────────────────────────────────────────────────────────
    def on_turn_end(self, session_id: str) -> None:
        with self._lock:
            raw = self.store.get(session_id) if session_id else None
            if raw:
                self._display(self._model_close, raw["session_id"])
                if (raw.get("activity") or {}).get("active"):
                    self.store.update(raw["session_id"], activity={**raw["activity"], "active": False})
                self.store.set_turn(raw["session_id"], ended_at=self.store.now())  # the turn duration freezes
            card = self._card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            self._texting.difference_update((session_id, sid))
            if card["substate"] in ("awaiting-access", "awaiting-info"):
                return
            turn = self.store.turn(sid)
            if turn["saw_write"] and not turn["saw_test"]:
                self._set(card, substate="written-not-tested")
            elif turn["saw_test"] and turn["tests_passed"] and rules.auto_done_allowed(card, True):
                self.store.set_state(sid, stage="done", substate="approved", actor="auto", tests_passed=True)
            else:
                self._set(card, substate="written-not-reviewed")

    # ── subagents (never touch the parent card's stage)──────────────────────────────────────────
    def on_subagent_start(self, *, parent_session_id: Optional[str], child_session_id: Optional[str],
                          child_subagent_id: Optional[str] = None, parent_subagent_id: Optional[str] = None,
                          child_role: Optional[str] = None, child_goal: Optional[str] = None) -> None:
        if not parent_session_id or not child_session_id:
            return
        self.store.subagent_started(child_session_id, parent_id=parent_session_id, subagent_id=child_subagent_id,
                                    parent_subagent_id=parent_subagent_id, role=child_role, goal=child_goal or "")

    def on_subagent_stop(self, *, parent_session_id: Optional[str], child_session_id: Optional[str],
                         child_status: Optional[str] = None, child_summary: Any = None,
                         duration_ms: Any = None, tool_call_history: Any = None) -> None:
        if not child_session_id:
            return
        summary = child_summary if isinstance(child_summary, str) else (
            json.dumps(child_summary, ensure_ascii=False) if child_summary is not None else None)
        tools = len(tool_call_history) if isinstance(tool_call_history, list) else None
        self.store.subagent_stopped(child_session_id, parent_id=parent_session_id, status=child_status or "unknown",
                                    summary=summary, duration_ms=duration_ms, tool_count=tools)

    def on_compaction(self, old_session_id: str, new_session_id: str) -> None:
        if old_session_id and new_session_id:
            self.store.add_alias(new_session_id, old_session_id)
