# All-Sessions Background Processes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The right-panel "Arka plan / Background" tab lists background processes of **all** sessions with session title, project, running time and a one-line description (agent-written via a new tool, rule-based fallback).

**Architecture:** Extend `session_processes` with `description` and `project`; the agent records a description with a new `session_process_note` tool (fallback `procs.describe`). A new `GET /processes` returns all sessions' running + last-24 h finished rows joined with state.db session titles. The desktop pane is redesigned after the approved mockup and the session row badge shows a running count.

**Tech Stack:** Python 3 stdlib + sqlite3, FastAPI router, React via `@hermes/plugin-sdk`, unittest + node:test.

**Spec:** `docs/superpowers/specs/2026-11-21-all-processes-design.md` (mockup `docs/screenshots/all-processes-mockup.png`).

## Global Constraints

- Branch `feat/all-processes` (from `feat/session-files` cf553ad). Do not touch `~/.hermes/plugins` (installed copy).
- Python tests: `unset PYTHONPATH; PY=$(ls -t ~/.hermes/installs/*/environments/*/venv/bin/python | head -1); cd session-board && $PY -m unittest discover -s tests`. Node: `cd session-board && HERMES_AGENT_DIR=~/.hermes/hermes-agent/apps/desktop node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs`. `LockContention.test_repeated_opens_while_locked_stay_fast` is flaky on main too — ignore only that one.
- `session_processes` stays optional; new columns are added to an existing table with `ALTER TABLE … ADD COLUMN` without making the table required (a missing table must still not block startup).
- Description ≤ 80 characters (trimmed, single line); finished rows are listed for 24 h (`86400` s) after `ended_at`.
- TR/EN copy: header TR "Tüm sohbetler · {n} çalışıyor" / EN "All sessions · {n} running"; filter TR "Hepsi"/"Bu sohbet", EN "All"/"This session"; groups TR "Çalışıyor"/"Son bitenler", EN "Running"/"Recently finished"; current tag TR "bu sohbet"/EN "this session"; since TR "{dur} · başlangıç {HH:MM}" / EN "{dur} · since {HH:MM}" (avoids Turkish suffix harmony on clock times); footer TR "Biten işler 24 saat listede kalır." / EN "Finished processes stay listed for 24 hours."; Open button "Aç :{port}" / "Open :{port}".
- Stop keeps its existing per-session verification (`POST /processes/{session_id}/stop`); the pane calls it with the row's own `session_id`.

## Review Focus

1. A process without a description (older rows, tool not called) → fallback text, never blank (Task 1 + Task 3 tests).
2. A session missing from state.db (deleted/other profile) → row still listed with empty title, no 500 (Task 3).
3. `session_process_note` for a proc_id of another session → refused, nothing written (Task 2).
4. Rows finished > 24 h ago disappear; running rows never disappear regardless of age (Task 3).
5. Stop from the all-sessions list uses the row's session, not the focused one (Task 4 test).

---

### Task 1: Data — columns, project, fallback description

**Files:** Modify `session_board_core/procs.py`, `session_board_core/store.py`, `session_board_core/deriver.py`; Test `tests/test_session_processes.py` (new classes `Describe`, `StoreAll`).

