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
    register: c => { reg.push(c); return () => { const i = reg.indexOf(c); if (i >= 0) reg.splice(i, 1) } },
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
  session_id: 'r1', stage: 'with-ai', substate: 'writing', delegation: 'ai-assisted', risk: 'medium',
  verification: 'test', work_type: 'code', rounds: 1, classified: true, stale: false, time_in_state: 125,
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
    r2: card({ session_id: 'r2', stage: 'in-review', substate: 'written-not-reviewed', work_type: 'research', risk: 'low' }),
    r4: card({ session_id: 'r4', stage: 'in-review', substate: 'written-not-reviewed' }),
    r5: card({ session_id: 'r5', stage: 'in-review', substate: 'awaiting-info' }),
    r6: card({ session_id: 'r6', stage: 'in-review', substate: 'changes-requested' }),
    r7: card({ session_id: 'r7', stage: 'with-ai', substate: 'read-not-written', stale: true, classified: false, delegation: null })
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
  assert.equal(sb.substateText(card({ substate: 'written-not-tested' }), 'long', 'tr'), 'yazıldı, test edilmedi')
  assert.equal(sb.substateText(card({ stage: 'defined', substate: null }), 'short', 'tr'), 'tanımlı')
  assert.equal(sb.substateText(null, 'short', 'tr'), 'sınıflandırılmamış')
  assert.equal(sb.substateText(card(), 'short', 'en'), 'writing')
  assert.equal(sb.substateText(card({ substate: 'written-not-tested' }), 'long', 'en'), 'written, not tested')
  assert.equal(sb.substateText(card({ stage: 'defined', substate: null }), 'short', 'en'), 'defined')
  assert.equal(sb.substateText(null, 'short', 'en'), 'unclassified')
})

test('color tone: waiting draws attention, unclassified is faint', () => {
  assert.deepEqual(sb.chipTone(card({ substate: 'awaiting-approval' })), { varName: '--ui-yellow', color: 'var(--ui-yellow)', faint: false, attention: true })
  assert.equal(sb.chipTone(card({ substate: 'awaiting-access' })).varName, '--ui-red')
  assert.equal(sb.chipTone(card({ classified: false })).faint, true)
  assert.equal(sb.chipTone(card({ stage: 'done', substate: 'approved' })).varName, '--ui-green')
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
  const e = new Error('Error invoking remote method \'hermes:api\': Error: 409: {"detail":"high risk: the session cannot skip the \'in-review\' stage"}')
  assert.equal(sb.extractError(e), "high risk: the session cannot skip the 'in-review' stage")
  assert.equal(sb.extractError(new Error('boom')), 'boom')
  assert.equal(sb.extractError('', 'tr'), 'bilinmeyen hata')
  assert.equal(sb.extractError('', 'en'), 'unknown error')
})

test('items: lineage root, open by tip id, archive only on request', () => {
  const items = sb.buildItems(DATA)
  const first = items.find(i => i.id === 'r1')
  assert.equal(first.openId, 'tip1')
  assert.equal(first.card.substate, 'writing')
  assert.equal(first.meta.project, 'VaxOnVaxOff')
  assert.equal(items.find(i => i.id === 'r3').card, null)
  assert.equal(items.some(i => i.archived), false)
  assert.equal(sb.buildItems(DATA, { showArchived: true }).filter(i => i.archived).length, 1)
})

test('filters: waiting on me, substate, label, text, unclassified', () => {
  const items = sb.buildItems(DATA)
  assert.deepEqual(sb.filterItems(items, { waitingOnMe: true }).map(i => i.id).sort(), ['r2', 'r4', 'r5'])
  assert.deepEqual(sb.filterItems(items, { substates: ['changes-requested'] }).map(i => i.id), ['r6'])
  assert.deepEqual(sb.filterItems(items, { labels: { work_type: ['research'] } }).map(i => i.id), ['r2'])
  assert.deepEqual(sb.filterItems(items, { text: 'ROZET' }).map(i => i.id), ['r1'])
  assert.equal(sb.filterItems(items, { hideUnclassified: true }).some(i => i.id === 'r3' || i.id === 'r7'), false)
})

