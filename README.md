# hermes-plugins

Plugins I built for [Hermes Agent](https://hermes-agent.nousresearch.com/docs) and the Hermes desktop app.

| Plugin | In one line | Version | Tests |
|---|---|---|---|
| [**session-board**](session-board/) | Every chat session becomes a Kanban card whose stage and sub-state are derived automatically from what the agent is doing. | 0.1.0 | 424 Python + 113 desktop |
| [**audit-center**](audit-center/) | Read-only audit dashboard: token costs, tool-call history, approvals and policy, sanitized JSON/CSV exports. | 1.0.0 | 19 backend + 23 desktop |

Both plugins ship an **English and Turkish UI**. By default they follow the Hermes Desktop language; you can override it per plugin (see [Language](#language)). Each plugin has its own README with the full reference.

---

## session-board

![session-board Kanban](session-board/docs/screenshots/board.png)

- **Kanban page** (`/session-board`) with six stages: `fikir → tanimli → yapay-zekada → incelemede → duzeltmede → bitti` (idea → defined → with the AI → in review → fixing → done).
- **Sub-state badge on every session row** in the sidebar. The colour comes from the stage, or from the kind of work while the agent is running. Sessions waiting on you (approval, information, access) are highlighted. Click the badge to change the stage or sub-state.
- **Recent-activity panel** on hover: the session's last 50 actions in time order, each tagged with one of 17 colour-coded groups (read, code, specs, test, docs, git, commit, build, run, web, image, thinking, plan, ask, agent, memory, other) with duration, ✓/✗ and line delta. The panel stays open when you move into it and scrolls. Thinking rows show the first sentence of the model's reasoning.
- **Automatic tracking from hooks.** Reading, writing, running tests, approval prompts, `clarify` questions and 401/403 errors move the card without anyone touching it.
- **Labels and rules.** Each session has delegation, risk, verification and work-type labels. A high-risk session cannot be autonomous and cannot skip review. Low-risk + test-verified sessions close themselves when tests pass. The review column has a WIP limit, and a card that bounces through review three times goes back to "idea".
- **Right-panel tabs**: *Session files* (what the session wrote or shared), *Background* (background processes of all sessions, with Stop / Open :port) and *Project chats* (Home + per-project chat lists, open a project in a tab or a new window, new chat / new project / delete chat).
- **Row topic tag**: a 1–2 word topic from `session_define` at the head of each session row; hover shows the purpose.
- **Subagents** started with `delegate_task` are listed inside the parent card with live status.
- **Agent tools**: `session_classify`, `session_define` and `session_set_substate`, plus a skill that tells the agent when to call them.

| Badge, hover panel | Badge, menu | Subagents on a card |
|---|---|---|
| ![tooltip](session-board/docs/screenshots/badge-tooltip.png) | ![menu](session-board/docs/screenshots/badge-menu.png) | ![subagents](session-board/docs/screenshots/subagents.png) |

→ [session-board README](session-board/README.md)

## audit-center

![audit-center costs tab](audit-center/docs/screenshots/costs.png)

- **Costs**: input / output / cache-read / cache-write tokens, reasoning shown separately. Real, estimated, subscription-included and unknown costs are kept apart, and a `0` default is never shown as "free".
- **Operation history**: every tool call with its outcome, side-effect disposition and approval evidence. It uses only structured result fields, never words found in the tool output.
- **Permissions & approvals**: the active approval policy, approval events (smart / user / withdrawn), and an explicit list of what the data *cannot* prove.
- **Reports**: allow-listed JSON/CSV export that is safe against formula injection, written to a folder you pick and read back to verify.
- The plugin opens `state.db` read-only (`mode=ro`, `PRAGMA query_only`) and never writes to it.

| Operations | Approvals | Reports |
|---|---|---|
| ![operations](audit-center/docs/screenshots/operations.png) | ![approvals](audit-center/docs/screenshots/approvals.png) | ![reports](audit-center/docs/screenshots/reports.png) |

→ [audit-center README](audit-center/README.md)

---

## Requirements

- Hermes Agent with the plugin system (`hermes plugins …`) and the Hermes desktop app for the UI halves.
- No extra Python packages. Both backends run on what the gateway already ships (FastAPI, SQLite).

## Install

Each plugin lives in its own folder, so install it with the subdirectory form:

```bash
hermes plugins install immazella/hermes-plugins/session-board --enable
hermes plugins install immazella/hermes-plugins/audit-center --enable
```

Then:

1. Restart the gateway (`hermes gateway restart`, or "Restart gateway" in the desktop app). Hooks and the REST routes load at startup.
2. In the desktop app open **Capabilities → Plugins**, press **Rescan** (the circular arrow next to the folder icon) and turn on the plugin's desktop switch. Desktop halves ship disabled.
3. **Kanban** and **Audit Center** appear in the left sidebar.

To pin an exact version, add `--ref <40-char commit SHA>`.

### Update / remove

```bash
hermes plugins update session-board      # or: hermes plugins update  (all)
hermes plugins remove session-board
```

session-board keeps its data in `$HERMES_HOME/plugin-data/session-board/data.db`. Removing the plugin does not delete that file.

### Manual install (development)

```bash
git clone https://github.com/immazella/hermes-plugins.git
ln -s "$PWD/hermes-plugins/session-board" ~/.hermes/plugins/session-board
hermes plugins enable session-board
```

With a symlinked folder, edits to the Python half load after a gateway restart and edits to `desktop/plugin.js` load after a Rescan.

## Language

- **Auto (default):** the plugin UI follows the Hermes Desktop app language. Turkish app → Turkish UI, anything else → English.
- **Manual:** session-board: *Settings → Plugins → Session Board → Language* (`Auto / Türkçe / English`). audit-center: the language selector in the page header.
- Not translated: your data (session titles, notes, file names, commands), model output, and internal identifiers (session-board stores stages and states as Turkish keys such as `yapay-zekada`; they are translated only for display).
- audit-center's REST API takes an optional `?lang=tr|en`; without it responses stay Turkish as before.

## Repository layout

```
hermes-plugins/
├── session-board/        plugin (plugin.yaml, __init__.py, session_board_core/, dashboard/, desktop/, skills/, tests/, docs/)
├── audit-center/         plugin (plugin.yaml, __init__.py, dashboard/, desktop/, tests/, docs/)
└── tools/preview/        browser harnesses + Playwright script that produce the README screenshots
```

## About the screenshots

The screenshots come from **demo data**, not from my own sessions.

- The plugin's real `desktop/plugin.js` is bundled unchanged and rendered with React in Chromium. A small mock of `@hermes/plugin-sdk` and a stand-in sidebar replace the desktop shell, so the area around the plugin is simplified compared to the real app.
- **audit-center**: `tools/preview/audit-center/make_demo_data.py` builds a synthetic `state.db` in a temp folder and runs the **real backend** (`plugin_api.py`) on it. The UI shows that backend output.
- **session-board**: cards and subagents come from fixtures in `tools/preview/session-board/mock-sdk.js`; the badge panel shots use activity generated by the real core (`tools/preview/session-board/gen-badge-panel-data.py`).
- Screenshots are taken in English; Turkish variants are saved next to them with a `-tr` suffix.

To regenerate them (needs a hermes-agent checkout for esbuild, React and Playwright; set `HERMES_AGENT_ROOT` if it is not at `~/.hermes/hermes-agent`):

```bash
PY=$(ls -td ~/.hermes/installs/*/environments/*/venv/bin/python | head -1)
$PY tools/preview/audit-center/make_demo_data.py
node tools/preview/session-board/build.cjs
node tools/preview/audit-center/build.cjs
node tools/preview/shoot.mjs all en   # Turkish: … all tr
```

## Tests

```bash
# session-board (gateway venv for fastapi)
cd session-board
PY=$(ls -td ~/.hermes/installs/*/environments/*/venv/bin/python | head -1)
$PY -m unittest discover -s tests
# desktop tests need react-dom + jsdom; newer Hermes keeps them in apps/desktop
HERMES_AGENT_DIR=~/.hermes/hermes-agent/apps/desktop \
  node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs

# audit-center (hermes-agent source checkout; override with HERMES_AGENT_ROOT)
cd audit-center
$PY -m unittest discover -s tests
node --test tests/test_desktop_plugin.mjs

# both
hermes plugins validate ./session-board
hermes plugins validate ./audit-center
```

## Privacy

- Neither plugin sends data anywhere. Everything stays in your `HERMES_HOME`.
- session-board stores only session ids, labels and states. It does not copy message content.
- audit-center reads metadata only. Exports leave out prompts, tool arguments, outputs, paths and e-mail addresses.

## Also in my setup

My Hermes also runs **beyin-v3** (Obsidian "second brain" memory). It is not my code, so it is not copied here; get it from upstream: [avenoxai/avenoxbeyin](https://github.com/avenoxai/avenoxbeyin) (MIT).

## License

MIT, see [LICENSE](LICENSE).