**Interfaces — Produces:**
- `procs.project_of(cwd: str | None) -> str` — git top-level basename (`git -C cwd rev-parse --show-toplevel`, timeout 2 s), else `basename(cwd)`, else `""`.
- `procs.describe(command: str, project: str) -> str` — rules from the spec (uvicorn/gunicorn/flask run/`manage.py runserver` → "{p} web sunucusu"; `vite`/`npm|pnpm|yarn run dev`/`next dev` → "{p} geliştirme sunucusu"; `pytest`/`unittest`/`node --test`/`npm test` → "{p} testleri"; `celery`/`worker`/`rq` → "{p} arka plan işçisi"; `python x.py` → "{p} · x.py"; else first word of the command (basename) "{p} · {word}"); when project is "" drop the "{p} " / "{p} · " prefix sensibly. Leading `cd … &&`, `unset …;`, `exec`, `env VAR=…`, `.venv/bin/` prefixes are skipped. Result ≤ 80 chars.
- Store: columns `description TEXT`, `project TEXT` on `session_processes`; `record_process(session_id, proc, pid_start)` also stores `proc.get("project")`; `set_description(session_id, proc_id, text) -> bool` (only if the row belongs to that session's root; trims to 80, single line); `processes_all(now: float, keep_s: float = 86400, limit: int = 200) -> list[dict]` = running rows + rows with `ended_at >= now - keep_s`, newest `started_at` first, each dict additionally carrying `root_id`, `description`, `project`.
- Deriver `_procs_end` sets `proc["project"] = procs.project_of(proc["cwd"])` before recording.

- [ ] Step 1: failing tests — `Describe`: uvicorn line from this project (`cd ~/x && unset PYTHONPATH; exec .venv/bin/python -m uvicorn app.main:app --port 8765`, project "is-basvuru-asistani") → "is-basvuru-asistani web sunucusu"; pytest → "… testleri"; `python bench.py --x` → "Maskeleme · bench.py"; unknown `sleep 30` with "" project → "sleep"; length ≤ 80. `project_of` on a temp git repo subdir → repo name; on non-git temp dir → its basename; None → "". `StoreAll`: columns added to a DB created with the previous schema (create the old table by hand, open Store, assert columns exist); `set_description` refuses other session; `processes_all` includes running old row, excludes row ended 25 h ago, includes row ended 1 h ago.
- [ ] Step 2: run → FAIL. Step 3: implement. Step 4: PASS + full suite. Step 5: commit `feat(session-board): process description and project columns`.

### Task 2: `session_process_note` tool + guidance

**Files:** Modify `session_board_core/tools.py` (schema + handler), `__init__.py` (guidance sentence, `max_chars` raised to fit, e.g. 800); Test `tests/test_session_processes.py` class `NoteTool` (+ existing register test if it counts tools).

**Interfaces — Consumes:** `store.set_description`. **Produces:** tool `session_process_note` params `proc_id` (string, required), `description` (string, required, "≤80 chars: what the process is for, e.g. 'İş Başvuru Asistanı web arayüzü'"); handler returns the same `_ok`/error JSON shape as the other tools; error when no such process in this session. Guidance sentence (English, appended): "After starting a background process (terminal background=true), call session_process_note(proc_id, description) with a ≤80-char description of what it is for."

- [ ] Steps: failing tests (writes for own session; refuses foreign proc_id → error, nothing written; empty description → error; guidance text contains `session_process_note` and fits `max_chars`) → FAIL → implement → PASS + full suite → commit `feat(session-board): session_process_note tool`.

### Task 3: REST `GET /processes` (all sessions)

**Files:** Modify `dashboard/plugin_api.py`; Test `tests/test_api.py` class `AllProcessesApi`.

**Interfaces — Consumes:** `store.processes_all`, `_session_meta`, existing `_live_process` logic. **Produces:** `GET /processes` → `{"processes": [{proc_id, session_id, session_title, project, description, command, cwd, dir, started_at, ended_at, exit_code, state, ports, pid}], "running": <int>}`; `session_id` = row `root_id`; `project` = stored project or session meta project; `description` = stored or `procs.describe(command, project)`; live state/ports/write-back exactly as the per-session route (reuse, do not duplicate). Order: running first (newest start first), then finished (newest end first). Route must be registered so it does not collide with `/processes/{session_id}`.

- [ ] Steps: failing tests (two sessions with real `sleep 30` children → both listed with titles from a fake state.db / patched `_session_meta`, `running == 2`; missing session meta → `session_title == ""`, 200; fallback description when none stored; finished-25h row absent) → FAIL → implement → PASS + full suite → commit `feat(session-board): list background processes of all sessions`.

### Task 4: Desktop pane redesign + row badge count

**Files:** Modify `desktop/plugin.js` (ProcessesPane → all-sessions layout per mockup; MESSAGES tr/en per Global Constraints; RowBadge shows green running count for that session from the shared all-processes query); Test `tests/desktop_smoke.test.mjs`; preview `tools/preview/session-board/session-processes.{js,html}` + `shoot-session-processes.mjs` updated; screenshot `docs/screenshots/session-processes.png` regenerated; README row/section updated.

**Interfaces — Consumes:** Task 3 shape. Query key `[...QK, 'procs-all']`, refetch 3000 ms. Filter state local (default All); "This session" filters by `session_id === focused`. Stop calls `stopSessionProcess(row.session_id, row.proc_id)`.

- [ ] Steps: failing node tests (header count text; groups; current-session tag only on focused session's rows; filter "Bu sohbet" hides other sessions' rows; description bold + command line + "Aç :8765"; stop POSTs to `/processes/<row session>/stop`; RowBadge renders "1" for a session with one running process and nothing for none) → FAIL → implement → PASS (node + full Python) → regenerate preview screenshot (TR, light) and look at it → commit `feat(session-board): all-sessions background pane`.

### Final verification
Full Python + node green; branch review; report; merge into `feat/session-files` and re-sync installed copy only with the user's go-ahead.
