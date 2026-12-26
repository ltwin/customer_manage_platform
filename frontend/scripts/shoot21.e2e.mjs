// Read-only checks against local demo conversations with temporary reference previews.
// No calls to an external image host, the model gateway or generation services.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const [chat, shot, practice] = process.argv.slice(2)
const origin = 'http://127.0.0.1:8801'
for (const url of [chat, shot, practice])
  assert(
    url?.startsWith(origin + '/v21.html#/creative/canvases/'),
    '需要 V21 本机调研、已采用镜头和五题对话地址',
  )
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  page.setDefaultTimeout(16000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    const req = r.request(),
      url = new URL(req.url())
    if (url.protocol === 'blob:' || url.protocol === 'data:') return r.continue()
    if (
      url.origin !== origin ||
      (req.method() === 'POST' &&
        /\/(runs|generations|executions|reference-choice|reference-preview)(\/|$)/.test(url.pathname))
    )
      return r.abort()
    return r.continue()
  })
  const btn = (name, r = page) => r.getByRole('button', { name, exact: true }).first()
  const panel = page.locator('.cc-agent-panel')
  await page.goto(chat)
  const tray = panel.locator('.vs-tray').first()
  await tray.scrollIntoViewIfNeeded()
  await tray.locator('button').first().click()
  await page.locator('.vs-sources').waitFor()
  const site = page.locator('.vs-sources section').first()
  await site.waitFor()
  const available = await site.locator('.vs-tile').count()
  if (available) {
    await site.locator('.vs-tile').first().click()
    await btn('选中这张').click()
    assert(await btn('加入画布 · 1').isEnabled())
    await btn('取消选中').click()
  } else assert(await page.locator('.vs-unavailable').first().isVisible())
  await btn('关闭对照').click()
  const trial = panel.locator('.gesture-contact').last()
  await trial.scrollIntoViewIfNeeded()
  await trial.locator('img').waitFor()
  await trial.click()
  const figures = page.locator('.ss-trial-grid figure')
  await figures.first().getByText('已写入', { exact: true }).waitFor()
  await figures.first().locator('summary').first().click()
  assert.match(await figures.first().innerText(), /背剑|提膝/)
  await figures.nth(1).locator('summary').last().click()
  assert.match(await figures.nth(1).innerText(), /触及画幅下边/)
  await page.locator('.vs-node').first().click()
  assert.match(await page.locator('.vs-pinned').innerText(), /画布/)
  if (available) {
    await page.locator('.vs-strip button[aria-label^="外部参考"]').first().click()
    await page.locator('.vs-pinned').waitFor()
  }
  await btn('剪影').click()
  assert.equal(await page.locator('.gesture-mask').count(), 2)
  await page.setViewportSize({ width: 412, height: 844 })
  assert(await page.locator('.ss-trials').evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  if (available) {
    assert(await btn('只看试摆').evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
    await page.locator('[aria-label="试摆意见"]').fill('保留原稿，先看看手臂')
    await btn('带到对话').click()
    await panel
      .getByText(/search_id ccst_/)
      .last()
      .waitFor()
  } else await btn('关闭对照').click()
  console.log('视觉参考、原稿、剪影、脚部裁切和窄屏', available)
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.goto('about:blank')
  await page.goto(shot)
  await page.getByText('采用图', { exact: true }).first().waitFor()
  assert.match(
    await page.locator('label').filter({ hasText: '合成目标' }).locator('textarea').last().inputValue(),
    /支撑/,
  )
  await page.goto('about:blank')
  await page.goto(practice)
  const group = panel.locator('.gesture-contact').first()
  await group.scrollIntoViewIfNeeded()
  await group.click()
  await page.locator('.ss-trial-grid figure').first().waitFor()
  const tabs = page.locator('.ss-trial-head nav').first().locator('button')
  assert.equal(await tabs.count(), 5)
  await btn('剪影').click()
  for (let i = 0; i < 5; i++) {
    await tabs.nth(i).click()
    assert.equal(
      await page.locator('.gesture-mask').first().getAttribute('aria-label'),
      '动作剪影 ' + (i + 1),
    )
  }
  console.log('采用版本和五组表演')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
