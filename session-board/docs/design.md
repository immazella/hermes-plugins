# session-board — design record (2026-11-15)

Source: the user's specification (session = unit; badge + Kanban page) + the decisions below.

## User decisions (2026-11-15)
- Backend `dashboard/plugin_api.py` + `dashboard/manifest.json` (Hermes only mounts what is under `dashboard/`;
  `web_server_dashboard.py::_safe_plugin_api_relpath`).
- Route `/session-board`, sidebar label `Kanban` (the built-in Kanban plugin uses `/kanban`).
- Turn end with writes + no tests → `yapay-zekada|duzeltmede / yazildi-test-edilmedi`; the card only moves to review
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
  visible in the tooltip. Sessions without a card sit in the `fikir` column on the board, unclassified.
- Turn start (user message): stage active (`yapay-zekada`, or `duzeltmede` when fixing), substate `okunuyor`.
- The `incelemede → duzeltmede` transition (derived or manual) does `rounds += 1`. `rounds >= 3` → `fikir` +
  `needs_rewrite` ("kriter yeniden yazılmalı", criteria must be rewritten); `session_define` or a manual change
  lifts the lock.
- `okundu-yazilmadi`: the first text stream after reading (`on_stream_delta kind=text` / `on_interim_message`),
  while nothing has been written yet.
- `bilgi-bekliyor`: `clarify` (`on_human_input_request kind=clarify`) or the agent tool. No question-mark heuristic
  on the text.
- `onay-bekliyor`: `on_human_input_request kind=approval|sudo`; returns to the previous substate once resolved.
- `erisim-bekliyor`: `api_request_error` 401/403 or an auth/key pattern in a tool result; the next tool call
  overrides it, the waiting state is kept at turn end.
- Test = a list of command patterns (configurable); `exit_code == 0` → passed.
- Manual `bitti` (drag / menu) = user approval. The agent tool may set `onaylandi` only when the automatic condition
  holds (risk dusuk + verification test + tests passed in this turn).
- The WIP limit does not reject; it turns the column header to the warning colour (when exceeded: count > limit).
- Settings live in the SQLite `settings` table; the desktop settings page writes them via `ctx.rest`.
- Archived sessions: `session.list` already excludes them; with "Show archived" on, archived sessions that have a
  card come from `state.db` (read-only, metadata only).

## Out of scope
- Copying session content; changing core files; integration with the built-in Kanban.
