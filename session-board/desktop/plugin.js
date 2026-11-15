// session-board — masaüstü yarısı: oturum satırı rozeti + /session-board Kanban sayfası + ayar sayfası.
// Düz ESM, derleme yok. Tek içe aktarma yüzeyi @hermes/plugin-sdk + react. Kurallar arka uçta
// (dashboard/plugin_api.py → session_board_core.rules); burada yalnızca 409 nedenleri gösterilir.
import * as sdk from '@hermes/plugin-sdk'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const { host } = sdk
const PLUGIN_ID = 'session-board'
const ROUTE = '/session-board'
const QK = ['session-board']

// ── sabitler (session_board_core/rules.py ile aynı) ───────────────────────────────────────────
export const STAGES = ['fikir', 'tanimli', 'yapay-zekada', 'incelemede', 'duzeltmede', 'bitti']
export const STAGE_LABEL = {
  fikir: 'Fikir', tanimli: 'Tanımlı', 'yapay-zekada': 'Yapay zekâda',
  incelemede: 'İncelemede', duzeltmede: 'Düzeltmede', bitti: 'Bitti'
}
const STAGE_VAR = {
  fikir: '--ui-text-tertiary', tanimli: '--ui-cyan', 'yapay-zekada': '--ui-blue',
  incelemede: '--ui-purple', duzeltmede: '--ui-orange', bitti: '--ui-green'
}
export const SUBSTATES = [
  'okunuyor', 'okundu-yazilmadi', 'yaziliyor', 'yazildi-test-edilmedi',
  'onay-bekliyor', 'bilgi-bekliyor', 'erisim-bekliyor',
  'yazildi-incelenmedi', 'duzeltme-istendi', 'onaylandi'
]
export const WAITING = ['onay-bekliyor', 'bilgi-bekliyor', 'erisim-bekliyor']
export const WAITING_ON_ME = ['onay-bekliyor', 'bilgi-bekliyor', 'yazildi-incelenmedi']
const SUBSTATE_TEXT = {
  short: {
    okunuyor: 'okuyor', 'okundu-yazilmadi': 'okundu', yaziliyor: 'yazıyor', 'yazildi-test-edilmedi': 'test yok',
    'onay-bekliyor': 'onay?', 'bilgi-bekliyor': 'bilgi?', 'erisim-bekliyor': 'erişim?',
    'yazildi-incelenmedi': 'incele', 'duzeltme-istendi': 'düzelt', onaylandi: 'onaylı'
  },
  long: {
    okunuyor: 'okunuyor', 'okundu-yazilmadi': 'okundu, yazılmadı', yaziliyor: 'yazılıyor',
    'yazildi-test-edilmedi': 'yazıldı, test edilmedi', 'onay-bekliyor': 'onay bekliyor',
    'bilgi-bekliyor': 'bilgi bekliyor', 'erisim-bekliyor': 'erişim bekliyor',
    'yazildi-incelenmedi': 'yazıldı, incelenmedi', 'duzeltme-istendi': 'düzeltme istendi', onaylandi: 'onaylandı'
  }
}
export const LABELS = {
  delegation: { title: 'Delegasyon', values: ['ben', 'yz-destekli', 'yz-yapar-ben-onaylarim', 'otonom'] },
  risk: { title: 'Risk', values: ['dusuk', 'orta', 'yuksek'] },
  verification: { title: 'Doğrulama', values: ['test', 'goz', 'kaynak', 'uzman'] },
  work_type: { title: 'İş türü', values: ['kod', 'arastirma', 'veri', 'yazi', 'tasarim'] }
}
const VALUE_TEXT = {
  ben: 'ben', 'yz-destekli': 'yz destekli', 'yz-yapar-ben-onaylarim': 'yz yapar, ben onaylarım', otonom: 'otonom',
  dusuk: 'düşük', orta: 'orta', yuksek: 'yüksek', test: 'test', goz: 'göz', kaynak: 'kaynak', uzman: 'uzman',
  kod: 'kod', arastirma: 'araştırma', veri: 'veri', yazi: 'yazı', tasarim: 'tasarım'
}
export const GROUPINGS = [
  { id: 'none', label: 'Yok' }, { id: 'work_type', label: 'İş türü' }, { id: 'delegation', label: 'Delegasyon' },
  { id: 'risk', label: 'Risk' }, { id: 'project', label: 'Proje' }
]

// ── saf yardımcılar (tests/desktop_smoke.test.mjs) ────────────────────────────────────────────
export function substateText(card, mode = 'short') {
  if (!card) return 'sınıflandırılmamış'
  if (card.substate) return (SUBSTATE_TEXT[mode] || SUBSTATE_TEXT.short)[card.substate] || card.substate
  return (STAGE_LABEL[card.stage] || card.stage || '').toLocaleLowerCase('tr')
}

// ── işlem grupları: her grubun kendi rengi (session_board_core/activity.GROUPS ile aynı adlar) ──────────
export const GROUP_COLOR = {
  Okuma: '#7f8ea3', Kod: '#4f86f7', 'Sınama': '#7cb518', Test: '#22a55a', Belge: '#c9a400', Git: '#a87a52',
  Commit: '#f2762e', Derleme: '#6f9a7a', 'Çalıştırma': '#14a3b8', Web: '#c74fd0', 'Görsel': '#5aa9e6',
  'Düşünme': '#ec6fa0', Plan: '#16a394', Soru: '#d9b21c', Ajan: '#7068f0', 'Hafıza': '#a46ee8', 'Diğer': '#9a9ea6'
}
export const FAIL_COLOR = 'var(--ui-red)'
export const groupColor = name => GROUP_COLOR[name] || GROUP_COLOR['Diğer']

const tone = (varName, extra = {}) => ({ varName, color: `var(${varName})`, faint: false, attention: false, ...extra })

