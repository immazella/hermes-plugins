// Preview shell for audit-center (demo data from make_demo_data.py, mock SDK — not the live app).
// URL parameters: ?system=en|tr|none (the computer's system language the mock backend reports as meta.system_lang and
//                 from GET /locale; default en; none = an older backend without both → app-locale fallback)
//                 &locale=en|tr (app locale, useI18n)  &lang=auto|tr|en (seeds ctx.storage 'language')
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin from '../../../audit-center/desktop/plugin.js'
import { queryClient, LOCALE } from './mock-sdk.js'
import demo from './demo-data.json'

const params = new URLSearchParams(location.search)
const SYSTEM = ['tr', 'en', 'none'].includes(params.get('system')) ? params.get('system') : 'en'
const appLang = LOCALE.toLowerCase().startsWith('tr') ? 'tr' : 'en'
document.documentElement.lang = appLang

// ctx.storage: Map-backed, seeded with the language preference when ?lang= is given.
const store = new Map()
if (['auto', 'tr', 'en'].includes(params.get('lang'))) store.set('language', params.get('lang'))
const storage = {
  get: (k, d) => (store.has(k) ? store.get(k) : d),
  set: (k, v) => { store.set(k, v) },
  remove: k => { store.delete(k) }
}

// ctx.i18n: the host resolves registered bundles against the app locale (tr → 'tr', anything else → 'en').
const bundles = {}
const i18n = {
  register: b => { Object.assign(bundles, b) },
  t: key => bundles[appLang]?.[key] ?? bundles.en?.[key] ?? key,
  onLocaleChange: () => () => {}
}

// The backend answers in the requested `lang` (tr|en); without `lang` it answers in the system language (an older
// backend defaulted to Turkish). demo-data.json holds one response per language; meta.system_lang is set from ?system=.
const pick = (entry, path) => {
  const asked = new URLSearchParams(path.split('?')[1] || '').get('lang')
  const lang = asked === 'tr' || asked === 'en' ? asked : SYSTEM === 'none' ? 'tr' : SYSTEM
  const res = entry[lang]
  if (!res?.meta) return res
  const meta = { ...res.meta }
  if (SYSTEM === 'none') delete meta.system_lang
  else meta.system_lang = SYSTEM
  return { ...res, meta }
}

const reg = []
const files = new Map()
plugin.register({
  register: c => { reg.push(c); return () => {} },
  registerMany: cs => { reg.push(...cs); return () => {} },
  storage,
  i18n,
  rest: async path => {
    await new Promise(r => setTimeout(r, 20))
    if (path === '/locale' && SYSTEM !== 'none') return { system_language: SYSTEM }
    if (path.startsWith('/snapshot')) return pick(demo.snapshot, path)
    if (path.startsWith('/export')) return pick(demo.export, path)
    throw new Error('404')
  },
  files: {
    folders: async () => [{ id: 'grant-1', name: 'audit-exports' }],
    requestFolder: async () => ({ id: 'grant-1', name: 'audit-exports' }),
    writeText: async (id, name, text) => { files.set(name, text); return { ok: true, path: name, size: text.length } },
    readText: async (id, name) => files.get(name)
  }
})
const route = reg.find(c => c.area === 'routes')
const Page = route.render
// The nav label may be re-registered on a language change; the last registration wins.
const navLabel = () => [...reg].reverse().find(c => c.area === 'sidebar.nav')?.data?.label || 'Audit Center'

// Host chrome follows the app locale, like the real desktop shell.
const CHROME = { en: { newSession: 'New session' }, tr: { newSession: 'Yeni oturum' } }[appLang]

function NavRow({ label, active }) {
  return jsx('div', {
    style: { padding: '5px 10px', borderRadius: 6, fontSize: 13, color: 'var(--ui-text-secondary)', background: active ? 'var(--ui-row-active-background)' : 'transparent' },
    children: label
  })
}

createRoot(document.getElementById('root')).render(jsx(QueryClientProvider, {
  client: queryClient,
  children: jsxs('div', {
    style: { display: 'flex', minHeight: '100vh' },
    children: [
      jsxs('aside', {
        style: { width: 220, flexShrink: 0, background: 'var(--ui-bg-sidebar)', borderRight: '1px solid var(--ui-stroke-secondary)', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: 2 },
        children: [CHROME.newSession, 'Capabilities', 'Messaging', 'Artifacts'].map(l => jsx(NavRow, { label: l }, l)).concat([jsx(NavRow, { label: navLabel(), active: true }, 'audit')])
      }),
      jsx('main', { style: { flex: 1, minWidth: 0, background: 'var(--ui-bg-editor)' }, children: jsx(Page, {}) })
    ]
  })
}))
