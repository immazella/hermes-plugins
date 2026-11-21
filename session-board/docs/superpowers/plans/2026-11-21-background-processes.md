# Background Processes Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A right-panel "Arka plan / Background" tab listing the focused session's `terminal(background=true)` processes with live status, port, Open and Stop.

**Architecture:** Hooks (agent process) record each started background process into `data.db` (`session_processes`); `process`/`process_manage` results and `[IMPORTANT: Background process …]` notices update state. The REST side (separate dashboard process) computes live status from the PID + its recorded start time, finds listening ports with `lsof`, and stops only recorded, start-time-verified PIDs.

**Tech Stack:** Python 3 stdlib + sqlite3 (core), FastAPI router (`dashboard/plugin_api.py`), React via `@hermes/plugin-sdk` (`desktop/plugin.js`), unittest + node:test.

**Spec:** `docs/superpowers/specs/2026-11-21-background-processes-design.md`

## Global Constraints

- Branch `feat/session-processes` on top of `feat/session-files` (pane infrastructure). Do not touch the installed copy `~/.hermes/plugins/session-board`.
- Python tests: `PY=$(ls -t ~/.hermes/installs/*/environments/*/venv/bin/python | head -1); cd session-board && $PY -m unittest discover -s tests`. Node: `cd session-board && node --test tests/`.
- `session_processes` is an **optional** table (created like `session_files`: one try, readers tolerate absence).
- Stop: only a `(root, proc_id)` recorded for that session; refuse with 409 when the PID's current start time differs from the recorded one; SIGTERM to the process group when the PID leads its group, else to the PID; SIGKILL after 5 s if alive.
- Desktop: refresh every 3000 ms; tab next to the session files tab (`dock: { pane: 'files', pos: 'center' }`); TR/EN via existing `t()`; empty state TR "Bu sohbette arka planda çalışan iş yok", EN "No background processes in this session".
- Status labels TR/EN: running "çalışıyor"/"running", exited "bitti"/"done", stopped "durduruldu"/"stopped", unknown "bilinmiyor"/"unknown".
- Tool names: start = `terminal` with `background` truthy; management = `process` or `process_manage` (both).

## Review Focus

1. PID reused after the process died → row must not show running and Stop must be refused (Task 1 `alive`, Task 4 409 test).
2. A persisted server (`persist_on_release`) outlives the gateway restart → still shown running after restart; status comes from the OS, not memory (Task 4 list test with a real child).
3. Process killed outside the pane (`process_manage kill`, or its own exit) → shown stopped/done, never running (Task 3 + Task 1).
4. `lsof` missing or slow → ports `[]`, list still returns (Task 1 `listening_ports` timeout/missing-binary test).
5. Session switch in the desktop → list follows the focused session (query key includes sid; Task 5 test).

---

### Task 1: Pure helpers `session_board_core/procs.py`

**Files:** Create `session-board/session_board_core/procs.py`; Test `session-board/tests/test_session_processes.py` (class `Helpers`).

**Interfaces — Produces:**
- `START_TOOLS = ("terminal",)`, `MANAGE_TOOLS = ("process", "process_manage")`
- `started(tool_name: str, args: dict, parsed: dict) -> dict | None` → `{"proc_id", "pid", "command", "cwd"}` when background start succeeded (`parsed["session_id"]` starts with `proc_` and `pid` is int); `cwd` = `args.get("workdir")` or `parsed.get("cwd")` or `None`.
- `managed(tool_name: str, args: dict, parsed: dict) -> tuple[str, str, int | None] | None` → `(proc_id, state, exit_code)` for a manage result: `status == "exited"` → `"exited"`; `action == "kill"` and no error → `"stopped"`; else None. `proc_id` from `args["session_id"]`.
- `notices(text: str) -> list[tuple[str, str, int | None]]` parsing `[IMPORTANT: Background process <id> <status> (exit code <n>…)` — status text starting `terminated` → `"stopped"`, otherwise `"exited"`; `exit code ?` → None. Watch-pattern / heartbeat notices → nothing.
- `pid_start(pid: int) -> str | None` (`ps -o lstart= -p pid`, stripped; None if not running).
- `alive(pid: int | None, start: str | None) -> bool` (True only when `pid_start(pid)` is non-empty and equals `start`; `start is None` → False).
- `listening_ports(pid: int) -> list[int]` (pid + descendants via `pgrep -P` recursion, then `lsof -nP -a -p <csv> -iTCP -sTCP:LISTEN -Fn`; sorted unique; any error/timeout(2 s)/missing binary → `[]`).
- `stop(pid: int, start: str, grace: float = 5.0) -> str` → `"stopped"`; raises `ProcessLookupError` if not `alive`; group kill when `os.getpgid(pid) == pid`.

