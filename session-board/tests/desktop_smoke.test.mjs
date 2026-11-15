// node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderToString } from 'react-dom/server'

import * as mock from './desktop/mock-sdk.mjs'
import plugin, * as sb from '../desktop/plugin.js'

function fakeCtx() {
  const reg = []
  const pages = []
  const events = {}
  const ctx = {
    reg, pages, events,
    register: c => { reg.push(c); return () => {} },
    registerMany: cs => { reg.push(...cs); return () => {} },
    registerSettingsPage: p => { pages.push(p); return () => {} },
    onEvent: (type, fn) => { events[type] = fn; return () => {} },
    onDispose: () => {},
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
    storage: { get: (_k, d) => d, set: () => {}, remove: () => {} },
    rest: async () => ({})
  }
  return ctx
}

const card = (over = {}) => ({
  session_id: 'r1', stage: 'yapay-zekada', substate: 'yaziliyor', delegation: 'yz-destekli', risk: 'orta',
  verification: 'test', work_type: 'kod', rounds: 1, classified: true, stale: false, time_in_state: 125,
  model_tool: 'claude · patch', needs_rewrite: false, manual_override: false, note: null, ...over
})

const DATA = {
  rows: [
    { id: 'tip1', _lineage_root_id: 'r1', title: 'Rozet işi' },
    { id: 'r2', title: 'Araştırma' },
    { id: 'r3', title: 'Eski not' },
    { id: 'r4', title: 'İnceleme A' }, { id: 'r5', title: 'İnceleme B' }, { id: 'r6', title: 'İnceleme C' },
    { id: 'r7', title: 'İnceleme D' }
  ],
  cards: {
    r1: card(),
    r2: card({ session_id: 'r2', stage: 'incelemede', substate: 'yazildi-incelenmedi', work_type: 'arastirma', risk: 'dusuk' }),
    r4: card({ session_id: 'r4', stage: 'incelemede', substate: 'yazildi-incelenmedi' }),
    r5: card({ session_id: 'r5', stage: 'incelemede', substate: 'bilgi-bekliyor' }),
    r6: card({ session_id: 'r6', stage: 'incelemede', substate: 'duzeltme-istendi' }),
    r7: card({ session_id: 'r7', stage: 'yapay-zekada', substate: 'okundu-yazilmadi', stale: true, classified: false, delegation: null })
  },
  meta: { tip1: { project: 'VaxOnVaxOff' }, r2: { project: 'notlar' } },
  archived: [{ id: 'arch', title: 'Arşivli iş', archived: true }],
  settings: { wip_limit_review: 3, stale_minutes: 15, default_grouping: 'none', badge_text: 'short' },
  tipByRoot: { r1: 'tip1', r2: 'r2' }
}

test('register: rota, nav, palet, satır rozeti, ayar sayfası, canlı olay', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const byArea = Object.fromEntries(ctx.reg.map(c => [c.area, c]))
  assert.equal(byArea.routes.data.path, '/session-board')
  assert.deepEqual(byArea['sidebar.nav'].data, { path: '/session-board', label: 'Kanban', codicon: 'project' })
  assert.equal(typeof byArea['sessionRow.trailing'].data.render, 'function')
  assert.equal(byArea.palette.data.id, 'session-board.open')
  assert.equal(ctx.pages[0].id, 'settings')
  assert.equal(typeof ctx.events['plugin.session-board.card.changed'], 'function')
})

test('alt durum metni kısa/uzun ve sınıflandırılmamış', () => {
  assert.equal(sb.substateText(card(), 'short'), 'yazıyor')
  assert.equal(sb.substateText(card({ substate: 'yazildi-test-edilmedi' }), 'long'), 'yazıldı, test edilmedi')
  assert.equal(sb.substateText(card({ stage: 'tanimli', substate: null })), 'tanımlı')
  assert.equal(sb.substateText(null), 'sınıflandırılmamış')
})

test('renk tonu: bekleme dikkat çekici, sınıflandırılmamış soluk', () => {
  assert.deepEqual(sb.chipTone(card({ substate: 'onay-bekliyor' })), { varName: '--ui-yellow', faint: false, attention: true })
  assert.equal(sb.chipTone(card({ substate: 'erisim-bekliyor' })).varName, '--ui-red')
  assert.equal(sb.chipTone(card({ classified: false })).faint, true)
  assert.equal(sb.chipTone(card({ stage: 'bitti', substate: 'onaylandi' })).varName, '--ui-green')
})

