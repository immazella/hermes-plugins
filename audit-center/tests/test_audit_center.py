"""Comprehensive TDD test suite for Hermes Audit Center v1 backend (`plugin_api.py`).

Covers all required verification areas from TASK.md:
1. Cost and token aggregation with duplicate prevention (sessions vs session_model_usage + residual reconciliation; reasoning_tokens separate from output_tokens and total_tokens).
2. Unknown costs vs default zeros (`actual_cost_usd=0` default not treated as verified $0 actual cost) and `included` subscription mode.
3. Approval classification from structured top-level tool outputs (`approval`, `error`, `exit_code`) without false positives from nested text/file content or raw arguments.
4. Missing DB file and missing `session_model_usage` table (older schema graceful handling).
5. Filters (`days`, `source`, `model`, `tool_name`, `cost_status`, `outcome`, `limit`, `offset`) and truthful time-selection semantics metadata.
6. Profile isolation (`HERMES_HOME` / `set_hermes_home_override` switches profile cleanly with no cross-profile caching).
7. Export allowlist (no raw prompts, arguments, outputs, secrets, emails, or filesystem paths) and CSV formula injection protection.
8. Language (`lang`): a request without `lang` uses the computer's system language (`system_language()`, pinned in
   these tests), `lang=tr` keeps the legacy Turkish text, `lang=en` gives English report/notice/error text,
   and JSON keys, enum values and CSV column keys never change.
"""

from __future__ import annotations

import contextlib
import csv
import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
import unittest.mock
from pathlib import Path

# Ensure Hermes source tree and workspace plugin directory are importable
# HERMES_AGENT_ROOT: path to a hermes-agent source checkout (default ~/.hermes/hermes-agent)
HERMES_ROOT = Path(os.environ.get("HERMES_AGENT_ROOT") or Path.home() / ".hermes" / "hermes-agent")
PLUGIN_ROOT = Path(__file__).resolve().parents[1]
WORKSPACE_ROOT = PLUGIN_ROOT

if str(HERMES_ROOT) not in sys.path:
    sys.path.insert(0, str(HERMES_ROOT))
if str(WORKSPACE_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKSPACE_ROOT))

if sys.version_info[:2] == (3, 14):
    try:
        import hermes_bootstrap  # noqa: F401
    except Exception:
        pass

from hermes_constants import set_hermes_home_override


def _init_full_schema(conn: sqlite3.Connection) -> None:
    """Create the Hermes state.db schema (sessions, messages, session_model_usage)."""
    conn.executescript(
        """
        CREATE TABLE schema_version (
            version INTEGER NOT NULL
        );
        INSERT INTO schema_version (version) VALUES (7);

        CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            source TEXT NOT NULL,
            user_id TEXT,
            model TEXT,
            model_config TEXT,
            system_prompt TEXT,
            parent_session_id TEXT,
            started_at REAL NOT NULL,
            ended_at REAL,
            end_reason TEXT,
            message_count INTEGER DEFAULT 0,
            tool_call_count INTEGER DEFAULT 0,
            input_tokens INTEGER DEFAULT 0,
            output_tokens INTEGER DEFAULT 0,
            title TEXT,
            cache_read_tokens INTEGER DEFAULT 0,
            cache_write_tokens INTEGER DEFAULT 0,
            reasoning_tokens INTEGER DEFAULT 0,
            billing_provider TEXT,
            billing_base_url TEXT,
            billing_mode TEXT,
            estimated_cost_usd REAL,
            actual_cost_usd REAL,
            cost_status TEXT,
            cost_source TEXT,
            pricing_version TEXT
        );

        CREATE TABLE session_model_usage (
            session_id TEXT NOT NULL REFERENCES sessions(id),
            model TEXT NOT NULL,
            billing_provider TEXT NOT NULL DEFAULT '',
            billing_base_url TEXT NOT NULL DEFAULT '',
            billing_mode TEXT NOT NULL DEFAULT 'unknown',
            task TEXT NOT NULL DEFAULT 'main',
            api_call_count INTEGER NOT NULL DEFAULT 0,
            input_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            cache_read_tokens INTEGER NOT NULL DEFAULT 0,
            cache_write_tokens INTEGER NOT NULL DEFAULT 0,
            reasoning_tokens INTEGER NOT NULL DEFAULT 0,
            estimated_cost_usd REAL NOT NULL DEFAULT 0,
            actual_cost_usd REAL NOT NULL DEFAULT 0,
            cost_status TEXT NOT NULL DEFAULT 'unknown',
            cost_source TEXT NOT NULL DEFAULT 'none',
            first_seen REAL NOT NULL,
            last_seen REAL NOT NULL,
            PRIMARY KEY (session_id, model, billing_provider, billing_base_url, task)
        );

        CREATE TABLE messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL REFERENCES sessions(id),
            role TEXT NOT NULL,
            content TEXT,
            tool_call_id TEXT,
            tool_calls TEXT,
            tool_name TEXT,
            timestamp REAL NOT NULL,
            token_count INTEGER,
            finish_reason TEXT,
            reasoning TEXT,
            reasoning_details TEXT,
            codex_reasoning_items TEXT,
            effect_disposition TEXT
        );
        """
    )
    conn.commit()


class AuditCenterBackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self._orig_hermes_home = os.environ.get("HERMES_HOME")
        self._tmpdir = tempfile.TemporaryDirectory()
        self.profile_dir = Path(self._tmpdir.name) / "profile_alpha"
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        os.environ["HERMES_HOME"] = str(self.profile_dir)
        set_hermes_home_override(self.profile_dir)

    def tearDown(self) -> None:
        set_hermes_home_override(None)
        if self._orig_hermes_home is None:
            os.environ.pop("HERMES_HOME", None)
        else:
            os.environ["HERMES_HOME"] = self._orig_hermes_home
        self._tmpdir.cleanup()

    def _import_plugin_api(self, system_lang: "str | None" = "tr"):
        """Load a fresh copy of `plugin_api.py`.

        `system_lang` pins the detected system language (`system_language()`) so results do not depend on
        the machine running the tests; pass None to keep the real detector.
        """
        import importlib.util

        plugin_api_path = (
            PLUGIN_ROOT / "dashboard" / "plugin_api.py"
        )
        spec = importlib.util.spec_from_file_location("audit_center_plugin_api", plugin_api_path)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        if system_lang is not None:
            mod.system_language = lambda refresh=False: system_lang
        return mod

    def test_1_cost_and_token_aggregation_no_double_count_and_reasoning_separate(self) -> None:
        """Verify sessions + session_model_usage are not double-counted, residuals are reconciled,
        and reasoning_tokens are never added to output_tokens or total_tokens."""
        db_path = self.profile_dir / "state.db"
        now = 1762800000.0
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            _init_full_schema(conn)
            # Session S1: fully covered by session_model_usage (main + title_generation)
            # Note sessions row has main loop tokens (1000 in, 400 out, 200 cache_read, 50 cache_write, 300 reasoning)
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at, ended_at,
                    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_dedup",
                    "cli",
                    "claude-3-7-sonnet",
                    now - 3600,
                    now - 3000,
                    1000,
                    400,
                    200,
                    50,
                    300,
                    "openrouter",
                    "pay_per_token",
                    0.015,
                    0.018,
                    "actual",
                    "provider_generation_api",
                ),
            )
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_dedup",
                    "claude-3-7-sonnet",
                    "openrouter",
                    "https://openrouter.ai/api/v1",
                    "pay_per_token",
                    "main",
                    3,
                    1000,
                    400,
                    200,
                    50,
                    300,
                    0.015,
                    0.018,
                    "actual",
                    "provider_generation_api",
                    now - 3600,
                    now - 3100,
                ),
            )
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_dedup",
                    "gpt-4o-mini",
                    "openai",
                    "https://api.openai.com/v1",
                    "pay_per_token",
                    "title_generation",
                    1,
                    100,
                    20,
                    0,
                    0,
                    10,
                    0.002,
                    0.0,
                    "estimated",
                    "static_pricing",
                    now - 3050,
                    now - 3050,
                ),
            )

            # Session S2: has partial session_model_usage (500 in, 100 out) while sessions row has (800 in, 250 out, 40 reasoning)
            # -> residual of (300 in, 150 out, 40 reasoning) must be reconciled without double-counting the (500 in, 100 out)!
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at, ended_at,
                    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_residual",
                    "telegram",
                    "gpt-4o",
                    now - 1800,
                    now - 1200,
                    800,
                    250,
                    0,
                    0,
                    40,
                    "openai",
                    "pay_per_token",
                    0.010,
                    0.0,
                    "estimated",
                    "static_pricing",
                ),
            )
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_residual",
                    "gpt-4o",
                    "openai",
                    "https://api.openai.com/v1",
                    "pay_per_token",
                    "main",
                    2,
                    500,
                    100,
                    0,
                    0,
                    0,
                    0.006,
                    0.0,
                    "estimated",
                    "static_pricing",
                    now - 1800,
                    now - 1500,
                ),
            )
            conn.commit()

        api = self._import_plugin_api()
        snap = api.build_audit_snapshot(days=0)
        summary = snap["costs"]["summary"]

        # Expected input_tokens: 1000 (S1 main) + 100 (S1 title) + 500 (S2 main) + 300 (S2 residual) = 1900
        self.assertEqual(summary["input_tokens"], 1900)
        # Expected output_tokens: 400 (S1 main) + 20 (S1 title) + 100 (S2 main) + 150 (S2 residual) = 670
        self.assertEqual(summary["output_tokens"], 670)
        self.assertEqual(summary["cache_read_tokens"], 200)
        self.assertEqual(summary["cache_write_tokens"], 50)
        # Expected reasoning_tokens: 300 (S1 main) + 10 (S1 title) + 40 (S2 residual) = 350
        self.assertEqual(summary["reasoning_tokens"], 350)
        # CRITICAL: total_tokens MUST equal input + output + cache_read + cache_write (1900 + 670 + 200 + 50 = 2820),
        # and MUST NOT include reasoning_tokens (350)!
        self.assertEqual(
            summary["total_tokens"],
            summary["input_tokens"]
            + summary["output_tokens"]
            + summary["cache_read_tokens"]
            + summary["cache_write_tokens"],
        )
        self.assertEqual(summary["total_tokens"], 2820)

        # Check cost aggregation: actual = 0.018, estimated = 0.002 + 0.006 + 0.004 (residual) = 0.012
        self.assertAlmostEqual(summary["actual_cost_usd"], 0.018, places=6)
        self.assertAlmostEqual(summary["estimated_cost_usd"], 0.012, places=6)

        # Check reconciliation metadata
        recon = snap["costs"]["reconciliation"]
        self.assertGreaterEqual(recon["deduplicated_sessions_count"], 1)
        self.assertEqual(recon["sessions_with_residual_count"], 1)

    def test_2_unknown_cost_not_treated_as_zero_and_included_distinguished(self) -> None:
        """Verify that session_model_usage rows with NOT NULL DEFAULT 0 actual_cost_usd and
        cost_status='unknown' are classified as unknown (display_cost_usd=None), never as $0 actual."""
        db_path = self.profile_dir / "state.db"
        now = 1762800000.0
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            _init_full_schema(conn)
            # Session with unknown cost and default 0.0 in session_model_usage
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at,
                    input_tokens, output_tokens, reasoning_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_unknown",
                    "cli",
                    "custom-unpriced-local-model-xyz",
                    now - 500,
                    2500,
                    1200,
                    150,
                    "custom",
                    "unknown",
                    None,
                    None,
                    "unknown",
                    "none",
                ),
            )
            # Notice actual_cost_usd and estimated_cost_usd default to 0 in session_model_usage!
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_unknown",
                    "custom-unpriced-local-model-xyz",
                    "custom",
                    "http://localhost:8080/v1",
                    "unknown",
                    "main",
                    4,
                    2500,
                    1200,
                    150,
                    0.0,
                    0.0,
                    "unknown",
                    "none",
                    now - 500,
                    now - 400,
                ),
            )

            # Session with subscription_included
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at,
                    input_tokens, output_tokens, reasoning_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_included",
                    "cli",
                    "gpt-5.3-codex",
                    now - 300,
                    4000,
                    1000,
                    500,
                    "openai-codex",
                    "subscription_included",
                    0.0,
                    0.0,
                    "included",
                    "subscription",
                ),
            )
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_included",
                    "gpt-5.3-codex",
                    "openai-codex",
                    "",
                    "subscription_included",
                    "main",
                    2,
                    4000,
                    1000,
                    500,
                    0.0,
                    0.0,
                    "included",
                    "subscription",
                    now - 300,
                    now - 200,
                ),
            )
            conn.commit()

        api = self._import_plugin_api()
        snap = api.build_audit_snapshot(days=0)
        summary = snap["costs"]["summary"]

        self.assertEqual(summary["status_counts"]["unknown"], 1)
        self.assertEqual(summary["status_counts"]["included"], 1)
        self.assertEqual(summary["status_counts"]["actual"], 0)
        self.assertEqual(summary["status_counts"]["estimated"], 0)
        self.assertEqual(summary["unknown_tokens"], 3700)
        self.assertEqual(summary["included_tokens"], 5000)

        by_sess = {s["session_id"]: s for s in snap["costs"]["by_session"]}
        self.assertEqual(by_sess["sess_unknown"]["cost_status"], "unknown")
        self.assertIsNone(by_sess["sess_unknown"]["display_cost_usd"])
        self.assertTrue(by_sess["sess_unknown"]["has_unknown_slices"])

        self.assertEqual(by_sess["sess_included"]["cost_status"], "included")
        self.assertIsNone(by_sess["sess_included"]["display_cost_usd"])

    def test_3_approval_and_operation_classification_ignores_nested_text_and_redacts_raw_content(self) -> None:
        """Verify structured approval classification (smart, user, withdrawn) and verify that
        normal file/command output containing approval/error strings does NOT trigger false positives,
        and no raw content/args/paths are leaked."""
        db_path = self.profile_dir / "state.db"
        now = 1762800000.0
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            _init_full_schema(conn)
            conn.execute(
                """
                INSERT INTO sessions (id, source, model, started_at, input_tokens, output_tokens)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("sess_ops", "cli", "claude-3-7-sonnet", now - 1000, 500, 200),
            )

            # Assistant message with 4 tool calls (containing sensitive path & secret in arguments)
            tool_calls = [
                {
                    "id": "call_smart_1",
                    "type": "function",
                    "function": {
                        "name": "terminal",
                        "arguments": json.dumps({"command": "rm -rf /Users/alice/secret_folder && echo sk-proj-1234567890abcdefghijklmnop"}),
                    },
                },
                {
                    "id": "call_user_2",
                    "type": "function",
                    "function": {
                        "name": "terminal",
                        "arguments": json.dumps({"command": "chmod +x /Users/alice/deploy.sh"}),
                    },
                },
                {
                    "id": "call_withdrawn_3",
                    "type": "function",
                    "function": {
                        "name": "terminal",
                        "arguments": json.dumps({"command": "curl https://internal.example.com"}),
                    },
                },
                {
                    "id": "call_benign_read_4",
                    "type": "function",
                    "function": {
                        "name": "read_file",
                        "arguments": json.dumps({"path": "/Users/alice/.hermes/hermes-agent/tools/approval.py"}),
                    },
                },
            ]
            conn.execute(
                """
                INSERT INTO messages (session_id, role, content, tool_calls, timestamp)
                VALUES (?, 'assistant', ?, ?, ?)
                """,
                ("sess_ops", "Running commands with secret sk-ant-api03-secretvalue123456789", json.dumps(tool_calls), now - 950),
            )

            # 1. Smart approval terminal result
            conn.execute(
                """
                INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)
                VALUES (?, 'tool', ?, ?, ?, ?, ?)
                """,
                (
                    "sess_ops",
                    "call_smart_1",
                    "terminal",
                    json.dumps(
                        {
                            "output": "done /Users/alice/secret_folder",
                            "exit_code": 0,
                            "approval": "Command was flagged as potentially dangerous (recursive delete) and auto-approved by smart approval.",
                        }
                    ),
                    now - 940,
                    "reconciled",
                ),
            )

            # 2. User explicit approval terminal result
            conn.execute(
                """
                INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)
                VALUES (?, 'tool', ?, ?, ?, ?, ?)
                """,
                (
                    "sess_ops",
                    "call_user_2",
                    "terminal",
                    json.dumps(
                        {
                            "output": "mode changed",
                            "exit_code": 0,
                            "approval": "Command required approval (chmod +x) and was approved by the user.",
                        }
                    ),
                    now - 930,
                    "SideEffectCommitted",
                ),
            )

            # 3. Withdrawn approval terminal result
            conn.execute(
                """
                INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)
                VALUES (?, 'tool', ?, ?, ?, ?, ?)
                """,
                (
                    "sess_ops",
                    "call_withdrawn_3",
                    "terminal",
                    json.dumps(
                        {
                            "output": "",
                            "exit_code": -1,
                            "error": "BLOCKED: Command approval was withdrawn before execution completed.",
                        }
                    ),
                    now - 920,
                    "aborted",
                ),
            )

            # 4. Benign read_file whose file content mentions approval strings and BLOCKED errors inside nested text!
            # Must NOT be classified as an approval event or an error!
            conn.execute(
                """
                INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)
                VALUES (?, 'tool', ?, ?, ?, ?, ?)
                """,
                (
                    "sess_ops",
                    "call_benign_read_4",
                    "read_file",
                    json.dumps(
                        {
                            "content": (
                                "Command required approval and was approved by the user.\n"
                                "Command was flagged as dangerous and auto-approved by smart approval.\n"
                                "BLOCKED: Command approval was withdrawn.\n"
                                "error: something failed in documentation text"
                            ),
                            "lines_read": 4,
                        }
                    ),
                    now - 910,
                    "pure",
                ),
            )
            conn.commit()

        api = self._import_plugin_api()
        snap = api.build_audit_snapshot(days=0)
        ops = {op["tool_call_id"]: op for op in snap["operations"]["items"]}

        self.assertEqual(len(ops), 4)

        # Verify smart approval classification
        self.assertEqual(ops["call_smart_1"]["approval_kind"], "smart_auto")
        self.assertEqual(ops["call_smart_1"]["approval_decision"], "approved")
        self.assertEqual(ops["call_smart_1"]["outcome"], "result_returned")

        # Verify explicit user approval classification
        self.assertEqual(ops["call_user_2"]["approval_kind"], "user_explicit")
        self.assertEqual(ops["call_user_2"]["approval_decision"], "approved")
        self.assertEqual(ops["call_user_2"]["outcome"], "result_returned")

        # Verify withdrawn approval classification
        self.assertEqual(ops["call_withdrawn_3"]["approval_kind"], "withdrawn")
        self.assertEqual(ops["call_withdrawn_3"]["approval_decision"], "blocked_withdrawn")
        self.assertEqual(ops["call_withdrawn_3"]["outcome"], "blocked")

        # Verify benign read_file did NOT false-positive on nested text!
        self.assertEqual(ops["call_benign_read_4"]["approval_kind"], "none_recorded")
        self.assertEqual(ops["call_benign_read_4"]["approval_decision"], "not_applicable")
        self.assertEqual(ops["call_benign_read_4"]["outcome"], "result_returned")
        self.assertFalse(ops["call_benign_read_4"]["has_structured_error"])

        # Approvals summary must have exactly 3 approval events (not 4)
        app_summary = snap["approvals"]["summary"]
        self.assertEqual(app_summary["smart_auto_count"], 1)
        self.assertEqual(app_summary["user_explicit_count"], 1)
        self.assertEqual(app_summary["withdrawn_count"], 1)
        self.assertEqual(app_summary["total_approval_events"], 3)

        # Ensure raw arguments, paths, and secrets NEVER appear anywhere in serialized snapshot
        serialized = json.dumps(snap, ensure_ascii=False)
        self.assertNotIn("secret_folder", serialized)
        self.assertNotIn("sk-proj-", serialized)
        self.assertNotIn("sk-ant-", serialized)
        self.assertNotIn("deploy.sh", serialized)
        self.assertNotIn("tools/approval.py", serialized)

    def test_4_missing_db_and_missing_session_model_usage_table_handled_gracefully(self) -> None:
        """Verify missing state.db and older state.db without session_model_usage do not crash."""
        api = self._import_plugin_api()

        # Case A: state.db does not exist at all
        snap_missing = api.build_audit_snapshot(days=30)
        self.assertFalse(snap_missing["meta"]["db_exists"])
        self.assertEqual(snap_missing["costs"]["summary"]["total_sessions"], 0)
        self.assertEqual(snap_missing["operations"]["total_count"], 0)

        # Case B: state.db exists with older schema (no session_model_usage table)
        db_path = self.profile_dir / "state.db"
        now = 1762800000.0
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            conn.executescript(
                """
                CREATE TABLE sessions (
                    id TEXT PRIMARY KEY,
                    source TEXT NOT NULL,
                    model TEXT,
                    started_at REAL NOT NULL,
                    ended_at REAL,
                    input_tokens INTEGER DEFAULT 0,
                    output_tokens INTEGER DEFAULT 0,
                    cache_read_tokens INTEGER DEFAULT 0,
                    cache_write_tokens INTEGER DEFAULT 0,
                    reasoning_tokens INTEGER DEFAULT 0,
                    billing_provider TEXT,
                    billing_mode TEXT,
                    estimated_cost_usd REAL,
                    actual_cost_usd REAL,
                    cost_status TEXT,
                    cost_source TEXT
                );
                INSERT INTO sessions (
                    id, source, model, started_at, input_tokens, output_tokens, reasoning_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (
                    'legacy_sess_1', 'cli', 'gpt-4o', 1762800000.0, 600, 150, 25,
                    'openai', 'pay_per_token', 0.005, 0.0, 'estimated', 'static_pricing'
                );
                """
            )
            conn.commit()

        snap_legacy = api.build_audit_snapshot(days=0)
        self.assertTrue(snap_legacy["meta"]["db_exists"])
        self.assertFalse(snap_legacy["meta"]["has_session_model_usage_table"])
        self.assertEqual(snap_legacy["costs"]["summary"]["total_sessions"], 1)
        self.assertEqual(snap_legacy["costs"]["summary"]["input_tokens"], 600)
        self.assertEqual(snap_legacy["costs"]["summary"]["output_tokens"], 150)
        self.assertEqual(snap_legacy["costs"]["summary"]["reasoning_tokens"], 25)
        self.assertEqual(snap_legacy["costs"]["summary"]["total_tokens"], 750)

    def test_5_filters_and_profile_isolation(self) -> None:
        """Verify filters (days, source, model, tool_name, cost_status, outcome) and strict profile isolation."""
        import time

        now = time.time()
        db_alpha = self.profile_dir / "state.db"
        with contextlib.closing(sqlite3.connect(db_alpha)) as conn:
            _init_full_schema(conn)
            # Recent session (1 day ago)
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at, input_tokens, output_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                ("alpha_recent", "cli", "gpt-4o", now - 86400, 100, 50, "openai", "pay_per_token", 0.01, 0.0, "estimated", "static_pricing"),
            )
            # Old session (40 days ago)
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at, input_tokens, output_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                ("alpha_old", "telegram", "claude-3-7-sonnet", now - 40 * 86400, 900, 300, "anthropic", "pay_per_token", 0.0, 0.05, "actual", "provider_cost_api"),
            )
            conn.execute(
                """
                INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)
                VALUES (?, 'tool', 'tc_1', 'web_search', '{"results": []}', ?, 'pure')
                """,
                ("alpha_recent", now - 86300),
            )
            conn.execute(
                """
                INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)
                VALUES (?, 'tool', 'tc_2', 'terminal', '{"error": "command failed", "exit_code": 2}', ?, 'reconciled')
                """,
                ("alpha_old", now - 40 * 86400 + 10),
            )
            conn.commit()

        api = self._import_plugin_api()

        # Filter by days=7 -> only alpha_recent
        snap_7d = api.build_audit_snapshot(days=7)
        self.assertEqual(snap_7d["costs"]["summary"]["total_sessions"], 1)
        self.assertEqual(snap_7d["costs"]["by_session"][0]["session_id"], "alpha_recent")

        # Filter by source='telegram' with days=0 -> only alpha_old
        snap_tg = api.build_audit_snapshot(days=0, source="telegram")
        self.assertEqual(snap_tg["costs"]["summary"]["total_sessions"], 1)
        self.assertEqual(snap_tg["costs"]["by_session"][0]["session_id"], "alpha_old")

        # Filter by cost_status='actual' with days=0 -> only alpha_old
        snap_actual = api.build_audit_snapshot(days=0, cost_status="actual")
        self.assertEqual(len(snap_actual["costs"]["by_session"]), 1)
        self.assertEqual(snap_actual["costs"]["by_session"][0]["session_id"], "alpha_old")

        # Filter operations by tool_name='terminal' and outcome='error_reported'
        snap_term = api.build_audit_snapshot(days=0, tool_name="terminal", outcome="error_reported")
        self.assertEqual(len(snap_term["operations"]["items"]), 1)
        self.assertEqual(snap_term["operations"]["items"][0]["tool_name"], "terminal")
        self.assertEqual(snap_term["operations"]["items"][0]["exit_code"], 2)

        # Now switch to a second profile directory and verify zero cross-profile state bleed
        profile_beta = Path(self._tmpdir.name) / "profile_beta"
        profile_beta.mkdir(parents=True, exist_ok=True)
        (profile_beta / "config.yaml").write_text(
            "approvals:\n  mode: manual\nsecurity:\n  redact_pii: true\n",
            encoding="utf-8",
        )
        os.environ["HERMES_HOME"] = str(profile_beta)
        set_hermes_home_override(profile_beta)

        snap_beta = api.build_audit_snapshot(days=0)
        self.assertFalse(snap_beta["meta"]["db_exists"])
        self.assertEqual(snap_beta["costs"]["summary"]["total_sessions"], 0)
        self.assertEqual(snap_beta["approvals"]["policy_snapshot"]["approval_mode"], "manual")
        self.assertTrue(snap_beta["approvals"]["policy_snapshot"]["redact_pii_logs"])

    def test_6_export_allowlist_and_csv_formula_injection_protection(self) -> None:
        """Verify JSON and CSV exports enforce strict column allowlists, strip any accidental
        secrets/emails/paths, and neutralize spreadsheet formula triggers (=, +, -, @, tab, CR)."""
        db_path = self.profile_dir / "state.db"
        now = 1762800000.0
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            _init_full_schema(conn)
            # Inject formula triggers and sensitive strings into metadata columns (model, source, tool_name)
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at, input_tokens, output_tokens,
                    billing_provider, billing_mode, cost_status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_export_test",
                    "=CMD|' /C calc'!A0",
                    "+model-attack user@example.com /Users/alice/secret",
                    now - 100,
                    120,
                    80,
                    "@provider_attack",
                    "-mode_attack",
                    "unknown",
                ),
            )
            conn.execute(
                """
                INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)
                VALUES (?, 'tool', 'call_csv_1', ?, ?, ?, ?)
                """,
                (
                    "sess_export_test",
                    "  =HYPERLINK(\"http://evil.tld\")",
                    json.dumps({"output": "raw output should never appear", "exit_code": 0}),
                    now - 90,
                    "\t+disposition",
                ),
            )
            conn.commit()

        api = self._import_plugin_api()

        # Direct unit test of sanitize_csv_cell
        for dangerous in [
            "=SUM(A1:A2)",
            "+1+1",
            "-2+3",
            "@SUM(1,2)",
            "\t=cmd",
            "\r=cmd",
            "   =SUM(A1)",
            " \t @attack",
        ]:
            sanitized = api.sanitize_csv_cell(dangerous)
            self.assertTrue(
                sanitized.startswith("'"),
                f"Expected leading single quote for {dangerous!r}, got {sanitized!r}",
            )

        # Verify JSON export
        json_export = api.build_export_payload(export_format="json", section="all", days=0)
        self.assertEqual(json_export["format"], "json")
        json_str = json_export["content"]
        parsed_json = json.loads(json_str)
        self.assertIn("coverage_and_limitations", parsed_json)
        self.assertIn("costs", parsed_json)
        self.assertIn("operations", parsed_json)
        self.assertIn("approvals", parsed_json)
        self.assertNotIn("raw output should never appear", json_str)
        self.assertNotIn("user@example.com", json_str)
        self.assertNotIn("/Users/alice", json_str)

        # Verify CSV export for costs and operations
        csv_costs = api.build_export_payload(export_format="csv", section="costs", days=0)
        self.assertEqual(csv_costs["format"], "csv")
        rows_costs = list(csv.reader(io.StringIO(csv_costs["content"])))
        self.assertGreaterEqual(len(rows_costs), 2)
        header_costs = rows_costs[0]
        # Verify strict allowlisted columns
        for forbidden_col in ("system_prompt", "content", "arguments", "title", "user_id", "billing_base_url"):
            self.assertNotIn(forbidden_col, header_costs)
        # Check formula neutralization in data row
        data_row = dict(zip(header_costs, rows_costs[1]))
        self.assertTrue(data_row["source"].startswith("'"))
        self.assertTrue(data_row["model"].startswith("'"))
        self.assertTrue(data_row["billing_provider"].startswith("'"))
        self.assertNotIn("user@example.com", csv_costs["content"])
        self.assertNotIn("/Users/alice", csv_costs["content"])

        csv_ops = api.build_export_payload(export_format="csv", section="operations", days=0)
        rows_ops = list(csv.reader(io.StringIO(csv_ops["content"])))
        self.assertGreaterEqual(len(rows_ops), 2)
        data_op = dict(zip(rows_ops[0], rows_ops[1]))
        self.assertTrue(data_op["tool_name"].startswith("'"))
        self.assertTrue(data_op["effect_disposition"].startswith("'"))

    def test_7_fastapi_router_endpoints(self) -> None:
        """Verify FastAPI APIRouter HTTP endpoints (/snapshot, /costs, /operations, /approvals, /export)."""
        try:
            from fastapi import FastAPI
            from fastapi.testclient import TestClient
        except ImportError:
            self.skipTest("FastAPI TestClient not available in this interpreter")

        api = self._import_plugin_api()
        app = FastAPI()
        app.include_router(api.router, prefix="/api/plugins/audit-center")
        client = TestClient(app)

        for path in (
            "/api/plugins/audit-center/snapshot?days=30",
            "/api/plugins/audit-center/costs?days=30",
            "/api/plugins/audit-center/operations?days=30",
            "/api/plugins/audit-center/approvals?days=30",
            "/api/plugins/audit-center/export?format=json&section=all&days=30",
            "/api/plugins/audit-center/export?format=csv&section=costs&days=30",
        ):
            resp = client.get(path)
            self.assertEqual(resp.status_code, 200, f"Unexpected status on {path}: {resp.text}")

    def test_8_blocker2_mixed_session_billing_mode_and_cost_conflict_preservation(self) -> None:
        """Regression test for Blocker 2:
        - Per-model usage rows with blank billing_mode/provider must NEVER inherit a later session-level
          subscription_included flag or session provider.
        - _classify_cost_slice must honor actual and estimated costs before subscription hints, preserving
          recorded estimates and flagging conflicts rather than zeroing nonzero costs.
        - Subscription-included rows must have display_cost_usd=None (not 0.0 invoice-confirmed free).
        - Residual math must compare raw vs raw costs consistently with no phantom residual."""
        db_path = self.profile_dir / "state.db"
        now = 1762800000.0
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            _init_full_schema(conn)
            # Session whose latest billing_mode is subscription_included, but had earlier paid estimated
            # usage ($0.72155025) and auxiliary unknown zero-cost rows.
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at, ended_at,
                    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_mixed_sub",
                    "local",
                    "gpt-6-luna",
                    now - 3600,
                    now - 1800,
                    162909,
                    50912,
                    0,
                    0,
                    0,
                    "anthropic",
                    "subscription_included",
                    0.72155025,
                    None,
                    "included",
                    "none",
                ),
            )
            # 1) Earlier paid model row with blank billing_mode -> must stay estimated ($0.72155025) and mode 'unknown'
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_mixed_sub",
                    "claude-opus-5-5",
                    "anthropic",
                    "",
                    "",
                    "main",
                    26,
                    65,
                    12651,
                    0,
                    0,
                    0,
                    0.72155025,
                    0.0,
                    "estimated",
                    "official_docs_snapshot",
                    now - 3500,
                    now - 2500,
                ),
            )
            # 2) Later subscription model row -> included, display_cost_usd=None
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_mixed_sub",
                    "gpt-6-luna",
                    "openai-codex",
                    "",
                    "subscription_included",
                    "main",
                    58,
                    162844,
                    38261,
                    0,
                    0,
                    0,
                    0.0,
                    0.0,
                    "included",
                    "none",
                    now - 2400,
                    now - 1900,
                ),
            )
            # 3) Auxiliary row with blank billing_mode, blank provider, blank cost_status, and 0.0 default costs
            # -> must stay unknown (never inherit subscription_included or anthropic from session!)
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_mixed_sub",
                    "gpt-6-luna",
                    "",
                    "",
                    "",
                    "approval",
                    19,
                    9954,
                    133,
                    0,
                    0,
                    0,
                    0.0,
                    0.0,
                    "",
                    "",
                    now - 2300,
                    now - 1850,
                ),
            )
            # 4) Conflicting row: has billing_mode='subscription_included' AND estimated_cost_usd=2.582238
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_mixed_sub",
                    "claude-fable-5-2",
                    "anthropic",
                    "",
                    "subscription_included",
                    "background_review",
                    17,
                    38,
                    21895,
                    0,
                    0,
                    0,
                    2.582238,
                    0.0,
                    "estimated",
                    "provider_models_api",
                    now - 2200,
                    now - 1820,
                ),
            )
            # 5) Conflicting actual row: has billing_mode='subscription_included', actual_cost_usd=0.45, estimated_cost_usd=0.40
            conn.execute(
                """
                INSERT INTO session_model_usage (
                    session_id, model, billing_provider, billing_base_url, billing_mode, task,
                    api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
                    estimated_cost_usd, actual_cost_usd, cost_status, cost_source, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "sess_mixed_sub",
                    "claude-3-7-sonnet",
                    "openrouter",
                    "",
                    "subscription_included",
                    "title_generation",
                    1,
                    100,
                    50,
                    0,
                    0,
                    0,
                    0.40,
                    0.45,
                    "actual",
                    "provider_generation_api",
                    now - 2100,
                    now - 1810,
                ),
            )
            conn.commit()

        api = self._import_plugin_api()
        snap = api.build_audit_snapshot(days=0)
        summary = snap["costs"]["summary"]

        # Must have 1 actual, 2 estimated, 1 included, 1 unknown slice (and 0 phantom residuals!)
        self.assertEqual(snap["costs"]["reconciliation"]["sessions_with_residual_count"], 0)
        self.assertEqual(summary["status_counts"]["actual"], 1)
        self.assertEqual(summary["status_counts"]["estimated"], 2)
        self.assertEqual(summary["status_counts"]["included"], 1)
        self.assertEqual(summary["status_counts"]["unknown"], 1)

        # Actual cost = 0.45; estimated cost from estimated slices = 0.72155025 + 2.582238 = 3.30378825
        self.assertAlmostEqual(summary["actual_cost_usd"], 0.45, places=6)
        self.assertAlmostEqual(summary["estimated_cost_usd"], 3.30378825, places=6)

        by_model = {(m["model"], m["billing_provider"]): m for m in snap["costs"]["by_model"]}
        # claude-opus-5-5 stayed estimated, not included
        self.assertEqual(by_model[("claude-opus-5-5", "anthropic")]["cost_status"], "estimated")
        self.assertAlmostEqual(
            by_model[("claude-opus-5-5", "anthropic")]["estimated_cost_usd"], 0.72155025, places=6
        )
        # claude-fable-5-2 preserved its estimate despite subscription_included billing_mode and flagged conflict
        self.assertEqual(by_model[("claude-fable-5-2", "anthropic")]["cost_status"], "estimated")
        self.assertAlmostEqual(
            by_model[("claude-fable-5-2", "anthropic")]["estimated_cost_usd"], 2.582238, places=6
        )
        self.assertGreaterEqual(by_model[("claude-fable-5-2", "anthropic")].get("conflict_slice_count", 0), 1)
        # claude-3-7-sonnet preserved both actual (0.45) and raw estimated (0.40)
        self.assertEqual(by_model[("claude-3-7-sonnet", "openrouter")]["cost_status"], "actual")
        self.assertAlmostEqual(by_model[("claude-3-7-sonnet", "openrouter")]["actual_cost_usd"], 0.45, places=6)
        self.assertAlmostEqual(by_model[("claude-3-7-sonnet", "openrouter")]["estimated_cost_usd"], 0.40, places=6)
        # Auxiliary approval row kept unknown provider and unknown cost status
        self.assertEqual(by_model[("gpt-6-luna", "unknown")]["cost_status"], "unknown")
        self.assertEqual(by_model[("gpt-6-luna", "unknown")]["unknown_slice_count"], 1)

    def test_9_blocker3_no_stub_router_config_failure_unavailable_and_sanitizer_fail_closed(self) -> None:
        """Regression test for Blocker 3:
        - No _StubRouter in shipping plugin_api.py.
        - Config read failure reports policy_snapshot as unavailable (no fake secure defaults).
        - _sanitize_metadata_str calls redact_sensitive_text with force=True, redact_url_credentials=True
          and fails closed to '[REDACTED]' when redactor is missing or raises."""
        import unittest.mock as mock
        import agent.redact as redact_mod

        api = self._import_plugin_api()

        # 1. _StubRouter must not exist in shipping module
        self.assertFalse(hasattr(api, "_StubRouter"), "_StubRouter stub must not exist in production code")

        # 2. Config read failure must report unavailable, not fake 'manual'/'ask'/True defaults
        with mock.patch.object(api, "load_config_readonly", side_effect=RuntimeError("disk config error")):
            policy = api._build_policy_snapshot()
            self.assertFalse(policy.get("available", True))
            self.assertEqual(policy.get("status"), "unavailable")
            self.assertEqual(policy.get("approval_mode"), "unavailable")
            self.assertIsNone(policy.get("tirith_enabled"))
            self.assertIsNone(policy.get("smart_approval_enabled"))

        # 3. Even when global redaction is disabled (_REDACT_ENABLED = False), _sanitize_metadata_str
        # must redact secrets and URL credentials via force=True, redact_url_credentials=True
        synth_secret = "sk-proj-SYNTHETIC1234567890abcdefghijklmnop"  # gitleaks:allow (synthetic test fixture, not a real key)
        synth_url = "https:// synthuser:synthpass987@example.com/callback?access_token=synthtoken_abcdef1234567890".replace(" ", "")
        with mock.patch.object(redact_mod, "_REDACT_ENABLED", False):
            cleaned_secret = api._sanitize_metadata_str(f"model-{synth_secret}")
            self.assertNotIn(synth_secret, cleaned_secret)
            cleaned_url = api._sanitize_metadata_str(synth_url)
            self.assertNotIn("synthpass987", cleaned_url)
            self.assertNotIn("synthtoken_abcdef1234567890", cleaned_url)

        # 4. When redact_sensitive_text raises or is missing, _sanitize_metadata_str must fail closed to '[REDACTED]'
        with mock.patch.object(api, "redact_sensitive_text", side_effect=RuntimeError("sanitizer crash")):
            self.assertEqual(api._sanitize_metadata_str("untrusted-metadata-value"), "[REDACTED]")
        with mock.patch.object(api, "redact_sensitive_text", None):
            self.assertEqual(api._sanitize_metadata_str("untrusted-metadata-value"), "[REDACTED]")

    def test_10_blocker4_resolve_profile_db_path_no_undefined_helper(self) -> None:
        """Regression test for Blocker 4:
        _resolve_profile_db_path must not reference undefined get_active_profile_name."""
        api = self._import_plugin_api()
        code_names = api._resolve_profile_db_path.__code__.co_names
        self.assertNotIn(
            "get_active_profile_name",
            code_names,
            "_resolve_profile_db_path must not call undefined get_active_profile_name",
        )
        db_path, prof_name = api._resolve_profile_db_path()
        self.assertEqual(db_path, self.profile_dir / "state.db")
        self.assertEqual(prof_name, "profile_alpha")

    # ── Language (`lang`) ─────────────────────────────────────────────────────────────────

    def _seed_ascii_fixture(self) -> None:
        """One session + one tool call, all ASCII, so any Turkish letter in output comes from the backend."""
        db_path = self.profile_dir / "state.db"
        now = 1762800000.0
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            _init_full_schema(conn)
            conn.execute(
                """
                INSERT INTO sessions (
                    id, source, model, started_at, input_tokens, output_tokens,
                    billing_provider, billing_mode, estimated_cost_usd, actual_cost_usd, cost_status, cost_source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                ("sess_lang", "cli", "gpt-4o", now - 100, 100, 50, "openai", "pay_per_token", 0.01, 0.0, "estimated", "static_pricing"),
            )
            conn.execute(
                """
                INSERT INTO messages (session_id, role, tool_call_id, tool_name, content, timestamp, effect_disposition)
                VALUES (?, 'tool', 'call_lang_1', 'terminal', ?, ?, 'reconciled')
                """,
                ("sess_lang", json.dumps({"output": "ok", "exit_code": 0}), now - 90),
            )
            conn.commit()

    def test_11_default_language_on_a_turkish_system_keeps_legacy_turkish_text(self) -> None:
        """System language tr: without `lang` the legacy `*_tr` fields carry the same Turkish text as before."""
        self._seed_ascii_fixture()
        api = self._import_plugin_api(system_lang="tr")
        snap = api.build_audit_snapshot(days=0)

        self.assertEqual(snap["meta"]["lang"], "tr")
        self.assertEqual(snap["meta"]["system_lang"], "tr")
        self.assertEqual(snap["meta"]["time_semantics_notice_tr"], api.TIME_SEMANTICS_NOTICE_TR)
        self.assertEqual(snap["meta"]["time_semantics_notice"], api.TIME_SEMANTICS_NOTICE_TR)
        self.assertEqual(snap["operations"]["side_effect_notice_tr"], api.SIDE_EFFECT_NOTICE_TR)
        self.assertEqual(snap["operations"]["items"][0]["verification_notice_tr"], api.SIDE_EFFECT_NOTICE_TR)
        gaps = snap["approvals"]["evidence_gaps"]
        self.assertEqual(
            sorted(gaps), ["actor_identity", "config_change_history", "rbac_model", "standalone_approval_log"]
        )
        self.assertEqual(gaps["actor_identity"]["status_tr"], "Mevcut değil")
        self.assertTrue(gaps["rbac_model"]["detail_tr"].startswith("Hermes tek kullanıcılı"))

        with unittest.mock.patch.object(api, "load_config_readonly", side_effect=RuntimeError("x")):
            self.assertEqual(api._build_policy_snapshot()["status_tr"], "Mevcut değil (Yapılandırma okunamadı)")

        json_export = api.build_export_payload(export_format="json", section="all", days=0)
        coverage = json.loads(json_export["content"])["coverage_and_limitations"]
        self.assertEqual(coverage["lang"], "tr")
        self.assertTrue(coverage["cost_provenance_note_tr"].startswith("actual_cost_usd sağlayıcı"))
        self.assertTrue(coverage["pdf_export_status_tr"].startswith("PDF dışa aktarma"))
        # Explicit `lang=tr` (and unrecognised values, which fall back to the system language) give exactly
        # the default output.
        def without_clock(doc):
            doc = json.loads(json.dumps(doc))
            doc["meta"].pop("generated_at", None)
            return doc

        for lang in ("tr", "tr-TR", "fr", ""):
            self.assertEqual(without_clock(api.build_audit_snapshot(days=0, lang=lang)), without_clock(snap), lang)

    def test_12_lang_en_reports_are_english_and_keys_stay_stable(self) -> None:
        """`lang=en` produces English text, drops the Turkish aliases and keeps every machine key."""
        import re

        self._seed_ascii_fixture()
        api = self._import_plugin_api()
        turkish = re.compile("[ğüşıöçİĞÜŞÖÇ]")

        snap_tr = api.build_audit_snapshot(days=0, lang="tr")
        snap_en = api.build_audit_snapshot(days=0, lang="en")
        self.assertEqual(snap_en["meta"]["lang"], "en")
        self.assertTrue(snap_en["meta"]["time_semantics_notice"].startswith("The date range filter"))
        self.assertNotIn("time_semantics_notice_tr", snap_en["meta"])
        self.assertNotIn("verification_notice_tr", snap_en["operations"]["items"][0])
        self.assertEqual(snap_en["approvals"]["evidence_gaps"]["actor_identity"]["status_text"], "Unavailable")
        self.assertIsNone(turkish.search(json.dumps(snap_en, ensure_ascii=False)))
        # Enum values and data are identical across languages.
        self.assertEqual(snap_en["costs"]["by_session"], snap_tr["costs"]["by_session"])
        self.assertEqual(snap_en["operations"]["items"][0]["outcome"], "result_returned")
        self.assertEqual(snap_en["costs"]["by_session"][0]["cost_status"], "estimated")

        json_en = api.build_export_payload(export_format="json", section="all", days=0, lang="en")
        self.assertIsNone(turkish.search(json_en["content"]), json_en["content"][:400])
        coverage = json.loads(json_en["content"])["coverage_and_limitations"]
        self.assertEqual(coverage["lang"], "en")
        self.assertTrue(coverage["cost_provenance_note"].startswith("actual_cost_usd is the provider-reported"))
        self.assertEqual(
            coverage["pdf_export_status"], "PDF export is not available in v1 (only JSON and CSV are supported)."
        )
        self.assertNotIn("cost_provenance_note_tr", coverage)

        # CSV headers are machine column keys: identical in every language.
        for section in ("all", "costs", "operations", "approvals"):
            csv_tr = api.build_export_payload(export_format="csv", section=section, days=0, lang="tr")
            csv_en = api.build_export_payload(export_format="csv", section=section, days=0, lang="en")
            header_tr = next(csv.reader(io.StringIO(csv_tr["content"])), [])
            header_en = next(csv.reader(io.StringIO(csv_en["content"])), [])
            self.assertEqual(header_tr, header_en, section)
            self.assertEqual(csv_tr["content"], csv_en["content"], section)
            self.assertIsNone(turkish.search(csv_en["content"]))
        self.assertEqual(next(csv.reader(io.StringIO(csv_tr["content"])))[0], "operation_id")

    def test_13_routes_accept_lang_and_localize_error_details(self) -> None:
        """Routes take `?lang=`; an unreadable state.db gives HTTP 503 with a localized detail.

        The system language is pinned to Turkish, so requests without `lang` answer in Turkish.
        """
        try:
            from fastapi import FastAPI
            from fastapi.testclient import TestClient
        except ImportError:
            self.skipTest("FastAPI TestClient not available in this interpreter")

        self._seed_ascii_fixture()
        api = self._import_plugin_api()
        app = FastAPI()
        app.include_router(api.router, prefix="/api/plugins/audit-center")
        client = TestClient(app)
        base = "/api/plugins/audit-center"

        resp = client.get(f"{base}/snapshot?days=0&lang=en")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["meta"]["lang"], "en")
        resp = client.get(f"{base}/snapshot?days=0")
        self.assertEqual(resp.json()["meta"]["time_semantics_notice_tr"], api.TIME_SEMANTICS_NOTICE_TR)
        resp = client.get(f"{base}/export?format=json&section=all&days=0&lang=en")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(json.loads(resp.json()["content"])["coverage_and_limitations"]["lang"], "en")

        # Corrupt the database: every route answers 503 with a localized detail.
        (self.profile_dir / "state.db").write_bytes(b"this is not an sqlite database" * 64)
        for route in ("snapshot", "costs", "operations", "approvals", "export"):
            resp_en = client.get(f"{base}/{route}?days=0&lang=en")
            self.assertEqual(resp_en.status_code, 503, route)
            self.assertEqual(resp_en.json()["detail"], api._TEXTS["en"]["error_db_unreadable"])
            resp_tr = client.get(f"{base}/{route}?days=0")
            self.assertEqual(resp_tr.status_code, 503, route)
            self.assertEqual(
                resp_tr.json()["detail"],
                "Denetim verileri okunamadı: state.db salt-okunur modda açılamadı veya sorgulanamadı.",
            )

    def test_14_text_catalogs_have_matching_keys(self) -> None:
        """Every generated-text key exists in both languages; normalize_lang maps inputs to tr|en.

        A missing or unrecognised value resolves to the system language.
        """
        for system in ("tr", "en"):
            api = self._import_plugin_api(system_lang=system)
            self.assertEqual(set(api._TEXTS["tr"]), set(api._TEXTS["en"]))
            for lang, expected in (
                (None, system), ("", system), ("tr", "tr"), ("tr-TR", "tr"), ("en", "en"),
                ("EN", "en"), ("en_US", "en"), ("de", system), (123, system),
            ):
                self.assertEqual(api.normalize_lang(lang), expected, (system, lang))

    def test_15_default_language_on_an_english_system_is_english(self) -> None:
        """System language en: a request without `lang` gets English text and no `*_tr` keys."""
        try:
            from fastapi import FastAPI
            from fastapi.testclient import TestClient
        except ImportError:
            self.skipTest("FastAPI TestClient not available in this interpreter")
        import re

        self._seed_ascii_fixture()
        api = self._import_plugin_api(system_lang="en")
        turkish = re.compile("[ğüşıöçİĞÜŞÖÇ]")

        snap = api.build_audit_snapshot(days=0)
        self.assertEqual(snap["meta"]["lang"], "en")
        self.assertEqual(snap["meta"]["system_lang"], "en")
        self.assertTrue(snap["meta"]["time_semantics_notice"].startswith("The date range filter"))
        self.assertNotIn("time_semantics_notice_tr", snap["meta"])
        self.assertNotIn("side_effect_notice_tr", snap["operations"])
        self.assertNotIn("status_tr", snap["approvals"]["evidence_gaps"]["actor_identity"])
        self.assertIsNone(turkish.search(json.dumps(snap, ensure_ascii=False)))
        coverage = json.loads(api.build_export_payload(export_format="json", days=0)["content"])[
            "coverage_and_limitations"
        ]
        self.assertEqual(coverage["lang"], "en")
        self.assertNotIn("cost_provenance_note_tr", coverage)

        # Explicit `lang=tr` still gives Turkish (with the legacy keys); system_lang still reports en.
        snap_tr = api.build_audit_snapshot(days=0, lang="tr")
        self.assertEqual(snap_tr["meta"]["lang"], "tr")
        self.assertEqual(snap_tr["meta"]["system_lang"], "en")
        self.assertEqual(snap_tr["meta"]["time_semantics_notice_tr"], api.TIME_SEMANTICS_NOTICE_TR)

        # CSV for a given lang is byte-identical whichever way the lang was chosen.
        for section in ("all", "costs", "operations", "approvals"):
            implicit = api.build_export_payload(export_format="csv", section=section, days=0)["content"]
            explicit = api.build_export_payload(export_format="csv", section=section, days=0, lang="en")["content"]
            self.assertEqual(implicit, explicit, section)

        app = FastAPI()
        app.include_router(api.router, prefix="/api/plugins/audit-center")
        client = TestClient(app)
        base = "/api/plugins/audit-center"
        resp = client.get(f"{base}/snapshot?days=0")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["meta"]["lang"], "en")
        self.assertEqual(resp.json()["meta"]["system_lang"], "en")
        resp = client.get(f"{base}/locale")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"system_language": "en"})

        (self.profile_dir / "state.db").write_bytes(b"this is not an sqlite database" * 64)
        resp = client.get(f"{base}/snapshot?days=0")
        self.assertEqual(resp.status_code, 503)
        self.assertEqual(resp.json()["detail"], api._TEXTS["en"]["error_db_unreadable"])

    def test_16_detect_system_language_sources_and_order(self) -> None:
        """macOS AppleLanguages → AppleLocale → LC_ALL/LC_MESSAGES/LANG (no C/POSIX) → locale.getlocale()."""
        import subprocess

        api = self._import_plugin_api(system_lang=None)
        no_locale = lambda: (None, None)  # noqa: E731

        def runner_for(outputs):
            calls = []

            def runner(args, timeout):
                calls.append((tuple(args), timeout))
                value = outputs.get(args[-1])
                if isinstance(value, BaseException):
                    raise value
                if value is None:
                    raise subprocess.CalledProcessError(1, args)
                return value

            return runner, calls

        def detect(outputs, environ=None, getlocale=no_locale, platform="darwin"):
            runner, calls = runner_for(outputs)
            lang = api.detect_system_language(
                runner=runner, environ=environ or {}, getlocale=getlocale, platform=platform
            )
            return lang, calls

        # First AppleLanguages entry wins (quoted and unquoted plist output).
        lang, calls = detect({"AppleLanguages": '(\n    "tr-TR",\n    "en-US"\n)\n', "AppleLocale": "en_US"})
        self.assertEqual(lang, "tr")
        self.assertEqual(calls, [(("defaults", "read", "-g", "AppleLanguages"), 2)])
        self.assertEqual(detect({"AppleLanguages": '(\n    "en-TR",\n    "tr-TR"\n)'})[0], "en")
        self.assertEqual(detect({"AppleLanguages": "(\n    tr,\n    en\n)"})[0], "tr")
        self.assertEqual(detect({"AppleLanguages": '(\n    "de-DE"\n)'})[0], "en")
        # Missing/empty AppleLanguages → AppleLocale.
        self.assertEqual(detect({"AppleLocale": "tr_TR\n"})[0], "tr")
        self.assertEqual(detect({"AppleLanguages": "(\n)\n", "AppleLocale": "tr_TR"})[0], "tr")
        self.assertEqual(detect({"AppleLocale": "en_TR"})[0], "en")
        # `defaults` failing, timing out or missing → environment variables, skipping C/POSIX values.
        failures = {
            "AppleLanguages": subprocess.TimeoutExpired(["defaults"], 2),
            "AppleLocale": FileNotFoundError("defaults"),
        }
        self.assertEqual(detect(failures, environ={"LANG": "tr_TR.UTF-8"})[0], "tr")
        self.assertEqual(
            detect(failures, environ={"LC_ALL": "C", "LC_MESSAGES": "POSIX", "LANG": "tr_TR.UTF-8"})[0], "tr"
        )
        self.assertEqual(detect(failures, environ={"LC_ALL": "C.UTF-8", "LANG": "en_US.UTF-8"})[0], "en")
        self.assertEqual(detect(failures, environ={"LC_ALL": "en_US.UTF-8", "LANG": "tr_TR.UTF-8"})[0], "en")
        self.assertEqual(detect(failures, environ={"LC_MESSAGES": "tr_TR", "LANG": "en_US"})[0], "tr")
        # Nothing usable in the environment → Python's locale.
        self.assertEqual(
            detect(failures, environ={"LANG": "C"}, getlocale=lambda: ("tr_TR", "UTF-8"))[0], "tr"
        )
        self.assertEqual(detect({}, getlocale=lambda: ("en_US", "UTF-8"))[0], "en")
        # Windows-style getlocale names: 'Turkish_Türkiye' → tr, 'English_United States' → en.
        self.assertEqual(detect({}, getlocale=lambda: ("Turkish_Türkiye", "1254"))[0], "tr")
        self.assertEqual(detect({}, getlocale=lambda: ("Turkish_Turkey", "1254"))[0], "tr")
        self.assertEqual(detect({}, getlocale=lambda: ("English_United States", "1252"))[0], "en")
        # POSIX.UTF-8 / C.UTF-8 are not informative.
        self.assertEqual(detect({}, environ={"LANG": "POSIX.UTF-8"}, getlocale=lambda: ("tr_TR", "UTF-8"))[0], "tr")
        # No information at all, or getlocale raising → None (the desktop then uses the app locale); never raises.
        self.assertIsNone(detect({})[0])
        self.assertIsNone(detect({}, environ={"LANG": "POSIX.UTF-8", "LC_ALL": "C.UTF-8"})[0])

        def broken_getlocale():
            raise ValueError("unknown locale")

        self.assertIsNone(detect({}, environ={"LANG": "POSIX"}, getlocale=broken_getlocale)[0])
        self.assertEqual(detect({"AppleLanguages": RuntimeError("boom")}, environ={"LANG": "tr"})[0], "tr")
        # Not macOS: `defaults` is never run.
        lang, calls = detect({"AppleLanguages": '("tr-TR")'}, environ={"LANG": "en_US.UTF-8"}, platform="linux")
        self.assertEqual((lang, calls), ("en", []))

    def test_17_system_language_is_cached_per_process(self) -> None:
        """`system_language()` detects once, `refresh=True` detects again; unknown or failing → None (cached)."""
        api = self._import_plugin_api(system_lang=None)
        with unittest.mock.patch.object(api, "detect_system_language", return_value="tr") as detector:
            self.assertEqual(api.system_language(), "tr")
            self.assertEqual(api.system_language(), "tr")
            self.assertEqual(detector.call_count, 1)
            detector.return_value = "en"
            self.assertEqual(api.system_language(refresh=True), "en")
            self.assertEqual(api.system_language(), "en")
            self.assertEqual(detector.call_count, 2)
        with unittest.mock.patch.object(api, "detect_system_language", side_effect=RuntimeError("x")):
            self.assertIsNone(api.system_language(refresh=True))
        with unittest.mock.patch.object(api, "detect_system_language", return_value=None) as detector:
            self.assertIsNone(api.system_language(refresh=True))
            self.assertIsNone(api.system_language())
            self.assertEqual(detector.call_count, 1, "an unknown language is cached too")
        # The real detector on this machine answers tr, en or None.
        self.assertIn(api.system_language(refresh=True), ("tr", "en", None))

    def test_18_snapshot_meta_and_locale_route_report_the_system_language(self) -> None:
        """Every snapshot (also an empty one) carries `meta.system_lang`; `GET /locale` returns it."""
        try:
            from fastapi import FastAPI
            from fastapi.testclient import TestClient
        except ImportError:
            self.skipTest("FastAPI TestClient not available in this interpreter")

        api = self._import_plugin_api(system_lang="tr")
        empty = api.build_audit_snapshot(days=0, lang="en")  # no state.db yet
        self.assertFalse(empty["meta"]["db_exists"])
        self.assertEqual((empty["meta"]["lang"], empty["meta"]["system_lang"]), ("en", "tr"))

        app = FastAPI()
        app.include_router(api.router, prefix="/api/plugins/audit-center")
        client = TestClient(app)
        resp = client.get("/api/plugins/audit-center/locale")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"system_language": "tr"})
        for route in ("costs", "operations", "approvals"):
            meta = client.get(f"/api/plugins/audit-center/{route}?days=0").json()["meta"]
            self.assertEqual((meta["lang"], meta["system_lang"]), ("tr", "tr"), route)

    def test_19_unknown_system_language_is_null_and_text_defaults_to_english(self) -> None:
        """Nothing usable detected → `system_lang: null` / `{"system_language": null}`; a request without `lang`
        gets English text, and the desktop falls back to the app locale."""
        try:
            from fastapi import FastAPI
            from fastapi.testclient import TestClient
        except ImportError:
            self.skipTest("FastAPI TestClient not available in this interpreter")

        api = self._import_plugin_api(system_lang=None)
        api.system_language = lambda refresh=False: None
        self.assertEqual(api.normalize_lang(None), "en")
        self.assertEqual(api.normalize_lang("tr"), "tr")
        empty = api.build_audit_snapshot(days=0)
        self.assertEqual((empty["meta"]["lang"], empty["meta"]["system_lang"]), ("en", None))
        app = FastAPI()
        app.include_router(api.router, prefix="/api/plugins/audit-center")
        client = TestClient(app)
        self.assertEqual(client.get("/api/plugins/audit-center/locale").json(), {"system_language": None})
        meta = client.get("/api/plugins/audit-center/costs?days=0").json()["meta"]
        self.assertEqual((meta["lang"], meta["system_lang"]), ("en", None))


if __name__ == "__main__":
    unittest.main()