test('lanes: work type order, project, none', () => {
  const items = sb.buildItems(DATA)
  assert.deepEqual(sb.groupItems(items, 'none').map(l => l.key), ['*'])
  const byType = sb.groupItems(items, 'work_type', 'tr')
  assert.deepEqual(byType.map(l => l.key), ['code', 'research', ''])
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

// ── row topic (leading slot) ───────────────────────────────────────────────────────────────────
const rowTopic = (ctx, sessionId) => renderToString(ctx.reg.find(c => c.area === 'sessionRow.leading').data.render({ sessionId }))

test('row topic: a short tag at the row head, the purpose in its tooltip; nothing without a topic', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const withTopic = { ...DATA, cards: { ...DATA.cards, r1: card({ topic: 'Paywall', purpose: 'Ücretli haberleri yasal özetlemek' }) } }
  mock.queryClient.setQueryData(BOARD_KEY, withTopic)
  const html = rowTopic(ctx, 'r1')
  assert.ok(html.includes('Paywall'), html)
  assert.ok(html.includes('data-sb-topic'), html)
  assert.ok(html.includes('Ücretli haberleri yasal özetlemek'), 'purpose in the tooltip')
  assert.equal(rowTopic(ctx, 'r2'), '', 'no topic → no tag')
  // A full 16-char topic is never clipped by the tag itself (no max-width / ellipsis on the tag).
  mock.queryClient.setQueryData(BOARD_KEY, { ...DATA, cards: { ...DATA.cards, r1: card({ topic: 'Bülten kaynakları' }) } })
  const full = rowTopic(ctx, 'r1')
  assert.ok(full.includes('>Bülten kaynakları<'), full)
  assert.ok(!/max-width|text-overflow/.test(full), 'tag is not truncated')
  assert.equal(rowTopic(ctx, 'r3'), '', 'no card → no tag')
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('tooltip starts with the purpose when the card has one', () => {
  const lines = sb.tooltipLines(card({ purpose: 'Telefonda denemek' }), 'short', 'tr')
  assert.ok(lines[0].includes('Telefonda denemek'), lines[0])
  assert.ok(!sb.tooltipLines(card(), 'short', 'tr')[0].includes('undefined'))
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
  substate: 'writing', plan: PLAN,
  activity: { kind: 'edit', verb: 'writing tests', target: 'test_api.py', active: true, at: 990 },
  turn: { file_count: 2, tool_count: 3, last_test: { passed: 5, total: 5, ok: true }, started_at: 820, ended_at: null },
  log: [{ at: 900, kind: 'read', verb: 'reading', target: 'store.py', result: null },
    { at: 990, kind: 'edit', verb: 'writing tests', target: 'test_api.py', result: null }],
  ...over
})

test('live activity text: short/long, plan counter, precedence and setting', () => {
  assert.equal(sb.activityText(busy(), 'short', {}, 'tr'), 'test yazıyor · 2/4')
  assert.equal(sb.activityText(busy(), 'long', {}, 'tr'), 'test yazıyor: test_api.py · 2/4')
  assert.equal(sb.activityText(busy(), 'long', {}, 'en'), 'writing tests: test_api.py · 2/4')
  assert.equal(sb.activityText(busy({ plan: null }), 'short', {}, 'tr'), 'test yazıyor')
  assert.equal(sb.activityText(busy({ substate: 'awaiting-info' }), 'short', {}), null)
  // while the model works the live activity shows whatever the card state (idea/locked/review); only waits win
  assert.equal(sb.activityText(busy({ substate: 'written-not-reviewed' }), 'short', {}, 'tr'), 'test yazıyor · 2/4')
  assert.equal(sb.activityText(busy({ stage: 'idea', substate: null, plan: null,
    activity: { kind: 'think', verb: 'thinking', target: '', active: true } }), 'short', {}, 'tr'), 'düşünüyor')
  assert.equal(sb.activityText(busy({ substate: 'awaiting-approval' }), 'short', {}), null)
  assert.equal(sb.activityText(busy({ substate: 'awaiting-access' }), 'short', {}), null)
  assert.equal(sb.activityText(busy({ activity: { ...busy().activity, active: false } }), 'short', {}), null)
  assert.equal(sb.activityText(busy(), 'short', { badge_activity: false }), null)
  const run = busy({ activity: { kind: 'test', verb: 'running tests', target: 'python -m unittest', active: true,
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
  const idle = { ...data, cards: { ...data.cards, r1: busy({ substate: 'written-not-reviewed', activity: { ...busy().activity, active: false, at: 700 } }) } }
  mock.queryClient.setQueryData(BOARD_KEY, idle)
  const html2 = renderToString(routes(ctx).render())
  assert.ok(html2.includes('son: test yazıyor: test_api.py · 5 dk önce'), 'no idle activity line')
  mock.queryClient.setQueryData(BOARD_KEY, { ...idle, settings: { ...idle.settings, language: 'en' } })
  const html3 = renderToString(routes(ctx).render())
  assert.ok(html3.includes('last: writing tests: test_api.py · 5 min ago'), 'no idle activity line (en)')
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('thinking / replying on the badge', () => {
  const think = busy({ substate: 'reading', activity: { kind: 'think', verb: 'thinking', target: '', active: true, at: 1 } })
  assert.equal(sb.activityText(think, 'long', {}, 'tr'), 'düşünüyor · 2/4')
  assert.equal(sb.activityText(think, 'long', {}, 'en'), 'thinking · 2/4')
  const reply = busy({ substate: 'read-not-written', plan: null, activity: { kind: 'reply', verb: 'replying', target: '', active: true } })
  assert.equal(sb.activityText(reply, 'short', {}, 'tr'), 'yanıt yazıyor')
  assert.equal(sb.activityText(reply, 'short', {}, 'en'), 'replying')
})

test('the plan counter also shows on the substate badge (incele · 2/4)', () => {
  const idle = over => busy({ substate: 'written-not-reviewed', activity: { ...busy().activity, active: false }, ...over })
  assert.equal(sb.badgeText(idle(), 'short', {}, 'tr'), 'incele · 2/4')
  assert.equal(sb.badgeText(idle(), 'short', {}, 'en'), 'review · 2/4')
  assert.equal(sb.badgeText(busy({ substate: 'awaiting-info' }), 'short', {}, 'tr'), 'bilgi? · 2/4')
  assert.equal(sb.badgeText(busy(), 'short', {}, 'tr'), 'test yazıyor · 2/4')  // live activity: counter once
  assert.equal(sb.badgeText(idle({ plan: null }), 'short', {}, 'tr'), 'incele')
  assert.equal(sb.badgeText(card({ classified: false }), 'short', {}, 'tr'), 'sınıflandırılmamış')
  assert.equal(sb.badgeText(card({ classified: false }), 'short', {}, 'en'), 'unclassified')
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(BOARD_KEY, { ...DATA, cards: { ...DATA.cards, r1: idle({ stage: 'in-review' }) } })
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
  for (const n of names) assert.match(n, /^[a-z]+$/, 'group ids are lowercase English')
  assert.equal(sb.groupColor('Yok'), sb.GROUP_COLOR.other)
  assert.equal(sb.groupColor('toString'), sb.GROUP_COLOR.other)
})

test('group labels: every stored group id has a distinct one-word label in both languages', () => {
  const ids = Object.keys(sb.GROUP_COLOR)
  const en = ids.map(id => sb.groupLabel(id, 'en'))
  assert.equal(new Set(en).size, 17)
  for (const label of en) assert.match(label, /^[A-Za-z]+$/)
  assert.equal(new Set(ids.map(id => sb.groupLabel(id, 'tr'))).size, 17)
  assert.equal(sb.groupLabel('specs', 'en'), 'Specs')
  assert.equal(sb.groupLabel('specs', 'tr'), 'Sınama')
  assert.equal(sb.groupLabel('thinking', 'en'), 'Thinking')
  assert.equal(sb.groupLabel('thinking', 'tr'), 'Düşünme')
  assert.equal(sb.groupLabel('run', 'tr'), 'Çalıştırma')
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
  assert.equal(sb.groupStat({ group: 'code', added: 40, removed: 12, failed: 1, ms: 300 }), '+40 −12 · ✗1')
  assert.equal(sb.groupStat({ group: 'thinking', added: 0, removed: 0, failed: 0, ms: 52000 }, 'tr'), '52 sn')
  assert.equal(sb.groupStat({ group: 'thinking', added: 0, removed: 0, failed: 0, ms: 52000 }, 'en'), '52 s')
  assert.equal(sb.groupStat({ group: 'read', added: 0, removed: 0, failed: 0, ms: 10 }), '')
})

test('test and agent pills', () => {
  assert.deepEqual(sb.testPill({ passed: 21, total: 21, ok: true, ms: 200 }), { text: 'test · 21/21', color: sb.GROUP_COLOR.test })
  assert.deepEqual(sb.testPill({ passed: 18, total: 21, ok: false, ms: 4100 }), { text: 'test · 18/21', color: sb.FAIL_COLOR })
  assert.equal(sb.testPill({ passed: null, total: null, ok: null, ms: null }).text, 'test · …')
  assert.equal(sb.testPill({ passed: null, total: null, ok: true, ms: 1200 }).text, 'test · ✓')
  const subs = [sub(), sub({ child_session_id: 'c2', status: 'running' }), sub({ child_session_id: 'c3', status: 'running' })]
  assert.deepEqual(sb.agentPill(subs, 'tr'), { text: 'ajan · 1/3 ⟳2', color: sb.GROUP_COLOR.agent })
  assert.deepEqual(sb.agentPill(subs, 'en'), { text: 'agent · 1/3 ⟳2', color: sb.GROUP_COLOR.agent })
  assert.deepEqual(sb.agentPill([...subs, sub({ child_session_id: 'c4', status: 'failed' })], 'tr'),
    { text: 'ajan · 1/4 ⟳2 ✗1', color: sb.FAIL_COLOR })
  assert.equal(sb.agentPill([]), null)
})

test('badge color: group of the live activity; waiting and failure win; stage when live activity is off', () => {
  const live = g => busy({ activity: { kind: 'edit', verb: 'writing code', target: 'a.py', active: true, group: g } })
  assert.equal(sb.chipTone(live('code'), {}).color, sb.GROUP_COLOR.code)
  assert.equal(sb.chipTone(live('thinking'), {}).color, sb.GROUP_COLOR.thinking)
  assert.equal(sb.chipTone(live('code'), { badge_activity: false }).color, 'var(--ui-blue)')
  assert.equal(sb.chipTone(busy({ substate: 'awaiting-approval', activity: live('code').activity }), {}).color, 'var(--ui-yellow)')
  const failing = busy({ activity: { kind: 'test', verb: 'running tests', active: true, group: 'test', result: { passed: 1, total: 2, ok: false } } })
  assert.equal(sb.chipTone(failing, {}).color, sb.FAIL_COLOR)
  assert.equal(sb.chipTone(busy({ activity: { kind: 'edit', verb: 'writing code', active: true } }), {}).color, 'var(--ui-blue)')
})

const GROUPS = {
  total: 41, span: 1980, failed: 2, tests_more: 0,
  tests: [{ at: 1000, target: 'pytest', passed: 18, total: 21, ok: false, ms: 4100 }],
  groups: [
    { group: 'code', count: 2, failed: 1, added: 12, removed: 9, ms: 70, at: 1100,
      items: [{ at: 1100, text: 'b.py', ms: 30, ok: false, added: null, removed: null, result: null },
        { at: 1090, text: 'a.py', ms: 40, ok: true, added: 12, removed: 9, result: null }] },
    { group: 'thinking', count: 3, failed: 0, added: 0, removed: 0, ms: 52000, at: 1080,
      items: [{ at: 1080, text: 'thought', ms: 18000, ok: null }] }
  ],
  hidden: [{ group: 'git', count: 4 }, { group: 'image', count: 1 }]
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
  const live = busy({ activity: { kind: 'edit', verb: 'writing code', target: 'a.py', active: true, group: 'code' } })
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
    { at: 1100, group: 'code', text: 'b.py', ms: 30, ok: false },
    { at: 1090, group: 'thinking', text: 'Checking the badge order.', ms: 18000, ok: null },
    { at: 1080, group: 'code', text: 'a.py', ms: 40, ok: true, added: 12, removed: 9 }
  ]
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups: { ...GROUPS, timeline } }), subagents: [], lang: 'tr' }))
  const pos = ['b.py', 'Checking the badge order.', 'a.py'].map(s => html.indexOf(s))
  assert.ok(pos.every(p => p >= 0) && pos[0] < pos[1] && pos[1] < pos[2], html)
  assert.ok(!html.includes('Kod 2') && !html.includes('Düşünme 3'), 'no group headers')
  for (const text of ['Kod', 'Düşünme', '+12 −9', 'test · 18/21', '41 işlem']) assert.ok(html.includes(text), text)
  assert.ok(html.includes('-webkit-line-clamp:2'), 'thinking summary on 2 lines')
})

test('the thinking summary shows in the tooltip', () => {
  const groups = { ...GROUPS, groups: [{ group: 'thinking', count: 1, failed: 0, added: 0, removed: 0, ms: 3100, at: 1,
    items: [{ at: 1000, text: 'Checking whether the tooltip can stay open.', ms: 3100, ok: null }] }] }
  const html = renderToString(jsx(sb.TipBody, { card: busy({ groups }), subagents: [], lang: 'tr' }))
  assert.ok(html.includes('Checking whether the tooltip can stay open.'), html)
})

test('the thinking summary is not cut to one line (wraps to at most 2 lines)', () => {
  const groups = { ...GROUPS, groups: [{ group: 'thinking', count: 1, failed: 0, added: 0, removed: 0, ms: 3100, at: 1,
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
  assert.equal(sb.t('tr', 'stage.in-review'), 'İncelemede')
  assert.equal(sb.t('de', 'loading'), 'Loading…', 'unknown language falls back to English')
  assert.equal(sb.t('en', 'no.such.key'), 'no.such.key')
  assert.equal(sb.t('en', 'sessions', { shown: 1 }), '1/{total} sessions', 'a missing variable keeps the placeholder')
})

test('resolveLang table: override > system language > app locale > en', () => {
  const rows = [
    // [pref, system_language, app locale, want]
    ['tr', 'en', 'en-US', 'tr'], ['en', 'tr', 'tr-TR', 'en'], ['tr', undefined, undefined, 'tr'],
    ['auto', 'tr', 'en-US', 'tr'], ['auto', 'en', 'tr-TR', 'en'], [undefined, 'tr', 'en-US', 'tr'], ['fr', 'en', 'tr', 'en'],
    // old backend without system_language → app locale
    ['auto', undefined, 'tr', 'tr'], ['auto', null, 'tr-TR', 'tr'], ['auto', '', 'TR', 'tr'], ['auto', undefined, 'en-US', 'en'],
    ['auto', undefined, 'de', 'en'], [undefined, undefined, 'tr-TR', 'tr'], [null, undefined, 'zh', 'en'],
    // nothing known → en
    ['auto', undefined, undefined, 'en'], [undefined, undefined, '', 'en'], ['auto', 'TR-tr', undefined, 'tr']
  ]
  for (const [pref, system, app, want] of rows) assert.equal(sb.resolveLang(pref, system, app), want, `${pref} + ${system} + ${app}`)
})

test('identifier labels: English stored verbs, item texts and backend messages', () => {
  assert.equal(sb.verbLabel('viewing image', 'en'), 'viewing image')
  assert.equal(sb.verbLabel('viewing image', 'tr'), 'görsel inceliyor')
  assert.equal(sb.verbLabel('memory review', 'tr'), 'hafıza incelemesi')
  assert.equal(sb.verbLabel('git commit', 'en'), 'git commit', 'git <sub> stays as is')
  assert.equal(sb.verbLabel('git commit', 'tr'), 'git commit', 'git <sub> stays as is')
  assert.equal(sb.verbLabel('tool: mcp_foo', 'en'), 'tool: mcp_foo')
  assert.equal(sb.verbLabel('tool: mcp_foo', 'tr'), 'araç: mcp_foo')
  assert.equal(sb.verbLabel('something new', 'tr'), 'something new', 'unknown verbs stay verbatim')
  assert.equal(sb.itemText('search: TODO', 'en'), 'search: TODO')
  assert.equal(sb.itemText('search: TODO', 'tr'), 'arama: TODO')
  assert.equal(sb.itemText('board: awaiting-approval', 'en'), 'board: awaiting approval')
  assert.equal(sb.itemText('board: awaiting-approval', 'tr'), 'pano: onay bekliyor')
  assert.equal(sb.itemText('thought', 'en'), 'thought')
  assert.equal(sb.itemText('thought', 'tr'), 'düşündü')
  assert.equal(sb.itemText('store.py', 'tr'), 'store.py', 'file names are user data')
  const rule = "high risk: the session cannot skip the 'in-review' stage"
  const old = "risk yüksek: oturum 'incelemede' aşamasını atlayamaz"
  const ruleEn = "high risk: the session cannot skip the 'In review' stage"  // column name, not the raw id
  assert.equal(sb.backendText(rule, 'en'), ruleEn, 'canonical English is shown with the column name')
  assert.equal(sb.backendText(rule, 'tr'), "risk yüksek: oturum 'İncelemede' aşamasını atlayamaz")
  assert.equal(sb.backendText(old, 'en'), ruleEn, 'an old backend message maps to the same English display')
  assert.equal(sb.backendText(old, 'tr'), sb.backendText(rule, 'tr'))
  assert.equal(sb.backendText(sb.backendText(rule, 'tr'), 'en'), ruleEn, 'the Turkish rendering maps back to English')
  assert.equal(sb.backendText(ruleEn, 'tr'), sb.backendText(rule, 'tr'), 'the English rendering maps to Turkish')
  const done = "'done' needs user approval (an automatic move needs low risk + test verification + passing tests)"
  assert.equal(sb.backendText(done, 'en'),
    "'Done' needs user approval (an automatic move needs low risk + test verification + passing tests)")
  assert.ok(sb.backendText(done, 'tr').startsWith("'Bitti' yalnızca kullanıcı onayıyla olur"))
  const deleg = "delegation 'autonomous' is not allowed while risk is 'high'"
  const delegEn = "delegation 'Autonomous' is not allowed while risk is 'High'"
  assert.equal(sb.backendText(deleg, 'en'), delegEn, 'label names, not raw ids')
  assert.equal(sb.backendText(deleg, 'tr'), "risk yüksekken delegasyon 'otonom' seçilemez")
  assert.equal(sb.backendText("risk yüksekken delegasyon 'otonom' seçilemez", 'en'), delegEn)
  for (const raw of [rule, done, deleg]) {
    assert.doesNotMatch(sb.backendText(raw, 'en'), /'(in-review|done|autonomous|high)'/, 'no raw ids in English')
  }
  assert.equal(sb.backendText('acceptance criteria must be rewritten', 'tr'), 'kriter yeniden yazılmalı')
  assert.equal(sb.backendText('kriter yeniden yazılmalı', 'en'), 'acceptance criteria must be rewritten')
  assert.equal(sb.backendText('unknown stage: x', 'tr'), 'bilinmeyen aşama: x')
  assert.equal(sb.backendText('bilinmeyen aşama: x', 'en'), 'unknown stage: x')
  assert.equal(sb.backendText('invalid value for risk: big (valid: low, medium, high)', 'tr'),
    'risk için geçersiz değer: big (geçerli: low, medium, high)')
  assert.equal(sb.backendText('a note the user typed', 'tr'), 'a note the user typed')
  const tip = sb.tooltipLines(card({ needs_rewrite: true, note: 'acceptance criteria must be rewritten' }), 'short', 'tr').join('\n')
  assert.ok(tip.includes('⚠ kriter yeniden yazılmalı'), tip)
  const tipEn = sb.tooltipLines(card({ needs_rewrite: true, note: null }), 'short', 'en').join('\n')
  assert.ok(tipEn.includes('⚠ acceptance criteria must be rewritten'), tipEn)
})

test('Turkish catalog: every stored English verb has a Turkish word; English shows the verb as is', () => {
  const verbs = Object.keys(sb.MESSAGES.en.verb)
  assert.equal(verbs.length, 33)
  for (const v of verbs) {
    assert.equal(sb.verbLabel(v, 'en'), v)
    assert.notEqual(sb.verbLabel(v, 'tr'), v, `no Turkish word for ${v}`)
    assert.equal(sb.LEGACY.verb[sb.verbLabel(v, 'tr')], v, `contract: ${v}`)
  }
  for (const s of sb.STAGES) assert.match(s, /^[a-z-]+$/)
  for (const s of sb.SUBSTATES) assert.match(s, /^[a-z-]+$/)
  for (const def of Object.values(sb.LABELS)) for (const v of def.values) assert.match(v, /^[a-z-]+$/)
  assert.deepEqual(Object.keys(sb.MESSAGES.tr.stage), sb.STAGES)
  assert.deepEqual(sb.WAITING_ON_ME, ['awaiting-approval', 'awaiting-info', 'written-not-reviewed'])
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
    r2: card({ session_id: 'r2', stage: 'in-review', substate: 'written-not-reviewed', work_type: 'research', risk: 'low',
      activity: { kind: 'board', verb: 'updating board', target: 'written-not-reviewed', active: false, at: 900 } }),
    r4: card({ session_id: 'r4', stage: 'in-review', substate: 'written-not-reviewed', needs_rewrite: true, note: 'acceptance criteria must be rewritten' }),
    r5: card({ session_id: 'r5', stage: 'in-review', substate: 'awaiting-info', risk: 'high', verification: 'visual' }),
    r6: card({ session_id: 'r6', stage: 'in-review', substate: 'changes-requested', work_type: 'design' }),
    r7: card({ session_id: 'r7', stage: 'with-ai', substate: 'read-not-written', stale: true, classified: false, delegation: null })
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
    { at: 1100, group: 'specs', text: 'test_api.py', ms: 30, ok: true },
    { at: 1095, group: 'thinking', text: 'thought', ms: 1800, ok: null },
    { at: 1093, group: 'memory', text: 'memory review', ms: 26100, ok: null },
    { at: 1092, group: 'read', text: 'search: TODO', ms: 10, ok: true },
    { at: 1091, group: 'plan', text: 'board: awaiting-approval', ms: 5, ok: true },
    { at: 1090, group: 'run', text: 'tool: mcp_x', ms: 5, ok: true }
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
  const row = sub({ status: 'running', last_tool: 'thinking', ended_at: null, duration_ms: null })
  assert.equal(sb.subagentLine(row, 160, 'en'), '⟳ Write the tests · thinking')
  assert.equal(sb.subagentLine(row, 160, 'tr'), '⟳ Write the tests · düşünüyor')
  assert.equal(sb.subagentLine(sub({ status: 'running', last_tool: 'writing tests: t.py' }), 160, 'en'), '⟳ Write the tests · writing tests: t.py')
  assert.equal(sb.subagentLine(sub({ status: 'running', last_tool: 'writing tests: t.py' }), 160, 'tr'), '⟳ Write the tests · test yazıyor: t.py')
  assert.equal(sb.subagentLine(sub({ status: 'running', last_tool: 'tool: mcp_x' }), 160, 'tr'), '⟳ Write the tests · araç: mcp_x')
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

// ── English identifiers: legacy (old backend) data, system language, outgoing ids ───────────────
const invert = map => Object.fromEntries(Object.entries(map).map(([k, v]) => [v, k]))
const TR = Object.fromEntries(['stage', 'substate', 'value', 'group', 'verb', 'backend'].map(ns => [ns, invert(sb.LEGACY[ns])]))
const tr = (ns, v) => (typeof v === 'string' && v in TR[ns] ? TR[ns][v] : v)
const trText = s => {
  if (typeof s !== 'string') return s
  if (s in TR.verb) return TR.verb[s]
  if (s.startsWith('tool: ')) return `araç: ${s.slice(6)}`
  if (s.startsWith('search: ')) return `arama: ${s.slice(8)}`
  if (s.startsWith('board: ')) return `pano: ${tr('substate', s.slice(7))}`
  const i = s.indexOf(': ')
  return i > 0 && s.slice(0, i) in TR.verb ? `${TR.verb[s.slice(0, i)]}${s.slice(i)}` : s
}
// What a backend still on the old version sends: the same board with Turkish identifiers.
function turkish(data) {
  const item = it => ({ ...it, group: tr('group', it.group), text: trText(it.text) })
  const groups = g => g && {
    ...g,
    groups: g.groups?.map(x => ({ ...x, group: tr('group', x.group), items: x.items.map(item) })),
    hidden: g.hidden?.map(x => ({ ...x, group: tr('group', x.group) })),
    ...(g.timeline ? { timeline: g.timeline.map(item) } : {})
  }
  const cardTr = c => ({
    ...c, stage: tr('stage', c.stage), substate: tr('substate', c.substate), note: tr('backend', c.note),
    ...Object.fromEntries(Object.keys(sb.LABELS).map(k => [k, tr('value', c[k])])),
    ...(c.activity ? { activity: { ...c.activity, verb: trText(c.activity.verb), group: tr('group', c.activity.group),
      target: c.activity.kind === 'board' ? tr('substate', c.activity.target) : c.activity.target } } : {}),
    ...(c.groups ? { groups: groups(c.groups) } : {})
  })
  return {
    ...data,
    cards: Object.fromEntries(Object.entries(data.cards).map(([k, c]) => [k, cardTr(c)])),
    subagents: Object.fromEntries(Object.entries(data.subagents || {}).map(([k, l]) => [k, l.map(r => ({ ...r, last_tool: trText(r.last_tool) }))]))
  }
}

const TIMELINE = [
  { at: 1100, group: 'specs', text: 'test_api.py', ms: 30, ok: true },
  { at: 1095, group: 'thinking', text: 'thought', ms: 1800, ok: null },
  { at: 1093, group: 'memory', text: 'memory review', ms: 26100, ok: null },
  { at: 1092, group: 'read', text: 'search: TODO', ms: 10, ok: true },
  { at: 1091, group: 'plan', text: 'board: awaiting-approval', ms: 5, ok: true },
  { at: 1090, group: 'run', text: 'tool: mcp_x', ms: 5, ok: true },
  { at: 1089, group: 'code', text: 'git commit', ms: 5, ok: true }
]
const ENGLISH = {
  ...ASCII,
  cards: {
    ...ASCII.cards,
    r1: busy({ groups: GROUPS, manual_override: true, note: null,
      activity: { kind: 'edit', verb: 'writing tests', target: 'test_api.py', active: true, at: 990, group: 'specs' } }),
    r6: card({ session_id: 'r6', stage: 'fixing', substate: 'changes-requested', work_type: 'design', delegation: 'ai-does-human-approves',
      verification: 'expert', note: "high risk: the session cannot skip the 'in-review' stage", groups: { ...GROUPS, timeline: TIMELINE },
      activity: { kind: 'think', verb: 'thinking', target: '', active: true, at: 990, group: 'thinking' } })
  },
  subagents: { r1: [
    sub({ child_session_id: 'c1', status: 'running', last_tool: 'writing tests: t.py', ended_at: null, duration_ms: null }),
    sub({ child_session_id: 'c2', status: 'running', last_tool: 'thinking', ended_at: null, duration_ms: null }),
    sub({ child_session_id: 'c3', status: 'running', last_tool: 'tool: mcp_x', ended_at: null, duration_ms: null }),
    sub({ child_session_id: 'c4', status: 'completed' })
  ] }
}

test('legacy map follows the contract tables', () => {
  assert.equal(sb.LEGACY.stage['yapay-zekada'], 'with-ai')
  assert.equal(sb.LEGACY.substate['yazildi-incelenmedi'], 'written-not-reviewed')
  assert.equal(sb.LEGACY.value['yz-yapar-ben-onaylarim'], 'ai-does-human-approves')
  assert.equal(sb.LEGACY.value.goz, 'visual')
  assert.equal(sb.LEGACY.group['Sınama'], 'specs')
  assert.equal(sb.LEGACY.verb['alt ajan başlatıyor'], 'starting subagent')
  assert.deepEqual(Object.values(sb.LEGACY.stage), sb.STAGES)
  assert.deepEqual(Object.values(sb.LEGACY.substate), sb.SUBSTATES)
  assert.deepEqual([...Object.values(sb.LEGACY.value)].sort(), Object.values(sb.LABELS).flatMap(d => d.values).sort())
  assert.deepEqual(Object.values(sb.LEGACY.group).sort(), Object.keys(sb.GROUP_COLOR).sort())
  assert.deepEqual(Object.values(sb.LEGACY.verb).sort(), Object.keys(sb.MESSAGES.en.verb).sort())
  assert.equal(sb.legacyText('araç: mcp_x'), 'tool: mcp_x')
  assert.equal(sb.legacyText('arama: TODO'), 'search: TODO')
  assert.equal(sb.legacyText('pano: onay-bekliyor'), 'board: awaiting-approval')
  assert.equal(sb.legacyText('test yazıyor: t.py'), 'writing tests: t.py')
  assert.equal(sb.legacyText('git commit'), 'git commit')
  assert.equal(sb.legacyText('store.py'), 'store.py')
  assert.equal(sb.legacyText(null), null)
})

test('normalizeBoard: Turkish ids become English, English data is unchanged, idempotent', () => {
  const fromOld = sb.normalizeBoard(turkish(ENGLISH))
  const fromNew = sb.normalizeBoard(ENGLISH)
  assert.notDeepEqual(turkish(ENGLISH).cards, ENGLISH.cards, 'the fixture really is Turkish')
  assert.equal(fromOld.cards.r6.note, "high risk: the session cannot skip the 'in-review' stage")
  assert.equal(fromOld.cards.r4.note, 'acceptance criteria must be rewritten')
  assert.equal(fromOld.cards.r2.activity.target, 'written-not-reviewed')
  assert.deepEqual(fromOld.cards.r6.groups.timeline.map(i => i.text), TIMELINE.map(i => i.text))
  assert.deepEqual(fromOld.subagents.r1.map(r => r.last_tool), ENGLISH.subagents.r1.map(r => r.last_tool))
  const strip = d => JSON.parse(JSON.stringify(d))
  assert.deepEqual(strip(fromOld), strip(fromNew))
  assert.deepEqual(strip(sb.normalizeBoard(fromOld)), strip(fromOld))
  for (const c of Object.values(ENGLISH.cards)) {
    const n = sb.normalizeCard(c)
    for (const key of ['stage', 'substate', 'delegation', 'risk', 'verification', 'work_type', 'note']) assert.equal(n[key] ?? null, c[key] ?? null, key)
  }
  assert.equal(sb.normalizeBoard(null), null)
  assert.deepEqual(sb.normalizeBoard({ settings: {} }).settings, {})
})

test('a board from an old backend (Turkish ids) renders exactly like the English-id board', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  try {
    for (const language of ['en', 'tr']) {
      const renders = data => {
        mock.queryClient.setQueryData(BOARD_KEY, withLanguage(data, language))
        return [renderToString(routes(ctx).render()), ...['r1', 'r2', 'r5', 'r6', 'r7'].map(id => rowBadge(ctx, id))]
      }
      const fromNew = renders(ENGLISH)
      const fromOld = renders(turkish(ENGLISH))
      assert.deepEqual(fromOld, fromNew, language)
      if (language === 'en') {
        for (const html of fromNew) assert.deepEqual(residue(html), [])
        for (const text of ['Fixing', 'fix requested', 'AI does, I approve', 'last: updating board: written, not reviewed']) {
          assert.ok(fromNew[0].includes(text), text)
        }
        assert.ok(fromNew[0].includes('writing tests: t.py') && fromNew[0].includes('· thinking') && fromNew[0].includes('tool: mcp_x'))
      } else {
        for (const text of ['Düzeltmede', 'düzeltme istendi', 'yz yapar, ben onaylarım', 'son: pano güncelliyor: yazıldı, incelenmedi',
          'test yazıyor: t.py', '· düşünüyor', 'araç: mcp_x', 'kriter yeniden yazılmalı']) {
          assert.ok(fromNew[0].includes(text), text)
        }
      }
    }
    // the badge panel body (tooltip) of a normalized old card equals the English-id card
    const old = sb.normalizeBoard(turkish(ENGLISH)).cards
    for (const id of ['r1', 'r6']) {
      for (const lang of ['en', 'tr']) {
        const tip = c => renderToString(jsx(sb.TipBody, { card: c, subagents: ENGLISH.subagents.r1, lang }))
        assert.equal(tip(old[id]), tip(ENGLISH.cards[id]), `${id} ${lang}`)
      }
    }
    const tipTr = renderToString(jsx(sb.TipBody, { card: old.r6, subagents: [], lang: 'tr' }))
    for (const text of ['Sınama', 'Düşünme', 'düşündü', 'hafıza incelemesi', 'arama: TODO', 'pano: onay bekliyor', 'araç: mcp_x', 'git commit',
      "risk yüksek: oturum 'İncelemede' aşamasını atlayamaz"]) assert.ok(tipTr.includes(text.replace(/'/g, '&#x27;')), text)
    const tipEn = renderToString(jsx(sb.TipBody, { card: old.r6, subagents: [], lang: 'en' }))
    for (const text of ['Specs', 'Thinking', 'thought', 'memory review', 'search: TODO', 'board: awaiting approval', 'tool: mcp_x',
      "high risk: the session cannot skip the 'In review' stage"]) assert.ok(tipEn.includes(text.replace(/'/g, '&#x27;')), text)
    assert.deepEqual(residue(tipEn), [])
  } finally {
    mock.queryClient.setQueryData(BOARD_KEY, DATA)
  }
})

test('filters persisted by the old version (Turkish ids) still filter', () => {
  assert.deepEqual(sb.normalizeFilters({ substates: ['bilgi-bekliyor', 'writing'], labels: { risk: ['yuksek'], work_type: ['kod'] } }),
    { substates: ['awaiting-info', 'writing'], labels: { risk: ['high'], work_type: ['code'] } })
  assert.deepEqual(sb.normalizeFilters(null), { substates: [], labels: {} })
  assert.deepEqual(sb.normalizeFilters({ substates: 'x', labels: { risk: 'y' } }), { substates: [], labels: { risk: [] } })
  const ctx = fakeCtx()
  ctx.storage.get = (key, d) => (key === 'filters' ? { substates: ['bilgi-bekliyor'], labels: {} } : d)
  plugin.register(ctx)
  mock.queryClient.setQueryData(BOARD_KEY, withLanguage(ASCII, 'en'))
  const page = renderToString(routes(ctx).render())
  assert.ok(page.includes('1/7 sessions') && page.includes('Filters (1)'), 'old filter ids must match English card ids')
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
})

test('search also matches label names in both languages', () => {
  const items = sb.buildItems(ENGLISH)
  assert.deepEqual(sb.filterItems(items, { text: 'araştırma' }).map(i => i.id), ['r2'])
  assert.deepEqual(sb.filterItems(items, { text: 'research' }).map(i => i.id), ['r2'])
  assert.deepEqual(sb.filterItems(items, { text: 'yüksek' }).map(i => i.id), ['r5'])
})

test('outgoing requests use English ids (card menu stage / substate)', () => {
  const o = sb.menuOptions('tr')
  assert.deepEqual(o.stages.map(x => x.body), ['idea', 'defined', 'with-ai', 'in-review', 'fixing', 'done'].map(stage => ({ stage })))
  assert.deepEqual(o.substates.map(x => x.body.substate), ['reading', 'read-not-written', 'writing', 'written-not-tested',
    'awaiting-approval', 'awaiting-info', 'awaiting-access', 'written-not-reviewed', 'changes-requested', 'approved'])
  assert.ok(o.stages.every(x => x.path === '/stage') && o.substates.every(x => x.path === '/substate'))
  assert.equal(o.stages[2].label, 'Yapay zekâda')
  assert.equal(sb.menuOptions('en').substates[4].label, 'awaiting approval')
  const draft = { ...SETTINGS, read_tools: '', write_tools: '', test_patterns: '', default_grouping: 'work_type', language: 'auto' }
  assert.equal(sb.settingsPayload(draft).default_grouping, 'work_type')
  // the menu highlights the active stage of a card from an old backend once normalized
  const html = renderToString(jsx(sb.CardMenu, { sessionId: 'r1', card: sb.normalizeCard(card({ stage: 'incelemede' })), lang: 'en' }))
  assert.ok(html.includes('In review · round 1'), html)
})

test('auto language follows the system language from the backend over the app locale; override wins', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const page = data => { mock.queryClient.setQueryData(BOARD_KEY, data); return renderToString(routes(ctx).render()) }
  try {
    mock.setLocale('en-US')
    let html = page({ ...withLanguage(ASCII, 'auto'), system_language: 'tr' })
    assert.ok(html.includes('Beni bekleyenler') && !html.includes('Waiting on me'), 'system tr beats app en')
    assert.ok(rowBadge(ctx, 'r1').includes('test yazıyor'))
    html = page({ ...withLanguage(ASCII, undefined), system_language: 'tr' })
    assert.ok(html.includes('Beni bekleyenler'), 'missing setting means auto')
    mock.setLocale('tr-TR')
    html = page({ ...withLanguage(ASCII, 'auto'), system_language: 'en' })
    assert.ok(html.includes('Waiting on me') && !html.includes('Beni bekleyenler'), 'system en beats app tr')
    html = page({ ...withLanguage(ASCII, 'en'), system_language: 'tr' })
    assert.ok(html.includes('Waiting on me'), 'the manual setting wins over the system language')
    mock.setLocale('en-US')
    html = page({ ...withLanguage(ASCII, 'tr'), system_language: 'en' })
    assert.ok(html.includes('Beni bekleyenler'), 'the manual setting wins over the system language')
    mock.setLocale('tr-TR')
    html = page(withLanguage(ASCII, 'auto'))
    assert.ok(html.includes('Beni bekleyenler'), 'old backend without system_language: app locale')
  } finally {
    mock.setLocale('en-US')
    mock.queryClient.setQueryData(BOARD_KEY, DATA)
  }
})

test('settings page: Auto follows the system language; the hint says so', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const page = ctx.pages[0]
  try {
    mock.setLocale('en-US')
    mock.queryClient.setQueryData(SETTINGS_KEY, { settings: { ...SETTINGS, language: 'auto' }, system_language: 'tr' })
    const tr = renderToString(page.render())
    assert.ok(tr.includes('Kaydet') && tr.includes('data-value="auto"'), 'system tr → Turkish page')
    assert.ok(tr.includes('Otomatik: bilgisayarın sistem dilini izler.'), tr)
    mock.setLocale('tr-TR')
    mock.queryClient.setQueryData(SETTINGS_KEY, { settings: { ...SETTINGS, language: 'auto' }, system_language: 'en' })
    const en = renderToString(page.render())
    assert.ok(en.includes('>Save<') && en.includes('Auto: follows the computer&#x27;s system language.'), en)
    assert.ok(!en.includes('Hermes Desktop app language'))
    mock.queryClient.setQueryData(SETTINGS_KEY, { settings: { ...SETTINGS, language: 'en' }, system_language: 'tr' })
    assert.ok(renderToString(page.render()).includes('>Save<'), 'override wins')
  } finally {
    mock.setLocale('en-US')
    mock.queryClient.removeQueries({ queryKey: SETTINGS_KEY })
  }
})

test('palette label follows the setting + system language reported by the backend', async () => {
  const flush = () => new Promise(r => setTimeout(r, 0))
  const palettes = ctx => ctx.reg.filter(c => c.area === 'palette')
  const cases = [
    [{ settings: { language: 'auto' }, system_language: 'tr' }, sb.MESSAGES.tr.paletteLabel],
    [{ settings: { language: 'en' }, system_language: 'tr' }, sb.MESSAGES.en.paletteLabel],
    [{ settings: { language: 'auto' } }, sb.MESSAGES.en.paletteLabel],  // old backend: app/navigator locale (en here)
    [new Error('backend not loaded'), sb.MESSAGES.en.paletteLabel]
  ]
  for (const [res, want] of cases) {
    const ctx = fakeCtx()
    const asked = []
    ctx.rest = async path => { asked.push(path); if (res instanceof Error) throw res; return res }
    plugin.register(ctx)
    await flush()
    assert.deepEqual(asked, ['/settings'])
    assert.equal(palettes(ctx).length, 1, 'exactly one palette entry')
    assert.equal(palettes(ctx)[0].data.label, want)
    assert.equal(palettes(ctx)[0].data.id, 'session-board.open')
  }
  // the app locale change hook is used when the host offers it
  const ctx = fakeCtx()
  let onChange = null
  ctx.i18n = { onLocaleChange: fn => { onChange = fn; return () => {} } }
  plugin.register(ctx)
  await flush()
  assert.equal(typeof onChange, 'function')
  onChange()
  assert.equal(palettes(ctx).length, 1)
})

// ── review findings: legacy backend requests, review targets, null system language ─────────────────────
test('review activity target ("<verb>: <target>") is localized like a subagent last tool', () => {
  const review = { kind: 'review', verb: 'reviewing memory', target: 'reading: x.py', active: true }
  assert.equal(sb.activityLabel(review, 'long', 'tr'), 'hafıza inceliyor: okuyor: x.py')
  assert.equal(sb.activityLabel(review, 'long', 'en'), 'reviewing memory: reading: x.py')
  assert.equal(sb.activityLabel({ ...review, target: 'tool: mcp_x' }, 'long', 'tr'), 'hafıza inceliyor: araç: mcp_x')
  // an old backend stores the Turkish label; normalized, then shown in either language
  const old = sb.normalizeCard(card({ activity: { kind: 'review', verb: 'hafıza inceliyor', target: 'okuyor: x.py', active: true } }))
  assert.equal(old.activity.target, 'reading: x.py')
  assert.equal(sb.activityLabel(old.activity, 'long', 'en'), 'reviewing memory: reading: x.py')
  assert.equal(sb.activityLabel(old.activity, 'long', 'tr'), 'hafıza inceliyor: okuyor: x.py')
  // user data after the verb stays verbatim
  assert.equal(sb.activityLabel({ ...review, target: 'notes.md' }, 'long', 'tr'), 'hafıza inceliyor: notes.md')
})

test('legacy backend: a response without system_language → outgoing ids are mapped back to Turkish', async () => {
  const flush = () => new Promise(r => setTimeout(r, 0))
  const run = async settingsResponse => {
    const ctx = fakeCtx()
    const sent = []
    ctx.rest = async (path, opts) => {
      if (path === '/settings') return settingsResponse
      sent.push([path, opts?.body])
      return {}
    }
    plugin.register(ctx)
    await flush()
    await sb.sendCardChange('r1', '/stage', { stage: 'in-review' })
    await sb.sendCardChange('r1', '/substate', { substate: 'awaiting-info' })
    await sb.sendCardChange('r1', '/substate', { substate: null })
    await sb.sendCardChange('r1', '/labels', { risk: 'high', delegation: 'autonomous', verification: 'visual', work_type: 'writing' })
    return sent
  }
  const old = await run({ settings: { language: 'auto' } })  // old backend: no system_language
  assert.deepEqual(old, [
    ['/cards/r1/stage', { stage: 'incelemede' }],
    ['/cards/r1/substate', { substate: 'bilgi-bekliyor' }],
    ['/cards/r1/substate', { substate: null }],
    ['/cards/r1/labels', { risk: 'yuksek', delegation: 'otonom', verification: 'goz', work_type: 'yazi' }]
  ])
  for (const res of [{ settings: {}, system_language: 'en' }, { settings: {}, system_language: null }]) {
    const current = await run(res)  // new backend (also when it cannot detect the language): English ids
    assert.deepEqual(current[0], ['/cards/r1/stage', { stage: 'in-review' }])
    assert.deepEqual(current[1], ['/cards/r1/substate', { substate: 'awaiting-info' }])
    assert.deepEqual(current[3][1], { risk: 'high', delegation: 'autonomous', verification: 'visual', work_type: 'writing' })
  }
})

test('legacy backend is also detected from /board, and the board read flips it back', async () => {
  const sent = []
  const ctx = fakeCtx()
  ctx.rest = async (path, opts) => { if (path === '/settings') return { system_language: 'en' }; sent.push([path, opts?.body]); return {} }
  plugin.register(ctx)
  await new Promise(r => setTimeout(r, 0))
  sb.noteBackend({ cards: {} })
  assert.equal(sb.isLegacyBackend({ cards: {} }), true)
  assert.equal(sb.isLegacyBackend({ cards: {}, system_language: null }), false)
  await sb.sendCardChange('r9', '/stage', { stage: 'fixing' })
  assert.deepEqual(sent.at(-1), ['/cards/r9/stage', { stage: 'duzeltmede' }])
  sb.noteBackend({ cards: {}, system_language: 'tr' })
  await sb.sendCardChange('r9', '/stage', { stage: 'fixing' })
  assert.deepEqual(sent.at(-1), ['/cards/r9/stage', { stage: 'fixing' }])
  assert.deepEqual(sb.toBackendBody({ stage: 'done', other: 'x' }, true), { stage: 'bitti', other: 'x' })
  assert.deepEqual(sb.toBackendBody({ stage: 'done' }, false), { stage: 'done' })
  assert.deepEqual(sb.toBackendBody({ stage: 'weird' }, true), { stage: 'weird' }, 'unknown ids pass through')
})

test('system_language null is treated like a missing one (app locale)', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const page = data => { mock.queryClient.setQueryData(BOARD_KEY, data); return renderToString(routes(ctx).render()) }
  try {
    mock.setLocale('tr-TR')
    assert.ok(page({ ...withLanguage(ASCII, 'auto'), system_language: null }).includes('Beni bekleyenler'))
    mock.setLocale('en-US')
    assert.ok(page({ ...withLanguage(ASCII, 'auto'), system_language: null }).includes('Waiting on me'))
    assert.equal(sb.resolveLang('auto', null, 'tr-TR'), 'tr')
  } finally {
    mock.setLocale('en-US')
    mock.queryClient.setQueryData(BOARD_KEY, DATA)
  }
})

// ── session files pane ─────────────────────────────────────────────────────────────────────────
const FILES = {
  session_id: 'r1',
  files: [
    { path: '/p/web/src/new.py', name: 'new.py', dir: 'web/src', kind: 'created', first_at: 1, last_at: 1700000200, count: 1, exists: true },
    { path: '/p/README.md', name: 'README.md', dir: '', kind: 'edited', first_at: 1, last_at: 1700000100, count: 2, exists: true },
    { path: '/h/gone.png', name: 'gone.png', dir: '~/out', kind: 'media', first_at: 1, last_at: 1700000000, count: 1, exists: false }
  ]
}
const SETTINGS_TR = { settings: { language: 'tr' }, system_language: 'tr' }
const filesPane = props => renderToString(jsx(sb.SessionFilesPane, props))

test('register adds the session files pane on the right, next to Files', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const pane = ctx.reg.find(c => c.area === 'panes')
  assert.ok(pane, 'pane registered')
  assert.equal(pane.id, 'files')
  assert.equal(pane.data.placement, 'right')
  assert.deepEqual(pane.data.dock, { pane: 'files', pos: 'center' })
  assert.ok([sb.MESSAGES.tr.filesTab, sb.MESSAGES.en.filesTab].includes(pane.title))
  assert.equal(typeof pane.data.tabTitleText(), 'string')
  assert.equal(typeof pane.render, 'function')
})

test('pane lists files newest first with kind labels (tr)', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(['session-board', 'files', 'r1'], FILES)
  const html = filesPane({ sessionId: 'r1' })
  assert.ok(html.indexOf('new.py') < html.indexOf('README.md'))
  assert.ok(html.includes('web/src'))
  for (const label of ['yeni', 'düzenlendi', 'paylaşıldı']) assert.ok(html.includes(label), label)
})

test('pane in English uses English kind labels', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, { settings: { language: 'en' }, system_language: 'en' })
  mock.queryClient.setQueryData(['session-board', 'files', 'r1'], FILES)
  const html = filesPane({ sessionId: 'r1' })
  for (const label of ['new', 'edited', 'shared']) assert.ok(html.includes(`>${label}<`), label)
})

test('missing file row is dimmed and not clickable', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(['session-board', 'files', 'r1'], FILES)
  const html = filesPane({ sessionId: 'r1' })
  const gone = html.slice(html.lastIndexOf('<div', html.indexOf('gone.png')))
  assert.ok(html.includes('Dosya artık yok'))
  assert.ok(/opacity:0\.5/.test(html))
  assert.equal((html.match(/role="button"/g) || []).length, 2)  // only the two existing files
  assert.ok(gone.length > 0)
})

test('empty and no-session states', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(['session-board', 'files', 'r9'], { session_id: 'r9', files: [] })
  assert.ok(filesPane({ sessionId: 'r9' }).includes('Bu oturumda henüz dosya üretilmedi'))
  assert.ok(filesPane({ sessionId: null }).includes('Bir oturum aç'))
})

test('openSessionFile posts the path; a failure notifies', async () => {
  const ctx = fakeCtx()
  const seen = []
  ctx.rest = async (path, opts) => { seen.push([path, opts]); return { ok: true } }
  plugin.register(ctx)
  await sb.openSessionFile('r1', '/p/README.md', 'tr')
  assert.deepEqual(seen.find(([path]) => path.startsWith('/files/')), ['/files/r1/open', { method: 'POST', body: { path: '/p/README.md' } }])
  ctx.rest = async () => { throw new Error('503') }
  const before = mock.calls.notify.length
  await sb.openSessionFile('r1', '/p/README.md', 'tr')
  assert.equal(mock.calls.notify.length, before + 1)
  assert.equal(mock.calls.notify.at(-1).kind, 'error')
})

test('session files tab title follows the plugin language setting', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const pane = ctx.reg.find(c => c.area === 'panes')
  assert.equal(typeof pane.data.tabTitle, 'function')
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  assert.ok(renderToString(pane.data.tabTitle()).includes('Oturum dosyaları'))
  mock.queryClient.setQueryData(SETTINGS_KEY, { settings: { language: 'en' }, system_language: 'tr' })
  assert.ok(renderToString(pane.data.tabTitle()).includes('Session files'))
})

// ── background processes pane (all sessions) ───────────────────────────────────────────────────
const NOW_S = Date.now() / 1000
const hhmm = at => { const d = new Date(at * 1000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const PROCS_KEY = ['session-board', 'procs-all']
const proc = over => ({ cwd: '/p', dir: '', ended_at: null, exit_code: null, state: 'running', ports: [], pid: 4000, ...over })
const PROCS = {
  running: 2,
  processes: [
    proc({ proc_id: 'proc_a', session_id: 'r1', session_title: 'başvuru yapar', project: 'is-basvuru-asistani',
      description: 'İş Başvuru Asistanı web arayüzü', command: 'uvicorn app:app --port 8765', cwd: '/p/web', dir: 'web',
      started_at: NOW_S - 300, ports: [8765], pid: 4242 }),
    proc({ proc_id: 'proc_d', session_id: 'r2', session_title: 'instaLLM dashboard', project: 'instaLLM',
      description: 'instaLLM API sunucusu', command: 'uvicorn --factory apps.api.main:app_factory --port 8000',
      started_at: NOW_S - 8040, ports: [8000] }),
    proc({ proc_id: 'proc_b', session_id: 'r1', session_title: 'başvuru yapar', project: 'is-basvuru-asistani',
      description: 'İş Başvuru Asistanı testleri', command: 'pytest -q', started_at: NOW_S - 900, ended_at: NOW_S - 840,
      exit_code: 0, state: 'exited' }),
    proc({ proc_id: 'proc_c', session_id: 'r2', session_title: '', project: 'instaLLM', description: 'Eski sunucu',
      command: 'npm run dev', started_at: NOW_S - 1200, ended_at: NOW_S - 1020, state: 'stopped' })
  ]
}
const procsPane = props => renderToString(jsx(sb.ProcessesPane, props))
const SETTINGS_EN = { settings: { language: 'en' }, system_language: 'en' }

test('register adds the background processes pane next to the session files pane', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const panes = ctx.reg.filter(c => c.area === 'panes')
  const pane = panes.find(c => c.id === 'processes')
  assert.ok(pane, 'processes pane registered')
  assert.ok(panes.indexOf(pane) > panes.findIndex(c => c.id === 'files'), 'registered after files')
  assert.equal(pane.data.placement, 'right')
  assert.equal(pane.data.collapsible, true)
  assert.deepEqual(pane.data.dock, { pane: 'files', pos: 'center' })
  assert.ok([sb.MESSAGES.tr.procsTab, sb.MESSAGES.en.procsTab].includes(pane.title))
  assert.equal(typeof pane.data.tabTitleText(), 'string')
  assert.equal(typeof pane.render, 'function')
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  assert.ok(renderToString(pane.data.tabTitle()).includes('Arka plan'))
  mock.queryClient.setQueryData(SETTINGS_KEY, { settings: { language: 'en' }, system_language: 'tr' })
  assert.ok(renderToString(pane.data.tabTitle()).includes('Background'))
})

test('all-sessions pane (tr): header count, groups, bold description, command, since text, Open :port, footer', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  const html = procsPane({ sessionId: 'r1' })
  assert.ok(html.includes('Tüm sohbetler'), 'header')
  assert.ok(html.includes('2 çalışıyor'), 'running count')
  for (const chip of ['>Hepsi<', '>Bu sohbet<']) assert.ok(html.includes(chip), chip)
  const run = html.indexOf('>Çalışıyor<'), done = html.indexOf('>Son bitenler<')
  assert.ok(run > 0 && done > run, 'groups in order')
  assert.ok(run < html.indexOf('İş Başvuru Asistanı web arayüzü') && html.indexOf('instaLLM API sunucusu') < done, 'running rows under Çalışıyor')
  assert.ok(done < html.indexOf('İş Başvuru Asistanı testleri') && done < html.indexOf('Eski sunucu'), 'finished rows under Son bitenler')
  assert.ok(/font-weight:600[^>]*>İş Başvuru Asistanı web arayüzü</.test(html), 'description bold')
  assert.ok(html.includes('title="uvicorn app:app --port 8765"'), 'full command in title')
  assert.ok(/monospace[^>]*>uvicorn app:app --port 8765</.test(html), 'command line monospace')
  assert.ok(html.includes(`5 dk · başlangıç ${hhmm(NOW_S - 300)}`), 'running since text')
  assert.ok(html.includes(`2 sa 14 dk · başlangıç ${hhmm(NOW_S - 8040)}`), 'hours')
  assert.ok(html.includes('bitti · 0 · 1 dk'), 'exited text')
  assert.ok(html.includes('durduruldu · 3 dk'), 'stopped text')
  assert.ok(html.includes('>Aç :8765<') && html.includes('>Aç :8000<'), 'open buttons')
  assert.equal((html.match(/>Durdur</g) || []).length, 2, 'stop only on running rows')
  for (const text of ['is-basvuru-asistani', 'başvuru yapar', 'instaLLM dashboard']) assert.ok(html.includes(text), text)
  assert.ok(html.includes('Biten işler 30 dakika listede kalır.'), 'footer')
})

test('current-session tag only on the focused session rows; untitled session shows a short id', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  const data = { ...PROCS, processes: [...PROCS.processes, proc({ proc_id: 'proc_e', session_id: '20261121_101500_abcdef', session_title: null, description: 'Kıyas', command: 'python bench.py', started_at: NOW_S - 60 })] }
  mock.queryClient.setQueryData(PROCS_KEY, data)
  const html = procsPane({ sessionId: 'r1' })
  assert.equal((html.match(/>bu sohbet</g) || []).length, 2, 'r1 has two rows')
  const tagged = html.slice(html.indexOf('instaLLM API sunucusu'), html.indexOf('İş Başvuru Asistanı testleri'))
  assert.ok(!tagged.includes('>bu sohbet<'), 'no tag on another session')
  assert.equal((procsPane({ sessionId: null }).match(/>bu sohbet</g) || []).length, 0, 'no focus, no tag')
  assert.ok(html.includes('abcdef'), 'short id fallback')
})

