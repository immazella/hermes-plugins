"""Old Turkish identifiers → English identifiers (the contract is ``docs/english-ids-design.md``).

Stored data, the REST API and the agent tools use the English values only. These tables exist for two reasons:
input aliases (a tool argument / REST body may still carry an old Turkish id; it is normalized to English, forever)
and the one-time data migration of older databases (``migrate.py``). Every ``normalize_*`` returns its input
unchanged when the value is unknown (or already English). Pure; no dependencies.
"""

from __future__ import annotations

from typing import Any

STAGES = {
    "fikir": "idea", "tanimli": "defined", "yapay-zekada": "with-ai", "incelemede": "in-review",
    "duzeltmede": "fixing", "bitti": "done",
}

SUBSTATES = {
    "okunuyor": "reading", "okundu-yazilmadi": "read-not-written", "yaziliyor": "writing",
    "yazildi-test-edilmedi": "written-not-tested", "onay-bekliyor": "awaiting-approval",
    "bilgi-bekliyor": "awaiting-info", "erisim-bekliyor": "awaiting-access",
    "yazildi-incelenmedi": "written-not-reviewed", "duzeltme-istendi": "changes-requested", "onaylandi": "approved",
}

LABELS = {
    "delegation": {"ben": "human", "yz-destekli": "ai-assisted", "yz-yapar-ben-onaylarim": "ai-does-human-approves",
                   "otonom": "autonomous"},
    "risk": {"dusuk": "low", "orta": "medium", "yuksek": "high"},
    "verification": {"test": "test", "goz": "visual", "kaynak": "sources", "uzman": "expert"},
    "work_type": {"kod": "code", "arastirma": "research", "veri": "data", "yazi": "writing", "tasarim": "design"},
}

GROUPS = {
    "Okuma": "read", "Kod": "code", "Sınama": "specs", "Test": "test", "Belge": "docs", "Git": "git",
    "Commit": "commit", "Derleme": "build", "Çalıştırma": "run", "Web": "web", "Görsel": "image",
    "Düşünme": "thinking", "Plan": "plan", "Soru": "ask", "Ajan": "agent", "Hafıza": "memory", "Diğer": "other",
}

VERBS = {
    "okuyor": "reading", "arıyor": "searching", "görsel inceliyor": "viewing image", "test yazıyor": "writing tests",
    "plan yazıyor": "writing plan", "tasarım yazıyor": "writing design", "doküman yazıyor": "writing docs",
    "ayar yazıyor": "writing config", "arayüz yazıyor": "writing UI", "kod yazıyor": "writing code",
    "dosya yazıyor": "writing file", "test koşuyor": "running tests", "derliyor": "building", "kuruyor": "installing",
    "başlatıyor": "starting", "komut": "command", "kod çalıştırıyor": "running code", "araştırıyor": "researching",
    "sayfa okuyor": "reading page", "tarayıcıda": "in browser", "alt ajan başlatıyor": "starting subagent",
    "soru soruyor": "asking", "skill okuyor": "reading skill", "plan güncelliyor": "updating plan",
    "pano güncelliyor": "updating board", "skill güncelliyor": "updating skill", "hafıza yazıyor": "writing memory",
    "düşünüyor": "thinking", "yanıt yazıyor": "replying", "düşündü": "thought", "yanıt yazdı": "replied",
    "hafıza inceliyor": "reviewing memory", "hafıza incelemesi": "memory review",
}
TOOL_TEMPLATE = ("araç: ", "tool: ")  # "araç: <name>" → "tool: <name>"
ITEM_PREFIXES = {"arama: ": "search: ", "pano: ": "board: "}

NOTES = {
    "kriter yeniden yazılmalı": "acceptance criteria must be rewritten",
    "risk yüksekken delegasyon 'otonom' seçilemez": "delegation 'autonomous' is not allowed while risk is 'high'",
    "risk yüksek: oturum 'incelemede' aşamasını atlayamaz": "high risk: the session cannot skip the 'in-review' stage",
    "'bitti' yalnızca kullanıcı onayıyla olur (otomatik geçiş için risk düşük + doğrulama test + geçen testler gerekir)":
        "'done' needs user approval (an automatic move needs low risk + test verification + passing tests)",
}


