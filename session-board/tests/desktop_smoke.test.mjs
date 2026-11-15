// node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderToString } from 'react-dom/server'
import { jsx } from 'react/jsx-runtime'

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

const BOARD_KEY = ['session-board', 'board', false]
const SETTINGS_KEY = ['session-board', 'settings']

const card = (over = {}) => ({
  session_id: 'r1', stage: 'yapay-zekada', substate: 'yaziliyor', delegation: 'yz-destekli', risk: 'orta',
  verification: 'test', work_type: 'kod', rounds: 1, classified: true, stale: false, time_in_state: 125,
  model_tool: 'claude · patch', needs_rewrite: false, manual_override: false, note: null, ...over
})

// Turkish fixture (user data is Turkish on purpose); the UI language is pinned to 'tr' by the setting.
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
  settings: { wip_limit_review: 3, stale_minutes: 15, default_grouping: 'none', badge_text: 'short', language: 'tr' },
  idsByRoot: { r1: ['tip1', 'r1'], r2: ['r2'] }
}

const routes = ctx => ctx.reg.find(c => c.area === 'routes')
const rowBadge = (ctx, sessionId) => renderToString(ctx.reg.find(c => c.area === 'sessionRow.trailing').data.render({ sessionId }))

test('register: route, nav, palette, row badge, settings page, live event', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const byArea = Object.fromEntries(ctx.reg.map(c => [c.area, c]))
  assert.equal(byArea.routes.data.path, '/session-board')
  assert.deepEqual(byArea['sidebar.nav'].data, { path: '/session-board', label: 'Kanban', codicon: 'project' })
  assert.equal(typeof byArea['sessionRow.trailing'].data.render, 'function')
  assert.equal(byArea.palette.data.id, 'session-board.open')
  assert.ok([sb.MESSAGES.tr.paletteLabel, sb.MESSAGES.en.paletteLabel].includes(byArea.palette.data.label))
  for (const word of ['kanban', 'board', 'session', 'oturum']) assert.ok(byArea.palette.data.keywords.includes(word), word)
  assert.equal(ctx.pages[0].id, 'settings')
  assert.equal(typeof ctx.events['plugin.session-board.card.changed'], 'function')
})

test('substate text short/long and unclassified', () => {
  assert.equal(sb.substateText(card(), 'short', 'tr'), 'yazıyor')
  assert.equal(sb.substateText(card({ substate: 'yazildi-test-edilmedi' }), 'long', 'tr'), 'yazıldı, test edilmedi')
  assert.equal(sb.substateText(card({ stage: 'tanimli', substate: null }), 'short', 'tr'), 'tanımlı')
  assert.equal(sb.substateText(null, 'short', 'tr'), 'sınıflandırılmamış')
  assert.equal(sb.substateText(card(), 'short', 'en'), 'writing')
  assert.equal(sb.substateText(card({ substate: 'yazildi-test-edilmedi' }), 'long', 'en'), 'written, not tested')
  assert.equal(sb.substateText(card({ stage: 'tanimli', substate: null }), 'short', 'en'), 'defined')
  assert.equal(sb.substateText(null, 'short', 'en'), 'unclassified')
})

test('color tone: waiting draws attention, unclassified is faint', () => {
  assert.deepEqual(sb.chipTone(card({ substate: 'onay-bekliyor' })), { varName: '--ui-yellow', color: 'var(--ui-yellow)', faint: false, attention: true })
  assert.equal(sb.chipTone(card({ substate: 'erisim-bekliyor' })).varName, '--ui-red')
  assert.equal(sb.chipTone(card({ classified: false })).faint, true)
  assert.equal(sb.chipTone(card({ stage: 'bitti', substate: 'onaylandi' })).varName, '--ui-green')
})

test('duration format', () => {
  assert.equal(sb.formatDuration(30, 'tr'), 'az önce')
  assert.equal(sb.formatDuration(125, 'tr'), '2 dk')
  assert.equal(sb.formatDuration(3 * 3600 + 5 * 60, 'tr'), '3 sa 5 dk')
  assert.equal(sb.formatDuration(50 * 3600, 'tr'), '2 g')
  assert.equal(sb.formatDuration(30, 'en'), 'just now')
  assert.equal(sb.formatDuration(125, 'en'), '2 min')
  assert.equal(sb.formatDuration(3 * 3600 + 5 * 60, 'en'), '3 h 5 min')
  assert.equal(sb.formatDuration(50 * 3600, 'en'), '2 d')
})

test('409 error reason is extracted', () => {
  const e = new Error('Error invoking remote method \'hermes:api\': Error: 409: {"detail":"risk yüksek: oturum \'incelemede\' aşamasını atlayamaz"}')
  assert.equal(sb.extractError(e), "risk yüksek: oturum 'incelemede' aşamasını atlayamaz")
  assert.equal(sb.extractError(new Error('boom')), 'boom')
  assert.equal(sb.extractError('', 'tr'), 'bilinmeyen hata')
  assert.equal(sb.extractError('', 'en'), 'unknown error')
})

test('items: lineage root, open by tip id, archive only on request', () => {
  const items = sb.buildItems(DATA)
  const first = items.find(i => i.id === 'r1')
  assert.equal(first.openId, 'tip1')
  assert.equal(first.card.substate, 'yaziliyor')
  assert.equal(first.meta.project, 'VaxOnVaxOff')
  assert.equal(items.find(i => i.id === 'r3').card, null)
  assert.equal(items.some(i => i.archived), false)
  assert.equal(sb.buildItems(DATA, { showArchived: true }).filter(i => i.archived).length, 1)
})

test('filters: waiting on me, substate, label, text, unclassified', () => {
  const items = sb.buildItems(DATA)
  assert.deepEqual(sb.filterItems(items, { waitingOnMe: true }).map(i => i.id).sort(), ['r2', 'r4', 'r5'])
  assert.deepEqual(sb.filterItems(items, { substates: ['duzeltme-istendi'] }).map(i => i.id), ['r6'])
  assert.deepEqual(sb.filterItems(items, { labels: { work_type: ['arastirma'] } }).map(i => i.id), ['r2'])
  assert.deepEqual(sb.filterItems(items, { text: 'ROZET' }).map(i => i.id), ['r1'])
  assert.equal(sb.filterItems(items, { hideUnclassified: true }).some(i => i.id === 'r3' || i.id === 'r7'), false)
})

