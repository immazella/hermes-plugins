// incele vaka sayfasını tüm ayar kombinasyonlarında açar, beklenen/gerçek sonucunu yazar ve ekran görüntüsü alır.
// Kullanım: node tools/preview/session-board/shoot-incele.mjs [çıktı klasörü]
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const agent = process.env.HERMES_AGENT_ROOT || path.join(os.homedir(), '.hermes', 'hermes-agent')
const { chromium } = createRequire(path.join(agent, 'package.json'))('playwright')
const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'incele-shots'))
fs.mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 820 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', e => errors.push(e.message))
let failed = 0
for (const view of ['list', 'board']) {
  for (const theme of ['light', 'dark']) {
    for (const mode of ['short', 'long']) {
      for (const activity of ['on', 'off']) {
        const q = new URLSearchParams({ view, mode, activity, theme })
        await page.goto(pathToFileURL(path.join(here, 'incele.html')).href + '?' + q)
        let result = ''
        if (view === 'list') {
          await page.waitForFunction(() => document.body.dataset.result, null, { timeout: 5000 })
          result = await page.evaluate(() => document.body.dataset.result)
          const bad = await page.$$eval('td', tds => tds.map(t => t.textContent).filter(t => t.startsWith('✗')))
          if (!result.startsWith(result.split('/')[1] + '/')) failed++
          if (bad.length) console.log('  ✗', bad.join(' | '))
        } else {
          await page.waitForTimeout(700)
        }
        const name = `${view}-${theme}-${mode}-${activity}.png`
        await page.screenshot({ path: path.join(outDir, name) })
        console.log(name, result)
      }
    }
  }
}
await browser.close()
if (errors.length) console.log('pageerror:', errors)
console.log(failed ? `BAŞARISIZ kombinasyon: ${failed}` : 'tüm kombinasyonlar beklenenle aynı', '→', outDir)
process.exit(failed || errors.length ? 1 : 0)
