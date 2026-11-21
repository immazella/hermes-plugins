// Background processes pane preview (demo data, mock SDK — NOT the live app). Renders the plugin's ProcessesPane
// unchanged ('sb-plugin' → build.cjs) inside a right-panel mock with a Files | Session files | Background tab strip.
// URL parameters: ?theme=light|dark  &lang=tr|en (settings.language)
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin, { ProcessesPane, t } from 'sb-plugin'
import { queryClient } from './mock-sdk.js'

const params = new URLSearchParams(location.search)
const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
const lang = params.get('lang') === 'en' ? 'en' : 'tr'
document.documentElement.dataset.theme = theme
document.documentElement.lang = lang
const now = Date.now() / 1000
const home = '/Users/efe'
let PROCS = [
  { proc_id: 'proc_a1', command: 'uvicorn app.main:app --reload --host 127.0.0.1 --port 8765', cwd: `${home}/is-basvuru-asistani`, dir: '~/is-basvuru-asistani', started_at: now - 754, ended_at: null, exit_code: null, state: 'running', ports: [8765], pid: 51234 },
  { proc_id: 'proc_b2', command: 'pytest -q tests/', cwd: `${home}/is-basvuru-asistani`, dir: '~/is-basvuru-asistani', started_at: now - 1500, ended_at: now - 1452, exit_code: 0, state: 'exited', ports: [], pid: 50990 },
  { proc_id: 'proc_c3', command: 'npm run dev -- --port 5173', cwd: `${home}/is-basvuru-asistani/web`, dir: '~/is-basvuru-asistani/web', started_at: now - 3900, ended_at: now - 2100, exit_code: null, state: 'stopped', ports: [], pid: 50211 }
]
const actions = []
const rest = async (path, opts) => {
  if (path === '/settings') return { settings: { language: lang }, system_language: lang }
  if (path === '/processes/s-demo') return { session_id: 's-demo', processes: PROCS }
  if (path === '/processes/s-empty') return { session_id: 's-empty', processes: [] }
  if (path.endsWith('/stop')) {
    PROCS = PROCS.map(p => p.proc_id === opts.body.proc_id ? { ...p, state: 'stopped', ended_at: Date.now() / 1000, ports: [] } : p)
    actions.push(`stop ${opts.body.proc_id}`); window.dispatchEvent(new Event('acted')); return { ok: true }
  }
  throw new Error(`404 ${path}`)
}
window.open = url => { actions.push(`open ${url}`); window.dispatchEvent(new Event('acted')); return null }
plugin.register({
  register: () => () => {}, registerMany: () => () => {}, registerSettingsPage: () => () => {},
  onEvent: () => () => {}, onDispose: () => {}, setTimeout: (fn, ms) => { const x = setTimeout(fn, ms); return () => clearTimeout(x) },
  storage: { get: (_k, d) => d, set: () => {}, remove: () => {} }, rest
})

function Panel({ sessionId, caption }) {
  const tab = (label, active) => jsx('span', { style: { padding: '6px 10px', fontSize: 12, fontWeight: active ? 600 : 400, color: active ? 'var(--ui-text-primary)' : 'var(--ui-text-tertiary)', borderBottom: active ? '2px solid var(--ui-accent)' : '2px solid transparent', whiteSpace: 'nowrap' }, children: label })
  return jsxs('div', { style: { width: 360, height: 300, display: 'flex', flexDirection: 'column', background: 'var(--ui-bg-sidebar)', border: '1px solid var(--ui-stroke-primary)', borderRadius: 8, overflow: 'hidden' }, children: [
    jsxs('div', { style: { display: 'flex', borderBottom: '1px solid var(--ui-stroke-secondary)' }, children: [tab('Files', false), tab(t(lang, 'filesTab'), false), tab(t(lang, 'procsTab'), true)] }),
    jsx('div', { style: { flex: 1, minHeight: 0 }, children: jsx(ProcessesPane, { sessionId }) }),
    jsx('div', { style: { fontSize: 10.5, padding: '4px 10px', color: 'var(--ui-text-quaternary)' }, children: caption })
  ] })
}

function App() {
  const [last, setLast] = useState(null)
  window.addEventListener('acted', () => setLast(actions.at(-1)))
  return jsxs('div', { style: { padding: 20, display: 'flex', gap: 20, alignItems: 'flex-start' }, children: [
    jsx(Panel, { sessionId: 's-demo', caption: 'demo' }),
    jsx(Panel, { sessionId: 's-empty', caption: 'empty' }),
    jsx('div', { id: 'acted', style: { fontSize: 11, color: 'var(--ui-text-tertiary)', maxWidth: 260 }, children: last || '' })
  ] })
}

createRoot(document.getElementById('root')).render(jsx(QueryClientProvider, { client: queryClient, children: jsx(App, {}) }))
