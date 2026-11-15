# session-board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]`.

**Goal:** A Hermes plugin that keeps a stage/substate/labels per session, shows a badge in the left sidebar and a
Kanban on the `/session-board` route.
**Architecture:** Pure Python core (`session_board_core`: rules/store/deriver) → the agent hooks and
`dashboard/plugin_api.py` use the same SQLite; `desktop/plugin.js` renders via REST + gateway RPC.
**Tech Stack:** Python 3.14 stdlib (sqlite3, unittest), FastAPI (present in the gateway), plain ESM +
`@hermes/plugin-sdk`.
**Spec:** `docs/design.md` + the user's specification.

## Global Constraints
- Stages: `fikir, tanimli, yapay-zekada, incelemede, duzeltmede, bitti`.
- Substates: active `okunuyor, okundu-yazilmadi, yaziliyor, yazildi-test-edilmedi`; waiting `onay-bekliyor,
  bilgi-bekliyor, erisim-bekliyor`; review `yazildi-incelenmedi, duzeltme-istendi`; done `onaylandi`.
- Labels: delegation `ben|yz-destekli|yz-yapar-ben-onaylarim|otonom`; risk `dusuk|orta|yuksek`;
  verification `test|goz|kaynak|uzman`; work_type `kod|arastirma|veri|yazi|tasarim`.
- Defaults: WIP(incelemede)=3, staleness threshold=15 min, grouping=none, badge=short.
- Core Hermes files do not change; JS only imports `@hermes/plugin-sdk`, `react`, `react/jsx-runtime`;
  no hard-coded colours (`var(--ui-*)`).
- Tests use stdlib `unittest` (no pytest in the venv).

## Review Focus
1. A new session id after compaction → must write to the root card (alias).
2. Subagent sessions must not open cards.
3. While manual_override is on no hook may overwrite the card; the next user message must lift the lock.
4. When an approval/information wait is resolved, the previous substate must come back.
5. Rule rejection → 409 + a Turkish reason; the desktop must show it on the card.

---

### Task 1: rules.py — constants + rule validation
Files: `session_board_core/rules.py`, `tests/test_rules.py`
Produces: `STAGES, SUBSTATES, ACTIVE_SUBSTATES, WAITING_SUBSTATES, LABEL_VALUES,
validate_labels(card:dict, changes:dict)->str|None` (error text or None),
`validate_transition(card, to_stage, *, actor:'user'|'agent'|'auto', tests_passed=False)->str|None`,
`stage_for_substate(card, substate)->str`, `is_stale(card, now, minutes)->bool`, `is_classified(card)->bool`.
Tests (each rule passes + is rejected): yuksek+otonom rejected / orta+otonom passes; with yuksek, bitti from outside
incelemede rejected / from review passes; automatic bitti dusuk+test+passed passes / orta rejected / tests did not
pass rejected; the agent cannot set bitti / the user can; stale 16 min true / 14 min false / other substate false.

### Task 2: store.py — SQLite store
Files: `session_board_core/store.py`, `tests/test_store.py`
Produces: `Store(conn, now=time.time, on_change=None)`; `get(sid)`, `ensure(sid)`, `update(sid, **fields)`,
`resolve(sid)`, `add_alias(new, old)`, `turn(sid)`/`set_turn(sid, **f)`/`reset_turn(sid)`,
`settings()`/`set_settings(dict)`, `apply_user_stage/substate/labels(sid, ...)->(card, error)`,
`count_stage(stage)`, `all_cards()`. When the substate changes `update` writes `substate_changed_at`; the
`rounds>=3` rule and the `incelemede→duzeltmede` rounds increment are applied in one place (`_transition`).

### Task 3: deriver.py — automatic derivation
Files: `session_board_core/deriver.py`, `tests/test_deriver.py`
Produces: `Deriver(store)` methods `on_user_message(session_id, parent_session_id=None, model=None)`,
`on_tool_start(session_id, tool_name, args)`, `on_tool_end(session_id, tool_name, args, result)`,
`on_text(session_id)`, `on_human_input(session_id, kind, request_id)`, `on_human_input_resolved(session_id, request_id)`,
`on_api_error(session_id, status_code)`, `on_turn_end(session_id)`, `on_compaction(old, new)`.
One scenario test per derivation rule + override + subagent + alias.

### Task 4: agent half — plugin.yaml, __init__.py, tools, skill
Files: `plugin.yaml`, `__init__.py`, `session_board_core/tools.py`, `skills/session-board/SKILL.md`,
`tests/test_tools.py`
Tools: `session_set_substate(substate, note?)`, `session_classify(delegation, risk, verification, work_type?)`,
`session_define(acceptance_criteria, context_refs)`; handler `(args, session_id=None)` → JSON string.

### Task 5: REST — dashboard/plugin_api.py
Files: `dashboard/manifest.json`, `dashboard/plugin_api.py`, `dashboard/dist/index.js`, `tests/test_api.py`
Routes: `POST /board {ids, include_archived}`, `POST /cards/{id}/stage|substate|labels`, `GET/PUT /settings`.
Rejection → 409 `{detail: reason}`.

### Task 6: desktop/plugin.js
Badge + menu, the `/session-board` page (columns, swimlanes, filters, DnD, live refresh), settings page.
Test: `tests/desktop_smoke.test.mjs` (node, fake SDK) — the module loads, register records the expected areas,
pure helpers (grouping/filter/duration) are correct.

### Task 7: delivery
README; `hermes plugins doctor/validate`; `hermes plugins enable session-board`; a screenshot on the fake-SDK page;
a real screenshot once the user restarts the gateway and turns on the desktop half.