- [ ] **Step 1: Write failing tests**

```python
class Helpers(unittest.TestCase):
    def test_started_from_background_terminal(self):
        r = procs.started("terminal", {"command": "uvicorn x", "background": True, "workdir": "/p"},
                          {"output": "Background process started", "session_id": "proc_ab", "pid": 42})
        self.assertEqual(r, {"proc_id": "proc_ab", "pid": 42, "command": "uvicorn x", "cwd": "/p"})
    def test_foreground_or_failed_terminal_ignored(self):
        self.assertIsNone(procs.started("terminal", {"command": "ls"}, {"output": "", "exit_code": 0}))
        self.assertIsNone(procs.started("terminal", {"command": "x", "background": True}, {"error": "boom"}))
    def test_managed_exit_and_kill(self):
        self.assertEqual(procs.managed("process_manage", {"action": "wait", "session_id": "proc_a"},
                                       {"status": "exited", "exit_code": 0}), ("proc_a", "exited", 0))
        self.assertEqual(procs.managed("process", {"action": "kill", "session_id": "proc_a"}, {"success": True}),
                         ("proc_a", "stopped", None))
        self.assertIsNone(procs.managed("process", {"action": "poll", "session_id": "proc_a"}, {"status": "running"}))
    def test_notices(self):
        text = ('[IMPORTANT: Background process proc_1 completed normally (exit code 0).\nCommand: x]\n'
                '[IMPORTANT: Background process proc_2 terminated by Hermes (exit code ?).]\n'
                '[IMPORTANT: Background process proc_3 matched watch pattern "ready".]')
        self.assertEqual(procs.notices(text), [("proc_1", "exited", 0), ("proc_2", "stopped", None)])
    def test_alive_detects_pid_reuse_and_stop(self):
        p = subprocess.Popen(["sleep", "30"], start_new_session=True)
        start = procs.pid_start(p.pid)
        self.assertTrue(procs.alive(p.pid, start))
        self.assertFalse(procs.alive(p.pid, "Mon Jan  1 00:00:00 2001"))
        self.assertEqual(procs.stop(p.pid, start, grace=2), "stopped")
        p.wait(5)
        self.assertFalse(procs.alive(p.pid, start))
        with self.assertRaises(ProcessLookupError):
            procs.stop(p.pid, start)
    def test_listening_ports_of_child_server(self):
        p = subprocess.Popen([sys.executable, "-m", "http.server", "0", "--bind", "127.0.0.1"],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        # read "Serving HTTP on 127.0.0.1 port N" → assert N in listening_ports(p.pid) (retry ≤5 s); cleanup kill
    def test_listening_ports_without_lsof(self):
        with mock.patch("shutil.which", return_value=None):
            self.assertEqual(procs.listening_ports(os.getpid()), [])
```

- [ ] **Step 2:** `$PY -m unittest tests.test_session_processes -v` → FAIL (`ImportError: procs`).
- [ ] **Step 3:** Implement `procs.py` per Interfaces (subprocess with argument lists, `timeout=2`, no shell).
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** `git commit -m "feat(session-board): background process helpers"`

### Task 2: Store `session_processes`

**Files:** Modify `session-board/session_board_core/store.py` (schema near `session_files`, optional-table list in `_schema_missing`, methods after `has_file`); Test class `StoreProcesses`.

**Interfaces — Consumes:** `store.file_root`, `store.resolve`. **Produces:**
- Table `session_processes(root_id TEXT, proc_id TEXT, pid INTEGER, pid_start TEXT, command TEXT, cwd TEXT, started_at REAL, ended_at REAL, exit_code INTEGER, state TEXT NOT NULL DEFAULT 'running', PRIMARY KEY(root_id, proc_id))`.
- `record_process(session_id, proc: dict, pid_start: str | None) -> bool` (no card → False; upsert).
- `update_process(proc_id, state, exit_code=None) -> bool` (any root; sets `ended_at=now` when state != running; never turns `stopped` back into `exited`).
- `processes_for(session_id, limit=100) -> list[dict]` newest `started_at` first.
- `process(session_id, proc_id) -> dict | None`.

