# audit-center — Denetim Merkezi

Read-only audit dashboard for a Hermes profile (Hermes Desktop plugin + dashboard backend). UI text is Turkish.

## Tabs

- **Maliyetler (Costs):** input / output / cache read / cache write tokens; reasoning kept separate. Session totals and per-model slices are reconciled without double counting. Real, estimated, subscription-included and unknown costs are kept apart — a schema default of `0` is never shown as a verified free run.
- **İşlem Geçmişi (Operations):** tool calls classified only from top-level structured result fields; words like "approved" or "error" inside documents or command output are not treated as events.
- **Yetkiler ve Onaylar (Permissions & approvals)**
- **Raporlar (Reports):** JSON/CSV export of allow-listed metadata only (no prompts, arguments, outputs, paths, emails). CSV formula injection is neutralized. Files are written through `ctx.files` and read back.

## How it reads data

- The profile comes from `get_hermes_home()` for the request.
- `state.db` is opened with SQLite `mode=ro` and `PRAGMA query_only`; the plugin never writes to it.
- If config cannot be read the API returns `unavailable`; masking fails closed to `[REDACTED]`.

## Limits

No PDF export, no invoice reconciliation, no real RBAC, no complete history of settings changes, no tamper-proof log store. It makes no KVKK / ISO / SOC compliance claim. The date filter selects sessions by start time and shows their lifetime totals, which is not the same as in-period billing.

## Install

```bash
hermes plugins install immazella/hermes-plugins/audit-center --enable
```

The desktop half ships `defaultEnabled: false`; turn it on under **Capabilities → Plugins** after a Rescan.

## Tests

Needs a hermes-agent source checkout (default `~/.hermes/hermes-agent`, override with `HERMES_AGENT_ROOT`).

```bash
cd audit-center
~/.hermes/hermes-agent/.hermes/bin/hermes --run-module unittest discover -s tests   # 10 tests
node --check desktop/plugin.js && node tests/test_desktop_plugin.mjs
```

The desktop test checks `desktop/plugin.js` statically against the real Desktop SDK sources and renders the component tree in a Node `vm` with a mock SDK. It does not replace checking the live Electron window.

## Roadmap

Multi-profile view (all local profiles) and Gemini CLI usage import are planned but not implemented.
