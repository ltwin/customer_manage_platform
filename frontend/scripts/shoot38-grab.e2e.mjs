import assert from 'node:assert/strict'
import { studio, range } from './shoot38-studio.mjs'
import { general, current } from './shoot38-set.mjs'

await studio('P3-drag', async (h) => {
  const { page, open, click, btn, drag, keys, ready, snap, enter, shot } = h
  await open()
  const start = await snap('起点')
  const sword = start.holds[0].id
  const obj = (s) => s.objects.find((o) => o.id === sword)
  const check = (s) => {
    assert.deepEqual(s.transform, start.transform)
    assert.equal(s.holds.length, 2)
    assert.ok(
      s.holds.every((x) => x.id === sword && x.mm < 3 && x.palm != null && x.palm < 3),
      JSON.stringify(s.holds),
    )
  }
  // Only use a real, visible hit in the mesh. Do not invoke any editor handler directly.
  const blade = () =>
    page.evaluate((id) => {
      const { s, c, w, h, surface, device } = globalThis.probe38
      const r = surface.current.getBoundingClientRect()
      for (const y of [0.78, 0.58, 0.9, 1.1, 0.45, 1.29]) {
        const q = c.position.clone().set(0, y, 0).applyMatrix4(s.world(id)).project(c)
        const xy = [r.left + ((1 + q.x) * w) / 2, r.top + ((1 - q.y) * h) / 2]
        if (document.elementFromPoint(...xy) === surface.current && device.current.pick(c, q)?.id === id)
          return xy
      }
      throw Error('找不到没有遮挡的剑身')
    }, sword)
  const point = await blade()
  const seen = await drag(point, [13, -10], { tag: '拖剑身', continuous: true })
  assert.equal(seen.picked, sword)
  assert.equal(seen.tab, 'gear')
  assert.equal(seen.past, start.past + 1)
  check(seen)
  assert.ok(range(seen.points.rightHand, start.points.rightHand) > 0.02)
  assert.ok(range(obj(start).world, obj(seen).world) > 0.02)
  await shot('drag')
  await keys('Control+z')
  await ready()
  assert.ok(range(obj(start).world, obj(await snap()).world) < 0.0001)
  await drag(await blade(), [15, 7], { hold: true })
  await keys('Escape')
  await page.mouse.up()
  const cancelled = await snap('取消拖动')
  assert.equal(cancelled.past, start.past)
  assert.ok(range(obj(start).world, obj(cancelled).world) < 0.0001)
  await click('摆姿')
  const [first, second] = start.holds
  const along = first.xy.map((v, i) => (v - second.xy[i]) * 0.2)
  const slid = await drag(start.xy.leftHand, along, { tag: '副手沿柄滑动' })
  check(slid)
  const grip = (s) => obj(s).link.targets[0].point[1]
  const slide = grip(slid) - grip(start)
  console.log('握柄方向滑动', slide * 1000, 'mm')
  assert.ok(Math.abs(slide) > 0.002)
  assert.ok(range(obj(start).world, obj(slid).world) < 0.0001)
  assert.equal(
    Math.sign(grip(slid) - obj(slid).link.driver.point[1]),
    Math.sign(grip(start) - obj(start).link.driver.point[1]),
  )
  await keys('Control+z')
  await ready()
  await click('道具')
  await click('拾取')
  await page.mouse.click(...(await blade()))
  assert.equal(await btn('拾取').getAttribute('aria-pressed'), 'true')
  const pivot = () =>
    page.evaluate(() => {
      const { s, c } = probe38
      return c.position.clone().fromArray(s.contact.point).applyMatrix4(s.world(s.current.id)).toArray()
    })
  const p = await pivot()
  await keys('r z 3 Enter')
  const fixed = await snap('自定义中心')
  check(fixed)
  const gap = range(p, await pivot())
  console.log('自选旋转中心变化', gap * 1000, 'mm')
  assert.ok(gap < 0.003)
  await keys('Control+z')
  await ready()
  await general(h)
  await keys('r z 3 Enter')
  const native = await current(page, sword)
  assert.ok(range(obj(fixed).world, native.world) < 0.0001)
  await enter()
  await ready()
  assert.equal(await btn('拾取').getAttribute('aria-pressed'), 'true')
  await keys('Control+z')
  await click('主握点')
  await click('固定')
  const planted = await snap('固定')
  const shifted = await drag(await blade(), [-5, 6], { tag: '固定后直接移剑' })
  check(shifted)
  assert.ok(range(obj(planted).world, obj(shifted).world) > 0.004)
  assert.ok(range(shifted.points.rightHand, planted.points.rightHand) > 0.004)
  await shot('fixed')
})
