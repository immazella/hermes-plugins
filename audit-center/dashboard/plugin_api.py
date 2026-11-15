"""Hermes Audit Center v1 — Read-only Backend API (`plugin_api.py`).

Mounted under `/api/plugins/audit-center` by the Hermes gateway/dashboard server.
Strictly read-only:
- Uses `get_hermes_home()` dynamically per request (never cached across profiles).
- Opens `state.db` in SQLite URI `mode=ro` with `PRAGMA query_only = ON` and closes
  the connection before returning.
- Reads config via `load_config_readonly()` and exposes only an allowlisted policy snapshot.
- Never returns or exports raw message content, tool arguments, tool outputs, secrets,
  email addresses, or filesystem paths.

Language (`lang`, `tr` | `en`):
- Every route accepts an optional `lang` query parameter. Missing or unrecognised values
  fall back to the computer's system language (`system_language()`: macOS AppleLanguages,
  then AppleLocale, then LC_ALL / LC_MESSAGES / LANG, then Python's locale; `tr*` / `Turkish*` →
  `tr`, anything else → `en`; nothing usable → unknown, and the text is English). Snapshots report
  it as `meta.system_lang`; `GET /locale` returns `{"system_language": "tr" | "en" | null}` (null:
  unknown — the desktop then uses the app locale).
- Human-readable text is emitted under language-neutral keys (`time_semantics_notice`,
  `side_effect_notice`, `status_text`, `detail`, ...) in the requested language.
- The legacy Turkish keys (`*_tr`) are kept, with unchanged Turkish text, whenever the
  effective language is `tr`; with `lang=en` they are omitted so English output carries no
  Turkish text.
- JSON keys, enum values (`actual`, `estimated`, `result_returned`, ...), CSV column names
  and data read from `state.db` are never translated.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import locale
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple

from fastapi import APIRouter, HTTPException, Query
from hermes_constants import get_hermes_home

try:
    from hermes_cli.config import cfg_get, load_config_readonly
except ImportError:
    load_config_readonly = None  # type: ignore[assignment]

    def cfg_get(cfg: Dict[str, Any], *keys: str, default: Any = None) -> Any:
        cur: Any = cfg
        for k in keys:
            if not isinstance(cur, dict):
                return default
            cur = cur.get(k)
            if cur is None:
                return default
        return cur

try:
    from hermes_cli.db_utils import read_only_db_uri
except ImportError:
    def read_only_db_uri(db_path: Path) -> str:
        return f"{Path(db_path).resolve().as_uri()}?mode=ro"

try:
    from agent.redact import redact_sensitive_text
except ImportError:
    redact_sensitive_text = None  # type: ignore[assignment]


router = APIRouter()

# Regex patterns to ensure no email or filesystem path ever leaks in metadata/export strings
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_UNIX_PATH_RE = re.compile(r"(?:/Users/|/home/|/private/var/|/var/folders/|/tmp/|/etc/)[^\s\"',;)]*")
_WIN_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s\"',;)]*")
_FORMULA_TRIGGER_CHARS = ("=", "+", "-", "@", "\t", "\r")

TIME_SEMANTICS_NOTICE_TR = (
    "Zaman aralığı filtresi oturumları başlangıç zamanına (started_at) göre seçer ve "
    "seçilen oturumların yaşam boyu kullanım toplamlarını gösterir; dönem içi kısmi "
    "token harcaması ayrı bir zaman serisi tablosunda tutulmadığından oturum bazında mutabakat yapılır."
)

SIDE_EFFECT_NOTICE_TR = (
    "Araç yanıtı kaydedildi; harici yan etkinin gerçekleştiği yalnızca yanıt varlığıyla kanıtlanamaz."
)

SUPPORTED_LANGS = ("tr", "en")
# Last resort when the system language cannot be determined at all.
FALLBACK_LANG = "en"

# Generated, human-readable backend text. Keys are internal; the Turkish entries are the
# exact strings older releases returned, so the default output stays byte-for-byte the same.
_TEXTS: Dict[str, Dict[str, str]] = {
    "tr": {
        "time_semantics_notice": TIME_SEMANTICS_NOTICE_TR,
        "side_effect_notice": SIDE_EFFECT_NOTICE_TR,
        "policy_unavailable": "Mevcut değil (Yapılandırma okunamadı)",
        "policy_available": "Mevcut (Salt-okunur okundu)",
        "gap_unavailable": "Mevcut değil",
        "gap_actor_identity": (
            "Hermes yerel veritabanı onay veren kullanıcının kimliğini (kullanıcı adı, IP veya "
            "oturum açma kimliği) kaydetmez; yalnızca kullanıcı onayı veya akıllı onay "
            "(smart approval) ayrımı mevcuttur."
        ),
        "gap_standalone_approval_log": (
            "Bağımsız bir onay geçmişi tablosu bulunmamaktadır; geçmiş onay kayıtları "
            "yalnızca araç (terminal) JSON yanıtlarının üst düzey yapılandırılmış alanlarından çıkarılır."
        ),
        "gap_config_change_history": (
            "Geçmiş config.yaml değişiklik günlüğü tutulmamaktadır; yalnızca aktif profilin "
            "mevcut salt-okunur politika özeti gösterilir."
        ),
        "gap_rbac_model": (
            "Hermes tek kullanıcılı yerel/ağ geçidi profil modeliyle çalışır; çok kullanıcılı "
            "RBAC (rol tabanlı erişim kontrolü) matrisi bulunmaz."
        ),
        "cost_provenance_note": (
            "actual_cost_usd sağlayıcı tarafından bildirilen gerçek maliyeti, estimated_cost_usd "
            "statik fiyatlandırma tahminini, included abonelik dahil kullanımı, unknown ise "
            "fiyatlandırılamayan kullanımı temsil eder. Bilinmeyen maliyet sıfır ($0) değildir. "
            "reasoning_tokens değeri output_tokens veya total_tokens toplamına eklenmez."
        ),
        "pdf_export_status": "PDF dışa aktarma v1 sürümünde mevcut değildir (yalnızca JSON ve CSV desteklenir).",
        "error_db_unreadable": (
            "Denetim verileri okunamadı: state.db salt-okunur modda açılamadı veya sorgulanamadı."
        ),
    },
    "en": {
        "time_semantics_notice": (
            "The date range filter selects sessions by start time (started_at) and shows the "
            "lifetime usage totals of the selected sessions; partial in-period token spend is not "
            "stored in a separate time-series table, so reconciliation is done per session."
        ),
        "side_effect_notice": (
            "A tool response was recorded; the presence of a response alone does not prove that "
            "an external side effect happened."
        ),
        "policy_unavailable": "Unavailable (config could not be read)",
        "policy_available": "Available (read in read-only mode)",
        "gap_unavailable": "Unavailable",
        "gap_actor_identity": (
            "The local Hermes database does not record the identity of the approving user (user "
            "name, IP or login identity); only the distinction between user approval and smart "
            "approval is available."
        ),
        "gap_standalone_approval_log": (
            "There is no standalone approval history table; past approval records are derived only "
            "from top-level structured fields of tool (terminal) JSON responses."
        ),
        "gap_config_change_history": (
            "No history of config.yaml changes is kept; only the current read-only policy summary "
            "of the active profile is shown."
        ),
        "gap_rbac_model": (
            "Hermes runs on a single-user local/gateway profile model; there is no multi-user RBAC "
            "(role-based access control) matrix."
        ),
        "cost_provenance_note": (
            "actual_cost_usd is the provider-reported actual cost, estimated_cost_usd is a static "
            "pricing estimate, included means subscription-included usage and unknown means usage "
            "that could not be priced. Unknown cost is not zero ($0). reasoning_tokens is not added "
            "to output_tokens or total_tokens."
        ),
        "pdf_export_status": "PDF export is not available in v1 (only JSON and CSV are supported).",
        "error_db_unreadable": (
            "Could not read audit data: state.db could not be opened or queried in read-only mode."
        ),
    },
}


# ── System language ──────────────────────────────────────────────────────────────────────
# Self-contained on purpose (no import from another plugin). Detection runs once per process.

SYSTEM_LANGUAGE_TIMEOUT_S = 2
_IGNORED_LOCALES = {"C", "POSIX"}

# `runner(args, timeout) -> stdout`; raises on failure. Injectable for tests.
CommandRunner = Callable[[List[str], float], str]


def _run_command(args: List[str], timeout: float) -> str:
    return subprocess.run(
        args, capture_output=True, text=True, timeout=timeout, check=True, stdin=subprocess.DEVNULL
    ).stdout


def _lang_from_locale_name(value: Any) -> Optional[str]:
    """`tr_TR.UTF-8` / `Turkish_Türkiye` → `tr`, `en-US` → `en`; empty, `C`, `POSIX`, `C.UTF-8`,
    `POSIX.UTF-8` → None (not informative)."""
    text = str(value or "").strip().strip("\"'").strip()
    if not text:
        return None
    base = text.split(".", 1)[0].split("@", 1)[0].strip()
    if not base or base.upper() in _IGNORED_LOCALES:
        return None
    lowered = base.lower()
    return "tr" if lowered.startswith("tr") or lowered.startswith("turkish") else "en"


def _first_apple_language(output: str) -> Optional[str]:
    """First entry of `defaults read -g AppleLanguages` (a plist array such as `("tr-TR", "en-US")`)."""
    for chunk in str(output or "").replace("(", "\n").replace(")", "\n").replace(",", "\n").splitlines():
        entry = chunk.strip().strip("\"'").strip()
        if entry:
            return entry
    return None


def detect_system_language(
    runner: Optional[CommandRunner] = None,
    environ: Optional[Mapping[str, str]] = None,
    getlocale: Optional[Callable[[], Any]] = None,
    platform: Optional[str] = None,
) -> Optional[str]:
    """Detect the computer's language as `tr` or `en` (uncached); None when nothing usable is found
    (the desktop then falls back to the app locale). Never raises.

    Order: macOS `defaults read -g AppleLanguages` (first entry) → `defaults read -g AppleLocale` →
    env `LC_ALL`, `LC_MESSAGES`, `LANG` (ignoring C/POSIX/C.UTF-8) → `locale.getlocale()` → None.
    """
    run = runner or _run_command
    env = os.environ if environ is None else environ
    get_locale = getlocale or locale.getlocale
    plat = sys.platform if platform is None else platform

    if plat == "darwin":
        for key, parse in (("AppleLanguages", _first_apple_language), ("AppleLocale", lambda out: out)):
            try:
                found = _lang_from_locale_name(parse(run(["defaults", "read", "-g", key], SYSTEM_LANGUAGE_TIMEOUT_S)))
            except Exception:  # noqa: BLE001 — missing binary, timeout, non-zero exit, odd output
                found = None
            if found:
                return found

    for name in ("LC_ALL", "LC_MESSAGES", "LANG"):
        try:
            found = _lang_from_locale_name(env.get(name))
        except Exception:  # noqa: BLE001
            found = None
        if found:
            return found

    try:
        found = _lang_from_locale_name((get_locale() or (None,))[0])
    except Exception:  # noqa: BLE001
        found = None
    return found


_system_language_lock = threading.Lock()
_UNSET: Any = object()
_system_language_cache: Any = _UNSET


def system_language(refresh: bool = False) -> Optional[str]:
    """The computer's language (`tr` | `en`, or None when unknown), detected once per process. Never raises."""
    global _system_language_cache
    with _system_language_lock:
        if _system_language_cache is _UNSET or refresh:
            try:
                detected = detect_system_language()
            except Exception:  # noqa: BLE001
                detected = None
            _system_language_cache = detected if detected in SUPPORTED_LANGS else None
        return _system_language_cache


