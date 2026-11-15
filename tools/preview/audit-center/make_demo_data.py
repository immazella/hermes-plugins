"""Build demo audit data for README screenshots.

Creates a throwaway HERMES_HOME with a synthetic state.db (fake sessions, models, tool calls,
approvals), runs the REAL audit-center backend (dashboard/plugin_api.py) against it and writes
its JSON responses next to this file. Nothing from a real profile is read.

The data itself is language-neutral (model names, tool names, English session titles). The backend's
generated notice text depends on `lang`, so the snapshot and the export are stored once per UI
language: {"snapshot": {"en": ..., "tr": ...}, "export": {"en": ..., "tr": ...}}. The preview
(main.js) answers each request with the entry for its `lang` query parameter (no `lang` → the ?system= language)
and overwrites `meta.system_lang` with the preview's ?system= value, so the host's own system language does not matter.

Run with the gateway venv python (has fastapi; hermes-agent is added to sys.path below):
    PY=$(ls -td ~/.hermes/installs/*/environments/*/venv/bin/python | head -1)
    $PY tools/preview/audit-center/make_demo_data.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parents[2] / "audit-center"
AGENT = Path(os.environ.get("HERMES_AGENT_ROOT") or Path.home() / ".hermes" / "hermes-agent")
sys.path.insert(0, str(AGENT))
sys.path.insert(0, str(PLUGIN / "tests"))

from test_audit_center import _init_full_schema  # noqa: E402  (schema only)
from hermes_constants import set_hermes_home_override  # noqa: E402

NOW = time.time()
LANGS = ("en", "tr")
DAY = 86400

SESSIONS = [
    # id, source, model, provider, mode, start_offset_days, tokens(in,out,cr,cw,reason), est, act, status, src, title
    ("demo_refactor", "desktop", "claude-opus-5-5", "anthropic", "pay_per_token", 1, (182_000, 24_500, 410_000, 36_000, 9_800), 3.42, 3.61, "actual", "provider_generation_api", "API refactor"),
    ("demo_research", "desktop", "gpt-5.5", "openrouter", "pay_per_token", 2, (96_000, 11_200, 120_000, 0, 14_300), 0.84, None, "estimated", "pricing_table", "Paper review"),
    ("demo_cli", "cli", "claude-sonnet-5", "anthropic", "subscription", 3, (54_000, 8_900, 210_000, 12_000, 0), 0.0, None, "included", "subscription", "Fix CI"),
    ("demo_cron", "cron", "deepseek-v4", "deepseek", "pay_per_token", 5, (22_000, 3_100, 0, 0, 2_200), 0.03, 0.03, "actual", "provider_generation_api", "Nightly digest"),
    ("demo_local", "desktop", "qwen3-coder-local", "custom", "unknown", 8, (40_000, 6_000, 0, 0, 0), 0.0, None, "unknown", "none", "Local experiment"),
    ("demo_mail", "telegram", "gpt-5.5-mini", "openai", "pay_per_token", 12, (18_000, 2_400, 30_000, 0, 600), 0.05, None, "estimated", "pricing_table", "Inbox triage"),
]

TOOLS = [
    # session, call_id, tool, result dict, disposition, minutes_ago
    ("demo_refactor", "c1", "read_file", {"content": "..."}, "reconciled", 1500),
    ("demo_refactor", "c2", "patch", {"success": True}, "SideEffectCommitted", 1490),
    ("demo_refactor", "c3", "terminal", {"output": "42 passed", "exit_code": 0}, "reconciled", 1485),
    ("demo_refactor", "c4", "terminal", {"output": "removed", "exit_code": 0, "approval": "Command was flagged as potentially dangerous (recursive delete) and auto-approved by smart approval."}, "SideEffectCommitted", 1480),
    ("demo_cli", "c5", "terminal", {"output": "", "exit_code": 1, "error": "pytest: 2 failed"}, "reconciled", 4300),
    ("demo_cli", "c6", "terminal", {"output": "ok", "exit_code": 0, "approval": "Command required approval (git push --force) and was approved by the user."}, "SideEffectCommitted", 4290),
    ("demo_cli", "c7", "terminal", {"output": "", "exit_code": -1, "error": "BLOCKED: Command approval was withdrawn before execution completed."}, "aborted", 4280),
    ("demo_research", "c8", "web_search", {"results": []}, "reconciled", 2900),
    ("demo_research", "c9", "web_extract", {"results": []}, "reconciled", 2895),
    ("demo_cron", "c10", "send_message", {"success": True}, "SideEffectCommitted", 7200),
    ("demo_mail", "c11", "write_file", {"success": True}, "SideEffectCommitted", 17280),
]


def build_db(db: Path) -> None:
    with sqlite3.connect(db) as conn:
        _init_full_schema(conn)
        for sid, source, model, prov, mode, d, (i, o, cr, cw, r), est, act, status, csrc, title in SESSIONS:
            start = NOW - d * DAY
            conn.execute(
                "INSERT INTO sessions (id, source, model, started_at, ended_at, message_count, tool_call_count,"
                " input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, title,"
                " billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (sid, source, model, start, start + 2400, 40, sum(1 for t in TOOLS if t[0] == sid),
                 i, o, cr, cw, r, title, prov, mode, est, act, status, csrc))
            conn.execute(
                "INSERT INTO session_model_usage (session_id, model, billing_provider, billing_mode, task, api_call_count,"
                " input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,"
                " estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (sid, model, prov, mode, "main", 18, i, o, cr, cw, r, est or 0, act or 0, status, csrc, start, start + 2400))
        conn.execute(
            "INSERT INTO session_model_usage (session_id, model, billing_provider, billing_mode, task, api_call_count,"
            " input_tokens, output_tokens, estimated_cost_usd, cost_status, cost_source, first_seen, last_seen)"
            " VALUES ('demo_refactor','gpt-5.5-mini','openai','pay_per_token','title_generation',1,900,40,0.001,'estimated','pricing_table',?,?)",
            (NOW - DAY, NOW - DAY))
        by_session: dict[str, list] = {}
        for t in TOOLS:
            by_session.setdefault(t[0], []).append(t)
        for sid, calls in by_session.items():
            first = max(c[5] for c in calls)
            conn.execute(
                "INSERT INTO messages (session_id, role, content, tool_calls, timestamp) VALUES (?, 'assistant', '', ?, ?)",
                (sid, json.dumps([{"id": c[1], "type": "function", "function": {"name": c[2], "arguments": "{}"}} for c in calls]),
                 NOW - first * 60 - 5))
            for _, cid, tool, result, disp, mins in calls:
                conn.execute(
                    "INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)"
                    " VALUES (?, 'tool', ?, ?, ?, ?, ?)",
                    (sid, cid, tool, json.dumps(result), NOW - mins * 60, disp))


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp) / "work"
        home.mkdir()
        (home / "config.yaml").write_text("approvals:\n  mode: smart\n")
        build_db(home / "state.db")
        os.environ["HERMES_HOME"] = str(home)
        set_hermes_home_override(home)
        spec = importlib.util.spec_from_file_location("audit_center_plugin_api", PLUGIN / "dashboard" / "plugin_api.py")
        api = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(api)
        snapshot = {lang: api.build_audit_snapshot(days=30, lang=lang) for lang in LANGS}
        export = {lang: api.build_export_payload(export_format="csv", section="costs", days=30, lang=lang) for lang in LANGS}
    text = json.dumps({"snapshot": snapshot, "export": export}, ensure_ascii=False, indent=1, default=str)
    text = text.replace(tmp, "/demo")
    (HERE / "demo-data.json").write_text(text)
    print("sessions", snapshot["en"].get("costs", {}).get("summary", {}).get("total_sessions"), "langs", LANGS, "->", HERE / "demo-data.json")


if __name__ == "__main__":
    main()
