// Visual test cases for the "review" badge (substate 'written-not-reviewed'; demo data, mock SDK — NOT the live app).
// The plugin code is loaded unchanged ('sb-plugin' → build.cjs, default: the monorepo copy session-board/desktop/plugin.js).
// The page checks itself: the expected badge text comes from a per-language table below (independent of the plugin),
// the actual text from the plugin's rendered badge; body[data-result] = "<pass>/<total>".
// URL parameters: ?view=list|board  &mode=short|long  &activity=on|off  &theme=light|dark
//                 &system=en|tr|none (backend system_language)  &locale=en|tr (app locale, useI18n)
//                 &lang=auto|tr|en (settings.language)
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import plugin from 'sb-plugin'
import { queryClient, mockRest, setDemo, demoCard, DEMO_LANG, LOCALE, LANG_PREF, SYSTEM } from './mock-sdk.js'

const params = new URLSearchParams(location.search)
const P = {
  view: params.get('view') || 'list',
  mode: params.get('mode') === 'long' ? 'long' : 'short',
  activity: params.get('activity') === 'off' ? 'off' : 'on',
  theme: params.get('theme') === 'dark' ? 'dark' : 'light',
  system: SYSTEM,
  locale: LOCALE,
  lang: LANG_PREF
}
document.documentElement.dataset.theme = P.theme
document.documentElement.lang = LOCALE.toLowerCase().startsWith('tr') ? 'tr' : 'en'

// ── expected text and case titles per UI language ────────────────────────────────────────────
const TEXT = {
  en: {
    short: 'review', long: 'written, not reviewed', runningTests: 'running tests', thinking: 'thinking',
    replying: 'replying', unclassified: 'unclassified', step: 'Step', dropped: 'Dropped step', subtask: 'Subtask',
    t: {
      i01: 'Plain review', i02: 'Plan half done (2/4)', i03: 'Plan complete (4/4)',
      i04: 'Plan with a cancelled step (not counted → 1/3)', i05: 'Last work finished (idle test 119/119 ✓)',
      i06: 'Model working: running tests + plan 3/5', i07: 'Model thinking', i08: 'Model replying + plan 4/4',
      i09: 'High risk', i10: 'Subagents running (⟳2)', i11: 'Locked: criteria must be rewritten (3 rounds)',
      i12: 'Set manually', i13: 'Unclassified (no labels)',
      i14: 'Review with a very long title: 3D Secure redirect and error messages on the checkout page',
      i15: 'In review for 3 days', i16: 'Second round (after a fix)'
    }
  },
  tr: {
    short: 'incele', long: 'yazıldı, incelenmedi', runningTests: 'test koşuyor', thinking: 'düşünüyor',
    replying: 'yanıt yazıyor', unclassified: 'sınıflandırılmamış', step: 'Adım', dropped: 'Vazgeçilen adım', subtask: 'Alt görev',
    t: {
      i01: 'Sade incele', i02: 'Plan yarıda (2/4)', i03: 'Plan tamam (4/4)', i04: 'Plan iptal adımlı (iptal sayılmaz → 1/3)',
      i05: 'Son iş bitmiş (pasif test 119/119 ✓)', i06: 'Model çalışıyor: test koşuyor + plan 3/5', i07: 'Model düşünüyor',
      i08: 'Model yanıt yazıyor + plan 4/4', i09: 'Risk yüksek', i10: 'Alt ajan çalışıyor (⟳2)',
      i11: 'Kilitli: kriter yeniden yazılmalı (3 tur)', i12: 'Elle ayarlandı', i13: 'Sınıflandırılmamış (etiketsiz)',
      i14: 'Çok uzun başlıklı inceleme: ödeme sayfasında 3D Secure yönlendirmesi ve hata mesajları',
      i15: '3 gündür incelemede', i16: 'İkinci tur (düzeltme sonrası)'
    }
  }
}
const X = TEXT[DEMO_LANG]

// ── cases ────────────────────────────────────────────────────────────────────────────────────
const now = Date.now() / 1000
const plan = (done, total, cancelled = 0) => [
  ...Array.from({ length: total }, (_, i) => ({
    id: String(i + 1), content: `${X.step} ${i + 1}`, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending'
  })),
  ...Array.from({ length: cancelled }, (_, i) => ({ id: `x${i}`, content: X.dropped, status: 'cancelled' }))
]
const reviewCard = (id, over = {}) => demoCard(id, {
  stage: 'in-review', substate: 'written-not-reviewed', delegation: 'ai-does-human-approves', risk: 'medium',
  verification: 'visual', work_type: 'code', rounds: 1, model_tool: 'claude-opus-5-5 · terminal',
  substate_changed_at: now - 1500, ...over
})
const S = X.short
const L = X.long

