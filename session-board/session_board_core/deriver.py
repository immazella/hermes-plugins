"""Ajan kancalarından alt durum / aşama türetme.

Kanca adaptörü (``__init__.py``) Hermes kanca kwargs'ını bu metotlara çevirir; burada Hermes'e bağımlılık yok.
Kart yalnızca bir kullanıcı mesajıyla (``on_user_message``) açılır; diğer olaylar var olan kartı günceller.
``manual_override`` ya da ``needs_rewrite`` taşıyan kartlara türetme dokunmaz.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from typing import Any, Optional

from . import activity as act
from . import rules
from .store import Store

_PLAN_DONE = ("completed", "cancelled")
_THINK = {"kind": "think", "verb": "düşünüyor", "target": "", "group": "Düşünme"}
_REPLY = {"kind": "reply", "verb": "yanıt yazıyor", "target": "", "group": "Düşünme"}
_MODEL_DONE = {"think": "düşündü", "reply": "yanıt yazdı"}
_REVIEW = {"kind": "review", "verb": "hafıza inceliyor", "target": "", "group": "Hafıza"}
_MODEL_MIN_MS = 500  # daha kısa düşünme/yanıt günlüğü doldurmasın
_MERGE_GAP_S = 2.0   # aynı türden iki düşünme/yanıt arası bu kadar kısaysa tek satır
_VAULT_ENV = ("BEYIN_VAULT", "OBSIDIAN_VAULT_PATH")
log = logging.getLogger("session-board")


def _is_background(parsed: dict) -> bool:
    """terminal(background=true) hemen döner: çıkış kodu 0 ama test henüz koşmadı."""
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
        self._calls: dict[str, tuple[int, float, str]] = {}       # tool_call_id → (günlük satırı, başlangıç, oturum)
        self._fifo: dict[tuple[str, str], list[tuple[int, float]]] = {}  # kimliksiz çağrılar: (oturum, araç) sırası
        self._model: dict[str, dict] = {}                          # oturum → {kind, start} (düşünme / yanıt)
        self._review: dict[str, float] = {}                        # oturum → arka plan incelemesi başlangıcı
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
        # tırnak içi (commit mesajı) ve heredoc gövdesi test sayılmaz
        return act.is_test_command(str((args or {}).get("command") or ""), self.store.settings()["test_patterns"])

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
            self._forget_pending(sid)
            self.store.reset_turn(sid)
            fields: dict[str, Any] = {}
            plan = card.get("plan")
            if plan and all(item.get("status") in _PLAN_DONE for item in plan):
                fields["plan"] = None  # biten plan yeni turda gizlenir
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
    # ── etkinlik (gösterim; aşama kurallarından bağımsız, manual_override'da da yazılır) ────────
    def _describe(self, tool_name: str, args: Optional[dict]) -> dict:
        return act.describe(tool_name, args or {}, self.store.settings()["test_patterns"])

    def _forget_pending(self, sid: str) -> None:
        """Yeni tur: kapanmamış model durumu ve sonucu gelmemiş çağrılar düşer (boşta geçen süre sayılmasın)."""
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
            if ok is False:  # başarısız düzenleme dosyayı değiştirmedi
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
        """Model durumu (düşünüyor / yanıt yazıyor): günlüğe yazılmaz; aynı durum tekrar yazılmaz."""
        card = self.store.get(session_id) if session_id else None
        if card is None:
            return
        current = card.get("activity") or {}
        if current.get("active") and current.get("kind") == info["kind"]:
            return
        self.store.update(card["session_id"], activity={**info, "active": True, "at": self.store.now()})

    # ── arka plan hafıza/skill incelemesi (Hafıza grubu; alt durum ve tur sayaçlarına dokunmaz) ─────────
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
            row_id = self.store.log_activity(sid, {**info, "group": "Hafıza", "at": now})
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
            self.store.log_activity(sid, {"kind": "review", "verb": "hafıza incelemesi", "target": "", "at": started,
                                          "group": "Hafıza", "ms": int(round((now - started) * 1000))})
            current = card.get("activity") or {}
            if current.get("kind") == "review" and current.get("active"):
                self.store.update(sid, activity={**current, "active": False, "target": ""})

    # ── düşünme / yanıt süreleri (Düşünme grubu) ──────────────────────────────────────────────────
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
        """Süren düşünme/yanıt durumunu günlüğe yazar; bir önceki kayıt aynı türdense ona eklenir."""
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
            if current["start"] - last_end <= _MERGE_GAP_S:  # yalnız gerçekten art arda olanlar birleşir
                self.store.update_log(last["id"], ms=int(round((now - float(last["at"])) * 1000)))
                return
        self.store.log_activity(sid, {"kind": current["kind"], "verb": _MODEL_DONE[current["kind"]], "target": "",
                                      "at": current["start"], "group": "Düşünme", "ms": int(round(ms))})

    def on_thinking(self, session_id: str) -> None:
        """Model çağrısı başlıyor (pre_api_request): yeni akış, düşünüyor."""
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
        """Tur yarıda kesildi (/stop): etkinlik pasif, tur süresi donar."""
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
        """Gösterim yazımı başarısız olsa da (ör. DB kilidi) alt durum türetmesi sürer."""
        try:
            fn(*args)
        except Exception:  # noqa: BLE001
            log.debug("session-board activity display failed", exc_info=True)

    def on_tool_start(self, session_id: str, tool_name: str, args: Optional[dict],
                      tool_call_id: Optional[str] = None) -> None:
        with self._lock:
            if self.store.is_subagent(session_id):  # alt ajan: yalnız ana karttaki satırın son işi güncellenir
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
                self._set(card, substate="yaziliyor")
            else:
                self.store.set_turn(sid, saw_read=True)
                if not turn["saw_write"]:
                    self._set(card, substate="okunuyor")

    def on_tool_end(self, session_id: str, tool_name: str, args: Optional[dict], result: Any,
                    status: Optional[str] = None, error_message: Optional[str] = None,
                    tool_call_id: Optional[str] = None, duration_ms: Any = None) -> None:
        with self._lock:
            parsed = _parse_result(result)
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
                    self._set(card, substate="erisim-bekliyor")

    def on_text(self, session_id: str) -> None:
        with self._lock:
            if not session_id or session_id in self._texting:  # akış başına bir kez; DB'ye token başına gitme
                return
            sid = self.store.resolve(session_id)
            self._texting.update((session_id, sid))
            self._display(self._set_activity, sid, _REPLY)
            self._display(self._model_begin, sid, "reply")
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
            raw = self.store.get(session_id) if session_id else None
            if raw:
                self._display(self._model_close, raw["session_id"])
                if (raw.get("activity") or {}).get("active"):
                    self.store.update(raw["session_id"], activity={**raw["activity"], "active": False})
                self.store.set_turn(raw["session_id"], ended_at=self.store.now())  # tur süresi donar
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
