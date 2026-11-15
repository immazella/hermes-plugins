// "incele" rozeti görsel test vakaları (demo veri, sahte SDK — canlı uygulama DEĞİL).
// Eklenti kodu değiştirilmeden yüklenir ('sb-plugin' → build.cjs, varsayılan canlı kopya ~/.hermes/plugins/session-board).
// Parametreler: ?view=list|board  &mode=short|long  &activity=on|off  &theme=light|dark
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin from 'sb-plugin'
import { queryClient, mockRest, setDemo, demoCard } from './mock-sdk.js'

const params = new URLSearchParams(location.search)
const P = {
  view: params.get('view') || 'list',
  mode: params.get('mode') === 'long' ? 'long' : 'short',
  activity: params.get('activity') === 'off' ? 'off' : 'on',
  theme: params.get('theme') === 'dark' ? 'dark' : 'light'
}
document.documentElement.dataset.theme = P.theme

// ── vakalar ──────────────────────────────────────────────────────────────────────────────────
const now = Date.now() / 1000
const plan = (done, total, cancelled = 0) => [
  ...Array.from({ length: total }, (_, i) => ({
    id: String(i + 1), content: `Adım ${i + 1}`, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending'
  })),
  ...Array.from({ length: cancelled }, (_, i) => ({ id: `x${i}`, content: 'Vazgeçilen adım', status: 'cancelled' }))
]
const incele = (id, over = {}) => demoCard(id, {
  stage: 'incelemede', substate: 'yazildi-incelenmedi', delegation: 'yz-yapar-ben-onaylarim', risk: 'orta',
  verification: 'goz', work_type: 'kod', rounds: 1, model_tool: 'claude-opus-5-5 · terminal',
  substate_changed_at: now - 1500, ...over
})
const S = 'incele'
const L = 'yazıldı, incelenmedi'

// exp: { short, long } rozet metni; off: anlık iş kapalıyken farklıysa; extra: rozetin yanındaki ek (⟳n).
const CASES = [
  { id: 'i01', title: 'Sade incele', card: {}, exp: { short: S, long: L } },
  { id: 'i02', title: 'Plan yarıda (2/4)', card: { plan: plan(2, 4) }, exp: { short: `${S} · 2/4`, long: `${L} · 2/4` } },
  { id: 'i03', title: 'Plan tamam (4/4)', card: { plan: plan(4, 4) }, exp: { short: `${S} · 4/4`, long: `${L} · 4/4` } },
  { id: 'i04', title: 'Plan iptal adımlı (iptal sayılmaz → 1/3)', card: { plan: plan(1, 3, 1) }, exp: { short: `${S} · 1/3`, long: `${L} · 1/3` } },
  {
    id: 'i05', title: 'Son iş bitmiş (pasif test 119/119 ✓)',
    card: {
      activity: { kind: 'test', verb: 'test koşuyor', target: 'python -m unittest', active: false, at: now - 180, result: { passed: 119, total: 119, ok: true } },
      turn: { file_count: 3, tool_count: 14, last_test: { passed: 119, total: 119, ok: true }, started_at: now - 900, ended_at: now - 180 }
    },
    exp: { short: S, long: L }
  },
  {
    id: 'i06', title: 'Model çalışıyor: test koşuyor + plan 3/5',
    card: {
      plan: plan(3, 5),
      activity: { kind: 'test', verb: 'test koşuyor', target: 'pytest tests/test_api.py', active: true, at: now - 20, result: { passed: 12, total: 12, ok: true } }
    },
    exp: { short: 'test koşuyor 12/12 ✓ · 3/5', long: 'test koşuyor: pytest tests/test_api.py 12/12 ✓ · 3/5' },
    off: { short: `${S} · 3/5`, long: `${L} · 3/5` }
  },
  {
    id: 'i07', title: 'Model düşünüyor',
    card: { activity: { kind: 'think', verb: 'düşünüyor', target: '', active: true, at: now - 5 } },
    exp: { short: 'düşünüyor', long: 'düşünüyor' }, off: { short: S, long: L }
  },
  {
    id: 'i08', title: 'Model yanıt yazıyor + plan 4/4',
    card: { plan: plan(4, 4), activity: { kind: 'reply', verb: 'yanıt yazıyor', target: '', active: true, at: now - 3 } },
    exp: { short: 'yanıt yazıyor · 4/4', long: 'yanıt yazıyor · 4/4' }, off: { short: `${S} · 4/4`, long: `${L} · 4/4` }
  },
  { id: 'i09', title: 'Risk yüksek', card: { risk: 'yuksek', verification: 'uzman', delegation: 'yz-destekli' }, exp: { short: S, long: L } },
  { id: 'i10', title: 'Alt ajan çalışıyor (⟳2)', card: {}, exp: { short: S, long: L }, extra: '⟳2' },
  {
    id: 'i11', title: 'Kilitli: kriter yeniden yazılmalı (3 tur)',
    card: { needs_rewrite: true, rounds: 3, note: 'kriter yeniden yazılmalı' }, exp: { short: S, long: L }
  },
  { id: 'i12', title: 'Elle ayarlandı', card: { manual_override: true }, exp: { short: S, long: L } },
  {
    id: 'i13', title: 'Sınıflandırılmamış (etiketsiz)',
    card: { delegation: null, risk: null, verification: null, work_type: null },
    exp: { short: 'sınıflandırılmamış', long: 'sınıflandırılmamış' }
  },
  {
    id: 'i14', title: 'Çok uzun başlıklı inceleme: ödeme sayfasında 3D Secure yönlendirmesi ve hata mesajları',
    card: { plan: plan(12, 15) }, exp: { short: `${S} · 12/15`, long: `${L} · 12/15` }
  },
  { id: 'i15', title: '3 gündür incelemede', card: { substate_changed_at: now - 3 * 86400 }, exp: { short: S, long: L } },
  {
    id: 'i16', title: 'İkinci tur (düzeltme sonrası)',
    card: {
      rounds: 2,
      activity: { kind: 'edit', verb: 'kod yazıyor', target: 'store.py', active: false, at: now - 400 },
      log: [
        { at: now - 700, kind: 'read', verb: 'okuyor', target: 'store.py', result: null },
        { at: now - 400, kind: 'edit', verb: 'kod yazıyor', target: 'store.py', result: null }
      ]
    },
    exp: { short: S, long: L }
  }
]