// Activity verbs are stored by the backend in English ('running tests', 'thinking', …); the plugin translates them.
// exp: { short, long } badge text; off: when different with live activity off; extra: suffix next to the badge (⟳n).
const CASES = [
  { id: 'i01', title: X.t.i01, card: {}, exp: { short: S, long: L } },
  { id: 'i02', title: X.t.i02, card: { plan: plan(2, 4) }, exp: { short: `${S} · 2/4`, long: `${L} · 2/4` } },
  { id: 'i03', title: X.t.i03, card: { plan: plan(4, 4) }, exp: { short: `${S} · 4/4`, long: `${L} · 4/4` } },
  { id: 'i04', title: X.t.i04, card: { plan: plan(1, 3, 1) }, exp: { short: `${S} · 1/3`, long: `${L} · 1/3` } },
  {
    id: 'i05', title: X.t.i05,
    card: {
      activity: { kind: 'test', verb: 'running tests', target: 'python -m unittest', active: false, at: now - 180, result: { passed: 119, total: 119, ok: true } },
      turn: { file_count: 3, tool_count: 14, last_test: { passed: 119, total: 119, ok: true }, started_at: now - 900, ended_at: now - 180 }
    },
    exp: { short: S, long: L }
  },
  {
    id: 'i06', title: X.t.i06,
    card: {
      plan: plan(3, 5),
      activity: { kind: 'test', verb: 'running tests', target: 'pytest tests/test_api.py', active: true, at: now - 20, result: { passed: 12, total: 12, ok: true } }
    },
    exp: { short: `${X.runningTests} 12/12 ✓ · 3/5`, long: `${X.runningTests}: pytest tests/test_api.py 12/12 ✓ · 3/5` },
    off: { short: `${S} · 3/5`, long: `${L} · 3/5` }
  },
  {
    id: 'i07', title: X.t.i07,
    card: { activity: { kind: 'think', verb: 'thinking', target: '', active: true, at: now - 5 } },
    exp: { short: X.thinking, long: X.thinking }, off: { short: S, long: L }
  },
  {
    id: 'i08', title: X.t.i08,
    card: { plan: plan(4, 4), activity: { kind: 'reply', verb: 'replying', target: '', active: true, at: now - 3 } },
    exp: { short: `${X.replying} · 4/4`, long: `${X.replying} · 4/4` }, off: { short: `${S} · 4/4`, long: `${L} · 4/4` }
  },
  { id: 'i09', title: X.t.i09, card: { risk: 'high', verification: 'expert', delegation: 'ai-assisted' }, exp: { short: S, long: L } },
  { id: 'i10', title: X.t.i10, card: {}, exp: { short: S, long: L }, extra: '⟳2' },
  {
    // The note is the backend's stored rules.REWRITE_NOTE, not user text.
    id: 'i11', title: X.t.i11,
    card: { needs_rewrite: true, rounds: 3, note: 'acceptance criteria must be rewritten' }, exp: { short: S, long: L }
  },
  { id: 'i12', title: X.t.i12, card: { manual_override: true }, exp: { short: S, long: L } },
  {
    id: 'i13', title: X.t.i13,
    card: { delegation: null, risk: null, verification: null, work_type: null },
    exp: { short: X.unclassified, long: X.unclassified }
  },
  {
    id: 'i14', title: X.t.i14,
    card: { plan: plan(12, 15) }, exp: { short: `${S} · 12/15`, long: `${L} · 12/15` }
  },
  { id: 'i15', title: X.t.i15, card: { substate_changed_at: now - 3 * 86400 }, exp: { short: S, long: L } },
  {
    id: 'i16', title: X.t.i16,
    card: {
      rounds: 2,
      activity: { kind: 'edit', verb: 'writing code', target: 'store.py', active: false, at: now - 400 },
      log: [
        { at: now - 700, kind: 'read', verb: 'reading', target: 'store.py', result: null },
        { at: now - 400, kind: 'edit', verb: 'writing code', target: 'store.py', result: null }
      ]
    },
    exp: { short: S, long: L }
  }
]

