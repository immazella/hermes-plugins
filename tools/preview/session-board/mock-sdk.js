// Mock @hermes/plugin-sdk for the browser preview (real React Query + Radix). NOT the live app.
// URL parameters (read by every page that bundles this mock):
//   ?system=en|tr|none  the computer's system language the backend reports as `system_language` in /board and
//                       /settings (default 'en'; 'none' = an older backend without the field → app-locale fallback)
//   ?locale=en|tr…      app locale returned by useI18n() (default 'en')
//   ?lang=auto|tr|en    the plugin's settings.language in /board and /settings (default 'auto')
// Demo fixtures (titles, notes, subagent goals) follow the resolved UI language. Stored identifiers and
// backend messages (English stage / substate / label ids, activity verbs, 'acceptance criteria must be
// rewritten', 409 texts from session_board_core/rules.py) stay as the backend stores them; the plugin translates them.
import { QueryClient, useQuery as rqUseQuery } from '@tanstack/react-query'
import * as RPopover from '@radix-ui/react-popover'
import * as RTooltip from '@radix-ui/react-tooltip'
import * as RSelect from '@radix-ui/react-select'
import { jsx, jsxs } from 'react/jsx-runtime'

export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
export const useQuery = opts => rqUseQuery(opts, queryClient)

const params = new URLSearchParams(globalThis.location?.search || '')
export const LOCALE = params.get('locale') || 'en'
export const LANG_PREF = ['auto', 'tr', 'en'].includes(params.get('lang')) ? params.get('lang') : 'auto'
export const SYSTEM = ['tr', 'en', 'none'].includes(params.get('system')) ? params.get('system') : 'en'
// Same contract as the plugin's resolveLang(pref, systemLang, appLocale): a manual choice wins, Auto follows the
// backend's system_language, and only without it (older backend) the app locale.
export const DEMO_LANG = LANG_PREF !== 'auto' ? LANG_PREF
  : SYSTEM !== 'none' ? SYSTEM : (LOCALE.toLowerCase().startsWith('tr') ? 'tr' : 'en')
const withSystem = obj => (SYSTEM === 'none' ? obj : { ...obj, system_language: SYSTEM })
export const useI18n = () => ({ locale: LOCALE })
const L = (en, tr) => (DEMO_LANG === 'tr' ? tr : en)

