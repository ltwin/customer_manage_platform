// Explicitly opt in to the local model fixture. No renderer or network.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
globalThis.location = { pathname: '/v42.html' }
globalThis.fetch = () => {
  throw Error('本地几何测试禁止访问网络')
}
const { skeleton } = await import('./direct-frame.mjs')
const { BodyRig, female } = await import('../src/shootpose/body.ts')
const { builtinModel } = await import('../src/creative-scene/models/catalog.ts')
const { placement } = await import('../src/shootpose/layout.ts')
const { applyOps } = await import('../src/creative-scene/state/apply.ts')
const { samples, changes, stepName } = await import('./shoot42-set.mjs')
const { temporary, studioFloor } = await import('../src/shootphoto/grounds.ts')
const { studioTool } = await import('./studio-tools.mjs')
const { mapped } = await import('./scene-grip.mjs')
const rig = new BodyRig(female, skeleton(builtinModel(female)))
const frames = await samples(rig)
assert.equal(frames.length, 3)
let world = { ...temporary(), revision: '1', title: '场馆' }
world.scene = { ...world.scene, objects: [studioFloor()], timeline: { fps: 24, markers: [] } }
world.unit_revs = { objects: '1', render: '1', environment: '1', timeline: '1' }
const rows = []
let ids
for (const [i, frame] of frames.entries()) {
  const cmd = i ? changes(world, frame, ids) : placement(world, '场馆', frame)
  const next = applyOps(world, cmd.operations)
  world = { ...world, scene: next.scene, revision: String(i + 2) }
  const scene = next.scene
  ids ??= new Map(frame.objects.map((o) => [o.id, scene.objects.find((p) => p.order === o.order)?.id]))
  assert.equal(scene.objects.length, frame.objects.length)
  assert.equal(scene.timeline.markers.length, 0)
  assert.ok(!scene.objects.some((o) => o.animation))
  const camera = scene.objects.find((o) => o.camera)
  const person = scene.objects.find((o) => o.model?.builtin === female)
  assert.equal(camera.camera.aspect, ['21:9', '2:3', '4:5'][i])
  assert.equal(camera.camera.focal_mm, [29, 48, 64][i])
  assert.equal(camera.tracking.target.object_id, person.id)
  assert.equal(
    scene.objects.some((o) => o.name === stepName),
    i === 0,
  )
  const attached = scene.objects.filter(
    (o) => o.visible && o.bone_links?.some((k) => k.actor_id === person.id),
  )
  assert.equal(attached.length, 1, '每镜一把剑')
  const solved = mapped(scene, 0)
  for (const stat of solved.stats.values()) assert.ok(!stat.error, stat.error)
  const { report } = studioTool({
    source: scene,
    args: { frame: 0, camera_id: camera.id, subject_id: person.id },
    inspect: true,
    photometric: true,
    metering: true,
    constraints: true,
  })
  const screen = report.view.screen_pct
  assert.ok(report.view.eye_m[1] > 0)
  for (const label of ['head', 'chest', 'leftHand', 'rightHand']) {
    const xy = screen[label]
    assert.ok(
      xy.every((n) => n >= 5 && n <= 95),
      String(i + 1) + ' ' + label + ' 构图边距 ' + xy,
    )
  }
  if (i < 2) {
    assert.deepEqual(report.view.outside, [])
    for (const label of ['leftFoot', 'rightFoot', 'prop_low', 'prop_high']) {
      const xy = screen[label]
      assert.ok(
        xy.every((n) => n >= 4 && n <= 96),
        String(i + 1) + ' ' + label + ' 构图边距 ' + xy,
      )
    }
    assert.ok(report.view.eye_m[1] < 0.9)
  } else assert.ok(report.view.outside.includes('leftFoot') && report.view.outside.includes('rightFoot'))
  const lamps = scene.objects
    .filter((o) => o.light)
    .map((o) => [o.light.fixture?.modifier, o.light.fixture?.flash_thirds])
  assert.equal(report.lights.length, 2)
  const row = {
    camera: camera.id,
    person: person.id,
    frame: 0,
    aspect: camera.camera.aspect,
    mm: camera.camera.focal_mm,
    objects: scene.objects.length,
    lights: lamps,
    grip: attached.map((o) => o.name),
    step: i === 0,
    keys: 0,
  }
  console.log(JSON.stringify(row))
  rows.push({ row, report, cmd, scene })
}
assert.equal(new Set(rows.map((r) => r.row.camera)).size, 1)
assert.equal(new Set(rows.map((r) => r.row.person)).size, 1)
assert.equal(
  new Set(rows.map((r) => JSON.stringify(r.scene.objects.find((o) => o.id === r.row.person).pose))).size,
  3,
)
assert.equal(new Set(rows.map((r) => r.row.lights[0][0])).size, 3)
if (process.env.QA_SHOTS) writeFileSync(join(process.env.QA_SHOTS, 'geometry.json'), JSON.stringify(rows))
console.log('已验证单一机位、人物和同帧的三组独立数据。')

