import { studio, range, write } from './shoot38-studio.mjs'
import { addBlocks, general, current } from './shoot38-set.mjs'
import assert from 'node:assert/strict'
await studio('P2', async (h) => {
  const { open, ph, click, keys, page, snap, shot, ready, until, enter, shoot, btn, settle } = h
  const { doc, url } = await open()
  const [cube, parent, child] = await addBlocks(h, doc)
  await ready()
  await click('现场清单')
  await click('选中 V38方块')
  const get = (s, id = cube) => s.objects.find((o) => o.id === id)
  const start = await snap('起点')
  assert.equal(start.picked, cube)
  const seq = ['g x 1 Enter', 'r x 3 0 Enter', 's 0 . 5 Enter']
  const photos = []
  for (const k of seq) {
    await keys(k)
    const st = await snap(k)
    console.log('摄影', k, get(st).transform, st.past)
    photos.push(get(st).world)
  }
  assert.equal((await snap()).past, start.past + 3)
  await shot('photo')
  await keys('g z 2 Escape')
  assert.ok(range(get(await snap()).world, photos.at(-1)) < 1e-6)
  await keys('r x 2')
  await page.mouse.click(695, 367, { button: 'right' })
  await settle()
  assert.equal(await ph.locator('.pv-context').count(), 0)
  assert.equal((await snap()).past, start.past + 3)
  await keys('g y 2')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  assert.ok(range(get(await snap()).world, photos.at(-1)) < 1e-6)
  for (let i = 2; i >= 0; i--) {
    await keys('Control+z')
    await until(
      async () => range((await current(page, cube)).world, i ? photos[i - 1] : get(start).world) < 1e-5,
    )
  }
  await ready()
  await general(h)
  const generalSteps = []
  for (const [i, k] of seq.entries()) {
    await keys(k)
    const state = await current(page, cube)
    console.log('通用', k, state.object.transform, range(state.world, photos[i]))
    assert.ok(range(state.world, photos[i]) < 1e-5)
    generalSteps.push(state)
  }
  write('native', generalSteps)
  await shot('general')
  await enter()
  await ready()
  const back = await snap('回到摄影')
  assert.ok(range(get(back).world, photos.at(-1)) < 1e-5)
  if (!(await btn('选中 V38子块').isVisible())) await click('现场清单')
  await click('选中 V38子块')
  const a = await snap('父级旋转')
  assert.equal(a.picked, child)
  await keys('g x x 1 Enter')
  const b = await snap('局部轴')
  const del = get(b, child).world[14] - get(a, child).world[14]
  console.log('子块局部X', del)
  assert.ok(Math.abs(del + 1) < 1e-5)
  await keys('Control+z')
  await ready()
  await click('选中 V38父组')
  await btn('选中 V38子块').click({ modifiers: ['Shift'] })
  await keys('g Shift+z 1 Tab 2 Enter')
  const grouped = await snap('父子锁面')
  for (const id of [parent, child]) {
    const delta = get(grouped, id)
      .world.slice(12, 15)
      .map((v, i) => v - get(a, id).world[12 + i])
    console.log('组平移', delta)
    assert.ok(range(delta, [1, 0, -2]) < 1e-5)
  }
  await keys('Control+z')
  await ready()
  await click('选中 V38方块')
  await click('移动')
  await shot('axis')
  const axis = ph.locator('.pv-gizmo g[aria-label="X 轴移动"] circle')
  const knob = await axis.boundingBox()
  await h.drag([knob.x + knob.width / 2, knob.y + knob.height / 2], [32, 0], { tag: '手柄' })
  const final = await snap()
  assert.ok(get(final).transform.position[0] - get(back).transform.position[0] > 0.01)
  assert.equal(final.past, back.past + 1)
  await shoot(doc, 2)
  await page.goto(url + '?rehearse=' + doc)
  await page.reload()
  await ready()
  const recovered = await h.visit(2)
  assert.ok(range(get(final).world, get(recovered).world) < 1e-5)
})
