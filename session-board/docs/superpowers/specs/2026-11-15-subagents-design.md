# Showing subagents on the Kanban card — short design

## Goal
When a session runs subagents with `delegate_task`, the Kanban should show which subagents belong to which session,
what work they do and what state they are in right now. Today the plugin skips sessions with `parent_session_id`
entirely; subagent work is invisible on the board.

## Approaches
- **A — A linked task list inside the parent card (chosen, user decision 2026-11-15).** The board does not get
  crowded, WIP does not change; since the parent agent evaluates the subagent's output, approval stays on the parent
  card.
- B — A separate card per subagent: visible, but one session can produce 5 cards; unapproved cards pile up in review.
- C — A by default + a "separate card" option: carries B's problems, unnecessary for now.

## Goals
- On the parent card: a `Subagents 2/3 ✓` summary + a status symbol per row (⟳ running, ✓ completed, ✗ failed,
  ⏸ interrupted, ? unknown), the goal text (shortened), the duration or, while running, the last tool.
- Hovering a row: the full goal, role, the beginning of the result summary (≤300 characters), duration.
- A `⟳2` suffix on the session row badge when subagents are running.
- Nested subagents (a subagent's subagent) attach to the top-level parent card and are shown indented.
- The 6 historical subagent sessions are backfilled once from `state.db`.

## Out of scope / unwanted
- No separate card, approval or labels for subagents.
- Subagent state does **not change** the parent card's stage/substate (the rules stay as they are).
- The subagent's conversation content is not copied; only metadata + the beginning of the summary the hook already
  redacts.

## How (agreed + my decisions)
- **Source:** Hermes' `subagent_start` (parent_session_id, child_session_id, child_subagent_id,
  parent_subagent_id, child_role, child_goal) and `subagent_stop` (child_status, child_summary, duration_ms,
  tool_call_history) hooks. Both synchronous and background delegations fire `subagent_stop` through
  `_finalize_child_results`.
- **Live activity (my decision):** if `pre_tool_call` arrives with a subagent session id no card is opened; only the
  `last_tool` and `tool_count` fields of that subagent's row are updated.
- **Store:** a new `subagents` table (`child_session_id` PK, `root_id`, `parent_session_id`, `subagent_id`,
  `parent_subagent_id`, `depth`, `goal`, `role`, `status`, `summary`, `last_tool`, `tool_count`,
  `started_at`, `ended_at`, `duration_ms`). `root_id` = the parent session's lineage root; if the parent session is
  itself a subagent, its `root_id`.
- **Stuck rows (my decision):** if the gateway crashes, `stop` may never arrive. On a board request, a `running` row
  whose `state.db` session has `ended_at` becomes `unknown`.
- **Backfill (my decision):** on first load (setting key `subagents_backfilled`) the plugin reads sessions in
  `state.db` with `parent_session_id` set and a title starting with `Subagent:`: goal = title (prefix removed),
  summary = beginning of the last assistant message, status = `completed` if `ended_at` is set, otherwise `unknown`.
  Read-only; nothing is written to `state.db`.
- **REST:** `subagents: {requested_id: [rows]}` is added to the `/board` response (including sessions without a card).
- **Desktop:** a list under `KanbanCard` (at most 5 rows, the rest behind `+k more`, opens on click); a summary in the
  tooltip. Clicking a row opens the parent session (subagent sessions are hidden in the sidebar).
- **Tests:** store, deriver/hooks (synthetic kwargs), API (`/board` subagents field, stuck row), backfill (fake
  `state.db`), node smoke (card list + badge suffix). The existing 88 Python + node tests keep passing.

## Left to the implementer
Fine-tuning of the row look (colour, font size) follows the existing card style.