test('lanes: work type order, project, none', () => {
  const items = sb.buildItems(DATA)
  assert.deepEqual(sb.groupItems(items, 'none').map(l => l.key), ['*'])
  const byType = sb.groupItems(items, 'work_type', 'tr')
  assert.deepEqual(byType.map(l => l.key), ['kod', 'arastirma', ''])
  assert.deepEqual(byType.map(l => l.title), ['kod', 'araştırma', '— etiket yok'])
  assert.deepEqual(sb.groupItems(items, 'work_type', 'en').map(l => l.title), ['code', 'research', '— no label'])
  const byProject = sb.groupItems(items, 'project', 'en')
  assert.deepEqual(byProject.map(l => l.key), ['notlar', 'VaxOnVaxOff', ''])
  assert.deepEqual(byProject.map(l => l.title), ['notlar', 'VaxOnVaxOff', '— no project'], 'project names are user data')
})

test('WIP: 4 in review > 3 warns', () => {
  const w = sb.wipState(sb.buildItems(DATA), 3)
  assert.deepEqual(w, { n: 4, limit: 3, over: true })
  assert.equal(sb.wipState(sb.buildItems(DATA), 4).over, false)
})

test('session.list: limit ≤ 200, stored + live merge, falls back when an old gateway rejects scope', async () => {
  const seen = []
  const original = mock.host.request
  mock.host.request = async (method, params) => {
    seen.push(params)
    if (params.limit > 200) throw new Error('invalid_params')
    if (params.scope === 'stored') {
      return { scope: 'stored', sessions: [
        { session_id: 'tipA', id: 'rootA', title: 'Saved A', message_count: 3, running: false },
        { session_id: 'b', id: 'b', title: 'Saved B', message_count: 1, running: false }
      ] }
    }
    return { scope: 'live', sessions: [{ session_id: 'tipA', id: 'tipA', title: 'Live A', message_count: 4, running: true }] }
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
      return { sessions: [{ id: 'leg', _lineage_root_id: 'legRoot', title: 'Old gateway' }] }
    }
    const legacy = await sb.listSessions()
    assert.deepEqual(legacy.map(r => sb.rootOf(r)), ['legRoot'])

    mock.host.request = async () => { throw new Error('invalid_params') }
    await assert.rejects(sb.listSessions(), /invalid_params/)
  } finally {
    mock.host.request = original
  }
})

test('a card is also found by the live session_id (hooks write with the live id)', () => {
  const data = { rows: [{ session_id: 'live1', id: 'root1', title: 'X' }], cards: { live1: card({ session_id: 'live1' }) }, meta: {} }
  const [item] = sb.buildItems(data)
  assert.equal(item.id, 'root1')
  assert.equal(item.card.session_id, 'live1')
})

test('Kanban page and badge render from cached data (Turkish)', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
  const html = renderToString(routes(ctx).render())
  for (const text of ['Kanban', 'Fikir', 'Tanımlı', 'Yapay zekâda', 'İncelemede', 'Düzeltmede', 'Bitti', '4/3',
    'Rozet işi', 'Beni bekleyenler', 'tur 1', '2 dk', 'claude · patch', '15 dk+ okundu, yazılmadı']) {
    assert.ok(html.includes(text), `missing on page: ${text}`)
  }
  const badge = rowBadge(ctx, 'r1')
  assert.ok(badge.includes('yazıyor'), badge)
  const unknown = rowBadge(ctx, 'r3')
  assert.ok(unknown.includes('sınıflandırılmamış'), unknown)
})

// ── subagents ──────────────────────────────────────────────────────────────────────────────────
const sub = (over = {}) => ({
  child_session_id: 'c1', root_id: 'r1', depth: 1, goal: 'Write the tests', role: 'leaf', status: 'completed',
  summary: 'Done.', last_tool: 'terminal', tool_count: 3, started_at: 100, ended_at: 340, duration_ms: 240000, ...over
})

test('subagents: attached to the item, deduplicated across ids', () => {
  const data = { ...DATA, subagents: { tip1: [sub()], r1: [sub(), sub({ child_session_id: 'c2', status: 'running' })] } }
  const item = sb.buildItems(data).find(i => i.id === 'r1')
  assert.deepEqual(item.subagents.map(s => s.child_session_id), ['c1', 'c2'])
  assert.deepEqual(sb.buildItems(DATA).find(i => i.id === 'r2').subagents, [])
})

test('subagent counts, line text and tooltip', () => {
  const list = [sub(), sub({ child_session_id: 'c2', status: 'running', ended_at: null, duration_ms: null }),
    sub({ child_session_id: 'c3', status: 'failed' })]
  assert.deepEqual(sb.subagentCounts(list), { total: 3, done: 1, running: 1, failed: 1 })
  assert.equal(sb.SUBAGENT_ICON.running, '⟳')
  assert.equal(sb.subagentLine(list[1], 160, 'tr'), '⟳ Write the tests · terminal')
  assert.equal(sb.subagentLine(list[0], 999, 'tr'), '✓ Write the tests · 4 dk')
  assert.equal(sb.subagentLine(list[0], 999, 'en'), '✓ Write the tests · 4 min')
  assert.equal(sb.subagentLine(sub({ status: 'running', last_tool: null, started_at: 100 }), 130, 'en'), '⟳ Write the tests · 30 s')
  assert.equal(sb.subagentLine(sub({ status: 'unknown', duration_ms: null, started_at: null }), 999), '? Write the tests')
  assert.equal(sb.subagentTooltip(sub(), 'tr'), 'Write the tests\nDurum: tamamlandı · rol: leaf · 3 araç\nÖzet: Done.')
  assert.equal(sb.subagentTooltip(sub(), 'en'), 'Write the tests\nStatus: completed · role: leaf · 3 tools\nSummary: Done.')
})

