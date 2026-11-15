# Live action, progress and plan step — short design

## Goal (in the user's words)
"I really want to know what it is doing": what the session is doing **right now**, **how far it has got** and, if it
works from a plan, **which step of the plan it is on** should be visible symbolically — on the Kanban card **and** on
the session badge in the sidebar. Today the badge only shows one of 10 fixed substates ("writing", "no tests"…).

## Approaches
- **A — Tool events + Hermes `todo_list` (chosen, user decision 2026-11-15).** The live action is derived from the
  tool arguments and the plan from the `todo_list` result; the agent does not need to report anything extra.
- B — A + parsing `docs/superpowers/plans/*.md`: ties the plugin to a file format; superpowers already makes the
  agent open a todo per task.
- C — The agent reports via a `session_progress` tool: if the agent forgets, the information goes stale, and every
  report is an extra tool call.

## Format (user decision 2026-11-15: no emoji)
Activities are plain text: `test yazıyor: test_api.py` (writing tests: test_api.py), `test koşuyor 119/119 ✓`
(running tests 119/119 ✓). Only single-character typographic marks remain for plan steps (●◐○✕) and test/subagent
results (✓ ✗ ⟳ ?); `‖` replaces ⏸ for subagents.

## What is visible
**Sidebar badge (narrow, ~110 px):** while the agent works, `symbol + target` instead of the substate text, plus
`· 3/5` when there is a plan: `plugin.js · 3/5`, `119/119 ✓`, `store.py`, `git commit`, `GLiNER Türkçe`. Waiting
states (approval?/info?/access?) and review/approved states **take precedence** — they look exactly as they do today.
When the turn ends the badge returns to the substate (review, no tests…).

**Kanban card:** three lines.
```
düzenliyor: desktop/plugin.js            (while working; otherwise "son: 119/119 ✓ · 3 dk önce")
Plan ●●●◐○  3/5 · Görev 4: Masaüstü listesi  (when there is a todo_list)
Bu tur: 4 dosya · 119/119 ✓ · 18 araç · 12 dk
```
(editing: desktop/plugin.js / last: … · 3 min ago; Plan … · Task 4: desktop list; This turn: 4 files · … · 18 tools
· 12 min.)

**Tooltip (badge and card):** substate + the full list of plan steps (●/◐/○/✕) + a timeline of the last 8 actions.

## What is "writing" writing? (user request 2026-11-15: "like 'writing tests'")
Edits (patch, write_file) are turned into a verb by file path; the first match wins:
| Path | Badge (stored verb → English) |
|---|---|
| `tests/`, `test_*.py`, `*_test.py`, `*.test.*`, `*.spec.*`, `__tests__/` | test yazıyor (writing tests) |
| `docs/**/plans/**` | plan yazıyor (writing a plan) |
| `docs/**/specs/**`, `*design*.md` | tasarım yazıyor (writing a design) |
| `*.md`, `*.txt`, `*.rst`, `README*` | doküman yazıyor (writing docs) |
| `*.json`, `*.yaml`, `*.yml`, `*.toml`, `*.ini`, `*.cfg`, `.env*`, `Dockerfile` | ayar yazıyor (writing config) |
| `*.css`, `*.scss`, `*.html`, `*.svg` | arayüz yazıyor (writing UI) |
| other code extensions (py, js, ts, tsx, go, rs, …) | kod yazıyor (writing code) |
| everything else | dosya yazıyor (writing a file) |

The same distinction applies to commands: test pattern → test koşuyor (running tests; `119/119 ✓` when done),
`git` → git commit/push…, build (`build`, `tsc`, `vite build`) → derliyor (building), install
(`pip/npm install`) → kuruyor (installing), server start (`run`, `dev`, `serve`, `uvicorn`) → başlatıyor
(starting), otherwise → the first two words.
Badge text setting (`short`/`long`, existing setting): **short** → `test yazıyor · 3/5`; **long** →
`test yazıyor: test_api.py · 3/5`. The first line of the card always shows the target as well.

## Activity classes (symbol → source)
reading (read_file, search_files: file name / pattern) · editing (patch, write_file: file name) ·
test (a test pattern in terminal; when done `passed/total ✓|✗`, if no counts are found ✓/✗ by exit code) ·
command (terminal: first 1–2 words, e.g. `git commit`, `npm run build`) · running code (execute_code) ·
researching (web_search/web_extract: query or domain) · browser (browser_*) · subagent (delegate_task) ·
question (clarify) · skill (skill_view: name) · plan (todo_list) · other tools: the tool name.
Test result parsing: unittest (`Ran N` + `OK`/`FAILED (failures=, errors=)`), pytest (`x passed, y failed`),
node:test (`ℹ pass/fail`), jest/vitest (`Tests: … passed, … total`).

## Out of scope / unwanted
- Command or file contents are never stored; only the first two words of a command, only the file name / ≤40
  characters for targets. Pieces containing `KEY=`, `token`, `--password` etc. are never written.
- Stage/substate rules do not change; activity is display only.
- The board is not refreshed extra on every tool (the existing card update already broadcasts; no extra broadcast).

## My decisions (can be corrected)
- **Plan source:** the *result* of `todo_list` (list + statuses; covers merge correctly). When the list is fully
  done/emptied the plan line stays as "✓ plan done 5/5" until the end of the turn; on the next user message the
  finished list is hidden.
- **Agent rule:** "for work with 3+ steps use todo_list and keep step statuses current" is added to the
  system-prompt section (within the 600-character limit; effective in new sessions).
- **Store:** `activity` (last action JSON) and `plan` (JSON) columns on cards; turn counters on the `turns` table
  (files, tool count, last test, turn start); a new `activity_log` table (last 20 rows per session).
- **Subagents:** the "last tool" on a subagent row uses the same symbol+target format.
- **Setting:** "Show the live action on the badge" (on by default).

## Tests
Classifier (tool + arguments → symbol/target, secret masking), test output parser, deriver/hooks (todo result →
plan; turn counters; turn-end cleanup), API (`/board` fields), node (badge precedence, card lines, tooltip). The
existing 119 Python + 15 node tests keep passing.
