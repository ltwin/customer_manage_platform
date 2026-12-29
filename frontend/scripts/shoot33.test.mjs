import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Vector3 } from 'three'
import { demoPage, demoRedirect } from '../src/shootdemo/entry.ts'
import { cameraAt, capture, materialize, studioSetup, canSetUp } from '../src/shootphoto/scene.ts'
import { update } from '../src/shootphoto/update.ts'
import { temporary, grounds } from '../src/shootphoto/grounds.ts'
import { setup, simulate } from '../src/shootcamera/session.ts'
import { angles, BodyRig, female } from '../src/shootpose/body.ts'
import { blankTake, camera, tryPose, whole } from '../src/shootpose/frame.ts'
import { readBuiltin, poseCard } from '../src/shootpose/builtin.ts'
import { studioObjects } from '../src/shootpose/layout.ts'
import { syncGrip } from '../src/shootbinding/grip.ts'
import { registerRig, evaluateLinks } from '../src/shootbinding/native.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { skeleton } from './direct-frame.mjs'

test('原型入口分库，展馆和无影棚由可修改物件搭建', () => {
  assert.equal(demoPage('/v33.html'), 'v33')
  assert.equal(demoRedirect('v32', '/v33.html'), 'http://127.0.0.1:8813/v33.html')
  assert.equal(demoRedirect('v33', '/v32.html'), 'http://127.0.0.1:8812/v32.html')
  for (const [id, w] of [
    ['studio_small', 4],
    ['studio_medium', 6],
    ['studio_large', 8],
  ]) {
    const set = grounds(id)
    assert.equal(set[0].primitive.params.width, w)
    assert.equal(set.filter((o) => o.name.startsWith('弧面')).length, 12)
  }
  assert.equal(grounds('hall').filter((o) => o.name === '承重柱').length, 10)
  assert.equal(grounds('empty').length, 0)
})

