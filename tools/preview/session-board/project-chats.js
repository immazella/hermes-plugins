// Project chats pane preview (demo data, mock SDK — NOT the live app). Renders the plugin's ProjectChatsPane
// unchanged ('sb-plugin' → build.cjs) in a right-panel mock: Files tree | Session files on top, the pane below.
// URL parameters: ?theme=light|dark  &lang=tr|en
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin, { ProjectChatsPane } from 'sb-plugin'
import { queryClient, host, mockRest, setDemo, demoCard } from './mock-sdk.js'

const params = new URLSearchParams(location.search)
document.documentElement.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark'
const now = Date.now() / 1000
const s = (id, title, ago, tokens, over = {}) => ({ id, title, last_active: now - ago, started_at: now - ago - 600, input_tokens: tokens, output_tokens: 0, ...over })
const HABER = { project: { id: 'p_haber', repos: [{ groups: [{ sessions: [
  s('s-board', 'şuan Session Board aktarımı', 5, 2800),
  s('s-play', 'Google Play uygulamasında API anahtarı saklama', 48 * 60, 83300),
  s('s-play-b', 'Google Play uyumluluk kontrolü', 120, 42800, { _branched_from: 's-play' }),
  s('s-play-c', 'Google Play mağaza metni', 14 * 60, 5000, { _branched_from: 's-play' }),
  s('s-wsj', 'WSJ ve Medium kaynakları', 13 * 60, 44700),
  s('s-luna', 'GPT Luna ile AI testi', 39 * 60, 1500, { _branched_from: 's-wsj' }),
  s('s-html', 'HTML ile mobil prototip', 21 * 60, 16300)
] }] }] } }
const SITE = { project: { id: 'p_site', repos: [{ groups: [{ sessions: [s('s-site', 'efekanko.se ilk sayfa', 3 * 86400, 12000)] }] }] } }
const LIST = { active_id: 'p_haber', projects: [
  { id: 'p_haber', name: 'haber akış' }, { id: 'p_site', name: 'personal site' }, { id: 'p_spor', name: 'spor lib' }] }
host.request = async (method, p) => method === 'projects.create' ? (LIST.projects.push({ id: 'p_new', name: p.name }), { project: { id: 'p_new', name: p.name } })
  : method === 'projects.list' ? LIST
  : method === 'projects.project_sessions' ? (p.project_id === 'p_site' ? SITE : p.project_id === 'p_haber' ? HABER : { project: { id: p.project_id, repos: [] } })
  : {}
host.openSession = async id => { document.getElementById('opened').textContent = `open → ${id}` }
host.state = { focusedStoredSessionId: { get: () => 's-board', listen: () => () => {} } }
setDemo({
  rows: [], settings: { language: params.get('lang') === 'en' ? 'en' : 'tr' },
  cards: {
    's-board': demoCard('s-board', { stage: 'fixing', substate: 'written-not-tested', topic: 'Proje sohbet.', purpose: 'Sol çubuk yerine proje sohbetlerini sağ panelde görmek.' }),
    's-play': demoCard('s-play', { stage: 'fixing', substate: 'written-not-tested' }),
    's-play-b': demoCard('s-play-b', { stage: 'idea' }),
    's-play-c': demoCard('s-play-c', { stage: 'done', substate: 'approved' }),
    's-wsj': demoCard('s-wsj', { stage: 'in-review', substate: 'written-not-reviewed' }),
    's-luna': demoCard('s-luna', { stage: 'done', substate: 'approved' }),
    's-html': demoCard('s-html', { stage: 'done', substate: 'approved' })
  }
})
plugin.register({
  register: () => () => {}, registerMany: () => () => {}, registerSettingsPage: () => () => {},
  onEvent: () => () => {}, onDispose: () => {}, setTimeout: (fn, ms) => { const x = setTimeout(fn, ms); return () => clearTimeout(x) },
  storage: { get: (_k, d) => d, set: () => {}, remove: () => {} },
  runAction: id => { document.getElementById('opened').textContent = `action → ${id}`; return { ok: true } },
  rest: (path, opts) => path === '/project-folder' ? Promise.resolve({ path: opts.body.path.replace('~', '/Users/efe'), created: true }) : mockRest(path, opts)
})

const muted = { color: 'var(--ui-text-tertiary)', fontSize: 12.5 }
const App = () => jsxs('div', { style: { padding: 20, display: 'flex', gap: 20, alignItems: 'flex-start' }, children: [
  jsxs('div', { style: { width: 460, height: 640, display: 'grid', gridTemplateRows: '210px 1px 1fr', gridTemplateColumns: 'minmax(0, 1fr)', background: 'var(--ui-bg-sidebar)', border: '1px solid var(--ui-stroke-primary)', borderRadius: 8, overflow: 'hidden' }, children: [
    jsxs('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr' }, children: [
      jsx('div', { style: { padding: 12, borderRight: '1px solid var(--ui-stroke-secondary)', ...muted }, children: 'HABER · ai-test · icons · index.html · manifest.json · serve.py · sw.js' }),
      jsx('div', { style: { padding: 12, ...muted }, children: 'No files produced in this session yet' })
    ] }),
    jsx('div', { style: { background: 'var(--ui-stroke-primary)' } }),
    jsx('div', { style: { minHeight: 0, minWidth: 0 }, children: jsx(ProjectChatsPane, {}) })
  ] }),
  jsx('div', { id: 'opened', style: muted })
] })
createRoot(document.getElementById('root')).render(jsx(QueryClientProvider, { client: queryClient, children: jsx(App, {}) }))