test('süre biçimi', () => {
  assert.equal(sb.formatDuration(30), 'az önce')
  assert.equal(sb.formatDuration(125), '2 dk')
  assert.equal(sb.formatDuration(3 * 3600 + 5 * 60), '3 sa 5 dk')
  assert.equal(sb.formatDuration(50 * 3600), '2 g')
})

test('409 hata nedeni çıkarılır', () => {
  const e = new Error('Error invoking remote method \'hermes:api\': Error: 409: {"detail":"risk yüksek: oturum \'incelemede\' aşamasını atlayamaz"}')
  assert.equal(sb.extractError(e), "risk yüksek: oturum 'incelemede' aşamasını atlayamaz")
  assert.equal(sb.extractError(new Error('boom')), 'boom')
})

test('öğeler: lineage kökü, tip id ile açma, arşiv yalnızca istenince', () => {
  const items = sb.buildItems(DATA)
  const first = items.find(i => i.id === 'r1')
  assert.equal(first.openId, 'tip1')
  assert.equal(first.card.substate, 'yaziliyor')
  assert.equal(first.meta.project, 'VaxOnVaxOff')
  assert.equal(items.find(i => i.id === 'r3').card, null)
  assert.equal(items.some(i => i.archived), false)
  assert.equal(sb.buildItems(DATA, { showArchived: true }).filter(i => i.archived).length, 1)
})

test('filtreler: beni bekleyenler, alt durum, etiket, metin, sınıflandırılmamış', () => {
  const items = sb.buildItems(DATA)
  assert.deepEqual(sb.filterItems(items, { waitingOnMe: true }).map(i => i.id).sort(), ['r2', 'r4', 'r5'])
  assert.deepEqual(sb.filterItems(items, { substates: ['duzeltme-istendi'] }).map(i => i.id), ['r6'])
  assert.deepEqual(sb.filterItems(items, { labels: { work_type: ['arastirma'] } }).map(i => i.id), ['r2'])
  assert.deepEqual(sb.filterItems(items, { text: 'ROZET' }).map(i => i.id), ['r1'])
  assert.equal(sb.filterItems(items, { hideUnclassified: true }).some(i => i.id === 'r3' || i.id === 'r7'), false)
})

test('kulvarlar: iş türü sırası, proje, yok', () => {
  const items = sb.buildItems(DATA)
  assert.deepEqual(sb.groupItems(items, 'none').map(l => l.key), ['*'])
  const byType = sb.groupItems(items, 'work_type')
  assert.deepEqual(byType.map(l => l.key), ['kod', 'arastirma', ''])
  assert.equal(byType[2].title, '— etiket yok')
  assert.deepEqual(sb.groupItems(items, 'project').map(l => l.key), ['notlar', 'VaxOnVaxOff', ''])
})

test('WIP: incelemede 4 > 3 uyarı', () => {
  const w = sb.wipState(sb.buildItems(DATA), 3)
  assert.deepEqual(w, { n: 4, limit: 3, over: true })
  assert.equal(sb.wipState(sb.buildItems(DATA), 4).over, false)
})

test('Kanban sayfası ve rozet önbellekteki veriyle çizilir', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(['session-board', 'board', false], DATA)
  const page = ctx.reg.find(c => c.area === 'routes')
  const html = renderToString(page.render())
  for (const text of ['Kanban', 'Fikir', 'Tanımlı', 'Yapay zekâda', 'İncelemede', 'Düzeltmede', 'Bitti', '4/3',
    'Rozet işi', 'Beni bekleyenler', 'tur 1', '2 dk', 'claude · patch', '15 dk+ okundu, yazılmadı']) {
    assert.ok(html.includes(text), `sayfada yok: ${text}`)
  }
  const slot = ctx.reg.find(c => c.area === 'sessionRow.trailing')
  const badge = renderToString(slot.data.render({ sessionId: 'r1' }))
  assert.ok(badge.includes('yazıyor'), badge)
  const unknown = renderToString(slot.data.render({ sessionId: 'r3' }))
  assert.ok(unknown.includes('sınıflandırılmamış'), unknown)
})
