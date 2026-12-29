import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { demoURL } from '../src/shootdemo/entry.ts'

// Read-only. Use the fresh three-shot V33 sample printed by shoot33-sample.mjs.
const url = process.argv[2]
if (!url?.startsWith(demoURL('v33') + '#/creative/canvases/') || !url.includes('?rehearse='))
  throw Error('请传入 V33 三镜示例链接')
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
page.setDefaultTimeout(12000)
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
const shot = async (name) => {
  if (process.env.QA_SHOTS)
    await page.screenshot({ path: process.env.QA_SHOTS + '/' + name + '.jpg', quality: 93 })
}
const ph = page.locator('dialog.ph')
const btn = (name) => ph.getByRole('button', { name, exact: true })
const click = (name) => btn(name).click()
const undo = () => page.keyboard.press('Control+z')
const done = () => ph.locator('.ph-monitor[aria-busy=false] img').waitFor({ timeout: 60000 })
const lens = () => ph.locator('.pr-camera-info').getAttribute('title')
const joints = () =>
  ph.locator('.pr-target').evaluateAll((els) => els.map((e) => [e.ariaLabel, e.style.left, e.style.top]))
const chooser = (name) => ph.getByRole('combobox', { name, exact: true })
const popup = ph.locator('.cc-darkroom-select-popup')
async function menu(name, pick) {
  const f = chooser(name)
  await f.click()
  await popup.waitFor()
  const [r, p] = await Promise.all([f.boundingBox(), popup.boundingBox()])
  const above = p.y < r.y
  assert.ok(Math.abs(p.x - r.x) < 1.1, JSON.stringify({ name, r, p }))
  assert.ok(
    Math.abs(above ? r.y - p.y - p.height - 4 : p.y - r.y - r.height - 4) < 1.1,
    JSON.stringify({ name, r, p }),
  )
  const { width, height } = page.viewportSize()
  assert.ok(p.y >= 0 && p.x >= 0 && p.x + p.width <= width + 0.5 && p.y + p.height <= height + 0.5)
  const rgb = await popup
    .locator('[role=option]:not([aria-selected=true])')
    .first()
    .evaluate((el) => getComputedStyle(el).color)
  assert.ok(Number(rgb.match(/\d+/)[0]) > 150, rgb)
  if (name === '旋转部位' && width > 1100) await shot('dropdown')
  if (pick) await popup.getByRole('option', { name: pick, exact: true }).click()
  else await page.keyboard.press('Escape')
  await popup.waitFor({ state: 'detached' })
  assert.ok(await ph.isVisible())
  return above
}
try {
  await page.goto(url)
  await done()
  await click('摆姿')
  assert.equal(await menu('移动关节', '右手'), false)
  assert.match(await chooser('移动关节').innerText(), /右手/)
  assert.equal(await menu('旋转部位'), true)
  await click('手指微调')
  await menu('选择手指', '中指')
  await click('机位')
  await ph.locator('summary').filter({ hasText: '曝光与对焦' }).click()
  for (const name of ['传感器', '光圈', '快门', 'ISO']) await menu(name)
  await menu('光圈', '5.6')
  assert.equal(await chooser('光圈').innerText(), '5.6')
  await undo()
  assert.ok(await btn('一键还原').isDisabled())
  await click('道具')
  await click('挂到其他骨骼')
  await menu('目标骨骼')
  await click('摆姿')
  console.log('左栏锚点、上下翻转、键盘退出、鼠标选项通过')
  const original = await lens()
  const j = await joints()
  assert.equal(j.length, 5)
  await click('姿态预设')
  await click('机位')
  await click('85')
  const edited = await lens()
  await click('预览姿态 低位反挑')
  await btn('套用姿态').waitFor()
  await undo()
  assert.ok(await btn('一键还原').isEnabled())
  assert.equal(await lens(), edited)
  await undo()
  assert.equal(await lens(), original)
  await click('摆姿')
  await click('预览姿态 低位反挑')
  await btn('套用姿态').waitFor()
  assert.equal(await lens(), original)
  await ph.getByLabel('同时套用摄影机').check()
  await page.waitForFunction((orig) => document.querySelector('.pr-camera-info').title !== orig, original)
  const low = await lens()
  await ph.getByLabel('带入道具').check()
  await click('预览姿态 迎风起膝')
  await done()
  const next = await lens()
  assert.notEqual(next, low)
  assert.equal(await btn('拍摄分镜').count(), 0)
  await shot('shelf-preview')
  await btn('按住对比').hover()
  await page.mouse.down()
  assert.equal(await lens(), original)
  await page.mouse.up()
  await page.waitForFunction((value) => document.querySelector('.pr-camera-info').title === value, next)
  await page.keyboard.press('Escape')
  assert.equal(await lens(), original)
  assert.deepEqual(await joints(), j)
  assert.ok(await btn('一键还原').isDisabled())
  await click('姿态库')
  await menu('资产排序')
  await menu('资产分组')
  await click('低位反挑')
  await done()
  assert.equal(await lens(), low)
  await shot('pose-library')
  await click('套用姿态')
  assert.notDeepEqual(await joints(), j)
  await undo()
  assert.deepEqual(await joints(), j)
  assert.equal(await lens(), original)
  assert.ok(await btn('一键还原').isDisabled())
  console.log('连续试姿、启用机位道具、按住对比、取消与单步撤销通过')
  const stage = ph.locator('.ph-stageview')
  const left = btn('拖动左手')
  await btn('预览姿态 低位反挑').dragTo(left)
  await page.waitForFunction((value) => document.querySelector('.pr-camera-info').title === value, low)
  assert.notDeepEqual(await joints(), j)
  await undo()
  assert.deepEqual(await joints(), j)
  await click('姿态库')
  const target = ph.locator('.ph-map [aria-label*="试装素体"]')
  await btn('迎风起膝').dragTo(target)
  await page.waitForFunction((value) => document.querySelector('.pr-camera-info').title === value, next)
  assert.notDeepEqual(await joints(), j)
  await undo()
  assert.deepEqual(await joints(), j)
  await click('摄影机预设')
  await btn('预览机位 半身肖像').dragTo(stage)
  await page.waitForFunction(() => document.querySelector('.pr-camera-info').title.includes('85 mm'))
  await undo()
  assert.equal(await lens(), original)
  await click('灯具')
  const count = () => ph.locator('.ph-map [aria-label^="顶视图选择 灯"]').count()
  const lamps = await count()
  await click('预览放置 八角柔光箱')
  await btn('确认放置').waitFor()
  assert.equal(await count(), lamps + 1)
  await click('取消预览')
  assert.equal(await count(), lamps)
  console.log('从底栏和完整姿态库拖入影棚、顶视图，摄影机拖放及预览灯具通过')
  for (const width of [1080, 850, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 750 })
    await click('摆姿')
    await menu('旋转部位')
    await click('姿态库')
    await menu('资产分组')
    await click('背身追影')
    await btn('套用姿态').waitFor()
    await page.waitForTimeout(320)
    await shot('preview-' + width)
    const rects = await ph
      .locator('.ph-stage,.ph-drawer,.ph-confirm,.ph-bottom')
      .evaluateAll((els) =>
        els.map((e) => [e.className, e.clientWidth, e.scrollWidth, e.clientHeight, e.scrollHeight]),
      )
    for (const r of rects) assert.ok(r[2] - r[1] < 3 && r[4] - r[3] < 3, JSON.stringify(rects))
    await click('取消预览')
    await click('关闭姿态库')
    assert.equal(await lens(), original)
  }
  // Simulate a personal asset without creating anything in the signed-in library.
  // A late attachment must not overwrite a newer preview or a cancelled try.
  await page.setViewportSize({ width: 1440, height: 920 })
  await click('姿态库')
  const specimen = await page.evaluate(async () => {
    const { readBuiltin, poseCard } = await import('/src/shootpose/builtin.ts')
    return readBuiltin(poseCard('pose_cosplay_guard@1').builtin)
  })
  const card = {
    id: 'test_personal',
    kind: 'pose',
    title: '试验用个人姿态',
    description: '',
    content_revision_id: 'test_pose_v1',
    content: { payload: { pose: specimen.asset } },
  }
  await page.route(/\/creative\/assets\?.*kind=pose/, (r) =>
    r.fulfill({ json: { items: [card], total_count: 1 } }),
  )
  const link = /\/creative\/v11\/attachment\/test_personal/
  const hold = Promise.withResolvers()
  await page.route(link, async (r) => {
    await hold.promise
    await r.fulfill({ json: { version: 1, take: specimen.guide } })
  })
  await click('我的')
  const late = page.waitForResponse(link)
  await click(card.title)
  await ph.getByText('加载预览…', { exact: true }).waitFor()
  await click('内置')
  await click('低位反挑')
  await btn('套用姿态').waitFor()
  hold.resolve()
  await late
  await done()
  assert.equal(await lens(), low)
  await click('取消预览')
  await click('我的')
  await btn(card.title).dragTo(target)
  await ph.locator('.ph-drawer').waitFor({ state: 'detached' })
  assert.match(await lens(), /45 mm/)
  await undo()
  assert.equal(await lens(), original)
  assert.ok(await btn('一键还原').isDisabled())
  console.log('个人姿态模拟延迟返回、切换预览、拖放、撤销通过')
  assert.deepEqual(errors, [])
  console.log('窄屏布局、下拉及试用通过，未发写指令')
} catch (e) {
  await shot('audition-error')
  console.error(
    await ph
      .innerText({ timeout: 1000 })
      .then((t) => t.slice(-450))
      .catch(() => ''),
    errors,
  )
  throw e
} finally {
  await browser.close()
}
