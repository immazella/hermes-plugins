# Session Files Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A right-panel tab in the Hermes desktop app listing the files the focused session produced (write_file / patch / `MEDIA:`); clicking a row opens the file in VS Code.

**Architecture:** session-board hooks record every successful write and every `MEDIA:` path into a new `session_files` table in `data.db`, keyed by the card's lineage root (subagent writes go to the parent's root). Two REST routes list a session's files and open one (only paths in that session's table). The desktop half registers a `panes` contribution docked as a tab next to the built-in Files pane, following `host.state.focusedStoredSessionId`.

**Tech Stack:** Python 3 stdlib + sqlite3 (core), FastAPI router (`dashboard/plugin_api.py`), React via `@hermes/plugin-sdk` (`desktop/plugin.js`), unittest + node:test.

**Spec:** `session-board/docs/superpowers/specs/2026-11-16-session-files-design.md`

## Global Constraints

- Repo: `~/hermes-plugins` (source of truth), branch `feat/session-files`; all paths below are relative to `~/hermes-plugins/session-board/`.
- Python tests: `PY=$(ls -t ~/.hermes/installs/*/environments/*/venv/bin/python | head -1); $PY -m unittest discover -s tests` (baseline 287 OK).
- Desktop tests: `node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs` (baseline 62 pass).
- Sources: `write_file`, `patch`, `MEDIA:` in the assistant's final response. Terminal-created files are NOT recorded. No backfill for old sessions.
- Failed tool calls are never recorded. Only absolute paths are stored.
- Kind values (English ids): `created` | `edited` | `media`. Never downgrade: priority `created` > `edited` > `media`.
- List cap per session: 500 newest (by `last_at`).
- Open: only a path present in that session's `session_files` rows; launched with an argument list, never a shell.
- Hooks never raise (existing `safe` wrapper); a recording failure must not affect substate derivation (`self._display`).
- UI language: the plugin's existing `t(lang, key)` tables (tr + en). Tab title — AI call (deviation from spec's "Dosyalar/Files", to avoid two identical "Files" tabs side by side): **tr "Oturum dosyaları" / en "Session files"**. Kind labels tr `yeni` / `düzenlendi` / `paylaşıldı`, en `new` / `edited` / `shared`. Empty state tr "Bu oturumda henüz dosya üretilmedi" / en "No files produced in this session yet"; no focused session: tr "Bir oturum aç" / en "Open a session".

## Review Focus

1. **`code` not on the gateway's PATH** (launchd starts it with a minimal PATH): opening must still work via known install paths, then `open -a "Visual Studio Code"`. → Task 3 test `test_open_falls_back_when_code_missing_from_path`.
2. **Relative path in `write_file` args** (resolved by Hermes against the agent cwd): store the result's absolute `resolved_path` / `files_modified`, never the raw relative arg. → Task 2 test `test_relative_write_uses_resolved_path_from_result`.
3. **Compacted session** (new session id, alias to the root): files written before and after compaction show in one list, whichever id the desktop asks with. → Task 1 test `test_files_follow_alias`.
4. **Path with spaces in `MEDIA:`** (`~/Library/Application Support/...`): the whole path is recorded, not the first word. → Task 2 test `test_media_path_with_spaces`.
5. **Open request with a path the session never produced, or a `..` trick**: 404, nothing launched. → Task 3 test `test_open_rejects_unknown_and_traversal_paths`.

---

### Task 1: `session_files` table in the store

**Files:**
- Modify: `session_board_core/store.py` (`_SCHEMA`, `_schema_missing` table/index tuples, new methods near the subagents section)
- Test: `tests/test_session_files.py` (new)

**Interfaces:**
- Produces:
  - `Store.file_root(session_id: str) -> Optional[str]` — subagent (`_subagent_row(resolve(id))`) → its `root_id`; else the existing card's `session_id` (`self.get`); else `None`.
  - `Store.record_file(session_id: str, path: str, kind: str) -> bool` — resolves via `file_root`; returns False (no write) when root is None, path not absolute, or kind unknown. Upsert on `(root_id, path)`: `first_at` kept, `last_at = now()`, `count += 1`, kind = higher priority of old/new.
  - `Store.files_for(session_id: str, limit: int = 500) -> list[dict]` — rows `{path, kind, first_at, last_at, count}` for `file_root(session_id)` (falls back to `resolve(session_id)` when no card), newest `last_at` first.
  - `Store.has_file(session_id: str, path: str) -> bool`.
  - Constant `FILE_KINDS = ("created", "edited", "media")`, `FILES_LIMIT = 500`.

