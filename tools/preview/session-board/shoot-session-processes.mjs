// Screenshots the background processes pane preview (session-processes.html) in tr/en × light/dark, then clicks
// Open and Stop on the running row.
// Usage: node tools/preview/session-board/shoot-session-processes.mjs [output dir]
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const agent = process.env.HERMES_AGENT_ROOT || path.join(os.homedir(), '.hermes', 'hermes-agent')
const { chromium } = createRequire(path.join(agent, 'package.json'))('playwright')
const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'session-processes-shots'))
fs.mkdirSync(outDir, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1000, height: 360 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', e => errors.push(e.message))
for (const lang of ['tr', 'en']) {
  for (const theme of ['light', 'dark']) {
    await page.goto(pathToFileURL(path.join(here, 'session-processes.html')).href + `?lang=${lang}&theme=${theme}`)
    await page.waitForSelector('button')
    const file = path.join(outDir, `session-processes-${lang}-${theme}.png`)
    await page.screenshot({ path: file })
    console.log(file)
  }
}
await page.click('button:text-is("Open")')
await page.waitForFunction(() => document.getElementById('acted')?.textContent.startsWith('open'))
console.log('open →', await page.textContent('#acted'))
await page.click('button:text-is("Stop")')
await page.waitForFunction(() => document.getElementById('acted')?.textContent.startsWith('stop'))
console.log('stop →', await page.textContent('#acted'))
await browser.close()
if (errors.length) { console.error(errors); process.exit(1) }