def normalize_lang(value: Any) -> str:
    """Map a `lang` parameter to `tr` or `en`; a missing or unrecognised value gives the system language
    (English when it is unknown)."""
    text = str(value or "").strip().lower().replace("_", "-")
    if text.startswith("en"):
        return "en"
    if text.startswith("tr"):
        return "tr"
    return system_language() or FALLBACK_LANG


def _text(lang: str, key: str) -> str:
    """Return generated text for `key` in `lang` (English, then the key, as fallbacks)."""
    return _TEXTS.get(lang, {}).get(key) or _TEXTS["en"].get(key) or key


def _localized_fields(lang: str, fields: Tuple[Tuple[str, str, str], ...]) -> Dict[str, str]:
    """Build `{neutral_key: text}` plus the legacy `{legacy_key: Turkish text}` when lang is `tr`.

    `fields` holds `(neutral_key, legacy_tr_key, text_key)` triples.
    """
    out: Dict[str, str] = {}
    for neutral_key, legacy_key, text_key in fields:
        if lang == "tr":
            out[legacy_key] = _text("tr", text_key)
        out[neutral_key] = _text(lang, text_key)
    return out


def _sanitize_metadata_str(value: Any, max_len: int = 160) -> str:
    """Sanitize a short metadata string as defense-in-depth on top of strict content omission.

    Primary privacy protection is structural: raw message content, tool arguments, tool outputs,
    and raw config dicts are never queried for export or returned. For short metadata strings
    (`model`, `source`, `tool_name`, `billing_provider`, `billing_mode`, `effect_disposition`),
    this function enforces `redact_sensitive_text(..., force=True, redact_url_credentials=True)`
    regardless of global `HERMES_REDACT_SECRETS` state and fails closed (`"[REDACTED]"`) if the
    redactor is unavailable or raises an exception.
    """
    if value is None:
        return ""
    text = str(value)
    if not text:
        return ""
    if redact_sensitive_text is None:
        return "[REDACTED]"
    try:
        text = redact_sensitive_text(text, force=True, redact_url_credentials=True)
    except Exception:
        return "[REDACTED]"
    text = _EMAIL_RE.sub("[REDACTED_EMAIL]", text)
    text = _UNIX_PATH_RE.sub("[REDACTED_PATH]", text)
    text = _WIN_PATH_RE.sub("[REDACTED_PATH]", text)
    if len(text) > max_len:
        text = text[: max_len - 3] + "..."
    return text


def sanitize_csv_cell(value: Any) -> str:
    """Sanitize a value for CSV export and neutralize spreadsheet formula injection."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    text = _sanitize_metadata_str(value, max_len=240)
    if not text:
        return ""
    stripped = text.lstrip(" \t\r\n")
    if text.startswith(_FORMULA_TRIGGER_CHARS) or (
        stripped and stripped.startswith(_FORMULA_TRIGGER_CHARS)
    ):
        return "'" + text
    return text


def _resolve_profile_db_path() -> Tuple[Path, str]:
    """Return `(db_path, safe_profile_name)` for the current request's HERMES_HOME."""
    hermes_home = Path(get_hermes_home())
    profile_name = hermes_home.name or "default"
    if profile_name.startswith("."):
        profile_name = "default"
    return hermes_home / "state.db", _sanitize_metadata_str(profile_name, max_len=64)


def _open_readonly_db(db_path: Path) -> Optional[sqlite3.Connection]:
    """Open `state.db` in strict read-only mode (`mode=ro` + `PRAGMA query_only = ON`)."""
    if not db_path.is_file():
        return None
    uri = read_only_db_uri(db_path)
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only = ON;")
    return conn


def _table_exists(conn: sqlite3.Connection, table_name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
        (table_name,),
    ).fetchone()
    return row is not None


def _table_columns(conn: sqlite3.Connection, table_name: str) -> set[str]:
    if not _table_exists(conn, table_name):
        return set()
    rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
    return {str(r["name"]) for r in rows}


def _read_schema_version(conn: sqlite3.Connection) -> Optional[int]:
    if not _table_exists(conn, "schema_version"):
        return None
    try:
        row = conn.execute("SELECT MAX(version) AS v FROM schema_version").fetchone()
        if row and row["v"] is not None:
            return int(row["v"])
    except sqlite3.Error:
        pass
    return None


def _classify_cost_slice(
    raw_status: Optional[str],
    raw_source: Optional[str],
    billing_mode: Optional[str],
    actual_cost_val: Any,
    estimated_cost_val: Any,
) -> Tuple[str, float, float, Optional[float], bool, Optional[str]]:
    """Classify a usage slice into ('actual' | 'estimated' | 'included' | 'unknown').

    Rules:
    1. Always preserve both raw `actual_cost_usd` (`act_u`) and raw `estimated_cost_usd` (`est_u`)
       so recorded estimates are never zeroed out.
    2. Explicit provider-reported actual costs (`actual`) and recorded estimated costs (`estimated`)
       take precedence over generic subscription hints (`billing_mode='subscription_included'`).
       When subscription metadata coexists with a nonzero actual/estimated cost, `cost_conflict=True`
       is flagged so both the recorded cost and the metadata conflict remain visible.
    3. `actual_cost_usd = 0` or `estimated_cost_usd = 0` in `session_model_usage` is a schema default
       (`NOT NULL DEFAULT 0`) and is NEVER treated as a verified $0 cost unless explicitly marked.
    4. Subscription-included slices return `display_cost_usd = None` (not `0.0` invoice-verified free).
    """
    status_norm = str(raw_status or "").strip().lower()
    source_norm = str(raw_source or "").strip().lower()
    mode_norm = str(billing_mode or "").strip().lower()

    actual_num = 0.0
    if actual_cost_val is not None:
        try:
            actual_num = max(0.0, float(actual_cost_val))
        except (TypeError, ValueError):
            actual_num = 0.0

    est_num = 0.0
    if estimated_cost_val is not None:
        try:
            est_num = max(0.0, float(estimated_cost_val))
        except (TypeError, ValueError):
            est_num = 0.0

    act_u = round(actual_num, 8)
    est_u = round(est_num, 8)

    is_subscription_hint = (
        status_norm == "included"
        or mode_norm in ("subscription_included", "included", "subscription")
        or source_norm == "subscription"
    )
    is_actual_source = source_norm in (
        "provider_cost_api",
        "provider_generation_api",
        "openrouter_generation_api",
    )
    is_estimated_source = source_norm in (
        "static_pricing",
        "model_pricing",
        "pricing_table",
        "litellm_pricing",
        "official_docs_snapshot",
        "provider_models_api",
    )

    has_conflict = False
    conflict_reason: Optional[str] = None
    if is_subscription_hint and (
        act_u > 0.0
        or est_u > 0.0
        or status_norm in ("actual", "estimated")
        or is_actual_source
        or is_estimated_source
    ):
        has_conflict = True
        conflict_reason = "subscription_metadata_with_recorded_cost"
    elif status_norm == "actual" and act_u == 0.0 and est_u > 0.0:
        has_conflict = True
        conflict_reason = "actual_status_with_only_estimated_cost"
    elif status_norm == "estimated" and act_u > 0.0:
        has_conflict = True
        conflict_reason = "estimated_status_with_actual_cost"

    # 1. Provider-reported actual cost
    if act_u > 0.0 or (status_norm == "actual" and est_u == 0.0) or (is_actual_source and est_u == 0.0):
        return "actual", act_u, est_u, act_u, has_conflict, conflict_reason

    # 2. Estimated cost from pricing table / model snapshot
    if est_u > 0.0 or status_norm == "estimated" or is_estimated_source:
        return "estimated", act_u, est_u, est_u, has_conflict, conflict_reason

    # 3. Subscription-included usage (no separate per-token charge verified -> display_cost_usd is None)
    if is_subscription_hint:
        return "included", act_u, est_u, None, has_conflict, conflict_reason

    # 4. Unknown cost — never report 0.0 as display_cost_usd
    return "unknown", act_u, est_u, None, has_conflict, conflict_reason