Schema:
```sql
CREATE TABLE IF NOT EXISTS session_files (
    root_id TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL,
    first_at REAL, last_at REAL, count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (root_id, path)
);
CREATE INDEX IF NOT EXISTS session_files_recent ON session_files (root_id, last_at);
```
Add `"session_files"` to the `tables` tuple and `"session_files_recent"` to the index tuple in `_schema_missing`.

- [ ] **Step 1: Write failing tests** in `tests/test_session_files.py` (build the store like `tests/test_store.py`: in-memory conn + fixed `now`):
  - `test_record_and_list_newest_first`: ensure card `s1`; record `/a.py` created at t=1, `/b.py` edited at t=2 → `[p["path"] for p in files_for("s1")] == ["/b.py", "/a.py"]`.
  - `test_kind_never_downgrades`: `/a.py` created then edited then media → kind `created`, count 3; `/m.png` media then edited → `edited`.
  - `test_rejects_relative_unknown_kind_and_no_card`: `record_file("s1", "rel/x.py", "created") is False`; kind `"deleted"` False; `record_file("nocard", "/x", "created") is False`; nothing stored.
  - `test_subagent_files_go_to_parent_root`: card `p1`, `subagent_started("c1", parent_id="p1")`, `record_file("c1", "/c.py", "created")` → in `files_for("p1")`.
  - `test_files_follow_alias`: card `root`, `add_alias("new", "root")`; record via `"new"` and via `"root"` → `files_for("new") == files_for("root")`, 2 rows.
  - `test_limit`: 3 rows, `files_for("s1", limit=2)` → 2 newest.
  - `test_schema_added_to_existing_db`: open a Store on a conn whose DB lacks `session_files` (create old schema by executing `_SCHEMA` minus the new table, or drop it) → table exists after `Store(conn)`.
  - `test_has_file`.
- [ ] **Step 2: Run** `$PY -m unittest tests.test_session_files -v` → FAIL (`AttributeError: record_file`).
- [ ] **Step 3: Implement** the schema + methods (all under `self.lock`; commit like other writers; call `on_change` like `log_activity` does, if it does).
- [ ] **Step 4: Run** the new tests → PASS; full suite → 287 + new OK.
- [ ] **Step 5: Commit** `feat(session-board): session_files table`.

### Task 2: Recording from hooks (write_file / patch / MEDIA)

**Files:**
- Create: `session_board_core/files.py` (pure helpers)
- Modify: `session_board_core/deriver.py` (`on_tool_start`, `on_tool_end`, new `on_response`), `session_board_core/hooks.py` (`post_llm_call`)
- Test: `tests/test_session_files.py` (extend), `tests/test_tools_hooks.py` (one hook test)

