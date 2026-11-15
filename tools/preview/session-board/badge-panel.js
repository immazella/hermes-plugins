// Badge panel preview: data produced by the real core (gen-badge-panel-data.py → badge-panel-data.json) + the real plugin code.
// Hover a row's badge → hover panel; click → menu.
// URL parameters: ?theme=light|dark  &system=en|tr|none (backend system_language)  &locale=en|tr (app locale)
//                 &lang=auto|tr|en (settings.language)
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin from 'sb-plugin'
import { queryClient, mockRest, setDemo, DEMO_LANG, LOCALE } from './mock-sdk.js'
import DATA from './badge-panel-data.json'

const theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark'
document.documentElement.dataset.theme = theme
// Host chrome ('Recents') follows the app locale, like main.js.
const appLang = LOCALE.toLowerCase().startsWith('tr') ? 'tr' : 'en'
document.documentElement.lang = appLang
// Session titles are user data: pick the fixture title in the demo language.
const rows = DATA.rows.map(r => ({ id: r.id, title: (DEMO_LANG === 'tr' && r.title_tr) || r.title, preview: '' }))
setDemo({ rows, cards: DATA.cards, subagents: DATA.subagents, settings: { badge_text: 'short', badge_activity: true } })

const reg = []
plugin.register({
  register: c => { reg.push(c); return () => {} }, registerMany: cs => { reg.push(...cs); return () => {} },
  registerSettingsPage: () => () => {}, onEvent: () => () => {}, onDispose: () => {},
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
  storage: { get: (k, d) => d, set: () => {}, remove: () => {} }, rest: mockRest
})
const badge = reg.find(c => c.area === 'sessionRow.trailing')

function App() {
  return jsxs('aside', {
    style: { width: 320, minHeight: '100vh', background: 'var(--ui-bg-sidebar)', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: 2 },
    children: [
      jsx('div', { style: { fontSize: 11, color: 'var(--ui-text-tertiary)', padding: '4px 10px' }, children: appLang === 'tr' ? 'Son oturumlar' : 'Recents' }),
      ...rows.map(r => jsxs('div', {
        'data-row': r.id,
        style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 6, fontSize: 13, color: 'var(--ui-text-primary)' },
        children: [
          jsx('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: r.title }),
          badge.data.render({ sessionId: r.id })
        ]
      }, r.id))
    ]
  })
}
createRoot(document.getElementById('root')).render(jsx(QueryClientProvider, { client: queryClient, children: jsx(App, {}) }))