test('a failed refetch (e.g. gateway restart) keeps the cached rows with a muted error note', async () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  await mock.queryClient.fetchQuery({ queryKey: PROCS_KEY, queryFn: () => { throw new Error('gateway down') }, staleTime: 0 }).catch(() => {})
  assert.equal(mock.queryClient.getQueryState(PROCS_KEY).status, 'error', 'query is in error')
  assert.ok(mock.queryClient.getQueryData(PROCS_KEY), 'cached data kept')
  const html = procsPane({ sessionId: 'r1' })
  assert.ok(html.includes('İş Başvuru Asistanı web arayüzü') && html.includes('instaLLM API sunucusu'), 'rows still rendered')
  assert.ok(html.includes('Tüm sohbetler'), 'header still rendered')
  assert.ok(html.includes('gateway down'), 'muted error note shown')
})

test('filter "Bu sohbet" hides other sessions; an empty group is omitted', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  const mine = procsPane({ sessionId: 'r1', initialFilter: 'mine' })
  assert.ok(mine.includes('İş Başvuru Asistanı web arayüzü') && mine.includes('İş Başvuru Asistanı testleri'))
  assert.ok(!mine.includes('instaLLM API sunucusu') && !mine.includes('Eski sunucu'), 'other session hidden')
  assert.ok(mine.includes('2 çalışıyor'), 'header counts all sessions')
  mock.queryClient.setQueryData(PROCS_KEY, { running: 2, processes: PROCS.processes.slice(0, 2) })
  const onlyRunning = procsPane({ sessionId: 'r1' })
  assert.ok(onlyRunning.includes('>Çalışıyor<') && !onlyRunning.includes('Son bitenler'), 'no finished group')
  mock.queryClient.setQueryData(PROCS_KEY, { running: 0, processes: PROCS.processes.slice(2) })
  const onlyDone = procsPane({ sessionId: 'r1' })
  assert.ok(!onlyDone.includes('>Çalışıyor<') && onlyDone.includes('>Son bitenler<'), 'no running group')
  assert.ok(onlyDone.includes('0 çalışıyor'))
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  const noFocus = procsPane({ sessionId: null, initialFilter: 'mine' })
  assert.ok(/<button[^>]*disabled[^>]*>Bu sohbet</.test(noFocus), '"Bu sohbet" disabled without a focused session')
  assert.ok(noFocus.includes('instaLLM API sunucusu'), 'falls back to all')
})

