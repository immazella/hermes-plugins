"""Ajan araçları: oturumu sınıflandır, tanımla, alt durumu bildir. Handler'lar JSON metin döndürür."""

from __future__ import annotations

import json
from typing import Optional

from . import rules
from .store import Store


def _ok(card: dict) -> str:
    return json.dumps({"ok": True, "stage": card["stage"], "substate": card["substate"],
                       "labels": {k: card[k] for k in rules.LABEL_VALUES}}, ensure_ascii=False)


def _err(message: str) -> str:
    return json.dumps({"ok": False, "error": message}, ensure_ascii=False)


def session_set_substate(store: Store, args: dict, session_id: Optional[str] = None) -> str:
    if not session_id:
        return _err("oturum kimliği yok")
    substate = (args or {}).get("substate")
    card, err = store.set_state(session_id, substate=substate, actor="agent")
    if err:
        return _err(err)
    note = (args or {}).get("note")
    if note:
        card = store.update(card["session_id"], note=str(note)[:500])
    return _ok(card)


def session_classify(store: Store, args: dict, session_id: Optional[str] = None) -> str:
    if not session_id:
        return _err("oturum kimliği yok")
    args = args or {}
    missing = [k for k in ("delegation", "risk", "verification") if not args.get(k)]
    if missing:
        return _err(f"eksik etiket: {', '.join(missing)}")
    changes = {k: args[k] for k in ("delegation", "risk", "verification", "work_type") if args.get(k)}
    card, err = store.set_labels(session_id, changes)
    return _err(err) if err else _ok(card)


def session_define(store: Store, args: dict, session_id: Optional[str] = None) -> str:
    if not session_id:
        return _err("oturum kimliği yok")
    args = args or {}
    criteria = str(args.get("acceptance_criteria") or "").strip()
    if not criteria:
        return _err("kabul kriteri boş olamaz")
    refs = args.get("context_refs") or []
    if isinstance(refs, str):
        refs = [refs]
    refs = [str(r) for r in refs if str(r).strip()]
    return _ok(store.define(session_id, criteria, refs))


_SUBSTATE_HELP = (
    "aktif: okunuyor, okundu-yazilmadi, yaziliyor, yazildi-test-edilmedi; "
    "bekleme (aşama değişmez): onay-bekliyor, bilgi-bekliyor, erisim-bekliyor; "
    "inceleme: yazildi-incelenmedi, duzeltme-istendi. 'onaylandi' yalnızca kullanıcının onayıyla olur."
)

SCHEMAS = {
    "session_set_substate": {
        "name": "session_set_substate",
        "description": "Bu oturumun session-board alt durumunu güncelle (aşama alt durumdan türetilir). " + _SUBSTATE_HELP,
        "parameters": {
            "type": "object",
            "properties": {
                "substate": {"type": "string", "enum": [s for s in rules.SUBSTATES if s != "onaylandi"]},
                "note": {"type": "string", "description": "Kısa açıklama (ör. hangi bilgi bekleniyor)."},
            },
            "required": ["substate"],
        },
    },
    "session_classify": {
        "name": "session_classify",
        "description": "Yeni bir işe başlarken oturumu sınıflandır. risk 'yuksek' iken delegation 'otonom' olamaz.",
        "parameters": {
            "type": "object",
            "properties": {
                "delegation": {"type": "string", "enum": list(rules.LABEL_VALUES["delegation"])},
                "risk": {"type": "string", "enum": list(rules.LABEL_VALUES["risk"]),
                         "description": "dusuk: geri alınır; yuksek: geri alınmaz / dışarı gider."},
                "verification": {"type": "string", "enum": list(rules.LABEL_VALUES["verification"])},
                "work_type": {"type": "string", "enum": list(rules.LABEL_VALUES["work_type"])},
            },
            "required": ["delegation", "risk", "verification"],
        },
    },
    "session_define": {
        "name": "session_define",
        "description": "Oturumun kabul kriterini ve bağlam referanslarını yaz (fikir → tanimli).",
        "parameters": {
            "type": "object",
            "properties": {
                "acceptance_criteria": {"type": "string", "description": "Doğrulanabilir kabul kriteri."},
                "context_refs": {"type": "array", "items": {"type": "string"},
                                 "description": "Dosya yolları, URL'ler, not başlıkları."},
            },
            "required": ["acceptance_criteria", "context_refs"],
        },
    },
}

HANDLERS = {
    "session_set_substate": session_set_substate,
    "session_classify": session_classify,
    "session_define": session_define,
}
