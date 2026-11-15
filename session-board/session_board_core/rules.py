"""Stages, substates, labels and rules — pure, no dependency on Hermes.

Every validator returns ``None`` (passes) or a human-readable reason.

The stage / substate / label values below are Turkish *stored identifiers* (they live in ``data.db`` and in the
REST/tool protocol). Never translate or rename them; the desktop UI maps them to the active language.
"""

from __future__ import annotations

from typing import Optional

# stored identifiers; do not translate
STAGES = ("fikir", "tanimli", "yapay-zekada", "incelemede", "duzeltmede", "bitti")
# Turkish display names (legacy; the desktop owns presentation and has its own tr/en maps)
STAGE_LABELS = {
    "fikir": "Fikir", "tanimli": "Tanımlı", "yapay-zekada": "Yapay zekâda",
    "incelemede": "İncelemede", "duzeltmede": "Düzeltmede", "bitti": "Bitti",
}

# stored identifiers; do not translate
ACTIVE_STAGES = ("yapay-zekada", "duzeltmede")
ACTIVE_SUBSTATES = ("okunuyor", "okundu-yazilmadi", "yaziliyor", "yazildi-test-edilmedi")
WAITING_SUBSTATES = ("onay-bekliyor", "bilgi-bekliyor", "erisim-bekliyor")
REVIEW_SUBSTATES = ("yazildi-incelenmedi", "duzeltme-istendi")
DONE_SUBSTATES = ("onaylandi",)
SUBSTATES = ACTIVE_SUBSTATES + WAITING_SUBSTATES + REVIEW_SUBSTATES + DONE_SUBSTATES

# Substate a card gets when its stage is changed by hand.
DEFAULT_SUBSTATE = {
    "fikir": None, "tanimli": None, "yapay-zekada": "okunuyor", "incelemede": "yazildi-incelenmedi",
    "duzeltmede": "okunuyor", "bitti": "onaylandi",
}

LABEL_VALUES = {  # stored identifiers; do not translate
    "delegation": ("ben", "yz-destekli", "yz-yapar-ben-onaylarim", "otonom"),
    "risk": ("dusuk", "orta", "yuksek"),
    "verification": ("test", "goz", "kaynak", "uzman"),
    "work_type": ("kod", "arastirma", "veri", "yazi", "tasarim"),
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
# Keep byte-identical; do not translate.
REWRITE_NOTE = "kriter yeniden yazılmalı"


def is_classified(card: dict) -> bool:
    return all(card.get(k) for k in ("delegation", "risk", "verification"))


def validate_labels(card: dict, changes: dict) -> Optional[str]:
    for key, value in changes.items():
        if key not in LABEL_VALUES:
            return f"unknown label: {key}"
        if value is not None and value not in LABEL_VALUES[key]:
            return f"invalid value for {key}: {value} (valid: {', '.join(LABEL_VALUES[key])})"
    merged = {**card, **changes}
    if merged.get("risk") == "yuksek" and merged.get("delegation") == "otonom":
        # rule rejection: the UI maps this exact text; keep byte-identical, do not translate
        return "risk yüksekken delegasyon 'otonom' seçilemez"
    return None


def auto_done_allowed(card: dict, tests_passed: bool) -> bool:
    return card.get("risk") == "dusuk" and card.get("verification") == "test" and bool(tests_passed)


def validate_transition(card: dict, to_stage: str, *, actor: str, tests_passed: bool = False) -> Optional[str]:
    """``actor``: ``user`` (by hand: drag/menu), ``agent`` (agent tool), ``auto`` (hook derivation).

    The two rule rejections below are mapped by the UI by exact text; keep them byte-identical, do not translate.
    """
    if to_stage not in STAGES:
        return f"unknown stage: {to_stage}"
    if to_stage != "bitti" or card.get("stage") == "bitti":
        return None
    if card.get("risk") == "yuksek" and card.get("stage") != "incelemede":
        return "risk yüksek: oturum 'incelemede' aşamasını atlayamaz"
    if actor == "user":
        return None
    if auto_done_allowed(card, tests_passed):
        return None
    return "'bitti' yalnızca kullanıcı onayıyla olur (otomatik geçiş için risk düşük + doğrulama test + geçen testler gerekir)"


def stage_for_substate(card: dict, substate: Optional[str]) -> str:
    stage = card.get("stage") or "fikir"
    if substate is None or substate in WAITING_SUBSTATES:
        return stage
    if substate in ACTIVE_SUBSTATES:
        return stage if stage in ACTIVE_STAGES else "yapay-zekada"
    if substate in REVIEW_SUBSTATES:
        return "incelemede"
    if substate in DONE_SUBSTATES:
        return "bitti"
    raise ValueError(f"unknown substate: {substate}")


def is_stale(card: dict, *, now: float, minutes: float) -> bool:
    if card.get("substate") != "okundu-yazilmadi":
        return False
    return (now - float(card.get("substate_changed_at") or now)) > minutes * 60