const local = existsSync(new URL('../../var/v9/builtin/catalog.json', import.meta.url))
const skip = !local && process.env.SHOOT_REQUIRE_MODELS !== '1'
const obj = (s, id) => s.objects.find((o) => o.id === id)
function exercise() {
  const rig = new BodyRig(female, skeleton(builtinModel(female)))
  registerRig('builtin:' + female, rig.fresh())
  const take = syncGrip(
    rig,
    tryPose(rig, blankTake(), readBuiltin(poseCard('pose_cosplay_breakthrough@1').builtin), whole),
  )
  const doc = temporary()
  const [actor, cam] = studioObjects(blankTake(), rig).objects
  const grp = {
    kind: 'group',
    id: 'pivot',
    name: '高台',
    visible: true,
    parent_id: null,
    order: 2,
    locked: false,
    transform: { position: [4, 0.6, -3], rotation: angles([35, 0, 0]).toArray(), scale: [1.2, 1.2, 1.2] },
  }
  actor.parent_id = 'pivot'
  actor.transform.rotation = angles([20, 0, 0]).toArray()
  const second = rig.actor({}, 'other')
  doc.scene.objects.push(grp, second, actor, cam)
  const shot = { frame: 0, id: 'A', name: '前镜', camera_object_id: cam.id }
  doc.scene.timeline.markers.push(shot)
  const base = setup(doc, shot.id, actor.id)
  const draft = { ...base.initial, lamps: [], lighting: {}, optics: {}, take }
  const b = { doc, rig, base, actor, shot, initial: base.initial, hasMarker: true }
  return { rig, doc, b, actor, cam, take, draft, state: materialize(b, draft) }
}
test('双人、父级 1.2 倍、55° 偏转、双手持剑与 52 个关节的投影', { skip }, () => {
  const { actor, cam, take, b, rig, doc, state } = exercise()
  const { marker, ops } = capture(b, state, '高台')
  const result = simulate(doc, ops)
  const first = evaluateChannelsAt(result.scene, 0)
  const next = evaluateLinks(evaluateChannelsAt(result.scene, marker.frame), marker.frame)
  const s = next.scene
  assert.equal(marker.frame, 24)
  assert.deepEqual(obj(first, actor.id).pose ?? {}, {})
  assert.equal(
    first.objects.some((o) => o.visible && o.bone_links?.length),
    false,
  )
  assert.deepEqual(obj(first, cam.id), cam)
  assert.deepEqual(obj(s, 'other'), obj(first, 'other'))
  assert.deepEqual(obj(s, actor.id).transform, actor.transform)
  const held = [...next.stats.values()].flatMap((a) => a.contacts)
  assert.equal(held.length, 2)
  for (const h of held) assert.ok(h.error < 0.001)
  const c = camera(take.lens),
    after = c.clone(),
    world = worldOf(s.objects)
  world(marker.camera_object_id).decompose(after.position, after.quaternion, new Vector3())
  after.updateMatrixWorld(true)
  const keys = Object.keys(rig.rig.mapping).filter((k) => rig.rig.mapping[k])
  assert.equal(keys.length, 52)
  rig.set(take.pose)
  const pts = keys.map((k) => rig.point(k).project(c))
  rig.set(obj(s, actor.id).pose)
  for (const [i, k] of keys.entries()) {
    const d = rig.point(k).applyMatrix4(world(actor.id)).project(after).sub(pts[i])
    assert.ok(Math.hypot(d.x * 400, d.y * 500) < 0.1)
  }
  const off = { ...actor, transform: { ...actor.transform, scale: [2, 1, 1] } }
  assert.throws(() => cameraAt([off], off, cam, take), /非等比/)
})
test('没有分镜标记的既有动画也不被首键外推覆盖', { skip }, () => {
  const { b, state, doc, actor } = exercise()
  doc.scene.timeline.markers = []
  actor.animation = { 'transform.position': { keys: [{ frame: 44, value: [1, 0, 0], interp: 'linear' }] } }
  const { marker, ops } = capture(b, state, '新镜')
  assert.equal(marker.frame, 68)
  const after = simulate(doc, ops)
  for (const frame of [0, 20, 44]) {
    const a = evaluateChannelsAt(after.scene, frame)
    assert.deepEqual(obj(a, actor.id).pose ?? {}, {})
    assert.equal(
      a.objects.some((o) => o.bone_links && o.visible),
      false,
    )
  }
})
test('更新某一镜保护前后镜，遇到共享帧或连续动画时拒绝覆盖', { skip }, () => {
  const { b, doc, state, actor } = exercise()
  const append = (id, frame) => doc.scene.timeline.markers.push({ ...b.shot, id, frame })
  append('B', 24)
  append('C', 48)
  const shot = doc.scene.timeline.markers[1]
  const base = setup(doc, shot.id, actor.id)
  const x = { ...b, base, shot }
  const { ops } = update(x, state, 'B')
  const after = simulate(doc, ops)
  for (const frame of [0, 23, 48, 49]) {
    const s = evaluateChannelsAt(after.scene, frame)
    assert.deepEqual(obj(s, actor.id).pose ?? {}, {})
    assert.equal(
      s.objects.some((o) => o.bone_links && o.visible),
      false,
    )
  }
  actor.animation = {
    'pose.hips.rotation': {
      keys: [
        { frame: 0, value: [0, 0, 0, 1], interp: 'linear' },
        { frame: 46, value: [0, 0, 0, 1], interp: 'linear' },
      ],
    },
  }
  assert.throws(() => update(x, state, 'B'), /连续动画/)
  append('D', 24)
  assert.throws(() => update(x, state, 'B'), /独立分镜/)
})

import {
  addFixture,
  moveActor,
  moveCamera,
  position,
  subject,
  targetOf,
  facing,
  withObject,
  setPower,
  placeModel,
} from '../src/shootphoto/spatial.ts'
import { presetTake } from '../src/shootphoto/presets.ts'

