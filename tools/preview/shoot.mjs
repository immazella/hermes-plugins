// Capture README screenshots from the preview harnesses (demo data, mock SDK).
// Usage: node tools/preview/shoot.mjs [session-board|audit-center|all] [en|tr]   (defaults: all, en)
// en writes the README file names (board.png, costs.png, …); tr writes the same names with a -tr suffix (board-tr.png, …).
// The language comes from the computer's system language the mock backend reports (?system=en|tr → session-board
// `system_language`, audit-center `meta.system_lang` / GET /locale) with the plugins' language setting on Auto;
// the app locale (?locale=) and the browser locale match it so the host chrome is in the same language.
// Build the bundles first (node tools/preview/session-board/build.cjs, node tools/preview/audit-center/build.cjs).
// Needs playwright + chromium from a hermes-agent checkout (HERMES_AGENT_ROOT, default ~/.hermes/hermes-agent).
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..', '..')
const agent = process.env.HERMES_AGENT_ROOT || path.join(os.homedir(), '.hermes', 'hermes-agent')
const require = createRequire(path.join(agent, 'package.json'))
const { chromium } = require('playwright')

const which = process.argv[2] || 'all'
const lang = process.argv[3] || 'en'
if (!['all', 'session-board', 'audit-center'].includes(which) || !['en', 'tr'].includes(lang)) {
  console.error('usage: node tools/preview/shoot.mjs [session-board|audit-center|all] [en|tr]')
  process.exit(2)
}

// UI labels clicked or matched per language (from the MESSAGES catalogs in each desktop/plugin.js).
const LABELS = {
  en: {
    subagents: 'Subagents', groupRisk: 'Risk', waitingOnMe: 'Waiting on me',
    tabs: [['Costs', 'costs'], ['Operations', 'operations'], ['Permissions & approvals', 'approvals'], ['Reports', 'reports']],
    exportCsv: 'Export as CSV'
  },
  tr: {
    subagents: 'Alt ajanlar', groupRisk: 'Risk', waitingOnMe: 'Beni bekleyenler',
    tabs: [['Maliyetler', 'costs'], ['İşlem Geçmişi', 'operations'], ['Yetkiler ve Onaylar', 'approvals'], ['Raporlar', 'reports']],
    exportCsv: 'CSV Olarak Dışa Aktar'
  }
}[lang]

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1600, height: 760 }, deviceScaleFactor: 2, locale: lang === 'tr' ? 'tr-TR' : 'en-US' })
const errors = []
page.on('pageerror', e => { errors.push(e.message); console.error('pageerror', e.message) })
const wait = (ms, p = page) => p.waitForTimeout(ms)
const suffix = lang === 'en' ? '' : `-${lang}`
const written = []
const out = (plugin, name) => {
  const file = path.join(repo, plugin, 'docs', 'screenshots', name.replace(/\.png$/, `${suffix}.png`))
  written.push(file)
  return file
}
const url = (plugin, file, query = {}) =>
  pathToFileURL(path.join(here, plugin, file)).href + '?' + new URLSearchParams({ system: lang, locale: lang, ...query })

async function open(plugin, query = {}, p = page) {
  await p.goto(url(plugin, 'index.html', query))
  await wait(600, p)
}

if (which === 'all' || which === 'session-board') {
  const P = 'session-board'
  await open(P)
  await page.screenshot({ path: out(P, 'board.png') })
  console.log('board')

  // card with subagents
  const card = page.locator('[role=button]', { hasText: LABELS.subagents }).first()
  await card.screenshot({ path: out(P, 'subagents.png') })
  console.log('subagents')

  // grouping by risk
  await page.getByRole('combobox').first().click()
  await wait(200)
  await page.getByRole('option', { name: LABELS.groupRisk, exact: true }).click()
  await wait(400)
  await page.screenshot({ path: out(P, 'group-risk.png') })
  console.log('group-risk')

  // waiting on me
  await open(P)
  await page.getByRole('button', { name: LABELS.waitingOnMe }).click()
  await wait(400)
  await page.screenshot({ path: out(P, 'waiting-on-me.png') })
  console.log('waiting-on-me')

  // Row badge hover panel + menu: the badge-panel.html harness shows data derived by the real core (gen-badge-panel-data.py).
  // The hover panel opens after HOVER_OPEN_MS (250 ms) of real pointer hover and stays open inside the panel.
  const tip = await browser.newPage({ viewport: { width: 860, height: 640 }, deviceScaleFactor: 2, locale: lang === 'tr' ? 'tr-TR' : 'en-US' })
  tip.on('pageerror', e => { errors.push(e.message); console.error('pageerror', e.message) })
  const tipUrl = url(P, 'badge-panel.html', { theme: 'light' })
  await tip.goto(tipUrl)
  await wait(600, tip)
  const box = await tip.locator('[data-row="p-kanban"] button').first().boundingBox()
  await tip.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await tip.waitForSelector('[data-sb-tip]', { timeout: 3000 })
  await wait(300, tip)
  await tip.screenshot({ path: out(P, 'badge-tooltip.png') })
  console.log('badge-tooltip')
  await tip.goto(tipUrl)
  await wait(600, tip)
  await tip.locator('[data-row="p-kanban"] button').first().click()
  await wait(500, tip)
  await tip.screenshot({ path: out(P, 'badge-menu.png') })
  console.log('badge-menu')
  await tip.close()

  // settings: a taller viewport so the whole form (language … save button) fits in one shot
  await page.setViewportSize({ width: 1600, height: 1100 })
  await open(P, { view: 'settings' })
  const formHeight = await page.evaluate(() => Math.ceil(document.querySelector('main > div').scrollHeight))
  await page.screenshot({ path: out(P, 'settings.png'), clip: { x: 290, y: 0, width: 900, height: Math.min(formHeight + 8, 1100) } })
  await page.setViewportSize({ width: 1600, height: 760 })
  console.log('settings')
}

if (which === 'all' || which === 'audit-center') {
  const P = 'audit-center'
  await open(P)
  for (const [label, file] of LABELS.tabs) {
    await page.getByText(label, { exact: true }).first().click()
    await wait(500)
    if (file === 'reports') {
      await page.getByText(LABELS.exportCsv, { exact: true }).click()
      await wait(700)
    }
    await page.screenshot({ path: out(P, `${file}.png`), fullPage: true })
    console.log(file)
  }
}

await browser.close()
console.log('written:\n' + written.map(f => '  ' + path.relative(repo, f)).join('\n'))
if (errors.length) {
  console.error(`pageerror count: ${errors.length}`)
  process.exit(1)
}
