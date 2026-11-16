# session-board — design record (2026-11-15)

Source: the user's specification (session = unit; badge + Kanban page) + the decisions below.

## User decisions (2026-11-15)
- Backend `dashboard/plugin_api.py` + `dashboard/manifest.json` (Hermes only mounts what is under `dashboard/`;
  `web_server_dashboard.py::_safe_plugin_api_relpath`).
- Route `/session-board`, sidebar label `Kanban` (the built-in Kanban plugin uses `/kanban`).
- Turn end with writes + no tests → `with-ai|fixing / written-not-tested`; the card only moves to review
  once tests run, or by hand.
- The user restarts the gateway by hand.

## Approaches
1. **Chosen:** a combined package (agent half + `dashboard/` REST + `desktop/plugin.js`), a single SQLite
   (`plugin-data/session-board/data.db`), rules in one place in Python; the desktop reads rule violations from the
   REST 409 response.
2. Duplicating the rules in JS as well — rejected: two sources drift apart.
3. Keeping state in `ctx.storage` — rejected: agent hooks cannot see it.

## Architecture
- `session_board_core/` (pure Python, no dependency on hermes):
  - `rules.py` — stages, substates, label values, `validate_labels`, `validate_transition`,
    `stage_for_substate`, `is_stale`.
  - `store.py` — SQLite (cards, turns, aliases, settings); `Store(conn, now=..., on_change=...)`.
  - `deriver.py` — state derivation from hook events (`Deriver(store)`), tool classification.
- `__init__.py` — `register(ctx)`: hooks → `Deriver`, 3 tools, skill.
- `dashboard/plugin_api.py` — `/board`, `/cards/{id}/stage|substate|labels`, `/settings`.
- `desktop/plugin.js` — badge (`SESSION_ROW_AREAS.trailing`), route + nav, settings page.
- Live updates: `broadcast_plugin_event('session-board','card.changed')` → `host.onEvent`; as a fallback a 5 s
  `useQuery` poll.

## My decisions (can be corrected)
- Card key = durable lineage root. `post_compaction` writes `aliases(new→root)`. The desktop tries the root first,
  then the tip id from `session.list`.
- A card is only opened by `pre_llm_call` and only while `parent_session_id` is empty (subagent sessions open no
  card; they are listed under the parent card — see `docs/superpowers/specs/2026-11-15-subagents-design.md`).
- Unclassified = `delegation/risk/verification` empty. The badge shows a faded "unclassified"; the derived state is
  visible in the tooltip. Sessions without a card sit in the `idea` column on the board, unclassified.
- Turn start (user message): stage active (`with-ai`, or `fixing` in a correction round), substate `reading`.
- The `in-review → fixing` transition (derived or manual) does `rounds += 1`. `rounds >= 3` → `idea` +
  `needs_rewrite` ("acceptance criteria must be rewritten"); `session_define` or a manual change
  lifts the lock.
- `read-not-written`: the first text stream after reading (`on_stream_delta kind=text` / `on_interim_message`),
  while nothing has been written yet.
- `awaiting-info`: `clarify` (`on_human_input_request kind=clarify`) or the agent tool. No question-mark heuristic
  on the text.
- `awaiting-approval`: `on_human_input_request kind=approval|sudo`; returns to the previous substate once resolved.
- `awaiting-access`: `api_request_error` 401/403 or an auth/key pattern in a tool result; the next tool call
  overrides it, the waiting state is kept at turn end.
- Test = a list of command patterns (configurable); `exit_code == 0` → passed.
- Manual `done` (drag / menu) = user approval. The agent tool may set `approved` only when the automatic condition
  holds (risk low + verification test + tests passed in this turn).
- The WIP limit does not reject; it turns the column header to the warning colour (when exceeded: count > limit).
- Settings live in the SQLite `settings` table; the desktop settings page writes them via `ctx.rest`.
- Archived sessions: `session.list` already excludes them; with "Show archived" on, archived sessions that have a
  card come from `state.db` (read-only, metadata only).

## Session files tab (2026-11-16)
Spec: `docs/superpowers/specs/2026-11-16-session-files-design.md`. `session_files` table (root_id, path, kind,
first/last_at, count; kind never downgrades created > edited > media), filled by the write/patch hooks and `MEDIA:` in
`post_llm_call`; created as an optional table (like indexes) so an old DB opened under a held write lock still opens.
REST `GET /files/{id}`, `POST /files/{id}/open` (exact-match whitelist → VS Code). Desktop: `panes` contribution
`files`, right placement, center-docked into the Files zone, following `host.state.focusedStoredSessionId`.

## Out of scope
- Copying session content; changing core files; integration with the built-in Kanban.
