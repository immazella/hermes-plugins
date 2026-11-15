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
  idsByRoot: { r1: ['tip1', 'r1'], r2: ['r2'] }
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
  assert.deepEqual(sb.chipTone(card({ substate: 'onay-bekliyor' })), { varName: '--ui-yellow', color: 'var(--ui-yellow)', faint: false, attention: true })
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

test('session.list: limit ≤ 200, stored + live birleşir, eski gateway scope reddederse düşer', async () => {
  const seen = []
  const original = mock.host.request
  mock.host.request = async (method, params) => {
    seen.push(params)
    if (params.limit > 200) throw new Error('invalid_params')
    if (params.scope === 'stored') {
      return { scope: 'stored', sessions: [
        { session_id: 'tipA', id: 'rootA', title: 'Kayıtlı A', message_count: 3, running: false },
        { session_id: 'b', id: 'b', title: 'Kayıtlı B', message_count: 1, running: false }
      ] }
    }
    return { scope: 'live', sessions: [{ session_id: 'tipA', id: 'tipA', title: 'Canlı A', message_count: 4, running: true }] }
  }
  try {
    const rows = await sb.listSessions()
    assert.ok(seen.every(p => p.limit <= 200))
    assert.deepEqual(rows.map(r => sb.rootOf(r)).sort(), ['b', 'rootA'])
    const a = rows.find(r => sb.rootOf(r) === 'rootA')
    assert.equal(a.session_id, 'tipA')
    assert.equal(a.running, true)
    assert.deepEqual([...sb.idsOf(a)].sort(), ['rootA', 'tipA'])

    mock.host.request = async (_m, params) => {
      if (params.scope) throw new Error('invalid params for session.list: scope: Extra inputs are not permitted')
      return { sessions: [{ id: 'leg', _lineage_root_id: 'legRoot', title: 'Eski gateway' }] }
    }
    const legacy = await sb.listSessions()
    assert.deepEqual(legacy.map(r => sb.rootOf(r)), ['legRoot'])

    mock.host.request = async () => { throw new Error('invalid_params') }
    await assert.rejects(sb.listSessions(), /invalid_params/)
  } finally {
    mock.host.request = original
  }
})

