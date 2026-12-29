import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { seed } from './shoot31-sample.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1500, height: 946 } })
const errors = [],
  commands = []
page.on('pageerror', (e) => {
  console.error(e.message)
  errors.push(e.message)
})
page.setDefaultTimeout(18000)
const shot = async (name) => {
  if (process.env.QA_SHOTS)
    await page.screenshot({ path: process.env.QA_SHOTS + '/' + name + '.jpg', quality: 88 })
}
await page.route('**/api/**', (r) => {
  const path = new URL(r.request().url()).pathname
  if (r.request().method() === 'POST') {
    if (/\/(runs|generations|executions|social\/(search|album))(\/|$)/.test(path)) {
      errors.push(path)
      return r.abort()
    }
    if (path.endsWith('/commands')) commands.push(path)
  }
  return r.continue()
})
const ph = page.locator('dialog.ph')
const button = (name) => ph.getByRole('button', { name, exact: true })
const click = (name) => button(name).click()
try {
  const id = await seed(page, 'V33 试验 ' + Date.now(), 'v33')
  const url = demoURL('v33') + '#/creative/canvases/' + id
  await page.goto(url)
  await page.locator('.cc-canvas-controls').waitFor()
  const board = () =>
    page.evaluate(
      async (id) =>
        (await (await import('/src/shootexpo/data.ts')).fetchCanvas(id)).nodes
          .filter((n) => n.metadata.type_key === 'core.scene')
          .map((n) => n.data.document_id),
      id,
    )
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/commands'))
      void r.text().then((body) => console.log('command', r.status(), body.slice(0, 240)))
  })
  const count = commands.length
  const poses = () => page.getByRole('button', { name: '姿态架', exact: true }).click()
  await poses()
  await button('T-POSE').waitFor()
  assert.deepEqual(await board(), [])
  assert.equal(commands.length, count)
  await ph.locator('.ph-monitor[aria-busy=false] img').waitFor({ timeout: 48000 })
  await shot('blank')
  const draft = () =>
    page.evaluate(() => Object.entries(localStorage).find(([key]) => key.startsWith('v33.pose.'))?.[1])
  const blank = await draft()
  assert.ok(blank)
  await click('姿态库')
  await ph.getByRole('searchbox').or(ph.locator('.pr-search input')).first().fill('破阵前一刻')
  await button('破阵前一刻').click()
  await button('套用姿态').waitFor()
  assert.equal(await draft(), blank)
  await page.keyboard.press('Escape')
  await button('破阵前一刻').click()
  await click('套用姿态')
  await ph.locator('.ph-drawer').waitFor({ state: 'detached' })
  await click('机位')
  await click('2:3')
  await click('返回画布')
  assert.deepEqual(await board(), [])
  await poses()
  await ph.locator('.pr-camera-info[title*="2:3"]').waitFor()
  await ph.getByLabel('新分镜名称').fill('破阵')
  await click('应用到场景')
  await ph.getByLabel('场地预设').selectOption('hall')
  await ph.locator('.ph-transfer .ph-monitor[aria-busy=false] img').waitFor({ timeout: 60000 })
  await shot('transfer')
  await click('创建场景与分镜')
  await button('查看 破阵').waitFor()
  const [docID] = await board()
  console.log('6a 通过 · T-POSE、恢复草稿、未建节点、新建展馆', url + '?rehearse=' + docID)
  const read = () =>
    page.evaluate(async (id) => (await import('/src/creative-scene/api.ts')).readScene(id), docID)
  const before = await read()
  assert.equal(before.scene.timeline.markers.length, 1)
  assert.ok(before.scene.objects.some((o) => o.name === '承重柱'))
  await click('通用模式')
  await page.locator('.cc-scene-topbar-title button').first().click()
  await poses()
  await click('应用到场景')
  await click('已有场景')
  await ph.getByLabel('目标人物').waitFor()
  await click('保留现场机位')
  await ph.locator('.ph-transfer .ph-monitor[aria-busy=false] img').waitFor({ timeout: 60000 })
  await shot('existing')
  await click('添加分镜')
  await ph.locator('.ph-strip button').nth(1).waitFor()
  const after = await read()
  assert.deepEqual(await board(), [docID])
  assert.deepEqual(after.scene.timeline.markers[0], before.scene.timeline.markers[0])
  assert.equal(after.scene.timeline.markers.length, 2)
  console.log('6b 通过 · 单场景、已有机位和两镜')
  await click('通用模式')
  await page.locator('.cc-scene-topbar-title button').first().click()
  const saved = await draft()
  await page.goto(url + '?poseAsset=pose_cosplay_guard%401')
  await ph.locator('.pr-camera-info[title*="45 mm"]').waitFor()
  assert.equal(await draft(), saved)
  await click('套用姿态')
  await click('道具')
  await ph.getByText('中世纪双手剑', { exact: true }).first().waitFor()
  assert.deepEqual(await board(), [docID])
  console.log('6c 通过 · 资产库姿态链接和武器')
  assert.deepEqual(errors, [])
} catch (e) {
  await shot('error')
  console.log((await page.locator('body').innerText()).slice(-560))
  throw e
} finally {
  await browser.close()
}
