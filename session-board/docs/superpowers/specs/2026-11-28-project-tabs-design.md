# Project tabs — design (2026-11-28)

User request: in the Project chats pane, every project switch opens that project in a new tab; Home stays the base.

## User decisions (clarify, 2026-11-28)
- Tabs live in the **host's own tab strip** (pane-shell), stacked beside the Project chats tab — not an in-pane strip.
- A tab opens **only from the pane's picker** (not when the sidebar enters another project).
- After an app restart **only Home** is back (tabs are not persisted).

## Behaviour
- Base pane `session-board:project-chats` always shows **Home** (`__no_project__`). It no longer follows the sidebar.
  New chat there runs only while the sidebar is at Home (`active_id === null`), as before.
- Header picker = "Open project…" placeholder + live (non-archived) projects. Choosing one calls `openProjectTab(id, name)`
  and resets to the placeholder.
- `openProjectTab`: first time → runtime `CTX.register({ id: 'project-tab-<id>', area: panes, data: { placement: 'right',
  collapsible: true, dock: { pane: 'session-board:project-chats', pos: 'center' }, tabTitle, tabTitleText }, render })`;
  every time → `host.undismissPane(paneId)` + `host.revealPane(paneId)` (re-front; re-open after ✕).
  Registry change triggers host adoption, so the tab lands in the base pane's zone.
- Tab ✕: the host dismisses one pane of a multi-pane plugin (registration stays); re-picking undismisses it.
- Restart: the module-level map is empty and nothing re-registers → only Home. Stale ids in the persisted tree are
  unregistered and not painted (`shownPanesInGroup`).
- Project tab content = same list for that project; header shows the project name (renames follow `projects.list`),
  New chat enabled only while that project is the sidebar's active one. Project gone/archived → note.
- New project (form) → opens its tab.

## Not verified live
Runtime `ctx.register` after `register()` and dock on a plugin pane id are read from host source
(`contrib/plugin.ts`, `tree/store.ts adoptContributedPanes`), not tried in the running desktop.

## Addendum — project windows (2026-11-28, user clarification)
User meant "a new Hermes window opened inside that project". Decisions: keep both — "Open in window…" opens a new
window, "Open in tab…" keeps the host tabs; a project already open in a window is not opened again (notice).
- Hand-off: write `hermes.desktop.projectScope` = project (core persistentAtom, read once at window boot), set
  `session-board.windowHandoff {pid, prev, at}`, call `window.hermesDesktop.openWindow()` (same connection/profile).
  The new window's plugin `consumeWindowHandoff()` restores `prev` and remembers its project (sessionStorage, so a
  plugin reload keeps it); a 30 s timer in the opener restores `prev` if nobody consumed it; open failure restores.
- Presence: `windowRelay` messages `{type: 'session-board.projectWindow', op: open|closed|query, pid, wid}`.
- In a project window the base pane shows that project and New chat is enabled (the window is entered there).
- Risks: core internals (localStorage key, bridge) can change; a boot path calling `exitProjectScope()` would land
  the window at Home. Not verified live.

- Home window (2026-11-28): "Open in window…" lists ⌂ Home first; it opens a window with scope `__no_project__` (core Home bucket). A Home window shows Home with New chat on; a second Home window is refused while one is open (the main window does not count — its sidebar can be anywhere).
- Fix (2026-11-28): a project window picking its own project opened a twin — the duplicate check only knew OTHER windows (relay); it now counts this window too.
