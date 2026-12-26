// Renders the pack against the same authenticated, installed mannequin as the demo.
import { chromium } from 'playwright'
import { writeFileSync, mkdirSync } from 'node:fs'
const base = process.env.SHOOT_PROOF_URL || 'http://127.0.0.1:8791/v11.html'
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const page = await browser.newPage()
const dir = '../var/v11/previews'
mkdirSync(dir, { recursive: true })
page.on('console', (m) => {
  if (m.type() === 'error') console.error(m.text().slice(0, 240))
})
page.on('pageerror', (e) => console.error(e.message))
await page.route(/\/(runs|executions)$/, (r) => r.abort())
try {
  await page.goto(base)
  await page.locator('.pr-desk').waitFor()
  async function run([first, last, angle, scale]) {
    await page.reload()
    await page.locator('.pr-desk').waitFor()
    const result = await page.evaluate(
      async ([a, b, c, s]) => {
        const { sheet, count } = await import('/scripts/poses/proof.ts')
        const items = Array.from({ length: count }, (_, i) => i + 1).filter(
          (i) => i >= Number(a || 1) && i <= Number(b || count),
        )
        return sheet(
          items,
          c && c !== 'hero' && c !== 'gallery' && c !== 'ink' ? Number(c) : undefined,
          Number(s || 340),
          c === 'gallery',
          c === 'ink',
        )
      },
      [first, last, angle, scale],
    )
    const out =
      dir + (angle === 'gallery' ? '/pose-sheet' : '/poses-' + (first || 1) + '-' + (angle || 'hero'))
    writeFileSync(out + '.jpg', Buffer.from(result.url.split(',')[1], 'base64'))
    writeFileSync(out + '.json', JSON.stringify(result.report))
    console.log(out, JSON.stringify(result.report))
  }
  if (process.argv[2] === '--interactive') {
    const { createInterface } = await import('node:readline')
    console.log('ready')
    for await (const line of createInterface({ input: process.stdin })) {
      if (line === 'end') break
      try {
        await run(line.split(' '))
      } catch (e) {
        console.error(e.message)
      }
      console.log('ready')
    }
    process.stdin.pause()
  } else await run(process.argv.slice(2))
} finally {
  await browser.close()
}
