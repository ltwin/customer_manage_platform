import { studio, range } from './shoot38-studio.mjs'
import assert from 'node:assert/strict'
await studio('P4', async ({ open, page, snap, drag, keys, shot, click, ready, shoot, visit, records }) => {
  const { doc } = await open()
  const cameraProof = async (name) => {
    if (!process.env.QA_SHOTS) return
    await click('交换视口')
    const monitor = page.locator('.ph-monitor canvas[data-live]').first()
    await page.waitForFunction(
      () => document.querySelector('.ph-monitor canvas[data-live]')?.getBoundingClientRect().height > 480,
    )
    await ready()
    await page.waitForTimeout(500)
    await monitor.screenshot({ path: process.env.QA_SHOTS + '/' + name + '.png' })
    await click('交换视口')
    await page.waitForFunction(
      () => document.querySelector('.ph-stageview')?.getBoundingClientRect().width > 600,
    )
    await ready()
    await page.waitForTimeout(250)
  }
  await cameraProof('take-before')
  const st = await snap('原始')
  const compare = (a, b) => {
    assert.deepEqual(a.transform, b.transform)
    for (const k of ['leftHand', 'rightHand', 'leftFoot', 'rightFoot', 'hips']) {
      const err = range(a.points[k], b.points[k])
      assert.ok(err < 0.003, k + '漂移 ' + err)
      const dot = Math.abs(a.rot[k].reduce((t, x, i) => t + x * b.rot[k][i], 0))
      assert.ok(dot > 0.999999, '末端旋转 ' + k)
    }
    assert.ok(a.holds.length === 2 && a.holds.every((x) => x.mm < 3 && x.palm < 3))
    assert.ok(range(a.objects.find((o) => o.camera).world, b.objects.find((o) => o.camera).world) < 0.00001)
  }
  console.log('原始高度', st.points.rightLowerArm[1] * 100)
  const elbow = st.xy.rightLowerArm
  assert.ok(range(elbow, st.controls.右肘) < 2)
  const up = await drag(elbow, [0, -40], { tag: '右肘自由拖', continuous: true, steps: 12 })
  await shot('lift')
  await cameraProof('take-after')
  console.log('抬肘', up.points.rightLowerArm[1] * 100, up.transform.position)
  compare(up, st)
  assert.ok(up.points.rightLowerArm[1] > st.points.rightLowerArm[1] + 0.015)
  let last = st
  for (const f of records.filter((r) => r.tag.includes('move'))) {
    compare(f, st)
    assert.ok(range(last.points.rightLowerArm, f.points.rightLowerArm) < 0.052, '跳变')
    last = f
  }
  await keys('Control+z')
  await ready()
  const target = async (end, deg) =>
    page.evaluate(
      async ({ end, deg }) => {
        const { s, c, w, h } = globalThis.probe38
        const { bendArc } = await import('/src/shootphoto/limbArc.ts')
        s.view.rig.set(s.focus.pose)
        const a = bendArc(s.view.rig, end, s.world(s.focus.id), c, w, h)
        return a.at(deg).sub(a.p).toArray()
      },
      { end, deg },
    )
  const vec = await target('rightHand', -40)
  console.log('投影40°', vec)
  const aimed = await drag(elbow, vec, { tag: '右肘40', steps: 14, key: 'Shift' })
  console.log('等价高度', aimed.points.rightLowerArm[1] * 100)
  compare(aimed, st)
  assert.ok(Math.abs(aimed.points.rightLowerArm[1] - 1.2313) < 0.003)
  await shot('forty')
  await keys('Control+z')
  await ready()
  for (let i = 0; i < 4; i++) await click('向左旋转弯曲方向')
  const nudged = await snap('面板40')
  compare(nudged, st)
  assert.ok(range(nudged.points.rightLowerArm, aimed.points.rightLowerArm) < 0.003)
  await shoot(doc, 2)
  const before = await snap('第二镜')
  for (const [joint, end, degree] of [
    ['leftLowerArm', 'leftHand', -20],
    ['leftLowerLeg', 'leftFoot', -25],
    ['rightLowerLeg', 'rightFoot', 18],
  ]) {
    const pre = await snap()
    const delta = await target(end, degree)
    const moved = await drag(pre.xy[joint], delta, { tag: joint, steps: 9 })
    console.log(joint, delta, range(moved.points[joint], pre.points[joint]))
    assert.ok(range(moved.points[joint], pre.points[joint]) > 0.002, joint)
    compare(moved, before)
    if (end === 'leftHand') {
      await click('还原当前部位')
      const reset = await snap('副手复位')
      assert.ok(range(reset.points.leftLowerArm, pre.points.leftLowerArm) < 0.003)
      compare(reset, before)
      await keys('Control+z')
      await ready()
      assert.ok(range((await snap()).points.leftLowerArm, moved.points.leftLowerArm) < 0.003)
    }
  }
  const next = await shoot(doc, 3)
  await visit(1)
  const reload = await visit(3)
  for (const k of ['rightLowerArm', 'leftLowerArm', 'leftLowerLeg', 'rightLowerLeg'])
    assert.ok(range(reload.points[k], next.points[k]) < 0.003)
  compare(reload, before)
  await shot('saved')
})