def normalize_stage(value: Any) -> Any:
    return STAGES.get(value, value) if isinstance(value, str) else value


def normalize_substate(value: Any) -> Any:
    return SUBSTATES.get(value, value) if isinstance(value, str) else value


def normalize_label(key: str, value: Any) -> Any:
    return LABELS.get(key, {}).get(value, value) if isinstance(value, str) else value


def normalize_labels(changes: dict) -> dict:
    return {k: normalize_label(k, v) for k, v in (changes or {}).items()}


def normalize_group(value: Any) -> Any:
    return GROUPS.get(value, value) if isinstance(value, str) else value


def normalize_verb(value: Any) -> Any:
    """``<verb>`` / ``<verb>: <target>`` / ``araç: <name>`` → English; anything else unchanged."""
    if not isinstance(value, str):
        return value
    if value in VERBS:
        return VERBS[value]
    old, new = TOOL_TEMPLATE
    if value.startswith(old):
        return new + value[len(old):]
    head, sep, tail = value.partition(": ")
    if sep and head in VERBS:
        return f"{VERBS[head]}: {tail}"
    return value


def normalize_item(value: Any) -> Any:
    """Item text with an ``arama: `` / ``pano: `` prefix → ``search: `` / ``board: ``."""
    if not isinstance(value, str):
        return value
    for old, new in ITEM_PREFIXES.items():
        if value.startswith(old):
            return new + value[len(old):]
    return value


def normalize_note(value: Any) -> Any:
    return NOTES.get(value, value) if isinstance(value, str) else value


# ── whole rows (read path + migration) ───────────────────────────────────────────────────────────
# A process still on the old version (gateway / CLI not restarted) may keep writing Turkish ids into a migrated
# database; every read goes through these so the board, the rules and the deriver only ever see English.
LABEL_KEYS = ("delegation", "risk", "verification", "work_type")


def normalize_activity(value: Any) -> Any:
    """``cards.activity`` object: verb, group and (for review / board rows) the target."""
    if not isinstance(value, dict):
        return value
    out = dict(value)
    if "verb" in out:
        out["verb"] = normalize_verb(out["verb"])
    if "group" in out:
        out["group"] = normalize_group(out["group"])
    if out.get("kind") == "review":  # target is a "<verb>: <target>" label of the review's current tool
        out["target"] = normalize_verb(out.get("target"))
    elif out.get("kind") == "board":  # target is the substate passed to session_set_substate
        out["target"] = normalize_substate(out.get("target"))
    return out


def normalize_card(card: dict) -> dict:
    """Card dict (stage, substate, labels, note, parsed activity) → English, in place; returns it."""
    if "stage" in card:
        card["stage"] = normalize_stage(card["stage"])
    if "substate" in card:
        card["substate"] = normalize_substate(card["substate"])
    for key in LABEL_KEYS:
        if key in card:
            card[key] = normalize_label(key, card[key])
    if "note" in card:
        card["note"] = normalize_note(card["note"])
    if isinstance(card.get("activity"), dict):
        card["activity"] = normalize_activity(card["activity"])
    return card


def normalize_waiting(value: Any) -> Any:
    """``turns.waiting`` object (request id → substate)."""
    if not isinstance(value, dict):
        return value
    return {k: normalize_substate(v) for k, v in value.items()}


def normalize_log(kind: Any, verb: Any, target: Any, grp: Any) -> tuple:
    """One ``activity_log`` row → ``(verb, target, grp)`` in English."""
    if kind == "board":
        target = normalize_substate(target)
    if kind in ("read", "board"):  # only search / board rows ever carried an 'arama: ' / 'pano: ' prefix
        target = normalize_item(target)
    return normalize_verb(verb), target, normalize_group(grp)


def legacy(table: dict) -> list[str]:
    """Old ids of a table that really change (``test`` → ``test`` is not legacy)."""
    return [old for old, new in table.items() if old != new]