const sub = (id, n, status) => ({
  child_session_id: `${id}-c${n}`, root_id: id, depth: 1, goal: `Alt görev ${n}`, role: 'leaf', status,
  last_tool: status === 'running' ? 'terminal' : null, tool_count: 4, started_at: now - 200 + n,
  ...(status === 'running' ? {} : { ended_at: now - 60, duration_ms: 140000 })
})

setDemo({
  rows: CASES.map((k, i) => ({ id: k.id, title: `${String(i + 1).padStart(2, '0')} · ${k.title}`, preview: '' })),
  cards: Object.fromEntries(CASES.map(k => [k.id, incele(k.id, k.card)])),
  meta: Object.fromEntries(CASES.map(k => [k.id, { project: 'incele-test' }])),
  subagents: { i10: [sub('i10', 1, 'running'), sub('i10', 2, 'running'), sub('i10', 3, 'completed')] },
  settings: { badge_text: P.mode, badge_activity: P.activity === 'on', wip_limit_review: 3 }
})

const expected = k => {
  const base = (P.activity === 'off' && k.off ? k.off : k.exp)[P.mode]
  return k.extra ? `${base} ${k.extra}` : base
}
const norm = s => String(s || '').replace(/\s+/g, '')

// ── eklenti kaydı ────────────────────────────────────────────────────────────────────────────
const reg = []
const store = new Map()
plugin.register({
  register: c => { reg.push(c); return () => {} },
  registerMany: cs => { reg.push(...cs); return () => {} },
  registerSettingsPage: () => () => {},
  onEvent: () => () => {},
  onDispose: () => {},
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
  storage: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v), remove: k => store.delete(k) },
  rest: mockRest
})
const route = reg.find(c => c.area === 'routes')
const badge = reg.find(c => c.area === 'sessionRow.trailing')

// ── kabuk ────────────────────────────────────────────────────────────────────────────────────
const link = (key, value) => {
  const q = new URLSearchParams({ ...P, [key]: value })
  return `?${q}`
}
function Toggle({ label, k, options }) {
  return jsxs('span', {
    style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--ui-text-tertiary)' },
    children: [label, ...options.map(([v, text]) => jsx('a', {
      href: link(k, v), 'data-toggle': `${k}=${v}`,
      style: {
        padding: '2px 8px', borderRadius: 6, textDecoration: 'none', fontSize: 12,
        color: P[k] === v ? 'var(--ui-accent)' : 'var(--ui-text-secondary)',
        border: `1px solid ${P[k] === v ? 'var(--ui-accent)' : 'var(--ui-stroke-secondary)'}`
      },
      children: text
    }, v))]
  })
}

function Toolbar() {
  return jsxs('div', {
    style: { display: 'flex', alignItems: 'center', gap: 16, padding: '8px 12px', borderBottom: '1px solid var(--ui-stroke-secondary)', background: 'var(--ui-bg-sidebar)', flexWrap: 'wrap' },
    children: [
      jsx('strong', { style: { fontSize: 13, color: 'var(--ui-text-primary)' }, children: '"incele" rozet vakaları' }),
      jsx(Toggle, { label: 'Görünüm', k: 'view', options: [['list', 'Tablo'], ['board', 'Pano']] }),
      jsx(Toggle, { label: 'Rozet metni', k: 'mode', options: [['short', 'Kısa'], ['long', 'Uzun']] }),
      jsx(Toggle, { label: 'Anlık iş', k: 'activity', options: [['on', 'Açık'], ['off', 'Kapalı']] }),
      jsx(Toggle, { label: 'Tema', k: 'theme', options: [['light', 'Açık'], ['dark', 'Koyu']] }),
      jsx('span', { id: 'summary', style: { fontSize: 12, color: 'var(--ui-text-tertiary)' } })
    ]
  })
}

