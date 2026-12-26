// Explicit sample import. Neither the UI nor the agent loads these examples on a blank canvas.
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { seed } from './shoot18-sample.mjs'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  await page.route('**/api/**', (r) => {
    const u = new URL(r.request().url())
    if (
      u.origin !== 'http://127.0.0.1:8799' ||
      (/\/(executions|runs|generations)(\/|$)/.test(u.pathname) && r.request().method() === 'POST')
    )
      return r.abort()
    return r.continue()
  })
  const name = process.argv[2] || '近卫阿米娅 · 漫展场照'
  const base = 'http://127.0.0.1:8799/v19.html#/creative/canvases/'
  await page.goto('http://127.0.0.1:8799/v19.html')
  await page.locator('.bk-launch').waitFor()
  const existing = await page.evaluate(
    async (name) =>
      (await (await import('/src/shootexpo/data.ts')).projectList()).find((p) => p.name === name)
        ?.default_canvas_id,
    name,
  )
  if (existing) console.log('已保留原项目', base + existing + '?sketch=all')
  else {
    const { c } = await seed(page, name, 19)
    await page.goto(base + c)
    await page.locator('.bk-launch').waitFor()
    const inputs = JSON.parse(
      readFileSync(new URL('../../docs/prototypes/creative-workspace/v19/studies.json', import.meta.url)),
    )
    await page.evaluate(
      async ({ inputs, c }) => {
        const { placeSketch } = await import('/src/shootvisual/place.ts')
        const { attach } = await import('/src/shootvisual/visual.ts')
        const refs = []
        for (const [i, v] of inputs.entries()) {
          const id = await placeSketch(c, v)
          const saved = await attach(c, id, { ...v, id: '', parent: i === 2 ? refs[1] : undefined })
          refs.push(saved.id)
        }
      },
      { c, inputs },
    )
    console.log(base + c + '?sketch=all')
  }
} finally {
  await browser.close()
}