const now = Date.now() / 1000
const c = (id, over) => ({
  session_id: id, stage: 'idea', substate: null, delegation: 'ai-assisted', risk: 'medium', verification: 'visual',
  work_type: 'code', rounds: 0, model_tool: 'claude-opus-5-5', manual_override: false, needs_rewrite: false,
  note: null, substate_changed_at: now - 600, ...over
})
export const ROWS = [
  { id: 's-board', title: L('session-board plugin', 'session-board eklentisi'), preview: '' },
  { id: 's-vax', title: L('Webshop checkout flow', 'Webshop ödeme akışı'), preview: '' },
  { id: 's-research', title: L('GRPO paper survey', 'GRPO makale taraması'), preview: '' },
  { id: 's-data', title: L('Sales CSV cleanup', 'Satış CSV temizliği'), preview: '' },
  { id: 's-writing', title: L('Blog: second brain', 'Blog: ikinci beyin'), preview: '' },
  { id: 's-deploy', title: L('Prod database migration', 'Prod veritabanı göçü'), preview: '' },
  { id: 's-ui', title: L('Settings screen design', 'Ayar ekranı tasarımı'), preview: '' },
  { id: 's-test', title: L('Fix CI tests', 'CI testleri düzelt'), preview: '' },
  { id: 's-api', title: L('API key rotation', 'API anahtarı yenileme'), preview: '' },
  { id: 's-idea', title: L('Weekly report idea', 'Haftalık rapor fikri'), preview: '' },
  { id: 's-old', title: L('Old chat', 'Eski sohbet'), preview: '' }
]
const CARDS = {
  's-board': c('s-board', { stage: 'with-ai', substate: 'writing', delegation: 'ai-does-human-approves', model_tool: 'claude-opus-5-5 · patch', rounds: 0, substate_changed_at: now - 240,
    // Activity verbs are stored in English by the backend (activity.describe); the plugin translates them.
    activity: { kind: 'edit', verb: 'writing code', target: 'desktop/plugin.js', active: true, at: now - 20 } }),
  's-vax': c('s-vax', { stage: 'in-review', substate: 'written-not-reviewed', risk: 'high', delegation: 'ai-assisted', verification: 'expert', model_tool: 'claude-opus-5-5 · terminal', rounds: 1, substate_changed_at: now - 3900 }),
  's-research': c('s-research', { stage: 'with-ai', substate: 'read-not-written', work_type: 'research', verification: 'sources', model_tool: 'claude-opus-5-5 · web_extract', substate_changed_at: now - 1300 }),
  's-data': c('s-data', { stage: 'fixing', substate: 'written-not-tested', work_type: 'data', risk: 'low', verification: 'test', rounds: 2, model_tool: 'claude-opus-5-5 · execute_code' }),
  's-writing': c('s-writing', { stage: 'in-review', substate: 'awaiting-info', work_type: 'writing', risk: 'low', delegation: 'ai-assisted', note: L('Who is the target reader?', 'Hedef okur kim?') }),
  's-deploy': c('s-deploy', { stage: 'with-ai', substate: 'awaiting-approval', risk: 'high', delegation: 'ai-does-human-approves', verification: 'expert', model_tool: 'claude-opus-5-5 · terminal', substate_changed_at: now - 45 }),
  's-ui': c('s-ui', { stage: 'in-review', substate: 'changes-requested', work_type: 'design', verification: 'visual', rounds: 1 }),
  's-test': c('s-test', { stage: 'in-review', substate: 'written-not-reviewed', risk: 'low', verification: 'test', delegation: 'autonomous' }),
  's-api': c('s-api', { stage: 'with-ai', substate: 'awaiting-access', risk: 'medium', model_tool: 'claude-opus-5-5 · web_search' }),
  // The note is the backend's stored rules.REWRITE_NOTE, not user text: the plugin translates it.
  's-idea': c('s-idea', { stage: 'idea', substate: null, needs_rewrite: true, note: 'acceptance criteria must be rewritten', rounds: 3, work_type: 'writing' }),
  's-done': c('s-done', { stage: 'done', substate: 'approved', risk: 'low', verification: 'test' })
}
ROWS.push({ id: 's-done', title: L('README update', 'README güncellemesi'), preview: '' })
const META = { 's-board': { project: 'session-board' }, 's-vax': { project: 'webshop' }, 's-ui': { project: 'webshop' }, 's-test': { project: 'webshop' } }
const SUBAGENTS = {
  's-board': [
    { child_session_id: 'c1', root_id: 's-board', depth: 1, goal: L('Write the store tests', 'Store testlerini yaz'), role: 'leaf', status: 'completed', summary: L('Added 12 tests, all passing.', '12 test eklendi, hepsi geçti.'), tool_count: 14, started_at: now - 900, ended_at: now - 610, duration_ms: 290000 },
    { child_session_id: 'c2', root_id: 's-board', depth: 1, goal: L('Review the desktop badge', 'Masaüstü rozetini incele'), role: 'leaf', status: 'completed', summary: L('Fixed the contrast issue.', 'Kontrast sorunu düzeltildi.'), tool_count: 6, started_at: now - 880, ended_at: now - 700, duration_ms: 180000 },
    { child_session_id: 'c3', root_id: 's-board', depth: 1, goal: L('Document the API endpoints', 'API uç noktalarını dokümante et'), role: 'leaf', status: 'running', last_tool: 'writing docs: docs/api.md', tool_count: 9, started_at: now - 300 },
    { child_session_id: 'c4', root_id: 's-board', depth: 2, goal: L('Verify the sample requests', 'Örnek istekleri doğrula'), role: 'leaf', status: 'failed', summary: L('404: route not found', '404: rota bulunamadı'), tool_count: 3, started_at: now - 250, ended_at: now - 200, duration_ms: 50000 }
  ]
}
const SETTINGS = {
  wip_limit_review: 3, stale_minutes: 15, read_tools: ['read_file', 'search_files', 'web_search'],
  write_tools: ['write_file', 'patch', 'terminal'], test_patterns: ['\\bpytest\\b'], default_grouping: 'none', badge_text: 'short',
  language: LANG_PREF
}

// Other preview pages (e.g. review-badge.js) load their own demo data; arrays/objects are replaced in place.
export const demoCard = c
export function setDemo({ rows, cards, meta = {}, subagents = {}, settings = {} }) {
  ROWS.splice(0, ROWS.length, ...rows)
  for (const obj of [CARDS, META, SUBAGENTS]) for (const k of Object.keys(obj)) delete obj[k]
  Object.assign(CARDS, cards)
  Object.assign(META, meta)
  Object.assign(SUBAGENTS, subagents)
  Object.assign(SETTINGS, settings)
}

const decorate = card => ({
  ...card,
  classified: !!(card.delegation && card.risk && card.verification),
  stale: card.substate === 'read-not-written' && Date.now() / 1000 - card.substate_changed_at > SETTINGS.stale_minutes * 60,
  time_in_state: Date.now() / 1000 - card.substate_changed_at
})