function Sidebar() {
  return jsxs('aside', {
    style: { width: 290, flexShrink: 0, background: 'var(--ui-bg-sidebar)', borderRight: '1px solid var(--ui-stroke-secondary)', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: 2, overflow: 'auto' },
    children: [
      jsx('div', { style: { fontSize: 11, color: 'var(--ui-text-tertiary)', padding: '4px 10px' }, children: 'Recents (kenar çubuğu rozeti)' }),
      ...CASES.map((k, i) => jsxs('div', {
        style: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', borderRadius: 6, fontSize: 13, color: 'var(--ui-text-primary)' },
        children: [
          jsx('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: `${String(i + 1).padStart(2, '0')} · ${k.title}` }),
          badge.data.render({ sessionId: k.id })
        ]
      }, k.id))
    ]
  })
}

function CaseTable() {
  const ref = useRef(null)
  const [results, setResults] = useState({})
  useEffect(() => {
    const t = setInterval(() => {
      const out = {}
      for (const k of CASES) {
        const cell = ref.current?.querySelector(`[data-actual="${k.id}"]`)
        const text = cell?.textContent || ''
        if (text) out[k.id] = { text, ok: norm(text) === norm(expected(k)) }
      }
      setResults(prev => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out))
    }, 300)
    return () => clearInterval(t)
  }, [])
  const done = Object.keys(results).length === CASES.length
  const pass = Object.values(results).filter(r => r.ok).length
  useEffect(() => {
    const el = document.getElementById('summary')
    if (el) el.textContent = done ? `${pass}/${CASES.length} vaka beklenenle aynı` : 'yükleniyor…'
    document.body.dataset.result = done ? `${pass}/${CASES.length}` : ''
  }, [done, pass])
  const th = { textAlign: 'left', fontWeight: 600, fontSize: 11, color: 'var(--ui-text-tertiary)', padding: '6px 8px', borderBottom: '1px solid var(--ui-stroke-primary)' }
  const td = { fontSize: 12.5, padding: '7px 8px', borderBottom: '1px solid var(--ui-stroke-secondary)', verticalAlign: 'middle', color: 'var(--ui-text-primary)' }
  return jsx('div', {
    ref, style: { padding: 16, overflow: 'auto', height: '100%' },
    children: jsxs('table', {
      style: { borderCollapse: 'collapse', width: '100%', maxWidth: 1100 },
      children: [
        jsx('thead', { children: jsxs('tr', { children: ['#', 'Vaka', 'Beklenen rozet', 'Gerçek rozet (eklenti kodu)', 'Sonuç'].map(h => jsx('th', { style: th, children: h }, h)) }) }),
        jsx('tbody', {
          children: CASES.map((k, i) => {
            const r = results[k.id]
            return jsxs('tr', {
              children: [
                jsx('td', { style: { ...td, color: 'var(--ui-text-tertiary)', width: 30 }, children: String(i + 1).padStart(2, '0') }),
                jsx('td', { style: td, children: k.title }),
                jsx('td', { style: { ...td, fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 11.5 }, children: expected(k) }),
                jsx('td', { style: td, children: jsx('span', { 'data-actual': k.id, style: { display: 'inline-flex' }, children: badge.data.render({ sessionId: k.id }) }) }),
                jsx('td', { style: { ...td, fontWeight: 600, color: !r ? 'var(--ui-text-tertiary)' : r.ok ? 'var(--ui-green)' : 'var(--ui-red)' }, children: !r ? '…' : r.ok ? '✓' : `✗ ${r.text}` })
              ]
            }, k.id)
          })
        })
      ]
    })
  })
}

function App() {
  return jsxs('div', {
    style: { display: 'flex', flexDirection: 'column', height: '100vh' },
    children: [
      jsx(Toolbar, {}),
      jsxs('div', {
        style: { display: 'flex', flex: 1, minHeight: 0 },
        children: [
          jsx(Sidebar, {}),
          jsx('main', { style: { flex: 1, minWidth: 0, background: 'var(--ui-bg-editor)' }, children: P.view === 'board' ? route.render() : jsx(CaseTable, {}) })
        ]
      })
    ]
  })
}

createRoot(document.getElementById('root')).render(jsx(QueryClientProvider, { client: queryClient, children: jsx(App, {}) }))
