import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { demoURL } from '../src/shootdemo/entry.ts'

// Supply the local three-shot sample URL from shoot33-sample. Read-only.
const url = process.argv[2]
if (
  !['v33', 'v34', 'v35', 'v36', 'v37'].some((v) => url?.startsWith(demoURL(v) + '#/creative/canvases/')) ||
  !url.includes('?rehearse=')
)
  throw Error('请传入 V33 至 V37 三镜示例链接')
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
page.setDefaultTimeout(24000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.route('**/api/**', (r) => {
  const path = new URL(r.request().url()).pathname
  if (r.request().method() === 'POST' && /\/(commands|runs|executions|generations|social)(\/|$)/.test(path)) {
    errors.push(path)
    return r.abort()
  }
  return r.continue()
})
const view = page.locator('dialog.ph'),
  gen = page.locator('.cc-scene-editor')
const btn = (name, root = view) => root.getByRole('button', { name, exact: true })
const click = (name) => btn(name).click()
const image = async (name) => {
  if (process.env.QA_SHOTS)
    await page.screenshot({ path: process.env.QA_SHOTS + '/' + name + '.jpg', quality: 92 })
}
const ready = () =>
  view.locator('.ph-monitor[aria-busy=false] :is(img,canvas[data-live])').waitFor({ timeout: 60000 })
async function dimensions(root, width, height, photo) {
  await page.setViewportSize({ width, height })
  await page.waitForTimeout(220)
  const buttons = await root.locator('.cc-workspace-modes button').evaluateAll((elements) =>
    elements.map((e) => {
      const r = e.getBoundingClientRect()
      return [e.getAttribute('aria-label'), r.x, r.y, r.width, r.height]
    }),
  )
  assert.equal(buttons.length, 2)
  assert.equal(await btn(photo ? '摄影师模式' : '通用模式', root).getAttribute('aria-pressed'), 'true')
  if (photo) {
    const info = await root.evaluate((d) => {
      const read = (q) => d.querySelector(q).getBoundingClientRect()
      const stage = read('.ph-stage'),
        left = read('.ph-tools')
      const top = d.querySelector('.ph-top')
      const hidden = d.querySelector('.pr-scroll')
      return {
        stage: stage.width,
        left: left.width,
        overlap: stage.left < left.right - 0.5 && stage.bottom > left.top + 0.5,
        overflow: top.scrollWidth - top.offsetWidth,
        scrollX: hidden.scrollWidth - hidden.offsetWidth,
      }
    })
    assert.ok(!info.overlap && info.overflow < 2 && info.scrollX < 2, JSON.stringify({ width, info }))
    if (width >= 1024) assert.ok(info.stage > width / 2, JSON.stringify({ width, info }))
    if (width === 390) await image('compact')
    console.log('工作区', width, height, info)
  }
  return buttons
}
try {
  await page.goto(url)
  await ready()
  await image('studio')
  await click('灯具')
  await click('直方图')
  await view.locator('.ph-hist path[d^=M0]').last().waitFor()
  await image('fixtures')
  await click('直方图')
  await click('摄影机预设')
  await page.waitForFunction(() => document.querySelectorAll('.ph-saved canvas[data-ready=true]').length >= 6)
  await image('compositions')
  await click('姿态预设')
  await click('摆姿')
  await click('聚焦人物')
  await page.waitForTimeout(400)
  await image('poses')
  await click('影棚全景')
  await click('布光')
  await click('分镜')
  await click('构图线')
  await page.keyboard.press('t')
  assert.equal(await view.locator('.ph-area').getAttribute('data-swap'), 'true')
  await view.locator('.ph-strip>button').nth(1).click()
  await page.waitForFunction(
    () => document.querySelectorAll('.ph-strip>button')[1]?.getAttribute('aria-pressed') === 'true',
  )
  assert.equal(await btn('构图线').getAttribute('aria-pressed'), 'true')
  assert.equal(await view.locator('.ph-area').getAttribute('data-swap'), 'true')
  await page.keyboard.press('t')
  await click('构图线')
  await view.locator('.ph-strip>button').first().click()
  await page.waitForFunction(
    () => document.querySelector('.ph-strip>button')?.getAttribute('aria-pressed') === 'true',
  )
  await ready()
  if (url.startsWith(demoURL('v36')) || url.startsWith(demoURL('v37'))) {
    await click('对比')
    const window = view.locator('.ph-light-compare')
    const label = await window.locator('option:checked').textContent()
    assert.doesNotMatch(label, /^(\d+)\s*·\s*\1\s*·/)
    const pair = window.locator('.v8-frame img')
    await pair.nth(1).waitFor({ timeout: 60000 })
    await pair.first().waitFor({ timeout: 60000 })
    assert.equal(await window.getByRole('button', { name: '滑动', exact: true }).isDisabled(), true)
    const ratios = await pair.evaluateAll((items) => items.map((i) => i.naturalWidth / i.naturalHeight))
    assert.ok(ratios[0] > 1 && ratios[1] < 1)
    await image('compare-ratios')
    await click('关闭对比')
  }
  const sizes = [
    [1440, 920],
    [1280, 750],
    [1080, 760],
    [850, 750],
    [390, 844],
  ]
  const photo = []
  for (const size of sizes) photo.push(await dimensions(view, ...size, true))
  await click('通用模式')
  for (const [idx, size] of sizes.entries())
    assert.deepEqual(await dimensions(gen, ...size, false), photo[idx])
  await page.setViewportSize({ width: 1440, height: 920 })
  await btn('摄影师模式', gen).click()
  await view.locator('.ph-stage canvas').waitFor()
  assert.deepEqual(errors, [])
  console.log('5 种尺寸双向切换坐标、视口与构图辅助跨镜保留、零写请求通过')
} finally {
  await browser.close()
}
