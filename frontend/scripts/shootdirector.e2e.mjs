// Run on a completed local demo. No messages, new executions, or content changes.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const canvas = process.argv[2]
assert.match(canvas, /^cccv_[0-9a-f-]+$/)
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const page = await browser.newPage({ viewport: { width: 1440, height: 965 } })
page.setDefaultTimeout(75000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.route(/\/(executions|runs)$/, (route) => {
  if (route.request().method() === 'POST') {
    errors.push('unexpected paid request')
    return route.abort()
  }
  return route.continue()
})
const btn = (name) => page.getByRole('button', { name, exact: true }).first()
const save = async (name) => {
  if (process.env.SHOOT_PREVIEWS)
    await page.screenshot({ path: process.env.SHOOT_PREVIEWS + '/' + name + '.jpg', quality: 93 })
}
const ready = async (selector, count) =>
  page.waitForFunction(
    ({ selector, count }) => {
      const imgs = [...document.querySelectorAll(selector)]
      return imgs.length === count && imgs.every((img) => img.complete && img.naturalWidth > 0)
    },
    { selector, count },
  )
try {
  await page.goto('http://127.0.0.1:8790/v10.html#/creative/canvases/' + canvas)
  await btn('渲染记录').click()
  await ready('.v10-compare img', 3)
  assert.equal(await btn('确认付费渲染 1 张').count(), 0)
  assert.equal(await page.locator('.v10-compare img').last().getAttribute('alt'), '返回的 AI 图')
  await save('compare')
  await btn('关闭').click()
  await page.reload()
  await btn('拍摄策划').click()
  await ready('.v10-cover-photo img', 1)
  await save('cover')
  const previews = []
  for (const mode of ['白模', '光影', '采用图']) {
    await btn(mode).click()
    await ready('.v10-cover-photo img', 1)
    assert.equal(await btn(mode).getAttribute('aria-pressed'), 'true')
    previews.push(await page.locator('.v10-cover-photo img').getAttribute('src'))
  }
  assert.equal(new Set(previews).size, 3)
  await btn('画布').click()
  await page
    .getByRole('button', { name: /选片台/ })
    .first()
    .click()
  await btn('试灯').click()
  await page.locator('.v10-frames article').first().waitFor()
  const lamps = await page.locator('.v10-frames article').count()
  assert.ok(lamps >= 2)
  await ready('.v10-frames img', lamps)
  await page.locator('.v10-frames article button').last().click()
  await save('lights')
  await btn('讨论光影').click()
  await page.getByText('封面摄影指导', { exact: true }).last().waitFor()
  await page
    .getByText(/先不改场景。围绕这个瞬间讨论/)
    .last()
    .waitFor()
  const picker = page.getByRole('combobox', { name: '模型', exact: true })
  for (const name of ['GPT-6.3 Astra', 'DeepSeek Flash']) {
    await picker.click()
    const option = page.getByRole('option').filter({ hasText: name })
    await option.waitFor({ timeout: 5000 })
    await page.locator('.cc-agent-history').last().dispatchEvent('scroll', { bubbles: false })
    assert.notEqual(await option.getAttribute('aria-disabled', { timeout: 5000 }), 'true')
    await option.click({ timeout: 5000 })
    assert.ok((await picker.innerText()).includes(name))
    await page.getByText('封面摄影指导', { exact: true }).last().waitFor()
  }
  assert.deepEqual(errors, [])
  console.log(
    'Verified frozen images, reloaded plan, three views, ' +
      lamps +
      ' relights and model switching with an unsent Skill draft.',
  )
} finally {
  await browser.close()
}