const sub = (id, n, status) => ({
  child_session_id: `${id}-c${n}`, root_id: id, depth: 1, goal: `${X.subtask} ${n}`, role: 'leaf', status,
  last_tool: status === 'running' ? 'running tests: pytest -q' : null, tool_count: 4, started_at: now - 200 + n,
  ...(status === 'running' ? {} : { ended_at: now - 60, duration_ms: 140000 })
})

setDemo({
  rows: CASES.map((k, i) => ({ id: k.id, title: `${String(i + 1).padStart(2, '0')} · ${k.title}`, preview: '' })),
  cards: Object.fromEntries(CASES.map(k => [k.id, reviewCard(k.id, k.card)])),
  meta: Object.fromEntries(CASES.map(k => [k.id, { project: 'review-test' }])),
  subagents: { i10: [sub('i10', 1, 'running'), sub('i10', 2, 'running'), sub('i10', 3, 'completed')] },
  settings: { badge_text: P.mode, badge_activity: P.activity === 'on', wip_limit_review: 3, language: P.lang }
})

const expected = k => {
  const base = (P.activity === 'off' && k.off ? k.off : k.exp)[P.mode]
  return k.extra ? `${base} ${k.extra}` : base
}
const norm = s => String(s || '').replace(/\s+/g, '')

// ── plugin registration ────────────────────────────────────────────────────────────────────────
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

// ── shell ────────────────────────────────────────────────────────────────────────────────────────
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
      jsx('strong', { style: { fontSize: 13, color: 'var(--ui-text-primary)' }, children: '"review" badge cases' }),
      jsx(Toggle, { label: 'View', k: 'view', options: [['list', 'Table'], ['board', 'Board']] }),
      jsx(Toggle, { label: 'Badge text', k: 'mode', options: [['short', 'Short'], ['long', 'Long']] }),
      jsx(Toggle, { label: 'Live activity', k: 'activity', options: [['on', 'On'], ['off', 'Off']] }),
      jsx(Toggle, { label: 'Theme', k: 'theme', options: [['light', 'Light'], ['dark', 'Dark']] }),
      jsx(Toggle, { label: 'System language', k: 'system', options: [['en', 'en'], ['tr', 'tr'], ['none', 'none (old backend)']] }),
      jsx(Toggle, { label: 'App locale', k: 'locale', options: [['en', 'en'], ['tr', 'tr']] }),
      jsx(Toggle, { label: 'Language setting', k: 'lang', options: [['auto', 'Auto'], ['tr', 'Türkçe'], ['en', 'English']] }),
      jsx('span', { id: 'summary', style: { fontSize: 12, color: 'var(--ui-text-tertiary)' } })
    ]
  })
}

function Sidebar() {
  return jsxs('aside', {
    style: { width: 290, flexShrink: 0, background: 'var(--ui-bg-sidebar)', borderRight: '1px solid var(--ui-stroke-secondary)', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: 2, overflow: 'auto' },
    children: [
      jsx('div', { style: { fontSize: 11, color: 'var(--ui-text-tertiary)', padding: '4px 10px' }, children: 'Recents (sidebar badge)' }),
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
    if (el) el.textContent = done ? `${pass}/${CASES.length} cases match (${DEMO_LANG})` : 'loading…'
    document.body.dataset.result = done ? `${pass}/${CASES.length}` : ''
    document.body.dataset.lang = DEMO_LANG
  }, [done, pass])
  const th = { textAlign: 'left', fontWeight: 600, fontSize: 11, color: 'var(--ui-text-tertiary)', padding: '6px 8px', borderBottom: '1px solid var(--ui-stroke-primary)' }
  const td = { fontSize: 12.5, padding: '7px 8px', borderBottom: '1px solid var(--ui-stroke-secondary)', verticalAlign: 'middle', color: 'var(--ui-text-primary)' }
  return jsx('div', {
    ref, style: { padding: 16, overflow: 'auto', height: '100%' },
    children: jsxs('table', {
      style: { borderCollapse: 'collapse', width: '100%', maxWidth: 1100 },
      children: [
        jsx('thead', { children: jsxs('tr', { children: ['#', 'Case', 'Expected badge', 'Actual badge (plugin code)', 'Result'].map(h => jsx('th', { style: th, children: h }, h)) }) }),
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
