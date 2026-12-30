import { studio, range } from './shoot38-studio.mjs'
import { manipulate } from './shoot38-surface.mjs'
import assert from 'node:assert/strict'
await studio('P6', async (h) => {
  const { open, snap, shot, click, drag, keys, shoot, visit } = h
  const { doc } = await open()
  const base = await snap('开始')
  const id = base.holds[0].id
  const sword = (st) => st.objects.find((o) => o.id === id)
  const feet = ['leftFoot', 'rightFoot']
  const check = (st, hands = 2) => {
    assert.deepEqual(st.transform, base.transform)
    assert.equal(st.holds.length, hands)
    for (const k of feet) assert.ok(range(base.points[k], st.points[k]) <= 0.003, k + '滑动')
    for (const hold of st.holds) assert.ok(hold.mm < 3 && hold.palm < 3, '脱手' + JSON.stringify(hold))
    assert.ok(
      range(st.objects.find((o) => o.camera).world, base.objects.find((o) => o.camera).world) < 0.00001,
    )
    for (const side of ['left', 'right'])
      for (const chain of [
        ['UpperArm', 'LowerArm', 'Hand'],
        ['UpperLeg', 'LowerLeg', 'Foot'],
      ]) {
        const [a, b, c] = chain.map((k) => side + k)
        for (const [from, to] of [
          [a, b],
          [b, c],
        ]) {
          const len = (s) => range(s.points[from], s.points[to])
          assert.ok(Math.abs(len(st) - len(base)) < 0.00001)
        }
      }
  }
  const low = await drag(base.xy.hips, [3, 20], { tag: '沉胯', continuous: true })
  console.log(
    '下沉',
    base.points.hips[1] - low.points.hips[1],
    low.holds.map((x) => x.palm),
  )
  assert.ok(low.points.hips[1] < base.points.hips[1] - 0.03)
  check(low)
  await shot('balance')
  const chest = await manipulate(h, 'chest', [15, -2])
  check(chest)
  console.log('胸转角差', range(low.rot.chest, chest.rot.chest))
  assert.ok(range(low.rot.chest, chest.rot.chest) > 0.005)
  const shoulder = await manipulate(h, 'rightShoulder', [4, -7])
  check(shoulder)
  assert.ok(range(shoulder.rot.rightShoulder, chest.rot.rightShoulder) > 0.002)
  const head = await manipulate(h, 'head', [-17, 6])
  check(head)
  await shot('pose')
  await keys('3')
  await h.settle()
  await shot('side')
  await click('聚焦人物')
  await shoot(doc, 2)
  await click('道具')
  await click('固定')
  await click('摆姿')
  const before = await snap('固定')
  const lean = await manipulate(h, 'chest', [-11, 1])
  check(lean)
  assert.ok(range(sword(before).world, sword(lean).world) < 0.0001)
  await click('道具')
  await click('松开副手')
  await click('摆姿')
  const a = await snap('单手支撑')
  const b = await manipulate(h, 'chest', [8, 1])
  check(b, 1)
  assert.ok(range(a.points.rightHand, b.points.rightHand) < 0.003)
  assert.ok(range(a.points.leftHand, b.points.leftHand) > 0.003)
  const arm = await manipulate(h, 'leftUpperArm', [18, -14])
  check(arm, 1)
  assert.ok(range(b.points.leftLowerArm, arm.points.leftLowerArm) > 0.003)
  await shot('one-hand')
  await click('道具')
  const origin = await snap('固定单手')
  await keys('g x 2')
  const far = await snap('超臂展')
  assert.ok(far.holds.some((k) => k.mm > 500))
  await shot('limit')
  await keys('Escape')
  const returned = await snap('恢复')
  assert.ok(range(sword(origin).world, sword(returned).world) < 0.00001)
  check(returned, 1)
  await keys('g x 2 Enter')
  assert.ok((await snap()).holds.some((k) => k.mm > 500))
  await keys('g x - 2 Enter')
  const home = await snap('拉回')
  check(home, 1)
  assert.ok(range(sword(origin).world, sword(home).world) < 0.00001)
  await shoot(doc, 3)
  const back = await visit(2)
  check(back)
  console.log(
    '足部最大位移',
    Math.max(
      ...h.records
        .filter((x) => x.tag.includes('沉胯'))
        .flatMap((s) => feet.map((k) => range(base.points[k], s.points[k]))),
    ) * 1000,
    'mm',
  )
})
