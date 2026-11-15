// Capture README screenshots from the preview harnesses (demo data, mock SDK).
// Usage: node tools/preview/shoot.mjs [session-board|audit-center|all]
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
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1600, height: 760 }, deviceScaleFactor: 2 })
page.on('pageerror', e => console.error('pageerror', e.message))
const wait = ms => page.waitForTimeout(ms)
const out = (plugin, name) => path.join(repo, plugin, 'docs', 'screenshots', name)

async function open(plugin, query = '') {
  const url = pathToFileURL(path.join(here, plugin, 'index.html')).href + query
  await page.goto(url)
  await wait(600)
}

if (which === 'all' || which === 'session-board') {
  const P = 'session-board'
  await open(P)
  await page.screenshot({ path: out(P, 'board.png') })
  console.log('board')

  // card with subagents
  const card = page.locator('[role=button]', { hasText: 'Alt ajanlar' }).first()
  await card.screenshot({ path: out(P, 'subagents.png') })
  console.log('subagents')

  // grouping by risk
  await page.getByRole('combobox').first().click()
  await wait(200)
  await page.getByRole('option', { name: 'Risk' }).click()
  await wait(400)
  await page.screenshot({ path: out(P, 'group-risk.png') })
  console.log('group-risk')

  // waiting on me
  await open(P)
  await page.getByRole('button', { name: 'Beni bekleyenler' }).click()
  await wait(400)
  await page.screenshot({ path: out(P, 'waiting-on-me.png') })
  console.log('waiting-on-me')

  // row badge tooltip + menu
  await open(P)
  const badge = page.locator('aside span[style*="inline-flex"]').nth(5)
  await badge.hover()
  await wait(500)
  await page.screenshot({ path: out(P, 'badge-tooltip.png'), clip: { x: 0, y: 0, width: 720, height: 520 } })
  console.log('badge-tooltip')
  await badge.click()
  await wait(500)
  await page.screenshot({ path: out(P, 'badge-menu.png'), clip: { x: 0, y: 0, width: 820, height: 860 } })
  console.log('badge-menu')

  await open(P, '?view=settings')
  await page.screenshot({ path: out(P, 'settings.png'), clip: { x: 290, y: 0, width: 900, height: 760 } })
  console.log('settings')
}

if (which === 'all' || which === 'audit-center') {
  const P = 'audit-center'
  const tabs = [['Maliyetler', 'costs'], ['İşlem Geçmişi', 'operations'], ['Yetkiler ve Onaylar', 'approvals'], ['Raporlar', 'reports']]
  await open(P)
  for (const [label, file] of tabs) {
    await page.getByText(label, { exact: true }).first().click()
    await wait(500)
    if (file === 'reports') {
      await page.getByText('CSV Olarak Dışa Aktar', { exact: true }).click()
      await wait(700)
    }
    await page.screenshot({ path: out(P, `${file}.png`), fullPage: true })
    console.log(file)
  }
}

await browser.close()