test('subagent list on the card is cut after 5; the row badge shows the running count', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const many = Array.from({ length: 7 }, (_, i) => sub({ child_session_id: `c${i}`, goal: `Task ${i}`,
    status: i < 2 ? 'running' : 'completed' }))
  mock.queryClient.setQueryData(BOARD_KEY, { ...DATA, subagents: { r1: many } })
  const html = renderToString(routes(ctx).render())
  assert.ok(html.includes('Alt ajanlar 5/7'), 'summary missing')
  assert.ok(html.includes('Task 4') && !html.includes('Task 5'), 'first 5 rows')
  assert.ok(html.includes('+2 daha'), 'no "+n more"')
  const badge = rowBadge(ctx, 'r1')
  assert.ok(badge.includes('⟳2'), badge)
  assert.ok(badge.includes('2 alt ajan çalışıyor'), badge)
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

// ── live activity, plan, turn ──────────────────────────────────────────────────────────────────
const PLAN = [
  { id: '1', content: 'Write the tests', status: 'completed' }, { id: '2', content: 'Store', status: 'completed' },
  { id: '3', content: 'Desktop list', status: 'in_progress' }, { id: '4', content: 'Docs', status: 'pending' },
  { id: '5', content: 'Old idea', status: 'cancelled' }
]
const busy = (over = {}) => card({
  substate: 'yaziliyor', plan: PLAN,
  activity: { kind: 'edit', verb: 'test yazıyor', target: 'test_api.py', active: true, at: 990 },
  turn: { file_count: 2, tool_count: 3, last_test: { passed: 5, total: 5, ok: true }, started_at: 820, ended_at: null },
  log: [{ at: 900, kind: 'read', verb: 'okuyor', target: 'store.py', result: null },
    { at: 990, kind: 'edit', verb: 'test yazıyor', target: 'test_api.py', result: null }],
  ...over
})

test('live activity text: short/long, plan counter, precedence and setting', () => {
  assert.equal(sb.activityText(busy(), 'short', {}, 'tr'), 'test yazıyor · 2/4')
  assert.equal(sb.activityText(busy(), 'long', {}, 'tr'), 'test yazıyor: test_api.py · 2/4')
  assert.equal(sb.activityText(busy(), 'long', {}, 'en'), 'writing tests: test_api.py · 2/4')
  assert.equal(sb.activityText(busy({ plan: null }), 'short', {}, 'tr'), 'test yazıyor')
  assert.equal(sb.activityText(busy({ substate: 'bilgi-bekliyor' }), 'short', {}), null)
  // while the model works the live activity shows whatever the card state (idea/locked/review); only waits win
  assert.equal(sb.activityText(busy({ substate: 'yazildi-incelenmedi' }), 'short', {}, 'tr'), 'test yazıyor · 2/4')
  assert.equal(sb.activityText(busy({ stage: 'fikir', substate: null, plan: null,
    activity: { kind: 'think', verb: 'düşünüyor', target: '', active: true } }), 'short', {}, 'tr'), 'düşünüyor')
  assert.equal(sb.activityText(busy({ substate: 'onay-bekliyor' }), 'short', {}), null)
  assert.equal(sb.activityText(busy({ substate: 'erisim-bekliyor' }), 'short', {}), null)
  assert.equal(sb.activityText(busy({ activity: { ...busy().activity, active: false } }), 'short', {}), null)
  assert.equal(sb.activityText(busy(), 'short', { badge_activity: false }), null)
  const run = busy({ activity: { kind: 'test', verb: 'test koşuyor', target: 'python -m unittest', active: true,
    result: { passed: 119, total: 119, ok: true } }, plan: null })
  assert.equal(sb.activityText(run, 'short', {}, 'tr'), 'test koşuyor 119/119 ✓')
  assert.equal(sb.activityText(run, 'short', {}, 'en'), 'running tests 119/119 ✓')
})

test('plan marks, progress and turn summary', () => {
  assert.equal(sb.planSymbols(PLAN), '●●◐○✕')
  assert.deepEqual(sb.planProgress(PLAN), { done: 2, total: 4, current: 'Desktop list' })
  assert.equal(sb.turnSummary(busy(), 1000, 'tr'), 'Bu tur: 2 dosya · test 5/5 ✓ · 3 araç · 3 dk')
  assert.equal(sb.turnSummary(busy(), 1000, 'en'), 'This turn: 2 files · test 5/5 ✓ · 3 tools · 3 min')
  assert.equal(sb.turnSummary(card(), 1000), null)
  assert.equal(sb.turnSummary(busy({ turn: { ...busy().turn, ended_at: 880 } }), 99999, 'tr'), 'Bu tur: 2 dosya · test 5/5 ✓ · 3 araç · 1 dk')
  assert.equal(sb.SUBAGENT_ICON.interrupted, '‖')
})

test('card and badge show the live activity, plan and turn summary', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const data = { ...DATA, now: 1000, cards: { ...DATA.cards, r1: busy() } }
  mock.queryClient.setQueryData(BOARD_KEY, data)
  const html = renderToString(routes(ctx).render())
  for (const text of ['test yazıyor: test_api.py', 'Plan ●●◐○✕', '2/4 · Desktop list', 'Bu tur: 2 dosya']) {
    assert.ok(html.includes(text), `missing on card: ${text}`)
  }
  const badge = rowBadge(ctx, 'r1')
  assert.ok(badge.includes('test yazıyor · 2/4'), badge)
  const tip = sb.tooltipLines(busy(), 'short', 'tr').join('\n')
  for (const text of ['Şu an: test yazıyor: test_api.py', 'Plan 2/4 · Desktop list']) {
    assert.ok(tip.includes(text), `missing in tooltip: ${text}`)
  }
  for (const text of ['Write the tests', 'Old idea', '●', '✕']) assert.ok(!tip.includes(text), `tooltip must not list plan steps: ${text}`)
  const idle = { ...data, cards: { ...data.cards, r1: busy({ substate: 'yazildi-incelenmedi', activity: { ...busy().activity, active: false, at: 700 } }) } }
  mock.queryClient.setQueryData(BOARD_KEY, idle)
  const html2 = renderToString(routes(ctx).render())
  assert.ok(html2.includes('son: test yazıyor: test_api.py · 5 dk önce'), 'no idle activity line')
  mock.queryClient.setQueryData(BOARD_KEY, { ...idle, settings: { ...idle.settings, language: 'en' } })
  const html3 = renderToString(routes(ctx).render())
  assert.ok(html3.includes('last: writing tests: test_api.py · 5 min ago'), 'no idle activity line (en)')
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('thinking / replying on the badge', () => {
  const think = busy({ substate: 'okunuyor', activity: { kind: 'think', verb: 'düşünüyor', target: '', active: true, at: 1 } })
  assert.equal(sb.activityText(think, 'long', {}, 'tr'), 'düşünüyor · 2/4')
  assert.equal(sb.activityText(think, 'long', {}, 'en'), 'thinking · 2/4')
  const reply = busy({ substate: 'okundu-yazilmadi', plan: null, activity: { kind: 'reply', verb: 'yanıt yazıyor', target: '', active: true } })
  assert.equal(sb.activityText(reply, 'short', {}, 'tr'), 'yanıt yazıyor')
  assert.equal(sb.activityText(reply, 'short', {}, 'en'), 'replying')
})

test('the plan counter also shows on the substate badge (incele · 2/4)', () => {
  const idle = over => busy({ substate: 'yazildi-incelenmedi', activity: { ...busy().activity, active: false }, ...over })
  assert.equal(sb.badgeText(idle(), 'short', {}, 'tr'), 'incele · 2/4')
  assert.equal(sb.badgeText(idle(), 'short', {}, 'en'), 'review · 2/4')
  assert.equal(sb.badgeText(busy({ substate: 'bilgi-bekliyor' }), 'short', {}, 'tr'), 'bilgi? · 2/4')
  assert.equal(sb.badgeText(busy(), 'short', {}, 'tr'), 'test yazıyor · 2/4')  // live activity: counter once
  assert.equal(sb.badgeText(idle({ plan: null }), 'short', {}, 'tr'), 'incele')
  assert.equal(sb.badgeText(card({ classified: false }), 'short', {}, 'tr'), 'sınıflandırılmamış')
  assert.equal(sb.badgeText(card({ classified: false }), 'short', {}, 'en'), 'unclassified')
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(BOARD_KEY, { ...DATA, cards: { ...DATA.cards, r1: idle({ stage: 'incelemede' }) } })
  const badge = rowBadge(ctx, 'r1')
  assert.ok(badge.includes('incele · 2/4'), badge)
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('the badge menu shows only stage and substate (no labels)', () => {
  assert.equal(typeof sb.CardMenu, 'function', 'CardMenu must be exported')
  const html = renderToString(jsx(sb.CardMenu, { sessionId: 'r1', card: card(), lang: 'tr' }))
  for (const text of ['Aşama', 'Alt durum', 'İncelemede', 'yazıldı, incelenmedi', 'Yapay zekâda · tur 1']) assert.ok(html.includes(text), `missing in menu: ${text}`)
  for (const text of ['Delegasyon', 'Risk', 'Doğrulama', 'İş türü', 'yz destekli', 'kaynak', 'araştırma']) {
    assert.ok(!html.includes(text), `must not be in the menu: ${text}`)
  }
  assert.ok(!sb.tooltipLines(null, 'short', 'tr').join(' ').includes('etiket'), 'the tooltip must not suggest picking labels')
  assert.ok(!sb.tooltipLines(null, 'short', 'en').join(' ').includes('label'), 'the tooltip must not suggest picking labels (en)')
})

// ── activity groups (badge tooltip) ────────────────────────────────────────────────────────────
test('group colors: 17 groups, one word each, all different', () => {
  const names = Object.keys(sb.GROUP_COLOR)
  assert.equal(names.length, 17)
  for (const n of names) assert.ok(!n.includes(' '), n)
  assert.equal(new Set(Object.values(sb.GROUP_COLOR)).size, 17)
  assert.equal(sb.groupColor('Yok'), sb.GROUP_COLOR['Diğer'])
})

test('group labels: every stored group id has a distinct one-word English label', () => {
  const ids = Object.keys(sb.GROUP_COLOR)
  const en = ids.map(id => sb.groupLabel(id, 'en'))
  assert.equal(new Set(en).size, 17)
  for (const label of en) assert.match(label, /^[A-Za-z]+$/)
  for (const id of ids) assert.equal(sb.groupLabel(id, 'tr'), id)
  assert.equal(sb.groupLabel('Sınama', 'en'), 'Specs')
  assert.equal(sb.groupLabel('Düşünme', 'en'), 'Thinking')
  assert.equal(sb.groupLabel('Unknown', 'en'), 'Unknown')
})

test('duration, item extra, group stat', () => {
  assert.equal(sb.formatMs(120, 'tr'), '0,1 sn')
  assert.equal(sb.formatMs(4100, 'tr'), '4,1 sn')
  assert.equal(sb.formatMs(18000, 'tr'), '18 sn')
  assert.equal(sb.formatMs(64000, 'tr'), '1 dk 4 sn')
  assert.equal(sb.formatMs(null), '')
  assert.equal(sb.formatMs(120, 'en'), '0.1 s')
  assert.equal(sb.formatMs(64000, 'en'), '1 min 4 s')
  assert.equal(sb.itemExtra({ added: 12, removed: 9, ms: 120, ok: true }, 'tr'), '+12 −9 · 0,1 sn · ✓')
  assert.equal(sb.itemExtra({ ms: 4100, ok: false, result: { passed: 18, total: 21, ok: false } }, 'tr'), '18/21 · 4,1 sn · ✗')
  assert.equal(sb.itemExtra({ ms: 4100, ok: false, result: { passed: 18, total: 21, ok: false } }, 'en'), '18/21 · 4.1 s · ✗')
  assert.equal(sb.itemExtra({ added: 3, removed: 0, ms: null, ok: null }), '+3')
  assert.equal(sb.itemExtra({ ms: null, ok: null }), '')
  assert.equal(sb.groupStat({ group: 'Kod', added: 40, removed: 12, failed: 1, ms: 300 }), '+40 −12 · ✗1')
  assert.equal(sb.groupStat({ group: 'Düşünme', added: 0, removed: 0, failed: 0, ms: 52000 }, 'tr'), '52 sn')
  assert.equal(sb.groupStat({ group: 'Düşünme', added: 0, removed: 0, failed: 0, ms: 52000 }, 'en'), '52 s')
  assert.equal(sb.groupStat({ group: 'Okuma', added: 0, removed: 0, failed: 0, ms: 10 }), '')
})

test('test and agent pills', () => {
  assert.deepEqual(sb.testPill({ passed: 21, total: 21, ok: true, ms: 200 }), { text: 'test · 21/21', color: sb.GROUP_COLOR.Test })
  assert.deepEqual(sb.testPill({ passed: 18, total: 21, ok: false, ms: 4100 }), { text: 'test · 18/21', color: sb.FAIL_COLOR })
  assert.equal(sb.testPill({ passed: null, total: null, ok: null, ms: null }).text, 'test · …')
  assert.equal(sb.testPill({ passed: null, total: null, ok: true, ms: 1200 }).text, 'test · ✓')
  const subs = [sub(), sub({ child_session_id: 'c2', status: 'running' }), sub({ child_session_id: 'c3', status: 'running' })]
  assert.deepEqual(sb.agentPill(subs, 'tr'), { text: 'ajan · 1/3 ⟳2', color: sb.GROUP_COLOR.Ajan })
  assert.deepEqual(sb.agentPill(subs, 'en'), { text: 'agent · 1/3 ⟳2', color: sb.GROUP_COLOR.Ajan })
  assert.deepEqual(sb.agentPill([...subs, sub({ child_session_id: 'c4', status: 'failed' })], 'tr'),
    { text: 'ajan · 1/4 ⟳2 ✗1', color: sb.FAIL_COLOR })
  assert.equal(sb.agentPill([]), null)
})

test('badge color: group of the live activity; waiting and failure win; stage when live activity is off', () => {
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

test('tooltip body: header lines + grouped recent actions + pills', () => {
  const c = busy({ groups: GROUPS })
  const subs = [sub(), sub({ child_session_id: 'c2', status: 'running' })]
  const html = renderToString(jsx(sb.TipBody, { card: c, subagents: subs, lang: 'tr' }))
  for (const text of ['Aşama:', 'Son işlemler', '41 işlem · 33 dk', '✗2', 'test · 18/21', 'ajan · 1/2 ⟳1', 'Kod 2', 'b.py',
    '+12 −9', 'Düşünme 3', '52 sn', 'düşündü', '+2 daha', '+2 grup daha', 'Git 4']) {
    assert.ok(html.includes(text), `missing in tooltip: ${text}`)
  }
  assert.ok(!html.includes('Son işlemler:'), 'the old flat list must be gone')
  const empty = renderToString(jsx(sb.TipBody, { card: card(), subagents: [], lang: 'tr' }))
  assert.ok(!empty.includes('Son işlemler'), 'no section without actions')
})

test('the row badge and the Kanban card share the tooltip body; the Kanban card itself shows no groups', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(BOARD_KEY, { ...DATA, cards: { ...DATA.cards, r1: busy({ groups: GROUPS }) } })
  const page = renderToString(routes(ctx).render())
  assert.ok(!page.includes('Düşünme 3'), 'the Kanban card must not list groups (tooltip only)')
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('a short session span is written in seconds (not "just now")', () => {
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups: { ...GROUPS, span: 45 } }), subagents: [], lang: 'tr' }))
  assert.ok(html.includes('41 işlem · 45 sn'), html)
  const en = renderToString(jsx(sb.TipBody, { card: busy({ groups: { ...GROUPS, span: 45 } }), subagents: [], lang: 'en' }))
  assert.ok(en.includes('41 actions · 45 s'), en)
})

test('a group-colored badge text mixes with the theme text color (readable on light backgrounds)', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const live = busy({ activity: { kind: 'edit', verb: 'kod yazıyor', target: 'a.py', active: true, group: 'Kod' } })
  mock.queryClient.setQueryData(BOARD_KEY, { ...DATA, cards: { ...DATA.cards, r1: live } })
  const badge = rowBadge(ctx, 'r1')
  assert.ok(badge.includes('color-mix(in srgb, #4f86f7 78%, var(--ui-text-primary))'), badge)
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('badge panel: hover opens, moving into the panel keeps it open (leave timer cancelled), click opens the menu', () => {
  assert.equal(sb.nextBadgeMode(null, 'hover'), 'hover')
  assert.equal(sb.nextBadgeMode('hover', 'leave'), null)
  assert.equal(sb.nextBadgeMode('hover', 'click'), 'menu')
  assert.equal(sb.nextBadgeMode('menu', 'hover'), 'menu')
  assert.equal(sb.nextBadgeMode('menu', 'leave'), 'menu')
  assert.equal(sb.nextBadgeMode('menu', 'click'), null)
  assert.equal(sb.nextBadgeMode('hover', 'dismiss'), null)
  assert.ok(sb.HOVER_CLOSE_MS >= 150, 'delay for moving from the badge into the panel')
  assert.ok(sb.TIP_MAX_HEIGHT >= 300)
})

test('with a timeline, actions are listed by time (newest first), not by group', () => {
  const timeline = [
    { at: 1100, group: 'Kod', text: 'b.py', ms: 30, ok: false },
    { at: 1090, group: 'Düşünme', text: 'Checking the badge order.', ms: 18000, ok: null },
    { at: 1080, group: 'Kod', text: 'a.py', ms: 40, ok: true, added: 12, removed: 9 }
  ]
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups: { ...GROUPS, timeline } }), subagents: [], lang: 'tr' }))
  const pos = ['b.py', 'Checking the badge order.', 'a.py'].map(s => html.indexOf(s))
  assert.ok(pos.every(p => p >= 0) && pos[0] < pos[1] && pos[1] < pos[2], html)
  assert.ok(!html.includes('Kod 2') && !html.includes('Düşünme 3'), 'no group headers')
  for (const text of ['Kod', 'Düşünme', '+12 −9', 'test · 18/21', '41 işlem']) assert.ok(html.includes(text), text)
  assert.ok(html.includes('-webkit-line-clamp:2'), 'thinking summary on 2 lines')
})

