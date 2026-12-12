# audit-center (Audit Center)

Read-only audit dashboard for a Hermes profile. It is a Hermes Desktop page with a FastAPI backend, and it answers questions an auditor would ask: *what did this agent cost, which tools did it run, what was approved and by whom, and what can't the records prove?* The UI is available in Turkish and English (see [Language](#language)).

![Costs](docs/screenshots/costs.png)

<sub>Screenshots use demo data and show the Turkish UI. `../tools/preview/audit-center/make_demo_data.py` builds a synthetic `state.db` and runs this plugin's real backend on it. The real `desktop/plugin.js` then renders that output with a mock SDK. The sidebar is a simplified stand-in.</sub>

## Contents

- [Page layout](#page-layout)
- [Language](#language)
- [Tabs](#tabs): Costs · Operations · Permissions & approvals · Reports
- [How data is read](#how-data-is-read)
- [REST API](#rest-api)
- [Install](#install) · [Troubleshooting](#troubleshooting) · [Tests](#tests)
- [Limits](#limits) · [Roadmap](#roadmap)

## Page layout

- **Header:** "Audit Center" (Turkish: "Denetim Merkezi"), the active profile (`Profile: work`), a `Read-only (mode=ro)` badge, the **Language** selector and **Refresh**.
- **Filters:** period (last 7 / 30 / 90 days / all), source (desktop, cli, cron, telegram…), model, tool, cost status and operation outcome. Every tab and every export use the same filters.
- Data refreshes every 30 s and also refetches when the gateway restarts, the profile changes or the language changes. The query key includes the profile and the gateway activation epoch, so data from one profile never shows under another.

## Language

The page header has a compact **Language** selector: **Auto / Türkçe / English**.

- **Auto** (the default) follows the **computer's system language**, detected by the backend (macOS: the first entry of *System Settings → General → Language & Region → Preferred Languages*). Turkish when it starts with `tr` (or Windows-style `Turkish_…`), English for every other language; when nothing usable is found the backend reports `null` and Auto uses the app language (below). The page learns it from the snapshot it already loads (`meta.system_lang`) and the sidebar/palette labels from `GET /locale`, so there is no extra loading step.
- With an older backend that does not report the system language (or a `null` one), Auto falls back to the Hermes Desktop app language (`useI18n().locale`, then `navigator.language`, then English).
- **Türkçe** / **English** pin the language regardless of the system language.
- The choice is stored per plugin in `ctx.storage` under the key `language` (`auto` | `tr` | `en`). Hosts without `ctx.storage` fall back to `localStorage` (`hermes.audit-center.language`); if storage is blocked the choice still applies until the page reloads.
- The sidebar entry and palette command are labelled in the same language and are re-registered when the language, the reported system language or the app locale changes.
- Numbers, dollar amounts and dates follow the language (`2.500` / `$0,0180` in Turkish, `2,500` / `$0.0180` in English).
- Data is never translated: session ids, model and provider names, tool names, sources and other values read from `state.db` are shown as stored. Stable identifiers (cost statuses, outcomes, approval kinds) are translated only for display.

The desktop sends the resolved language to the backend as `lang`, so exported reports and API error details match the UI. See [REST API](#rest-api).

## Tabs

### Costs (Maliyetler)

(Screenshot at the top of this page.)

- **Summary cards:** actual (provider-reported) cost, estimated (price-table) cost, unknown-cost records, subscription-included records.
- **Token cards:** input, output, cache read, cache write, total, and **reasoning shown separately**. Reasoning is never added to output or to the total.
- **Breakdowns:** by model, by provider × billing mode, by task (`main`, `title_generation`…), and per session.
- **Reconciliation:** session totals (`sessions`) and per-model slices (`session_model_usage`) are combined without double counting. Any remainder is added as an explicit "residual" slice, and the notice at the top says how many sessions were reconciled which way.

How costs are labelled:

| Status | Shown as (English / Turkish) | Meaning |
|---|---|---|
| `actual` | Actual (provider) / Gerçek (Sağlayıcı) | Cost reported by the provider. |
| `estimated` | Estimated (price table) / Tahmini (Fiyat Tablosu) | Computed from the price table. |
| `included` | Subscription included (separate charge not verified) / Abonelik Dahil (Ayrı Ücret Doğrulanmadı) | Subscription usage. Shown as *"separate charge not verified"*, **not** `$0.00`. |
| `unknown` | Unknown (not $0) / Bilinmeyen ($0 Değildir) | No price information. The schema default `0` is **not** treated as free. |

If a recorded cost and the subscription hint disagree, both are kept and the conflict is shown. Neither one is overwritten.

### Operations (İşlem Geçmişi)

![Operations](docs/screenshots/operations.png)

Each tool call gets a row with time, session, source, tool, effect disposition (`SideEffectCommitted`, `reconciled`, `aborted`…), structured outcome, exit code and approval evidence.

- Outcomes come **only from top-level structured fields** of the tool result (`error`, `exit_code`, `approval`). If a document or command output merely *contains* the word "approved" or "error", that is not counted as an event.
- A tool response alone does not prove an external side effect happened, and the tab says so in its notice.
- Raw prompts, arguments and outputs are never displayed.

### Permissions & approvals (Yetkiler ve Onaylar)

![Permissions & approvals](docs/screenshots/approvals.png)

- **Counters:** approval mode, smart auto-approvals, explicit user approvals, withdrawn / blocked.
- **Policy snapshot:** read-only and from allow-listed fields only. It covers approval mode, sudo / `chmod +x` policy, Tirith (enabled / fail-open), website blocklist, PII redaction, terminal backend and network, and plugin / MCP counts. If the config can't be read the tab shows `unavailable` and does not guess.
- **Evidence gaps** that the records cannot prove: `actor_identity` (who exactly approved), `standalone_approval_log`, `config_change_history`, `rbac_model`.
- **Approval event history:** time, session, tool, kind (smart / user / withdrawn), decision, actor evidence, outcome.

### Reports (Raporlar)

![Reports](docs/screenshots/reports.png)

- Scope: all, costs, operations or approvals. Format: **JSON** or **CSV**.
- **Choose folder** asks the desktop for a folder grant (`ctx.files`). The file is written with `exclusive: true` and then **read back** to confirm it was saved. The status line shows the filename and byte count.
- Filename: `hermes-audit-<profile>-<section>-<UTC timestamp>.<json|csv>`.
- The report's human-readable notes (`coverage_and_limitations`) are written in the UI language. CSV headers are machine column keys and are the same in both languages.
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

Mounted at `/api/plugins/audit-center`. Everything is `GET` and read-only. Every data route also accepts `lang`.

| Path | Query | Returns |
|---|---|---|
| `/snapshot` | `days` (0–3650, 0 = all), `source`, `model`, `tool_name`, `cost_status`, `outcome`, `limit` (≤500), `offset`, `lang` | Everything: `meta`, `costs`, `operations`, `approvals`, `filter_options` |
| `/costs` | `days`, `source`, `model`, `cost_status`, `limit`, `lang` | Cost section |
| `/operations` | `days`, `source`, `model`, `tool_name`, `outcome`, `limit`, `offset`, `lang` | Operations section |
| `/approvals` | `days`, `source`, `model`, `limit`, `lang` | Policy snapshot, approval events, evidence gaps |
| `/export` | `format` (`json` / `csv`), `section` (`all` / `costs` / `operations` / `approvals`), filters, `lang` | `{format, section, filename, mime_type, record_count, coverage, content}` |
| `/locale` | — | `{"system_language": "tr" \| "en" \| null}`: the computer's system language (`null`: unknown) |

**`lang`** (`tr` | `en`, optional) selects the language of generated text: notices, policy status, evidence-gap descriptions, the export's coverage notes and error details.

- Without `lang` (or with an unrecognised value) the backend uses the **computer's system language**. Values are matched by prefix (`en-US` → `en`, `tr-TR` → `tr`).
- System language detection (once per backend process, 2 s timeout, never fails): macOS `defaults read -g AppleLanguages` (first entry) → `defaults read -g AppleLocale` → `LC_ALL` / `LC_MESSAGES` / `LANG` (ignoring `C`, `POSIX`, `C.UTF-8`) → Python's `locale.getlocale()`; `tr*` → `tr`, anything else → `en`. Restart the gateway after changing the system language.
- Text is returned under language-neutral keys: `meta.time_semantics_notice`, `operations.side_effect_notice`, `operations.items[].verification_notice`, `policy_snapshot.status_text`, `evidence_gaps.<key>.status_text` / `.detail`, and in exports `coverage.cost_provenance_note` / `.pdf_export_status`. `meta.lang` echoes the language used; `meta.system_lang` reports the detected system language.
- The legacy Turkish keys (`*_tr`, e.g. `time_semantics_notice_tr`, `status_tr`, `detail_tr`) are still returned, unchanged, whenever the effective language is `tr` (explicit `lang=tr`, or no `lang` on a Turkish system). With English they are left out so English output contains no Turkish text. Clients that relied on the old Turkish default should send `lang=tr`.
- JSON keys, enum values (`actual`, `estimated`, `included`, `unknown`, `result_returned`, `smart_auto`, …), CSV column names and data from `state.db` never change with the language.
- If `state.db` exists but cannot be opened or queried (locked, corrupt), every route answers **HTTP 503** with a localized `detail` instead of a bare 500.

## Install

```bash
hermes plugins install immazella/hermes-plugins/audit-center --enable
hermes gateway restart
```

Then in the desktop app: **Capabilities → Plugins → Rescan** and turn on **Audit Center**. The desktop half ships with `defaultEnabled: false`. Open it from the sidebar or with the palette command "Audit Center: Open" (Turkish: "Denetim Merkezi: Aç").

The plugin is per profile. If you use several Hermes profiles, install and enable it in each profile you want to inspect.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Page shows a 404 / "Not Found" error | The backend isn't loaded **in the active profile**. The desktop UI is global but the backend is per profile. Run `hermes -p <profile> plugins install …` / `enable`, then restart the gateway. |
| Page shows an HTTP 503 error | `state.db` exists but could not be read (locked or corrupt). Nothing was changed; retry after the writer finishes or check the file. |
| Menu entry missing | Desktop half still off: Rescan and turn on the switch. |
| Policy shows `unavailable` | The config could not be read. Deliberately, nothing is guessed. |
| Costs show "Unknown" ("Bilinmiyor") | The provider/model has no price data. The plugin will not invent a number. |
| UI in the wrong language | Pick **Türkçe** or **English** in the header's Language selector. **Auto** follows the computer's system language (first preferred language on macOS); after changing it, restart the gateway. |

## Tests

Needs a hermes-agent source checkout (default `~/.hermes/hermes-agent`, override with `HERMES_AGENT_ROOT`).

```bash
cd audit-center
~/.hermes/hermes-agent/.hermes/bin/hermes --run-module unittest discover -s tests   # 19 tests
node --check desktop/plugin.js && node --test tests/test_desktop_plugin.mjs         # 23 tests
hermes plugins validate .
```

Any Python with Hermes' dependencies works for the backend tests, e.g. the venv of an installed Hermes: `$(ls -td ~/.hermes/installs/*/environments/*/venv/bin/python | head -1) -m unittest discover -s tests -v`.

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
- `lang`: without it the system language is used (Turkish system → the legacy Turkish text, English system → English), `lang=en` gives English notices, reports and error details, CSV headers and enum values stay identical, and an unreadable `state.db` gives a localized HTTP 503
- system language detection order, C/POSIX skipping, failures and timeouts, per-process caching, `meta.system_lang` and `GET /locale`

The desktop test checks `desktop/plugin.js` statically against the real Desktop SDK sources (exports, icon names, CSS variables). It then renders the component tree in a Node `vm` with a mock SDK and checks: Turkish/English catalog coverage, the `resolveLang` table, rendering in both languages (no Turkish-only letters in the English render outside fixture data), Auto following the backend's system language over the app locale (and falling back to `useI18n` / `navigator.language` on an older backend, including re-asking an old backend in the fallback language), the non-blocking `GET /locale` relabel, persistence in `ctx.storage` / `localStorage`, and that snapshot and export requests carry `lang`. It does not replace checking the live Electron window.

## Limits

No PDF export, no invoice reconciliation, no real RBAC, no complete history of settings changes, and no tamper-proof log store. It makes no KVKK / ISO / SOC compliance claim. Provider invoices are not fetched, so "actual" means *provider-reported to Hermes*, not *invoiced*. Only Turkish and English are available.

## Roadmap

- One screen for all local profiles, with cross-profile ID collisions handled.
- Import of Gemini CLI usage into a sanitized, idempotent ledger.

Neither is implemented in this version.
