"""Ajan kancalarından alt durum / aşama türetme.

Kanca adaptörü (``__init__.py``) Hermes kanca kwargs'ını bu metotlara çevirir; burada Hermes'e bağımlılık yok.
Kart yalnızca bir kullanıcı mesajıyla (``on_user_message``) açılır; diğer olaylar var olan kartı günceller.
``manual_override`` ya da ``needs_rewrite`` taşıyan kartlara türetme dokunmaz.
"""

from __future__ import annotations

import json
import re
import threading
from typing import Any, Optional

from . import rules
from .store import Store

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
        self._lock = threading.RLock()

    # ── yardımcılar ───────────────────────────────────────────────────────────────────────────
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
        command = str((args or {}).get("command") or "")
        return any(re.search(p, command) for p in self.store.settings()["test_patterns"])

    def _looks_like_access_error(self, text: str) -> bool:
        return any(re.search(p, text, re.IGNORECASE) for p in self.store.settings()["access_error_patterns"])

    # ── kullanıcı mesajı (tur başı) ────────────────────────────────────────────────────────────
    def on_user_message(self, session_id: str, *, parent_session_id: Optional[str] = None,
                        model: Optional[str] = None) -> Optional[str]:
        """Tur başı türetmesi; ana ajana enjekte edilecek sınıflandırma hatırlatmasını döndürür."""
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
                    return False  # alt ajan / dal oturumu: kart açma
                card = self.store.ensure(session_id)
            sid = card["session_id"]
            self._texting.difference_update((session_id, sid))
            self.store.reset_turn(sid)
            fields: dict[str, Any] = {}
            if card["manual_override"]:
                fields["manual_override"] = False
            if model:
                fields["model_tool"] = model
            if fields:
                card = self.store.update(sid, **fields)
            if card["needs_rewrite"]:
                return True
            if card["stage"] == "incelemede":
                self._set(card, stage="duzeltmede", substate="okunuyor")
            else:
                self._set(card, substate="okunuyor")
            return True

    # ── araçlar ───────────────────────────────────────────────────────────────────────────────
    def on_tool_start(self, session_id: str, tool_name: str, args: Optional[dict]) -> None:
        with self._lock:
            if self.store.subagent_tool(session_id, tool_name):
                return  # alt ajan: yalnız ana karttaki satırın son aracı güncellenir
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
                self._set(card, substate="yaziliyor")
            else:
                self.store.set_turn(sid, saw_read=True)
                if not turn["saw_write"]:
                    self._set(card, substate="okunuyor")

    def on_tool_end(self, session_id: str, tool_name: str, args: Optional[dict], result: Any,
                    status: Optional[str] = None, error_message: Optional[str] = None) -> None:
        with self._lock:
            card = self._card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            parsed = _parse_result(result)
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
                    self._set(card, substate="erisim-bekliyor")

    def on_text(self, session_id: str) -> None:
        with self._lock:
            if not session_id or session_id in self._texting:  # akış başına bir kez; DB'ye token başına gitme
                return
            sid = self.store.resolve(session_id)
            self._texting.update((session_id, sid))
            card = self._card(sid)
            if card is None:
                return
            if card["substate"] == "okunuyor" and not self.store.turn(sid)["saw_write"]:
                self._set(card, substate="okundu-yazilmadi")

    # ── beklemeler ────────────────────────────────────────────────────────────────────────────
    def on_human_input(self, session_id: str, kind: str, request_id: str) -> None:
        waiting = {"approval": "onay-bekliyor", "sudo": "onay-bekliyor", "clarify": "bilgi-bekliyor"}.get(kind)
        with self._lock:
            card = self._card(session_id)
            if card is None or waiting is None:
                return
            sid = card["session_id"]
            turn = self.store.turn(sid)
            pending = dict(turn["waiting"])
            prev = card["substate"]
            if prev in rules.WAITING_SUBSTATES:  # iç içe bekleme: ilk gerçek durumu koru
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
            self._set(card, substate=prev if prev not in rules.WAITING_SUBSTATES else "okunuyor")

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
                self._set(card, substate="erisim-bekliyor")

    # ── tur sonu ──────────────────────────────────────────────────────────────────────────────
    def on_turn_end(self, session_id: str) -> None:
        with self._lock:
            card = self._card(session_id)
            if card is None:
                return
            sid = card["session_id"]
            self._texting.difference_update((session_id, sid))
            if card["substate"] in ("erisim-bekliyor", "bilgi-bekliyor"):
                return
            turn = self.store.turn(sid)
            if turn["saw_write"] and not turn["saw_test"]:
                self._set(card, substate="yazildi-test-edilmedi")
            elif turn["saw_test"] and turn["tests_passed"] and rules.auto_done_allowed(card, True):
                self.store.set_state(sid, stage="bitti", substate="onaylandi", actor="auto", tests_passed=True)
            else:
                self._set(card, substate="yazildi-incelenmedi")

    # ── alt ajanlar (ana kartın aşamasına dokunmaz) ─────────────────────────────────────────────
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
