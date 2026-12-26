// Read-only walkthrough of the local V20 demo. No user session or real model calls.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const origin = 'http://127.0.0.1:8800'
const root = origin + '/v20.html'
const [rehearsal, adopted, transfer, chat] = process.argv.slice(2)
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
  await page.route('**/*', (route) => {
    const req = route.request(),
      url = new URL(req.url())
    if (url.protocol === 'file:' || url.protocol === 'data:' || url.protocol === 'blob:')
      return route.continue()
    if (
      url.origin !== origin ||
      (req.method() === 'POST' && /\/(runs|generations|executions)(\/|$)/.test(url.pathname))
    )
      return route.abort()
    return route.continue()
  })
  await page.goto(new URL('../../docs/prototypes/creative-workspace/v20/research.html', import.meta.url).href)
  assert.equal(await page.locator('nav button').count(), 15)
  assert.equal(await page.locator('#list article').count(), 13)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  await button('隐藏提示').click()
  assert(!(await page.locator('select').first().isVisible()))
  await button('显示提示').click()
  await page.locator('select').last().selectOption('brace')
  const decoded = await page.evaluate(async () => {
    const pictures = Array.from(document.images)
    const picker = document.querySelector('select')
    for (const { value } of picker.options) {
      picker.value = value
      picker.dispatchEvent(new Event('change'))
      const image = new Image()
      image.src = document.querySelector('.pair img').src
      pictures.push(image)
    }
    await Promise.all(pictures.map((image) => image.decode()))
    return picker.options.length
  })
  assert.equal(decoded, 48)
  await page.locator('input').fill('https://')
  assert.equal(await page.locator('#list article').count(), 238)
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1440, height: 940 })
  console.log('研究页 · 238 个来源、48 张姿态与窄屏')
  await page.goto(root)
  await page.locator('.bk-launch,.bk').first().waitFor()
  await page.goto(root + '#/creative/assets?kind=pose&source=builtin-poses')
  await page.getByText('踏空引锋', { exact: true }).first().waitFor()
  console.log('内置姿态库')
  if (rehearsal || adopted || transfer) {
    for (const link of [rehearsal, adopted, transfer])
      assert(link?.startsWith(root + '#/creative/canvases/'), '需要本机预演、已采用分镜及跨题材对话三个地址')
    await page.goto(rehearsal)
    await page.locator('.pr-desk').waitFor()
    await page.getByText('踏空引锋', { exact: true }).first().waitFor()
    await page.goto(adopted)
    await page.getByText('采用图', { exact: true }).first().waitFor()
    assert.match(
      await page.locator('label').filter({ hasText: '合成目标' }).locator('textarea').last().inputValue(),
      /分层/,
    )
    await page.goto(transfer)
    const ref = page.locator('.gesture-refs').first()
    await ref.locator('summary').click()
    await ref.locator('button').nth(1).click()
    assert.equal(await ref.locator('button').nth(1).getAttribute('aria-pressed'), 'true')
    await ref.locator('summary').click()
    const trial = page.locator('.gesture-contact').last()
    await trial.scrollIntoViewIfNeeded()
    await trial.locator('img').waitFor()
    await trial.click()
    await button('剪影').click()
    assert.equal(await page.locator('.gesture-mask').count(), 2)
    await page.locator('.ss-trial-head nav').first().locator('button').nth(1).click()
    assert.equal(await page.locator('.gesture-mask').first().getAttribute('aria-label'), '动作剪影 3')
    await button('现场白模').click()
    await page.setViewportSize({ width: 412, height: 844 })
    await page.locator('.ss-trial-grid figure').first().waitFor()
    assert(await page.locator('.ss-trials').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    console.log('原生预演、采用图、参考、两镜切换、白模与剪影')
  }
  if (chat) {
    assert(chat.startsWith(root + '#/creative/canvases/'))
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.goto('about:blank')
    await page.goto(chat)
    const agent = page.locator('.cc-agent-panel')
    const last = agent.locator('.gesture-contact').last()
    await last.scrollIntoViewIfNeeded()
    await last.locator('img').waitFor()
    await last.click()
    const figures = page.locator('.ss-trial-grid figure')
    await figures.first().getByText('已写入', { exact: true }).waitFor()
    await figures.nth(1).getByText('引用此版', { exact: true }).click()
    const draft = agent.getByRole('textbox', { name: '创作问题' })
    await draft
      .getByText(/另做动作备选，保留原版/)
      .or(agent.getByText(/另做动作备选，保留原版/))
      .first()
      .waitFor()
    assert.match(await draft.innerText(), /另做动作备选，保留原版/)
    console.log('跨轮选稿标识与保留原版草稿')
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