test('all-sessions pane (en) labels', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_EN)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  const html = procsPane({ sessionId: 'r1' })
  for (const label of ['All sessions', '2 running', '>All<', '>This session<', '>Running<', '>Recently finished<',
    '>this session<', '>Open :8765<', '>Stop<', `5 min · since ${hhmm(NOW_S - 300)}`, 'done · 0 · 1 min', 'stopped · 3 min',
    'Finished processes stay listed for 30 minutes.']) assert.ok(html.includes(label), label)
})

test('empty state (all sessions) in both languages', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROCS_KEY, { running: 0, processes: [] })
  assert.ok(procsPane({ sessionId: 'r1' }).includes('Arka planda çalışan iş yok'))
  assert.ok(procsPane({ sessionId: null }).includes('Arka planda çalışan iş yok'), 'no focused session still lists all')
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_EN)
  assert.ok(procsPane({ sessionId: 'r1' }).includes('No background processes'))
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
})

test('a finished row without ended_at shows no growing duration; unknown state shows bilinmiyor', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  const dead = proc({ proc_id: 'proc_z', session_id: 'r5', description: 'Ölü iş', command: 'x', started_at: NOW_S - 300, state: 'exited' })
  mock.queryClient.setQueryData(PROCS_KEY, { running: 0, processes: [dead, { ...dead, proc_id: 'proc_y', state: 'unknown', description: 'Belirsiz' }] })
  const html = procsPane({ sessionId: 'r5' })
  assert.ok(html.includes('>bitti<'), 'just the label')
  assert.ok(html.includes('>bilinmiyor<'))
  assert.ok(!html.includes('5 dk'), 'no now-based duration for a dead row')
  mock.queryClient.setQueryData(PROCS_KEY, { running: 0, processes: [{ ...dead, ended_at: NOW_S - 120 }] })
  assert.ok(procsPane({ sessionId: 'r5' }).includes('bitti · 3 dk'), 'fixed duration once ended_at is set')
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
})