test('the thinking summary shows in the tooltip', () => {
  const groups = { ...GROUPS, groups: [{ group: 'Düşünme', count: 1, failed: 0, added: 0, removed: 0, ms: 3100, at: 1,
    items: [{ at: 1000, text: 'Checking whether the tooltip can stay open.', ms: 3100, ok: null }] }] }
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups }), subagents: [], lang: 'tr' }))
  assert.ok(html.includes('Checking whether the tooltip can stay open.'), html)
})

test('the thinking summary is not cut to one line (wraps to at most 2 lines)', () => {
  const groups = { ...GROUPS, groups: [{ group: 'Düşünme', count: 1, failed: 0, added: 0, removed: 0, ms: 3100, at: 1,
    items: [{ at: 1000, text: 'Checking whether the tooltip can stay open.', ms: 3100, ok: null }] }] }
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups }), subagents: [], lang: 'tr' }))
  assert.ok(html.includes('-webkit-line-clamp:2'), html)
})

// ── i18n ───────────────────────────────────────────────────────────────────────────────────────
// Turkish-only letters; an English render must not contain them outside user data.
const TURKISH = /[ğüşıöçİĞÜŞÖÇ]/g
const residue = (html, allowed = []) => {
  let text = html
  for (const a of allowed) text = text.split(a).join('')
  return [...new Set(text.match(TURKISH) || [])].map(ch => {
    const i = text.indexOf(ch)
    return text.slice(Math.max(0, i - 40), i + 20)
  })
}