test('kart canlı session_id ile de bulunur (kancalar canlı kimlikle yazar)', () => {
  const data = { rows: [{ session_id: 'live1', id: 'root1', title: 'X' }], cards: { live1: card({ session_id: 'live1' }) }, meta: {} }
  const [item] = sb.buildItems(data)
  assert.equal(item.id, 'root1')
  assert.equal(item.card.session_id, 'live1')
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

// ── alt ajanlar ─────────────────────────────────────────────────────────────────────────────
const sub = (over = {}) => ({
  child_session_id: 'c1', root_id: 'r1', depth: 1, goal: 'Testleri yaz', role: 'leaf', status: 'completed',
  summary: 'Tamam.', last_tool: 'terminal', tool_count: 3, started_at: 100, ended_at: 340, duration_ms: 240000, ...over
})

test('alt ajanlar: öğeye bağlanır, kimlikler arası tekilleşir', () => {
  const data = { ...DATA, subagents: { tip1: [sub()], r1: [sub(), sub({ child_session_id: 'c2', status: 'running' })] } }
  const item = sb.buildItems(data).find(i => i.id === 'r1')
  assert.deepEqual(item.subagents.map(s => s.child_session_id), ['c1', 'c2'])
  assert.deepEqual(sb.buildItems(DATA).find(i => i.id === 'r2').subagents, [])
})

test('alt ajan sayıları ve satır metni', () => {
  const list = [sub(), sub({ child_session_id: 'c2', status: 'running', ended_at: null, duration_ms: null }),
    sub({ child_session_id: 'c3', status: 'failed' })]
  assert.deepEqual(sb.subagentCounts(list), { total: 3, done: 1, running: 1, failed: 1 })
  assert.equal(sb.SUBAGENT_ICON.running, '⟳')
  assert.equal(sb.subagentLine(list[1], 160), '⟳ Testleri yaz · terminal')
  assert.equal(sb.subagentLine(list[0], 999), '✓ Testleri yaz · 4 dk')
  assert.equal(sb.subagentLine(sub({ status: 'unknown', duration_ms: null, started_at: null }), 999), '? Testleri yaz')
})

test('kartta alt ajan listesi, 5 üstü kısaltılır; rozet çalışan sayısını gösterir', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const many = Array.from({ length: 7 }, (_, i) => sub({ child_session_id: `c${i}`, goal: `Görev ${i}`,
    status: i < 2 ? 'running' : 'completed' }))
  mock.queryClient.setQueryData(['session-board', 'board', false], { ...DATA, subagents: { r1: many } })
  const html = renderToString(ctx.reg.find(c => c.area === 'routes').render())
  assert.ok(html.includes('Alt ajanlar 5/7'), 'özet yok')
  assert.ok(html.includes('Görev 4') && !html.includes('Görev 5'), 'ilk 5 satır')
  assert.ok(html.includes('+2 daha'), 'kısaltma yok')
  const badge = renderToString(ctx.reg.find(c => c.area === 'sessionRow.trailing').data.render({ sessionId: 'r1' }))
  assert.ok(badge.includes('⟳2'), badge)
  mock.queryClient.setQueryData(['session-board', 'board', false], DATA)
})

// ── anlık iş, plan, tur ─────────────────────────────────────────────────────────────────────
const PLAN = [
  { id: '1', content: 'Testleri yaz', status: 'completed' }, { id: '2', content: 'Depo', status: 'completed' },
  { id: '3', content: 'Masaüstü listesi', status: 'in_progress' }, { id: '4', content: 'Belgeler', status: 'pending' },
  { id: '5', content: 'Eski fikir', status: 'cancelled' }
]
const busy = (over = {}) => card({
  substate: 'yaziliyor', plan: PLAN,
  activity: { kind: 'edit', verb: 'test yazıyor', target: 'test_api.py', active: true, at: 990 },
  turn: { file_count: 2, tool_count: 3, last_test: { passed: 5, total: 5, ok: true }, started_at: 820, ended_at: null },
  log: [{ at: 900, kind: 'read', verb: 'okuyor', target: 'store.py', result: null },
    { at: 990, kind: 'edit', verb: 'test yazıyor', target: 'test_api.py', result: null }],
  ...over
})

test('anlık iş metni: kısa/uzun, plan sayacı, öncelik ve ayar', () => {
  assert.equal(sb.activityText(busy(), 'short', {}), 'test yazıyor · 2/4')
  assert.equal(sb.activityText(busy(), 'long', {}), 'test yazıyor: test_api.py · 2/4')
  assert.equal(sb.activityText(busy({ plan: null }), 'short', {}), 'test yazıyor')
  assert.equal(sb.activityText(busy({ substate: 'bilgi-bekliyor' }), 'short', {}), null)
  // model çalışıyorsa kart hangi durumda olursa olsun (fikir/kilitli/incele) anlık iş görünür; yalnız beklemeler önde
  assert.equal(sb.activityText(busy({ substate: 'yazildi-incelenmedi' }), 'short', {}), 'test yazıyor · 2/4')
  assert.equal(sb.activityText(busy({ stage: 'fikir', substate: null, plan: null,
    activity: { kind: 'think', verb: 'düşünüyor', target: '', active: true } }), 'short', {}), 'düşünüyor')
  assert.equal(sb.activityText(busy({ substate: 'onay-bekliyor' }), 'short', {}), null)
  assert.equal(sb.activityText(busy({ substate: 'erisim-bekliyor' }), 'short', {}), null)
  assert.equal(sb.activityText(busy({ activity: { ...busy().activity, active: false } }), 'short', {}), null)
  assert.equal(sb.activityText(busy(), 'short', { badge_activity: false }), null)
  const test = busy({ activity: { kind: 'test', verb: 'test koşuyor', target: 'python -m unittest', active: true,
    result: { passed: 119, total: 119, ok: true } }, plan: null })
  assert.equal(sb.activityText(test, 'short', {}), 'test koşuyor 119/119 ✓')
})

test('plan işaretleri, ilerleme ve tur özeti', () => {
  assert.equal(sb.planSymbols(PLAN), '●●◐○✕')
  assert.deepEqual(sb.planProgress(PLAN), { done: 2, total: 4, current: 'Masaüstü listesi' })
  assert.equal(sb.turnSummary(busy(), 1000), 'Bu tur: 2 dosya · test 5/5 ✓ · 3 araç · 3 dk')
  assert.equal(sb.turnSummary(card(), 1000), null)
  assert.equal(sb.turnSummary(busy({ turn: { ...busy().turn, ended_at: 880 } }), 99999), 'Bu tur: 2 dosya · test 5/5 ✓ · 3 araç · 1 dk')
  assert.equal(sb.SUBAGENT_ICON.interrupted, '‖')
})

test('kart ve rozet anlık işi, planı ve son işlemleri gösterir', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const data = { ...DATA, now: 1000, cards: { ...DATA.cards, r1: busy() } }
  mock.queryClient.setQueryData(['session-board', 'board', false], data)
  const html = renderToString(ctx.reg.find(c => c.area === 'routes').render())
  for (const text of ['test yazıyor: test_api.py', 'Plan ●●◐○✕', '2/4 · Masaüstü listesi', 'Bu tur: 2 dosya']) {
    assert.ok(html.includes(text), `kartta yok: ${text}`)
  }
  const badge = renderToString(ctx.reg.find(c => c.area === 'sessionRow.trailing').data.render({ sessionId: 'r1' }))
  assert.ok(badge.includes('test yazıyor · 2/4'), badge)
  const tip = sb.tooltipLines(busy(), 'short').join('\n')
  for (const text of ['Şu an: test yazıyor: test_api.py', 'Plan 2/4 · Masaüstü listesi']) {
    assert.ok(tip.includes(text), `ipucunda yok: ${text}`)
  }
  for (const text of ['Testleri yaz', 'Eski fikir', '●', '✕']) assert.ok(!tip.includes(text), `ipucunda plan adımları olmamalı: ${text}`)
  const idle = { ...data, cards: { ...data.cards, r1: busy({ substate: 'yazildi-incelenmedi', activity: { ...busy().activity, active: false, at: 700 } }) } }
  mock.queryClient.setQueryData(['session-board', 'board', false], idle)
  const html2 = renderToString(ctx.reg.find(c => c.area === 'routes').render())
  assert.ok(html2.includes('son: test yazıyor: test_api.py · 5 dk önce'), 'pasif etkinlik satırı yok')
  mock.queryClient.setQueryData(['session-board', 'board', false], DATA)
})