test('stop is ignored and the Stop button disabled while a stop is pending; a failed stop refreshes the all-sessions list', { timeout: 5000 }, async () => {
  const ctx = fakeCtx()
  const seen = []
  let release
  ctx.rest = (path, opts) => {
    seen.push([path, opts])
    if (path !== '/processes/r1/stop') return Promise.resolve(PROCS)
    return new Promise((resolve, reject) => { release = { resolve, reject } })
  }
  plugin.register(ctx)
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  assert.ok(!/<button[^>]*disabled[^>]*>Durdur</.test(procsPane({ sessionId: 'r1' })))
  const first = sb.stopSessionProcess('r1', 'proc_a', 'tr')
  assert.equal(await sb.stopSessionProcess('r1', 'proc_a', 'tr'), null, 'second click ignored')
  assert.equal(seen.filter(([path]) => path === '/processes/r1/stop').length, 1)
  assert.equal((procsPane({ sessionId: 'r1' }).match(/<button[^>]*disabled[^>]*>Durdur</g) || []).length, 1, 'only that Stop disabled')
  const invalidated = []
  const orig = mock.queryClient.invalidateQueries
  mock.queryClient.invalidateQueries = q => { invalidated.push(q); return orig.call(mock.queryClient, q) }
  const notified = mock.calls.notify.length
  release.reject(new Error('409'))
  assert.equal(await first, null)
  mock.queryClient.invalidateQueries = orig
  assert.equal(mock.calls.notify.length, notified + 1)
  assert.deepEqual(invalidated.map(q => q.queryKey), [PROCS_KEY], 'failed stop refreshes the list')
  assert.ok(!/<button[^>]*disabled[^>]*>Durdur</.test(procsPane({ sessionId: 'r1' })), 'enabled again')
})

test('stopSessionProcess posts proc_id; a failure notifies with procsStopFailed', async () => {
  const ctx = fakeCtx()
  const seen = []
  ctx.rest = async (path, opts) => { seen.push([path, opts]); return { ok: true } }
  plugin.register(ctx)
  await sb.stopSessionProcess('r1', 'proc_a', 'tr')
  assert.deepEqual(seen.find(([path]) => path.startsWith('/processes/')), ['/processes/r1/stop', { method: 'POST', body: { proc_id: 'proc_a' } }])
  ctx.rest = async () => { throw new Error('409') }
  const before = mock.calls.notify.length
  await sb.stopSessionProcess('r1', 'proc_a', 'tr')
  assert.equal(mock.calls.notify.length, before + 1)
  assert.equal(mock.calls.notify.at(-1).kind, 'error')
  assert.equal(mock.calls.notify.at(-1).message, sb.MESSAGES.tr.procsStopFailed)
})

test('row badge shows the green running-process count of that session, nothing for none or without data', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
  mock.queryClient.removeQueries({ queryKey: PROCS_KEY })
  assert.ok(!rowBadge(ctx, 'r1').includes('data-sb-procs'), 'no data, no pill')
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  const r1 = rowBadge(ctx, 'r1')
  assert.ok(/data-sb-procs="1"[^>]*>1</.test(r1), r1)
  assert.ok(/data-sb-procs[^>]*var\(--ui-green\)/.test(r1), 'green pill')
  assert.ok(!rowBadge(ctx, 'r3').includes('data-sb-procs'), 'none running')
  mock.queryClient.setQueryData(PROCS_KEY, { running: 0, processes: PROCS.processes.slice(2) })
  assert.ok(!rowBadge(ctx, 'r2').includes('data-sb-procs'), 'finished only')
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
})

