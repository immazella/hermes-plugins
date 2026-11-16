// Screenshots the session files pane preview (session-files.html) in tr/en × light/dark and clicks one row.
// Usage: node tools/preview/session-board/shoot-session-files.mjs [output dir]
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const agent = process.env.HERMES_AGENT_ROOT || path.join(os.homedir(), '.hermes', 'hermes-agent')
const { chromium } = createRequire(path.join(agent, 'package.json'))('playwright')
const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'session-files-shots'))
fs.mkdirSync(outDir, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1250, height: 360 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', e => errors.push(e.message))
for (const lang of ['tr', 'en']) {
  for (const theme of ['light', 'dark']) {
    await page.goto(pathToFileURL(path.join(here, 'session-files.html')).href + `?lang=${lang}&theme=${theme}`)
    await page.waitForSelector('[role=button]')
    const file = path.join(outDir, `session-files-${lang}-${theme}.png`)
    await page.screenshot({ path: file })
    console.log(file)
  }
}
await page.click('text=files.py')
await page.waitForFunction(() => document.getElementById('opened')?.textContent.includes('files.py'))
console.log('click →', await page.textContent('#opened'))
await page.click('text=eski-cikti.png')
await page.waitForTimeout(200)
console.log('missing row click ignored:', !(await page.textContent('#opened')).includes('eski-cikti'))
await browser.close()
if (errors.length) { console.error(errors); process.exit(1) }
