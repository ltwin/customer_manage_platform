// Replay only. No new conversation runs, uploads, edits, or generation.
// node scripts/shoot26.e2e.mjs 'http://127.0.0.1:8806/v26.html#...&compare=1' '<plan link>' '<empty link>'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const [compare, plan, blank] = process.argv.slice(2)
for (const url of [compare, plan, blank])
  assert.ok(url.startsWith('http://127.0.0.1:8806/v26.html#/creative/canvases/'))
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  page.setDefaultTimeout(16000)
  const issues = []
  page.on('pageerror', (e) => issues.push(e.message))
  await page.route('**/api/**', (route) => {
    const r = route.request()
    const u = new URL(r.url())
    if (
      u.origin !== 'http://127.0.0.1:8806' ||
      (r.method() === 'POST' &&
        /\/(runs|executions|generations|commands|selection|results)(\/|$)/.test(u.pathname))
    ) {
      issues.push(u.pathname)
      return route.abort()
    }
    return route.continue()
  })
  await page.addInitScript(() => localStorage.setItem('creative-scene:first-run-seen', '1'))
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).first().click()
  await page.goto(compare)
  const dialog = page.getByRole('dialog', { name: '原幅对照' })
  await dialog.waitFor()
  await dialog.locator('img').nth(14).waitFor()
  await dialog.locator('img').evaluateAll((images) => Promise.all(images.map((img) => img.decode())))
  assert.equal(await dialog.locator('.rs-strip button').count(), 12)
  assert.equal(await dialog.locator('.rs-strip button[aria-pressed=true]').count(), 3)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(260)
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
    const fit = await dialog
      .locator('.rs-mosaic img')
      .evaluateAll((imgs) =>
        imgs.map((i) => Math.abs(i.clientWidth / i.clientHeight - i.naturalWidth / i.naturalHeight)),
      )
    assert.equal(fit.length, 3)
    assert.ok(fit.every((d) => d < 0.04))
  }
  await click('完成选片', dialog)
  await page.setViewportSize({ width: 1440, height: 940 })
  const agent = page.locator('.cc-agent-panel')
  assert.match(await agent.locator('.rs-summary').first().innerText(), /CG 全合成 \/ 实拍 \/ CG 半合成/)
  const review = agent.getByRole('group', { name: '本版组图审片' }).last()
  await review.locator('summary').click()
  assert.equal(await review.locator('section').count(), 3)
  assert.match(await review.innerText(), /兔耳/)
  await page.goto(plan)
  const book = page.locator('.bk[data-book]')
  await book.locator('.bk-gallery img').nth(2).waitFor()
  assert.equal(await book.locator('.bk-gallery .bk-card').count(), 3)
  assert.match(await book.innerText(), /21:9/)
  await click('预演 收步回眸', book)
  await book.getByRole('img', { name: '建议主光方位俯视图' }).waitFor()
  await click('返回分镜', book)
  await click('拍摄清单', book)
  await book.getByText('交付', { exact: true }).first().click()
  await book.getByText('现场', { exact: true }).first().click()
  await page.goto(blank)
  await click('手动规划与选片', agent)
  const card = agent.locator('.rs-question')
  for (const i of [1, 8, 6, 3]) {
    await agent.getByLabel('镜数', { exact: true }).selectOption(String(i))
    assert.equal(await card.locator('.rs-row').count(), i)
  }
  assert.equal(await card.locator('input:checked').count(), 0)
  assert.ok(await card.getByRole('button', { name: '开始规划' }).isDisabled())
  await card.getByLabel('统一设置').selectOption('实拍')
  await card.locator('.rs-row').nth(2).locator('input').nth(1).check()
  await click('撤销选择', card)
  assert.deepEqual(
    await card.locator('input:checked').evaluateAll((items) => items.map((e) => e.value)),
    Array(3).fill('实拍'),
  )
  const row = (i) => card.locator('.rs-shot-choice').nth(i)
  await click('01 镜头与构图', card)
  await row(0).getByLabel('焦距').fill('801')
  assert.ok(await card.getByRole('button', { name: '开始规划' }).isDisabled())
  await row(0).getByLabel('焦距').fill('24')
  for (const [name, value] of Object.entries({
    长宽比: '21:9',
    景别: '大景全身',
    机位高度: '低机位',
    荷兰角: '荷兰角',
  }))
    await row(0).getByLabel(name, { exact: true }).selectOption(value)
  await click('02 镜头与构图', card)
  await row(1).getByLabel('荷兰角', { exact: true }).selectOption('保持水平')
  assert.match(await row(0).innerText(), /24mm · 21:9 · 低机位 · 大景全身 · 荷兰角/)
  await click('清空本镜参数', row(1))
  assert.equal(await row(1).getByLabel('荷兰角', { exact: true }).inputValue(), '')
  await click('撤销选择', card)
  assert.equal(await row(1).getByLabel('荷兰角', { exact: true }).inputValue(), '保持水平')
  await agent.getByLabel('镜数', { exact: true }).selectOption('6')
  await agent.getByLabel('镜数', { exact: true }).selectOption('3')
  await click('01 镜头与构图', card)
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 940 })
    await page.waitForTimeout(260)
    assert.ok(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  }
  await click('开始规划', card)
  const planner = agent.locator('.rs-planner article')
  assert.equal(await planner.nth(0).getByLabel('焦距').inputValue(), '24')
  assert.equal(await planner.nth(0).getByLabel('画幅').inputValue(), '21:9')
  assert.equal(await planner.nth(0).getByLabel('机位高度').inputValue(), '低机位')
  assert.equal(await planner.nth(1).getByLabel('荷兰角', { exact: true }).inputValue(), '保持水平')
  assert.equal(await planner.nth(2).getByLabel('荷兰角', { exact: true }).inputValue(), '')
  await click('下移', planner.nth(0))
  assert.equal(await planner.nth(1).getByLabel('焦距').inputValue(), '24')
  assert.deepEqual(issues, [])
  console.log(
    'V26 verified full and narrow comparison, review, three-shot delivery, light diagram, ordering and per-shot lens, angle, undo, reorder and draft recovery.',
  )
} finally {
  await browser.close()
}
