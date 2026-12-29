import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { temporary } from '../src/shootphoto/grounds.ts'
import { aimed, fixtureAt, relocate } from '../src/shootphoto/spatial.ts'
import { BodyRig, female } from '../src/shootpose/body.ts'
import { blankTake, tryPose, whole } from '../src/shootpose/frame.ts'
import { readBuiltin, poseCard } from '../src/shootpose/builtin.ts'
import { syncGrip } from '../src/shootbinding/grip.ts'
import { registerRig } from '../src/shootbinding/native.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { studioObjects } from '../src/shootpose/layout.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { skeleton } from './direct-frame.mjs'
import { studioTool } from './studio-tools.mjs'

const lamp = fixtureAt('soft', new Vector3(-1, 1.95, 1), new Vector3(0, 1, 0))
const cam = {
  ...lamp,
  light: undefined,
  id: 'cam',
  kind: 'camera',
  transform: { ...lamp.transform, position: [3, 1, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
  camera: { focal_mm: 50, aspect: '2:3' },
}
const source = temporary().scene
source.objects.push(cam, lamp)
source.timeline.markers = [0, 20].map((frame, i) => ({
  frame,
  id: 'test' + i,
  name: '镜头' + i,
  camera_object_id: cam.id,
}))
const go = (params, studio) => studioTool({ source, studio, args: { frame: 20, ...params } })
test('摄影师与助手复用灯具规格，使用镜头方向和世界坐标定位，新增只照亮当前分镜', () => {
  const { report, operations } = go({
    fixture: 'strip',
    aim_at: [2, 1, -1],
    height_m: 2.4,
    azimuth_deg: 90,
    distance_m: 1.5,
    color: '#abcdef',
    power: 50,
  })
  assert.deepEqual(report.position_m, [2, 2.4, -2.5])
  const item = operations[0].objects[0]
  assert.equal(item.light.type, 'area')
  assert.equal(item.light.width, 0.3)
  assert.equal(item.light.height, 1.2)
  assert.equal(item.light.color, '#abcdef')
  assert.equal(item.light.intensity, 50)
  const direction = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().fromArray(item.transform.rotation))
  assert.ok(direction.distanceTo(new Vector3(0, -1.4, 1.5).normalize()) < 0.0001)
  for (const frame of [0, 20])
    assert.equal(evaluateChannelsAt({ ...source, objects: [item] }, frame).objects[0].visible, frame === 20)
  assert.equal(
    go({ scope: 'scene', fixture: 'box', aim_at: [0, 1, 0] }).operations[0].objects[0].animation,
    undefined,
  )
})
test('只降一档不写灯位。拒绝超限值、矛盾参数、锁定和同灯手调', () => {
  const id = lamp.id
  const run = (a) => go({ object_id: id, ...a })
  assert.deepEqual(run({ change_ev: -1 }).operations[0].updates[0], {
    object_id: id,
    light: { intensity: lamp.light.intensity / 2 },
  })
  assert.throws(() => run({ power: 1, change_ev: 2 }), /二选一/)
  assert.throws(() => run({ change_ev: 80 }), /change_ev/)
  assert.throws(() => run({ focal_mm: 50 }), /摄影机/)
  assert.throws(() => go({ fixture: 'spot', aim_at: [1, 2, 3], power: 1001 }), /功率/)
  assert.throws(() => go({ object_id: id, power: 2 }, { frame: 20, pending_ids: [id] }), /手动/)
  assert.throws(() => go({ object_id: 'cam', aspect: '50:900' }), /画幅/)
  assert.throws(() => run({ color: 'red' }), /颜色/)
  assert.throws(() => run({ aim: 'head', aim_at: [0, 1, 0] }), /二选一/)
  assert.throws(
    () =>
      studioTool({
        source: { ...source, objects: [cam, { ...lamp, locked: true }] },
        args: { frame: 20, object_id: id, power: 10 },
      }),
    /锁定/,
  )
  assert.throws(() => run({ aim_at: [0, 1] }), /世界坐标/)
  assert.throws(() => run({ power: 80, frame: 3 }), /已有分镜/)
})
test('机身只变焦，不漂移，不向已有分镜新增摄影机', () => {
  const change = go({ object_id: 'cam', focal_mm: 85, aspect: '21:9' }).operations[0].updates[0]
  assert.deepEqual(change, { object_id: 'cam', camera: { focal_mm: 85, aspect: '21:9' } })
  assert.throws(() => go({ fixture: 'camera', aim_at: [1, 1, 1] }), /原机位/)
  assert.equal(
    go({ object_id: 'cam', aim_at: [1, 1, 0], height_m: 0.42, roll_deg: -10 }).report.position_m[1],
    0.42,
  )
})
const skip =
  !existsSync(new URL('../../var/v9/builtin/catalog.json', import.meta.url)) &&
  process.env.SHOOT_REQUIRE_MODELS !== '1'
test('非原点素体持剑，投影头顶与武器，现场手调优先，只调整本镜', { skip }, () => {
  const rig = new BodyRig(female, skeleton(builtinModel(female)))
  registerRig('builtin:' + female, rig.fresh())
  const take = syncGrip(
    rig,
    tryPose(rig, blankTake(), readBuiltin(poseCard('pose_cosplay_breakthrough@1').builtin), whole),
  )
  const { objects } = studioObjects(take, rig)
  const [actor, cam] = objects
  actor.transform.position = [4, 0, -3]
  const source = {
    ...temporary().scene,
    objects,
    timeline: { fps: 24, markers: [{ frame: 0, camera_object_id: cam.id, id: 'main' }] },
  }
  const args = {
    frame: 0,
    object_id: cam.id,
    subject_id: actor.id,
    aim: 'chest',
    height_m: 0.3,
    headwear_m: 0.22,
    roll_deg: -15,
    aspect: '21:9',
    focal_mm: 150,
    distance_m: 1.35,
  }
  const { report: r } = studioTool({ source, args })
  assert.equal(r.scope, 'frame')
  assert.equal(r.view.roll_deg, -15)
  assert.ok(r.view.outside.length)
  assert.ok(r.view.screen_pct.crown)
  assert.ok(r.view.screen_pct.prop_high)
  assert.ok(r.view.edges)
  const { report: lamp } = studioTool({
    source,
    args: {
      frame: 0,
      fixture: 'soft',
      subject_id: actor.id,
      aim: 'head',
      height_m: 2.1,
      azimuth_deg: 50,
      distance_m: 2,
    },
    studio: {
      frame: 0,
      actor_id: actor.id,
      draft: true,
      pending_ids: [actor.id],
      joints: { head: [4.15, 1.6, -3.5] },
    },
  })
  assert.deepEqual(lamp.aim_at_m, [4.15, 1.6, -3.5])
  assert.ok(Math.abs(Math.hypot(lamp.position_m[0] - 4.15, lamp.position_m[2] + 3.5) - 2) < 0.001)
})

test('旋转放大后的摄影组合，单灯在世界坐标中移动并朝向人物', () => {
  const parent = new Matrix4()
    .makeRotationY(Math.PI / 3)
    .scale(new Vector3(2, 2, 2))
    .setPosition(4, 0.1, -2)
  const grouped = { ...lamp, parent_id: 'root' }
  const where = new Vector3(5.2, 2.4, -1),
    target = new Vector3(4, 1.6, -2)
  const b = {
    actor: { id: 'actor' },
    shot: { camera_object_id: 'camera' },
    base: {
      view: {
        world: (id) => {
          assert.equal(id, 'root')
          return parent
        },
      },
    },
  }
  const updated = relocate(b, { tracking: { [lamp.id]: 'free' } }, grouped, where).lighting[lamp.id]
  const actual = new Vector3().fromArray(updated.transform.position).applyMatrix4(parent)
  assert.ok(actual.distanceTo(where) < 1e-6)
  const aimedLight = aimed(updated, target, parent)
  const dir = new Vector3(0, 0, -1)
    .applyQuaternion(new Quaternion().fromArray(aimedLight.transform.rotation))
    .transformDirection(parent)
  assert.ok(dir.distanceTo(target.clone().sub(where).normalize()) < 1e-6)
  assert.equal(aimedLight.parent_id, 'root')
})
test('空景仍可用临时机位分析，未确认试摆不会变成永久机位', () => {
  const { report: r, operations } = studioTool({
    source: { objects: [] },
    args: { frame: 0 },
    studio: { frame: 0, eye: [1, 1, 1], direction: [0, 0, -1], focal_mm: 35, aspect: '4:5' },
    inspect: true,
  })
  assert.equal(operations, undefined)
  assert.equal(r.basis, 'camera')
  assert.equal(r.camera_id, undefined)
  assert.equal(r.view.focal_mm, 35)
  assert.deepEqual(r.view.eye_m, [1, 1, 1])
  assert.deepEqual(r.view.screen_pct, {})
  const empty = studioTool({ source: { objects: [] }, args: { frame: 0 }, inspect: true })
  assert.equal(empty.report.basis, 'world +Z')
  assert.equal(empty.report.view, undefined)
  assert.deepEqual(empty.report.lights, [])
  assert.equal(empty.operations, undefined)
})
