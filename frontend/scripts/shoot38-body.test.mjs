import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Vector2, Vector3, Matrix4 } from 'three'
import { skeleton } from './direct-frame.mjs'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { BodyRig, female, male } from '../src/shootpose/body.ts'
import { readBuiltin, poseCard } from '../src/shootpose/builtin.ts'
import { tryPose, whole, blankTake, camera } from '../src/shootpose/frame.ts'
import { syncGrip, gripStats } from '../src/shootbinding/grip.ts'
import { ikChains } from '../src/creative-scene/pose/ik.ts'
import { swivel, ends, bendArc, projectArc } from '../src/shootphoto/limbArc.ts'
import { balance, turnBody } from '../src/shootphoto/bodyMotion.ts'
const local = existsSync(new URL('../../var/v9/builtin/catalog.json', import.meta.url))
if (!local && process.env.SHOOT_REQUIRE_MODELS === '1') throw Error('需要本地素体')
const make = (id) => new BodyRig(id, skeleton(builtinModel(id)))
function look(rig) {
  return syncGrip(
    rig,
    tryPose(
      rig,
      { ...blankTake(), body: rig.id },
      readBuiltin(poseCard('pose_cosplay_breakthrough@1').builtin),
      whole,
    ),
  )
}
const xyz = (rig, t, k) => {
  rig.set(t.pose)
  return rig.point(k)
}
const near = (a, b, tol = 0.003) => assert.ok(a.distanceTo(b) < tol, a.distanceTo(b) + ' m')
const check = (rig, a, b, locks) => {
  for (const end of locks) near(xyz(rig, a, end), xyz(rig, b, end))
  for (const end of ends) {
    const [root, mid] = ikChains[end]
    for (const [from, to] of [
      [root, mid],
      [mid, end],
    ]) {
      const len = (t) => xyz(rig, t, from).distanceTo(xyz(rig, t, to))
      assert.ok(Math.abs(len(a) - len(b)) < 0.00001)
    }
  }
}
for (const id of [female, male]) {
  test(id + ' 近伸直、镜像肘膝与轴向退化稳定', { skip: !local }, () => {
    const rig = make(id),
      straight = { ...blankTake(), body: id }
    const t = look(rig)
    for (const e of ends) {
      rig.set(straight.pose)
      const arc = bendArc(rig, e, new Matrix4(), camera(t.lens), 820, 620)
      assert.ok(Number.isFinite(projectArc(arc, new Vector2(0, -50), 0)))
      if (arc.radius.length() < 0.006) assert.equal(projectArc(arc, new Vector2(0, -50), 12), 12)
      for (const deg of [-40, -15, 15, 40]) {
        const turned = syncGrip(rig, swivel(rig, t, e, deg))
        check(rig, t, turned, ends)
        if (e === 'leftHand' && t.gear[0].link.targets?.some((q) => q.bone === e))
          assert.ok(turned.gear[0].link.targets[0].pole)
      }
    }
  })
  test(id + ' 手扶墙、脚着地和放开单侧', { skip: !local }, () => {
    const rig = make(id)
    const t = { ...look(rig), gear: [] }
    const a = turnBody(rig, t, { rightHand: true }, 'chest', new Vector3(0, 1, 0), -5)
    check(rig, t, a.take, ['rightHand', 'rightFoot', 'leftFoot'])
    const b = turnBody(rig, t, { rightHand: false }, 'chest', new Vector3(0, 1, 0), -5)
    assert.ok(xyz(rig, t, 'rightHand').distanceTo(xyz(rig, b.take, 'rightHand')) > 0.005)
    const newHip = xyz(rig, t, 'hips').add(new Vector3(0, -0.055, 0))
    const c = balance(rig, t, { rightFoot: false }, newHip)
    check(rig, t, c.take, ['leftFoot'])
    near(xyz(rig, c.take, 'hips'), newHip)
    assert.ok(xyz(rig, t, 'rightFoot').distanceTo(xyz(rig, c.take, 'rightFoot')) > 0.04)
  })
  test(id + ' 持剑沉胯与抬高至臂展极限', { skip: !local }, () => {
    const rig = make(id)
    const t = look(rig)
    const r = balance(rig, t, {}, xyz(rig, t, 'hips').add(new Vector3(0, -0.035, 0)))
    check(rig, t, r.take, ends)
    for (const g of r.take.gear) for (const p of gripStats(rig, r.take, g)) assert.ok(p.palmGap <= 0.003)
    const high = balance(rig, t, {}, xyz(rig, t, 'hips').add(new Vector3(0, 1, 0)))
    assert.ok(high.message.includes('极限'))
    check(rig, t, high.take, ends)
  })
}
