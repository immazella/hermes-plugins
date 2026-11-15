# Action groups — in the badge tooltip (design)

Approved visual draft: `~/hermes-plugins/tools/preview/session-board/badge-panel.html`.

## User decisions (2026-11-15)
- The Kanban board stays the same. Details only in the badge's hover tooltip: a grouped view instead of the flat
  "Recent actions" list.
- Every action keeps its time + file/target; plus duration, ✓/✗, line delta (+n −m).
- Group names are one word; 16 groups (stored ids): read, code, specs (writing tests), test (test runs), docs, git,
  commit, build, run, web, image, thinking, plan, ask (questions), agent (subagents), memory (+ other).
  Remote/Shell/Search/UI/Config are not separate groups.
- Every group has its own colour; ✗ is always red; waiting states (approval?/info?/access?) come first, in their own
  colour.
- While the model works the badge colour is the colour of the live action's group.
- Pills for test and agent in the tooltip: `● test · 21/21`, `● agent · 1/3 ⟳2`.
- thinking group: "thought / replied" (thought / wrote a reply) + duration; consecutive ones form one row.

## Mapping (activity.group)
| Group | Source |
|---|---|
| read | read_file, search_files, ls/find/tree/rg commands |
| code | code / UI / config / other file writes |
| specs | test file writes |
| docs | doc / design / plan document writes |
| test | test commands |
| git | git status/log/diff/show/branch/blame/remote/config… |
| commit | git add/commit/merge/checkout/switch/stash/push/pull/fetch/clone/rebase/reset/tag/restore… |
| build | build, install, server start |
| run | execute_code, other shell commands (cat/head/grep/rm/mv/node…) |
| web | web_search, web_extract, browser_* |
| image | vision_analyze |
| thinking | model thinking, reply writing |
| plan | todo_list, skill_view, session_* tools |
| ask | clarify |
| agent | delegate_task |
| memory | memory, context_notes, skill_manage, file writes under the vault, beyin.py |
| other | the rest (by tool name) |

## Data
- New `activity_log` columns: `grp`, `ms`, `ok`, `added`, `removed`. Limit 20 → 50.
- Duration and ✓/✗ come from `post_tool_call` (`duration_ms`, `status`, matched by `tool_call_id`; otherwise FIFO
  by tool name).
- Line delta: patch (old/new_string, V4A patch text) and write_file (+lines only). Content is never stored.
- Heredoc bodies do not count as commands.
- `/board` returns a `groups` summary per card instead of `log`: total, duration, ✗ count, the last 3 test runs, at
  most 6 groups (newest first), at most 3 actions per group, remaining groups as name+count.
- Old rows: the group is inferred from verb/kind; no duration/✓✗/line delta.

## Privacy
At most the first two words of a command, only the name of a file (existing rules). The line delta is only a count.
