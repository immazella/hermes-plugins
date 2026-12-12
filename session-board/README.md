# session-board

A Kanban for Hermes Desktop where the unit is a *session*. Agent hooks move each card through
`idea → defined → with-ai → in-review → fixing → done` and set a substate such as "reading", "writing", "written, not tested" or "waiting for approval". A badge shows that state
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
| **Session files** (right panel, next to Files). Files the open session wrote, edited or shared (`MEDIA:`), newest first; a click opens the file in VS Code. ![session files](docs/screenshots/session-files.png) | **Background** (right panel, next to Session files). Background processes of all sessions, running first: what each one is (the agent's `session_process_note`), project · session, running time, command; **Open :port** and **Stop** while running; filter All / This session. ![background processes](docs/screenshots/session-processes.png) |

## What it does

A session Kanban for Hermes Desktop. The unit is the **session** (conversation). Two surfaces:

1. **Session row badge:** a substate chip on every session row in the left sidebar. Its colour comes from the
   stage; sessions awaiting approval, information or access are shown in yellow/red and bold. The state can be
   read from the text as well, without colour. While the model works the badge shows the live action
   ("writing tests · 2/4"; Turkish UI: "test yazıyor · 2/4") and takes that action's group colour. Hovering opens the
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
- 17 one-word groups (stored id in brackets): Read (`read`), Code (`code`), Specs — writing test files (`specs`),
  Test — test runs (`test`), Docs (`docs`), Git — inspection (`git`), Commit — changes + push/pull (`commit`), Build
  (`build`), Run (`run`), Web (`web`), Image (`image`), Thinking (`thinking`), Plan (`plan`), Ask (`ask`), Agent
  (`agent`), Memory (`memory`), Other (`other`).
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

**Auto** (the default) follows the computer's system language: on macOS the first entry of the preferred languages
(`defaults read -g AppleLanguages`), otherwise `AppleLocale`, the `LC_ALL` / `LC_MESSAGES` / `LANG` environment, then
Python's locale. Turkish (`tr*`, or Windows-style `Turkish_…`) gives the Turkish UI, anything else English; if
nothing usable is found it is `null` and Auto uses the Hermes Desktop app language. The backend detects it once per
process (off the server's event loop) and returns it as `system_language` from `/board` and `/settings`. Override it in
**Settings → Plugins → Session Board → Language** (`Auto / Türkçe / English`); the choice is stored in the backend
setting `language` (`auto` | `tr` | `en`, default `auto`).

- Internal identifiers — stages such as `with-ai`, substates such as `written-not-tested`, label values such as
  `ai-assisted`, activity verbs such as `writing tests` and group ids such as `read` — are English **data keys**.
  They are stored in `data.db` and used by the tools and REST API; only the UI translates them.
- **Turkish aliases:** earlier versions used Turkish identifiers (`yapay-zekada`, `yuksek`, `otonom`,
  `bilgi-bekliyor`, …). Every tool argument and REST body still accepts them and normalizes them to the English id;
  responses are always English. The full old → new table is in `session_board_core/ids.py`.
- **One-time migration:** when the plugin opens a database from an earlier version (`PRAGMA user_version` < 2) it
  takes the write lock (waiting at most 0.5 s), then copies the database with the SQLite backup API to
  `data.db.bak-v1-<unix time>` in the same folder (exactly one backup: an existing `data.db.bak-v1-*` is reused),
  rewrites the stored identifiers (stages, substates, labels, notes, activity verbs/groups, waiting state, subagent
  last tool) to English in the same transaction and sets `user_version = 2`. Unknown values are left as they are.
  If another process holds the lock, nothing is written (no backup) and the migration is retried on the next open or
  within 5 minutes. If anything fails, the transaction is rolled back, the old data stays and the next attempt tries
  again. To undo, stop the gateway and copy the backup back over `data.db`.
- **Mixed versions:** a process still on the old version (gateway or CLI not restarted) may keep writing Turkish ids.
  Every read normalizes them to English (board, rules, automatic updates), and every open (and at most every
  5 minutes) rewrites any it finds. The desktop also maps its requests back to the Turkish ids when the backend is
  an old version (its `/board` response has no `system_language`).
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
| `session_classify` | `delegation`, `risk`, `verification`, `work_type?` (values in [Labels](#labels)) | When starting new work, before the first reply. `high` + `autonomous` is rejected. |
| `session_define` | `acceptance_criteria`, `context_refs[]` | Right after classifying; verifiable acceptance criteria. The card goes `idea → defined`. |
| `session_set_substate` | `substate`, `note?` | States the hooks cannot see: waiting for information/access, ready for review, etc. `approved` cannot be set. |
| `session_process_note` | `proc_id`, `description` | After starting a background process: a ≤80-char line saying what it is for (Background tab). Only this session's processes. |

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
| `idea` | Idea — not defined yet |
| `defined` | Defined — acceptance criteria written |
| `with-ai` | With the AI — the agent is working |
| `in-review` | In review — waiting for the user's review |
| `fixing` | Fixing — a correction round after review |
| `done` | Done |

Substates (identifier → meaning) and the stages they belong to:

| Stage | Substate | Meaning |
|---|---|---|
| `idea`, `defined` | — | |
| `with-ai`, `fixing` | `reading` | Reading |
| | `read-not-written` | Read, nothing written |
| | `writing` | Writing |
| | `written-not-tested` | Written, not tested |
| (any stage; the stage does not change) | `awaiting-approval` | Awaiting approval |
| | `awaiting-info` | Awaiting information |
| | `awaiting-access` | Awaiting access |
| `in-review` | `written-not-reviewed` | Written, not reviewed |
| | `changes-requested` | Changes requested |
| `done` | `approved` | Approved |

### Labels

| Label | Identifier → meaning |
|---|---|
| `delegation` | `human` the user does it · `ai-assisted` AI-assisted · `ai-does-human-approves` the AI does it, the user approves · `autonomous` autonomous |
| `risk` | `low` reversible · `medium` · `high` irreversible / leaves the machine (publishing, payment, email, deletion) |
| `verification` | `test` tests · `visual` look at the result · `sources` check sources · `expert` ask an expert |
| `work_type` | `code` · `research` · `data` · `writing` · `design` |

### Automatic derivation (hooks)

| Event | Result |
|---|---|
| User message (`pre_llm_call`) | active stage / `reading`; from `in-review` → `fixing`, `rounds += 1`; `manual_override` is cleared |
| Read tool (`pre_tool_call`) | `reading` (if nothing has been written yet) |
| Text stream starts, no writes (`on_stream_delta`, `on_interim_message`) | `read-not-written` |
| Write / edit / command tool | `writing` |
| Turn end (`post_llm_call`): writes, no tests | `written-not-tested` (stage unchanged; moves to review once tests run, or by hand) |
| Turn end: risk `low` + verification `test` + tests passed | `done` / `approved` |
| Turn end: otherwise | `in-review` / `written-not-reviewed` |
| Approval or sudo prompt (`on_human_input_request`) | `awaiting-approval` → back to the previous substate once resolved |
| `clarify` question | `awaiting-info` |
| `api_request_error` 401/403 or an auth/key error in a tool result | `awaiting-access` (kept at turn end) |
| `post_compaction` | the new session id is linked to the lineage root |

The read and write tool lists, test command patterns and access error patterns can be changed in the settings.
Subagent sessions (`parent_session_id` set and no alias) do not open cards.

### Rules

- delegation cannot be `autonomous` while risk is `high`; a `high`-risk session cannot skip `in-review` to reach
  `done`.
- If risk is `low` and verification is `test`, passing tests go straight to `done/approved`. Otherwise `done`
  only happens with the user's approval (drag and drop or the badge menu). The agent tool cannot set `approved`.
- The WIP limit for `in-review` is 3 (configurable). When the count exceeds it, the column header turns to the
  warning colour.
- When `rounds` reaches 3 the card returns to `idea` with the note "acceptance criteria must be rewritten" (shown
  translated in the UI). Automatic derivation does not overwrite the card until `session_define` or a manual change.
- A card staying in `read-not-written` longer than the staleness threshold (15 min) is marked with ⚠.
- A manual change sets `manual_override = true`; the hooks leave that session alone until the next user message.

Rule rejection messages are stable English source texts returned as `detail` / `error` (e.g. `delegation 'autonomous'
is not allowed while risk is 'high'`); the desktop shows them in the active language.

### Session files

A **Session files** tab sits in the desktop's right panel, stacked next to the built-in Files tab. It lists the files
the focused session produced, newest first: name, folder (relative to the session's project, else `~/…`), time and
**new** / **edited** / **shared**. Clicking a row opens the file in VS Code; a file that no longer exists is dimmed and
cannot be clicked.

- Sources: successful `write_file` / `patch` calls (absolute paths from the tool result; **new** when the file did not
  exist before the call or the result lists it under `files_created`) and `MEDIA:` paths in the assistant's final
  reply. Subagent writes go to the parent card; compacted sessions share one list. Terminal-created files are not
  tracked, and sessions from before this feature have no list (no backfill).
- Opening: the backend runs `code <path>` (looked up on PATH, then `/opt/homebrew/bin`, `/usr/local/bin` and the VS Code
  app bundle; otherwise `open -a "Visual Studio Code"`), only for a path recorded for that session.

### Background processes

A **Background** tab (TR: *Arka plan*) sits in the same right-panel zone. It lists the background processes
(`terminal(background=true)`) of **all sessions**, refreshed every 3 s: a header **All sessions · N running**, a filter
**All / This session** (the focused session; default All), then two groups — **Running** and **Recently finished**
(finished processes stay listed for 30 minutes after they end; an empty group is hidden). Each row shows:

- a coloured dot and a bold one-line description — the agent saves it with `session_process_note` right after starting
  the process (≤80 chars); without one, a guess from the command (e.g. "<project> web sunucusu");
- on the right, the running time and start clock (**32 min · since 17:49**), or for finished rows **done · <exit code> ·
  <duration>**, **stopped · <duration>**, **unknown**;
- the project chip and the session title, plus **this session** on the focused session's rows;
- the command (monospace, full text on hover) and the buttons **Open :<port>** (opens `http://127.0.0.1:<first port>`)
  and **Stop** (no confirmation) while running.

Stop is checked against the process's own session: the backend only stops a process recorded for that session whose
PID still has the recorded start time (SIGTERM, to the process group when the PID leads one; SIGKILL after 5 s). The
session row badge shows a small green number — that session's running background processes (same 3 s query, shared).

### Project chats

A **Project chats** tab sits in the same right-panel zone. It always shows **Home** (chats that belong to no project).
The project picker lists your projects and Home; picking a project opens it in its own tab (**Open in tab…**) or in a
new Hermes window whose sidebar is entered in that project (**Open in window…**, also offered for ⌂ Home; refused when
that project or Home is already open in a window). Tabs opened this way are not restored after a restart.

- **New chat** starts a chat in the project you entered in the sidebar (blocked with a hint for other projects).
- **New project**: an inline form (name + folder). The folder is created through `POST /project-folder`, only inside
  your home folder.
- **Delete chat** with an inline confirm. It goes through the core's own `DELETE /api/sessions/{id}` (same fence as
  the sidebar); the core refuses a live chat.

### Row topic tag

`session_define` takes an optional `topic` (1–2 short words) and `purpose`. The topic shows as a muted tag at the head
of the session row, never cut; hovering it shows why the chat was opened (the purpose). Stored in the optional
`card_topics` table.

## REST

| Method | Path | Body |
|---|---|---|
| POST | `/board` | `{ids: [...], include_archived?: bool}` → cards (each card has `groups` / `timeline`: the recent-actions summary), metadata, archived sessions, settings, `subagents: {id: [row]}`, `counts` per stage, `system_language` |
| POST | `/cards/{id}/stage` | `{stage}`; 409 `{detail}` on a rule violation |
| POST | `/cards/{id}/substate` | `{substate}` |
| POST | `/cards/{id}/labels` | `{delegation?, risk?, verification?, work_type?}` (`null` clears) |
| GET | `/files/{id}` | → `{session_id, files: [{path, name, dir, kind (created/edited/media), first_at, last_at, count, exists}]}`, newest first (≤500) |
| POST | `/files/{id}/open` | `{path}` → `{ok, via: code/open}`; 400 no path, 404 not a file of this session, 410 file gone, 503 launch failed |
| GET | `/processes` | → `{processes: [{proc_id, session_id, session_title, project, description, command, cwd, dir, started_at, ended_at, exit_code, state, ports, pid}], running}` — all sessions: running first, then finished in the last 30 min (newest end first) ; `?focus=<id>` adds `focus_root` (the `session_id` that session's rows carry) |
| GET | `/processes/root/{id}` | → `{session_id, root}` — a compaction alias resolved to the id `/processes` rows carry |
| GET | `/processes/{id}` | → `{session_id, processes: [{proc_id, command, cwd, dir, started_at, ended_at, exit_code, state (running/exited/stopped/unknown), ports, pid}]}`, newest first |
| POST | `/processes/{id}/stop` | `{proc_id}` → `{ok: true}`; 400 / 403 / 404 / 409 with `detail` |
| POST | `/project-folder` | `{path}` (absolute or `~`, strictly inside home) → `{path, created}`; 400 / 403 / 409 / 500 |
| POST | `/delete-session` | `{session_id, profile?}` → the core's delete result; 501 when this Hermes has no session delete route |
| GET/PUT | `/settings` | `{settings, system_language}`; PUT takes a partial settings object; 422 on an invalid value |

Settings keys: `wip_limit_review`, `stale_minutes`, `read_tools`, `write_tools`, `test_patterns`,
`access_error_patterns`, `default_grouping` (`none` / `work_type` / `delegation` / `risk` / `project`), `badge_text`
(`short` / `long`), `badge_activity` (bool), `language` (`auto` / `tr` / `en`, default `auto`). `/board` returns the
same settings object. `system_language` (`tr` / `en` / `null`) is not a setting: it is the detected system language, returned
at the top level of `/board` and `/settings` for the Auto choice.

Request bodies may use the old Turkish identifiers (see [Language](#language)); stored values and responses are
English.

Every change broadcasts the `plugin.session-board.card.changed` event. The desktop refreshes on it and also polls
every 5 s.

## Tests

```bash
cd ~/.hermes/plugins/session-board
# tests that need fastapi + ruamel use the gateway's venv python (ps / installs/*/environments/*/venv)
PY=$(ls -td ~/.hermes/installs/*/environments/*/venv/bin/python | head -1)
$PY -m unittest discover -s tests -v
HERMES_AGENT_DIR=~/.hermes/hermes-agent/apps/desktop \
  node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs
hermes plugins doctor ~/.hermes/plugins/session-board
hermes plugins validate ~/.hermes/plugins/session-board
```