function keyPaths(obj, prefix = '') {
  return Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' ? keyPaths(v, `${prefix}${k}.`) : [`${prefix}${k}`]))
}

test('catalog coverage: tr and en have identical key sets (nested maps included) and only strings', () => {
  const tr = keyPaths(sb.MESSAGES.tr).sort()
  const en = keyPaths(sb.MESSAGES.en).sort()
  assert.deepEqual(tr, en)
  assert.ok(tr.length > 150, `catalog size ${tr.length}`)
  for (const lang of ['tr', 'en']) {
    for (const path of keyPaths(sb.MESSAGES[lang])) {
      const [ns, ...rest] = path.split('.')
      const v = rest.length ? sb.MESSAGES[lang][ns][rest.join('.')] : sb.MESSAGES[lang][ns]
      assert.equal(typeof v, 'string', `${lang}.${path}`)
      assert.ok(v.length > 0, `${lang}.${path} is empty`)
    }
  }
  // the identifier maps cover every stored identifier
  for (const s of sb.STAGES) assert.ok(s in sb.MESSAGES.en.stage, s)
  for (const s of sb.SUBSTATES) assert.ok(s in sb.MESSAGES.en.substateShort && s in sb.MESSAGES.en.substateLong, s)
  for (const def of Object.values(sb.LABELS)) for (const v of def.values) assert.ok(v in sb.MESSAGES.en.value, v)
  for (const k of Object.keys(sb.LABELS)) assert.ok(k in sb.MESSAGES.en.labelTitle, k)
  for (const g of sb.GROUPINGS) assert.ok(g.id in sb.MESSAGES.en.grouping, g.id)
  for (const g of Object.keys(sb.GROUP_COLOR)) assert.ok(g in sb.MESSAGES.en.group, g)
  for (const s of Object.keys(sb.SUBAGENT_ICON)) assert.ok(s in sb.MESSAGES.en.subagent, s)
  // placeholders match between languages
  const vars = s => (s.match(/\{\w+\}/g) || []).sort().join(',')
  for (const path of tr) {
    const [ns, ...rest] = path.split('.')
    const get = lang => (rest.length ? sb.MESSAGES[lang][ns][rest.join('.')] : sb.MESSAGES[lang][ns])
    assert.equal(vars(get('en')), vars(get('tr')), `placeholders differ: ${path}`)
  }
})

