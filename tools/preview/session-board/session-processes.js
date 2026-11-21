// Background processes pane preview (demo data, mock SDK — NOT the live app). Renders the plugin's ProcessesPane
// unchanged ('sb-plugin' → build.cjs) inside a right-panel mock with a Changes | Terminal | Session files | Background
// tab strip. The pane lists the background processes of ALL sessions (GET /processes); the focused session is
// 's-basvuru'.
// URL parameters: ?theme=light|dark  &lang=tr|en (settings.language)  &empty=1 (no processes at all)
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin, { ProcessesPane, t } from 'sb-plugin'
import { queryClient } from './mock-sdk.js'

const params = new URLSearchParams(location.search)
const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
const lang = params.get('lang') === 'en' ? 'en' : 'tr'
const empty = params.get('empty') === '1'
document.documentElement.dataset.theme = theme
document.documentElement.lang = lang
const now = Date.now() / 1000
const home = '/Users/efe'
const FOCUSED = 's-basvuru'
const basvuru = { session_id: FOCUSED, session_title: 'başvuru yapar projesine geç', project: 'is-basvuru-asistani', cwd: `${home}/is-basvuru-asistani`, dir: '~/is-basvuru-asistani' }
const insta = { session_id: 's-insta', session_title: 'instaLLM dashboard çalıştır', project: 'instaLLM', cwd: `${home}/instaLLM`, dir: '~/instaLLM' }
const mask = { session_id: 's-mask', session_title: 'Maskeleme benchmark koşusu', project: 'Maskeleme', cwd: `${home}/maskeleme`, dir: '~/maskeleme' }
const run = { ended_at: null, exit_code: null, state: 'running', ports: [] }
let PROCS = empty ? [] : [
  { ...basvuru, ...run, proc_id: 'proc_a1', description: 'İş Başvuru Asistanı web arayüzü', command: 'uvicorn app.main:app --host 127.0.0.1 --port 8765', started_at: now - 32 * 60, ports: [8765], pid: 51234 },
  { ...insta, ...run, proc_id: 'proc_i1', description: 'instaLLM API sunucusu', command: 'uvicorn --factory apps.api.main:app_factory --port 8000', started_at: now - 134 * 60, ports: [8000], pid: 48810 },
  { ...insta, ...run, proc_id: 'proc_i2', description: 'instaLLM arka plan işçisi (kuyruk)', command: 'python -m apps.worker.main --concurrency 4', started_at: now - 133 * 60, pid: 48822 },
  { ...mask, ...run, proc_id: 'proc_m1', description: 'Maskeleme modeli kıyas testi', command: 'python bench.py --models ytu,kvkk-v2 --set gold', started_at: now - 48 * 60, pid: 50101 },
  { ...basvuru, proc_id: 'proc_b2', description: 'İş Başvuru Asistanı testleri', command: 'pytest -q tests/', started_at: now - 1500, ended_at: now - 1500 + 342, exit_code: 0, state: 'exited', ports: [], pid: 50990 },
  { ...basvuru, proc_id: 'proc_c3', description: 'İş Başvuru Asistanı web arayüzü', command: 'uvicorn app.main:app --port 8765', started_at: now - 5400, ended_at: now - 4500, exit_code: null, state: 'stopped', ports: [], pid: 50211 }
]
const actions = []
const rest = async (path, opts) => {
  if (path === '/settings') return { settings: { language: lang }, system_language: lang }
  if (path.startsWith('/processes/root/')) return { session_id: FOCUSED, root: FOCUSED }
  if (path === '/processes') return { processes: PROCS, running: PROCS.filter(p => p.state === 'running').length }
  if (path.endsWith('/stop')) {
    PROCS = PROCS.map(p => p.proc_id === opts.body.proc_id ? { ...p, state: 'stopped', ended_at: Date.now() / 1000, ports: [] } : p)
    PROCS = [...PROCS.filter(p => p.state === 'running'), ...PROCS.filter(p => p.state !== 'running')]
    actions.push(`stop ${path} ${opts.body.proc_id}`); window.dispatchEvent(new Event('acted')); return { ok: true }
  }
  throw new Error(`404 ${path}`)
}
window.open = url => { actions.push(`open ${url}`); window.dispatchEvent(new Event('acted')); return null }
plugin.register({
  register: () => () => {}, registerMany: () => () => {}, registerSettingsPage: () => () => {},
  onEvent: () => () => {}, onDispose: () => {}, setTimeout: (fn, ms) => { const x = setTimeout(fn, ms); return () => clearTimeout(x) },
  storage: { get: (_k, d) => d, set: () => {}, remove: () => {} }, rest
})

function Panel() {
  const tab = (label, active) => jsx('span', { style: { padding: '6px 10px', fontSize: 12, fontWeight: active ? 600 : 400, color: active ? 'var(--ui-text-primary)' : 'var(--ui-text-tertiary)', borderBottom: active ? '2px solid var(--ui-accent)' : '2px solid transparent', whiteSpace: 'nowrap' }, children: label })
  return jsxs('div', { id: 'panel', style: { width: 400, height: empty ? 200 : 640, display: 'flex', flexDirection: 'column', background: 'var(--ui-bg-elevated)', border: '1px solid var(--ui-stroke-primary)', borderRadius: 8, overflow: 'hidden' }, children: [
    jsxs('div', { style: { display: 'flex', gap: 2, padding: '8px 8px 0', borderBottom: '1px solid var(--ui-stroke-secondary)' }, children: [tab('Changes', false), tab('Terminal', false), tab(t(lang, 'filesTab'), false), tab(t(lang, 'procsTab'), true)] }),
    jsx('div', { style: { flex: 1, minHeight: 0 }, children: jsx(ProcessesPane, { sessionId: FOCUSED }) })
  ] })
}

function App() {
  const [last, setLast] = useState(null)
  window.addEventListener('acted', () => setLast(actions.at(-1)))
  return jsxs('div', { style: { padding: 20, display: 'flex', gap: 20, alignItems: 'flex-start' }, children: [
    jsx(Panel, {}),
    jsx('div', { id: 'acted', style: { fontSize: 11, color: 'var(--ui-text-tertiary)', maxWidth: 260 }, children: last || '' })
  ] })
}

createRoot(document.getElementById('root')).render(jsx(QueryClientProvider, { client: queryClient, children: jsx(App, {}) }))