test('düşünüyor / yanıt yazıyor rozette', () => {
  const think = busy({ substate: 'okunuyor', activity: { kind: 'think', verb: 'düşünüyor', target: '', active: true, at: 1 } })
  assert.equal(sb.activityText(think, 'long', {}), 'düşünüyor · 2/4')
  const reply = busy({ substate: 'okundu-yazilmadi', plan: null, activity: { kind: 'reply', verb: 'yanıt yazıyor', target: '', active: true } })
  assert.equal(sb.activityText(reply, 'short', {}), 'yanıt yazıyor')
})

test('plan sayacı durum rozetinde de görünür (incele · 2/4)', () => {
  assert.equal(sb.badgeText(busy({ substate: 'yazildi-incelenmedi', activity: { ...busy().activity, active: false } }), 'short', {}), 'incele · 2/4')
  assert.equal(sb.badgeText(busy({ substate: 'bilgi-bekliyor' }), 'short', {}), 'bilgi? · 2/4')
  assert.equal(sb.badgeText(busy(), 'short', {}), 'test yazıyor · 2/4')  // anlık iş: sayaç bir kez
  assert.equal(sb.badgeText(busy({ substate: 'yazildi-incelenmedi', plan: null, activity: { ...busy().activity, active: false } }), 'short', {}), 'incele')
  assert.equal(sb.badgeText(card({ classified: false }), 'short', {}), 'sınıflandırılmamış')
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(['session-board', 'board', false],
    { ...DATA, cards: { ...DATA.cards, r1: busy({ substate: 'yazildi-incelenmedi', stage: 'incelemede', activity: { ...busy().activity, active: false } }) } })
  const badge = renderToString(ctx.reg.find(c => c.area === 'sessionRow.trailing').data.render({ sessionId: 'r1' }))
  assert.ok(badge.includes('incele · 2/4'), badge)
  mock.queryClient.setQueryData(['session-board', 'board', false], DATA)
})