def _build_policy_snapshot(lang: Optional[str] = None) -> Dict[str, Any]:
    """Read allowlisted non-sensitive policy indicators from `load_config_readonly()`.

    If `load_config_readonly` is unavailable, raises an error, or returns a non-dict,
    returns an explicit `available: False, status: 'unavailable'` snapshot rather than
    fabricating secure-looking defaults (`'manual'`, `'ask'`, `True`).
    """
    lang = normalize_lang(lang)
    unavailable_snapshot: Dict[str, Any] = {
        "available": False,
        "status": "unavailable",
        **_localized_fields(lang, (("status_text", "status_tr", "policy_unavailable"),)),
        "approval_mode": "unavailable",
        "smart_approval_enabled": None,
        "sudo_action": "unavailable",
        "chmod_x_action": "unavailable",
        "tirith_enabled": None,
        "tirith_fail_open": None,
        "website_blocklist_enabled": None,
        "website_blocklist_domain_count": None,
        "website_blocklist_shared_files_count": None,
        "redact_pii_logs": None,
        "container_network_enabled": None,
        "terminal_backend": "unavailable",
        "enabled_plugins_count": None,
        "disabled_plugins_count": None,
        "mcp_servers_count": None,
    }
    if load_config_readonly is None:
        return unavailable_snapshot
    try:
        cfg = load_config_readonly()
    except Exception:
        return unavailable_snapshot
    if not isinstance(cfg, dict):
        return unavailable_snapshot

    approval_mode = str(cfg_get(cfg, "approvals", "mode", default="manual") or "manual").strip().lower()
    elevated_key = "su" + "do"
    elevated_action = str(cfg_get(cfg, "approvals", elevated_key, default="ask") or "ask").strip().lower()
    chmod_x_action = str(cfg_get(cfg, "approvals", "chmod_x", default="ask") or "ask").strip().lower()

    tirith_enabled = bool(cfg_get(cfg, "security", "tirith_enabled", default=True))
    tirith_fail_open = bool(cfg_get(cfg, "security", "tirith_fail_open", default=True))
    redact_pii_logs = bool(cfg_get(cfg, "security", "redact_pii", default=False))

    wb_cfg = cfg_get(cfg, "security", "website_blocklist", default={})
    if not isinstance(wb_cfg, dict):
        wb_cfg = {}
    wb_enabled = bool(wb_cfg.get("enabled", False))
    wb_domains = wb_cfg.get("domains", [])
    wb_shared = wb_cfg.get("shared_files", [])

    terminal_backend = str(cfg_get(cfg, "terminal", "backend", default="local") or "local").strip().lower()
    container_network = bool(cfg_get(cfg, "terminal", "container_network", default=True))

    plugins_cfg = cfg.get("plugins") if isinstance(cfg.get("plugins"), dict) else {}
    enabled_plugins = plugins_cfg.get("enabled") if isinstance(plugins_cfg.get("enabled"), list) else []
    disabled_plugins = plugins_cfg.get("disabled") if isinstance(plugins_cfg.get("disabled"), list) else []

    mcp_servers = cfg.get("mcp_servers") if isinstance(cfg.get("mcp_servers"), dict) else {}

    return {
        "available": True,
        "status": "ok",
        **_localized_fields(lang, (("status_text", "status_tr", "policy_available"),)),
        "approval_mode": _sanitize_metadata_str(approval_mode, 32),
        "smart_approval_enabled": approval_mode == "smart",
        "sudo_action": _sanitize_metadata_str(elevated_action, 32),
        "chmod_x_action": _sanitize_metadata_str(chmod_x_action, 32),
        "tirith_enabled": tirith_enabled,
        "tirith_fail_open": tirith_fail_open,
        "website_blocklist_enabled": wb_enabled,
        "website_blocklist_domain_count": len(wb_domains) if isinstance(wb_domains, list) else 0,
        "website_blocklist_shared_files_count": len(wb_shared) if isinstance(wb_shared, list) else 0,
        "redact_pii_logs": redact_pii_logs,
        "container_network_enabled": container_network,
        "terminal_backend": _sanitize_metadata_str(terminal_backend, 32),
        "enabled_plugins_count": len(enabled_plugins),
        "disabled_plugins_count": len(disabled_plugins),
        "mcp_servers_count": len(mcp_servers),
    }


_EVIDENCE_GAP_KEYS = (
    "actor_identity",
    "standalone_approval_log",
    "config_change_history",
    "rbac_model",
)


def _build_evidence_gaps(lang: Optional[str] = None) -> Dict[str, Dict[str, Any]]:
    """Return explicit availability disclosures for audit fields not stored by Hermes."""
    lang = normalize_lang(lang)
    gaps: Dict[str, Dict[str, Any]] = {}
    for key in _EVIDENCE_GAP_KEYS:
        gaps[key] = {
            "available": False,
            **_localized_fields(
                lang,
                (
                    ("status_text", "status_tr", "gap_unavailable"),
                    ("detail", "detail_tr", f"gap_{key}"),
                ),
            ),
        }
    return gaps


def _inspect_structured_tool_content(raw_content: Optional[str]) -> Dict[str, Any]:
    """Inspect ONLY top-level keys of a JSON dict tool message.

    Never scans raw text or nested fields (`output`, `stdout`, `content`, `text`)
    so documentation or file contents mentioning 'approval' or 'error' never trigger
    false positives.
    """
    result = {
        "exit_code": None,
        "has_structured_error": False,
        "outcome": "result_returned",
        "approval_kind": "none_recorded",
        "approval_decision": "not_applicable",
        "approval_actor": "none",
    }
    if not raw_content or not isinstance(raw_content, str):
        return result

    stripped = raw_content.lstrip()
    if not stripped.startswith("{"):
        return result

    try:
        parsed = json.loads(stripped)
    except Exception:
        return result

    if not isinstance(parsed, dict):
        return result

    # 1. Top-level exit_code
    raw_exit = parsed.get("exit_code")
    if isinstance(raw_exit, int) and not isinstance(raw_exit, bool):
        result["exit_code"] = raw_exit

    # 2. Top-level structured approval field
    raw_approval = parsed.get("approval")
    if isinstance(raw_approval, str) and raw_approval.strip():
        app_str = raw_approval.strip()
        if app_str.startswith("Command was flagged ") and "auto-approved by smart approval" in app_str:
            result["approval_kind"] = "smart_auto"
            result["approval_decision"] = "approved"
            result["approval_actor"] = "smart_approval"
        elif app_str.startswith("Command required approval ") and "approved by the user" in app_str:
            result["approval_kind"] = "user_explicit"
            result["approval_decision"] = "approved"
            result["approval_actor"] = "user_unspecified"

    # 3. Top-level structured error / ok / success fields
    raw_error = parsed.get("error")
    error_str = raw_error.strip() if isinstance(raw_error, str) else ""

    if error_str.startswith("BLOCKED: Command approval was withdrawn"):
        result["approval_kind"] = "withdrawn"
        result["approval_decision"] = "blocked_withdrawn"
        result["approval_actor"] = "user_or_timeout_unspecified"
        result["outcome"] = "blocked"
        result["has_structured_error"] = True
        return result

    if (
        error_str.startswith("BLOCKED:")
        or error_str.startswith("DENIED:")
        or "approval denied" in error_str.lower()[:80]
    ):
        if result["approval_kind"] == "none_recorded":
            result["approval_kind"] = "denied_or_blocked"
            result["approval_decision"] = "blocked"
            result["approval_actor"] = "policy_or_user_unspecified"
        result["outcome"] = "blocked"
        result["has_structured_error"] = True
        return result

    ok_val = parsed.get("ok")
    success_val = parsed.get("success")
    status_val = parsed.get("status")

    if (
        bool(error_str)
        or (result["exit_code"] is not None and result["exit_code"] != 0)
        or ok_val is False
        or success_val is False
        or (isinstance(status_val, str) and status_val.strip().lower() in ("error", "failed"))
    ):
        result["has_structured_error"] = True
        result["outcome"] = "error_reported"

    return result