// Use the same hand pivot, additive pose command and lamp tool as both
// workspaces. No timeline marker or synthetic "frame" is needed for this.
const { evaluateChannelsAt } = await import('../src/creative-scene/timeline/evaluate.ts')
const { moveLinked, around, contactPoint } = await import('../src/creative-scene/rig/contactTransform.ts')
const { photoEdits } = await import('../src/creative-scene/shots/photoEdits.ts')
const { actorRig } = await import('../src/shootbinding/native.ts')
const { routeEdit } = await import('../src/creative-scene/timeline/keys.ts')
const { Matrix4, Vector3, Quaternion } = await import('three')
const original = JSON.stringify(rows)
const A = rows[0].scene,
  B = rows[1].scene
const raw = evaluateChannelsAt(A, 0)
const visible = mapped(A, 0).scene
const held = visible.objects.find((o) => o.visible && o.bone_links?.some((k) => k.actor_id))
const pivot = contactPoint(held, 0)
assert.ok(pivot)
const rotated = around(held.transform, pivot, new Matrix4().makeRotationZ(0.06))
const hand = moveLinked(raw, visible, 0, [{ id: held.id, ...rotated }], actorRig)
assert.ok(!hand.warning, hand.warning)
const edited = { ...raw, objects: raw.objects.map((o) => hand.objects.get(o.id) ?? o) }
const ops = photoEdits(A, raw, edited, 0)
const persist = routeEdit(A, ops, { frame: 0, scope: 'scene', autoKey: false, unkeyed: {}, baseline: {} })
assert.deepEqual(persist.unkeyed, {})
assert.ok(persist.ops.some((op) => op.updates?.some((u) => u.object_id === rows[0].row.person && u.pose)))
const a2 = applyOps({ title: 'A · 握剑', scene: A }, persist.ops).scene
const grip = mapped(a2, 0)
const sword = grip.scene.objects.find((o) => o.id === held.id)
const stats = grip.stats.get(held.id)
assert.equal(stats.error, undefined)
assert.equal(stats.contacts.length, 2)
const palmMM = stats.contacts.map((c) => Math.max(c.error, c.palmGap ?? 0) * 1000)
assert.ok(
  palmMM.every((n) => n < 3),
  JSON.stringify(palmMM),
)
const worldPoint = (o, p) =>
  new Vector3()
    .fromArray(p)
    .applyQuaternion(new Quaternion().fromArray(o.transform.rotation))
    .add(new Vector3(...o.transform.position))
const deltaMM = worldPoint(held, pivot).distanceTo(worldPoint(sword, pivot)) * 1000
assert.ok(deltaMM < 3, '握点平移 ' + deltaMM + ' mm')
assert.notDeepEqual(sword.transform.rotation, held.transform.rotation)
assert.deepEqual(a2.timeline, A.timeline)
assert.ok(a2.objects.every((o) => !o.animation))
const lamp = B.objects.find((o) => o.name === '主灯')
const action = studioTool({
  source: B,
  photometric: true,
  metering: true,
  constraints: true,
  args: {
    frame: 0,
    scope: 'scene',
    camera_id: rows[1].row.camera,
    subject_id: rows[1].row.person,
    object_id: lamp.id,
    modifier: 'octa',
    flash_thirds: -6,
    height_m: 2.38,
  },
})
const b2 = applyOps({ title: 'B · 调灯', scene: B }, action.operations).scene
assert.equal(action.report.scope, 'scene')
const light = b2.objects.find((o) => o.id === lamp.id)
assert.equal(light.light.fixture.modifier, 'octa')
assert.equal(light.light.fixture.flash_thirds, -6)
assert.deepEqual(light.tracking, lamp.tracking)
assert.ok(Math.abs(light.transform.position[1] - 2.38) < 0.0001)
assert.deepEqual(
  b2.objects.filter((o) => o.id !== lamp.id),
  B.objects.filter((o) => o.id !== lamp.id),
)
assert.deepEqual(b2.timeline, B.timeline)
assert.ok(b2.objects.every((o) => !o.animation))
assert.equal(JSON.stringify(rows), original)
const checks = {
  pivotShiftMM: deltaMM,
  contactErrorsMM: palmMM,
  light: light.light.fixture,
  lightHeight: light.transform.position[1],
}
if (process.env.QA_SHOTS)
  writeFileSync(join(process.env.QA_SHOTS, 'interaction.json'), JSON.stringify(checks))
console.log('已验证 A 绕握点转剑、B 更换灯具附件和功率，原始三镜不变。', checks)
