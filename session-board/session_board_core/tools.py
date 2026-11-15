"""Agent tools: classify the session, define it, report the substate. Handlers return JSON text.

Enum values (substates, labels) are Turkish stored identifiers; descriptions explain them in English.
"""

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
        return _err("no session id")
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
        return _err("no session id")
    args = args or {}
    missing = [k for k in ("delegation", "risk", "verification") if not args.get(k)]
    if missing:
        return _err(f"missing labels: {', '.join(missing)}")
    changes = {k: args[k] for k in ("delegation", "risk", "verification", "work_type") if args.get(k)}
    card, err = store.set_labels(session_id, changes)
    return _err(err) if err else _ok(card)


def session_define(store: Store, args: dict, session_id: Optional[str] = None) -> str:
    if not session_id:
        return _err("no session id")
    args = args or {}
    criteria = str(args.get("acceptance_criteria") or "").strip()
    if not criteria:
        return _err("acceptance criteria must not be empty")
    refs = args.get("context_refs") or []
    if isinstance(refs, str):
        refs = [refs]
    refs = [str(r) for r in refs if str(r).strip()]
    return _ok(store.define(session_id, criteria, refs))


_SUBSTATE_HELP = (
    "Active: okunuyor (reading), okundu-yazilmadi (read, nothing written), yaziliyor (writing), "
    "yazildi-test-edilmedi (written, not tested). "
    "Waiting (stage unchanged): onay-bekliyor (awaiting approval), bilgi-bekliyor (awaiting information), "
    "erisim-bekliyor (awaiting access). "
    "Review: yazildi-incelenmedi (written, not reviewed), duzeltme-istendi (changes requested). "
    "'onaylandi' (approved) only happens with the user's approval."
)

SCHEMAS = {
    "session_set_substate": {
        "name": "session_set_substate",
        "description": "Update this session's session-board substate (the stage is derived from the substate). "
                       + _SUBSTATE_HELP,
        "parameters": {
            "type": "object",
            "properties": {
                "substate": {"type": "string", "enum": [s for s in rules.SUBSTATES if s != "onaylandi"]},
                "note": {"type": "string", "description": "Short explanation (e.g. which information is awaited)."},
            },
            "required": ["substate"],
        },
    },
    "session_classify": {
        "name": "session_classify",
        "description": ("Classify the session when starting new work. delegation: ben (me) | yz-destekli (AI-assisted) | "
                        "yz-yapar-ben-onaylarim (AI does, I approve) | otonom (autonomous). verification: test | "
                        "goz (eyeball) | kaynak (sources) | uzman (expert). work_type: kod (code) | arastirma (research) "
                        "| veri (data) | yazi (writing) | tasarim (design). delegation cannot be 'otonom' while risk "
                        "is 'yuksek'."),
        "parameters": {
            "type": "object",
            "properties": {
                "delegation": {"type": "string", "enum": list(rules.LABEL_VALUES["delegation"])},
                "risk": {"type": "string", "enum": list(rules.LABEL_VALUES["risk"]),
                         "description": "dusuk (low): reversible; orta (medium); yuksek (high): irreversible / leaves the machine."},
                "verification": {"type": "string", "enum": list(rules.LABEL_VALUES["verification"])},
                "work_type": {"type": "string", "enum": list(rules.LABEL_VALUES["work_type"])},
            },
            "required": ["delegation", "risk", "verification"],
        },
    },
    "session_define": {
        "name": "session_define",
        "description": "Write the session's acceptance criteria and context references (stage fikir → tanimli).",
        "parameters": {
            "type": "object",
            "properties": {
                "acceptance_criteria": {"type": "string", "description": "Verifiable acceptance criteria."},
                "context_refs": {"type": "array", "items": {"type": "string"},
                                 "description": "File paths, URLs, note titles."},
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