test('clicks (jsdom): "Bu sohbet" filters to the focused session; Stop posts to the row\'s own session', { timeout: 10000 }, async () => {
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const saved = { window: globalThis.window, document: globalThis.document }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const ctx = fakeCtx()
  const seen = []
  ctx.rest = async (path, opts) => { seen.push([path, opts]); return path.endsWith('/stop') ? { ok: true } : path === '/settings' ? SETTINGS_TR : PROCS }
  plugin.register(ctx)
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  const el = dom.window.document.getElementById('root')
  const root = createRoot(el)
  try {
    await act(async () => { root.render(jsx(sb.ProcessesPane, { sessionId: 'r1' })) })
    assert.ok(el.textContent.includes('instaLLM API sunucusu'))
    const button = text => [...el.querySelectorAll('button')].find(b => b.textContent === text)
    await act(async () => { button('Bu sohbet').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
    assert.ok(!el.textContent.includes('instaLLM API sunucusu'), 'other session hidden after click')
    await act(async () => { button('Hepsi').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
    const rowOf = text => [...el.querySelectorAll('[data-proc]')].find(r => r.textContent.includes(text))
    const stop = [...rowOf('instaLLM API sunucusu').querySelectorAll('button')].find(b => b.textContent === 'Durdur')
    await act(async () => { stop.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
    assert.deepEqual(seen.find(([path]) => path.endsWith('/stop')), ['/processes/r2/stop', { method: 'POST', body: { proc_id: 'proc_d' } }])
  } finally {
    await act(async () => root.unmount())
    globalThis.window = saved.window
    globalThis.document = saved.document
  }
})

// ── compaction aliases, live durations, badge grammar ──────────────────────────────────────────
test('focused compaction alias: the pane resolves the root once, tags its rows and the filter keeps them', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  mock.queryClient.setQueryData(['session-board', 'procs-root', 'r1-tip'], { session_id: 'r1-tip', root: 'r1' })
  const html = procsPane({ sessionId: 'r1-tip' })
  assert.equal((html.match(/>bu sohbet</g) || []).length, 2, 'root rows tagged for the alias')
  const mine = procsPane({ sessionId: 'r1-tip', initialFilter: 'mine' })
  assert.ok(mine.includes('İş Başvuru Asistanı web arayüzü') && mine.includes('İş Başvuru Asistanı testleri'), 'filter keeps the root rows')
  assert.ok(!mine.includes('instaLLM API sunucusu'))
})

test('the root lookup is its own long-lived query; the list stays one shared procs-all query', async () => {
  const ctx = fakeCtx()
  const seen = []
  ctx.rest = async path => { seen.push(path); return path.startsWith('/processes/root/') ? { root: 'r1' } : path === '/settings' ? SETTINGS_TR : PROCS }
  plugin.register(ctx)
  mock.queryClient.removeQueries({ queryKey: ['session-board', 'procs-root'] })
  await sb.fetchProcessRoot('r1-tip')
  assert.ok(seen.includes('/processes/root/r1-tip'), seen.join(','))
  assert.ok(!seen.some(p => p.startsWith('/processes?')), 'no per-focus list fetch')
})

test('row badge counts running processes recorded under any id of the session (root or alias)', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  // session row 'tip1' belongs to lineage root r1 (idsByRoot r1 → tip1, r1); processes are stored under the root r1
  mock.queryClient.setQueryData(BOARD_KEY, { ...DATA, idsByRoot: { ...DATA.idsByRoot, tip1: ['tip1', 'r1'] } })
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  assert.ok(/data-sb-procs="1"/.test(rowBadge(ctx, 'tip1')), 'alias row counts the root process')
  mock.queryClient.setQueryData(PROCS_KEY, { running: 1, processes: [{ ...PROCS.processes[0], session_id: 'tip1' }] })
  assert.ok(/data-sb-procs="1"/.test(rowBadge(ctx, 'r1')), 'root row counts a process stored under an alias')
  mock.queryClient.setQueryData(BOARD_KEY, DATA)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
})

test('badge tooltip: English singular for one process', () => {
  assert.equal(sb.procsBadgeText(1, 'en'), '1 background process running')
  assert.equal(sb.procsBadgeText(2, 'en'), '2 background processes running')
  assert.equal(sb.procsBadgeText(1, 'tr'), '1 arka plan işi çalışıyor')
})

test('running durations tick every 30 s without a refetch; the timer is cleared on unmount', { timeout: 10000 }, async () => {
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const saved = { window: globalThis.window, document: globalThis.document, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, now: Date.now }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const timers = new Map()
  let next = 1
  globalThis.setInterval = (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); return id }
  globalThis.clearInterval = id => { timers.delete(id) }
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const ctx = fakeCtx()
  ctx.rest = async path => path === '/settings' ? SETTINGS_TR : PROCS
  plugin.register(ctx)
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROCS_KEY, PROCS)
  const el = dom.window.document.getElementById('root')
  const root = createRoot(el)
  try {
    await act(async () => { root.render(jsx(sb.ProcessesPane, { sessionId: 'r1' })) })
    assert.ok(el.textContent.includes('5 dk · başlangıç'), el.textContent)
    const tick = [...timers.values()].find(t => t.ms === 30000)
    assert.ok(tick, '30 s tick registered')
    const base = saved.now()
    Date.now = () => base + 10 * 60 * 1000
    await act(async () => { tick.fn() })
    assert.ok(el.textContent.includes('15 dk · başlangıç'), 'duration advanced without a refetch')
    await act(async () => root.unmount())
    assert.ok(![...timers.values()].some(t => t.ms === 30000), 'tick cleared on unmount')
  } finally {
    Date.now = saved.now
    globalThis.setInterval = saved.setInterval
    globalThis.clearInterval = saved.clearInterval
    globalThis.window = saved.window
    globalThis.document = saved.document
  }
})

// ── project chats pane (right panel, under Files) ───────────────────────────────────────────────
const PROJ_LIST_KEY = ['session-board-projects', 'list']
const projSessionsKey = pid => ['session-board-projects', 'sessions', pid]
const NOW_MS = 1_800_000_000_000
const NOW_SEC = NOW_MS / 1000
const sess = (id, over = {}) => ({ id, title: id, last_active: NOW_SEC - 60, started_at: NOW_SEC - 600, input_tokens: 1000, output_tokens: 500, ...over })
const PROJ_LIST = {
  active_id: 'p_haber',
  projects: [
    { id: 'p_haber', name: 'haber akış', archived: false },
    { id: 'p_site', name: 'personal site', archived: false },
    { id: 'p_old', name: 'eski', archived: true }
  ]
}
const HABER = {
  project: {
    id: 'p_haber', label: 'haber akış',
    repos: [{ groups: [
      { sessions: [
        sess('s_board', { title: 'Session Board işi', last_active: NOW_SEC - 5, input_tokens: 2000, output_tokens: 800 }),
        sess('s_play', { title: 'Google Play API anahtarı', last_active: NOW_SEC - 48 * 60, input_tokens: 80000, output_tokens: 3300 }),
        sess('s_play_b1', { title: 'Google Play uyumluluk', _branched_from: 's_play', last_active: NOW_SEC - 120 }),
        sess('s_new', { title: 'Yeni konu', parent_session_id: 's_play', _reset_from: 's_play', last_active: NOW_SEC - 3 * 3600 })
      ] },
      { sessions: [
        sess('s_board_old', { title: 'Session Board işi (eski uç)', _lineage_root_id: 's_board', last_active: NOW_SEC - 7200 }),
        sess('s_html', { title: 'HTML ile mobil prototip', last_active: NOW_SEC - 2 * 86400 })
      ] }
    ] }]
  }
}
const HOME = {
  project: {
    id: '__no_project__', label: 'Home', isNoProject: true,
    repos: [{ groups: [{ sessions: [
      sess('s_air', { title: 'AirPods karşılaştırma', last_active: NOW_SEC - 600, input_tokens: 9000, output_tokens: 500 }),
      sess('s_ders', { title: 'Ders çalışma planı', last_active: NOW_SEC - 7200 })
    ] }] }]
  }
}
const projPane = props => renderToString(jsx(sb.ProjectChatsPane, { now: NOW_MS, ...props }))

test('register adds the project chats pane docked under Files', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  const pane = ctx.reg.find(c => c.area === 'panes' && c.id === 'project-chats')
  assert.ok(pane, 'project-chats pane registered')
  assert.equal(pane.data.placement, 'right')
  assert.equal(pane.data.collapsible, true)
  assert.deepEqual(pane.data.dock, { pane: 'files', pos: 'bottom' })
  assert.ok([sb.MESSAGES.tr.projTab, sb.MESSAGES.en.projTab].includes(pane.title))
  assert.equal(typeof pane.data.tabTitleText(), 'string')
})

test('flattenProjectSessions: dedupes lineages, nests /branch children, keeps /new resets top-level, sorts by group recency', () => {
  const rows = sb.flattenProjectSessions(HABER.project)
  assert.deepEqual(rows.map(r => [r.session.id, r.stem || '']), [
    ['s_board', ''], ['s_play', ''], ['s_play_b1', '└─ '], ['s_new', ''], ['s_html', '']
  ])
  assert.deepEqual(sb.flattenProjectSessions(null), [])
})

test('compact token and time formats', () => {
  assert.equal(sb.fmtTokens(2800), '2.8k')
  assert.equal(sb.fmtTokens(83300), '83.3k')
  assert.equal(sb.fmtTokens(5000), '5k')
  assert.equal(sb.fmtTokens(950), '950')
  assert.equal(sb.fmtTokens(1_250_000), '1.3M')
  assert.equal(sb.relTime(NOW_SEC - 5, NOW_MS, 'en'), 'now')
  assert.equal(sb.relTime(NOW_SEC - 48 * 60, NOW_MS, 'en'), '48m')
  assert.equal(sb.relTime(NOW_SEC - 3 * 3600, NOW_MS, 'en'), '3h')
  assert.equal(sb.relTime(NOW_SEC - 2 * 86400, NOW_MS, 'en'), '2d')
  assert.equal(sb.relTime(NOW_SEC - 5, NOW_MS, 'tr'), 'şimdi')
  assert.equal(sb.relTime(NOW_SEC - 48 * 60, NOW_MS, 'tr'), '48 dk')
  assert.equal(sb.relTime(NOW_SEC - 3 * 3600, NOW_MS, 'tr'), '3 sa')
  assert.equal(sb.relTime(NOW_SEC - 2 * 86400, NOW_MS, 'tr'), '2 g')
})

test('project tab (tr): header names the project, rows with tokens + time, focused row marked', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROJ_LIST_KEY, PROJ_LIST)
  mock.queryClient.setQueryData(projSessionsKey('p_haber'), HABER)
  const html = projPane({ sessionId: 's_board', projectId: 'p_haber' })
  assert.ok(html.includes('haber akış'), 'project name in the header')
  assert.ok(!html.includes('data-sb-project-picker'), 'no picker in a project tab')
  for (const title of ['Session Board işi', 'Google Play API anahtarı', 'Google Play uyumluluk', 'HTML ile mobil prototip']) assert.ok(html.includes(title), title)
  assert.ok(!html.includes('eski uç'), 'stale lineage tip collapsed')
  assert.ok(html.includes('2.8k · şimdi'), 'tokens + time')
  assert.ok(html.includes('83.3k · 48 dk'), 'tokens + minutes')
  assert.equal((html.match(/data-current="true"/g) || []).length, 1, 'one focused row')
  assert.ok(/data-current="true"[^>]*data-session="s_board"|data-session="s_board"[^>]*data-current="true"/.test(html), 'focused row is s_board')
  assert.ok(html.includes('└─'), 'branch stem')
})

test('base pane is always Home (even while the sidebar is in a project); picker = placeholder + live projects', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROJ_LIST_KEY, PROJ_LIST)
  mock.queryClient.setQueryData(projSessionsKey(sb.HOME_ID), HOME)
  mock.queryClient.setQueryData(projSessionsKey('p_haber'), HABER)
  const html = projPane({ sessionId: null })
  assert.ok(html.includes('AirPods karşılaştırma'), 'Home rows')
  assert.ok(!html.includes('Google Play'), 'not the sidebar project')
  assert.ok(html.includes(`⌂ ${sb.MESSAGES.tr.projHome}`), 'Home named in the header')
  assert.ok(html.includes(sb.MESSAGES.tr.projOpenTab), 'placeholder option')
  assert.ok(html.includes('>haber akış<') && html.includes('>personal site<'), 'projects in picker')
  assert.ok(!html.includes('>eski<'), 'archived project hidden')
})

test('project tab: failed refetch keeps rows with a muted error; a gone project says so', async () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROJ_LIST_KEY, PROJ_LIST)
  mock.queryClient.setQueryData(projSessionsKey('p_haber'), HABER)
  await mock.queryClient.fetchQuery({ queryKey: projSessionsKey('p_haber'), queryFn: () => { throw new Error('gateway down') }, staleTime: 0 }).catch(() => {})
  const html = projPane({ sessionId: null, projectId: 'p_haber' })
  assert.ok(html.includes('Google Play API anahtarı'), 'rows kept')
  assert.ok(html.includes('gateway down'), 'muted error')
  const gone = projPane({ sessionId: null, projectId: 'p_old' })
  assert.ok(gone.includes(sb.MESSAGES.tr.projGone), 'archived/deleted project')
})

// ── project tabs (host tab strip) ──────────────────────────────────────────────────────────────
const tabOf = (ctx, pid) => ctx.reg.find(c => c.area === 'panes' && c.id === `project-tab-${pid}`)

test('openProjectTab: registers one host tab per project beside the base pane, re-fronts on repeat, never for Home', () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.calls.revealPane.length = 0; mock.calls.undismissPane.length = 0
  const id = sb.openProjectTab('p_site', 'personal site')
  assert.equal(id, 'session-board:project-tab-p_site')
  const tab = tabOf(ctx, 'p_site')
  assert.ok(tab, 'registered')
  assert.equal(tab.data.placement, 'right')
  assert.equal(tab.data.collapsible, true)
  assert.deepEqual(tab.data.dock, { pane: 'session-board:project-chats', pos: 'center' })
  assert.equal(tab.title, 'personal site')
  assert.equal(tab.data.tabTitleText(), 'personal site')
  assert.equal(typeof tab.render, 'function')
  assert.deepEqual(mock.calls.revealPane, [id])
  sb.openProjectTab('p_site', 'personal site')
  assert.equal(ctx.reg.filter(c => c.id === 'project-tab-p_site').length, 1, 'no duplicate')
  assert.deepEqual(mock.calls.undismissPane, [id, id], 'closed tab comes back')
  assert.deepEqual(mock.calls.revealPane, [id, id], 'fronted again')
  assert.equal(sb.openProjectTab(sb.HOME_ID, 'Ev'), null, 'Home is the base pane, not a tab')
  // Odd ids stay valid pane ids.
  assert.equal(sb.openProjectTab('p/x y', 'x'), 'session-board:project-tab-p_x_y')
})

test('project tabs are not restored: a fresh register (app restart / reload) starts with only Home', () => {
  const first = fakeCtx()
  plugin.register(first)
  sb.openProjectTab('p_site', 'personal site')
  assert.ok(tabOf(first, 'p_site'))
  const second = fakeCtx()
  plugin.register(second)
  assert.equal(second.reg.filter(c => c.area === 'panes' && String(c.id).startsWith('project-tab-')).length, 0, 'nothing re-registered')
  sb.openProjectTab('p_site', 'personal site')
  assert.ok(tabOf(second, 'p_site'), 'opens again on the live context')
})