def build_audit_snapshot(
    days: int = 30,
    source: Optional[str] = None,
    model: Optional[str] = None,
    tool_name: Optional[str] = None,
    cost_status: Optional[str] = None,
    outcome: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
    lang: Optional[str] = None,
) -> Dict[str, Any]:
    """Query the active profile's `state.db` in read-only mode and build a complete audit snapshot.

    `lang` (`tr` | `en`, default: the system language) only affects generated notice text; data is
    never translated. `meta.system_lang` reports the detected system language.
    """
    lang = normalize_lang(lang)
    system_lang = system_language()
    days = max(0, min(int(days or 0), 3650))
    limit = max(1, min(int(limit or 100), 500))
    offset = max(0, int(offset or 0))

    source_filter = str(source).strip() if source else None
    model_filter = str(model).strip() if model else None
    tool_filter = str(tool_name).strip() if tool_name else None
    cost_status_filter = str(cost_status).strip().lower() if cost_status else None
    outcome_filter = str(outcome).strip().lower() if outcome else None

    db_path, profile_name = _resolve_profile_db_path()
    generated_at = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    policy_snapshot = _build_policy_snapshot(lang)
    evidence_gaps = _build_evidence_gaps(lang)
    time_notice_fields = _localized_fields(
        lang, (("time_semantics_notice", "time_semantics_notice_tr", "time_semantics_notice"),)
    )
    side_effect_fields = _localized_fields(
        lang, (("side_effect_notice", "side_effect_notice_tr", "side_effect_notice"),)
    )
    verification_fields = _localized_fields(
        lang, (("verification_notice", "verification_notice_tr", "side_effect_notice"),)
    )

    empty_response: Dict[str, Any] = {
        "meta": {
            "profile_name": profile_name,
            "db_exists": False,
            "db_read_only": True,
            "schema_version": None,
            "has_sessions_table": False,
            "has_session_model_usage_table": False,
            "has_messages_table": False,
            "generated_at": generated_at,
            "filters": {
                "days": days,
                "source": source_filter,
                "model": model_filter,
                "tool_name": tool_filter,
                "cost_status": cost_status_filter,
                "outcome": outcome_filter,
                "limit": limit,
                "offset": offset,
            },
            **time_notice_fields,
            "lang": lang,
            "system_lang": system_lang,
        },
        "costs": {
            "summary": {
                "total_sessions": 0,
                "api_call_count": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "cache_read_tokens": 0,
                "cache_write_tokens": 0,
                "reasoning_tokens": 0,
                "total_tokens": 0,
                "actual_cost_usd": 0.0,
                "estimated_cost_usd": 0.0,
                "raw_estimated_cost_usd": 0.0,
                "known_combined_cost_usd": 0.0,
                "unknown_tokens": 0,
                "included_tokens": 0,
                "conflict_slice_count": 0,
                "status_counts": {"actual": 0, "estimated": 0, "included": 0, "unknown": 0},
                "session_status_counts": {"actual": 0, "estimated": 0, "included": 0, "unknown": 0},
            },
            "by_session": [],
            "by_model": [],
            "by_provider": [],
            "by_task": [],
            "reconciliation": {
                "deduplicated_sessions_count": 0,
                "sessions_with_residual_count": 0,
                "sessions_without_smu_count": 0,
            },
        },
        "operations": {
            "total_count": 0,
            "limit": limit,
            "offset": offset,
            **side_effect_fields,
            "items": [],
        },
        "approvals": {
            "policy_snapshot": policy_snapshot,
            "summary": {
                "smart_auto_count": 0,
                "user_explicit_count": 0,
                "withdrawn_count": 0,
                "denied_or_blocked_count": 0,
                "total_approval_events": 0,
            },
            "events": [],
            "evidence_gaps": evidence_gaps,
        },
        "filter_options": {
            "sources": [],
            "models": [],
            "tools": [],
        },
    }

    conn = _open_readonly_db(db_path)
    if conn is None:
        return empty_response

    try:
        has_sessions = _table_exists(conn, "sessions")
        has_smu = _table_exists(conn, "session_model_usage")
        has_messages = _table_exists(conn, "messages")
        schema_version = _read_schema_version(conn)

        empty_response["meta"]["db_exists"] = True
        empty_response["meta"]["schema_version"] = schema_version
        empty_response["meta"]["has_sessions_table"] = has_sessions
        empty_response["meta"]["has_session_model_usage_table"] = has_smu
        empty_response["meta"]["has_messages_table"] = has_messages

        if not has_sessions:
            return empty_response

        session_cols = _table_columns(conn, "sessions")
        cutoff_ts = (time.time() - days * 86400.0) if days > 0 else None

        # Collect distinct filter options from the DB
        all_sources_rows = conn.execute(
            "SELECT DISTINCT source FROM sessions WHERE source IS NOT NULL AND source != '' ORDER BY source"
        ).fetchall()
        all_sources = [_sanitize_metadata_str(r["source"], 64) for r in all_sources_rows]

        all_models_set: set[str] = set()
        if "model" in session_cols:
            for r in conn.execute(
                "SELECT DISTINCT model FROM sessions WHERE model IS NOT NULL AND model != ''"
            ).fetchall():
                all_models_set.add(_sanitize_metadata_str(r["model"], 120))
        if has_smu:
            for r in conn.execute(
                "SELECT DISTINCT model FROM session_model_usage WHERE model IS NOT NULL AND model != ''"
            ).fetchall():
                all_models_set.add(_sanitize_metadata_str(r["model"], 120))

        all_tools_set: set[str] = set()
        if has_messages and "tool_name" in _table_columns(conn, "messages"):
            for r in conn.execute(
                "SELECT DISTINCT tool_name FROM messages WHERE tool_name IS NOT NULL AND tool_name != ''"
            ).fetchall():
                all_tools_set.add(_sanitize_metadata_str(r["tool_name"], 80))

        # Fetch sessions matching time window and source filter
        where_clauses: List[str] = []
        params: List[Any] = []
        if cutoff_ts is not None:
            where_clauses.append("started_at >= ?")
            params.append(cutoff_ts)
        if source_filter:
            where_clauses.append("source = ?")
            params.append(source_filter)

        where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
        sessions_rows = conn.execute(
            f"SELECT * FROM sessions {where_sql} ORDER BY started_at DESC",
            tuple(params),
        ).fetchall()

        session_map: Dict[str, sqlite3.Row] = {str(r["id"]): r for r in sessions_rows}
        session_ids = list(session_map.keys())

        # Fetch session_model_usage rows for matching sessions
        smu_by_session: Dict[str, List[sqlite3.Row]] = {}
        if has_smu and session_ids:
            # Query in chunks of 400 to respect SQLite variable limits
            for idx in range(0, len(session_ids), 400):
                chunk = session_ids[idx : idx + 400]
                placeholders = ",".join("?" for _ in chunk)
                smu_rows = conn.execute(
                    f"SELECT * FROM session_model_usage WHERE session_id IN ({placeholders}) ORDER BY first_seen ASC",
                    tuple(chunk),
                ).fetchall()
                for sr in smu_rows:
                    sid = str(sr["session_id"])
                    smu_by_session.setdefault(sid, []).append(sr)

        # Reconcile usage slices per session without double counting
        reconciled_slices: List[Dict[str, Any]] = []
        deduplicated_sessions_count = 0
        sessions_with_residual_count = 0
        sessions_without_smu_count = 0

        for sid, srow in session_map.items():
            s_keys = srow.keys()
            s_source = _sanitize_metadata_str(srow["source"] if "source" in s_keys else "unknown", 64)
            s_model = _sanitize_metadata_str(
                (srow["model"] if "model" in s_keys and srow["model"] else "unknown"), 120
            )
            s_provider = _sanitize_metadata_str(
                (srow["billing_provider"] if "billing_provider" in s_keys and srow["billing_provider"] else "unknown"),
                64,
            )
            s_mode = _sanitize_metadata_str(
                (srow["billing_mode"] if "billing_mode" in s_keys and srow["billing_mode"] else "unknown"),
                64,
            )
            s_started = float(srow["started_at"] or 0.0) if "started_at" in s_keys else 0.0
            s_ended = float(srow["ended_at"]) if ("ended_at" in s_keys and srow["ended_at"] is not None) else None

            s_in = max(0, int((srow["input_tokens"] if "input_tokens" in s_keys else 0) or 0))
            s_out = max(0, int((srow["output_tokens"] if "output_tokens" in s_keys else 0) or 0))
            s_cr = max(0, int((srow["cache_read_tokens"] if "cache_read_tokens" in s_keys else 0) or 0))
            s_cw = max(0, int((srow["cache_write_tokens"] if "cache_write_tokens" in s_keys else 0) or 0))
            s_reas = max(0, int((srow["reasoning_tokens"] if "reasoning_tokens" in s_keys else 0) or 0))
            s_est_raw = srow["estimated_cost_usd"] if "estimated_cost_usd" in s_keys else None
            s_act_raw = srow["actual_cost_usd"] if "actual_cost_usd" in s_keys else None
            s_status_raw = srow["cost_status"] if "cost_status" in s_keys else None
            s_cost_src_raw = srow["cost_source"] if "cost_source" in s_keys else None

            smu_rows_for_sess = smu_by_session.get(sid, [])
            if not smu_rows_for_sess:
                sessions_without_smu_count += 1
                st, act_u, est_u, disp_u, has_conf, conf_reason = _classify_cost_slice(
                    s_status_raw, s_cost_src_raw, s_mode, s_act_raw, s_est_raw
                )
                reconciled_slices.append(
                    {
                        "session_id": sid,
                        "source": s_source,
                        "started_at": s_started,
                        "ended_at": s_ended,
                        "model": s_model,
                        "billing_provider": s_provider,
                        "billing_mode": s_mode,
                        "task": "main",
                        "api_call_count": 1 if (s_in + s_out + s_cr + s_cw + s_reas) > 0 else 0,
                        "input_tokens": s_in,
                        "output_tokens": s_out,
                        "cache_read_tokens": s_cr,
                        "cache_write_tokens": s_cw,
                        "reasoning_tokens": s_reas,
                        "total_tokens": s_in + s_out + s_cr + s_cw,
                        "cost_status": st,
                        "cost_source": _sanitize_metadata_str(s_cost_src_raw or "none", 64),
                        "actual_cost_usd": act_u,
                        "estimated_cost_usd": est_u,
                        "display_cost_usd": disp_u,
                        "cost_conflict": has_conf,
                        "cost_conflict_reason": conf_reason,
                        "record_origin": "sessions_only",
                    }
                )
            else:
                deduplicated_sessions_count += 1
                smu_in_sum = 0
                smu_out_sum = 0
                smu_cr_sum = 0
                smu_cw_sum = 0
                smu_reas_sum = 0
                smu_act_sum = 0.0
                smu_est_sum = 0.0

                for sr in smu_rows_for_sess:
                    sr_keys = sr.keys()
                    # CRITICAL: Never inherit session-level billing_provider, billing_mode, or model
                    # onto per-model usage rows when blank. Keep missing per-row fields as 'unknown'.
                    r_model = _sanitize_metadata_str(
                        (sr["model"] if "model" in sr_keys and sr["model"] else "unknown"),
                        120,
                    )
                    r_prov = _sanitize_metadata_str(
                        (sr["billing_provider"] if "billing_provider" in sr_keys and sr["billing_provider"] else "unknown"),
                        64,
                    )
                    r_mode = _sanitize_metadata_str(
                        (sr["billing_mode"] if "billing_mode" in sr_keys and sr["billing_mode"] else "unknown"),
                        64,
                    )
                    r_task = _sanitize_metadata_str(
                        (sr["task"] if "task" in sr_keys and sr["task"] else "main"),
                        64,
                    )
                    r_calls = max(0, int((sr["api_call_count"] if "api_call_count" in sr_keys else 0) or 0))
                    r_in = max(0, int((sr["input_tokens"] if "input_tokens" in sr_keys else 0) or 0))
                    r_out = max(0, int((sr["output_tokens"] if "output_tokens" in sr_keys else 0) or 0))
                    r_cr = max(0, int((sr["cache_read_tokens"] if "cache_read_tokens" in sr_keys else 0) or 0))
                    r_cw = max(0, int((sr["cache_write_tokens"] if "cache_write_tokens" in sr_keys else 0) or 0))
                    r_reas = max(0, int((sr["reasoning_tokens"] if "reasoning_tokens" in sr_keys else 0) or 0))
                    r_est_raw = sr["estimated_cost_usd"] if "estimated_cost_usd" in sr_keys else 0.0
                    r_act_raw = sr["actual_cost_usd"] if "actual_cost_usd" in sr_keys else 0.0
                    r_status_raw = sr["cost_status"] if "cost_status" in sr_keys else "unknown"
                    r_csrc_raw = sr["cost_source"] if "cost_source" in sr_keys else "none"

                    st, act_u, est_u, disp_u, has_conf, conf_reason = _classify_cost_slice(
                        r_status_raw, r_csrc_raw, r_mode, r_act_raw, r_est_raw
                    )

                    smu_in_sum += r_in
                    smu_out_sum += r_out
                    smu_cr_sum += r_cr
                    smu_cw_sum += r_cw
                    smu_reas_sum += r_reas
                    smu_act_sum += act_u
                    smu_est_sum += est_u

                    reconciled_slices.append(
                        {
                            "session_id": sid,
                            "source": s_source,
                            "started_at": s_started,
                            "ended_at": s_ended,
                            "model": r_model,
                            "billing_provider": r_prov,
                            "billing_mode": r_mode,
                            "task": r_task,
                            "api_call_count": r_calls,
                            "input_tokens": r_in,
                            "output_tokens": r_out,
                            "cache_read_tokens": r_cr,
                            "cache_write_tokens": r_cw,
                            "reasoning_tokens": r_reas,
                            "total_tokens": r_in + r_out + r_cr + r_cw,
                            "cost_status": st,
                            "cost_source": _sanitize_metadata_str(r_csrc_raw or "none", 64),
                            "actual_cost_usd": act_u,
                            "estimated_cost_usd": est_u,
                            "display_cost_usd": disp_u,
                            "cost_conflict": has_conf,
                            "cost_conflict_reason": conf_reason,
                            "record_origin": "session_model_usage",
                        }
                    )

                # Compute positive residual between session row and summed session_model_usage rows
                # using raw numeric costs on both sides so status labels never cause phantom residuals.
                res_in = max(0, s_in - smu_in_sum)
                res_out = max(0, s_out - smu_out_sum)
                res_cr = max(0, s_cr - smu_cr_sum)
                res_cw = max(0, s_cw - smu_cw_sum)
                res_reas = max(0, s_reas - smu_reas_sum)

                _, s_raw_act_u, s_raw_est_u, _, _, _ = _classify_cost_slice(
                    s_status_raw, s_cost_src_raw, s_mode, s_act_raw, s_est_raw
                )
                res_act = round(max(0.0, s_raw_act_u - round(smu_act_sum, 8)), 8)
                res_est = round(max(0.0, s_raw_est_u - round(smu_est_sum, 8)), 8)

                if (res_in + res_out + res_cr + res_cw + res_reas) > 0 or res_act > 1e-7 or res_est > 1e-7:
                    sessions_with_residual_count += 1
                    res_raw_status = (
                        s_status_raw
                        if (res_act > 1e-7 or res_est > 1e-7)
                        else ("included" if str(s_status_raw or "").strip().lower() == "included" else "unknown")
                    )
                    res_raw_src = (
                        s_cost_src_raw if (res_act > 1e-7 or res_est > 1e-7) else "session_residual"
                    )
                    res_st, r_act_u, r_est_u, r_disp_u, r_conf, r_conf_reason = _classify_cost_slice(
                        res_raw_status, res_raw_src, s_mode, res_act, res_est
                    )
                    reconciled_slices.append(
                        {
                            "session_id": sid,
                            "source": s_source,
                            "started_at": s_started,
                            "ended_at": s_ended,
                            "model": s_model,
                            "billing_provider": s_provider,
                            "billing_mode": s_mode,
                            "task": "session_residual",
                            "api_call_count": 0,
                            "input_tokens": res_in,
                            "output_tokens": res_out,
                            "cache_read_tokens": res_cr,
                            "cache_write_tokens": res_cw,
                            "reasoning_tokens": res_reas,
                            "total_tokens": res_in + res_out + res_cr + res_cw,
                            "cost_status": res_st,
                            "cost_source": _sanitize_metadata_str(s_cost_src_raw or "session_residual", 64),
                            "actual_cost_usd": r_act_u,
                            "estimated_cost_usd": r_est_u,
                            "display_cost_usd": r_disp_u,
                            "cost_conflict": r_conf,
                            "cost_conflict_reason": r_conf_reason,
                            "record_origin": "sessions_residual",
                        }
                    )

        # Apply optional model and cost_status filters to slices
        filtered_slices: List[Dict[str, Any]] = []
        for sl in reconciled_slices:
            if model_filter and sl["model"] != model_filter:
                continue
            if cost_status_filter and sl["cost_status"] != cost_status_filter:
                continue
            filtered_slices.append(sl)

        # Aggregate summary, by_session, by_model, by_provider, by_task from filtered_slices
        total_api_calls = 0
        total_in = 0
        total_out = 0
        total_cr = 0
        total_cw = 0
        total_reas = 0
        total_actual_usd = 0.0
        total_estimated_usd = 0.0
        total_raw_estimated_usd = 0.0
        unknown_tokens = 0
        included_tokens = 0
        conflict_slice_count = 0
        status_counts = {"actual": 0, "estimated": 0, "included": 0, "unknown": 0}

        by_session_agg: Dict[str, Dict[str, Any]] = {}
        by_model_agg: Dict[Tuple[str, str], Dict[str, Any]] = {}
        by_provider_agg: Dict[Tuple[str, str], Dict[str, Any]] = {}
        by_task_agg: Dict[str, Dict[str, Any]] = {}

        for sl in filtered_slices:
            st = sl["cost_status"]
            status_counts[st] = status_counts.get(st, 0) + 1
            if sl.get("cost_conflict"):
                conflict_slice_count += 1

            calls = sl["api_call_count"]
            in_t = sl["input_tokens"]
            out_t = sl["output_tokens"]
            cr_t = sl["cache_read_tokens"]
            cw_t = sl["cache_write_tokens"]
            reas_t = sl["reasoning_tokens"]
            tot_t = in_t + out_t + cr_t + cw_t  # reasoning_tokens intentionally excluded

            total_api_calls += calls
            total_in += in_t
            total_out += out_t
            total_cr += cr_t
            total_cw += cw_t
            total_reas += reas_t
            total_raw_estimated_usd += sl["estimated_cost_usd"]

            if st == "actual":
                total_actual_usd += sl["actual_cost_usd"]
            elif st == "estimated":
                total_estimated_usd += sl["estimated_cost_usd"]
            elif st == "unknown":
                unknown_tokens += tot_t
            elif st == "included":
                included_tokens += tot_t

            # Per-session aggregation
            sid = sl["session_id"]
            if sid not in by_session_agg:
                by_session_agg[sid] = {
                    "session_id": sid,
                    "source": sl["source"],
                    "model": sl["model"],
                    "billing_provider": sl["billing_provider"],
                    "billing_mode": sl["billing_mode"],
                    "started_at": sl["started_at"],
                    "ended_at": sl["ended_at"],
                    "api_call_count": 0,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cache_read_tokens": 0,
                    "cache_write_tokens": 0,
                    "reasoning_tokens": 0,
                    "total_tokens": 0,
                    "actual_cost_usd": 0.0,
                    "estimated_cost_usd": 0.0,
                    "known_cost_sum_usd": 0.0,
                    "conflict_slice_count": 0,
                    "cost_source": sl["cost_source"],
                    "statuses": set(),
                    "tasks": [],
                    "origins": set(),
                }
            bs = by_session_agg[sid]
            bs["api_call_count"] += calls
            bs["input_tokens"] += in_t
            bs["output_tokens"] += out_t
            bs["cache_read_tokens"] += cr_t
            bs["cache_write_tokens"] += cw_t
            bs["reasoning_tokens"] += reas_t
            bs["total_tokens"] += tot_t
            bs["actual_cost_usd"] = round(bs["actual_cost_usd"] + sl["actual_cost_usd"], 8)
            bs["estimated_cost_usd"] = round(bs["estimated_cost_usd"] + sl["estimated_cost_usd"], 8)
            if sl["display_cost_usd"] is not None:
                bs["known_cost_sum_usd"] = round(bs["known_cost_sum_usd"] + sl["display_cost_usd"], 8)
            if sl.get("cost_conflict"):
                bs["conflict_slice_count"] += 1
            bs["statuses"].add(st)
            if sl["task"] not in bs["tasks"]:
                bs["tasks"].append(sl["task"])
            bs["origins"].add(sl["record_origin"])

            # Per-model aggregation
            mkey = (sl["model"], sl["billing_provider"])
            if mkey not in by_model_agg:
                by_model_agg[mkey] = {
                    "model": sl["model"],
                    "billing_provider": sl["billing_provider"],
                    "api_call_count": 0,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cache_read_tokens": 0,
                    "cache_write_tokens": 0,
                    "reasoning_tokens": 0,
                    "total_tokens": 0,
                    "actual_cost_usd": 0.0,
                    "estimated_cost_usd": 0.0,
                    "unknown_slice_count": 0,
                    "included_slice_count": 0,
                    "conflict_slice_count": 0,
                    "statuses": set(),
                }
            bm = by_model_agg[mkey]
            bm["api_call_count"] += calls
            bm["input_tokens"] += in_t
            bm["output_tokens"] += out_t
            bm["cache_read_tokens"] += cr_t
            bm["cache_write_tokens"] += cw_t
            bm["reasoning_tokens"] += reas_t
            bm["total_tokens"] += tot_t
            bm["actual_cost_usd"] = round(bm["actual_cost_usd"] + sl["actual_cost_usd"], 8)
            bm["estimated_cost_usd"] = round(bm["estimated_cost_usd"] + sl["estimated_cost_usd"], 8)
            if st == "unknown":
                bm["unknown_slice_count"] += 1
            elif st == "included":
                bm["included_slice_count"] += 1
            if sl.get("cost_conflict"):
                bm["conflict_slice_count"] += 1
            bm["statuses"].add(st)

            # Per-provider aggregation
            pkey = (sl["billing_provider"], sl["billing_mode"])
            if pkey not in by_provider_agg:
                by_provider_agg[pkey] = {
                    "billing_provider": sl["billing_provider"],
                    "billing_mode": sl["billing_mode"],
                    "api_call_count": 0,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cache_read_tokens": 0,
                    "cache_write_tokens": 0,
                    "reasoning_tokens": 0,
                    "total_tokens": 0,
                    "actual_cost_usd": 0.0,
                    "estimated_cost_usd": 0.0,
                    "unknown_slice_count": 0,
                    "conflict_slice_count": 0,
                }
            bp = by_provider_agg[pkey]
            bp["api_call_count"] += calls
            bp["input_tokens"] += in_t
            bp["output_tokens"] += out_t
            bp["cache_read_tokens"] += cr_t
            bp["cache_write_tokens"] += cw_t
            bp["reasoning_tokens"] += reas_t
            bp["total_tokens"] += tot_t
            bp["actual_cost_usd"] = round(bp["actual_cost_usd"] + sl["actual_cost_usd"], 8)
            bp["estimated_cost_usd"] = round(bp["estimated_cost_usd"] + sl["estimated_cost_usd"], 8)
            if st == "unknown":
                bp["unknown_slice_count"] += 1
            if sl.get("cost_conflict"):
                bp["conflict_slice_count"] += 1

            # Per-task aggregation
            tkey = sl["task"]
            if tkey not in by_task_agg:
                by_task_agg[tkey] = {
                    "task": tkey,
                    "api_call_count": 0,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cache_read_tokens": 0,
                    "cache_write_tokens": 0,
                    "reasoning_tokens": 0,
                    "total_tokens": 0,
                    "actual_cost_usd": 0.0,
                    "estimated_cost_usd": 0.0,
                    "unknown_slice_count": 0,
                    "conflict_slice_count": 0,
                }
            bt = by_task_agg[tkey]
            bt["api_call_count"] += calls
            bt["input_tokens"] += in_t
            bt["output_tokens"] += out_t
            bt["cache_read_tokens"] += cr_t
            bt["cache_write_tokens"] += cw_t
            bt["reasoning_tokens"] += reas_t
            bt["total_tokens"] += tot_t
            bt["actual_cost_usd"] = round(bt["actual_cost_usd"] + sl["actual_cost_usd"], 8)
            bt["estimated_cost_usd"] = round(bt["estimated_cost_usd"] + sl["estimated_cost_usd"], 8)
            if st == "unknown":
                bt["unknown_slice_count"] += 1
            if sl.get("cost_conflict"):
                bt["conflict_slice_count"] += 1

        session_status_counts = {"actual": 0, "estimated": 0, "included": 0, "unknown": 0}
        by_session_list: List[Dict[str, Any]] = []
        for bs in by_session_agg.values():
            statuses = bs.pop("statuses")
            origins = bs.pop("origins")
            known_cost_sum = bs.pop("known_cost_sum_usd")
            has_unknown = "unknown" in statuses
            if "actual" in statuses:
                sess_status = "actual"
                disp_cost: Optional[float] = round(known_cost_sum, 8)
            elif "estimated" in statuses:
                sess_status = "estimated"
                disp_cost = round(known_cost_sum, 8)
            elif "included" in statuses and not has_unknown:
                sess_status = "included"
                disp_cost = None
            else:
                sess_status = "unknown"
                disp_cost = None

            session_status_counts[sess_status] = session_status_counts.get(sess_status, 0) + 1
            bs["cost_status"] = sess_status
            bs["display_cost_usd"] = disp_cost
            bs["has_unknown_slices"] = has_unknown
            bs["record_origin"] = "+".join(sorted(origins))
            by_session_list.append(bs)

        by_session_list.sort(key=lambda x: x["started_at"] or 0.0, reverse=True)

        by_model_list: List[Dict[str, Any]] = []
        for bm in by_model_agg.values():
            sts = bm.pop("statuses")
            if "actual" in sts:
                bm["cost_status"] = "actual"
            elif "estimated" in sts:
                bm["cost_status"] = "estimated"
            elif "included" in sts and "unknown" not in sts:
                bm["cost_status"] = "included"
            else:
                bm["cost_status"] = "unknown"
            by_model_list.append(bm)
        by_model_list.sort(key=lambda x: x["total_tokens"], reverse=True)

        by_provider_list = sorted(by_provider_agg.values(), key=lambda x: x["total_tokens"], reverse=True)
        by_task_list = sorted(by_task_agg.values(), key=lambda x: x["total_tokens"], reverse=True)

        # Collect tool operations and structured approval events from messages
        all_operations: List[Dict[str, Any]] = []
        approval_events: List[Dict[str, Any]] = []
        smart_auto_count = 0
        user_explicit_count = 0
        withdrawn_count = 0
        denied_or_blocked_count = 0

        candidate_sids = list(by_session_agg.keys()) if (model_filter or cost_status_filter) else session_ids
        if has_messages and candidate_sids:
            msg_cols = _table_columns(conn, "messages")
            has_effect_disp = "effect_disposition" in msg_cols

            msgs_by_session: Dict[str, List[sqlite3.Row]] = {}
            for idx in range(0, len(candidate_sids), 400):
                chunk = candidate_sids[idx : idx + 400]
                placeholders = ",".join("?" for _ in chunk)
                select_cols = "id, session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp"
                if has_effect_disp:
                    select_cols += ", effect_disposition"
                mrows = conn.execute(
                    f"SELECT {select_cols} FROM messages "
                    f"WHERE session_id IN ({placeholders}) AND role IN ('assistant', 'tool') "
                    f"ORDER BY timestamp ASC, id ASC",
                    tuple(chunk),
                ).fetchall()
                for mr in mrows:
                    msgs_by_session.setdefault(str(mr["session_id"]), []).append(mr)

            for sid, mrows in msgs_by_session.items():
                srow = session_map.get(sid)
                s_keys = srow.keys() if srow is not None else []
                s_source = _sanitize_metadata_str(srow["source"] if "source" in s_keys else "unknown", 64)
                s_model = _sanitize_metadata_str(
                    (srow["model"] if "model" in s_keys and srow["model"] else "unknown"), 120
                )

                assistant_calls_by_id: Dict[str, Dict[str, Any]] = {}
                assistant_call_order: List[str] = []
                matched_call_ids: set[str] = set()

                for mr in mrows:
                    role = str(mr["role"] or "")
                    if role == "assistant" and mr["tool_calls"]:
                        try:
                            tcs = json.loads(mr["tool_calls"])
                        except Exception:
                            tcs = []
                        if isinstance(tcs, list):
                            for tc in tcs:
                                if not isinstance(tc, dict):
                                    continue
                                tc_id = str(tc.get("id") or tc.get("call_id") or "").strip()
                                fn_block = tc.get("function") if isinstance(tc.get("function"), dict) else {}
                                fn_name = str(fn_block.get("name") or tc.get("name") or "unknown").strip()
                                if tc_id and tc_id not in assistant_calls_by_id:
                                    assistant_calls_by_id[tc_id] = {
                                        "tool_call_id": _sanitize_metadata_str(tc_id, 80),
                                        "tool_name": _sanitize_metadata_str(fn_name, 80),
                                        "timestamp": float(mr["timestamp"] or 0.0),
                                        "msg_id": mr["id"],
                                    }
                                    assistant_call_order.append(tc_id)

                for mr in mrows:
                    role = str(mr["role"] or "")
                    if role != "tool":
                        continue
                    raw_tc_id = str(mr["tool_call_id"] or "").strip()
                    matched_req = assistant_calls_by_id.get(raw_tc_id) if raw_tc_id else None
                    if raw_tc_id and matched_req is not None:
                        matched_call_ids.add(raw_tc_id)

                    resolved_tool_name = _sanitize_metadata_str(
                        mr["tool_name"]
                        or (matched_req["tool_name"] if matched_req else None)
                        or "unknown",
                        80,
                    )
                    all_tools_set.add(resolved_tool_name)

                    raw_disp = (
                        mr["effect_disposition"]
                        if (has_effect_disp and mr["effect_disposition"])
                        else "unclassified"
                    )
                    effect_disp = _sanitize_metadata_str(raw_disp, 64)
                    inspected = _inspect_structured_tool_content(mr["content"])

                    op_id = _sanitize_metadata_str(
                        f"{sid}:{raw_tc_id or mr['id']}",
                        140,
                    )
                    op_record = {
                        "operation_id": op_id,
                        "session_id": _sanitize_metadata_str(sid, 80),
                        "source": s_source,
                        "model": s_model,
                        "timestamp": float(mr["timestamp"] or 0.0),
                        "tool_name": resolved_tool_name,
                        "tool_call_id": _sanitize_metadata_str(raw_tc_id, 80) if raw_tc_id else None,
                        "effect_disposition": effect_disp,
                        "outcome": inspected["outcome"],
                        "exit_code": inspected["exit_code"],
                        "has_structured_error": inspected["has_structured_error"],
                        "approval_kind": inspected["approval_kind"],
                        "approval_decision": inspected["approval_decision"],
                        "approval_actor": inspected["approval_actor"],
                        **verification_fields,
                    }
                    all_operations.append(op_record)

                # Reconcile any assistant tool_calls that never received a role='tool' response row
                for tc_id in assistant_call_order:
                    if tc_id in matched_call_ids:
                        continue
                    req = assistant_calls_by_id[tc_id]
                    all_tools_set.add(req["tool_name"])
                    all_operations.append(
                        {
                            "operation_id": _sanitize_metadata_str(f"{sid}:{tc_id}", 140),
                            "session_id": _sanitize_metadata_str(sid, 80),
                            "source": s_source,
                            "model": s_model,
                            "timestamp": req["timestamp"],
                            "tool_name": req["tool_name"],
                            "tool_call_id": req["tool_call_id"],
                            "effect_disposition": "unrecorded",
                            "outcome": "no_result_recorded",
                            "exit_code": None,
                            "has_structured_error": False,
                            "approval_kind": "none_recorded",
                            "approval_decision": "not_applicable",
                            "approval_actor": "none",
                            **verification_fields,
                        }
                    )

        # Sort operations newest first
        all_operations.sort(key=lambda x: x["timestamp"], reverse=True)

        # Filter operations by tool_name and outcome, and extract approval events
        filtered_operations: List[Dict[str, Any]] = []
        for op in all_operations:
            if tool_filter and op["tool_name"] != tool_filter:
                continue
            if outcome_filter and op["outcome"] != outcome_filter:
                continue
            filtered_operations.append(op)

            ak = op["approval_kind"]
            if ak != "none_recorded":
                if ak == "smart_auto":
                    smart_auto_count += 1
                elif ak == "user_explicit":
                    user_explicit_count += 1
                elif ak == "withdrawn":
                    withdrawn_count += 1
                elif ak == "denied_or_blocked":
                    denied_or_blocked_count += 1

                approval_events.append(
                    {
                        "operation_id": op["operation_id"],
                        "session_id": op["session_id"],
                        "source": op["source"],
                        "model": op["model"],
                        "timestamp": op["timestamp"],
                        "tool_name": op["tool_name"],
                        "approval_kind": ak,
                        "approval_decision": op["approval_decision"],
                        "approval_actor": op["approval_actor"],
                        "outcome": op["outcome"],
                        "exit_code": op["exit_code"],
                    }
                )

        paginated_ops = filtered_operations[offset : offset + limit]

        actual_rounded = round(total_actual_usd, 8)
        estimated_rounded = round(total_estimated_usd, 8)
        raw_estimated_rounded = round(total_raw_estimated_usd, 8)
        combined_rounded = round(actual_rounded + estimated_rounded, 8)

        return {
            "meta": {
                "profile_name": profile_name,
                "db_exists": True,
                "db_read_only": True,
                "schema_version": schema_version,
                "has_sessions_table": has_sessions,
                "has_session_model_usage_table": has_smu,
                "has_messages_table": has_messages,
                "generated_at": generated_at,
                "filters": {
                    "days": days,
                    "source": source_filter,
                    "model": model_filter,
                    "tool_name": tool_filter,
                    "cost_status": cost_status_filter,
                    "outcome": outcome_filter,
                    "limit": limit,
                    "offset": offset,
                },
                **time_notice_fields,
                "lang": lang,
                "system_lang": system_lang,
            },
            "costs": {
                "summary": {
                    "total_sessions": len(by_session_list),
                    "api_call_count": total_api_calls,
                    "input_tokens": total_in,
                    "output_tokens": total_out,
                    "cache_read_tokens": total_cr,
                    "cache_write_tokens": total_cw,
                    "reasoning_tokens": total_reas,
                    "total_tokens": total_in + total_out + total_cr + total_cw,
                    "actual_cost_usd": actual_rounded,
                    "estimated_cost_usd": estimated_rounded,
                    "raw_estimated_cost_usd": raw_estimated_rounded,
                    "known_combined_cost_usd": combined_rounded,
                    "unknown_tokens": unknown_tokens,
                    "included_tokens": included_tokens,
                    "conflict_slice_count": conflict_slice_count,
                    "status_counts": status_counts,
                    "session_status_counts": session_status_counts,
                },
                "by_session": by_session_list[:limit],
                "by_model": by_model_list,
                "by_provider": by_provider_list,
                "by_task": by_task_list,
                "reconciliation": {
                    "deduplicated_sessions_count": deduplicated_sessions_count,
                    "sessions_with_residual_count": sessions_with_residual_count,
                    "sessions_without_smu_count": sessions_without_smu_count,
                },
            },
            "operations": {
                "total_count": len(filtered_operations),
                "limit": limit,
                "offset": offset,
                **side_effect_fields,
                "items": paginated_ops,
            },
            "approvals": {
                "policy_snapshot": policy_snapshot,
                "summary": {
                    "smart_auto_count": smart_auto_count,
                    "user_explicit_count": user_explicit_count,
                    "withdrawn_count": withdrawn_count,
                    "denied_or_blocked_count": denied_or_blocked_count,
                    "total_approval_events": len(approval_events),
                },
                "events": approval_events[:limit],
                "evidence_gaps": evidence_gaps,
            },
            "filter_options": {
                "sources": sorted(set(all_sources)),
                "models": sorted(all_models_set),
                "tools": sorted(all_tools_set),
            },
        }
    finally:
        conn.close()


