// Read-only replay of the V27 three-shot evidence. Never start or resume a model run.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
const url = process.argv[2]
assert.ok(url.startsWith('http://127.0.0.1:8807/v27.html#/creative/canvases/'))
const dir = '../var/v27/qa'
mkdirSync(dir, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 930 } })
  p.setDefaultTimeout(14000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('**/api/**', (r) => {
    const req = r.request()
    const u = new URL(req.url())
    if (
      u.origin !== 'http://127.0.0.1:8807' ||
      (req.method() === 'POST' &&
        /\/(runs|executions|generations|commands|selection|results|reference-choice)(\/|$)/.test(u.pathname))
    ) {
      errors.push(u.pathname)
      return r.abort()
    }
    return r.continue()
  })
  const path = (name) => dir + '/' + name + '.jpg'
  const panel = p.locator('.cc-agent-panel').first()
  const shots = panel.locator('.rs-planner article')
  await p.goto(url)
  await shots.nth(2).waitFor()
  assert.equal(await shots.count(), 3)
  await p.screenshot({ path: path('final'), quality: 92 })
  const ids = [
    [11, 11, 10],
    [2, 14, 14],
    [10, 18, 15],
  ]
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 930 })
    await p.waitForTimeout(330)
    for (let i = 0; i < 3; i++) {
      const row = shots.nth(i)
      const summary = row.locator('.rs-evidence summary')
      await summary.click()
      const samples = row.locator('.rs-sample')
      await samples.locator('button').nth(2).waitFor()
      assert.equal(await samples.count(), 3)
      assert.ok(await row.evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
      await row.screenshot({ path: path('shot' + i + '-' + width), quality: 94 })
      for (let j = 0; j < 3; j++) {
        const ref = samples.nth(j)
        assert.ok((await ref.innerText()).includes('#' + ids[i][j]))
        await ref.locator('button').click()
        const reader = p.getByRole('dialog', { name: '视觉参考' })
        await reader.waitFor()
        assert.match(
          await reader.locator('.vs-source a').getAttribute('href'),
          /^https:\/\/www\.xiaohongshu\.com\/explore\//,
        )
        assert.ok(
          await reader
            .locator('.vs-display .vs-tile')
            .evaluate((e) => getComputedStyle(e).backgroundImage.includes('data:image/png')),
        )
        assert.ok(await reader.evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
        await reader.getByRole('button', { name: '关闭对照' }).click()
      }
      await summary.click()
    }
    const log = panel.locator('.vs-log').first()
    await log.locator('summary').click()
    await log.locator('.vs-query').nth(1).waitFor()
    assert.match(await log.innerText(), /2 组.*推荐 8 张/)
    await log.screenshot({ path: path('panel-' + width), quality: 94 })
    await log.locator('.vs-query').first().click()
    const reader = p.locator('.vs-reader')
    assert.equal(await reader.locator('.vs-grid button').count(), 20)
    await reader.locator('.vs-grid button').nth(10).click()
    await p.screenshot({ path: path('inspect' + width), quality: 88 })
    await p.getByRole('button', { name: '关闭对照' }).click()
    await log.locator('summary').click()
    console.log(width, '3 shots · 9 sources · 2 searches')
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