test('rozet menüsü yalnız aşama ve alt durum gösterir (etiketler menüde yok)', async () => {
  const { jsx } = await import('react/jsx-runtime')
  assert.equal(typeof sb.CardMenu, 'function', 'CardMenu dışa aktarılmalı')
  const html = renderToString(jsx(sb.CardMenu, { sessionId: 'r1', card: card() }))
  for (const text of ['Aşama', 'Alt durum', 'İncelemede', 'yazıldı, incelenmedi']) assert.ok(html.includes(text), `menüde yok: ${text}`)
  for (const text of ['Delegasyon', 'Risk', 'Doğrulama', 'İş türü', 'yz destekli', 'kaynak', 'araştırma']) {
    assert.ok(!html.includes(text), `menüde olmamalı: ${text}`)
  }
  assert.ok(!sb.tooltipLines(null).join(' ').includes('etiket'), 'ipucu etiket seçimini önermemeli')
})

// ── işlem grupları (rozet ipucu) ────────────────────────────────────────────────────────────
test('grup renkleri: 17 grup, tek kelime, hepsi farklı', () => {
  const names = Object.keys(sb.GROUP_COLOR)
  assert.equal(names.length, 17)
  for (const n of names) assert.ok(!n.includes(' '), n)
  assert.equal(new Set(Object.values(sb.GROUP_COLOR)).size, 17)
  assert.equal(sb.groupColor('Yok'), sb.GROUP_COLOR['Diğer'])
})

test('süre, işlem eki, grup istatistiği', () => {
  assert.equal(sb.formatMs(120), '0,1 sn')
  assert.equal(sb.formatMs(4100), '4,1 sn')
  assert.equal(sb.formatMs(18000), '18 sn')
  assert.equal(sb.formatMs(64000), '1 dk 4 sn')
  assert.equal(sb.formatMs(null), '')
  assert.equal(sb.itemExtra({ added: 12, removed: 9, ms: 120, ok: true }), '+12 −9 · 0,1 sn · ✓')
  assert.equal(sb.itemExtra({ ms: 4100, ok: false, result: { passed: 18, total: 21, ok: false } }), '18/21 · 4,1 sn · ✗')
  assert.equal(sb.itemExtra({ added: 3, removed: 0, ms: null, ok: null }), '+3')
  assert.equal(sb.itemExtra({ ms: null, ok: null }), '')
  assert.equal(sb.groupStat({ group: 'Kod', added: 40, removed: 12, failed: 1, ms: 300 }), '+40 −12 · ✗1')
  assert.equal(sb.groupStat({ group: 'Düşünme', added: 0, removed: 0, failed: 0, ms: 52000 }), '52 sn')
  assert.equal(sb.groupStat({ group: 'Okuma', added: 0, removed: 0, failed: 0, ms: 10 }), '')
})

test('test ve ajan hapları', () => {
  assert.deepEqual(sb.testPill({ passed: 21, total: 21, ok: true, ms: 200 }), { text: 'test · 21/21', color: sb.GROUP_COLOR.Test })
  assert.deepEqual(sb.testPill({ passed: 18, total: 21, ok: false, ms: 4100 }), { text: 'test · 18/21', color: sb.FAIL_COLOR })
  assert.equal(sb.testPill({ passed: null, total: null, ok: null, ms: null }).text, 'test · …')
  assert.equal(sb.testPill({ passed: null, total: null, ok: true, ms: 1200 }).text, 'test · ✓')
  const subs = [sub(), sub({ child_session_id: 'c2', status: 'running' }), sub({ child_session_id: 'c3', status: 'running' })]
  assert.deepEqual(sb.agentPill(subs), { text: 'ajan · 1/3 ⟳2', color: sb.GROUP_COLOR.Ajan })
  assert.deepEqual(sb.agentPill([...subs, sub({ child_session_id: 'c4', status: 'failed' })]),
    { text: 'ajan · 1/4 ⟳2 ✗1', color: sb.FAIL_COLOR })
  assert.equal(sb.agentPill([]), null)
})