test('the English catalog has no Turkish letters except the "Türkçe" endonym and Turkish source keys', () => {
  const leftovers = keyPaths(sb.MESSAGES.en)
    .map(path => { const [ns, ...rest] = path.split('.'); return [path, rest.length ? sb.MESSAGES.en[ns][rest.join('.')] : sb.MESSAGES.en[ns]] })
    .filter(([path, v]) => path !== 'settings.langTr' && TURKISH.test(v))
  TURKISH.lastIndex = 0
  assert.deepEqual(leftovers, [])
})

test('t(): interpolation and fallback en → key', () => {
  assert.equal(sb.t('tr', 'sessions', { shown: 2, total: 5 }), '2/5 oturum')
  assert.equal(sb.t('en', 'sessions', { shown: 2, total: 5 }), '2/5 sessions')
  assert.equal(sb.t('en', 'settings.save'), 'Save')
  assert.equal(sb.t('tr', 'stage.incelemede'), 'İncelemede')
  assert.equal(sb.t('de', 'loading'), 'Loading…', 'unknown language falls back to English')
  assert.equal(sb.t('en', 'no.such.key'), 'no.such.key')
  assert.equal(sb.t('en', 'sessions', { shown: 1 }), '1/{total} sessions', 'a missing variable keeps the placeholder')
})

test('resolveLang table', () => {
  const rows = [
    ['tr', 'en-US', 'tr'], ['en', 'tr-TR', 'en'], ['auto', 'tr', 'tr'], ['auto', 'tr-TR', 'tr'], ['auto', 'TR', 'tr'],
    ['auto', 'en-US', 'en'], ['auto', 'de', 'en'], ['auto', undefined, 'en'], [undefined, 'tr-TR', 'tr'],
    [undefined, undefined, 'en'], ['fr', 'tr', 'tr'], [null, 'zh', 'en']
  ]
  for (const [pref, app, want] of rows) assert.equal(sb.resolveLang(pref, app), want, `${pref} + ${app}`)
})

test('identifier labels: verbs, item texts and backend messages', () => {
  assert.equal(sb.verbLabel('görsel inceliyor', 'en'), 'viewing image')
  assert.equal(sb.verbLabel('hafıza incelemesi', 'en'), 'memory review')
  assert.equal(sb.verbLabel('git commit', 'en'), 'git commit', 'git <sub> stays as is')
  assert.equal(sb.verbLabel('araç: mcp_foo', 'en'), 'tool: mcp_foo')
  assert.equal(sb.verbLabel('araç: mcp_foo', 'tr'), 'araç: mcp_foo')
  assert.equal(sb.verbLabel('something new', 'en'), 'something new', 'unknown verbs stay verbatim')
  assert.equal(sb.itemText('arama: TODO', 'en'), 'search: TODO')
  assert.equal(sb.itemText('pano: onay-bekliyor', 'en'), 'board: awaiting approval')
  assert.equal(sb.itemText('pano: onay-bekliyor', 'tr'), 'pano: onay bekliyor')
  assert.equal(sb.itemText('düşündü', 'en'), 'thought')
  assert.equal(sb.itemText('store.py', 'en'), 'store.py', 'file names are user data')
  const rule = "risk yüksek: oturum 'incelemede' aşamasını atlayamaz"
  assert.equal(sb.backendText(rule, 'en'), "high risk: the session cannot skip the 'In review' stage")
  assert.equal(sb.backendText(rule, 'tr'), rule)
  assert.equal(sb.backendText(sb.backendText(rule, 'en'), 'tr'), rule, 'an English message maps back to Turkish')
  assert.equal(sb.backendText('kriter yeniden yazılmalı', 'en'), 'acceptance criteria must be rewritten')
  assert.equal(sb.backendText('bilinmeyen aşama: x', 'en'), 'unknown stage: x')
  assert.equal(sb.backendText('risk için geçersiz değer: big (geçerli: dusuk, orta, yuksek)', 'en'),
    'invalid value for risk: big (valid: dusuk, orta, yuksek)')
  assert.equal(sb.backendText('a note the user typed', 'en'), 'a note the user typed')
  const tip = sb.tooltipLines(card({ needs_rewrite: true, note: 'kriter yeniden yazılmalı' }), 'short', 'en').join('\n')
  assert.ok(tip.includes('⚠ acceptance criteria must be rewritten'), tip)
})

// ASCII-only user data so the English render can be checked for Turkish leftovers.
const ASCII = {
  rows: [
    { id: 'tip1', _lineage_root_id: 'r1', title: 'Badge work' }, { id: 'r2', title: 'Research' },
    { id: 'r3', title: 'Old note' }, { id: 'r4', title: 'Review A' }, { id: 'r5', title: 'Review B' },
    { id: 'r6', title: 'Review C' }, { id: 'r7', title: 'Review D' }
  ],
  cards: {
    r1: busy({ groups: GROUPS, manual_override: true, note: null }),
    r2: card({ session_id: 'r2', stage: 'incelemede', substate: 'yazildi-incelenmedi', work_type: 'arastirma', risk: 'dusuk',
      activity: { kind: 'board', verb: 'pano güncelliyor', target: 'yazildi-incelenmedi', active: false, at: 900 } }),
    r4: card({ session_id: 'r4', stage: 'incelemede', substate: 'yazildi-incelenmedi', needs_rewrite: true, note: 'kriter yeniden yazılmalı' }),
    r5: card({ session_id: 'r5', stage: 'incelemede', substate: 'bilgi-bekliyor', risk: 'yuksek', verification: 'goz' }),
    r6: card({ session_id: 'r6', stage: 'incelemede', substate: 'duzeltme-istendi', work_type: 'tasarim' }),
    r7: card({ session_id: 'r7', stage: 'yapay-zekada', substate: 'okundu-yazilmadi', stale: true, classified: false, delegation: null })
  },
  meta: { tip1: { project: 'VaxOnVaxOff' }, r2: { project: 'notes' } },
  archived: [],
  subagents: { r1: Array.from({ length: 7 }, (_, i) => sub({ child_session_id: `c${i}`, goal: `Task ${i}`, status: i < 2 ? 'running' : 'completed' })) },
  now: 1000,
  idsByRoot: { r1: ['tip1', 'r1'], r2: ['r2'] }
}
const withLanguage = (data, language, extra = {}) => ({
  ...data, settings: { wip_limit_review: 3, stale_minutes: 15, default_grouping: 'work_type', badge_text: 'long', language, ...extra }
})