export async function mockRest(path, opts = {}) {
  await new Promise(r => setTimeout(r, 30))
  if (path === '/board') {
    const cards = {}
    for (const [k, v] of Object.entries(CARDS)) cards[k] = decorate(v)
    return withSystem({ cards, meta: META, archived: [], subagents: SUBAGENTS, settings: SETTINGS })
  }
  if (path === '/settings') {
    if (opts.method === 'PUT' && opts.body) Object.assign(SETTINGS, opts.body)
    return withSystem({ settings: SETTINGS })
  }
  const m = path.match(/^\/cards\/([^/]+)\/(stage|substate|labels)$/)
  if (m) {
    const id = decodeURIComponent(m[1])
    const card = CARDS[id] || (CARDS[id] = c(id, { delegation: null, risk: null, verification: null, work_type: null }))
    if (m[2] === 'stage') {
      const to = opts.body.stage
      if (to === 'done' && card.risk === 'high' && card.stage !== 'in-review') {
        // Same canonical English text as session_board_core/rules.py; the plugin maps it to the UI language.
        throw new Error(`Error invoking remote method 'hermes:api': Error: 409: {"detail":"high risk: the session cannot skip the 'in-review' stage"}`)
      }
      Object.assign(card, { stage: to, substate: { idea: null, defined: null, 'with-ai': 'reading', 'in-review': 'written-not-reviewed', fixing: 'reading', done: 'approved' }[to], manual_override: true, substate_changed_at: Date.now() / 1000 })
    } else if (m[2] === 'substate') {
      card.substate = opts.body.substate
    } else {
      const merged = { ...card, ...opts.body }
      if (merged.risk === 'high' && merged.delegation === 'autonomous') {
        throw new Error('409: {"detail":"delegation \'autonomous\' is not allowed while risk is \'high\'"}')
      }
      Object.assign(card, opts.body)
    }
    return { card: decorate(card) }
  }
  throw new Error('404: {"detail":"Not Found"}')
}

export const host = {
  request: async method => (method === 'session.list' ? { sessions: ROWS } : {}),
  openSession: async id => { window.__opened = id },
  navigate: p => { window.__navigated = p },
  notify: n => console.log('notify', n),
  state: {}
}

export const ROUTES_AREA = 'routes'
export const SIDEBAR_NAV_AREA = 'sidebar.nav'
export const PALETTE_AREA = 'palette'
export const SESSION_ROW_AREAS = { leading: 'sessionRow.leading', trailing: 'sessionRow.trailing' }

const panel = {
  background: 'var(--ui-bg-elevated)', border: '1px solid var(--ui-stroke-primary)', borderRadius: 10,
  boxShadow: '0 8px 30px rgba(0,0,0,.18)', padding: 10, zIndex: 50, color: 'var(--ui-text-primary)'
}
export const Popover = RPopover.Root
export const PopoverTrigger = RPopover.Trigger
export const PopoverContent = ({ children, style, ...p }) => jsx(RPopover.Portal, { children: jsx(RPopover.Content, { sideOffset: 6, ...p, style: { ...panel, ...style }, children }) })
export const Tip = ({ label, children }) => jsx(RTooltip.Provider, {
  delayDuration: 150,
  children: jsxs(RTooltip.Root, {
    children: [
      jsx(RTooltip.Trigger, { asChild: true, children }),
      jsx(RTooltip.Portal, { children: jsx(RTooltip.Content, { side: 'bottom', sideOffset: 6, style: { ...panel, padding: '6px 8px', maxWidth: 320 }, children: label }) })
    ]
  })
})
export const SearchField = ({ value, onChange, placeholder }) => jsx('input', {
  value, placeholder, onChange: e => onChange(e.target.value),
  style: { width: '100%', font: 'inherit', fontSize: 12.5, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--ui-stroke-secondary)', background: 'transparent', color: 'var(--ui-text-primary)' }
})
export const Select = RSelect.Root
export const SelectValue = RSelect.Value
export const SelectTrigger = ({ children, style }) => jsx(RSelect.Trigger, {
  style: { ...style, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '0 8px', fontSize: 12, borderRadius: 6, border: '1px solid var(--ui-stroke-secondary)', background: 'transparent', color: 'var(--ui-text-primary)' },
  children: [children, jsx('span', { children: '▾' }, 'chev')]
})
export const SelectContent = ({ children }) => jsx(RSelect.Portal, { children: jsx(RSelect.Content, { position: 'popper', sideOffset: 4, style: { ...panel, padding: 4 }, children: jsx(RSelect.Viewport, { children }) }) })
export const SelectItem = ({ value, children }) => jsx(RSelect.Item, { value, style: { fontSize: 12.5, padding: '4px 8px', borderRadius: 4, cursor: 'pointer', outline: 'none' }, children: jsx(RSelect.ItemText, { children }) })
export const Button = ({ children, onClick }) => jsx('button', { onClick, children })
export const SegmentedControl = ({ options, value, onChange }) => jsx('div', {
  style: { display: 'inline-flex', border: '1px solid var(--ui-stroke-secondary)', borderRadius: 6, overflow: 'hidden' },
  children: options.map(o => jsx('button', { onClick: () => onChange(o.id), style: { fontSize: 12, padding: '3px 10px', border: 0, background: o.id === value ? 'var(--ui-bg-secondary)' : 'transparent', color: 'var(--ui-text-primary)' }, children: o.label }, o.id))
})

// Session files pane: right-panel pane area + nanostores-style atom reader (host.state atoms).
export const PANES_AREA = 'panes'
export const useValue = atom => atom?.get?.() ?? null
