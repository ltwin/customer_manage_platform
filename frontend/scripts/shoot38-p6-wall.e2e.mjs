import { studio, range } from './shoot38-studio.mjs'
import { manipulate, skinPoint } from './shoot38-surface.mjs'
import assert from 'node:assert/strict'
await studio('P6b', async (h) => {
  const { open, snap, shot, click, ph, page, drag, ready, until } = h
  const { doc } = await open(false)
  const start = await snap()
  const move = await drag(start.xy.rightHand, [65, 26], { tag: '扶墙落点' })
  const p = move.points.rightHand
  await page.evaluate(
    async ({ doc, p }) => {
      const { readScene, commandScene } = await import('/src/creative-scene/api.ts')
      const { newPrimitive } = await import('/src/creative-scene/editing.ts')
      const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
      const d = await readScene(doc)
      const o = newPrimitive('box@1', [p[0], p[1] - 0.5, p[2] - 0.085], d.scene.objects)
      o.primitive.params = { width: 0.32, height: 1.6, depth: 0.1 }
      o.name = 'V38 支撑墙'
      await commandScene(currentAccount(), doc, crypto.randomUUID(), new Date().toISOString(), {
        expected: { objects: d.unit_revs.objects },
        operations: [{ op: 'add_objects', objects: [o] }],
      })
      ;(await import('/src/creative-canvas/editor/canvasEvents.ts')).notifyCanvasInvalidate()
    },
    { doc, p },
  )
  await until(async () => (await snap()).objects.some((o) => o.name === 'V38 支撑墙'))
  await ready()
  await click('右手 · 随身体')
  const chest = await manipulate(h, 'chest', [15, 0])
  const error = range(chest.points.rightHand, p)
  console.log('支点误差', error * 1000)
  assert.ok(error < 0.003)
  assert.ok(range(chest.points.leftHand, move.points.leftHand) > 0.01)
  await shot('wall')
  await page.mouse.click(...chest.xy.rightHand)
  await click('右手 · 固定在此处')
  const free = await manipulate(h, 'chest', [-10, 0])
  assert.ok(range(free.points.rightHand, p) > 0.01)
  const head = await skinPoint(page, 'head')
  await drag(head, [250, 0], { hold: true })
  assert.ok((await ph.locator('.pv-value').innerText()).includes('范围'))
  await shot('head-limit')
  await page.mouse.move(...head)
  await page.mouse.up()
  const back = await snap('回到起点')
  assert.equal(back.past, free.past)
  assert.deepEqual(back.transform, start.transform)
  assert.ok(range(back.points.head, free.points.head) < 0.003)
  await page.mouse.click(...head)
  await h.keys('1')
  await shot('front')
})
