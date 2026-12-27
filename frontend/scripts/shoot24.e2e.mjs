// node scripts/shoot24.e2e.mjs <V24 review URL> <V24 rehearsal URL>
// Requires our existing A/B trial and the three-shot demo. Never send a run or save edits.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const [review, story] = process.argv.slice(2)
for (const url of [review, story])
  assert.ok(url.startsWith('http://127.0.0.1:8804/v24.html#/creative/canvases/'))
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/api/**', (route) => {
    const req = route.request()
    if (
      req.method() === 'POST' &&
      /\/(runs|generations|executions|commands)(\/|$)/.test(new URL(req.url()).pathname)
    ) {
      errors.push('不应提交任务或改画布')
      return route.abort()
    }
    return route.continue()
  })
  await page.addInitScript(() => localStorage.setItem('creative-scene:first-run-seen', '1'))
  page.setDefaultTimeout(16000)
  const click = async (name, root = page) => root.getByRole('button', { name, exact: true }).first().click()
  await page.goto(review)
  const agent = page.locator('.cc-agent-panel')
  const card = agent.locator('.pc-choices').last()
  const pics = card.locator('.pc-grid img')
  await pics.nth(1).waitFor()
  await pics.evaluateAll(async (imgs) => Promise.all(imgs.map((i) => i.decode())))
  assert.equal(await pics.count(), 2)
  const verdicts = card.locator('details.sd-review')
  await verdicts.locator('summary').click()
  await verdicts.getByText('画面可保留', { exact: true }).waitFor()
  assert.equal(await verdicts.locator('section').count(), 2)
  assert.match(await verdicts.innerText(), /初看/)
  assert.match(await verdicts.innerText(), /结构提醒/)
  await verdicts.locator('summary').click()
  await click('沿用这个方向', agent)
  const d = agent.locator('.sd-directions').first()
  await click('修改', d)
  await d.getByLabel('第1镜连续组名', { exact: false }).fill('警戒')
  await click('加一镜', d)
  await d.getByLabel('第2镜镜名').fill('出手')
  await d.getByLabel('第2镜捕捉的瞬间').fill('伸手挡住同伴')
  await click('加一镜', d)
  await d.getByLabel('第3镜镜名').fill('注视')
  await d.getByLabel('第3镜捕捉的瞬间').fill('目光停在镜外')
  await d.getByLabel('第3镜连续组名', { exact: false }).fill('')
  await d.getByLabel('第3镜画幅').selectOption('4:5')
  await click('完成调整', d)
  assert.equal(await d.locator('article').count(), 3)
  assert.equal(await d.getByText(/连续 · 警戒/).count(), 2)
  assert.equal(await d.getByText(/独立　/).count(), 1)
  await d.getByLabel('独立审片').uncheck()
  assert.ok(!(await d.getByLabel('独立审片').isChecked()))
  assert.equal(await card.locator('.pc-grid button[aria-pressed=true]').count(), 0)
  assert.equal(await card.locator('button.pc-use').count(), 0)
  await card.locator('.pc-grid button').nth(1).click()
  await card.getByRole('button', { name: '采用 B 版' }).waitFor()
  await click('调整', card)
  const studio = page.locator('.pc-camera')
  await studio.getByText('试摆 · B', { exact: true }).waitFor()
  await page.goto(story)
  await studio.getByText('警戒 02 · 侧跨护阵', { exact: true }).first().waitFor()
  await click('03 独立 · 安静注视', studio)
  await studio
    .getByText(/4:5.*78 mm/)
    .first()
    .waitFor()
  await click('01 警戒 01 · 听见脚步', studio)
  await studio
    .getByText(/2:3.*48 mm/)
    .first()
    .waitFor()
  assert.deepEqual(errors, [])
  console.log('复开审片、方向改为混合三镜、关闭审片、B 版手调入口、同一时间线切换画幅通过')
} finally {
  await browser.close()
}
