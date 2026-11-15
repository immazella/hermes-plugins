// Opens the "review" badge case page (review-badge.html) in every settings combination and language, prints the
// expected-vs-actual result of the list view and takes a screenshot of each combination.
// Usage: node tools/preview/session-board/shoot-review-badge.mjs [output dir] [en|tr|all]   (default: $TMPDIR/review-badge-shots, all)
// Languages: en → ?system=en&locale=en, tr → ?system=tr&locale=tr (both with the language setting on Auto, which follows
// the backend's system_language). Extra list checks (with `all`): the manual override (lang=tr on an English system,
// lang=en on a Turkish one), Auto preferring the system language over the app locale (system=tr, locale=en), and the
// app-locale fallback of an older backend without system_language (system=none, locale=tr).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const agent = process.env.HERMES_AGENT_ROOT || path.join(os.homedir(), '.hermes', 'hermes-agent')
const { chromium } = createRequire(path.join(agent, 'package.json'))('playwright')
const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'review-badge-shots'))
const which = process.argv[3] || 'all'
if (!['en', 'tr', 'all'].includes(which)) { console.error('language must be en, tr or all'); process.exit(2) }
const langs = which === 'all' ? ['en', 'tr'] : [which]
fs.mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 820 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', e => errors.push(e.message))
const summary = {}
let failed = 0

async function run(params, name) {
  await page.goto(pathToFileURL(path.join(here, 'review-badge.html')).href + '?' + new URLSearchParams(params))
  let result = ''
  if (params.view === 'list') {
    await page.waitForFunction(() => document.body.dataset.result, null, { timeout: 5000 })
    result = await page.evaluate(() => `${document.body.dataset.result} (${document.body.dataset.lang})`)
    const [pass, total] = result.split(' ')[0].split('/')
    if (pass !== total) failed++
    const bad = await page.$$eval('td', tds => tds.map(t => t.textContent).filter(t => t.startsWith('✗')))
    if (bad.length) console.log('  ✗', bad.join(' | '))
  } else {
    await page.waitForTimeout(700)
  }
  await page.screenshot({ path: path.join(outDir, name) })
  console.log(name, result)
  return result
}

for (const lang of langs) {
  const results = []
  for (const view of ['list', 'board']) {
    for (const theme of ['light', 'dark']) {
      for (const mode of ['short', 'long']) {
        for (const activity of ['on', 'off']) {
          const r = await run({ view, mode, activity, theme, system: lang, locale: lang, lang: 'auto' }, `${lang}-${view}-${theme}-${mode}-${activity}.png`)
          if (r) results.push(r)
        }
      }
    }
  }
  summary[lang] = results
}
if (which === 'all') {
  summary.override = [
    await run({ view: 'list', mode: 'short', activity: 'on', theme: 'light', system: 'en', locale: 'en', lang: 'tr' }, 'override-system-en-lang-tr.png'),
    await run({ view: 'list', mode: 'long', activity: 'on', theme: 'light', system: 'tr', locale: 'tr', lang: 'en' }, 'override-system-tr-lang-en.png')
  ]
  summary.auto = [
    await run({ view: 'list', mode: 'short', activity: 'on', theme: 'light', system: 'tr', locale: 'en', lang: 'auto' }, 'auto-system-tr-locale-en.png'),
    await run({ view: 'list', mode: 'short', activity: 'on', theme: 'light', system: 'none', locale: 'tr', lang: 'auto' }, 'auto-oldbackend-locale-tr.png')
  ]
}
await browser.close()
for (const [k, v] of Object.entries(summary)) console.log(`${k}: ${v.join(', ')}`)
if (errors.length) console.log('pageerror:', errors)
console.log(failed ? `FAILED combinations: ${failed}` : 'all combinations match the expected text', '→', outDir)
process.exit(failed || errors.length ? 1 : 0)
