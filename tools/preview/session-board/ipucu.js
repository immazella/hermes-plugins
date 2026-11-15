// Rozet ipucu önizlemesi: gerçek çekirdekle üretilmiş veri (gen-ipucu-data.py → ipucu-data.json) + gerçek eklenti kodu.
// Satırın rozetine gel → ipucu. Parametre: ?theme=light|dark
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin from 'sb-plugin'
import { queryClient, mockRest, setDemo } from './mock-sdk.js'
import DATA from './ipucu-data.json'

const theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark'
document.documentElement.dataset.theme = theme
setDemo({ rows: DATA.rows, cards: DATA.cards, subagents: DATA.subagents, settings: { badge_text: 'short', badge_activity: true } })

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
      jsx('div', { style: { fontSize: 11, color: 'var(--ui-text-tertiary)', padding: '4px 10px' }, children: 'Recents — rozete gel' }),
      ...DATA.rows.map(r => jsxs('div', {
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
