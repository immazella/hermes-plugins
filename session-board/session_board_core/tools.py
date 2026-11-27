"""Agent tools: classify the session, define it, report the substate. Handlers return JSON text.

Enum values (substates, labels) are English identifiers. Old Turkish ids are still accepted as input aliases and
normalized by the store (``ids``); results are always English.
"""

from __future__ import annotations

import json
from typing import Optional

from . import procs, rules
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


PURPOSE_MAX = 160  # one sentence: why this chat was opened (row tooltip)


def _one_line(value, limit: int | None = None) -> str:
    text = " ".join(str(value or "").split())
    return text if limit is None or len(text) <= limit else text[:limit - 1].rstrip() + "…"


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
    topic = _one_line(args.get("topic")) or None  # never cut: the schema asks for short
    purpose = _one_line(args.get("purpose"), PURPOSE_MAX) or None
    return _ok(store.define(session_id, criteria, refs, topic=topic, purpose=purpose))


def session_process_note(store: Store, args: dict, session_id: Optional[str] = None) -> str:
    if not session_id:
        return _err("no session id")
    args = args or {}
    proc_id = str(args.get("proc_id") or "").strip()
    if not proc_id:
        return _err("missing proc_id")
    description = procs.one_line(args.get("description"))
    if not description:
        return _err("description must not be empty")
    if not store.set_description(session_id, proc_id, description):
        return _err(f"no background process {proc_id} in this session")
    return json.dumps({"ok": True, "proc_id": proc_id, "description": description}, ensure_ascii=False)


_SUBSTATE_HELP = (
    "Active: reading, read-not-written (read, nothing written yet), writing, written-not-tested. "
    "Waiting (stage unchanged): awaiting-approval, awaiting-info, awaiting-access. "
    "Review: written-not-reviewed, changes-requested. 'approved' only happens with the user's approval."
)

SCHEMAS = {
    "session_set_substate": {
        "name": "session_set_substate",
        "description": "Update this session's session-board substate (the stage is derived from the substate). "
                       + _SUBSTATE_HELP,
        "parameters": {
            "type": "object",
            "properties": {
                "substate": {"type": "string", "enum": [s for s in rules.SUBSTATES if s != "approved"]},
                "note": {"type": "string", "description": "Short explanation (e.g. which information is awaited)."},
            },
            "required": ["substate"],
        },
    },
    "session_classify": {
        "name": "session_classify",
        "description": ("Classify the session when starting new work. delegation: human (the user does it) | "
                        "ai-assisted | ai-does-human-approves (the AI does it, the user approves) | autonomous. "
                        "verification: test | visual (look at the result) | sources (check sources) | expert (ask an "
                        "expert). work_type: code | research | data | writing | design. delegation cannot be "
                        "'autonomous' while risk is 'high'."),
        "parameters": {
            "type": "object",
            "properties": {
                "delegation": {"type": "string", "enum": list(rules.LABEL_VALUES["delegation"])},
                "risk": {"type": "string", "enum": list(rules.LABEL_VALUES["risk"]),
                         "description": "low: reversible; medium; high: irreversible / leaves the machine."},
                "verification": {"type": "string", "enum": list(rules.LABEL_VALUES["verification"])},
                "work_type": {"type": "string", "enum": list(rules.LABEL_VALUES["work_type"])},
            },
            "required": ["delegation", "risk", "verification"],
        },
    },
    "session_define": {
        "name": "session_define",
        "description": ("Write the session's topic, purpose, acceptance criteria and context references (stage idea → "
                        "defined). topic and purpose are shown on the sidebar row so the user sees at a glance why the "
                        "chat was opened; write them in the user's language."),
        "parameters": {
            "type": "object",
            "properties": {
                "topic": {"type": "string", "description": "Keep it short: 1–2 words (about 12 characters) naming the matter "
                                                          "this chat is about, e.g. 'Paywall', 'Prototip', 'API güvenliği'. "
                                                          "It is shown in full at the head of the sidebar row, before the title."},
                "purpose": {"type": "string", "description": f"One sentence, ≤{PURPOSE_MAX} chars: why the user "
                                                            "opened this chat (the goal, not the topic)."},
                "acceptance_criteria": {"type": "string", "description": "Verifiable acceptance criteria."},
                "context_refs": {"type": "array", "items": {"type": "string"},
                                 "description": "File paths, URLs, note titles."},
            },
            "required": ["topic", "acceptance_criteria", "context_refs"],
        },
    },
    "session_process_note": {
        "name": "session_process_note",
        "description": ("Give a background process this session started (terminal background=true) a one-line "
                        "description; it is shown in session-board's Background tab."),
        "parameters": {
            "type": "object",
            "properties": {
                "proc_id": {"type": "string", "description": "The process id the terminal result returned (proc_…)."},
                "description": {"type": "string",
                                "description": "≤80 chars: what the process is for, e.g. 'İş Başvuru Asistanı web arayüzü'"},
            },
            "required": ["proc_id", "description"],
        },
    },
}

HANDLERS = {
    "session_set_substate": session_set_substate,
    "session_classify": session_classify,
    "session_define": session_define,
    "session_process_note": session_process_note,
}
