# session-board

A Kanban for Hermes Desktop where the unit is a *session*. Agent hooks move each card through
`fikir → tanimli → yapay-zekada → incelemede → duzeltmede → bitti` (idea → defined → with the AI → in review → fixing → done)
and set a substate such as "reading", "writing", "written, not tested" or "waiting for approval". A badge shows that state
on every sidebar row. Labels (delegation, risk, verification, work type) and a few rules decide what a card may skip.
Subagents are listed inside their parent card. Hovering a badge opens a scrollable panel with the session's last 50
actions in time order, each tagged with one of 17 colour-coded groups (reading, code, tests, git, thinking, memory, …),
plus duration, ✓/✗ and line delta. The UI is available in Turkish and English (see [Language](#language)).

Install: `hermes plugins install immazella/hermes-plugins/session-board --enable` → restart the gateway →
**Capabilities → Plugins → Rescan** → turn on **Session Board**.

![Kanban](docs/screenshots/board.png)

<sub>The screenshots use demo data: the plugin's real `desktop/plugin.js` was rendered in a browser with a fake SDK and a simple sidebar (`../tools/preview/`). The sidebar and window frame are plainer than in the real app.</sub>

## Screenshots

| | |
|---|---|
| **Hovering the badge.** Status lines and recent actions: in time order, coloured group name, target, line delta, duration, ✓/✗; test results as pills. Stays open when the pointer moves onto the panel, and scrolls. ![badge panel](docs/screenshots/badge-tooltip.png) | **Clicking the badge.** Stage and substate change from a single menu. A choice that breaks a rule is rejected. ![badge menu](docs/screenshots/badge-menu.png) |
| **Risk swimlanes.** "Group by" gives work type / delegation / risk / project lanes. ![risk grouping](docs/screenshots/group-risk.png) | **Waiting on me.** Only cards awaiting approval, awaiting information, or not yet reviewed. ![waiting on me](docs/screenshots/waiting-on-me.png) |
| **Subagents.** A `Subagents 2/4 · ⟳1 · ✗1` summary, status, goal and duration per row. Nested subagents are indented. ![subagents](docs/screenshots/subagents.png) | **Settings** (Settings → Plugins → Session Board). WIP limit, staleness threshold, tool lists, test patterns, default grouping, badge text, language. ![settings](docs/screenshots/settings.png) |

## What it does

A session Kanban for Hermes Desktop. The unit is the **session** (conversation). Two surfaces:

1. **Session row badge:** a substate chip on every session row in the left sidebar. Its colour comes from the
   stage; sessions awaiting approval, information or access are shown in yellow/red and bold. The state can be
   read from the text as well, without colour. While the model works the badge shows the live action
   ("test yazıyor · 2/4" / "writing tests · 2/4") and takes that action's group colour. Hovering opens the
   recent-actions panel (below). Clicking opens a menu that changes the stage and substate.
2. **Kanban page:** the `Kanban` entry in the left menu opens it (route `/session-board`). Six stage columns,
   grouping swimlanes (none / work type / delegation / risk / project), filters, a ready-made "Waiting on me"
   filter, and drag and drop. A drop that breaks a rule is rejected and the reason is shown on the card.

Hooks on the agent side derive the substate automatically. The `session_classify`, `session_define` and
`session_set_substate` tools and the `session-board:session-board` skill guide the agent.

### Automatic classification (main agent)

The main agent classifies the session; there is no separate model call.

- System-prompt rule (`session-board.guidance`): when the agent starts work it calls `session_classify` and
  `session_define` before its first reply.
- Per-turn reminder: if the card is unclassified or has no acceptance criteria, `pre_llm_call` appends a one-line
  note to the user message. The system prompt does not change, so the prompt cache stays intact. The note also
  works in old sessions. It is shown for at most 3 turns (`classify_nudges`) and stops as soon as the session is
  classified. It is never added to subagent sessions.
- No automatic process ever changes a label set by the agent or the user.

### Recent-actions panel

The panel that opens when hovering the badge; it does not close when the pointer moves onto it, is at most 460 px
tall and scrolls. The Kanban card does not change; details live only in this panel.

- At the top: stage, labels, turn, live action and a one-line plan (`Plan 6/8 · current step`).
- Below: the session's last 50 actions in time order. Each row: time, coloured group name, target (file name or the
  first two words of the command), line delta (`+12 −9`), duration and ✓/✗. Test runs and subagents also appear as
  pills (`● test · 21/21`, `● agent · 1/3 ⟳2`).
- 17 one-word groups, as shown in the English UI (stored id in brackets): Read (`Okuma`), Code (`Kod`), Specs —
  writing test files (`Sınama`), Test — test runs (`Test`), Docs (`Belge`), Git — inspection (`Git`), Commit —
  changes + push/pull (`Commit`), Build (`Derleme`), Run (`Çalıştırma`), Web (`Web`), Image (`Görsel`), Thinking
  (`Düşünme`), Plan (`Plan`), Ask (`Soru`), Agent (`Ajan`), Memory (`Hafıza`), Other (`Diğer`).
- **Thinking:** the duration of each model call; the row shows the first sentence of the model's thinking text
  (read-only from `state.db`, ≤90 characters, secret-looking words masked). The text is in the model's language.
- **Memory:** vault / memory / skill writes and Hermes' background memory/skill review. The review runs with the same
  `session_id` under a separate `turn_id`; it sets the badge to "reviewing memory", does not change the substate or
  the turn counters, and when it ends a `memory review · duration` row is written.
- Privacy: at most the first two words of a command and only the name of a file; heredoc bodies, quoted text and `\`
  continuation lines are not treated as commands; words like `token`/`key`/`password` and the value after them are
  never written. File contents are never stored; the line delta is only a count.

### Subagents

When a session runs subagents with `delegate_task`, the subagents do not open their own cards; they are listed under
the parent card: a `Subagents 2/3` summary, a status per row (⟳ running, ✓ completed, ✗ failed, ⏸ interrupted,
? unknown), the goal and the duration (the last tool while running). The first 5 rows are visible, the rest open with
`+k more`; hovering a row shows the role, tool count and the beginning of the result summary (≤300 characters).
Nested subagents attach, indented, to the top-level parent card. While a subagent is running, `⟳N` appears next to
the session row badge.

- Source: the `subagent_start` / `subagent_stop` hooks; `pre_tool_call` in a subagent session only updates the row's
  last tool. A subagent never changes the parent card's stage, substate or WIP count.
- History: on every request `/board` scans `state.db` read-only and adds missing subagents (`parent_session_id` set +
  `model_config._delegate_from` or a `Subagent:` title). It never overwrites existing rows; a row left `running`
  whose session has ended (gateway crash) becomes `unknown`. Historical subagents have no definite result, so one
  whose session is closed counts as `completed`.

## Language

The UI follows the Hermes Desktop language by default (**Auto**). Override it in
**Settings → Plugins → Session Board → Language** (`Auto / Türkçe / English`); the choice is stored in the backend
setting `language` (`auto` | `tr` | `en`, default `auto`).

- Internal identifiers — stages such as `yapay-zekada`, substates such as `yazildi-test-edilmedi`, label values such
  as `yz-destekli`, activity verbs and group ids such as `Okuma` — are Turkish **data keys**. They are stored in
  `data.db` and used by the tools and REST API unchanged; only the UI translates them. Existing data keeps working.
- Model thinking snippets, session titles, notes and acceptance criteria appear as written (thinking in the model's
  own language).
- Agent-facing text (tool descriptions, skill, system-prompt section, per-turn reminder) is English; the agent still
  answers the user in the user's language.

## Package layout

```
~/.hermes/plugins/session-board/
├── plugin.yaml                 agent-half manifest (tools + hooks)
├── __init__.py                 register(ctx): hooks, tools, skill, short system-prompt section
├── session_board_core/         pure Python core (rules, SQLite store, derivation)
├── dashboard/
│   ├── manifest.json           {"api": "plugin_api.py"} — Hermes only mounts what is under dashboard/
│   ├── plugin_api.py           /api/plugins/session-board/* REST
│   └── dist/index.js           empty placeholder for the web dashboard (tab hidden)
├── desktop/plugin.js           desktop half (plain ESM, no build step)
├── skills/session-board/       agent guidance
├── tests/                      unittest + node:test
└── docs/                       design and plans
```

Data lives in `$HERMES_HOME/plugin-data/session-board/data.db` (the single source of truth). Session content is never
copied; only identity and metadata are kept. Title, model, folder and archived flag are read from `state.db`
read-only.

## Installation and activation

From GitHub:

```bash
hermes plugins install immazella/hermes-plugins/session-board --enable
```

By hand (development):

1. The folder must be under `~/.hermes/plugins/session-board/` (a copy or a symlink from the monorepo).
2. Enable the agent half and the REST backend:
   ```bash
   hermes plugins enable session-board
   ```
3. Restart the gateway. The hooks and the `/api/plugins/session-board` routes load at startup:
   `hermes gateway restart` (or the "Restart gateway" command in the desktop app).
4. Turn on the desktop half. The app copies `desktop/plugin.js` into `~/.hermes/desktop-plugins/session-board/`;
   this half is **off** by default:
   **Capabilities → Plugins → Rescan**, then switch on **Session Board**.
5. A **Kanban** entry appears in the left menu and badges appear on session rows. Settings:
   **Settings → Plugins → Session Board** (WIP limit, staleness threshold, read/write tool lists, test patterns,
   default grouping, short/long badge text, live badge activity, language).

After editing `desktop/plugin.js`, **Rescan** is needed to refresh the copy. Alternatively, symlink the folder from a
development checkout and it reloads on every save.

## Agent tools

| Tool | Parameters | When |
|---|---|---|
| `session_classify` | `delegation` (`ben` me / `yz-destekli` AI-assisted / `yz-yapar-ben-onaylarim` AI does, I approve / `otonom` autonomous), `risk` (`dusuk` low / `orta` medium / `yuksek` high), `verification` (`test` / `goz` eyeball / `kaynak` sources / `uzman` expert), `work_type?` (`kod` code / `arastirma` research / `veri` data / `yazi` writing / `tasarim` design) | When starting new work, before the first reply. `yuksek` + `otonom` is rejected. |
| `session_define` | `acceptance_criteria`, `context_refs[]` | Right after classifying; verifiable acceptance criteria. The card goes `fikir → tanimli`. |
| `session_set_substate` | `substate`, `note?` | States the hooks cannot see: waiting for information/access, ready for review, etc. `onaylandi` cannot be set. |

`skills/session-board/SKILL.md` teaches the agent this flow. A one-paragraph rule is added to the system prompt
(cache friendly, constant for the whole session).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Kanban page shows "404" or is empty | The REST backend is not loaded: `hermes plugins enable session-board` and restart the gateway. |
| No Kanban in the left menu, no badges | The desktop half is off: Capabilities → Plugins → Rescan → Session Board switch. |
| Cards do not move | Hooks load at gateway startup; a restart is needed after enabling. If you changed the card by hand (`manual_override`) the hooks leave it alone until the next user message. |
| Old sessions are "unclassified" | Normal. Wait for the agent to call `session_classify` in that session (it is reminded for at most 3 turns). |
| Drag and drop was rejected | The red text on the card says which rule blocked it (e.g. a high-risk card cannot skip review). |

## State model

Stages (identifier → meaning):

| Stage | Meaning |
|---|---|
| `fikir` | Idea — not defined yet |
| `tanimli` | Defined — acceptance criteria written |
| `yapay-zekada` | With the AI — the agent is working |
| `incelemede` | In review — waiting for the user's review |
| `duzeltmede` | Fixing — a correction round after review |
| `bitti` | Done |

Substates (identifier → meaning) and the stages they belong to:

| Stage | Substate | Meaning |
|---|---|---|
| `fikir`, `tanimli` | — | |
| `yapay-zekada`, `duzeltmede` | `okunuyor` | Reading |
| | `okundu-yazilmadi` | Read, nothing written |
| | `yaziliyor` | Writing |
| | `yazildi-test-edilmedi` | Written, not tested |
| (any stage; the stage does not change) | `onay-bekliyor` | Awaiting approval |
| | `bilgi-bekliyor` | Awaiting information |
| | `erisim-bekliyor` | Awaiting access |
| `incelemede` | `yazildi-incelenmedi` | Written, not reviewed |
| | `duzeltme-istendi` | Changes requested |
| `bitti` | `onaylandi` | Approved |

### Automatic derivation (hooks)

| Event | Result |
|---|---|
| User message (`pre_llm_call`) | active stage / `okunuyor`; from `incelemede` → `duzeltmede`, `rounds += 1`; `manual_override` is cleared |
| Read tool (`pre_tool_call`) | `okunuyor` (if nothing has been written yet) |
| Text stream starts, no writes (`on_stream_delta`, `on_interim_message`) | `okundu-yazilmadi` |
| Write / edit / command tool | `yaziliyor` |
| Turn end (`post_llm_call`): writes, no tests | `yazildi-test-edilmedi` (stage unchanged; moves to review once tests run, or by hand) |
| Turn end: risk `dusuk` + verification `test` + tests passed | `bitti` / `onaylandi` |
| Turn end: otherwise | `incelemede` / `yazildi-incelenmedi` |
| Approval or sudo prompt (`on_human_input_request`) | `onay-bekliyor` → back to the previous substate once resolved |
| `clarify` question | `bilgi-bekliyor` |
| `api_request_error` 401/403 or an auth/key error in a tool result | `erisim-bekliyor` (kept at turn end) |
| `post_compaction` | the new session id is linked to the lineage root |

The read and write tool lists, test command patterns and access error patterns can be changed in the settings.
Subagent sessions (`parent_session_id` set and no alias) do not open cards.

### Rules

- delegation cannot be `otonom` while risk is `yuksek`; a `yuksek`-risk session cannot skip `incelemede` to reach
  `bitti`.
- If risk is `dusuk` and verification is `test`, passing tests go straight to `bitti/onaylandi`. Otherwise `bitti`
  only happens with the user's approval (drag and drop or the badge menu). The agent tool cannot set `onaylandi`.
- The WIP limit for `incelemede` is 3 (configurable). When the count exceeds it, the column header turns to the
  warning colour.
- When `rounds` reaches 3 the card returns to `fikir` with the note "kriter yeniden yazılmalı" (criteria must be
  rewritten; shown translated in the UI). Automatic derivation does not overwrite the card until `session_define`
  or a manual change.
- A card staying in `okundu-yazilmadi` longer than the staleness threshold (15 min) is marked with ⚠.
- A manual change sets `manual_override = true`; the hooks leave that session alone until the next user message.

Rule rejection messages are stable Turkish source texts returned as `detail` / `error`; the desktop shows them in the
active language.

## REST

| Method | Path | Body |
|---|---|---|
| POST | `/board` | `{ids: [...], include_archived?: bool}` → cards (each card has `groups` / `timeline`: the recent-actions summary), metadata, archived sessions, settings, `subagents: {id: [row]}` |
| POST | `/cards/{id}/stage` | `{stage}`; 409 `{detail}` on a rule violation |
| POST | `/cards/{id}/substate` | `{substate}` |
| POST | `/cards/{id}/labels` | `{delegation?, risk?, verification?, work_type?}` (`null` clears) |
| GET/PUT | `/settings` | settings; 422 on an invalid value |

Settings keys: `wip_limit_review`, `stale_minutes`, `read_tools`, `write_tools`, `test_patterns`,
`access_error_patterns`, `default_grouping` (`none` / `work_type` / `delegation` / `risk` / `project`), `badge_text`
(`short` / `long`), `badge_activity` (bool), `language` (`auto` / `tr` / `en`, default `auto`). `/board` returns the
same settings object.

Every change broadcasts the `plugin.session-board.card.changed` event. The desktop refreshes on it and also polls
every 5 s.

## Tests

```bash
cd ~/.hermes/plugins/session-board
# tests that need fastapi + ruamel use the gateway's venv python (ps / installs/*/environments/*/venv)
PY=$(ls -td ~/.hermes/installs/*/environments/*/venv/bin/python | head -1)
$PY -m unittest discover -s tests -v
node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs
hermes plugins doctor ~/.hermes/plugins/session-board
hermes plugins validate ~/.hermes/plugins/session-board
```
