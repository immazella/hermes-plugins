# audit-center (Denetim Merkezi)

Read-only audit dashboard for a Hermes profile. It is a Hermes Desktop page with a FastAPI backend, and it answers questions an auditor would ask: *what did this agent cost, which tools did it run, what was approved and by whom, and what can't the records prove?* The UI text is Turkish.

![Maliyetler](docs/screenshots/costs.png)

<sub>Screenshots use demo data. `../tools/preview/audit-center/make_demo_data.py` builds a synthetic `state.db` and runs this plugin's real backend on it. The real `desktop/plugin.js` then renders that output with a mock SDK. The sidebar is a simplified stand-in.</sub>

## Contents

- [Page layout](#page-layout)
- [Tabs](#tabs): Costs · Operations · Permissions & approvals · Reports
- [How data is read](#how-data-is-read)
- [REST API](#rest-api)
- [Install](#install) · [Troubleshooting](#troubleshooting) · [Tests](#tests)
- [Limits](#limits) · [Roadmap](#roadmap)

## Page layout

- **Header:** "Denetim Merkezi", the active profile (`Profil: work`), a `Salt-Okunur (mode=ro)` badge and **Yenile** (refresh).
- **Filters:** period (last 7 / 30 / 90 days / all), source (desktop, cli, cron, telegram…), model, tool, cost status and operation outcome. Every tab and every export use the same filters.
- Data refreshes every 30 s and also refetches when the gateway restarts or the profile changes. The query key includes the profile and the gateway activation epoch, so data from one profile never shows under another.

## Tabs

### Maliyetler (Costs)

(Screenshot at the top of this page.)

- **Summary cards:** actual (provider-reported) cost, estimated (price-table) cost, unknown-cost records, subscription-included records.
- **Token cards:** input, output, cache read, cache write, total, and **reasoning shown separately**. Reasoning is never added to output or to the total.
- **Breakdowns:** by model, by provider × billing mode, by task (`main`, `title_generation`…), and per session.
- **Reconciliation:** session totals (`sessions`) and per-model slices (`session_model_usage`) are combined without double counting. Any remainder is added as an explicit "residual" slice, and the notice at the top says how many sessions were reconciled which way.

How costs are labelled:

| Status | Shown as | Meaning |
|---|---|---|
| `actual` | Gerçek (Sağlayıcı) | Cost reported by the provider. |
| `estimated` | Tahmini (Fiyat Tablosu) | Computed from the price table. |
| `included` | Abonelik Dahil (Ayrı Ücret Doğrulanmadı) | Subscription usage. Shown as *"separate charge not verified"*, **not** `$0.00`. |
| `unknown` | Bilinmiyor ($0 Değildir) | No price information. The schema default `0` is **not** treated as free. |

If a recorded cost and the subscription hint disagree, both are kept and the conflict is shown. Neither one is overwritten.

### İşlem Geçmişi (Operations)

![İşlem Geçmişi](docs/screenshots/operations.png)

Each tool call gets a row with time, session, source, tool, effect disposition (`SideEffectCommitted`, `reconciled`, `aborted`…), structured outcome, exit code and approval evidence.

- Outcomes come **only from top-level structured fields** of the tool result (`error`, `exit_code`, `approval`). If a document or command output merely *contains* the word "approved" or "error", that is not counted as an event.
- A tool response alone does not prove an external side effect happened, and the tab says so in its notice.
- Raw prompts, arguments and outputs are never displayed.

### Yetkiler ve Onaylar (Permissions & approvals)

![Yetkiler ve Onaylar](docs/screenshots/approvals.png)

- **Counters:** approval mode, smart auto-approvals, explicit user approvals, withdrawn / blocked.
- **Policy snapshot:** read-only and from allow-listed fields only. It covers approval mode, sudo / `chmod +x` policy, Tirith (enabled / fail-open), website blocklist, PII redaction, terminal backend and network, and plugin / MCP counts. If the config can't be read the tab shows `unavailable` and does not guess.
- **Evidence gaps** that the records cannot prove: `actor_identity` (who exactly approved), `standalone_approval_log`, `config_change_history`, `rbac_model`.
- **Approval event history:** time, session, tool, kind (smart / user / withdrawn), decision, actor evidence, outcome.

### Raporlar (Reports)

![Raporlar](docs/screenshots/reports.png)

- Scope: all, costs, operations or approvals. Format: **JSON** or **CSV**.
- **Klasör Seç** asks the desktop for a folder grant (`ctx.files`). The file is written with `exclusive: true` and then **read back** to confirm it was saved. The status line shows the filename and byte count.
- Filename: `hermes-audit-<profile>-<section>-<UTC timestamp>.<json|csv>`.
- Only allow-listed columns are exported:
  - costs: `session_id, source, model, billing_provider, billing_mode, started_at, ended_at, api_call_count, input/output/cache_read/cache_write/reasoning/total tokens, cost_status, cost_source, actual/estimated/display_cost_usd, has_unknown_slices, record_origin`
  - operations: `operation_id, session_id, source, model, timestamp, tool_name, tool_call_id, effect_disposition, outcome, exit_code, has_structured_error, approval_kind/decision/actor`
  - approvals: `operation_id, session_id, source, model, timestamp, tool_name, approval_kind/decision/actor, outcome, exit_code`
- Strings pass through Hermes' redactor (`force=True, redact_url_credentials=True`) plus path / e-mail masking. If masking fails, the value becomes `[REDACTED]`.
- CSV cells starting with `= + - @`, a tab or a carriage return are neutralized, so the file cannot inject formulas into a spreadsheet.
- There is no PDF export in v1.

## How data is read

- The profile is resolved per request with `get_hermes_home()`, so each profile sees only its own `state.db`.
- `state.db` is opened via the SQLite URI `mode=ro` with `PRAGMA query_only`. The plugin never writes to it.
- Tables used: `sessions`, `session_model_usage` and `messages` (tool calls and tool results). Older schemas without `session_model_usage` still work. A missing DB returns an empty, labelled snapshot.
- The date filter selects sessions **by start time** and shows their lifetime totals. Hermes has no per-period usage table, so this is not in-period billing, and the UI says so.

## REST API

Mounted at `/api/plugins/audit-center`. Everything is `GET` and read-only.

| Path | Query | Returns |
|---|---|---|
| `/snapshot` | `days` (0–3650, 0 = all), `source`, `model`, `tool_name`, `cost_status`, `outcome`, `limit` (≤500), `offset` | Everything: `meta`, `costs`, `operations`, `approvals`, `filter_options` |
| `/costs` | `days`, `source`, `model`, `cost_status`, `limit` | Cost section |
| `/operations` | `days`, `source`, `model`, `tool_name`, `outcome`, `limit`, `offset` | Operations section |
| `/approvals` | `days`, `source`, `model`, `limit` | Policy snapshot, approval events, evidence gaps |
| `/export` | `format` (`json` / `csv`), `section` (`all` / `costs` / `operations` / `approvals`), filters | `{format, section, filename, mime_type, record_count, coverage, content}` |

## Install

```bash
hermes plugins install immazella/hermes-plugins/audit-center --enable
hermes gateway restart
```

Then in the desktop app: **Capabilities → Plugins → Rescan** and turn on **Denetim Merkezi**. The desktop half ships with `defaultEnabled: false`. Open it from the sidebar or with the palette command "Denetim Merkezi: Aç".

The plugin is per profile. If you use several Hermes profiles, install and enable it in each profile you want to inspect.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Page shows a 404 / "Not Found" error | The backend isn't loaded **in the active profile**. The desktop UI is global but the backend is per profile. Run `hermes -p <profile> plugins install …` / `enable`, then restart the gateway. |
| Menu entry missing | Desktop half still off: Rescan and turn on the switch. |
| Policy shows `unavailable` | The config could not be read. Deliberately, nothing is guessed. |
| Costs show "Bilinmiyor" | The provider/model has no price data. The plugin will not invent a number. |

## Tests

Needs a hermes-agent source checkout (default `~/.hermes/hermes-agent`, override with `HERMES_AGENT_ROOT`).

```bash
cd audit-center
~/.hermes/hermes-agent/.hermes/bin/hermes --run-module unittest discover -s tests   # 10 tests
node --check desktop/plugin.js && node tests/test_desktop_plugin.mjs
hermes plugins validate .
```

The backend tests cover:

- token aggregation with no double counting and reasoning kept separate
- unknown cost ≠ zero, and subscription handling
- structured approval classification that ignores nested text
- missing DB / older schema
- filters and profile isolation
- export allow-list and CSV formula injection
- the FastAPI routes
- mixed billing modes and cost conflicts
- fail-closed sanitizer, and the absence of a stub router

The desktop test checks `desktop/plugin.js` statically against the real Desktop SDK sources (exports, icon names, CSS variables). It then renders the component tree in a Node `vm` with a mock SDK. It does not replace checking the live Electron window.

## Limits

No PDF export, no invoice reconciliation, no real RBAC, no complete history of settings changes, and no tamper-proof log store. It makes no KVKK / ISO / SOC compliance claim. Provider invoices are not fetched, so "actual" means *provider-reported to Hermes*, not *invoiced*.

## Roadmap

- One screen for all local profiles, with cross-profile ID collisions handled.
- Import of Gemini CLI usage into a sanitized, idempotent ledger.

Neither is implemented in this version.