// Rozet rengi: bekleme > hata > anlık işin grubu (model çalışırken) > aşama.
export function chipTone(card, settings = {}) {
  if (!card || !card.classified) return tone('--ui-text-quaternary', { faint: true })
  if (card.substate === 'erisim-bekliyor') return tone('--ui-red', { attention: true })
  if (WAITING.includes(card.substate)) return tone('--ui-yellow', { attention: true })
  const base = tone(STAGE_VAR[card.stage] || '--ui-text-tertiary')
  if (activityText(card, 'short', settings)) {
    const a = card.activity
    if (a.kind === 'test' && a.result && a.result.ok === false) return { ...base, color: FAIL_COLOR }
    if (a.group) return { ...base, color: groupColor(a.group) }
  }
  return base
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  if (s < 60) return 'az önce'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} dk`
  const hrs = Math.floor(m / 60)
  if (hrs < 24) return m % 60 ? `${hrs} sa ${m % 60} dk` : `${hrs} sa`
  return `${Math.floor(hrs / 24)} g`
}

// ── anlık iş, plan, tur ───────────────────────────────────────────────────────────────────────
const PLAN_MARK = { completed: '●', in_progress: '◐', pending: '○', cancelled: '✕' }

export function activityLabel(a, mode = 'short') {
  if (!a) return ''
  let text = a.verb || ''
  if (mode === 'long' && a.target && a.target !== text) text = `${text}: ${a.target}`
  if (a.kind === 'test' && a.result) {
    const mark = a.result.ok ? '✓' : '✗'
    text += a.result.total != null ? ` ${a.result.passed}/${a.result.total} ${mark}` : ` ${mark}`
  }
  return text
}

export function planSymbols(plan) {
  return (plan || []).map(s => PLAN_MARK[s.status] || '○').join('')
}

export function planProgress(plan) {
  const items = (plan || []).filter(s => s.status !== 'cancelled')
  const current = items.find(s => s.status === 'in_progress') || items.find(s => s.status === 'pending')
  return { done: items.filter(s => s.status === 'completed').length, total: items.length, current: current?.content || '' }
}

export function activityText(card, mode = 'short', settings = {}) {
  if (settings?.badge_activity === false) return null
  const a = card?.activity
  if (!a?.active || WAITING.includes(card.substate)) return null  // model çalışıyor; yalnız beklemeler önde
  const text = activityLabel(a, mode)
  const p = planProgress(card.plan)
  return p.total ? `${text} · ${p.done}/${p.total}` : text
}

// Rozet metni: anlık iş (sayacı içinde) ya da alt durum + plan sayacı ("incele · 2/4").
export function badgeText(card, mode = 'short', settings = {}) {
  const live = activityText(card, mode, settings)
  if (live) return live
  if (card && !card.classified) return 'sınıflandırılmamış'
  const base = substateText(card, mode)
  const p = planProgress(card?.plan)
  return p.total ? `${base} · ${p.done}/${p.total}` : base
}

const ago = s => (s < 60 ? 'az önce' : `${formatDuration(s)} önce`)

export function turnSummary(card, now) {
  const t = card?.turn
  if (!t || !t.tool_count) return null
  const parts = []
  const files = t.file_count ?? t.files?.length ?? 0
  if (files) parts.push(`${files} dosya`)
  if (t.last_test) {
    const mark = t.last_test.ok ? '✓' : '✗'
    parts.push(t.last_test.total != null ? `test ${t.last_test.passed}/${t.last_test.total} ${mark}` : `test ${mark}`)
  }
  parts.push(`${t.tool_count} araç`)
  if (t.started_at) parts.push(formatDuration((t.ended_at || now) - t.started_at))
  return `Bu tur: ${parts.join(' · ')}`
}

function clock(at) {
  if (!at) return ''
  const d = new Date(at * 1000)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// ── alt ajanlar ───────────────────────────────────────────────────────────────────────────────
export const SUBAGENT_ICON = { running: '⟳', completed: '✓', failed: '✗', interrupted: '‖', unknown: '?' }
export const SUBAGENT_LABEL = {
  running: 'çalışıyor', completed: 'tamamlandı', failed: 'başarısız', interrupted: 'kesildi', unknown: 'bilinmiyor'
}
export const SUBAGENT_VISIBLE = 5

export function subagentCounts(list = []) {
  const by = s => list.filter(x => x.status === s).length
  return { total: list.length, done: by('completed'), running: by('running'), failed: by('failed') }
}

function spanText(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  return s < 60 ? `${s} sn` : formatDuration(s)
}

export function subagentLine(row, now) {
  const icon = SUBAGENT_ICON[row.status] || SUBAGENT_ICON.unknown
  let tail = ''
  if (row.status === 'running') {
    tail = row.last_tool || (row.started_at ? spanText(now - row.started_at) : '')
  } else if (row.duration_ms != null) {
    tail = spanText(row.duration_ms / 1000)
  } else if (row.started_at && row.ended_at) {
    tail = spanText(row.ended_at - row.started_at)
  }
  return `${icon} ${row.goal || row.child_session_id}${tail ? ` · ${tail}` : ''}`
}

export function subagentTooltip(row) {
  return [
    row.goal || row.child_session_id,
    `Durum: ${SUBAGENT_LABEL[row.status] || row.status}${row.role ? ` · rol: ${row.role}` : ''}` +
      (row.tool_count ? ` · ${row.tool_count} araç` : ''),
    row.summary ? `Özet: ${row.summary}` : null
  ].filter(Boolean).join('\n')
}

function subagentsOf(data, ids) {
  const out = []
  const seen = new Set()
  for (const id of ids) {
    for (const row of data?.subagents?.[id] || []) {
      if (!seen.has(row.child_session_id)) {
        seen.add(row.child_session_id)
        out.push(row)
      }
    }
  }
  return out.sort((a, b) => (a.started_at || 0) - (b.started_at || 0))
}

export function extractError(error) {
  const text = String(error?.message ?? error ?? '')
  const json = text.match(/\{[\s\S]*\}/)
  if (json) {
    try {
      const parsed = JSON.parse(json[0])
      if (parsed && typeof parsed.detail === 'string') return parsed.detail
    } catch {
      /* düz metne düş */
    }
  }
  return text.replace(/^Error(?: invoking remote method[^:]*:)?\s*(?:Error:\s*)?/, '').trim() || 'bilinmeyen hata'
}

export function rootOf(row) {
  return row._lineage_root_id || row.id || row.session_id
}

// Bir satırın taşıyabileceği tüm kimlikler: durable kök, depolanan id, canlı session_id, çözülen tip.
export function idsOf(row) {
  return new Set([row._lineage_root_id, row.id, row.session_id, row.resolved_id].filter(Boolean))
}

const LIST_LIMIT = 200 // gateway session.list sınırı: 1..200

// Paylaşılan (canonical) gateway: scope 'stored' kayıtlı sohbetleri, varsayılan 'live' açık olanları verir.
// Eski gateway 'scope' anahtarını reddeder; o zaman kapsamsız çağrı tek kaynak olur.
export async function listSessions() {
  const results = await Promise.allSettled([
    host.request('session.list', { scope: 'stored', limit: LIST_LIMIT }),
    host.request('session.list', { limit: LIST_LIMIT })
  ])
  const ok = results.filter(r => r.status === 'fulfilled')
  if (!ok.length) throw results[0].reason
  const merged = []
  for (const { value } of ok) {
    for (const row of Array.isArray(value?.sessions) ? value.sessions : []) {
      const ids = idsOf(row)
      const existing = merged.find(m => [...idsOf(m)].some(id => ids.has(id)))
      if (!existing) {
        merged.push({ ...row })
        continue
      }
      for (const key of ['session_id', 'resolved_id', 'model', 'title']) {
        if (!existing[key] && row[key]) existing[key] = row[key]
      }
      if (row.running) existing.running = true
    }
  }
  return merged
}

export function buildItems(data, { showArchived = false } = {}) {
  if (!data) return []
  const cards = data.cards || {}
  const meta = data.meta || {}
  const items = (data.rows || []).map(row => {
    const root = rootOf(row)
    const ids = [root, ...idsOf(row)]
    const found = ids.find(id => cards[id])
    const metaId = ids.find(id => meta[id])
    return {
      id: root,
      openId: row.id || row.session_id,
      title: row.title || (metaId && meta[metaId].title) || row.preview || root,
      card: found ? cards[found] : null,
      meta: metaId ? meta[metaId] : {},
      subagents: subagentsOf(data, ids),
      archived: false
    }
  })
  if (showArchived) {
    const seen = new Set(items.map(i => i.id))
    for (const a of data.archived || []) {
      if (!seen.has(a.id)) {
        items.push({ id: a.id, openId: a.id, title: a.title || a.id, card: cards[a.id] || null, meta: a,
          subagents: subagentsOf(data, [a.id]), archived: true })
      }
    }
  }
  return items
}

const norm = s => String(s ?? '').toLocaleLowerCase('tr')

export function filterItems(items, f = {}) {
  const q = norm(f.text).trim()
  return items.filter(item => {
    const c = item.card
    if (f.hideUnclassified && !c?.classified) return false
    if (f.waitingOnMe && !(c && WAITING_ON_ME.includes(c.substate))) return false
    if (f.substates?.length && !(c && f.substates.includes(c.substate))) return false
    for (const key of Object.keys(LABELS)) {
      const wanted = f.labels?.[key]
      if (wanted?.length && !(c && wanted.includes(c[key]))) return false
    }
    if (q) {
      const hay = norm([item.title, c?.model_tool, c?.acceptance_criteria, c?.note, item.meta?.project,
        ...Object.keys(LABELS).map(k => c?.[k])].filter(Boolean).join(' '))
      if (!hay.includes(q)) return false
    }
    return true
  })
}

export function laneKey(item, groupBy) {
  if (groupBy === 'project') return item.meta?.project || ''
  if (LABELS[groupBy]) return item.card?.[groupBy] || ''
  return '*'
}

export function groupItems(items, groupBy) {
  if (!groupBy || groupBy === 'none') return [{ key: '*', title: '', items }]
  const map = new Map()
  for (const item of items) {
    const key = laneKey(item, groupBy)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(item)
  }
  const order = LABELS[groupBy]?.values || [...map.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, 'tr'))
  const keys = [...order.filter(k => map.has(k)), ...[...map.keys()].filter(k => !order.includes(k) && k), ...(map.has('') ? [''] : [])]
  return keys.map(key => ({
    key,
    title: key ? (VALUE_TEXT[key] || key) : groupBy === 'project' ? '— proje yok' : '— etiket yok',
    items: map.get(key)
  }))
}

export function stageOf(item) {
  return item.card?.stage || 'fikir'
}

export function wipState(items, limit) {
  const n = items.filter(i => stageOf(i) === 'incelemede').length
  return { n, limit, over: n > limit }
}

const clipText = (t, n) => (String(t).length > n ? `${String(t).slice(0, n - 1).trimEnd()}…` : String(t))

export function tooltipLines(card, mode) {
  if (!card) return ['Sınıflandırılmamış oturum', 'Menüden aşama ya da alt durum seçebilirsin.']
  const lines = [
    `Aşama: ${STAGE_LABEL[card.stage] || card.stage}${card.substate ? ` · ${substateText(card, 'long')}` : ''}`,
    `Etiketler: ${Object.keys(LABELS).map(k => card[k] ? VALUE_TEXT[card[k]] : '—').join(' / ')}`,
    `Tur: ${card.rounds ?? 0} · durumda ${formatDuration(card.time_in_state)}`
  ]
  if (!card.classified) lines.unshift('Sınıflandırılmamış')
  if (card.stale) lines.push('⚠ 15 dk+ okundu, yazılmadı')
  if (card.needs_rewrite) lines.push(`⚠ ${card.note || 'kriter yeniden yazılmalı'}`)
  else if (card.note) lines.push(`Not: ${card.note}`)
  if (card.manual_override) lines.push('Elle ayarlandı (sonraki mesaja kadar otomatik güncelleme yok)')
  if (card.activity) lines.push(`${card.activity.active ? 'Şu an' : 'Son'}: ${activityLabel(card.activity, 'long')}`)
  if (card.plan?.length) {  // ipucunda adım listesi yok: tek satır sayaç + şu anki adım
    const p = planProgress(card.plan)
    lines.push(p.done === p.total ? `Plan tamam ${p.done}/${p.total}` : `Plan ${p.done}/${p.total}${p.current ? ` · ${clipText(p.current, 60)}` : ''}`)
  }
  void mode
  return lines
}

// ── küçük JSX yardımcısı ──────────────────────────────────────────────────────────────────────
function h(type, props, ...children) {
  const { key, ...rest } = props || {}
  const kids = children.flat().filter(c => c !== null && c !== undefined && c !== false)
  if (kids.length === 0) return jsx(type, rest, key)
  if (kids.length === 1) return jsx(type, { ...rest, children: kids[0] }, key)
  return jsxs(type, { ...rest, children: kids }, key)
}

const tint = (v, pct) => `color-mix(in srgb, var(${v}) ${pct}%, transparent)`
const tintC = (color, pct) => `color-mix(in srgb, ${color} ${pct}%, transparent)`
const stop = e => e.stopPropagation()

// ── veri ──────────────────────────────────────────────────────────────────────────────────────
let CTX = null

async function fetchBoard(showArchived) {
  const rows = await listSessions()
  const ids = new Set()
  for (const r of rows) for (const id of idsOf(r)) ids.add(id)
  const data = await CTX.rest('/board', { method: 'POST', body: { ids: [...ids], include_archived: !!showArchived } })
  const idsByRoot = {}
  for (const r of rows) idsByRoot[rootOf(r)] = [...idsOf(r)]
  return { ...data, rows, idsByRoot }
}

function useBoard(showArchived = false) {
  return sdk.useQuery({
    queryKey: [...QK, 'board', !!showArchived],
    queryFn: () => fetchBoard(showArchived),
    refetchInterval: 5000,
    staleTime: 2000
  })
}

function invalidate() {
  sdk.queryClient.invalidateQueries({ queryKey: QK })
}

async function post(path, body) {
  const res = await CTX.rest(path, { method: 'POST', body })
  invalidate()
  return res
}

const enc = encodeURIComponent

// ── rozet ─────────────────────────────────────────────────────────────────────────────────────
function Chip({ card, mode, compact = false, settings }) {
  const tone = chipTone(card, settings)
  const waiting = tone.attention
  const text = badgeText(card, mode, settings)
  const wide = text.length > 10
  return h('span', {
    style: {
      display: 'inline-flex', alignItems: 'center', gap: 3, maxWidth: compact ? (wide ? 150 : 96) : 220,
      padding: '0 6px', height: 16, borderRadius: 8, fontSize: 10.5, lineHeight: '16px',
      fontWeight: waiting ? 600 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      // grup rengi (hex) temanın yazı rengiyle karışır: açık zeminde sarı/gri de okunur
      color: tone.color.startsWith('#') ? `color-mix(in srgb, ${tone.color} 78%, var(--ui-text-primary))` : tone.color,
      background: tone.faint ? 'transparent' : tintC(tone.color, waiting ? 26 : 14),
      border: `1px ${tone.faint ? 'dashed' : 'solid'} ${tintC(tone.color, tone.faint ? 60 : 45)}`,
      opacity: tone.faint ? 0.7 : 1
    }
  },
  waiting ? h('span', { 'aria-hidden': true }, '●') : null,
  card?.stale ? h('span', { 'aria-hidden': true }, '⚠') : null,
  h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } },
    text))
}

function OptionButton({ active, onClick, children, tone }) {
  const v = tone || '--ui-accent'
  return h('button', {
    type: 'button',
    onClick,
    style: {
      fontSize: 11, padding: '2px 7px', borderRadius: 6, cursor: 'pointer',
      color: active ? `var(${v})` : 'var(--ui-text-secondary)',
      background: active ? tint(v, 16) : 'transparent',
      border: `1px solid ${active ? tint(v, 55) : 'var(--ui-stroke-secondary)'}`
    }
  }, children)
}

function Section({ title, children }) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
    h('div', { style: { fontSize: 10.5, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--ui-text-tertiary)' } }, title),
    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } }, children))
}

// Rozet menüsü: yalnız aşama + alt durum. Etiketler (delegasyon/risk/doğrulama/iş türü) veride ve
// kurallarda kalır; ajan session_classify ile yazar, menüde gösterilmez.
export function CardMenu({ sessionId, card }) {
  const [error, setError] = useState('')
  const run = async (path, body) => {
    setError('')
    try {
      await post(`/cards/${enc(sessionId)}${path}`, body)
    } catch (e) {
      setError(extractError(e))
    }
  }
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, width: 300, padding: 2 } },
    h('div', { style: { fontSize: 12, color: 'var(--ui-text-secondary)' } },
      card ? `${STAGE_LABEL[card.stage]} · tur ${card.rounds ?? 0}` : 'Sınıflandırılmamış oturum'),
    h(Section, { title: 'Aşama' }, STAGES.map(s => h(OptionButton, {
      key: s, active: card?.stage === s, tone: STAGE_VAR[s], onClick: () => run('/stage', { stage: s })
    }, STAGE_LABEL[s]))),
    h(Section, { title: 'Alt durum' }, SUBSTATES.map(s => h(OptionButton, {
      key: s, active: card?.substate === s, tone: chipTone({ classified: true, substate: s, stage: 'yapay-zekada' }).varName,
      onClick: () => run('/substate', { substate: s })
    }, SUBSTATE_TEXT.long[s]))),
    error ? h('div', { role: 'alert', style: { fontSize: 11.5, color: 'var(--ui-red)' } }, error) : null)
}

// ── rozet ipucu: üst satırlar + gruplu son işlemler ─────────────────────────────────────────────
export function formatMs(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return ''
  const s = Number(ms) / 1000
  if (s < 10) return `${s.toFixed(1).replace('.', ',')} sn`
  if (s < 60) return `${Math.round(s)} sn`
  const m = Math.floor(s / 60)
  const rest = Math.round(s - m * 60)
  if (m < 60) return rest ? `${m} dk ${rest} sn` : `${m} dk`
  return formatDuration(s)
}

const delta = (a, r) => (a || r ? [a ? `+${a}` : '', r ? `−${r}` : ''].filter(Boolean).join(' ') : '')
const mark = ok => (ok === true ? '✓' : ok === false ? '✗' : '')

export function itemExtra(item) {
  const r = item.result
  return [
    delta(item.added, item.removed),
    r && r.total != null ? `${r.passed}/${r.total}` : '',
    formatMs(item.ms),
    mark(item.ok)
  ].filter(Boolean).join(' · ')
}

export function groupStat(g) {
  if (g.group === 'Düşünme') return formatMs(g.ms)
  return [delta(g.added, g.removed), g.failed ? `✗${g.failed}` : ''].filter(Boolean).join(' · ')
}

export function testPill(t) {
  const color = t.ok === false ? FAIL_COLOR : GROUP_COLOR.Test
  if (t.ok == null && t.ms == null && t.total == null) return { text: 'test · …', color }
  return { text: t.total != null ? `test · ${t.passed}/${t.total}` : `test · ${mark(t.ok) || '✓'}`, color }
}

export function agentPill(list) {
  if (!list?.length) return null
  const c = subagentCounts(list)
  let text = `ajan · ${c.done}/${c.total}`
  if (c.running) text += ` ⟳${c.running}`
  if (c.failed) text += ` ✗${c.failed}`
  return { text, color: c.failed ? FAIL_COLOR : GROUP_COLOR.Ajan }
}

// İpucu zemini temaya göre açık/koyu olabilir: metin rengi grubun tonuyla mevcut yazı renginin karışımı.
function Pill({ color, children, dot = true }) {
  return h('span', {
    style: {
      display: 'inline-flex', alignItems: 'center', gap: 3, height: 17, lineHeight: '17px', padding: '0 6px',
      borderRadius: 9, fontSize: 10.5, fontWeight: 600, whiteSpace: 'nowrap',
      color: `color-mix(in srgb, ${color} 72%, currentColor)`, background: tintC(color, 20), border: `1px solid ${tintC(color, 55)}`
    }
  }, dot ? h('span', { 'aria-hidden': true }, '●') : null, children)
}

const markColor = text => (text.endsWith('✗') ? FAIL_COLOR : text.endsWith('✓') ? 'var(--ui-green)' : undefined)

const textStyle = group => (group === 'Düşünme'  // düşünme özeti kesilmesin: en çok 2 satır
  ? { overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }
  : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })

// Zaman çizelgesi satırı: saat · grup adı (grubun renginde) · ne yapıldı · ek bilgi.
function TimelineRow({ it }) {
  const extra = itemExtra(it)
  const color = groupColor(it.group)
  return h('div', {
    style: { display: 'grid', gridTemplateColumns: '38px 58px minmax(0, 1fr) auto', gap: 6, fontSize: 11.5 }
  },
  h('span', { style: { opacity: 0.72, fontVariantNumeric: 'tabular-nums' } }, clock(it.at)),
  h('span', {
    style: { fontSize: 10.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      color: `color-mix(in srgb, ${color} 72%, currentColor)` }
  }, it.group),
  h('span', { title: it.text, style: textStyle(it.group) }, it.text),
  h('span', { style: { fontSize: 11, fontVariantNumeric: 'tabular-nums', color: markColor(extra), opacity: markColor(extra) ? 1 : 0.72 } }, extra))
}

function ActivityGroups({ groups, subagents }) {
  if (!groups?.total && !subagents?.length) return null
  const tests = (groups?.tests || []).map(testPill)
  const agent = agentPill(subagents)
  const sum = [`${groups?.total || 0} işlem`, groups?.span ? formatMs(groups.span * 1000) : '', groups?.failed ? `✗${groups.failed}` : '']
    .filter(Boolean).join(' · ')
  const muted = { opacity: 0.72 }
  const timeline = groups?.timeline
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4, paddingTop: 5, borderTop: '1px solid color-mix(in srgb, currentColor 18%, transparent)', minWidth: 300, maxWidth: 440 } },
    h('div', { style: muted }, `Son işlemler · ${sum}`),
    tests.length || agent ? h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', margin: '1px 0' } },
      ...tests.map((t, i) => h(Pill, { key: `t${i}`, color: t.color }, t.text)),
      groups?.tests_more ? h('span', { key: 'tm', style: muted }, `+${groups.tests_more}`) : null,
      agent ? h(Pill, { key: 'a', color: agent.color }, agent.text) : null) : null,
    // yeni sunucu: tek liste, zamana göre (yeniden eskiye); eski sunucu yanıtı için gruplu görünüm kalır
    ...(Array.isArray(timeline) ? [
      ...timeline.map((it, i) => h(TimelineRow, { key: i, it })),
      groups.total > timeline.length ? h('div', { key: 'more', style: { fontSize: 11, ...muted } }, `+${groups.total - timeline.length} eski işlem`) : null
    ] : (groups?.groups || []).map(g => h('div', { key: g.group, style: { display: 'flex', flexDirection: 'column', gap: 1, marginTop: 3 } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
        h(Pill, { color: groupColor(g.group), dot: false }, `${g.group} ${g.count}`),
        groupStat(g) ? h('span', { style: { fontSize: 11, ...muted } }, groupStat(g)) : null),
      ...g.items.map((it, i) => {
        const extra = itemExtra(it)
        return h('div', {
          key: i, style: { display: 'grid', gridTemplateColumns: '38px minmax(0, 1fr) auto', gap: 6, paddingLeft: 8, fontSize: 11.5 }
        },
        h('span', { style: { ...muted, fontVariantNumeric: 'tabular-nums' } }, clock(it.at)),
        h('span', { title: it.text, style: textStyle(g.group) }, it.text),
        h('span', { style: { fontSize: 11, fontVariantNumeric: 'tabular-nums', color: markColor(extra), opacity: markColor(extra) ? 1 : 0.72 } }, extra))
      }),
      g.count > g.items.length ? h('div', { style: { paddingLeft: 8, fontSize: 11, ...muted } }, `+${g.count - g.items.length} daha`) : null))),
    !Array.isArray(timeline) && groups?.hidden?.length ? h('div', { style: { fontSize: 11, marginTop: 3, ...muted } },
      `+${groups.hidden.length} grup daha (${groups.hidden.map(x => `${x.group} ${x.count}`).join(' · ')})`) : null)
}

export function TipBody({ card, subagents = [], mode }) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 } },
    ...tooltipLines(card, mode).map((l, i) => h('div', { key: i }, l)),
    card ? h(ActivityGroups, { groups: card.groups, subagents }) : null)
}

// Rozet paneli: fare üstüne gelince "ipucu" (geçmiş, kaydırılabilir), tıklayınca menü. Fare rozetten panele
// geçerken panel kapanmaz; ikisinden de çıkınca kısa gecikmeyle kapanır.
export const HOVER_OPEN_MS = 250
export const HOVER_CLOSE_MS = 220
export function nextBadgeMode(mode, event) {
  if (event === 'click') return mode === 'menu' ? null : 'menu'
  if (event === 'dismiss') return null
  if (mode === 'menu') return mode  // menü açıkken hover değiştirmez
  if (event === 'hover') return 'hover'
  if (event === 'leave') return null
  return mode
}

export const TIP_MAX_HEIGHT = 460

function Badge({ sessionId, card, mode, compact, settings, subagents = [] }) {
  const [panel, setPanel] = useState(null)  // null | 'hover' | 'menu'
  const timer = useRef(null)
  const { Popover, PopoverTrigger, PopoverContent } = sdk
  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }
  const later = (event, ms) => { clear(); timer.current = setTimeout(() => setPanel(m => nextBadgeMode(m, event)), ms) }
  useEffect(() => clear, [])
  const hoverIn = () => { if (panel === 'hover') clear(); else if (panel !== 'menu') later('hover', HOVER_OPEN_MS) }
  const hoverOut = () => { if (panel === 'menu') return; later('leave', HOVER_CLOSE_MS) }
  const trigger = h('button', {
    type: 'button',
    'aria-label': `session-board: ${card && !card.classified ? 'sınıflandırılmamış' : substateText(card, 'long')}`,
    style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', display: 'inline-flex' },
    onClick: e => { e.stopPropagation(); e.preventDefault(); clear(); setPanel(m => nextBadgeMode(m, 'click')) },
    onPointerEnter: hoverIn, onPointerLeave: hoverOut,
    onPointerDown: stop, onMouseDown: stop, onDoubleClick: stop
  }, h(Chip, { card, mode, compact, settings }))
  if (!Popover) return trigger
  const hover = panel === 'hover'
  const body = hover
    ? h('div', {
      'data-sb-tip': '',
      style: { maxHeight: TIP_MAX_HEIGHT, overflowY: 'auto', overscrollBehavior: 'contain', paddingRight: 4 }
    }, h(TipBody, { card, subagents, mode }))
    : h(CardMenu, { sessionId, card })
  return h('span', { onClick: stop, onPointerDown: stop, style: { display: 'inline-flex' } },
    h(Popover, { open: panel !== null, onOpenChange: o => { if (!o) { clear(); setPanel(null) } } },
      h(PopoverTrigger, { asChild: true }, h('span', { style: { display: 'inline-flex' } }, trigger)),
      h(PopoverContent, {
        align: 'start', side: 'right', onClick: stop,
        onPointerEnter: hover ? clear : undefined, onPointerLeave: hover ? hoverOut : undefined,
        // hover paneli odağı sohbet kutusundan çalmasın
        onOpenAutoFocus: hover ? e => e.preventDefault() : undefined,
        onCloseAutoFocus: e => e.preventDefault(),
        style: hover ? { width: 'auto', minWidth: 300, maxWidth: 460, fontSize: 11.5 } : undefined
      }, body)))
}

function RowBadge({ sessionId }) {
  const q = useBoard(false)
  if (!q.data) return null
  const cards = q.data.cards || {}
  const ids = [sessionId, ...(q.data.idsByRoot?.[sessionId] || [])]
  const hit = ids.find(id => cards[id])
  const card = hit ? cards[hit] : null
  const subagents = subagentsOf(q.data, ids)
  const badge = h(Badge, { sessionId, card, mode: q.data.settings?.badge_text || 'short', compact: true, settings: q.data.settings, subagents })
  const running = subagentCounts(subagents).running
  if (!running) return badge
  return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3 } }, badge,
    h('span', {
      title: `${running} alt ajan çalışıyor`, 'aria-label': `${running} alt ajan çalışıyor`,
      style: { fontSize: 10.5, color: 'var(--ui-accent)', fontWeight: 600 }
    }, `⟳${running}`))
}

// ── Kanban sayfası ────────────────────────────────────────────────────────────────────────────
function usePersisted(key, initial) {
  const [value, setValue] = useState(() => CTX?.storage?.get(key, initial) ?? initial)
  const set = v => {
    setValue(v)
    CTX?.storage?.set(key, v)
  }
  return [value, set]
}

function ToggleButton({ active, onClick, children, title }) {
  return h('button', {
    type: 'button', onClick, title, 'aria-pressed': !!active,
    style: {
      fontSize: 12, padding: '3px 9px', borderRadius: 6, cursor: 'pointer', whiteSpace: 'nowrap',
      color: active ? 'var(--ui-accent)' : 'var(--ui-text-secondary)',
      background: active ? tint('--ui-accent', 14) : 'transparent',
      border: `1px solid ${active ? tint('--ui-accent', 50) : 'var(--ui-stroke-secondary)'}`
    }
  }, children)
}

function FilterPanel({ filters, setFilters }) {
  const toggle = (list, v) => (list.includes(v) ? list.filter(x => x !== v) : [...list, v])
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, width: 320 } },
    h(Section, { title: 'Alt durum' }, SUBSTATES.map(s => h(OptionButton, {
      key: s, active: filters.substates.includes(s),
      onClick: () => setFilters({ ...filters, substates: toggle(filters.substates, s) })
    }, SUBSTATE_TEXT.long[s]))),
    ...Object.entries(LABELS).map(([key, def]) => h(Section, { key, title: def.title }, def.values.map(v => h(OptionButton, {
      key: v, active: (filters.labels[key] || []).includes(v),
      onClick: () => setFilters({ ...filters, labels: { ...filters.labels, [key]: toggle(filters.labels[key] || [], v) } })
    }, VALUE_TEXT[v])))),
    h('div', null, h(OptionButton, { onClick: () => setFilters(EMPTY_FILTERS) }, 'Filtreleri temizle')))
}

const EMPTY_FILTERS = { substates: [], labels: {} }

function SubagentList({ list, now }) {
  const [open, setOpen] = useState(false)
  if (!list?.length) return null
  const counts = subagentCounts(list)
  const shown = open ? list : list.slice(0, SUBAGENT_VISIBLE)
  const hidden = list.length - shown.length
  const tone = { running: 'var(--ui-accent)', failed: 'var(--ui-red)', interrupted: 'var(--ui-orange)' }
  return h('div', {
    style: { display: 'flex', flexDirection: 'column', gap: 2, borderTop: '1px solid var(--ui-stroke-secondary)', paddingTop: 4 }
  },
  h('div', { style: { fontSize: 10.5, color: 'var(--ui-text-secondary)', fontWeight: 500 } },
    `Alt ajanlar ${counts.done}/${counts.total}`,
    counts.running ? h('span', { style: { color: tone.running } }, ` · ⟳${counts.running}`) : null,
    counts.failed ? h('span', { style: { color: tone.failed } }, ` · ✗${counts.failed}`) : null),
  ...shown.map(row => h('div', {
    key: row.child_session_id, title: subagentTooltip(row),
    style: {
      fontSize: 10.5, paddingLeft: Math.max(0, (row.depth || 1) - 1) * 10, color: tone[row.status] || 'var(--ui-text-tertiary)',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
    }
  }, subagentLine(row, now))),
  hidden > 0 || open ? h('button', {
    type: 'button', onClick: e => { e.stopPropagation(); setOpen(o => !o) },
    style: { alignSelf: 'flex-start', background: 'none', border: 0, padding: 0, fontSize: 10.5, color: 'var(--ui-accent)', cursor: 'pointer' }
  }, open ? 'daha az' : `+${hidden} daha`) : null)
}

function ActivityLines({ card, now }) {
  if (!card) return null
  const line = { fontSize: 10.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
  const a = card.activity
  const p = planProgress(card.plan)
  const summary = turnSummary(card, now)
  return h(Fragment, null,
    a ? h('div', { style: { ...line, color: a.active ? 'var(--ui-text-primary)' : 'var(--ui-text-tertiary)' } },
      a.active ? activityLabel(a, 'long') : `son: ${activityLabel(a, 'long')} · ${ago(now - (a.at || now))}`) : null,
    p.total ? h('div', { style: { ...line, color: 'var(--ui-text-secondary)' } },
      h('span', { style: { letterSpacing: 1 } }, `Plan ${planSymbols(card.plan)}`),
      p.done === p.total ? `  tamam ${p.done}/${p.total}` : `  ${p.done}/${p.total} · ${p.current}`) : null,
    summary ? h('div', { style: { ...line, color: 'var(--ui-text-tertiary)' } }, summary) : null)
}

function KanbanCard({ item, mode, rejected, onDragStart, now, settings }) {
  const c = item.card
  const labelBadges = c ? Object.keys(LABELS).filter(k => c[k]).map(k => h('span', {
    key: k, title: LABELS[k].title,
    style: {
      fontSize: 10, padding: '0 5px', borderRadius: 4, color: k === 'risk' && c[k] === 'yuksek' ? 'var(--ui-red)' : 'var(--ui-text-secondary)',
      border: '1px solid var(--ui-stroke-secondary)'
    }
  }, VALUE_TEXT[c[k]])) : []
  return h('div', {
    draggable: true,
    onDragStart: e => onDragStart(e, item),
    onClick: () => host.openSession(item.openId).catch(e => host.notify({ kind: 'error', message: extractError(e) })),
    role: 'button', tabIndex: 0,
    onKeyDown: e => { if (e.key === 'Enter') host.openSession(item.openId) },
    style: {
      position: 'relative', display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 9px', borderRadius: 8,
      cursor: 'grab', background: 'var(--ui-bg-elevated, var(--ui-bg-card))',
      border: `1px solid ${rejected ? 'var(--ui-red)' : 'var(--ui-stroke-secondary)'}`,
      opacity: item.archived ? 0.6 : c && !c.classified ? 0.8 : 1
    }
  },
  rejected ? h('div', {
    role: 'alert',
    style: {
      fontSize: 11, color: 'var(--ui-red)', background: tint('--ui-red', 12), borderRadius: 5, padding: '3px 6px'
    }
  }, `Reddedildi: ${rejected}`) : null,
  h('div', {
    style: { fontSize: 12.5, fontWeight: 500, color: 'var(--ui-text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }
  }, item.title),
  h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
    h(Badge, { sessionId: item.id, card: c, mode, settings, subagents: item.subagents }), ...labelBadges),
  h('div', { style: { display: 'flex', gap: 8, fontSize: 10.5, color: 'var(--ui-text-tertiary)', flexWrap: 'wrap' } },
    c?.model_tool || item.meta?.model ? h('span', { title: 'Model · son araç' }, c?.model_tool || item.meta.model) : null,
    c ? h('span', null, `tur ${c.rounds ?? 0}`) : null,
    c ? h('span', { title: 'Bu durumda geçen süre' }, formatDuration(c.time_in_state)) : null,
    item.archived ? h('span', null, 'arşivli') : null),
  c?.stale ? h('div', { style: { fontSize: 10.5, color: 'var(--ui-orange)' } }, '⚠ 15 dk+ okundu, yazılmadı') : null,
  c?.needs_rewrite ? h('div', { style: { fontSize: 10.5, color: 'var(--ui-orange)' } }, `⚠ ${c.note || 'kriter yeniden yazılmalı'}`) : null,
  h(ActivityLines, { card: c, now: now ?? Date.now() / 1000 }),
  h(SubagentList, { list: item.subagents, now: now ?? Date.now() / 1000 }))
}

function ColumnHeader({ stage, count, wip }) {
  const over = stage === 'incelemede' && wip.over
  return h('div', {
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 8px', borderRadius: 6,
      fontSize: 12, fontWeight: 600, color: over ? 'var(--ui-red)' : 'var(--ui-text-secondary)',
      background: over ? tint('--ui-red', 14) : 'transparent',
      borderTop: `2px solid var(${over ? '--ui-red' : STAGE_VAR[stage]})`
    },
    title: stage === 'incelemede' ? `WIP limiti ${wip.limit}${over ? ' aşıldı' : ''}` : undefined
  },
  h('span', null, STAGE_LABEL[stage]),
  h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, stage === 'incelemede' ? `${wip.n}/${wip.limit}` : String(count)))
}

function BoardPage() {
  const [text, setText] = useState('')
  const [filters, setFilters] = usePersisted('filters', EMPTY_FILTERS)
  const [waitingOnMe, setWaitingOnMe] = usePersisted('waitingOnMe', false)
  const [showArchived, setShowArchived] = usePersisted('showArchived', false)
  const [hideUnclassified, setHideUnclassified] = usePersisted('hideUnclassified', false)
  const [groupPref, setGroupPref] = usePersisted('groupBy', null)
  const [rejected, setRejected] = useState({})
  const [dragOver, setDragOver] = useState(null)
  const q = useBoard(showArchived)
  const settings = q.data?.settings || {}
  const groupBy = groupPref || settings.default_grouping || 'none'
  const mode = settings.badge_text || 'short'
  const all = useMemo(() => buildItems(q.data, { showArchived }), [q.data, showArchived])
  const visible = useMemo(() => filterItems(all, { ...filters, text, waitingOnMe, hideUnclassified }),
    [all, filters, text, waitingOnMe, hideUnclassified])
  const lanes = useMemo(() => groupItems(visible, groupBy), [visible, groupBy])
  const wip = wipState(all, settings.wip_limit_review || 3)
  const filterCount = filters.substates.length + Object.values(filters.labels).reduce((n, l) => n + (l?.length || 0), 0)

  const onDragStart = (e, item) => {
    e.dataTransfer.setData('text/plain', JSON.stringify({ id: item.id, from: stageOf(item) }))
    e.dataTransfer.effectAllowed = 'move'
  }
  const onDrop = async (e, stage) => {
    e.preventDefault()
    setDragOver(null)
    let payload
    try { payload = JSON.parse(e.dataTransfer.getData('text/plain')) } catch { return }
    if (!payload?.id || payload.from === stage) return
    try {
      await post(`/cards/${enc(payload.id)}/stage`, { stage })
    } catch (err) {
      const msg = extractError(err)
      setRejected(r => ({ ...r, [payload.id]: msg }))
      CTX.setTimeout(() => setRejected(r => { const n = { ...r }; delete n[payload.id]; return n }), 6000)
    }
  }

  const { Popover, PopoverTrigger, PopoverContent, SearchField, Select, SelectTrigger, SelectValue, SelectContent, SelectItem } = sdk
  const header = h('div', {
    style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '12px 16px 8px' }
  },
  h('div', { style: { fontSize: 15, fontWeight: 600, color: 'var(--ui-text-primary)', marginRight: 6 } }, 'Kanban'),
  h('span', { style: { fontSize: 12, color: 'var(--ui-text-tertiary)' } }, `${visible.length}/${all.length} oturum`),
  h('div', { style: { flex: 1 } }),
  SearchField
    ? h('div', { style: { width: 220 } }, h(SearchField, { placeholder: 'Ara…', value: text, onChange: setText, onClear: () => setText('') }))
    : h('input', { value: text, placeholder: 'Ara…', onChange: e => setText(e.target.value) }),
  h(ToggleButton, { active: waitingOnMe, onClick: () => setWaitingOnMe(!waitingOnMe), title: 'onay bekliyor, bilgi bekliyor, yazıldı-incelenmedi' }, 'Beni bekleyenler'),
  Popover
    ? h(Popover, null,
      h(PopoverTrigger, { asChild: true }, h('span', null, h(ToggleButton, { active: filterCount > 0 }, filterCount ? `Filtreler (${filterCount})` : 'Filtreler'))),
      h(PopoverContent, { align: 'end' }, h(FilterPanel, { filters, setFilters })))
    : null,
  h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ui-text-secondary)' } },
    'Grupla',
    Select
      ? h(Select, { value: groupBy, onValueChange: v => setGroupPref(v) },
        h(SelectTrigger, { style: { minWidth: 120, height: 28 } }, h(SelectValue, null)),
        h(SelectContent, null, GROUPINGS.map(g => h(SelectItem, { key: g.id, value: g.id }, g.label))))
      : h('select', { value: groupBy, onChange: e => setGroupPref(e.target.value) },
        GROUPINGS.map(g => h('option', { key: g.id, value: g.id }, g.label)))),
  h(ToggleButton, { active: hideUnclassified, onClick: () => setHideUnclassified(!hideUnclassified) }, 'Sınıflandırılmamışları gizle'),
  h(ToggleButton, { active: showArchived, onClick: () => setShowArchived(!showArchived) }, 'Arşivlenenler'))

  if (q.isError) {
    return h('div', { style: { padding: 24, fontSize: 13, color: 'var(--ui-text-secondary)' } },
      header, h('p', null, `Pano yüklenemedi: ${extractError(q.error)}`),
      h('p', null, 'Arka uç için: hermes plugins enable session-board, ardından gateway\'i yeniden başlat.'))
  }

  const grid = { display: 'grid', gridTemplateColumns: `repeat(${STAGES.length}, minmax(190px, 1fr))`, gap: 8 }
  const columnHeaders = h('div', {
    style: { ...grid, position: 'sticky', top: 0, zIndex: 1, padding: '4px 0 6px', background: 'var(--ui-bg-editor, transparent)' }
  }, STAGES.map(s => h(ColumnHeader, { key: s, stage: s, count: visible.filter(i => stageOf(i) === s).length, wip })))

  const laneViews = lanes.map(lane => h('div', { key: lane.key, style: { display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 } },
    lane.title ? h('div', {
      style: { fontSize: 12, fontWeight: 600, color: 'var(--ui-text-secondary)', padding: '4px 2px', borderBottom: '1px solid var(--ui-stroke-secondary)' }
    }, `${lane.title} · ${lane.items.length}`) : null,
    h('div', { style: grid }, STAGES.map(stage => {
      const cellId = `${lane.key}|${stage}`
      return h('div', {
        key: stage,
        onDragOver: e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dragOver !== cellId) setDragOver(cellId) },
        onDragLeave: () => setDragOver(d => (d === cellId ? null : d)),
        onDrop: e => onDrop(e, stage),
        style: {
          display: 'flex', flexDirection: 'column', gap: 6, minHeight: 60, padding: 4, borderRadius: 8,
          background: dragOver === cellId ? tint('--ui-accent', 10) : tint('--ui-text-quaternary', 5)
        }
      }, lane.items.filter(i => stageOf(i) === stage).map(item => h(KanbanCard, {
        key: item.id, item, mode, rejected: rejected[item.id], onDragStart, now: q.data?.now, settings
      })))
    }))))

  return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
    header,
    h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '0 16px 16px' } },
      h('div', { style: { minWidth: STAGES.length * 198 } },
        columnHeaders,
        q.isLoading ? h('div', { style: { padding: 16, fontSize: 12, color: 'var(--ui-text-tertiary)' } }, 'Yükleniyor…') : laneViews)))
}

// ── ayar sayfası ──────────────────────────────────────────────────────────────────────────────
const listToText = l => (Array.isArray(l) ? l.join('\n') : '')
const textToList = t => String(t).split(/[\n,]/).map(s => s.trim()).filter(Boolean)

function Field({ label, hint, children }) {
  return h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5, color: 'var(--ui-text-primary)' } },
    h('span', { style: { fontWeight: 500 } }, label),
    children,
    hint ? h('span', { style: { fontSize: 11.5, color: 'var(--ui-text-tertiary)' } }, hint) : null)
}

const inputStyle = {
  font: 'inherit', fontSize: 12.5, padding: '5px 8px', borderRadius: 6, color: 'var(--ui-text-primary)',
  background: 'var(--ui-bg-input, transparent)', border: '1px solid var(--ui-stroke-secondary)'
}

function SettingsPage() {
  const q = sdk.useQuery({ queryKey: [...QK, 'settings'], queryFn: () => CTX.rest('/settings') })
  const [draft, setDraft] = useState(null)
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (q.data?.settings && !draft) {
      const s = q.data.settings
      setDraft({ ...s, read_tools: listToText(s.read_tools), write_tools: listToText(s.write_tools), test_patterns: listToText(s.test_patterns) })
    }
  }, [q.data, draft])
  if (q.isError) return h('div', { style: { padding: 16, fontSize: 13 } }, `Ayarlar yüklenemedi: ${extractError(q.error)}`)
  if (!draft) return h('div', { style: { padding: 16, fontSize: 13, color: 'var(--ui-text-tertiary)' } }, 'Yükleniyor…')
  const set = (k, v) => setDraft({ ...draft, [k]: v })
  const save = async () => {
    setStatus('')
    try {
      await CTX.rest('/settings', {
        method: 'PUT',
        body: {
          wip_limit_review: Number(draft.wip_limit_review), stale_minutes: Number(draft.stale_minutes),
          read_tools: textToList(draft.read_tools), write_tools: textToList(draft.write_tools),
          test_patterns: String(draft.test_patterns).split('\n').map(s => s.trim()).filter(Boolean),
          default_grouping: draft.default_grouping, badge_text: draft.badge_text,
          badge_activity: draft.badge_activity !== false
        }
      })
      setStatus('Kaydedildi.')
      invalidate()
    } catch (e) {
      setStatus(`Hata: ${extractError(e)}`)
    }
  }
  const seg = (k, options) => sdk.SegmentedControl
    ? h(sdk.SegmentedControl, { options, value: draft[k], onChange: v => set(k, v), sizing: 'content' })
    : h('select', { value: draft[k], onChange: e => set(k, e.target.value), style: inputStyle },
      options.map(o => h('option', { key: o.id, value: o.id }, o.label)))
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16, padding: '8px 4px', maxWidth: 560 } },
    h(Field, { label: 'İncelemede WIP limiti', hint: 'Aşılınca kolon başlığı uyarı rengine döner.' },
      h('input', { type: 'number', min: 1, value: draft.wip_limit_review, onChange: e => set('wip_limit_review', e.target.value), style: { ...inputStyle, width: 100 } })),
    h(Field, { label: 'Süre eşiği (dakika)', hint: '"okundu, yazılmadı" durumunda bu süreden uzun kalan oturum işaretlenir.' },
      h('input', { type: 'number', min: 1, value: draft.stale_minutes, onChange: e => set('stale_minutes', e.target.value), style: { ...inputStyle, width: 100 } })),
    h(Field, { label: 'Okuma araçları', hint: 'Satır başına bir araç adı.' },
      h('textarea', { rows: 5, value: draft.read_tools, onChange: e => set('read_tools', e.target.value), style: inputStyle })),
    h(Field, { label: 'Yazma araçları', hint: 'Dosya yazma / düzenleme / komut çalıştırma.' },
      h('textarea', { rows: 4, value: draft.write_tools, onChange: e => set('write_tools', e.target.value), style: inputStyle })),
    h(Field, { label: 'Test / doğrulama komut desenleri', hint: 'Satır başına bir düzenli ifade; terminal komutuyla eşleşir.' },
      h('textarea', { rows: 5, value: draft.test_patterns, onChange: e => set('test_patterns', e.target.value), style: { ...inputStyle, fontFamily: 'var(--font-mono, monospace)' } })),
    h(Field, { label: 'Varsayılan gruplama' }, seg('default_grouping', GROUPINGS)),
    h(Field, { label: 'Rozet metni', hint: 'Uzun: anlık işte dosya / hedef de yazılır ("test yazıyor: test_api.py").' },
      seg('badge_text', [{ id: 'short', label: 'Kısa' }, { id: 'long', label: 'Uzun' }])),
    h(Field, { label: 'Rozette anlık iş', hint: 'Ajan çalışırken alt durum yerine ne yaptığını gösterir; bekleme ve inceleme durumları önde kalır.' },
      sdk.SegmentedControl
        ? h(sdk.SegmentedControl, {
          options: [{ id: 'on', label: 'Açık' }, { id: 'off', label: 'Kapalı' }],
          value: draft.badge_activity === false ? 'off' : 'on', onChange: v => set('badge_activity', v === 'on'), sizing: 'content'
        })
        : h('input', { type: 'checkbox', checked: draft.badge_activity !== false, onChange: e => set('badge_activity', e.target.checked) })),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
      sdk.Button ? h(sdk.Button, { onClick: save, size: 'sm' }, 'Kaydet') : h('button', { type: 'button', onClick: save }, 'Kaydet'),
      status ? h('span', { style: { fontSize: 12, color: status.startsWith('Hata') ? 'var(--ui-red)' : 'var(--ui-text-tertiary)' } }, status) : null))
}

// ── kayıt ─────────────────────────────────────────────────────────────────────────────────────
export default {
  id: PLUGIN_ID,
  name: 'Session Board',
  register(ctx) {
    CTX = ctx
    ctx.registerMany([
      { id: 'page', area: sdk.ROUTES_AREA, data: { path: ROUTE }, render: () => jsx(BoardPage, {}) },
      { id: 'nav', area: sdk.SIDEBAR_NAV_AREA, data: { path: ROUTE, label: 'Kanban', codicon: 'project' } },
      {
        id: 'open', area: sdk.PALETTE_AREA,
        data: { id: 'session-board.open', label: 'Kanban: oturum panosunu aç', keywords: ['kanban', 'board', 'oturum', 'session'], run: () => host.navigate(ROUTE) }
      }
    ])
    if (sdk.SESSION_ROW_AREAS) {
      ctx.register({ id: 'row-badge', area: sdk.SESSION_ROW_AREAS.trailing, data: { render: ({ sessionId }) => jsx(RowBadge, { sessionId }) } })
    }
    ctx.registerSettingsPage?.({ id: 'settings', title: 'Session Board', icon: 'project', render: () => jsx(SettingsPage, {}) })

    let pending = null
    const bump = () => {
      if (pending) return
      pending = ctx.setTimeout(() => { pending = null; invalidate() }, 400)
    }
    ctx.onEvent(`plugin.${PLUGIN_ID}.card.changed`, bump)
    ctx.onDispose(() => { CTX = null })
  }
}
