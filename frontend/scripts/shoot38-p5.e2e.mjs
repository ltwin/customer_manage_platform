import { studio, range } from './shoot38-studio.mjs'
import { manipulate, skinPoint } from './shoot38-surface.mjs'
import assert from 'node:assert/strict'
await studio('P5', async (h) => {
  const { page, click, open, snap, shot, keys, drag, until, ready, ph } = h
  const { doc } = await open(false)
  await click('切换调整面板')
  const start = await snap('T 形')
  let count = 0
  for (const [key, delta, affected, shift] of [
    ['rightUpperArm', [4, -39], 'rightLowerArm'],
    ['rightLowerArm', [-4, -39], 'rightHand'],
    ['rightHand', [-27, -8], 'wrist', true],
    ['leftFoot', [-28, -6], 'leftFoot'],
    ['head', [-30, 8], 'headTurn'],
  ]) {
    const before = await snap()
    const after = await manipulate(h, key, delta, shift)
    assert.deepEqual(after.transform, start.transform)
    const [field, k] =
      affected === 'headTurn'
        ? ['rot', 'head']
        : affected === 'wrist'
          ? ['rot', 'rightHand']
          : ['points', affected]
    assert.ok(range(after[field][k], before[field][k]) > 0.003, '没有编辑' + key)
    assert.equal(after.past, ++count)
  }
  const after = await snap('综合')
  await shot('pose')
  const arm = await skinPoint(page, 'rightUpperArm')
  await drag(arm, [45, 12], { key: 'Alt', tag: '导航' })
  const orbit = await snap()
  assert.deepEqual(orbit.objects, after.objects)
  assert.notDeepEqual(orbit.cam, after.cam)
  await click('聚焦人物')
  const point = await skinPoint(page, 'head')
  await page.mouse.click(...point, { button: 'right' })
  const choices = ph.locator('.pv-context [role=menuitem]')
  const labels = await choices.allTextContents()
  console.log(labels)
  assert.ok(labels.some((x) => x.includes('头')))
  await keys('Escape')
  await click('切换调整面板')
  await click('布光')
  assert.equal(await ph.locator('.pv-hinge,.pr-target').count(), 0)
  await click('摆姿')
  await h.shoot(doc, 1)
  await ready()
  const saved = await snap('保存')
  for (const k of ['rightHand', 'rightLowerArm', 'leftFoot', 'head'])
    assert.ok(range(saved.points[k], after.points[k]) < 0.003)
  await page.evaluate(async (doc) => {
    const { readScene, commandScene } = await import('/src/creative-scene/api.ts')
    const { newObjectID } = await import('/src/creative-scene/ids.ts')
    const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
    const d = await readScene(doc)
    const o = d.scene.objects.find((v) => v.model?.builtin === 'body_female@1')
    const other = {
      ...o,
      name: 'V38后排',
      id: newObjectID(),
      animation: undefined,
      order: 200,
      transform: { ...o.transform, position: [0.02, 0, -0.36] },
    }
    await commandScene(currentAccount(), doc, crypto.randomUUID(), new Date().toISOString(), {
      expected: { objects: d.unit_revs.objects },
      operations: [{ op: 'add_objects', objects: [other] }],
    })
    ;(await import('/src/creative-canvas/editor/canvasEvents.ts')).notifyCanvasInvalidate()
  }, doc)
  await until(async () => (await snap()).objects.some((x) => x.name === 'V38后排'))
  await ready()
  await click('聚焦人物')
  const front = await snap('双人')
  const p = await skinPoint(page, 'head')
  await page.mouse.click(...p, { button: 'right' })
  await shot('overlap')
  const options = await choices.allTextContents()
  console.log('双人重叠', options)
  assert.ok(options.some((x) => x.includes('V38后排')))
  await keys('Escape')
  const next = await manipulate(h, 'head', [18, 0])
  const rear = (s) => s.objects.find((o) => o.name === 'V38后排')
  assert.equal(next.actor, front.actor)
  assert.deepEqual(rear(next), rear(front))
  assert.notDeepEqual(next.rot.head, front.rot.head)
})