- [ ] **Step 1: Failing tests** — `test_record_list_newest_first`, `test_update_sets_state_exit_and_end`, `test_stopped_not_overwritten_by_exited`, `test_subagent_process_goes_to_parent_root` (mirror `test_subagent_files_go_to_parent_root`), `test_process_lookup_is_per_session` (`process("other", id)` is None), `test_schema_added_to_existing_db` (mirror the files one).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(session-board): session_processes table"`

### Task 3: Record from hooks

**Files:** Modify `session_board_core/deriver.py` (`on_tool_end` → `_display(self._procs_end, …)`; new `on_process_notices(session_id, text)`), `session_board_core/hooks.py` (`pre_llm_call` calls `d.on_process_notices(sid(kw), kw.get("user_message") or "")` before `on_user_message`); Test class `DeriverProcesses`.

**Interfaces — Consumes:** Task 1 `started/managed/notices/pid_start`, Task 2 store methods.

- [ ] **Step 1: Failing tests** — `test_background_terminal_recorded` (`on_tool_end("s1","terminal",{"command":"sleep 1","background":True}, json.dumps({"session_id":"proc_x","pid":os.getpid()}))` → one row, `pid_start` == `procs.pid_start(os.getpid())`); `test_process_manage_exit_updates`; `test_notice_in_user_message_updates` (via `hooks.make_hooks(...)["pre_llm_call"](session_id="s1", turn_id="t2", user_message=NOTICE)`); `test_foreground_terminal_not_recorded`.
- [ ] **Step 2–4:** FAIL → implement → PASS (also full Python suite still green).
- [ ] **Step 5:** `git commit -m "feat(session-board): record background processes per session"`

### Task 4: REST

**Files:** Modify `session-board/dashboard/plugin_api.py` (section after session files); Test `tests/test_api.py` class or new methods.

**Interfaces — Produces:**
- `GET /processes/{session_id}` → `{"session_id", "processes": [{proc_id, command, cwd, dir, started_at, ended_at, exit_code, state, ports, pid}]}`; live `state`: recorded `running` + `alive` → `running`; recorded `running` + not alive → `exited` (exit_code as stored, may be null); `pid` null → `unknown`; `ports` only for running (`run_in_threadpool(procs.listening_ports)`); `dir` via `_display_dir(cwd, folders)`.
- `POST /processes/{session_id}/stop {proc_id}` → 400 no proc_id; 404 not this session's; 409 `alive` false (gone or reused PID); else `procs.stop` in threadpool, `store.update_process(proc_id, "stopped")`, `{"ok": True}`.

- [ ] **Step 1: Failing tests** — list shows a real `sleep 30` child as running with `ports == []` and after kill as `exited`; stop of another session's proc → 404; stop with reused start time (`pid_start` stored as a fake string) → 409 and the child still alive; stop of real child → 200, child gone, state `stopped`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** `git commit -m "feat(session-board): list/stop background processes over REST"`

### Task 5: Desktop pane

**Files:** Modify `session-board/desktop/plugin.js` (MESSAGES tr/en: `procsTab` "Arka plan"/"Background", `procsEmpty`, `procState.{running,exited,stopped,unknown}`, `procsOpen` "Aç"/"Open", `procsStop` "Durdur"/"Stop", `procsStopFailed`; `ProcessesPane({ sessionId })` exported; registration `id: 'processes'` right placement, same dock as files); Test `tests/desktop_smoke.test.mjs` section "background processes pane".

**Interfaces — Consumes:** Task 4 REST shapes. Row: colored dot (running green, exited grey, stopped amber, unknown grey) · command (ellipsis, full in `title`) · `:port` list · duration (`started_at`→`ended_at`/now, existing duration formatter if any) · `dir`; exit code shown as "bitti · 0" ; buttons: Open → `window.open('http://127.0.0.1:'+port)` (first port), Stop → POST then `invalidate`; `refetchInterval: 3000`, query key `[...QK, 'procs', sid]`.

- [ ] **Step 1: Failing node tests** — registration (`id 'processes'`, placement right, dock files/center); TR render with running+exited rows shows "çalışıyor", "bitti · 0", ":8765", "Aç", one "Durdur" (only running); empty state text; query key contains sid (two panes for r1/r2 show different data).
- [ ] **Step 2–4:** FAIL → implement → PASS (`node --test tests/`).
- [ ] **Step 5:** Preview screenshot `docs/screenshots/session-processes.png` via the existing preview tool (`~/hermes-plugins/tools/preview`) with fake data; README section. `git commit -m "feat(session-board): background processes pane in the right panel"`

### Final verification
Full Python + node suites green; `git diff --check`; independent branch review; report to user. Merge/install only with user approval (gateway restart + Plugins → Rescan by user).
