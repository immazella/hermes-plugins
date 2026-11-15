"""Hermes kanca kwargs'ını ``Deriver`` çağrılarına çeviren adaptörler.

Hiçbiri istisna fırlatmaz: ``pre_tool_call`` içinde bir istisna aracı BLOKLAR (fail-closed), bu yüzden
her adaptör kendi hatasını yutup ``None`` döndürür. Yalnız ``pre_llm_call`` değer döndürür (bağlam).
"""

from __future__ import annotations

import logging
from typing import Callable

from .deriver import Deriver

log = logging.getLogger("session-board")


def make_hooks(get_deriver: Callable[[], Deriver]) -> dict[str, Callable[..., None]]:
    def safe(fn):
        def wrapper(**kw):  # functools.wraps değil: imza **kwargs olarak görünmeli (plugins doctor)
            try:
                return fn(get_deriver(), kw)
            except Exception:  # noqa: BLE001
                log.debug("session-board hook %s failed", fn.__name__, exc_info=True)
            return None
        wrapper.__name__ = wrapper.__qualname__ = fn.__name__
        return wrapper

    def sid(kw) -> str:
        return kw.get("session_id") or kw.get("task_id") or ""

    @safe
    def pre_llm_call(d, kw):
        # Tek bağlam döndüren kanca: sınıflandırılmamış oturumda ana ajana kısa hatırlatma (kullanıcı
        # mesajına eklenir, sistem istemi değişmez → önbellek güvenli).
        text = d.on_user_message(sid(kw), parent_session_id=kw.get("parent_session_id"), model=kw.get("model"))
        return {"context": text} if text else None

    @safe
    def pre_tool_call(d, kw):
        d.on_tool_start(sid(kw), kw.get("tool_name") or "", kw.get("args") or {})

    @safe
    def post_tool_call(d, kw):
        d.on_tool_end(sid(kw), kw.get("tool_name") or "", kw.get("args") or {}, kw.get("result"),
                      status=kw.get("status"), error_message=kw.get("error_message"))

    @safe
    def on_stream_delta(d, kw):
        if kw.get("kind") == "text" and str(kw.get("delta") or "").strip():
            d.on_text(sid(kw))

    @safe
    def on_interim_message(d, kw):
        if str(kw.get("text") or "").strip():
            d.on_text(sid(kw))

    @safe
    def on_human_input_request(d, kw):
        d.on_human_input(sid(kw), kw.get("kind") or "", kw.get("request_id") or "")

    @safe
    def on_human_input_resolved(d, kw):
        d.on_human_input_resolved(sid(kw), kw.get("request_id") or "")

    @safe
    def api_request_error(d, kw):
        d.on_api_error(sid(kw), kw.get("status_code"))

    @safe
    def post_llm_call(d, kw):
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
        "on_interim_message": on_interim_message,
        "on_human_input_request": on_human_input_request,
        "on_human_input_resolved": on_human_input_resolved,
        "api_request_error": api_request_error,
        "post_llm_call": post_llm_call,
        "post_compaction": post_compaction,
        "subagent_start": subagent_start,
        "subagent_stop": subagent_stop,
    }