test('rozet rengi: anlık işin grubu; bekleme ve hata önde; anlık iş kapalıysa aşama', () => {
  const live = g => busy({ activity: { kind: 'edit', verb: 'kod yazıyor', target: 'a.py', active: true, group: g } })
  assert.equal(sb.chipTone(live('Kod'), {}).color, sb.GROUP_COLOR.Kod)
  assert.equal(sb.chipTone(live('Düşünme'), {}).color, sb.GROUP_COLOR['Düşünme'])
  assert.equal(sb.chipTone(live('Kod'), { badge_activity: false }).color, 'var(--ui-blue)')
  assert.equal(sb.chipTone(busy({ substate: 'onay-bekliyor', activity: live('Kod').activity }), {}).color, 'var(--ui-yellow)')
  const failing = busy({ activity: { kind: 'test', verb: 'test koşuyor', active: true, group: 'Test', result: { passed: 1, total: 2, ok: false } } })
  assert.equal(sb.chipTone(failing, {}).color, sb.FAIL_COLOR)
  assert.equal(sb.chipTone(busy({ activity: { kind: 'edit', verb: 'kod yazıyor', active: true } }), {}).color, 'var(--ui-blue)')
})

const GROUPS = {
  total: 41, span: 1980, failed: 2, tests_more: 0,
  tests: [{ at: 1000, target: 'pytest', passed: 18, total: 21, ok: false, ms: 4100 }],
  groups: [
    { group: 'Kod', count: 2, failed: 1, added: 12, removed: 9, ms: 70, at: 1100,
      items: [{ at: 1100, text: 'b.py', ms: 30, ok: false, added: null, removed: null, result: null },
        { at: 1090, text: 'a.py', ms: 40, ok: true, added: 12, removed: 9, result: null }] },
    { group: 'Düşünme', count: 3, failed: 0, added: 0, removed: 0, ms: 52000, at: 1080,
      items: [{ at: 1080, text: 'düşündü', ms: 18000, ok: null }] }
  ],
  hidden: [{ group: 'Git', count: 4 }, { group: 'Görsel', count: 1 }]
}

test('ipucu gövdesi: üst satırlar + gruplu son işlemler + haplar', async () => {
  const { jsx } = await import('react/jsx-runtime')
  const c = busy({ groups: GROUPS })
  const subs = [sub(), sub({ child_session_id: 'c2', status: 'running' })]
  const html = renderToString(jsx(sb.TipBody, { card: c, subagents: subs }))
  for (const text of ['Aşama:', 'Son işlemler', '41 işlem · 33 dk', '✗2', 'test · 18/21', 'ajan · 1/2 ⟳1', 'Kod 2', 'b.py',
    '+12 −9', 'Düşünme 3', '52 sn', 'düşündü', '+2 daha', '+2 grup daha', 'Git 4']) {
    assert.ok(html.includes(text), `ipucunda yok: ${text}`)
  }
  assert.ok(!html.includes('Son işlemler:'), 'eski düz liste kalmamalı')
  const empty = renderToString(jsx(sb.TipBody, { card: card(), subagents: [] }))
  assert.ok(!empty.includes('Son işlemler'), 'işlem yoksa bölüm yok')
})

test('rozet ipucu satır ve Kanban kartında aynı gövdeyi kullanır; Kanban kartı grupları göstermez', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(['session-board', 'board', false], { ...DATA, cards: { ...DATA.cards, r1: busy({ groups: GROUPS }) } })
  const page = renderToString(ctx.reg.find(c => c.area === 'routes').render())
  assert.ok(!page.includes('Düşünme 3'), 'Kanban kartında grup listesi olmamalı (yalnız ipucunda)')
  mock.queryClient.setQueryData(['session-board', 'board', false], DATA)
})

