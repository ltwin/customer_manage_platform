// Read an existing demo without submitting a run or adopting any shot.
// node scripts/shoot25.e2e.mjs '<review URL>' '<blank URL>'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const [review, blank] = process.argv.slice(2)
for (const url of [review, blank])
  assert.ok(url.startsWith('http://127.0.0.1:8805/v25.html#/creative/canvases/'))
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1160 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/api/**', (route) => {
    const req = route.request()
    if (
      req.method() === 'POST' &&
      /\/(runs|generations|executions|commands)(\/|$)/.test(new URL(req.url()).pathname)
    ) {
      errors.push('Unexpected request')
      return route.abort()
    }
    return route.continue()
  })
  await page.addInitScript(() => localStorage.setItem('creative-scene:first-run-seen', '1'))
  page.setDefaultTimeout(13000)
  const agent = page.locator('.cc-agent-panel')
  const click = (root, name) => root.getByRole('button', { name, exact: true }).first().click()
  await page.goto(review)
  const card = agent.locator('.pc-choices').last()
  await card.waitFor()
  const facts = agent.locator('.sd-source').first()
  await facts.locator('summary').click()
  assert.equal(await facts.locator('section strong').count(), 3)
  assert.match(await facts.innerText(), /取自 阿米娅/)
  await facts.locator('summary').click()
  const nav = agent.locator('.sd-versions').last()
  await click(nav, '原稿')
  await card
    .getByText(/暂无独立审片意见/)
    .first()
    .waitFor()
  await click(nav, '修订 1')
  const note = card.locator('details.sd-review')
  await note
    .getByText(/独立审片意见/)
    .first()
    .waitFor()
  await note.locator('summary').click()
  assert.equal(await note.locator('.sd-suggestion').count(), 2)
  assert.match(await note.innerText(), /后手/)
  assert.match(await note.innerText(), /前膝/)
  assert.equal(await card.locator('.pc-grid button[aria-pressed=true]').count(), 0)
  await card.locator('.pc-grid img').nth(1).waitFor()
  await card.locator('.pc-grid img').evaluateAll((imgs) => Promise.all(imgs.map((i) => i.decode())))
  if (process.env.SHOOT25_CAPTURE) {
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(450)
    await card.screenshot({ path: process.env.SHOOT25_CAPTURE })
  }
  await note.locator('summary').click()
  await card.locator('.pc-grid button').nth(1).click()
  await card.getByRole('button', { name: '采用 B 版' }).waitFor()
  await click(card, '调整')
  const studio = page.locator('.pc-camera')
  await studio.getByText('试摆 · B', { exact: true }).waitFor()
  const y = studio.getByRole('slider', { name: '高度', exact: true })
  const before = await y.inputValue()
  await y.press('ArrowRight')
  const moved = await y.inputValue()
  assert.notEqual(moved, before)
  await studio.getByText('试摆 · B', { exact: true }).click()
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(350)
  assert.equal(await y.inputValue(), before)
  await click(studio, '重做')
  assert.equal(await y.inputValue(), moved)
  await click(studio, '一键还原')
  await page.waitForTimeout(250)
  assert.equal(await y.inputValue(), before)
  console.log(
    'Verified source notes, revisions, independent review, hand adjustment, undo, redo and reset',
    before,
    moved,
  )
  await page.reload()
  await agent
    .getByText(/独立审片意见/)
    .first()
    .waitFor()
  await click(agent, '沿用这个方向')
  const dir = agent.locator('.sd-directions').first()
  await click(dir, '修改')
  await click(dir, '加一镜')
  await dir.getByLabel('第2镜画幅').selectOption('4:5')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  for (const el of [dir, card, facts]) {
    const [width, full] = await el.evaluate((e) => [e.clientWidth, e.scrollWidth])
    assert.ok(width > 0 && width + 1 >= full, el.toString() + ' overflow ' + full + '/' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.goto(blank)
  await click(agent, '近卫阿米娅 · 漫展场照')
  await agent.getByText('Cosplay 拍摄协作', { exact: true }).first().waitFor()
  assert.deepEqual(errors, [])
  console.log('Verified mixed framing, 390 px width and fresh conversation without dispatch')
} finally {
  await browser.close()
}