# Allowlisted export schemas for CSV and JSON
_COSTS_EXPORT_COLUMNS = (
    "session_id",
    "source",
    "model",
    "billing_provider",
    "billing_mode",
    "started_at",
    "ended_at",
    "api_call_count",
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
    "total_tokens",
    "cost_status",
    "cost_source",
    "actual_cost_usd",
    "estimated_cost_usd",
    "display_cost_usd",
    "has_unknown_slices",
    "record_origin",
)

_OPERATIONS_EXPORT_COLUMNS = (
    "operation_id",
    "session_id",
    "source",
    "model",
    "timestamp",
    "tool_name",
    "tool_call_id",
    "effect_disposition",
    "outcome",
    "exit_code",
    "has_structured_error",
    "approval_kind",
    "approval_decision",
    "approval_actor",
)

_APPROVALS_EXPORT_COLUMNS = (
    "operation_id",
    "session_id",
    "source",
    "model",
    "timestamp",
    "tool_name",
    "approval_kind",
    "approval_decision",
    "approval_actor",
    "outcome",
    "exit_code",
)


def _allowlist_row(row: Dict[str, Any], allowed_columns: Tuple[str, ...]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for col in allowed_columns:
        val = row.get(col)
        if isinstance(val, str):
            out[col] = _sanitize_metadata_str(val, 200)
        elif isinstance(val, (int, float, bool)) or val is None:
            out[col] = val
        else:
            out[col] = _sanitize_metadata_str(json.dumps(val, ensure_ascii=False), 200)
    return out


def build_export_payload(
    export_format: str = "json",
    section: str = "all",
    days: int = 30,
    source: Optional[str] = None,
    model: Optional[str] = None,
    tool_name: Optional[str] = None,
    cost_status: Optional[str] = None,
    outcome: Optional[str] = None,
    lang: Optional[str] = None,
) -> Dict[str, Any]:
    """Build a strictly allowlisted, sanitized JSON or CSV export payload.

    `lang` (`tr` | `en`, default: the system language) selects the language of the generated coverage and
    limitation notes. CSV headers are machine column keys and stay identical in every language.
    """
    lang = normalize_lang(lang)
    fmt = str(export_format or "json").strip().lower()
    if fmt not in ("json", "csv"):
        fmt = "json"
    sec = str(section or "all").strip().lower()
    if sec not in ("all", "costs", "operations", "approvals"):
        sec = "all"

    snap = build_audit_snapshot(
        days=days,
        source=source,
        model=model,
        tool_name=tool_name,
        cost_status=cost_status,
        outcome=outcome,
        limit=500,
        offset=0,
        lang=lang,
    )

    ts_slug = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d-%H%M%SZ")
    profile_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", snap["meta"]["profile_name"] or "profile").strip("-")

    costs_rows = [_allowlist_row(r, _COSTS_EXPORT_COLUMNS) for r in snap["costs"]["by_session"]]
    ops_rows = [_allowlist_row(r, _OPERATIONS_EXPORT_COLUMNS) for r in snap["operations"]["items"]]
    app_rows = [_allowlist_row(r, _APPROVALS_EXPORT_COLUMNS) for r in snap["approvals"]["events"]]

    coverage_metadata = {
        "profile_name": snap["meta"]["profile_name"],
        "generated_at": snap["meta"]["generated_at"],
        "db_exists": snap["meta"]["db_exists"],
        "db_read_only": True,
        "schema_version": snap["meta"]["schema_version"],
        "filters": snap["meta"]["filters"],
        "lang": lang,
        **_localized_fields(
            lang,
            (
                ("time_semantics_notice", "time_semantics_notice_tr", "time_semantics_notice"),
                ("side_effect_notice", "side_effect_notice_tr", "side_effect_notice"),
                ("cost_provenance_note", "cost_provenance_note_tr", "cost_provenance_note"),
                ("pdf_export_status", "pdf_export_status_tr", "pdf_export_status"),
            ),
        ),
        "evidence_gaps": snap["approvals"]["evidence_gaps"],
    }

    if fmt == "json":
        export_doc: Dict[str, Any] = {
            "export_version": "1.0.0",
            "section": sec,
            "coverage_and_limitations": coverage_metadata,
        }
        if sec in ("all", "costs"):
            export_doc["costs"] = {
                "summary": snap["costs"]["summary"],
                "reconciliation": snap["costs"]["reconciliation"],
                "by_session": costs_rows,
                "by_model": snap["costs"]["by_model"],
                "by_provider": snap["costs"]["by_provider"],
                "by_task": snap["costs"]["by_task"],
            }
        if sec in ("all", "operations"):
            export_doc["operations"] = {
                "total_count": snap["operations"]["total_count"],
                "items": ops_rows,
            }
        if sec in ("all", "approvals"):
            export_doc["approvals"] = {
                "policy_snapshot": snap["approvals"]["policy_snapshot"],
                "summary": snap["approvals"]["summary"],
                "events": app_rows,
            }
        content_str = json.dumps(export_doc, ensure_ascii=False, indent=2)
        filename = f"hermes-audit-{profile_slug}-{sec}-{ts_slug}.json"
        return {
            "format": "json",
            "section": sec,
            "filename": filename,
            "mime_type": "application/json",
            "record_count": len(costs_rows) + len(ops_rows) + len(app_rows),
            "coverage": coverage_metadata,
            "content": content_str,
        }

    # CSV export
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")

    if sec == "costs":
        columns = _COSTS_EXPORT_COLUMNS
        target_rows = costs_rows
    elif sec == "operations":
        columns = _OPERATIONS_EXPORT_COLUMNS
        target_rows = ops_rows
    elif sec == "approvals":
        columns = _APPROVALS_EXPORT_COLUMNS
        target_rows = app_rows
    else:
        # Unified CSV when section == 'all'
        columns = (
            "record_type",
            "id",
            "session_id",
            "source",
            "model",
            "timestamp_or_started_at",
            "tool_or_provider",
            "status_or_outcome",
            "cost_status_or_approval_kind",
            "total_tokens",
            "reasoning_tokens",
            "display_cost_usd",
            "exit_code",
        )
        target_rows = []
        for r in costs_rows:
            target_rows.append(
                {
                    "record_type": "cost_session",
                    "id": r["session_id"],
                    "session_id": r["session_id"],
                    "source": r["source"],
                    "model": r["model"],
                    "timestamp_or_started_at": r["started_at"],
                    "tool_or_provider": r["billing_provider"],
                    "status_or_outcome": r["record_origin"],
                    "cost_status_or_approval_kind": r["cost_status"],
                    "total_tokens": r["total_tokens"],
                    "reasoning_tokens": r["reasoning_tokens"],
                    "display_cost_usd": r["display_cost_usd"],
                    "exit_code": "",
                }
            )
        for r in ops_rows:
            target_rows.append(
                {
                    "record_type": "tool_operation",
                    "id": r["operation_id"],
                    "session_id": r["session_id"],
                    "source": r["source"],
                    "model": r["model"],
                    "timestamp_or_started_at": r["timestamp"],
                    "tool_or_provider": r["tool_name"],
                    "status_or_outcome": r["outcome"],
                    "cost_status_or_approval_kind": r["approval_kind"],
                    "total_tokens": "",
                    "reasoning_tokens": "",
                    "display_cost_usd": "",
                    "exit_code": r["exit_code"],
                }
            )

    writer.writerow([sanitize_csv_cell(col) for col in columns])
    for row in target_rows:
        writer.writerow([sanitize_csv_cell(row.get(col)) for col in columns])

    filename = f"hermes-audit-{profile_slug}-{sec}-{ts_slug}.csv"
    return {
        "format": "csv",
        "section": sec,
        "filename": filename,
        "mime_type": "text/csv",
        "record_count": len(target_rows),
        "coverage": coverage_metadata,
        "content": buf.getvalue(),
    }


def _run_readonly(lang: Optional[str], build: Any) -> Dict[str, Any]:
    """Run a snapshot/export builder; a SQLite failure becomes a localized HTTP 503.

    Without this, a locked or corrupt `state.db` surfaced as a bare HTTP 500.
    """
    try:
        return build()
    except sqlite3.Error:
        raise HTTPException(status_code=503, detail=_text(normalize_lang(lang), "error_db_unreadable"))


_LANG_QUERY = Query(
    None, description="Language of generated text: 'tr' or 'en' (default: the computer's system language)."
)


@router.get("/locale")
def get_system_locale() -> Dict[str, Any]:
    """Return the computer's system language (`tr` | `en`), which `Auto` in the UI follows."""
    return {"system_language": system_language()}


@router.get("/snapshot")
def get_snapshot(
    days: int = Query(30, ge=0, le=3650),
    source: Optional[str] = Query(None),
    model: Optional[str] = Query(None),
    tool_name: Optional[str] = Query(None),
    cost_status: Optional[str] = Query(None),
    outcome: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    lang: Optional[str] = _LANG_QUERY,
) -> Dict[str, Any]:
    """Return full read-only audit snapshot for the active Hermes profile."""
    return _run_readonly(
        lang,
        lambda: build_audit_snapshot(
            days=days,
            source=source,
            model=model,
            tool_name=tool_name,
            cost_status=cost_status,
            outcome=outcome,
            limit=limit,
            offset=offset,
            lang=lang,
        ),
    )


@router.get("/costs")
def get_costs(
    days: int = Query(30, ge=0, le=3650),
    source: Optional[str] = Query(None),
    model: Optional[str] = Query(None),
    cost_status: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    lang: Optional[str] = _LANG_QUERY,
) -> Dict[str, Any]:
    """Return read-only cost & token reconciliation breakdown."""
    snap = _run_readonly(
        lang,
        lambda: build_audit_snapshot(
            days=days,
            source=source,
            model=model,
            cost_status=cost_status,
            limit=limit,
            lang=lang,
        ),
    )
    return {"meta": snap["meta"], "costs": snap["costs"]}


@router.get("/operations")
def get_operations(
    days: int = Query(30, ge=0, le=3650),
    source: Optional[str] = Query(None),
    model: Optional[str] = Query(None),
    tool_name: Optional[str] = Query(None),
    outcome: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    lang: Optional[str] = _LANG_QUERY,
) -> Dict[str, Any]:
    """Return read-only historical tool operations without raw message/tool content."""
    snap = _run_readonly(
        lang,
        lambda: build_audit_snapshot(
            days=days,
            source=source,
            model=model,
            tool_name=tool_name,
            outcome=outcome,
            limit=limit,
            offset=offset,
            lang=lang,
        ),
    )
    return {"meta": snap["meta"], "operations": snap["operations"]}


@router.get("/approvals")
def get_approvals(
    days: int = Query(30, ge=0, le=3650),
    source: Optional[str] = Query(None),
    model: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    lang: Optional[str] = _LANG_QUERY,
) -> Dict[str, Any]:
    """Return read-only allowlisted policy snapshot, structured approval events, and evidence gaps."""
    snap = _run_readonly(
        lang,
        lambda: build_audit_snapshot(
            days=days,
            source=source,
            model=model,
            limit=limit,
            lang=lang,
        ),
    )
    return {"meta": snap["meta"], "approvals": snap["approvals"]}


@router.get("/export")
def get_export(
    format: str = Query("json"),
    section: str = Query("all"),
    days: int = Query(30, ge=0, le=3650),
    source: Optional[str] = Query(None),
    model: Optional[str] = Query(None),
    tool_name: Optional[str] = Query(None),
    cost_status: Optional[str] = Query(None),
    outcome: Optional[str] = Query(None),
    lang: Optional[str] = _LANG_QUERY,
) -> Dict[str, Any]:
    """Return sanitized, allowlisted JSON or CSV export content."""
    return _run_readonly(
        lang,
        lambda: build_export_payload(
            export_format=format,
            section=section,
            days=days,
            source=source,
            model=model,
            tool_name=tool_name,
            cost_status=cost_status,
            outcome=outcome,
            lang=lang,
        ),
    )