**Interfaces:**
- Consumes: Task 1 `Store.record_file`, `Store.file_root`.
- Produces:
  - `files.written_paths(tool_name: str, args: dict, parsed: dict) -> list[tuple[str, Optional[bool]]]` — `(absolute_path, created_flag)`; `created_flag` True for paths in `parsed["files_created"]`, None otherwise. Sources in order: `files_created`, `files_modified`, `resolved_path`; if none, `args["path"]` only when absolute or `~`-prefixed (expanduser). Dedup, keep order. Empty list when `parsed.get("error")` or `parsed.get("success") is False` or `parsed.get("no_change")`.
  - `files.pre_existing(tool_name: str, args: dict) -> Optional[tuple[str, bool]]` — for `write_file`/`patch` with an absolute/`~` `path` arg: `(abs_path, os.path.exists(abs_path))`; else None.
  - `files.media_paths(text: str) -> list[str]` — every `MEDIA:` occurrence; candidate = rest of the line stripped of trailing whitespace and `` ` ``/`)`/`.`/`,`; accept it if absolute (after expanduser) and `os.path.exists`; otherwise the first whitespace-delimited token if absolute. Dedup.
  - `Deriver.on_response(session_id: str, text: str) -> None` — records each `media_paths(text)` as `media`.

Behavior:
- `on_tool_start`: for `write_file`/`patch` (main AND subagent sessions — before the subagent early `return`), stash `pre_existing(...)` in `self._pre_files[tool_call_id or (sid, tool_name)]`.
- `on_tool_end`: for `write_file`/`patch` (main and subagent, before any early return), pop the stash; for each `(path, created_flag)` from `written_paths`: kind `created` if `created_flag` or (stash path == path and stash existed is False), else `edited`; `store.record_file(session_id, path, kind)`. Wrap in `self._display` so a failure never touches derivation.
- `hooks.post_llm_call`: if not `foreign(kw)`, call `d.on_response(sid(kw), str(kw.get("assistant_response") or ""))` before `d.on_turn_end(...)`.

- [ ] **Step 1: Write failing tests** (deriver built like `tests/test_activity_deriver.py`; use a `tempfile.TemporaryDirectory` for real files):
  - `test_new_file_is_created`: pre on absolute missing path, create the file, post with `{"success": true, "files_modified": [p]}` → kind `created`.
  - `test_existing_file_is_edited`: same with the file existing beforehand → `edited`.
  - `test_patch_files_created_list`: post `{"success": true, "files_created": [a], "files_modified": [b]}` → a `created`, b `edited`.
  - `test_relative_write_uses_resolved_path_from_result`: args `{"path": "out/x.md"}`, result `{"resolved_path": "/abs/out/x.md", "files_modified": ["/abs/out/x.md"]}` → stored path `/abs/out/x.md`, nothing stored for `out/x.md`.
  - `test_failed_or_noop_write_not_recorded`: results `{"error": "boom"}`, `{"success": false}`, `{"success": true, "no_change": true}` → no rows.
  - `test_subagent_write_recorded_on_parent`: subagent `c1` of `p1` → row under `p1`.
  - `test_media_lines`: text `"Here:\nMEDIA:/tmp/.../a.png\nand MEDIA:/tmp/.../b.pdf."` (real files) → two `media` rows.
  - `test_media_path_with_spaces`: real file `<tmp>/Application Support/r.html`, text `MEDIA:<that path>` → the full path stored.
  - `test_post_llm_call_records_media` in `tests/test_tools_hooks.py`: hooks dict `post_llm_call(session_id="s1", turn_id=..., assistant_response="MEDIA:<real file>")` → row exists; a foreign turn id → no row.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `files.py`, deriver and hook changes.
- [ ] **Step 4: Run** new tests + full suite → OK.
- [ ] **Step 5: Commit** `feat(session-board): record written and shared files per session`.

### Task 3: Editor launcher + REST routes

**Files:**
- Create: `session_board_core/editor.py`
- Modify: `dashboard/plugin_api.py` (load `editor = core("editor")`, two routes)
- Test: `tests/test_api.py` (new class `FilesApi(ApiBase)`), `tests/test_session_files.py` (editor unit tests)

**Interfaces:**
- Consumes: Task 1 `files_for`, `has_file`; existing `_session_meta(ids)` (cwd, git_repo_root).
- Produces:
  - `editor.find_code(which=shutil.which, exists=os.path.exists) -> Optional[str]` — `which("code")`, then `/opt/homebrew/bin/code`, `/usr/local/bin/code`, `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`.
  - `editor.open_in_vscode(path: str, *, popen=subprocess.Popen, find=find_code) -> str` — `[code, path]` if found, else `["/usr/bin/open", "-a", "Visual Studio Code", path]`; `stdin/stdout/stderr=DEVNULL`, `start_new_session=True`; returns `"code"` or `"open"`; raises `OSError` on launch failure.
  - `GET /files/{session_id}` → `{"session_id", "files": [{path, name, dir, kind, first_at, last_at, count, exists}]}`. `name = basename`; `dir` = parent relative to the session's `git_repo_root` or `cwd` (from `_session_meta([root])`) when inside it, else `~/…` when under `Path.home()`, else absolute; `"."` → `""`.
  - `POST /files/{session_id}/open` body `{"path"}` → `{"ok": true, "via": "code"|"open"}`; 400 missing path; 404 when `not has_file` (exact string match, no normalisation); 410 when the file no longer exists; 503 `"editor launch failed"` on `OSError`. Run the launch in `run_in_threadpool`.

- [ ] **Step 1: Write failing tests:**
  - `test_list_files_with_display_dir`: card `s1` (state.db fixture cwd `/Users/x/VaxOnVaxOff/web`, repo root `/Users/x/VaxOnVaxOff`); record `/Users/x/VaxOnVaxOff/web/src/a.py` → `dir == "web/src"`, `name == "a.py"`; a home path → `dir` starts with `~/`; `exists` False for a missing path.
  - `test_open_known_file_launches_code`: real temp file recorded; patch `editor.open_in_vscode` with a Mock returning `"code"` → 200, mock called with that path.
  - `test_open_rejects_unknown_and_traversal_paths`: unknown path → 404; `"<recorded dir>/../<recorded name>"` → 404; mock never called.
  - `test_open_missing_file_is_410`, `test_open_launch_error_is_503`.
  - editor: `test_open_falls_back_when_code_missing_from_path`: `find_code(which=lambda _: None, exists=lambda p: p == "/opt/homebrew/bin/code")` → that path; `open_in_vscode("/x", popen=fake, find=lambda: None)` → argv `["/usr/bin/open", "-a", "Visual Studio Code", "/x"]`, returns `"open"`; with a code path → argv `[code, "/x"]`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** new tests + full suite → OK.
- [ ] **Step 5: Commit** `feat(session-board): list/open session files over REST`.

### Task 4: Desktop "Session files" pane

**Files:**
- Modify: `desktop/plugin.js` (strings in both `t` tables, `SessionFilesPane`, `openSessionFile`, registration in `register(ctx)`)
- Modify: `tests/desktop/mock-sdk.mjs` (`PANES_AREA = 'panes'`, `useValue`, `host.state.focusedStoredSessionId` atom-like `{ get, listen }`)
- Test: `tests/desktop_smoke.test.mjs`

**Interfaces:**
- Consumes: Task 3 routes.
- Produces (exported for tests):
  - `openSessionFile(sessionId: string, path: string) -> Promise` — `CTX.rest(`/files/${enc(sessionId)}/open`, { method: 'POST', body: { path } })`; on rejection `host.notify({ kind: 'error', message: t(lang, 'filesOpenFailed') })`.
  - `SessionFilesPane({ sessionId? })` — sessionId prop overrides the focused id (tests); else `sdk.useValue(host.state.focusedStoredSessionId)` when available. Query key `[...QK, 'files', sessionId]`, `refetchInterval: 5000`. Rows: name (bold), `dir` (muted, ellipsis), time `HH:MM` of `last_at`, kind label. `exists === false` → opacity 0.5, not clickable, `title` = tr "Dosya artık yok" / en "File no longer exists". Click/Enter → `openSessionFile`.
  - Registration (only when `sdk.PANES_AREA` or fallback `'panes'` is accepted): `ctx.register({ id: 'files', area: sdk.PANES_AREA || 'panes', title: t(lang,'filesTab'), data: { placement: 'right', collapsible: true, dock: { pane: 'files', pos: 'center' }, tabTitleText: () => t(currentLang(), 'filesTab') }, render: () => jsx(SessionFilesPane, {}) })`. Check against the host's `app/contrib/controller.tsx` 'files' entry that `dock: { pane: 'files', pos: 'center' }` stacks as a tab in the files zone; if the host rejects it, fall back to `{ pane: 'workspace', pos: 'right' }` and note it.
  - String keys: `filesTab`, `filesEmpty`, `filesNoSession`, `filesGone`, `filesOpenFailed`, `fileKind_created`, `fileKind_edited`, `fileKind_media` (values in Global Constraints).

- [ ] **Step 1: Write failing tests:**
  - `register adds the session files pane on the right`: `fakeCtx()` → a reg entry with `area: 'panes'`, `id: 'files'`, `data.placement === 'right'`.
  - `pane lists files newest first with kind labels (tr)`: preset `queryClient.setQueryData([...QK,'files','r1'], {files:[…two rows…]})`, render `SessionFilesPane({sessionId:'r1'})` with lang tr → contains both names in order, `yeni`, `düzenlendi`.
  - `missing file row is dimmed and not clickable`: rendered HTML for an `exists:false` row has `opacity:0.5` and the gone title.
  - `empty and no-session states`.
  - `openSessionFile posts the path`: fake `CTX.rest` records the call → path `/files/r1/open`, body `{ path }`; a rejecting rest → `mock.calls.notify` has one error.
- [ ] **Step 2: Run** node tests → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** node tests (62 + new pass) and the Python suite.
- [ ] **Step 5: Commit** `feat(session-board): session files pane in the desktop right panel`.

### Task 5: Visual check page + docs

**Files:**
- Create: `~/hermes-plugins/tools/preview/session-board/session-files.html` (+ `.js`, bundled with the existing `build.cjs` pattern, fake SDK `mock-sdk.js`)
- Modify: `README.md` (feature table row + REST routes), `docs/design.md` (one short section)

- [ ] **Step 1:** Build a preview page rendering `SessionFilesPane` with fake data: 6 rows (created/edited/media, one missing, one long path, one under `~`), plus empty state; light and dark.
- [ ] **Step 2:** Screenshot it (Playwright/Chrome headless like `shoot-review-badge.mjs`) to `session-board/docs/screenshots/session-files.png`; inspect the image: labels, dimmed missing row, ellipsis on long dir.
- [ ] **Step 3:** Update README + design doc; run both test suites.
- [ ] **Step 4: Commit** `docs(session-board): session files tab preview and docs`.

## After the plan
Whole-branch review by a fresh reviewer → fixes → user decides on merge to `main`, sync to the installed copy (`~/.hermes/plugins/session-board`) and gateway restart + Rescan (user does restarts).
