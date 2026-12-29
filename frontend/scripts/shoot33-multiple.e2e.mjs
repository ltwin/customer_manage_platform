import assert from 'node:assert/strict'
import { chromium } from 'playwright'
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
  await page.goto(demoURL('v33'))
  await page.locator('.cc-canvas-controls').waitFor()
  const test = await page.evaluate(async () => {
    const { create } = await import('/src/shootexpo/data.ts')
    const { createScene, studioObjects } = await import('/src/shootpose/bridge.ts')
    const { grounds } = await import('/src/shootphoto/grounds.ts')
    const { female, loadBody } = await import('/src/shootpose/body.ts')
    const { blankTake } = await import('/src/shootpose/frame.ts')
    const { readScene } = await import('/src/creative-scene/api.ts')
    const { newObjectID } = await import('/src/creative-scene/ids.ts')
    const { enter, capture, materialize } = await import('/src/shootphoto/scene.ts')
    const { commit } = await import('/src/shootcamera/session.ts')
    const canvas = await create('V33 双人复核 ' + Date.now())
    const rig = await loadBody(female)
    const layout = studioObjects(blankTake(), rig)
    layout.objects[0].name = '同伴'
    layout.objects[0].transform.position = [-0.9, 0, 0]
    const lead = rig.actor({}, newObjectID())
    lead.name = '主角'
    layout.objects.push(lead, ...grounds('studio_medium'))
    const node = await createScene(canvas, '双人棚', layout)()
    const doc = await readScene(node.data.document_id)
    const leadId = doc.scene.objects.find((o) => o.name === '主角').id
    const b = await enter(doc, 0, undefined, leadId)
    const args = capture(b, materialize(b, b.initial), '现场')
    await commit(canvas, { origin: doc, operations: args.ops, markers: [args.marker] })
    const stale = capture(b, materialize(b, b.initial), '过期')
    let reason = ''
    try {
      await commit(canvas, { origin: doc, operations: stale.ops, markers: [stale.marker] })
    } catch (e) {
      reason = e.message
    }
    return { canvas, doc: doc.id, reason, count: (await readScene(doc.id)).scene.timeline.markers.length }
  })
  console.log(test)
  if (!test.reason || test.count !== 2) throw Error('stale write')
  await page.goto(demoURL('v33') + '#/creative/canvases/' + test.canvas + '?rehearse=' + test.doc)
  await ph.getByRole('button', { name: /主角/ }).first().click()
  await click('姿态预设')
  const lead = button('顶视图选择 主角')
  const other = button('顶视图选择 同伴')
  const name = ph.getByRole('combobox', { name: '目标人物' })
  const stage = ph.locator('.ph-stageview')
  const preview = button('预览姿态 低位反挑')
  const joints = () => ph.locator('.pr-target').evaluateAll((nodes) => nodes.map((n) => n.style.cssText))
  const initial = await joints()
  const n = commands.length
  await preview.dragTo(stage, { targetPosition: { x: 60, y: 60 } })
  await ph.getByText(/请拖到目标人物/).click()
  assert.match(await name.innerText(), /主角/)
  assert.ok(await button('一键还原').isDisabled())
  await preview.dragTo(other)
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="目标人物"]')?.textContent.includes('同伴'),
  )
  const changed = await joints()
  assert.notDeepEqual(changed, initial)
  await lead.click()
  assert.deepEqual(await joints(), initial)
  await page.keyboard.press('Control+z')
  await other.click()
  assert.notDeepEqual(await joints(), changed)
  const hips = await button('拖动骨盆').boundingBox()
  const foot = await button('拖动右脚').boundingBox()
  const bounds = await stage.boundingBox()
  const chest = {
    x: Math.round(hips.x + hips.width / 2 - bounds.x),
    y: Math.round(hips.y + hips.height / 2 - bounds.y - (foot.y - hips.y) * 0.32),
  }
  await lead.click()
  assert.deepEqual(await joints(), initial)
  // The secondary actor has no joint controls. Hit the skinned torso itself.
  await preview.dragTo(stage, { targetPosition: chest })
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="目标人物"]')?.textContent.includes('同伴'),
  )
  assert.deepEqual(await joints(), changed)
  await page.keyboard.press('Control+z')
  await lead.click()
  await click('姿态库')
  await click('低位反挑')
  await button('套用姿态').waitFor()
  await button('低位反挑').dragTo(other)
  await ph.locator('.ph-drawer').waitFor({ state: 'detached' })
  assert.match(await name.innerText(), /同伴/)
  assert.deepEqual(await joints(), changed)
  await page.keyboard.press('Control+z')
  await name.click()
  await ph.getByRole('option', { name: /主角/ }).click()
  assert.deepEqual(await joints(), initial)
  assert.equal(commands.length, n)
  assert.ok(await button('一键还原').isDisabled())
  console.log('多人空地拒绝、定向落点、跨人试用转拖放、单步撤销与切换人物通过')
  await click('分镜')
  await click('抬起')
  await click('通用模式')
  await click('继续编辑')
  await click('拍摄分镜')
  await ph.locator('.ph-strip button').nth(2).waitFor()
  const final = await page.evaluate(async (id) => {
    const { readScene } = await import('/src/creative-scene/api.ts')
    const { evaluateChannelsAt } = await import('/src/creative-scene/timeline/evaluate.ts')
    const { scene } = await readScene(id)
    return scene.timeline.markers.map((m) =>
      evaluateChannelsAt(scene, m.frame)
        .objects.filter((o) => o.model)
        .map((o) => [o.name, !!o.pose?.head]),
    )
  }, test.doc)
  console.log(JSON.stringify(final))
  if (!final[2][1][1] || final[2][0][1] || final[1][1][1]) throw Error('wrong actor')
  await ph.locator('.ph-spec[data-ready=true]').waitFor({ timeout: 60000 })
  await shot('pair')
  await click('撤销')
  await ph.locator('.ph-strip button').nth(2).waitFor({ state: 'detached' })
  const snapshots = () =>
    page.evaluate(
      async (id) => (await (await import('/src/creative-scene/api.ts')).readScene(id)).scene,
      test.doc,
    )
  const undone = await snapshots()
  assert.equal(undone.timeline.markers.length, 2)
  assert.equal(undone.objects.filter((o) => o.camera).length, 2)
  await click('重做')
  await ph.locator('.ph-strip button').nth(2).waitFor()
  assert.equal((await snapshots()).timeline.markers.length, 3)
  await click('收藏当前分镜')
  await page.getByRole('dialog', { name: '收藏分镜', exact: true }).waitFor()
  console.log('撤销移除整镜和摄影机，重做恢复。已打开原生收藏入口。')
  assert.deepEqual(errors, [])
} catch (e) {
  await shot('error')
  console.log((await page.locator('body').innerText()).slice(-560))
  throw e
} finally {
  await browser.close()
}
