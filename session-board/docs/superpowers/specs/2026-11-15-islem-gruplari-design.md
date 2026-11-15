# Action groups — in the badge tooltip (design)

Approved visual draft: `~/hermes-plugins/tools/preview/session-board/islem-gruplari-ipucu.html`.

## User decisions (2026-11-15)
- The Kanban board stays the same. Details only in the badge's hover tooltip: a grouped view instead of the flat
  "Recent actions" list.
- Every action keeps its time + file/target; plus duration, ✓/✗, line delta (+n −m).
- Group names are one word; 16 groups (stored ids, English in brackets): Okuma (Reading), Kod (Code), Sınama (writing
  tests), Test (test runs), Belge (Docs), Git, Commit, Derleme (Build), Çalıştırma (Run), Web, Görsel (Images),
  Düşünme (Thinking), Plan, Soru (Questions), Ajan (Agents), Hafıza (Memory) (+ Diğer, Other). Remote/Shell/Search/UI/
  Config are not separate groups.
- Every group has its own colour; ✗ is always red; waiting states (approval?/info?/access?) come first, in their own
  colour.
- While the model works the badge colour is the colour of the live action's group.
- Pills for Test and Ajan in the tooltip: `● test · 21/21`, `● ajan · 1/3 ⟳2`.
- Düşünme group: "düşündü / yanıt yazdı" (thought / wrote a reply) + duration; consecutive ones form one row.

## Mapping (activity.group)
| Group | Source |
|---|---|
| Okuma | read_file, search_files, ls/find/tree/rg commands |
| Kod | code / UI / config / other file writes |
| Sınama | test file writes |
| Belge | doc / design / plan document writes |
| Test | test commands |
| Git | git status/log/diff/show/branch/blame/remote/config… |
| Commit | git add/commit/merge/checkout/switch/stash/push/pull/fetch/clone/rebase/reset/tag/restore… |
| Derleme | build, install, server start |
| Çalıştırma | execute_code, other shell commands (cat/head/grep/rm/mv/node…) |
| Web | web_search, web_extract, browser_* |
| Görsel | vision_analyze |
| Düşünme | model thinking, reply writing |
| Plan | todo_list, skill_view, session_* tools |
| Soru | clarify |
| Ajan | delegate_task |
| Hafıza | memory, context_notes, skill_manage, file writes under the vault, beyin.py |
| Diğer | the rest (by tool name) |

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