test('English: Kanban page, row badge, badge panel, card menu and filters have no Turkish leftovers', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(BOARD_KEY, withLanguage(ASCII, 'en'))
  const page = renderToString(routes(ctx).render())
  for (const text of ['Kanban', 'Idea', 'Defined', 'With AI', 'In review', 'Fixing', 'Done', '4/3', 'Waiting on me',
    'Filters', 'Group by', 'Hide unclassified', 'Archived', 'Search…', '7/7 sessions', 'round 1', '2 min',
    'writing tests: test_api.py', 'This turn: 2 files', 'Subagents 5/7', '+2 more', 'read 15+ min, nothing written',
    'acceptance criteria must be rewritten', 'code · ', 'research · ', 'design · ', 'AI-assisted', 'high',
    'last: updating board: written, not reviewed', 'Work type', 'None', 'Project', 'WIP limit 3 exceeded']) {
    assert.ok(page.includes(text), `missing on English page: ${text}`)
  }
  assert.deepEqual(residue(page), [])
  const badge = rowBadge(ctx, 'r1')
  assert.ok(badge.includes('writing tests: test_api.py · 2/4') && badge.includes('2 subagents running'), badge)
  assert.deepEqual(residue(badge), [])
  assert.deepEqual(residue(rowBadge(ctx, 'r7')), [])

  const subs = [sub(), sub({ child_session_id: 'c2', status: 'running' })]
  const timeline = [
    { at: 1100, group: 'Sınama', text: 'test_api.py', ms: 30, ok: true },
    { at: 1095, group: 'Düşünme', text: 'düşündü', ms: 1800, ok: null },
    { at: 1093, group: 'Hafıza', text: 'hafıza incelemesi', ms: 26100, ok: null },
    { at: 1092, group: 'Okuma', text: 'arama: TODO', ms: 10, ok: true },
    { at: 1091, group: 'Plan', text: 'pano: onay-bekliyor', ms: 5, ok: true },
    { at: 1090, group: 'Çalıştırma', text: 'araç: mcp_x', ms: 5, ok: true }
  ]
  const tipCard = ASCII.cards.r1
  for (const groups of [GROUPS, { ...GROUPS, timeline }]) {
    const tip = renderToString(jsx(sb.TipBody, { card: { ...tipCard, groups }, subagents: subs, lang: 'en' }))
    for (const text of ['Stage: With AI · writing', 'Labels: AI-assisted / medium / test / code', 'Rounds: 1 · in state 2 min',
      'Set manually', 'Now: writing tests: test_api.py', 'Plan 2/4 · Desktop list', 'Recent actions · 41 actions · 33 min',
      'test · 18/21', 'agent · 1/2 ⟳1']) {
      assert.ok(tip.includes(text), `missing in English tooltip: ${text}`)
    }
    if (groups.timeline) {
      for (const text of ['Specs', 'Thinking', 'thought', 'Memory', 'memory review', 'search: TODO', 'board: awaiting approval', 'tool: mcp_x', 'Run']) {
        assert.ok(tip.includes(text), `missing in English timeline: ${text}`)
      }
    } else {
      for (const text of ['Code 2', 'Thinking 3', '52 s', 'thought', '+2 more groups (Git 4 · Image 1)']) {
        assert.ok(tip.includes(text), `missing in English groups: ${text}`)
      }
    }
    assert.deepEqual(residue(tip), [])
  }
  assert.deepEqual(residue(renderToString(jsx(sb.TipBody, { card: null, lang: 'en' }))), [])

  const menu = renderToString(jsx(sb.CardMenu, { sessionId: 'r1', card: card(), lang: 'en' }))
  for (const text of ['With AI · round 1', 'Stage', 'Substate', 'In review', 'written, not reviewed', 'awaiting access']) {
    assert.ok(menu.includes(text), `missing in English menu: ${text}`)
  }
  assert.deepEqual(residue(menu), [])
  assert.deepEqual(residue(renderToString(jsx(sb.CardMenu, { sessionId: 'r1', card: null, lang: 'en' }))), [])

  const filters = renderToString(jsx(sb.FilterPanel, { filters: { substates: [], labels: {} }, setFilters: () => {}, lang: 'en' }))
  for (const text of ['Delegation', 'Verification', 'Work type', 'AI does, I approve', 'by eye', 'Clear filters']) {
    assert.ok(filters.includes(text), `missing in English filters: ${text}`)
  }
  assert.deepEqual(residue(filters), [])
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('Turkish: the same ASCII fixture renders Turkish chrome', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(BOARD_KEY, withLanguage(ASCII, 'tr'))
  const page = renderToString(routes(ctx).render())
  for (const text of ['Tanımlı', 'Yapay zekâda', 'İncelemede', 'Düzeltmede', 'Beni bekleyenler', 'Sınıflandırılmamışları gizle',
    'Arşivlenenler', 'Ara…', '7/7 oturum', 'tur 1', 'test yazıyor: test_api.py', 'Bu tur: 2 dosya', 'Alt ajanlar 5/7',
    'kriter yeniden yazılmalı', 'araştırma · ', 'tasarım · ', 'yüksek', 'İş türü', 'WIP limiti 3 aşıldı']) {
    assert.ok(page.includes(text), `missing on Turkish page: ${text}`)
  }
  assert.ok(residue(page).length > 0)
  const tip = renderToString(jsx(sb.TipBody, { card: ASCII.cards.r1, subagents: [], lang: 'tr' }))
  for (const text of ['Aşama: Yapay zekâda · yazılıyor', 'Elle ayarlandı', 'Şu an: test yazıyor', 'Son işlemler', 'Düşünme 3']) {
    assert.ok(tip.includes(text), `missing in Turkish tooltip: ${text}`)
  }
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('auto language follows the app locale (useI18n) for pages and stand-alone components', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  try {
    for (const [locale, want, absent] of [['tr-TR', 'Beni bekleyenler', 'Waiting on me'], ['en-US', 'Waiting on me', 'Beni bekleyenler']]) {
      mock.setLocale(locale)
      mock.queryClient.setQueryData(BOARD_KEY, withLanguage(ASCII, 'auto'))
      const page = renderToString(routes(ctx).render())
      assert.ok(page.includes(want) && !page.includes(absent), `${locale}: ${want}`)
      mock.queryClient.setQueryData(BOARD_KEY, withLanguage(ASCII, undefined))
      assert.ok(renderToString(routes(ctx).render()).includes(want), `${locale}: missing setting means auto`)
    }
    mock.setLocale('tr')
    assert.ok(renderToString(jsx(sb.CardMenu, { sessionId: 'r1', card: card() })).includes('Alt durum'))
    mock.setLocale('en')
    assert.ok(renderToString(jsx(sb.CardMenu, { sessionId: 'r1', card: card() })).includes('Substate'))
    // the manual setting wins over the app locale
    mock.setLocale('tr-TR')
    mock.queryClient.setQueryData(BOARD_KEY, withLanguage(ASCII, 'en'))
    assert.ok(renderToString(routes(ctx).render()).includes('Waiting on me'))
  } finally {
    mock.setLocale('en-US')
    mock.queryClient.setQueryData(BOARD_KEY, DATA)
  }
})

const SETTINGS = {
  wip_limit_review: 3, stale_minutes: 15, read_tools: ['read_file', 'search_files'], write_tools: ['patch', 'write_file'],
  test_patterns: ['pytest', 'node --test'], default_grouping: 'none', badge_text: 'short', badge_activity: true
}

test('settings page: every field translated, language control bound to settings.language', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const page = ctx.pages[0]
  try {
    mock.queryClient.setQueryData(SETTINGS_KEY, { settings: { ...SETTINGS, language: 'en' } })
    const en = renderToString(page.render())
    for (const text of ['Language / Dil', 'Auto', 'English', 'WIP limit for In review', 'Staleness threshold (minutes)',
      'Read tools', 'Write tools', 'Test / verification command patterns', 'Default grouping', 'Work type', 'Badge text',
      'Short', 'Long', 'Live activity on the badge', 'On', 'Off', 'Save', 'One tool name per line.', 'read_file']) {
      assert.ok(en.includes(text), `missing on English settings page: ${text}`)
    }
    assert.ok(en.includes('data-value="en"'), 'language control shows the saved value')
    assert.deepEqual(residue(en, ['Türkçe']), [], 'only the "Türkçe" endonym may keep Turkish letters')

    mock.queryClient.setQueryData(SETTINGS_KEY, { settings: { ...SETTINGS, language: 'tr' } })
    const tr = renderToString(page.render())
    for (const text of ['Language / Dil', 'Otomatik', 'Türkçe', 'English', 'İncelemede WIP limiti', 'Okuma araçları',
      'Varsayılan gruplama', 'İş türü', 'Rozet metni', 'Kısa', 'Uzun', 'Rozette anlık iş', 'Açık', 'Kapalı', 'Kaydet']) {
      assert.ok(tr.includes(text), `missing on Turkish settings page: ${text}`)
    }
    assert.ok(tr.includes('data-value="tr"'))

    mock.setLocale('tr-TR')
    mock.queryClient.setQueryData(SETTINGS_KEY, { settings: SETTINGS })
    const auto = renderToString(page.render())
    assert.ok(auto.includes('data-value="auto"') && auto.includes('Kaydet'), 'older backend without the setting: auto')
    mock.setLocale('en-US')
    assert.ok(renderToString(page.render()).includes('>Save<'))

    mock.queryClient.removeQueries({ queryKey: SETTINGS_KEY })
    assert.ok(renderToString(page.render()).includes('Loading…'))
  } finally {
    mock.setLocale('en-US')
  }
})

