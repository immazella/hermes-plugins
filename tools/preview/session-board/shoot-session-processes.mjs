// Screenshots the background processes pane preview (session-processes.html) in tr/en × light/dark (+ the empty
// state), then clicks "This session", Open and Stop.
// Usage: node tools/preview/session-board/shoot-session-processes.mjs [output dir]
// The README screenshot is session-processes-tr-light.png (copy it to session-board/docs/screenshots/session-processes.png).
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
const page = await browser.newPage({ viewport: { width: 760, height: 700 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', e => errors.push(e.message))
const url = q => pathToFileURL(path.join(here, 'session-processes.html')).href + q
const shot = async name => {
  const box = await page.locator('#panel').boundingBox()
  const file = path.join(outDir, `${name}.png`)
  await page.screenshot({ path: file, clip: { x: box.x - 20, y: box.y - 20, width: box.width + 40, height: box.height + 40 } })
  console.log(file)
}
for (const lang of ['tr', 'en']) {
  for (const theme of ['light', 'dark']) {
    await page.goto(url(`?lang=${lang}&theme=${theme}`))
    await page.waitForSelector('[data-proc]')
    await shot(`session-processes-${lang}-${theme}`)
  }
  await page.goto(url(`?lang=${lang}&theme=light&empty=1`))
  await page.waitForSelector('#panel button')
  await shot(`session-processes-${lang}-empty`)
}
await page.goto(url('?lang=en&theme=light'))
await page.waitForSelector('[data-proc]')
await page.click('button:text-is("This session")')
const visible = await page.$$eval('[data-proc]', rows => rows.map(r => r.getAttribute('data-proc')))
console.log('this session →', visible.join(' '))
if (visible.some(id => !/^proc_[abc]/.test(id))) errors.push(`filter leaked: ${visible}`)
await page.click('button:text-is("All")')
await page.click('[data-proc="proc_a1"] button:text-is("Open :8765")')
await page.waitForFunction(() => document.getElementById('acted')?.textContent.startsWith('open'))
console.log('open →', await page.textContent('#acted'))
await page.click('[data-proc="proc_i1"] button:text-is("Stop")')
await page.waitForFunction(() => document.getElementById('acted')?.textContent.startsWith('stop'))
const stopped = await page.textContent('#acted')
console.log('stop →', stopped)
if (!stopped.includes('/processes/s-insta/stop')) errors.push(`stop went to the wrong session: ${stopped}`)
await browser.close()
if (errors.length) { console.error(errors); process.exit(1) }
