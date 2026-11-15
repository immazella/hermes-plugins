"""Stages, substates, labels and rules — pure, no dependency on Hermes.

Every validator returns ``None`` (passes) or a human-readable reason (canonical English; the desktop translates the
known ones).

The stage / substate / label values below are English *identifiers* stored in ``data.db`` and used by the REST/tool
protocol; the desktop UI maps them to the active language. Old Turkish ids are accepted as input aliases everywhere
(``ids.normalize_*``) and are never written.
"""

from __future__ import annotations

from typing import Optional

from . import ids

STAGES = ("idea", "defined", "with-ai", "in-review", "fixing", "done")

ACTIVE_STAGES = ("with-ai", "fixing")
ACTIVE_SUBSTATES = ("reading", "read-not-written", "writing", "written-not-tested")
WAITING_SUBSTATES = ("awaiting-approval", "awaiting-info", "awaiting-access")
REVIEW_SUBSTATES = ("written-not-reviewed", "changes-requested")
DONE_SUBSTATES = ("approved",)
SUBSTATES = ACTIVE_SUBSTATES + WAITING_SUBSTATES + REVIEW_SUBSTATES + DONE_SUBSTATES

# Substate a card gets when its stage is changed by hand.
DEFAULT_SUBSTATE = {
    "idea": None, "defined": None, "with-ai": "reading", "in-review": "written-not-reviewed",
    "fixing": "reading", "done": "approved",
}

LABEL_VALUES = {
    "delegation": ("human", "ai-assisted", "ai-does-human-approves", "autonomous"),
    "risk": ("low", "medium", "high"),
    "verification": ("test", "visual", "sources", "expert"),
    "work_type": ("code", "research", "data", "writing", "design"),
}

ROUNDS_LIMIT = 3
CLASSIFY_NUDGE_LIMIT = 3


def classification_reminder(card: dict) -> Optional[str]:
    """Short reminder injected into the main agent's turn; None when nothing is missing."""
    needs_labels = not is_classified(card)
    needs_criteria = not (card.get("acceptance_criteria") or "").strip()
    if not (needs_labels or needs_criteria):
        return None
    steps = []
    if needs_labels:
        steps.append("classify the session with session_classify(delegation, risk, verification, work_type)")
    if needs_criteria:
        steps.append("write the acceptance criteria with session_define(acceptance_criteria, context_refs)")
    return ("[session-board] This session is not " + ("classified" if needs_labels else "defined")
            + " yet. Before replying, " + " and ".join(steps) + " (ignore this note if the tools are unavailable).")


# Stored in cards.note and shown in the UI; the desktop maps this exact text to the active language.
REWRITE_NOTE = "acceptance criteria must be rewritten"


def is_classified(card: dict) -> bool:
    return all(card.get(k) for k in ("delegation", "risk", "verification"))


def _norm_card(card: dict) -> dict:
    """Card values with old Turkish ids normalized (a card dict may come from an older caller)."""
    out = {**card, "stage": ids.normalize_stage(card.get("stage")),
           "substate": ids.normalize_substate(card.get("substate"))}
    for key in LABEL_VALUES:
        out[key] = ids.normalize_label(key, card.get(key))
    return out


def validate_labels(card: dict, changes: dict) -> Optional[str]:
    card, changes = _norm_card(card), ids.normalize_labels(changes)
    for key, value in changes.items():
        if key not in LABEL_VALUES:
            return f"unknown label: {key}"
        if value is not None and value not in LABEL_VALUES[key]:
            return f"invalid value for {key}: {value} (valid: {', '.join(LABEL_VALUES[key])})"
    merged = {**card, **changes}
    if merged.get("risk") == "high" and merged.get("delegation") == "autonomous":
        # rule rejection: the desktop maps this exact text to the active language
        return "delegation 'autonomous' is not allowed while risk is 'high'"
    return None


def auto_done_allowed(card: dict, tests_passed: bool) -> bool:
    card = _norm_card(card)
    return card.get("risk") == "low" and card.get("verification") == "test" and bool(tests_passed)


def validate_transition(card: dict, to_stage: str, *, actor: str, tests_passed: bool = False) -> Optional[str]:
    """``actor``: ``user`` (by hand: drag/menu), ``agent`` (agent tool), ``auto`` (hook derivation).

    The two rule rejections below are mapped by the desktop by exact text. Old Turkish ids are accepted.
    """
    card, to_stage = _norm_card(card), ids.normalize_stage(to_stage)
    if to_stage not in STAGES:
        return f"unknown stage: {to_stage}"
    if to_stage != "done" or card.get("stage") == "done":
        return None
    if card.get("risk") == "high" and card.get("stage") != "in-review":
        return "high risk: the session cannot skip the 'in-review' stage"
    if actor == "user":
        return None
    if auto_done_allowed(card, tests_passed):
        return None
    return "'done' needs user approval (an automatic move needs low risk + test verification + passing tests)"


def stage_for_substate(card: dict, substate: Optional[str]) -> str:
    card, substate = _norm_card(card), ids.normalize_substate(substate)
    stage = card.get("stage") or "idea"
    if substate is None or substate in WAITING_SUBSTATES:
        return stage
    if substate in ACTIVE_SUBSTATES:
        return stage if stage in ACTIVE_STAGES else "with-ai"
    if substate in REVIEW_SUBSTATES:
        return "in-review"
    if substate in DONE_SUBSTATES:
        return "done"
    raise ValueError(f"unknown substate: {substate}")


def is_stale(card: dict, *, now: float, minutes: float) -> bool:
    if card.get("substate") != "read-not-written":
        return False
    return (now - float(card.get("substate_changed_at") or now)) > minutes * 60