test('settings payload: language is sent as auto|tr|en with the other fields', () => {
  const draft = { ...SETTINGS, read_tools: 'read_file\nsearch_files', write_tools: 'patch, write_file', test_patterns: 'pytest\n node --test \n', wip_limit_review: '4' }
  assert.deepEqual(sb.settingsPayload({ ...draft, language: 'en' }), {
    wip_limit_review: 4, stale_minutes: 15, read_tools: ['read_file', 'search_files'], write_tools: ['patch', 'write_file'],
    test_patterns: ['pytest', 'node --test'], default_grouping: 'none', badge_text: 'short', badge_activity: true, language: 'en'
  })
  assert.equal(sb.settingsPayload({ ...draft, language: 'tr' }).language, 'tr')
  assert.equal(sb.settingsPayload({ ...draft, language: 'auto' }).language, 'auto')
  assert.equal(sb.settingsPayload(draft).language, 'auto')
  assert.equal(sb.settingsPayload({ ...draft, language: 'de' }).language, 'auto')
})

// ── review fixes ─────────────────────────────────────────────────────────────────────────────
test('subagent line translates the stored verb of a running subagent', () => {
  const row = sub({ status: 'running', last_tool: 'düşünüyor', ended_at: null, duration_ms: null })
  assert.equal(sb.subagentLine(row, 160, 'en'), '⟳ Write the tests · thinking')
  assert.equal(sb.subagentLine(row, 160, 'tr'), '⟳ Write the tests · düşünüyor')
  assert.equal(sb.subagentLine(sub({ status: 'running', last_tool: 'test yazıyor: t.py' }), 160, 'en'), '⟳ Write the tests · writing tests: t.py')
})

test('settings errors from old (Turkish) and new (English) backends are shown in the UI language', () => {
  const cases = [
    ['bilinmeyen ayar: language', 'unknown setting: language'],
    ['wip_limit_review pozitif bir sayı olmalı', 'wip_limit_review must be a positive number'],
    ['badge_activity true/false olmalı', 'badge_activity must be true/false'],
    ['read_tools bir metin listesi olmalı', 'read_tools must be a list of strings'],
    ['language şunlardan biri olmalı: auto, tr, en', 'language must be one of: auto, tr, en']
  ]
  for (const [tr, en] of cases) {
    assert.equal(sb.backendText(en, 'tr'), tr)
    assert.equal(sb.backendText(tr, 'en'), en)
  }
})

test('settings payload sends language only when the backend knows the setting (old gateway)', () => {
  const draft = { ...SETTINGS, read_tools: '', write_tools: '', test_patterns: '', language: 'en' }
  assert.equal('language' in sb.settingsPayload(draft, { badge_text: 'short' }), false)
  assert.equal(sb.settingsPayload(draft, { language: 'auto' }).language, 'en')
})

test('host without useI18n falls back to navigator / English without throwing', () => {
  assert.equal(sb.resolveLang('auto', undefined), 'en')
  assert.equal(sb.resolveLang('auto', ''), 'en')
  assert.equal(sb.resolveLang('tr', undefined), 'tr')
})