test('kısa oturum süresi saniyeyle yazılır (az önce değil)', async () => {
  const { jsx } = await import('react/jsx-runtime')
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups: { ...GROUPS, span: 45 } }), subagents: [] }))
  assert.ok(html.includes('41 işlem · 45 sn'), html)
})

test('grup renkli rozet metni temanın yazı rengiyle karışır (açık zeminde okunur)', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const live = busy({ activity: { kind: 'edit', verb: 'kod yazıyor', target: 'a.py', active: true, group: 'Kod' } })
  mock.queryClient.setQueryData(['session-board', 'board', false], { ...DATA, cards: { ...DATA.cards, r1: live } })
  const badge = renderToString(ctx.reg.find(c => c.area === 'sessionRow.trailing').data.render({ sessionId: 'r1' }))
  assert.ok(badge.includes('color-mix(in srgb, #4f86f7 78%, var(--ui-text-primary))'), badge)
  mock.queryClient.setQueryData(['session-board', 'board', false], DATA)
})

test('rozet paneli: hover açar, fare panele geçince açık kalır (leave zamanlayıcısı iptal), tık menü', () => {
  assert.equal(sb.nextBadgeMode(null, 'hover'), 'hover')
  assert.equal(sb.nextBadgeMode('hover', 'leave'), null)
  assert.equal(sb.nextBadgeMode('hover', 'click'), 'menu')
  assert.equal(sb.nextBadgeMode('menu', 'hover'), 'menu')
  assert.equal(sb.nextBadgeMode('menu', 'leave'), 'menu')
  assert.equal(sb.nextBadgeMode('menu', 'click'), null)
  assert.equal(sb.nextBadgeMode('hover', 'dismiss'), null)
  assert.ok(sb.HOVER_CLOSE_MS >= 150, 'rozetten panele geçiş için gecikme')
  assert.ok(sb.TIP_MAX_HEIGHT >= 300)
})

test('zaman çizelgesi varsa işlemler gruba göre değil zamana göre (yeniden eskiye) listelenir', async () => {
  const { jsx } = await import('react/jsx-runtime')
  const timeline = [
    { at: 1100, group: 'Kod', text: 'b.py', ms: 30, ok: false },
    { at: 1090, group: 'Düşünme', text: 'Checking the badge order.', ms: 18000, ok: null },
    { at: 1080, group: 'Kod', text: 'a.py', ms: 40, ok: true, added: 12, removed: 9 }
  ]
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups: { ...GROUPS, timeline } }), subagents: [] }))
  const pos = ['b.py', 'Checking the badge order.', 'a.py'].map(t => html.indexOf(t))
  assert.ok(pos.every(p => p >= 0) && pos[0] < pos[1] && pos[1] < pos[2], html)
  assert.ok(!html.includes('Kod 2') && !html.includes('Düşünme 3'), 'grup başlıkları olmamalı')
  for (const text of ['Kod', 'Düşünme', '+12 −9', 'test · 18/21', '41 işlem']) assert.ok(html.includes(text), text)
  assert.ok(html.includes('-webkit-line-clamp:2'), 'düşünme özeti 2 satır')
})

test('düşünme özeti ipucunda görünür', async () => {
  const { jsx } = await import('react/jsx-runtime')
  const groups = { ...GROUPS, groups: [{ group: 'Düşünme', count: 1, failed: 0, added: 0, removed: 0, ms: 3100, at: 1,
    items: [{ at: 1000, text: 'Checking whether the tooltip can stay open.', ms: 3100, ok: null }] }] }
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups }), subagents: [] }))
  assert.ok(html.includes('Checking whether the tooltip can stay open.'), html)
})

test('düşünme özeti tek satıra kesilmez (en çok 2 satır sarılır)', async () => {
  const { jsx } = await import('react/jsx-runtime')
  const groups = { ...GROUPS, groups: [{ group: 'Düşünme', count: 1, failed: 0, added: 0, removed: 0, ms: 3100, at: 1,
    items: [{ at: 1000, text: 'Checking whether the tooltip can stay open.', ms: 3100, ok: null }] }] }
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups }), subagents: [] }))
  assert.ok(html.includes('-webkit-line-clamp:2'), html)
})
