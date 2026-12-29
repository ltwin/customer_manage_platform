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
  const docID = await page.evaluate(async (id) => {
    const { loadBody, female } = await import('/src/shootpose/body.ts')
    const { blankTake, tryPose, whole } = await import('/src/shootpose/frame.ts')
    const { readBuiltin, poseCard } = await import('/src/shootpose/builtin.ts')
    const { syncGrip } = await import('/src/shootbinding/grip.ts')
    const { studioObjects, createScene } = await import('/src/shootpose/bridge.ts')
    const rig = await loadBody(female),
      t = syncGrip(
        rig,
        tryPose(rig, blankTake(), readBuiltin(poseCard('pose_cosplay_breakthrough@1').builtin), whole),
      )
    const layout = studioObjects(t, rig)
    layout.realtime = true
    return (await createScene(id, '破阵前一刻', layout)()).data.document_id
  }, id)
  const read = () =>
    page.evaluate(async (id) => (await import('/src/creative-scene/api.ts')).readScene(id), docID)
  const link = url + '?rehearse=' + docID
  console.log(link)
  await page.reload()
  await page.locator('.cc-canvas-controls').waitFor()
  await page.goto(link)
  await ph.waitFor()
  const initial = await read()
  const n = commands.length
  await click('通用模式')
  await page.getByRole('button', { name: '摄影师模式', exact: true }).click()
  await ph.waitFor()
  assert.equal(n, commands.length)
  assert.equal((await read()).revision, initial.revision)
  console.log('1 通过 · 双向切换，零写入')
  await ph.locator('.ph-monitor img').waitFor({ timeout: 40000 })
  await shot('stage')
  const lens = () => ph.locator('.pr-camera-info').getAttribute('title')
  const original = await lens()
  const sheet = await ph.locator('.pr-sheet').boundingBox()
  await page.mouse.move(sheet.x + 20, sheet.y + 50)
  await page.mouse.down()
  await page.mouse.move(sheet.x + 130, sheet.y + 73, { steps: 4 })
  await page.mouse.up()
  assert.equal(await lens(), original)
  await click('交换视口')
  await click('机位')
  await click('85')
  assert.match(await lens(), /85 mm/)
  await ph.locator('.ph-monitor[aria-busy=false] img').waitFor({ timeout: 40000 })
  await shot('lens')
  console.log('2 通过 · 观察与换焦', original, await lens(), await ph.locator('.ph-spec').innerText())
  await click('摆姿')
  await click('姿态库')
  await ph.locator('.pr-tile button').first().waitFor()
  await shot('poses')
  await ph.locator('.pr-tile button').first().click()
  await click('套用姿态')
  await ph.locator('.ph-drawer').waitFor({ state: 'detached' })
  await click('抬起')
  await page.keyboard.press('Control+z')
  assert.equal(
    await page.evaluate(
      async ({ id, docID }) =>
        (await (await import('/src/shootexpo/data.ts')).fetchCanvas(id)).nodes.some(
          (n) => n.data.document_id === docID,
        ),
      { id, docID },
    ),
    true,
  )
  assert.equal(commands.length, n)
  await click('道具')
  await shot('gear')
  console.log('3 通过 · 姿态、手调和道具')
  const shoot = async (name, kind = '拍摄分镜') => {
    await ph.getByLabel('新分镜名称').fill(name)
    await click(kind)
    await button('查看 ' + name).waitFor()
    await page.waitForFunction(
      (name) => document.querySelector('.ph-strip [aria-pressed=true]')?.textContent.includes(name),
      name,
      { timeout: 9000 },
    )
  }
  await shoot('回望')
  const after = await read()
  assert.equal(after.scene.timeline.markers.length, 2)
  await click('机位')
  await click('50')
  await click('2:3')
  await shoot('回望 · 调整', '存为备选')
  const third = await read()
  const marks = third.scene.timeline.markers
  assert.equal(marks.length, 3)
  assert.equal(marks[2].variant_of, marks[1].id)
  assert.equal(new Set(marks.map((m) => m.camera_object_id)).size, 3)
  assert.equal(third.scene.objects.find((o) => o.id === marks[1].camera_object_id).camera.focal_mm, 85)
  await click('查看 破阵前一刻')
  await page.waitForFunction(() => document.querySelector('.pr-camera-info').title.includes('37 mm'))
  await shot('three')
  console.log('4 通过 · 原分镜 37mm、新镜 85mm、备选 50mm')
  await click('查看 回望')
  await page.waitForFunction(() => document.querySelector('.pr-camera-info')?.title.includes('85 mm'))
  await click('机位')
  await click('35')
  await click('更新本镜')
  const waitRevision = async (rev) => {
    const until = Date.now() + 15000
    while (Date.now() < until) {
      const r = await read()
      if (r.revision !== rev) return r
      await page.waitForTimeout(120)
    }
    throw Error('场景没有更新')
  }
  await waitRevision(third.revision)
  const afterUpdate = await read()
  const lenses = async () =>
    page.evaluate(async (id) => {
      const { evaluateChannelsAt } = await import('/src/creative-scene/timeline/evaluate.ts')
      const { scene } = await (await import('/src/creative-scene/api.ts')).readScene(id)
      return scene.timeline.markers.map(
        (m) =>
          evaluateChannelsAt(scene, m.frame).objects.find((o) => o.id === m.camera_object_id).camera.focal_mm,
      )
    }, docID)
  assert.deepEqual(await lenses(), [37, 35, 50])
  await page.waitForFunction(
    () =>
      document.querySelector('.ph-top')?.textContent.includes('未拍摄') === false &&
      !document.querySelector('.ph-top')?.textContent.includes('保存'),
  )
  await click('撤销')
  await waitRevision(afterUpdate.revision)
  assert.deepEqual(await lenses(), [37, 85, 50])
  const undone = await read()
  await click('重做')
  await waitRevision(undone.revision)
  assert.deepEqual(await lenses(), [37, 35, 50])
  await page.reload()
  await ph.waitFor()
  await click('查看 回望')
  await page.waitForFunction(() => document.querySelector('.pr-camera-info')?.title.includes('35 mm'))
  await click('对比')
  await ph.locator('.ph-compare img').last().waitFor({ timeout: 40000 })
  await click('关闭对比')
  console.log('4b 通过 · 更新中间镜、原生撤销重做、刷新、比较')
  await click('布光')
  await click('冷暖双灯')
  await click('确认放置')
  await click('单灯预览')
  assert.equal(await button('拍摄分镜').isDisabled(), true)
  await click('结束单灯预览')
  await click('−1 档')
  await ph.locator('.ph-monitor[aria-busy=false] img').waitFor({ timeout: 40000 })
  await shot('lights')
  await shoot('冷暖对照', '存为备选')
  const lit = await read()
  assert.equal(lit.scene.timeline.markers.at(-1).variant_kind, 'light')
  assert.equal(lit.scene.objects.filter((o) => o.light?.type === 'area').length, 2)
  console.log('5 通过 · 冷暖双灯、单灯预览、保存试灯')

  await ph.getByText('使用本镜', { exact: true }).click()
  await click('收录到拍摄策划')
  const intake = page.getByRole('dialog', { name: '收录到策划' })
  await intake.waitFor()
  await intake.getByRole('button', { name: '收录并打开策划' }).click()
  await intake.waitFor({ state: 'detached' })
  const hasPlan = await page.evaluate(async (id) => {
    const { fetchCanvas } = await import('/src/shootexpo/data.ts')
    const { readPlan, planType } = await import('/src/shootdemo/data.ts')
    const board = await fetchCanvas(id)
    const node = board.nodes.find((n) => n.metadata.type_key === planType)
    return node && (await readPlan(node.data.document_id)).plan
  }, id)
  assert.ok(JSON.stringify(hasPlan)?.includes(lit.scene.timeline.markers.at(-1).id))
  console.log('7 通过 · 试灯备选写入策划后读回正确分镜')
  assert.deepEqual(errors, [])
} catch (e) {
  await shot('error')
  console.log((await page.locator('body').innerText()).slice(-560))
  throw e
} finally {
  await browser.close()
}