test('姿态、道具、摄影机相互独立，组合时沿用相同的资产机位', { skip }, () => {
  const { rig, take } = exercise()
  const guide = readBuiltin(poseCard('pose_cosplay_wake@1').builtin)
  const pure = presetTake(rig, take, guide, false, false)
  assert.equal(pure.lens, take.lens)
  assert.deepEqual(pure.gear, take.gear)
  assert.notDeepEqual(pure.pose, take.pose)
  const paired = presetTake(rig, take, guide, true, false)
  assert.deepEqual(paired.gear, take.gear)
  assert.deepEqual(paired.pose, pure.pose)
  assert.deepEqual(paired.lens, guide.guide.lens)
  const prop = presetTake(rig, take, guide, false, true)
  assert.equal(prop.lens, take.lens)
  assert.deepEqual(
    prop.gear.map((g) => g.kind),
    guide.guide.gear.map((g) => g.kind),
  )
  assert.throws(() => presetTake(rig, take, { ...guide, guide: undefined }, true, false), /只有姿态/)
})
test('带父级的人物移动和转身时机位固定，主动跟随后保留相对机位', { skip }, () => {
  const { actor, cam, draft, b, state } = exercise()
  const origin = worldOf(state.objects)
  const next = { offset: [0.65, 0.25, -0.72], turn: 42 }
  const locked = materialize(b, moveActor(b, draft, next, false))
  const following = materialize(b, moveActor(b, draft, next, true))
  const still = worldOf(locked.objects),
    moved = worldOf(following.objects)
  function near(a, b) {
    assert.ok(a.elements.every((v, i) => Math.abs(v - b.elements[i]) < 1e-6))
  }
  near(origin(cam.id), still(cam.id))
  near(origin(actor.id).invert().multiply(origin(cam.id)), moved(actor.id).invert().multiply(moved(cam.id)))
  assert.ok(
    position(still(actor.id)).distanceTo(position(origin(actor.id)).add(new Vector3(...next.offset))) < 1e-6,
  )
  const goal = new Vector3(3.3, 1.46, -0.34)
  const scene = materialize(b, moveCamera(draft, subject(b, draft), goal))
  assert.ok(position(worldOf(scene.objects)(cam.id)).distanceTo(goal) < 1e-6)
})
test('布光瞄准、开关恢复、道具只写入目标分镜，旧镜不新增可见器材', { skip }, () => {
  const { draft, b, doc } = exercise()
  const { draft: lights, id } = addFixture(b, draft, 'strip', new Vector3(1, 0, 1))
  const item = placeModel(lights, 'cosplay_chair@1', new Vector3(3, 0.6, -2))
  const next = moveActor(b, withObject(lights, item), { offset: [0.5, 0, 1], turn: 60 }, false)
  const state = materialize(b, next)
  const at = worldOf(state.objects)(id)
  assert.ok(facing(at).dot(targetOf(b, next, 'head').sub(position(at)).normalize()) > 0.9999999)
  const light = obj(state, id)
  const off = setPower(next, light, 0)
  assert.equal(off.recall[id], light.light.intensity)
  assert.equal(obj(materialize(b, off), id).light.intensity, 0)
  const { ops, marker } = capture(b, state, '布光')
  const after = simulate(doc, ops)
  for (const frame of [0, marker.frame - 1, marker.frame]) {
    const evaluated = evaluateChannelsAt(after.scene, frame)
    assert.equal(obj(evaluated, id).visible, frame === marker.frame)
    assert.equal(obj(evaluated, item.id).visible, frame === marker.frame)
  }
})

test('空场景可以单独放置中型无影棚，保留原地面且不开天光、不创建分镜', async () => {
  const doc = temporary()
  const before = structuredClone(doc.scene)
  assert.equal(canSetUp(doc), true)
  const ops = await studioSetup(doc, false)
  assert.deepEqual(doc.scene, before)
  const changed = simulate(doc, ops)
  const { objects, environment, timeline, render } = changed.scene
  assert.deepEqual(
    objects.filter((o) => o.primitive?.builtin === 'ground@1'),
    before.objects,
  )
  assert.ok(objects.every((o) => o.primitive))
  assert.equal(objects.find((o) => o.name === '背景墙').primitive.params.width, 6)
  assert.equal(objects.find((o) => o.name === '左侧墙').primitive.params.depth, 5)
  assert.equal(objects.find((o) => o.name === '右侧墙').primitive.params.height, 4)
  assert.equal(environment.ambient.intensity, 0)
  assert.deepEqual(environment.sky, { kind: 'color', color: '#000000' })
  assert.equal(render.engine, 'realtime_gi')
  assert.deepEqual(timeline, before.timeline)
  assert.equal(canSetUp(changed), false)
  await assert.rejects(studioSetup(changed, false), /已有布置/)
  const edited = temporary()
  edited.scene.timeline.range = { start: 1, end: 20 }
  assert.equal(canSetUp(edited), false)
  const empty = temporary()
  empty.scene.objects = []
  assert.equal(
    simulate(empty, await studioSetup(empty, false)).scene.objects.filter(
      (o) => o.primitive?.builtin === 'ground@1',
    ).length,
    1,
  )
})

test('空棚手动放置的首位人物提供灯光目标，冷暖双灯不改变世界照明', { skip }, () => {
  const { b, rig } = exercise()
  const empty = { ...b, base: { ...b.base, actor: undefined, lamps: [] }, rigs: new Map([[rig.id, rig]]) }
  const person = rig.actor({}, 'placed')
  person.transform.position = [1.25, 0, 0.88]
  const draft = withObject({ ...b.initial, ambient: 0, lighting: {}, lamps: [] }, person)
  const pair = addFixture(empty, draft, 'pair').draft
  assert.equal(pair.ambient, 0)
  rig.set({})
  const expected = rig.point('head').add(new Vector3(...person.transform.position))
  assert.ok(targetOf(empty, pair, 'head').distanceTo(expected) < 1e-6)
  for (const light of pair.lamps) {
    const at = worldOf(pair.lamps)(light.id)
    assert.ok(facing(at).dot(expected.clone().sub(position(at)).normalize()) > 0.9999999)
  }
})
