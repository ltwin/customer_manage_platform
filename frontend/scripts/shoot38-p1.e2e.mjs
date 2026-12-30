import { studio, range, write } from './shoot38-studio.mjs'
import assert from 'node:assert/strict'
await studio(
  'P1',
  async ({ open, page, ph, snap, shot, drag, keys, click, ready, enter, until, read, settle }) => {
    const { doc } = await open()
    const base = await snap('start')
    const locked = (st) => {
      assert.deepEqual(st.objects, base.objects)
      assert.equal(st.past, base.past)
      assert.equal(st.revision, base.revision)
    }
    for (const [label, part, opt] of [
      ['空处', null, { button: 'middle' }],
      ['胸', 'chest', { key: 'Alt' }],
      ['右腕', 'rightHand', { button: 'middle' }],
      ['剑身', 'sword', { key: 'Alt' }],
      ['脚', 'leftFoot', { button: 'middle', key: 'Shift' }],
      ['推拉', 'hips', { button: 'middle', key: 'Control' }],
      ['灯架', 'light', { key: 'Alt' }],
    ]) {
      await click(part === 'light' ? '影棚全景' : '聚焦人物')
      const st = await snap()
      const pt =
        part === 'light'
          ? await ph.locator('[aria-label="影棚选择 灯 1"]').evaluate((el) => {
              const b = el.getBoundingClientRect()
              return [b.x + b.width / 2, b.y + b.height / 2]
            })
          : part === 'sword'
            ? st.holds[0].xy
            : part
              ? st.xy[part]
              : [st.xy.hips[0] - 140, st.xy.hips[1]]
      const next = await drag(pt, [31, -26], { ...opt, tag: label })
      assert.ok(range(next.cam, st.cam) > 0.001, label)
      assert.equal(st.picked, next.picked)
      locked(next)
    }
    await click('聚焦人物')
    let pt = (await snap()).xy.rightHand
    await page.mouse.click(...pt)
    await keys('.')
    const wrist = await snap('聚焦腕')
    assert.ok(range(wrist.free.target, wrist.points.rightHand) < 0.001)
    await keys('1 3 7 5')
    const top = await snap('正交顶视')
    assert.ok(top.free.elevation > 89)
    assert.equal(top.projection[15], 1)
    await keys('0')
    const view = await snap('查看机位')
    locked(view)
    await drag([view.xy.hips[0], view.xy.hips[1]], [26, 14], { button: 'middle' })
    locked(await snap('查看返回'))
    await keys('1 5')
    const wheel = async (axis, dy, extra = {}) => {
      await ph.locator('.ph-stageview').dispatchEvent('wheel', { deltaX: axis, deltaY: dy, ...extra })
      return snap('设备模拟')
    }
    const before = await snap()
    const orbit = await wheel(7, -8)
    assert.notEqual(before.free.yaw, orbit.free.yaw)
    const pan = await wheel(-8, 8, { shiftKey: true })
    assert.ok(range(orbit.free.target, pan.free.target) > 0)
    const zoom = await wheel(0, 8, { ctrlKey: true })
    assert.ok(zoom.free.distance > pan.free.distance)
    locked(zoom)
    await ph.locator('[aria-label="新分镜名称"]').fill('1375')
    await ph.locator('[aria-label="新分镜名称"]').press('1')
    const input = await snap()
    assert.deepEqual(input.cam, zoom.cam)
    await ph.locator('[aria-label="新分镜名称"]').fill('')
    await click('聚焦人物')
    await page.mouse.click(...(await snap()).xy.rightHand)
    await keys('. 5')
    const anchor = await snap('放大')
    await shot('photo')
    const native = async () =>
      page.evaluate(() => {
        const { ui, handle, projected } = globalThis.edit38
        const s = ui.getState()
        return {
          sel: s.selection,
          pose: s.poseMode?.selected,
          frame: s.frame,
          eye: handle.current?.captureViewLock(),
          past: projected.past.length,
        }
      })
    const logs = []
    for (let i = 0; i < 3; i++) {
      await click('通用模式')
      await ph.waitFor({ state: 'detached' })
      await until(async () => (await native()).eye?.ortho)
      await page.waitForTimeout(300)
      const gen = await native()
      console.log('通用', i, gen.sel.active, gen.pose, gen.eye.target, gen.eye.zoom)
      assert.equal(gen.sel.active, anchor.actor)
      assert.equal(gen.pose.at(-1), 'rightHand')
      assert.equal(gen.frame, anchor.marker.frame)
      assert.equal(gen.past, anchor.past)
      if (!i) {
        await page.waitForTimeout(2350)
        await shot('general')
      }
      logs.push(gen)
      await enter()
      await ready()
      const back = await snap('往返' + i)
      console.log(i, '往返偏差', range(back.cam, anchor.cam), range(back.xy.rightHand, anchor.xy.rightHand))
      assert.equal(back.handle, 'rightHand')
      assert.equal(back.picked, anchor.actor)
      assert.ok(range(back.xy.rightHand, anchor.xy.rightHand) < 2)
      assert.ok(range(back.cam, anchor.cam) < 0.001)
      locked(back)
    }
    await click('通用模式')
    const canvas = page.locator('.cc-scene-viewport canvas').first()
    const box = await canvas.boundingBox()
    await settle()
    await page.waitForTimeout(350)
    for (const [key, button] of [
      ['Alt', 'left'],
      [null, 'middle'],
      ['Shift', 'middle'],
      ['Control', 'middle'],
    ]) {
      const start = await native()
      if (key) await page.keyboard.down(key)
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down({ button })
      await page.mouse.move(box.x + box.width / 2 + 42, box.y + box.height / 2 + 21, { steps: 8 })
      await page.mouse.up({ button })
      if (key) await page.keyboard.up(key)
      await page.waitForTimeout(320)
      const end = await native()
      assert.notDeepEqual(end.eye, start.eye, '通用导航 ' + key)
      assert.deepEqual(end.sel, start.sel)
      assert.deepEqual(end.pose, start.pose)
      assert.equal(end.past, start.past)
      logs.push({ key, button, start, end })
    }
    write('native', logs)
    assert.equal((await read(doc)).revision, base.revision)
  },
)
