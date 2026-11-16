// Session files pane preview (demo data, mock SDK — NOT the live app). Renders the plugin's SessionFilesPane
// unchanged ('sb-plugin' → build.cjs) inside a right-panel mock with a Files | Session files tab strip.
// URL parameters: ?theme=light|dark  &lang=tr|en (settings.language; also the demo text language)
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin, { SessionFilesPane, t } from 'sb-plugin'
import { queryClient } from './mock-sdk.js'

const params = new URLSearchParams(location.search)
const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
const lang = params.get('lang') === 'en' ? 'en' : 'tr'
document.documentElement.dataset.theme = theme
document.documentElement.lang = lang
const now = Math.floor(Date.now() / 1000)
const home = '/Users/efe'
const FILES = [
  { path: `${home}/hermes-plugins/session-board/desktop/plugin.js`, name: 'plugin.js', dir: 'session-board/desktop', kind: 'edited', last_at: now - 60, exists: true },
  { path: `${home}/hermes-plugins/session-board/session_board_core/files.py`, name: 'files.py', dir: 'session-board/session_board_core', kind: 'created', last_at: now - 600, exists: true },
  { path: `${home}/.hermes/cache/scratch/rapor.html`, name: 'rapor.html', dir: '~/.hermes/cache/scratch', kind: 'media', last_at: now - 900, exists: true },
  { path: `${home}/hermes-plugins/session-board/docs/superpowers/plans/2026-11-16-session-files-implementation-plan-with-a-long-name.md`, name: '2026-11-16-session-files-implementation-plan-with-a-long-name.md', dir: 'session-board/docs/superpowers/plans/very/deep/folder/structure', kind: 'created', last_at: now - 1800, exists: true },
  { path: '/tmp/eski-cikti.png', name: 'eski-cikti.png', dir: '/tmp', kind: 'media', last_at: now - 3600, exists: false },
  { path: `${home}/notes/todo.md`, name: 'todo.md', dir: '~/notes', kind: 'edited', last_at: now - 7200, exists: true }
]
const opened = []
const rest = async (path, opts) => {
  if (path === '/settings') return { settings: { language: lang }, system_language: lang }
  if (path === '/files/s-demo') return { session_id: 's-demo', files: FILES }
  if (path === '/files/s-empty') return { session_id: 's-empty', files: [] }
  if (path.endsWith('/open')) { opened.push(opts.body.path); window.dispatchEvent(new Event('opened')); return { ok: true, via: 'code' } }
  throw new Error(`404 ${path}`)
}
plugin.register({
  register: () => () => {}, registerMany: () => () => {}, registerSettingsPage: () => () => {},
  onEvent: () => () => {}, onDispose: () => {}, setTimeout: (fn, ms) => { const x = setTimeout(fn, ms); return () => clearTimeout(x) },
  storage: { get: (_k, d) => d, set: () => {}, remove: () => {} }, rest
})

function Panel({ sessionId, caption }) {
  const tab = (label, active) => jsx('span', { style: { padding: '6px 10px', fontSize: 12, fontWeight: active ? 600 : 400, color: active ? 'var(--ui-text-primary)' : 'var(--ui-text-tertiary)', borderBottom: active ? '2px solid var(--ui-accent)' : '2px solid transparent' }, children: label })
  return jsxs('div', { style: { width: 320, height: 300, display: 'flex', flexDirection: 'column', background: 'var(--ui-bg-sidebar)', border: '1px solid var(--ui-stroke-primary)', borderRadius: 8, overflow: 'hidden' }, children: [
    jsxs('div', { style: { display: 'flex', borderBottom: '1px solid var(--ui-stroke-secondary)' }, children: [tab('Files', false), tab(t(lang, 'filesTab'), true)] }),
    jsx('div', { style: { flex: 1, minHeight: 0 }, children: jsx(SessionFilesPane, { sessionId }) }),
    jsx('div', { style: { fontSize: 10.5, padding: '4px 10px', color: 'var(--ui-text-quaternary)' }, children: caption })
  ] })
}

function App() {
  const [last, setLast] = useState(null)
  window.addEventListener('opened', () => setLast(opened.at(-1)))
  return jsxs('div', { style: { padding: 20, display: 'flex', gap: 20, alignItems: 'flex-start' }, children: [
    jsx(Panel, { sessionId: 's-demo', caption: 'demo' }),
    jsx(Panel, { sessionId: 's-empty', caption: 'empty' }),
    jsx(Panel, { sessionId: null, caption: 'no session' }),
    jsx('div', { id: 'opened', style: { fontSize: 11, color: 'var(--ui-text-tertiary)', maxWidth: 200 }, children: last ? `open → ${last}` : '' })
  ] })
}

createRoot(document.getElementById('root')).render(jsx(QueryClientProvider, { client: queryClient, children: jsx(App, {}) }))
