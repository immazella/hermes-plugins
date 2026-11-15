// Preview shell for audit-center (demo data from make_demo_data.py, mock SDK — not the live app).
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin from '../../../audit-center/desktop/plugin.js'
import { queryClient } from './mock-sdk.js'
import demo from './demo-data.json'

const reg = []
const files = new Map()
plugin.register({
  register: c => { reg.push(c); return () => {} },
  registerMany: cs => { reg.push(...cs); return () => {} },
  rest: async path => {
    await new Promise(r => setTimeout(r, 20))
    if (path.startsWith('/snapshot')) return demo.snapshot
    if (path.startsWith('/export')) return demo.export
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
const nav = reg.find(c => c.area === 'sidebar.nav')
const Page = route.render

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
        children: ['Yeni oturum', 'Capabilities', 'Messaging', 'Artifacts'].map(l => jsx(NavRow, { label: l }, l)).concat([jsx(NavRow, { label: nav?.data?.label || nav?.data?.title || 'Denetim Merkezi', active: true }, 'audit')])
      }),
      jsx('main', { style: { flex: 1, minWidth: 0, background: 'var(--ui-bg-editor)' }, children: jsx(Page, {}) })
    ]
  })
}))
