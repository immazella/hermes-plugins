// Preview shell (demo data, mock SDK — not the live app): a fake sidebar (Capabilities, Messaging, Artifacts,
// Kanban + session rows) plus the route / badge / settings contributions the plugin registers itself.
// The plugin code is loaded unchanged ('sb-plugin' → build.cjs).
// URL parameters: ?view=board|settings|chat  &system=en|tr|none (backend system_language)  &locale=en|tr (app locale)
//                 &lang=auto|tr|en (settings.language)
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin from 'sb-plugin'
import { queryClient, mockRest, ROWS, LOCALE } from './mock-sdk.js'

// Host chrome follows the app locale, like the real desktop shell. The plugin samples
// document.documentElement.lang for registration-time labels, so set it before register().
const appLang = LOCALE.toLowerCase().startsWith('tr') ? 'tr' : 'en'
document.documentElement.lang = appLang
const CHROME = {
  en: { newSession: 'New session', recents: 'Recents', chat: 'Chat view (preview)' },
  tr: { newSession: 'Yeni oturum', recents: 'Son oturumlar', chat: 'Sohbet görünümü (önizleme)' }
}[appLang]

const reg = []
const pages = []
const store = new Map()
plugin.register({
  register: c => { reg.push(c); return () => {} },
  registerMany: cs => { reg.push(...cs); return () => {} },
  registerSettingsPage: p => { pages.push(p); return () => {} },
  onEvent: () => () => {},
  onDispose: () => {},
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
  storage: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v), remove: k => store.delete(k) },
  rest: mockRest
})
const route = reg.find(c => c.area === 'routes')
const nav = reg.find(c => c.area === 'sidebar.nav')
const badge = reg.find(c => c.area === 'sessionRow.trailing')

function NavRow({ label, icon, active, onClick }) {
  return jsxs('div', {
    onClick,
    style: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', borderRadius: 6, fontSize: 13, cursor: 'pointer', color: 'var(--ui-text-secondary)', background: active ? 'var(--ui-row-active-background)' : 'transparent' },
    children: [jsx('span', { style: { width: 16, textAlign: 'center', opacity: 0.7 }, children: icon }), label]
  })
}

function App() {
  const [view, setView] = useState(new URLSearchParams(location.search).get('view') || 'board')
  return jsxs('div', {
    style: { display: 'flex', height: '100vh' },
    children: [
      jsxs('aside', {
        style: { width: 290, flexShrink: 0, background: 'var(--ui-bg-sidebar)', borderRight: '1px solid var(--ui-stroke-secondary)', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: 2, overflow: 'auto' },
        children: [
          jsx(NavRow, { label: CHROME.newSession, icon: '＋' }),
          jsx(NavRow, { label: 'Capabilities', icon: '◇' }),
          jsx(NavRow, { label: 'Messaging', icon: '✉' }),
          jsx(NavRow, { label: 'Artifacts', icon: '▣' }),
          jsx(NavRow, { label: nav.data.label, icon: '▦', active: view === 'board', onClick: () => setView('board') }),
          jsx('div', { style: { fontSize: 11, color: 'var(--ui-text-tertiary)', padding: '14px 10px 4px' }, children: CHROME.recents }),
          ...ROWS.map(r => jsxs('div', {
            onClick: () => setView('chat'),
            style: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', borderRadius: 6, fontSize: 13, color: 'var(--ui-text-primary)', cursor: 'pointer' },
            children: [
              jsx('span', { style: { width: 6, height: 6, borderRadius: 3, background: 'var(--ui-text-quaternary)', flexShrink: 0 } }),
              jsx('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: r.title }),
              badge.data.render({ sessionId: r.id })
            ]
          }, r.id))
        ]
      }),
      jsx('main', {
        style: { flex: 1, minWidth: 0, background: 'var(--ui-bg-editor)' },
        children: view === 'board' ? route.render() : view === 'settings' ? jsx('div', { style: { padding: 20 }, children: pages[0].render() }) : jsx('div', { style: { padding: 24, color: 'var(--ui-text-tertiary)' }, children: CHROME.chat })
      })
    ]
  })
}

createRoot(document.getElementById('root')).render(jsx(QueryClientProvider, { client: queryClient, children: jsx(App, {}) }))