test('clicks (jsdom): picker opens a project tab and resets; base stays Home when the sidebar changes; tab rows open sessions', { timeout: 10000 }, async () => {
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const saved = { window: globalThis.window, document: globalThis.document }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const ctx = fakeCtx()
  plugin.register(ctx)
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROJ_LIST_KEY, PROJ_LIST)
  mock.queryClient.setQueryData(projSessionsKey(sb.HOME_ID), HOME)
  const tick = () => new Promise(r => setTimeout(r, 20))
  const SITE = { project: { id: 'p_site', repos: [{ groups: [{ sessions: [sess('s_site', { title: 'Site metni' })] }] }] } }
  mock.queryClient.setQueryData(projSessionsKey('p_site'), SITE)
  mock.calls.openSession.length = 0
  let active = 'p_haber'
  const savedRequest = mock.host.request
  mock.host.request = async (method, params) => method === 'projects.list' ? { ...PROJ_LIST, active_id: active }
    : params?.project_id === 'p_site' ? SITE : params?.project_id === sb.HOME_ID ? HOME : HABER
  const el = dom.window.document.getElementById('root')
  const root = createRoot(el)
  const tabEl = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(tabEl)
  const tabRoot = createRoot(tabEl)
  try {
    await act(async () => { root.render(jsx(sb.ProjectChatsPane, { sessionId: null, now: NOW_MS })) })
    assert.ok(el.textContent.includes('AirPods karşılaştırma'), 'base = Home')
    const select = el.querySelector('select[data-sb-project-picker]')
    select.value = 'p_site'
    await act(async () => { select.dispatchEvent(new dom.window.Event('change', { bubbles: true })) })
    const tab = tabOf(ctx, 'p_site')
    assert.ok(tab, 'tab registered from the picker')
    assert.equal(tab.title, 'personal site')
    assert.equal(el.querySelector('select[data-sb-project-picker]').value, '', 'picker back to the placeholder')
    assert.ok(el.textContent.includes('AirPods karşılaştırma'), 'base still Home')
    // Sidebar enters another project → no tab, base unchanged.
    active = 'p_haber'
    await act(async () => { mock.queryClient.setQueryData(PROJ_LIST_KEY, { ...PROJ_LIST, active_id: 'p_site' }); await tick() })
    assert.equal(ctx.reg.filter(c => String(c.id).startsWith('project-tab-')).length, 1, 'sidebar change opens nothing')
    assert.ok(el.textContent.includes('AirPods karşılaştırma'), 'base still Home after the sidebar change')
    // The tab renders that project's chats.
    await act(async () => { tabRoot.render(tab.render()) ; await tick() })
    assert.ok(tabEl.textContent.includes('Site metni'), 'tab shows the project rows')
    const row = [...tabEl.querySelectorAll('[data-session]')].find(r => r.textContent.includes('Site metni'))
    await act(async () => { row.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
    assert.deepEqual(mock.calls.openSession, ['s_site'])
  } finally {
    mock.host.request = savedRequest
    await act(async () => { root.unmount(); tabRoot.unmount() })
    globalThis.window = saved.window
    globalThis.document = saved.document
  }
})

test('project RPCs carry the active profile; the session rows are event-driven, not polled fast', async () => {
  const savedProfile = mock.host.state.profile
  const savedRequest = mock.host.request
  const seen = []
  mock.host.state.profile = { get: () => 'work', listen: () => () => {} }
  mock.host.request = async (method, params) => { seen.push([method, params]); return method === 'projects.list' ? PROJ_LIST : HABER }
  try {
    plugin.register(fakeCtx())
    mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
    mock.queryClient.removeQueries({ queryKey: ['session-board-projects'] })
    const { JSDOM } = await import('jsdom')
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const saved = { window: globalThis.window, document: globalThis.document }
    globalThis.window = dom.window; globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const { act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const root = createRoot(dom.window.document.getElementById('root'))
    try {
      await act(async () => { root.render(jsx(sb.ProjectChatsPane, { sessionId: null, now: NOW_MS, projectId: 'p_haber' })) })
      await act(async () => { await new Promise(r => setTimeout(r, 30)) })
      assert.deepEqual(seen.find(([m]) => m === 'projects.list'), ['projects.list', { profile: 'work' }])
      assert.deepEqual(seen.find(([m]) => m === 'projects.project_sessions'), ['projects.project_sessions', { project_id: 'p_haber', profile: 'work' }])
      const q = mock.queryClient.getQueryCache().find({ queryKey: ['session-board-projects', 'sessions', 'p_haber', 'work'], exact: true })
      assert.ok(q, 'profile in the key')
      assert.ok(q.observers.length && q.observers.every(o => o.options.refetchInterval >= 60000), 'slow safety refetch only')
    } finally {
      await act(async () => root.unmount())
      globalThis.window = saved.window; globalThis.document = saved.document
    }
  } finally {
    mock.host.state.profile = savedProfile
    mock.host.request = savedRequest
  }
})

test('sessions.changed / projects.changed refresh the project chats queries (throttled)', async () => {
  const ctx = fakeCtx()
  plugin.register(ctx)
  assert.equal(typeof ctx.events['sessions.changed'], 'function')
  assert.equal(typeof ctx.events['projects.changed'], 'function')
  mock.queryClient.setQueryData(projSessionsKey('p_haber'), HABER)
  ctx.events['sessions.changed']({})
  ctx.events['sessions.changed']({})
  await new Promise(r => setTimeout(r, 2700))
  assert.equal(mock.queryClient.getQueryState(projSessionsKey('p_haber')).isInvalidated, true)
})

test('row keyboard: Enter / Space on the row opens; Enter on the inner badge button does not', { timeout: 10000 }, async () => {
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const saved = { window: globalThis.window, document: globalThis.document }
  globalThis.window = dom.window; globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROJ_LIST_KEY, PROJ_LIST)
  mock.queryClient.setQueryData(projSessionsKey('p_haber'), HABER)
  const savedRequest = mock.host.request
  mock.host.request = async method => method === 'projects.list' ? PROJ_LIST : HABER
  mock.calls.openSession.length = 0
  const el = dom.window.document.getElementById('root')
  const root = createRoot(el)
  try {
    await act(async () => { root.render(jsx(sb.ProjectChatsPane, { sessionId: 's_board', now: NOW_MS, projectId: 'p_haber' })) })
    const row = el.querySelector('[data-session="s_html"]')
    const key = (target, k) => target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true }))
    await act(async () => { key(row, 'Enter') })
    await act(async () => { key(row, ' ') })
    const inner = dom.window.document.createElement('button')
    row.appendChild(inner)
    await act(async () => { key(inner, 'Enter') })
    assert.deepEqual(mock.calls.openSession, ['s_html', 's_html'])
    assert.equal(el.querySelector('[data-session="s_board"]').getAttribute('aria-current'), 'true')
  } finally {
    mock.host.request = savedRequest
    await act(async () => root.unmount())
    globalThis.window = saved.window; globalThis.document = saved.document
  }
})

// ── project chats: new chat + new project ──────────────────────────────────────────────────────
async function mountProjPane(setup = () => {}, props = { projectId: 'p_haber' }) {
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const saved = { window: globalThis.window, document: globalThis.document }
  globalThis.window = dom.window; globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const ctx = fakeCtx()
  ctx.actions = []
  ctx.runAction = id => { ctx.actions.push(id); return { ok: true } }
  ctx.restCalls = []
  const savedRequest = mock.host.request
  const env = { ctx, dom, act, list: { ...PROJ_LIST }, requests: [] }
  ctx.rest = async (path, opts) => {
    if (path === '/settings') return SETTINGS_TR
    ctx.restCalls.push([path, opts?.body])
    return env.restReply ? env.restReply(path, opts) : {}
  }
  mock.host.request = async (method, params) => {
    env.requests.push([method, params])
    if (env.requestReply) { const r = await env.requestReply(method, params); if (r !== undefined) return r }
    if (method === 'projects.list') return env.list
    return params?.project_id === sb.HOME_ID ? HOME : HABER
  }
  setup(env)
  plugin.register(ctx)
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROJ_LIST_KEY, env.list)
  mock.queryClient.setQueryData(projSessionsKey('p_haber'), HABER)
  mock.queryClient.setQueryData(projSessionsKey(sb.HOME_ID), HOME)
  const el = dom.window.document.getElementById('root')
  const root = createRoot(el)
  env.render = async p => act(async () => { root.render(jsx(sb.ProjectChatsPane, { sessionId: null, now: NOW_MS, ...p })) })
  await env.render(props)
  env.el = el
  env.tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })
  env.input = async (node, value) => {
    const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    set.call(node, value)
    await act(async () => { node.dispatchEvent(new dom.window.Event('input', { bubbles: true })) })
  }
  env.click = async node => act(async () => { node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
  env.cleanup = async () => {
    mock.host.request = savedRequest
    await act(async () => root.unmount())
    globalThis.window = saved.window; globalThis.document = saved.document
  }
  return env
}

test('new chat button: runs session.new in the tab of the sidebar project; disabled in another project tab', { timeout: 10000 }, async () => {
  const env = await mountProjPane()
  try {
    const btn = () => env.el.querySelector('button[data-sb-new-chat]')
    assert.ok(btn(), 'button present')
    assert.equal(btn().disabled, false)
    await env.click(btn())
    assert.deepEqual(env.ctx.actions, ['session.new'])
    mock.queryClient.setQueryData(projSessionsKey('p_site'), { project: { id: 'p_site', repos: [] } })
    await env.render({ projectId: 'p_site' })
    assert.equal(btn().disabled, true, 'disabled on another project')
    assert.ok(btn().getAttribute('title').includes('sol çubuk'), 'explains why')
    await env.click(btn())
    assert.deepEqual(env.ctx.actions, ['session.new'], 'no second run')
  } finally { await env.cleanup() }
})

test('new project form: path follows the name until edited; creates the folder, the project, then opens its tab', { timeout: 10000 }, async () => {
  const env = await mountProjPane(env => {
    env.restReply = (path, opts) => (path === '/project-folder' ? { path: '/Users/efe/Projeler/yeni haber', created: true } : {})
    env.requestReply = (method, params) => {
      if (method === 'projects.create') {
        env.list = { ...env.list, projects: [...env.list.projects, { id: 'p_new', name: params.name, archived: false }] }
        return { project: { id: 'p_new', name: params.name } }
      }
      if (method === 'projects.project_sessions' && params.project_id === 'p_new') return { project: { id: 'p_new', repos: [] } }
    }
  }, {})
  try {
    await env.click(env.el.querySelector('button[data-sb-new-project]'))
    const name = env.el.querySelector('input[data-sb-project-name]')
    const path = env.el.querySelector('input[data-sb-project-path]')
    assert.ok(name && path, 'form open')
    await env.input(name, 'yeni haber')
    assert.equal(path.value, '~/Projeler/yeni haber', 'default path follows the name')
    await env.input(path, '~/Projeler/ozel')
    await env.input(name, 'yeni haber 2')
    assert.equal(path.value, '~/Projeler/ozel', 'edited path is kept')
    await env.input(path, '~/Projeler/yeni haber')
    await env.input(name, 'yeni haber')
    await env.click(env.el.querySelector('button[data-sb-project-create]'))
    await env.tick(); await env.tick()
    assert.deepEqual(env.ctx.restCalls[0], ['/project-folder', { path: '~/Projeler/yeni haber' }])
    const create = env.requests.find(([m]) => m === 'projects.create')
    assert.deepEqual(create[1], { name: 'yeni haber', folders: ['/Users/efe/Projeler/yeni haber'], primary_path: '/Users/efe/Projeler/yeni haber' })
    assert.equal(env.el.querySelector('input[data-sb-project-name]'), null, 'form closed')
    const tab = tabOf(env.ctx, 'p_new')
    assert.ok(tab, 'new project opened in its own tab')
    assert.equal(tab.title, 'yeni haber')
    assert.ok(env.el.textContent.includes('AirPods karşılaştırma'), 'base stays Home')
  } finally { await env.cleanup() }
})

test('new project form: empty name blocks submit; a backend error stays in the form', { timeout: 10000 }, async () => {
  const env = await mountProjPane(env => {
    env.restReply = () => ({ path: '/Users/efe/Projeler/haber', created: false })
    env.requestReply = method => { if (method === 'projects.create') throw new Error("folder already belongs to project 'haber-akis'") }
  }, {})
  try {
    await env.click(env.el.querySelector('button[data-sb-new-project]'))
    assert.equal(env.el.querySelector('button[data-sb-project-create]').disabled, true, 'empty name')
    await env.input(env.el.querySelector('input[data-sb-project-name]'), 'haber')
    await env.click(env.el.querySelector('button[data-sb-project-create]'))
    await env.tick(); await env.tick()
    assert.ok(env.el.querySelector('input[data-sb-project-name]'), 'form stays open')
    assert.ok(env.el.textContent.includes('already belongs'), 'error shown')
    await env.click(env.el.querySelector('button[data-sb-project-cancel]'))
    assert.equal(env.el.querySelector('input[data-sb-project-name]'), null, 'cancel closes')
  } finally { await env.cleanup() }
})

test('Home base: new chat runs only while the sidebar is at Home (no active project)', { timeout: 10000 }, async () => {
  const env = await mountProjPane(env => { env.list = { ...PROJ_LIST, active_id: null } }, {})
  try {
    await env.tick()
    const select = env.el.querySelector('select[data-sb-project-picker]')
    assert.equal(select.options[0].value, '', 'placeholder first')
    assert.ok(![...select.options].some(o => o.value === sb.HOME_ID), 'Home is the base, not a picker entry')
    assert.ok(env.el.textContent.includes('AirPods karşılaştırma'))
    const btn = () => env.el.querySelector('button[data-sb-new-chat]')
    assert.equal(btn().disabled, false)
    await env.click(btn())
    assert.deepEqual(env.ctx.actions, ['session.new'])
    env.list = { ...PROJ_LIST, active_id: 'p_haber' }
    await env.act(async () => { mock.queryClient.setQueryData(PROJ_LIST_KEY, env.list); await new Promise(r => setTimeout(r, 30)) })
    assert.equal(btn().disabled, true, 'sidebar in a project → Home new chat blocked')
  } finally { await env.cleanup() }
})

test('delete chat: hover shows the button, first click asks, second click posts /delete-session with the profile and refetches', { timeout: 10000 }, async () => {
  const savedProfile = mock.host.state.profile
  mock.host.state.profile = { get: () => 'work', listen: () => () => {} }
  const env = await mountProjPane(env => {
    env.restReply = path => (path === '/delete-session' ? { ok: true, deleted_ids: ['s_html'] } : {})
  })
  try {
    await env.tick(); await env.tick()
    const row = () => env.el.querySelector('[data-session="s_html"]')
    assert.equal(row().querySelector('button[data-sb-delete-chat]'), null, 'hidden until hover')
    await env.act(async () => { row().dispatchEvent(new env.dom.window.MouseEvent('mouseover', { bubbles: true })) })
    const del = () => row().querySelector('button[data-sb-delete-chat]')
    assert.ok(del(), 'shown on hover')
    const opened = mock.calls.openSession.length
    await env.click(del())
    assert.ok(!env.ctx.restCalls.some(([p]) => p === '/delete-session'), 'first click only asks')
    assert.equal(del().textContent, sb.MESSAGES.tr.projDeleteYes)
    assert.equal(env.ctx.actions.length, 0, 'row did not open')
    const before = env.requests.filter(([m]) => m === 'projects.project_sessions').length
    await env.click(del())
    await env.tick()
    assert.deepEqual(env.ctx.restCalls.find(([p]) => p === '/delete-session'), ['/delete-session', { session_id: 's_html', profile: 'work' }])
    assert.ok(env.requests.filter(([m]) => m === 'projects.project_sessions').length > before, 'refetched')
    assert.equal(mock.calls.openSession.length, opened, 'delete never opens the chat')
  } finally { await env.cleanup(); mock.host.state.profile = savedProfile }
})

test('delete chat: a refused delete (live session) notifies and resets the row', { timeout: 10000 }, async () => {
  const env = await mountProjPane(env => {
    env.restReply = path => { if (path === '/delete-session') throw new Error('cannot delete an active session') }
  })
  try {
    const row = () => env.el.querySelector('[data-session="s_html"]')
    await env.act(async () => { row().dispatchEvent(new env.dom.window.MouseEvent('mouseover', { bubbles: true })) })
    const n = mock.calls.notify.length
    await env.click(row().querySelector('button[data-sb-delete-chat]'))
    await env.click(row().querySelector('button[data-sb-delete-chat]'))
    await env.tick()
    const note = mock.calls.notify.slice(n).find(x => x.message === sb.MESSAGES.tr.projDeleteFailed)
    assert.ok(note && note.detail.includes('active session'), 'notified with the reason')
    assert.notEqual(row().querySelector('button[data-sb-delete-chat]')?.textContent, sb.MESSAGES.tr.projDeleteYes, 'confirm reset')
  } finally { await env.cleanup() }
})


// ── project windows (a new Hermes window entered in the project; this window stays Home) ──────
const memStorage = (init = {}) => {
  const m = new Map(Object.entries(init))
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) }, m }
}
const fakeBridge = () => {
  const b = { opened: 0, sent: [], listeners: [] }
  b.openWindow = async () => { b.opened++; return { ok: true } }
  b.windowRelay = { send: msg => b.sent.push(msg), onMessage: fn => { b.listeners.push(fn); return () => {} } }
  return b
}

