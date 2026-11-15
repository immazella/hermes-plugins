# Showing subagents on the Kanban card — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Subagents are listed with status, goal and duration on the card of the parent session they belong to.

**Architecture:** A new `subagents` table (Store) is filled by the `subagent_start`/`subagent_stop`/`pre_tool_call`
hooks. REST `/board` performs the backfill from `state.db` (idempotent, `INSERT OR IGNORE`) and the stuck-row
reconciliation and returns a `subagents` field. The desktop draws a list on the card + a badge suffix.

**Tech Stack:** Python 3 stdlib (sqlite3, unittest), FastAPI TestClient, plain ESM + node:test.

**Spec:** `docs/superpowers/specs/2026-11-15-subagents-design.md`

## Global Constraints
- A subagent does not change the parent card's stage/substate; it opens no card; it does not count towards WIP.
- `state.db` is read-only (`mode=ro`).
- Status values (internal): `running`, `completed`, `failed`, `interrupted`, `unknown`. Symbols: ⟳ ✓ ✗ ⏸ ?.
- Summary at most 300 characters; the goal text is stored in full and shortened in the UI.
- Hook adapters never raise (the existing `safe` wrapper).

## Review Focus
- Subagents of a session whose parent has no card (unclassified) are still listed → API test.
- A nested subagent (parent = another subagent's session) attaches to the top root → store test.
- `subagent_stop` arrives first / `start` never arrives → the row is still created with the correct status → store
  test.
- A `running` row whose `state.db` session has `ended_at` → `unknown` → API test.
- A parent with a compaction alias → the root is resolved with `store.resolve` → store test.

---

### Task 1: Store — the `subagents` table and queries

**Files:** Modify `session_board_core/store.py`; Test `tests/test_subagents.py` (new)

**Interfaces — Produces:**
- `Store.subagent_started(child_id: str, *, parent_id: str, subagent_id: str|None=None, parent_subagent_id: str|None=None, role: str|None=None, goal: str="", started_at: float|None=None) -> dict`
- `Store.subagent_stopped(child_id: str, *, parent_id: str|None=None, status: str, summary: str|None=None, duration_ms: int|None=None, tool_count: int|None=None) -> dict`
- `Store.subagent_tool(child_id: str, tool_name: str) -> bool` (False when there is no row)
- `Store.is_subagent(session_id: str) -> bool`
- `Store.subagents_for(ids: Iterable[str]) -> dict[str, list[dict]]` (key: the requested id; the root is resolved; ordered by `started_at`; `depth` on each row)
- `Store.import_subagent(row: dict) -> bool` (`INSERT OR IGNORE`, backfill)
- `Store.mark_subagents_unknown(child_ids: Iterable[str]) -> int` (only `running` rows)

- [ ] Step 1: Tests: start → running row, root=resolve(parent); stop → status/summary[:300]/duration/ended_at; start without stop and stop without start; nested (grandchild → root, depth 2); aliased parent; `subagent_tool` counter+last_tool; `import_subagent` never overwrites an existing row; `mark_subagents_unknown` only changes running rows; `subagents_for` also works for ids without a card.
- [ ] Step 2: `python -m unittest tests.test_subagents -v` → FAIL.
- [ ] Step 3: Add the `subagents` table (the columns from the spec) to the schema + the methods. Root: if the parent is a subagent its `root_id`, otherwise `resolve(parent)`; depth = parent depth + 1 (a root's child is 1). `_changed(root_id)` on every write.
- [ ] Step 4: All unittests → PASS. Step 5: commit `feat(store): subagents table`.

### Task 2: Hooks and Deriver

**Files:** Modify `session_board_core/deriver.py`, `session_board_core/hooks.py`, `plugin.yaml` (hooks list); Test `tests/test_subagents.py`, `tests/test_register.py`

**Interfaces — Consumes:** Task 1 methods. **Produces:** `Deriver.on_subagent_start(**kw)`, `Deriver.on_subagent_stop(**kw)`; hooks `subagent_start`, `subagent_stop`.

- [ ] Step 1: Tests: Hermes kwargs (`parent_session_id, child_session_id, child_subagent_id, parent_subagent_id, child_role, child_goal`) → row; stop kwargs (`child_status, child_summary, duration_ms, tool_call_history`) → status + `tool_count=len(history)`; `pre_tool_call` in the child session → no card is opened, `last_tool` is updated, the parent card's substate does not change; no `child_session_id` → silent no-op; the register test sees the new hooks.
- [ ] Step 2: FAIL. Step 3: implement (try `store.subagent_tool` at the start of `on_tool_start`; return if True). Unknown `child_status` → `unknown`.
- [ ] Step 4: PASS. Step 5: commit `feat: subagent hooks`.

### Task 3: REST — backfill, reconciliation, `/board.subagents`

**Files:** Create `session_board_core/backfill.py`; Modify `dashboard/plugin_api.py`; Test `tests/test_api.py`

**Interfaces — Produces:** `backfill.sync_from_state(store: Store, conn: sqlite3.Connection, ids: list[str]) -> None`; `subagents: {id: [row]}` in the `/board` response.

- [ ] Step 1: Tests (`parent_session_id, ended_at, message_count` columns + a `messages(session_id, role, content, id)` table added to `make_state_db`): a child titled `Subagent: X` → goal `X`, summary = last assistant message[:300], `ended_at` set → `completed`, missing → `unknown`; a live row is never overwritten; `running` + `ended_at` → `unknown`; a list is returned for a parent without a card; no `state.db` → `subagents: {}`.
- [ ] Step 2: FAIL. Step 3: `sync_from_state` reads the subtree of the ids (BFS over parent_session_id), `import_subagent` + `mark_subagents_unknown`; the board handler opens a ro connection like `_session_meta`.
- [ ] Step 4: PASS. Step 5: commit `feat(api): subagents in board + backfill`.

### Task 4: Desktop — card list and badge suffix

**Files:** Modify `desktop/plugin.js`; Test `tests/desktop_smoke.test.mjs`

**Interfaces — Consumes:** `/board.subagents`. **Produces (export):** `SUBAGENT_ICON`, `subagentCounts(list) -> {total, done, running, failed}`, `subagentLine(row, now) -> string`; `buildItems` adds `subagents: []` to every item (looked up via the root + idsOf).

- [ ] Step 1: node tests: `buildItems` attaches the subagent list; `subagentCounts`; `subagentLine` shows `⟳ … · terminal` while running and the duration when done; the card render has the text `Alt ajanlar 2/3` (Subagents 2/3) and `+k daha` (+k more) beyond 5; RowBadge shows `⟳2` while running>0.
- [ ] Step 2: FAIL. Step 3: a `SubagentList` component (10px indent per `depth`, tooltip: full goal, role, summary) under KanbanCard; a suffix next to RowBadge.
- [ ] Step 4: PASS. Step 5: commit `feat(desktop): subagent list on cards`.

### Task 5: Docs, full verification, live load

- [ ] README "Subagents" section + a row in the state table; next to the "subagents open no card" note in design.md, the list information.
- [ ] All tests: `$PY -m unittest discover -s tests -v`, node smoke, `hermes plugins doctor`, `hermes plugins validate` → clean.
- [ ] Reload the plugin in the gateway; call `/board` against the real `state.db` and verify that 4 subagents come back for a real session that used subagents.
- [ ] Commit `docs: subagents`.
