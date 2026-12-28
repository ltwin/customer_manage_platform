// Read the isolated four-shot acceptance conversation without dispatching new work.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
const url = process.argv[2]
assert.ok(url.startsWith('http://127.0.0.1:8808/v28.html#/creative/canvases/'))
const dir = '../var/v28/qa'
mkdirSync(dir, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage({ viewport: { width: 1440, height: 960 } })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
await p.route('**/api/**', (r) => {
  const u = new URL(r.request().url())
  if (
    r.request().method() === 'POST' &&
    /\/(runs|executions|social|generations|commands|reference-choice)(\/|$)/.test(u.pathname)
  )
    return r.abort()
  return r.continue()
})
p.setDefaultTimeout(16000)
try {
  await p.goto(url)
  const panel = p.locator('.cc-agent-panel').first()
  const receipt = panel.locator('.sp-shared').first()
  await receipt.locator('img').nth(3).waitFor()
  assert.equal(await receipt.locator('img').count(), 4)
  const capture = (name) => p.screenshot({ path: dir + '/' + name + '.jpg', quality: 92 })
  const shots = panel.locator('.rs-planner').last().locator('article')
  await shots.nth(3).waitFor()
  await p.waitForTimeout(800)
  console.log('directions', await panel.locator('.rs-planner').count())
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 945 })
    await p.waitForTimeout(270)
    assert.equal(await shots.count(), 4)
    for (const [index, no] of [2, 4, 1, 3].entries()) {
      const part = shots.nth(index).locator('.rs-evidence')
      assert.match(await part.textContent(), new RegExp('图 ' + no))
      await part.locator('summary').click()
      const thumb = part.locator('.sp-used img').first()
      await thumb.waitFor()
      assert.ok(await thumb.evaluate((i) => i.naturalWidth > 0 || i.src.length > 0))
      if (index === 1) {
        await part.evaluate((x) => x.scrollIntoView({ block: 'center' }))
        await p.waitForTimeout(400)
        await capture('shot-' + width)
      }
      await part.locator('summary').click()
    }
    await receipt.evaluate((x) => x.scrollIntoView({ block: 'center' }))
    await p.waitForTimeout(300)
    await capture('receipt-' + width)
    await panel.locator('.sp-event button.sp-main').first().click()
    await p.locator('.sp-window').waitFor()
    assert.ok(await p.locator('.sp-window').evaluate((d) => d.scrollWidth <= d.clientWidth))
    await p.locator('.sp-window header>button').click()
  }
  assert.deepEqual(errors, [])
  console.log('4 node previews and all four shot references at 1440 and 390 · OK')
} catch (e) {
  console.log(errors, (await p.locator('body').innerText()).slice(-490))
  await p.screenshot({ path: dir + '/replay-error.jpg' })
  throw e
} finally {
  await b.close()
}
