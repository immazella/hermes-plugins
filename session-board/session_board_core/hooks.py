"""Adapters that turn Hermes hook kwargs into ``Deriver`` calls.

None of them raises: an exception inside ``pre_tool_call`` BLOCKS the tool (fail-closed), so every adapter
swallows its own error and returns ``None``. Only ``pre_llm_call`` returns a value (context).
"""

from __future__ import annotations

import logging
from typing import Callable, Optional

from .deriver import Deriver

log = logging.getLogger("session-board")


def state_db_session_for_key(session_key: str) -> Optional[str]:
    """agent_loop_stopped only provides session_key; look up the newest session id in state.db (read-only)."""
    if not session_key:
        return None
    try:
        import sqlite3

        from hermes_constants import get_hermes_home
        path = get_hermes_home() / "state.db"
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=1)
        try:
            row = conn.execute("SELECT id FROM sessions WHERE session_key = ? ORDER BY started_at DESC LIMIT 1",
                               (session_key,)).fetchone()
        finally:
            conn.close()
        return row[0] if row else None
    except Exception:  # noqa: BLE001
        return None


def make_hooks(get_deriver: Callable[[], Deriver],
               resolve_session_key: Callable[[str], Optional[str]] = state_db_session_for_key,
               ) -> dict[str, Callable[..., None]]:
    def safe(fn):
        def wrapper(**kw):  # not functools.wraps: the signature must look like **kwargs (plugins doctor)
            try:
                return fn(get_deriver(), kw)
            except Exception:  # noqa: BLE001
                log.debug("session-board hook %s failed", fn.__name__, exc_info=True)
            return None
        wrapper.__name__ = wrapper.__qualname__ = fn.__name__
        return wrapper

    def sid(kw) -> str:
        return kw.get("session_id") or kw.get("task_id") or ""

    # Live turn id: pre_llm_call only fires for real turns. Hermes' background review fork reuses the same
    # session_id with a different turn_id and never fires pre_llm_call; its events must not leave the badge stuck
    # on "thinking" or write ghost rows to the log. If the turn is unknown (plugin loaded mid-turn) events pass.
    live_turns: dict[str, str] = {}

    def foreign(kw) -> bool:
        turn = str(kw.get("turn_id") or "")
        live = live_turns.get(sid(kw))
        return bool(turn and live and turn != live)

    @safe
    def pre_llm_call(d, kw):
        if kw.get("turn_id") and sid(kw):
            live_turns[sid(kw)] = str(kw["turn_id"])
            d.on_review_end(sid(kw))  # a new live turn ends any running background review
        # The only hook that returns context: a short reminder to the main agent in an unclassified session
        # (appended to the user message; the system prompt is unchanged → prompt-cache safe).
        if sid(kw):  # completion notices of background processes arrive inside the user message
            try:  # own guard: a notice failure must never skip on_user_message (turn, card, reminder)
                d.on_process_notices(sid(kw), kw.get("user_message") or "")
            except Exception:  # noqa: BLE001
                log.debug("session-board process notices failed", exc_info=True)
        text = d.on_user_message(sid(kw), parent_session_id=kw.get("parent_session_id"), model=kw.get("model"))
        return {"context": text} if text else None

    @safe
    def pre_tool_call(d, kw):
        if foreign(kw):  # background memory/skill review: logged in the memory group, substate untouched
            d.on_review_tool_start(sid(kw), kw.get("tool_name") or "", kw.get("args") or {},
                                   tool_call_id=kw.get("tool_call_id"))
            return
        d.on_tool_start(sid(kw), kw.get("tool_name") or "", kw.get("args") or {}, tool_call_id=kw.get("tool_call_id"),
                        task_id=kw.get("task_id"))

    @safe
    def post_tool_call(d, kw):
        if foreign(kw):
            d.on_review_tool_end(sid(kw), kw.get("tool_name") or "", kw.get("args") or {}, kw.get("result"),
                                 status=kw.get("status"), tool_call_id=kw.get("tool_call_id"),
                                 duration_ms=kw.get("duration_ms"))
            return
        d.on_tool_end(sid(kw), kw.get("tool_name") or "", kw.get("args") or {}, kw.get("result"),
                      status=kw.get("status"), error_message=kw.get("error_message"),
                      tool_call_id=kw.get("tool_call_id"), duration_ms=kw.get("duration_ms"))

    @safe
    def on_stream_delta(d, kw):
        if not str(kw.get("delta") or "").strip() or foreign(kw):
            return
        if kw.get("kind") == "text":
            d.on_text(sid(kw))
        elif kw.get("kind") == "reasoning":
            d.on_reasoning(sid(kw))

    @safe
    def pre_api_request(d, kw):
        if foreign(kw):
            d.on_review_start(sid(kw))
            return
        d.on_thinking(sid(kw))

    @safe
    def post_api_request(d, kw):
        # The background review has no end hook: a model response without tool calls is its last step.
        if foreign(kw) and str(kw.get("finish_reason") or "") not in ("tool_calls", "tool_use", "function_call"):
            d.on_review_end(sid(kw))

    @safe
    def agent_loop_stopped(d, kw):
        session_id = kw.get("session_id") or resolve_session_key(str(kw.get("session_key") or ""))
        if session_id:
            d.on_loop_stopped(session_id)

    @safe
    def on_interim_message(d, kw):
        if str(kw.get("text") or "").strip() and not foreign(kw):
            d.on_text(sid(kw))

    @safe
    def on_human_input_request(d, kw):
        d.on_human_input(sid(kw), kw.get("kind") or "", kw.get("request_id") or "")

    @safe
    def on_human_input_resolved(d, kw):
        d.on_human_input_resolved(sid(kw), kw.get("request_id") or "")

    @safe
    def api_request_error(d, kw):
        if foreign(kw):
            return
        d.on_api_error(sid(kw), kw.get("status_code"))

    @safe
    def post_llm_call(d, kw):
        if foreign(kw):
            return
        d.on_response(sid(kw), str(kw.get("assistant_response") or ""))
        d.on_turn_end(sid(kw))

    @safe
    def subagent_start(d, kw):
        d.on_subagent_start(parent_session_id=kw.get("parent_session_id"), child_session_id=kw.get("child_session_id"),
                            child_subagent_id=kw.get("child_subagent_id"),
                            parent_subagent_id=kw.get("parent_subagent_id"), child_role=kw.get("child_role"),
                            child_goal=kw.get("child_goal"))

    @safe
    def subagent_stop(d, kw):
        d.on_subagent_stop(parent_session_id=kw.get("parent_session_id"), child_session_id=kw.get("child_session_id"),
                           child_status=kw.get("child_status"), child_summary=kw.get("child_summary"),
                           duration_ms=kw.get("duration_ms"), tool_call_history=kw.get("tool_call_history"))

    @safe
    def post_compaction(d, kw):
        d.on_compaction(kw.get("old_session_id") or "", kw.get("session_id") or "")

    return {
        "pre_llm_call": pre_llm_call,
        "pre_tool_call": pre_tool_call,
        "post_tool_call": post_tool_call,
        "on_stream_delta": on_stream_delta,
        "pre_api_request": pre_api_request,
        "post_api_request": post_api_request,
        "agent_loop_stopped": agent_loop_stopped,
        "on_interim_message": on_interim_message,
        "on_human_input_request": on_human_input_request,
        "on_human_input_resolved": on_human_input_resolved,
        "api_request_error": api_request_error,
        "post_llm_call": post_llm_call,
        "post_compaction": post_compaction,
        "subagent_start": subagent_start,
        "subagent_stop": subagent_stop,
    }
