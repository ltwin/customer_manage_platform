import { studio, range } from './shoot38-studio.mjs'
import assert from 'node:assert/strict'
await studio(
  'P0',
  async ({
    open,
    page,
    snap,
    shot,
    drag,
    keys,
    ph,
    click,
    btn,
    baseline,
    shoot,
    visit,
    until,
    read,
    ready,
  }) => {
    const { doc, url } = await open()
    const base = await snap('原位')
    console.log('原始', base.xy.rightHand, base.xy.rightLowerArm)
    const camera = (st) => st.objects.find((o) => o.id === st.marker.camera_object_id)
    const wrist = base.xy.rightHand
    const chest = base.xy.chest
    const samples = [
      ['E01', chest, [46, 0], { key: 'Alt' }],
      ['E02', wrist, [32, -12], { button: 'middle' }],
      ['E02 orbit', wrist, [28, 4], {}],
      ['E03', base.xy.rightLowerArm, [0, -40], {}],
    ]
    for (const [tag, p, d, options] of samples) {
      await click('聚焦人物')
      if (tag === 'E02 orbit') await click('环绕')
      const cur = await drag(p, d, { ...options, tag })
      const changed =
        JSON.stringify(base.transform) !== JSON.stringify(cur.transform) ||
        range(base.points.rightHand, cur.points.rightHand) > 0.0001 ||
        range(base.points.rightLowerArm, cur.points.rightLowerArm) > 0.0001
      console.log(tag, cur.transform.position, '改姿态或站位', changed)
      await shot(tag.replace(' ', '-'))
      if (!baseline) {
        assert.deepEqual(cur.transform, base.transform, tag)
        assert.deepEqual(camera(cur), camera(base), tag)
        if (tag !== 'E03') assert.ok(!changed, tag)
      }
      if (changed) {
        await keys('Control+z')
        await until(async () => range((await snap()).points.rightHand, base.points.rightHand) < 0.001)
      }
    }
    await click('聚焦人物')
    const adjusted = await drag(wrist, [38, -20], { tag: 'E05' })
    const error = range(adjusted.controls['左手'], adjusted.xy.leftHand)
    await click('握点')
    await click('道具')
    await shot('E05')
    const warning = await ph.locator('.gr-alert').allTextContents()
    console.log(
      '左腕投影偏差',
      error,
      'px',
      warning,
      adjusted.holds.map((c) => c.palm),
    )
    if (!baseline) {
      assert.ok(error <= 2)
      assert.ok(
        adjusted.holds.length === 2 && adjusted.holds.every((c) => c.mm < 3 && c.palm != null && c.palm < 3),
      )
      assert.equal(warning.length, 0)
    }
    await click('摆姿')
    await keys('Control+z')
    const undo = await snap('E08 undo')
    console.log('撤销后部位', undo.handle)
    if (!baseline) assert.equal(undo.handle, 'rightHand')
    await keys('Control+Shift+z')
    await snap('redo')
    await shoot(doc, 2)
    await visit(1)
    await click('道具')
    await click('固定')
    const fixed = await shoot(doc, 3)
    const blade = fixed.objects.find((o) => o.name === '大剑')
    assert.equal(blade.link.mode, 'fixed')
    assert.equal(blade.link.targets.length, 2)
    await visit(2)
    await visit(3)
    await click('道具')
    const readback = await ph.locator('.gr-handbar').innerText()
    console.log('E07', readback)
    await shot('E07')
    if (baseline) return
    assert.ok(!readback.includes('空手'))
    await page.goto(url + '?rehearse=' + doc)
    await page.reload()
    await ready()
    const index = (await read(doc)).scene.timeline.markers.length
    await visit(index)
    await click('道具')
    assert.equal(await btn('固定').getAttribute('aria-pressed'), 'true')
    await click('松开')
    const free = await snap('release')
    assert.ok(range(blade.world, free.objects.find((o) => o.id === blade.id).world) < 0.0001)
    await keys('Control+z')
    await click('摆姿')
    const start = await snap()
    const held = await drag(start.xy.rightHand, [257, -140], { tag: '固定时手不能移动剑' })
    assert.deepEqual(held.objects, start.objects)
    assert.equal(held.past, start.past)
    await click('道具')
    await keys('g x 2 Enter')
    const far = await snap('直接移动固定剑到臂展外')
    assert.ok(far.holds.some((c) => c.mm > 3))
    await ph.locator('.gr-alert').first().waitFor()
    await shot('beyond')
    await keys('Control+z')
  },
)