test('openProjectWindow: hands the project scope to the new window, opens it, remembers the old scope', () => {
  plugin.register(fakeCtx())
  const storage = memStorage({ [sb.SCOPE_KEY]: '__no_project__' })
  const bridge = fakeBridge()
  const timers = []
  const r = sb.openProjectWindow('p_site', { storage, bridge, now: 1000, setTimer: (fn, ms) => timers.push([fn, ms]) })
  assert.equal(r, 'opened')
  assert.equal(bridge.opened, 1)
  assert.equal(storage.getItem(sb.SCOPE_KEY), 'p_site', 'new window boots entered in the project')
  assert.deepEqual(JSON.parse(storage.getItem(sb.HANDOFF_KEY)), { pid: 'p_site', prev: '__no_project__', at: 1000 })
  // Safety net: if no window consumes the hand-off, the old scope comes back.
  assert.equal(timers.length, 1)
  timers[0][0]()
  assert.equal(storage.getItem(sb.SCOPE_KEY), '__no_project__')
  assert.equal(storage.getItem(sb.HANDOFF_KEY), null)
  assert.equal(sb.openProjectWindow(sb.HOME_ID, { storage, bridge, now: 2000, setTimer: () => {} }), 'opened', 'Home opens a Home window')
  assert.equal(storage.getItem(sb.SCOPE_KEY), sb.HOME_ID, "core's Home bucket scope")
  storage.removeItem(sb.HANDOFF_KEY)
  assert.equal(sb.openProjectWindow('p_x', { storage, bridge: {} }), null, 'no bridge → nothing')
})

test('consumeWindowHandoff: the new window restores the shared scope (or clears it) and learns its project', () => {
  const storage = memStorage({ [sb.SCOPE_KEY]: 'p_site', [sb.HANDOFF_KEY]: JSON.stringify({ pid: 'p_site', prev: null, at: 1000 }) })
  assert.equal(sb.consumeWindowHandoff({ storage, now: 3000 }), 'p_site')
  assert.equal(storage.getItem(sb.SCOPE_KEY), null, 'no previous scope → key removed')
  assert.equal(storage.getItem(sb.HANDOFF_KEY), null)
  assert.equal(sb.windowProjectId(), 'p_site')
  const s2 = memStorage({ [sb.SCOPE_KEY]: 'p_a', [sb.HANDOFF_KEY]: JSON.stringify({ pid: 'p_a', prev: 'p_b', at: 1000 }) })
  assert.equal(sb.consumeWindowHandoff({ storage: s2, now: 1000 + 120000 }), null, 'stale hand-off is not adopted')
  assert.equal(s2.getItem(sb.SCOPE_KEY), 'p_b', 'but the scope is still restored')
  assert.equal(sb.consumeWindowHandoff({ storage: memStorage() }), null)
  assert.equal(sb.windowProjectId(), null)
  // A plugin reload inside a project window keeps its project (this window's sessionStorage).
  const session = memStorage()
  sb.consumeWindowHandoff({ storage: memStorage({ [sb.HANDOFF_KEY]: JSON.stringify({ pid: 'p_k', prev: null, at: 1 }) }), session, now: 2 })
  assert.equal(sb.consumeWindowHandoff({ storage: memStorage(), session }), 'p_k', 'reload keeps the window project')
  sb.consumeWindowHandoff({ storage: memStorage() })
})

test('project window presence: an open window for the project blocks a second one with a notice; closing it frees it', () => {
  plugin.register(fakeCtx())
  const bridge = fakeBridge()
  sb.startWindowPresence(bridge)
  assert.deepEqual(bridge.sent.at(-1), { type: sb.RELAY_TYPE, op: 'query' }, 'asks who is open')
  bridge.listeners.forEach(fn => fn({ type: sb.RELAY_TYPE, op: 'open', pid: 'p_site', wid: 'w1' }))
  bridge.listeners.forEach(fn => fn({ type: 'other', op: 'open', pid: 'p_x', wid: 'w9' }))
  const storage = memStorage()
  const n = mock.calls.notify.length
  assert.equal(sb.openProjectWindow('p_site', { storage, bridge, setTimer: () => {} }), 'already')
  assert.equal(bridge.opened, 0)
  assert.ok(mock.calls.notify.slice(n).some(x => x.message === sb.MESSAGES.en.projWindowAlready || x.message === sb.MESSAGES.tr.projWindowAlready))
  assert.equal(sb.openProjectWindow('p_x', { storage, bridge, setTimer: () => {} }), 'opened', 'foreign relay messages ignored')
  bridge.listeners.forEach(fn => fn({ type: sb.RELAY_TYPE, op: 'closed', pid: 'p_site', wid: 'w1' }))
  storage.removeItem(sb.HANDOFF_KEY)
  assert.equal(sb.openProjectWindow('p_site', { storage, bridge, setTimer: () => {} }), 'opened')
})

test('a project window announces itself and answers queries', () => {
  plugin.register(fakeCtx())
  sb.consumeWindowHandoff({ storage: memStorage({ [sb.SCOPE_KEY]: 'p_site', [sb.HANDOFF_KEY]: JSON.stringify({ pid: 'p_site', prev: null, at: 5 }) }), now: 10 })
  const bridge = fakeBridge()
  sb.startWindowPresence(bridge)
  const opens = () => bridge.sent.filter(m => m.op === 'open' && m.pid === 'p_site')
  assert.equal(opens().length, 1, 'announced')
  bridge.listeners.forEach(fn => fn({ type: sb.RELAY_TYPE, op: 'query' }))
  assert.equal(opens().length, 2, 'answered the query')
  sb.consumeWindowHandoff({ storage: memStorage() })
})

test('base pane in a project window shows that project; the main window shows Home with window + tab pickers', () => {
  plugin.register(fakeCtx())
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROJ_LIST_KEY, PROJ_LIST)
  mock.queryClient.setQueryData(projSessionsKey(sb.HOME_ID), HOME)
  mock.queryClient.setQueryData(projSessionsKey('p_haber'), HABER)
  const savedWindow = globalThis.window
  globalThis.window = { hermesDesktop: fakeBridge() }
  try {
    const main = projPane({ sessionId: null })
    assert.ok(main.includes('data-sb-project-window'), 'window picker')
    assert.ok(main.includes(sb.MESSAGES.tr.projOpenWindow) && main.includes(sb.MESSAGES.tr.projOpenTab))
    sb.consumeWindowHandoff({ storage: memStorage({ [sb.HANDOFF_KEY]: JSON.stringify({ pid: 'p_haber', prev: null, at: 5 }) }), now: 10 })
    const inWin = projPane({ sessionId: null })
    assert.ok(inWin.includes('Google Play API anahtarı') && !inWin.includes('AirPods'), 'project rows in its window')
  } finally {
    globalThis.window = savedWindow
    sb.consumeWindowHandoff({ storage: memStorage() })
  }
  const noBridge = projPane({ sessionId: null })
  assert.ok(!noBridge.includes('data-sb-project-window'), 'no window picker without the desktop bridge')
})


test('Home window: window picker lists Home first; a Home window shows Home rows with New chat on; duplicate Home refused', () => {
  plugin.register({ ...fakeCtx(), runAction: () => ({ ok: true }) })
  mock.queryClient.setQueryData(SETTINGS_KEY, SETTINGS_TR)
  mock.queryClient.setQueryData(PROJ_LIST_KEY, PROJ_LIST) // sidebar of some window is in p_haber
  mock.queryClient.setQueryData(projSessionsKey(sb.HOME_ID), HOME)
  const savedWindow = globalThis.window
  globalThis.window = { hermesDesktop: fakeBridge() }
  try {
    const main = projPane({ sessionId: null })
    const win = main.slice(main.indexOf('data-sb-project-window'))
    const opts = [...win.slice(0, win.indexOf('</select>')).matchAll(/<option value="([^"]*)"/g)].map(m => m[1])
    assert.deepEqual(opts.slice(0, 3), ['', sb.HOME_ID, 'p_haber'], 'placeholder, Home, projects')
    const tabPick = main.slice(main.indexOf('data-sb-project-picker'))
    assert.ok(!tabPick.slice(0, tabPick.indexOf('</select>')).includes(`value="${sb.HOME_ID}"`), 'no Home tab')
    sb.consumeWindowHandoff({ storage: memStorage({ [sb.HANDOFF_KEY]: JSON.stringify({ pid: sb.HOME_ID, prev: 'p_haber', at: 5 }) }), now: 10 })
    const homeWin = projPane({ sessionId: null })
    assert.ok(homeWin.includes('AirPods karşılaştırma'), 'Home rows')
    assert.ok(!homeWin.includes(sb.MESSAGES.tr.projGone), 'not treated as a gone project')
    assert.ok(/data-sb-new-chat=""(?![^>]*disabled)/.test(homeWin), 'New chat enabled in the Home window')
  } finally {
    globalThis.window = savedWindow
    sb.consumeWindowHandoff({ storage: memStorage() })
  }
  const bridge = fakeBridge()
  sb.startWindowPresence(bridge)
  bridge.listeners.forEach(fn => fn({ type: sb.RELAY_TYPE, op: 'open', pid: sb.HOME_ID, wid: 'wh' }))
  const n = mock.calls.notify.length
  assert.equal(sb.openProjectWindow(sb.HOME_ID, { storage: memStorage(), bridge, setTimer: () => {} }), 'already')
  assert.ok(mock.calls.notify.slice(n).some(x => x.message === sb.MESSAGES.tr.projWindowHomeAlready || x.message === sb.MESSAGES.en.projWindowHomeAlready))
  bridge.listeners.forEach(fn => fn({ type: sb.RELAY_TYPE, op: 'closed', pid: sb.HOME_ID, wid: 'wh' }))
})


test('a project window picking its own project does not open a second window', () => {
  plugin.register(fakeCtx())
  sb.consumeWindowHandoff({ storage: memStorage({ [sb.HANDOFF_KEY]: JSON.stringify({ pid: 'p_site', prev: null, at: 5 }) }), now: 10 })
  try {
    const bridge = fakeBridge()
    const n = mock.calls.notify.length
    assert.equal(sb.openProjectWindow('p_site', { storage: memStorage(), bridge, setTimer: () => {} }), 'already')
    assert.equal(bridge.opened, 0)
    assert.ok(mock.calls.notify.slice(n).some(x => x.message === sb.MESSAGES.tr.projWindowAlready || x.message === sb.MESSAGES.en.projWindowAlready))
  } finally { sb.consumeWindowHandoff({ storage: memStorage() }) }
})
