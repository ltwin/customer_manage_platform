import test from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4 } from 'three'
import { existsSync } from 'node:fs'
import { skeleton } from './direct-frame.mjs'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { BodyRig, female, v, angles } from '../src/shootpose/body.ts'
import { readBuiltin, poseCard } from '../src/shootpose/builtin.ts'
import { tryPose, whole, blankTake } from '../src/shootpose/frame.ts'
import {
  syncGrip,
  gripStats,
  lockItem,
  changeProp,
  adjustItem,
  selectItem,
  freeSupport,
} from '../src/shootbinding/grip.ts'
import { registerRig, actorRig, evaluateLinks } from '../src/shootbinding/native.ts'
import { gearAt } from '../src/shootcamera/session.ts'
import { studioObjects } from '../src/shootpose/layout.ts'
import { worldOf, localMatrix } from '../src/creative-scene/state/world.ts'
import { moveLinked, around, contactPoint } from '../src/creative-scene/rig/contactTransform.ts'
const local = existsSync(new URL('../../var/v9/builtin/catalog.json', import.meta.url))
if (!local && process.env.SHOOT_REQUIRE_MODELS === '1') throw Error('需要本地素体')
function subject(fixed = false) {
  const rig = new BodyRig(female, skeleton(builtinModel(female)))
  registerRig('builtin:' + female, rig.fresh())
  const t = syncGrip(
    rig,
    tryPose(rig, blankTake(), readBuiltin(poseCard('pose_cosplay_breakthrough@1').builtin), whole),
  )
  const raw = studioObjects(fixed ? lockItem(rig, t, t.gear[0]) : t, rig)
  const [actor, , object] = raw.objects
  const frame = 18
  const parent = {
    ...actor,
    id: 'group',
    kind: 'group',
    model: undefined,
    pose: undefined,
    transform: {
      position: [-1, 0.7, 0.6],
      scale: [1.12, 1.12, 1.12],
      rotation: angles([-30, 4, 7]).toArray(),
    },
  }
  actor.parent_id = parent.id
  object.parent_id = parent.id
  raw.objects.push(parent)
  return { rig, raw, frame, id: object.id, actor, parent }
}
for (const fixed of [false, true])
  test((fixed ? '固定' : '手持') + ' · 旋转父级与等比缩放下的双手和握点', { skip: !local }, () => {
    const { rig, raw, frame, id, actor } = subject(fixed)
    const before = evaluateLinks(raw, frame)
    const world = worldOf(before.scene.objects)
    const prop = before.scene.objects.find((o) => o.id === id)
    const active = contactPoint(prop, frame)
    const guide = gearAt([prop], frame, 1.12, world(actor.id), world)
    assert.equal(guide.length, 1)
    const report = gripStats(rig, { pose: before.scene.objects[0].pose }, guide[0])
    assert.ok(report.length === 2 && report.every((c) => c.error < 0.003 && c.palmGap < 0.003))
    const rotation = around(prop.transform, active, new Matrix4().makeRotationZ(-Math.PI / 12))
    const changes = moveLinked(raw, before.scene, frame, [{ ...rotation, id }], actorRig)
    const applied = { ...raw, objects: raw.objects.map((o) => changes.objects.get(o.id) ?? o) }
    const after = evaluateLinks(applied, frame)
    const stats = after.stats.get(id)
    assert.equal(stats.contacts.length, 2)
    for (const x of stats.contacts) assert.ok(x.error < 0.003 && x.palmGap < 0.003, JSON.stringify(x))
    const p = worldOf(after.scene.objects)(id)
    assert.ok(!p.equals(world(id)))
    assert.ok(
      v(active)
        .applyMatrix4(p)
        .distanceTo(v(active).applyMatrix4(world(id))) < 0.003,
    )
    for (let i = 0; i < 40; i++) assert.deepEqual(evaluateLinks(applied, frame).scene, after.scene)
    assert.deepEqual(raw.objects[0].pose, actor.pose)
  })
test('普通骨骼挂接只更新偏移，父级显式锁定不动', { skip: !local }, () => {
  const { raw, frame, id, parent } = subject()
  const prop = raw.objects.find((o) => o.id === id)
  const k = prop.bone_links[0]
  prop.bone_links = [{ ...k, mode: 'parent', targets: undefined }]
  const before = evaluateLinks(raw, frame).scene
  const t = before.objects.find((o) => o.id === id).transform
  const delta = [{ id, ...t, position: t.position.map((v) => v + 0.03) }]
  const r = moveLinked(raw, before, frame, delta, actorRig)
  assert.equal(r.objects.size, 1)
  const after = evaluateLinks(
    { ...raw, objects: raw.objects.map((o) => r.objects.get(o.id) ?? o) },
    frame,
  ).scene
  const next = after.objects.find((o) => o.id === id)
  assert.ok(
    localMatrix(next.transform).elements.every(
      (v, i) => Math.abs(localMatrix(delta[0]).elements[i] - v) < 1e-5,
    ),
  )
  parent.locked = true
  assert.throws(() => moveLinked(raw, before, frame, delta, actorRig), /锁定/)
})

for (const [kind, scale] of [
  ['直剑', 1],
  ['直剑', 0.5],
  ['长棍', 1],
])
  test(
    '能沿握点转动' + (scale < 1 ? '单手短剑' : kind) + '，旋转后的父级仍保留手掌接触',
    { skip: !local },
    () => {
      const { rig, actor, parent } = subject()
      const initial = syncGrip(
        rig,
        tryPose(rig, blankTake(), readBuiltin(poseCard('pose_cosplay_breakthrough@1').builtin), whole),
      )
      const next =
        kind === '直剑'
          ? selectItem(rig, freeSupport(initial, initial.gear[0]), 'right', kind)
          : changeProp(rig, initial, initial.gear[0], kind)
      const sized = scale === 1 ? next : adjustItem(next, next.gear[0], { size: scale })
      const raw = studioObjects(syncGrip(rig, sized), rig)
      const [body, , prop] = raw.objects
      assert.equal(prop.transform.scale[1], scale)
      body.parent_id = actor.parent_id
      prop.parent_id = actor.parent_id
      raw.objects.push(parent)
      const frame = 0
      const before = evaluateLinks(raw, frame)
      const obj = before.scene.objects.find((o) => o.id === prop.id)
      const sockets = before.stats.get(obj.id).contacts
      assert.equal(sockets.length, kind === '直剑' ? 1 : 2)
      const pivot = contactPoint(obj, frame)
      const tf = around(obj.transform, pivot, new Matrix4().makeRotationZ(-0.055))
      const moved = moveLinked(raw, before.scene, frame, [{ id: obj.id, ...tf }], actorRig)
      const after = evaluateLinks(
        { ...raw, objects: raw.objects.map((o) => moved.objects.get(o.id) ?? o) },
        frame,
      )
      const updated = after.stats.get(obj.id).contacts
      assert.equal(updated.length, sockets.length)
      assert.ok(sockets[0].socket.distanceTo(updated[0].socket) < 0.003)
      assert.ok(
        updated.every((c) => c.error < 0.003 && c.palmGap < 0.003),
        JSON.stringify(updated),
      )
    },
  )
