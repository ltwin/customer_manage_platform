import { duplicate } from '../src/creative-scene/editing.ts'
import { routeEdit } from '../src/creative-scene/timeline/keys.ts'
import { applyOps } from '../src/creative-scene/state/apply.ts'
import { aimAt, editable, fixAim, setFollow, writeTrack } from '../src/creative-scene/rig/trackEdit.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Euler, Quaternion, PerspectiveCamera, Vector3 } from 'three'
import { resolveTracking, editTransform, trackingOf, canTarget } from '../src/creative-scene/rig/tracking.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { aspectOf, verticalFov } from '../src/creative-scene/cameraOptics.ts'
import { applyBindings, provideBindings, rawStage } from '../src/creative-scene/rig/attachmentRuntime.ts'
import { evaluateAt, evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { framePatch, projectedChannels, reconcileFrame } from '../src/creative-scene/state/workingFrame.ts'
import { cameraDefaults } from '../src/creative-scene/state/cameraDefaults.ts'
import { evaluateLinks, registerRig } from '../src/shootbinding/native.ts'
import { BodyRig, female } from '../src/shootpose/body.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { skeleton } from './direct-frame.mjs'

const unit = [0, 0, 0, 1]
const rotation = (y) => new Quaternion().setFromEuler(new Euler(0, y, 0)).toArray()
const v = (x) => new Vector3().fromArray(x)
const pos = (m) => new Vector3().setFromMatrixPosition(m)
const object = (id, position, extra = {}) => ({
  id,
  kind: 'group',
  visible: true,
  parent_id: null,
  transform: { position, rotation: unit, scale: [1, 1, 1] },
  ...extra,
})
const actor = object('hero', [1.3, 0, -1], { kind: 'model_instance', model: { builtin: female } })
const target = { object_id: actor.id }
const scene = (...objects) => ({
  objects,
  environment: { sky: { kind: 'color' }, ambient: { intensity: 0.3 } },
  render: {},
  timeline: { markers: [], fps: 24 },
})
const eye = object('eye', [2, 0.5, 2], {
  kind: 'camera',
  camera: { ...cameraDefaults, depth_of_field: true },
})
const lamp = object('lamp', [2, 2, 3], {
  kind: 'light',
  light: { type: 'area' },
  tracking: { target, mode: 'damped' },
})
const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, a + ' ≠ ' + b)
function project(s, id, point) {
  const c = s.objects.find((o) => o.id === id).camera
  const aspect = aspectOf(c.aspect)
  const cam = new PerspectiveCamera(verticalFov(c.focal_mm, c.sensor_mm, aspect), aspect, 0.01, 100)
  worldOf(s.objects)(id).decompose(cam.position, cam.quaternion, cam.scale)
  cam.updateMatrixWorld()
  const p = point.clone().project(cam)
  return [(1 + p.x) / 2, (1 - p.y) / 2]
}
test('frame the requested point in sensor space and preserve roll', () => {
  let cases = 0
  for (const aspect of ['21:9', '2:3', '3:2', '9:16'])
    for (const mm of [16, 35, 105])
      for (const angle of [-24, 0, 15]) {
        for (const anchor of [
          [1 / 3, 1 / 3],
          [0.75, 0.72],
          [0.5, 0.5],
        ])
          for (const mode of ['upright', 'damped']) {
            const cam = {
              ...eye,
              camera: { ...eye.camera, aspect, focal_mm: mm },
              tracking: { target, mode, anchor, roll_deg: angle },
            }
            const out = resolveTracking(scene(cam, actor))
            const xy = project(out, cam.id, v(actor.transform.position))
            close(xy[0], anchor[0])
            close(xy[1], anchor[1])
            if (mode === 'upright')
              close(
                new Euler().setFromQuaternion(
                  new Quaternion().fromArray(out.objects[0].transform.rotation),
                  'YXZ',
                ).z,
                (angle * Math.PI) / 180,
              )
            cases++
          }
      }
  assert.equal(cases, 216)
})
test('independent camera follow and optical depth with moving target', () => {
  const focus = object('other', [0, 0, -2])
  const moving = { ...eye, tracking: { target, origin_m: [0, 0, 0], focus: { object_id: focus.id } } }
  const solved = resolveTracking(scene(actor, moving, focus)).objects[1]
  assert.deepEqual(solved.transform.position, [3.3, 0.5, 1])
  assert.deepEqual(solved.transform.rotation, unit)
  close(solved.camera.focus, 3)
  close(eye.camera.focus, 10)
  const tracking = { ...moving.tracking, basis: unit }
  const turn = { ...actor, transform: { ...actor.transform, rotation: rotation(Math.PI / 2) } }
  const rotated = resolveTracking(scene(turn, { ...moving, tracking })).objects[1]
  close(rotated.transform.position[2], -3)
  const moved = editTransform(rotated, { ...rotated.transform, position: [2, 0.5, -3] })
  const again = resolveTracking(scene(turn, moved)).objects[1]
  close(again.transform.position[0], 2)
  close(again.transform.position[2], -3)
})
test('lamp target uses posed bone in scaled group, feather is physical and roll survives translation', () => {
  const parent = object('set', [0.4, 0, -0.3])
  parent.transform.scale = [2, 2, 2]
  parent.transform.rotation = rotation(0.7)
  const subject = { ...actor, parent_id: parent.id }
  const t = { ...lamp.tracking, target: { ...target, bone: 'head', offset_m: [0, 0, 0.3] }, roll_deg: 47 }
  const l = { ...lamp, tracking: t, parent_id: parent.id }
  const solve = (item) => resolveTracking(scene(item, subject, parent), () => new Vector3(0, 1.5, 0))
  const shown = solve(l)
  const world = worldOf(shown.objects)
  const point = trackingOf(shown.objects[0]).point
  close(point.distanceTo(new Vector3(0, 1.5, 0).applyMatrix4(world('hero'))), 0.3)
  close(
    new Vector3(0, 0, -1).transformDirection(world('lamp')).angleTo(point.clone().sub(pos(world('lamp')))),
    0,
  )
  const moved = editTransform(shown.objects[0], { ...shown.objects[0].transform, position: [-1, 2, 1] })
  assert.deepEqual(moved.transform.rotation, unit)
  assert.equal(moved.tracking.roll_deg, 47)
  const after = solve(moved).objects[0]
  const manual = editTransform(after, { ...after.transform, rotation: rotation(0.9) })
  close(
    new Quaternion()
      .fromArray(solve(manual).objects[0].transform.rotation)
      .angleTo(new Quaternion().fromArray(rotation(0.9))),
    0,
  )
})
test('weights, disabled constraints, polar and coincident targets, missing references, cycles', () => {
  const solve = (x) => resolveTracking(scene(x, actor)).objects[0]
  const disabled = solve({ ...lamp, tracking: { ...lamp.tracking, disabled: true } })
  assert.deepEqual(disabled.transform, lamp.transform)
  const half = solve({ ...lamp, tracking: { ...lamp.tracking, influence: 0.5 } })
  const delta = (o) => new Quaternion().angleTo(new Quaternion().fromArray(o.transform.rotation))
  close(delta(half) * 2, delta(solve(lamp)))
  const top = solve({
    ...lamp,
    transform: { ...lamp.transform, position: [1.3, 9, -1] },
    tracking: { target, mode: 'upright' },
  })
  assert.ok(top.transform.rotation.every(Number.isFinite))
  assert.match(trackingOf(solve({ ...lamp, transform: actor.transform })).error, /重合/)
  assert.match(trackingOf(resolveTracking(scene(lamp)).objects[0]).error, /移除/)
  assert.equal(canTarget([actor, lamp], actor.id, lamp.id, 0), false)
  assert.equal(canTarget([actor, lamp], lamp.id, actor.id, 0), true)
})
test('discrete shot override keeps history and base transforms independent', () => {
  const obj = {
    ...lamp,
    tracking: undefined,
    animation: {
      tracking: {
        keys: [
          { frame: 0, value: lamp.tracking, interp: 'constant' },
          { frame: 24, value: {}, interp: 'constant' },
        ],
      },
    },
  }
  const raw = scene(obj, actor)
  const at = evaluateAt(raw, 23)
  assert.notDeepEqual(at.objects[0].transform, lamp.transform)
  assert.deepEqual(evaluateAt(raw, 24).objects[0].transform, lamp.transform)
  const before = evaluateChannelsAt(raw, 23)
  assert.deepEqual(rawStage(at).scene, before)
  const patch = framePatch(
    23,
    before,
    scene({ ...lamp, tracking: { ...lamp.tracking, roll_deg: 16 } }, actor),
  )
  assert.deepEqual(Object.keys(patch.values[lamp.id]), ['tracking'])
  const again = projectedChannels(before, patch)
  let out = applyBindings(again, 23)
  const expected = JSON.stringify(out)
  for (let i = 0; i < 40; i++) out = applyBindings(out, 23)
  assert.equal(JSON.stringify(out), expected)
  assert.deepEqual(obj.transform.rotation, unit)
})
test('final rig drives the camera and light at different positions without new frame writes', () => {
  const rig = new BodyRig(female, skeleton(builtinModel(female)))
  registerRig('builtin:' + female, rig.rig)
  provideBindings({ evaluate: (s, f) => evaluateLinks(s, f).scene })
  const focus = { ...target, bone: 'head' }
  const shot = { ...eye, tracking: { mode: 'upright', target: focus, focus, anchor: [0.32, 0.35] } }
  const light = { ...lamp, tracking: { ...lamp.tracking, target: focus } }
  const run = (a) => evaluateAt(scene(shot, light, a), 0)
  const s1 = run(actor)
  const p1 = trackingOf(s1.objects[0]).point
  const s2 = run({ ...actor, pose: { hips: { position: [0.08, -0.28, 0.17] } } })
  const p2 = trackingOf(s2.objects[1]).point
  assert.ok(p1.distanceTo(p2) > 0.2)
  close(p2.distanceTo(trackingOf(s2.objects[0]).point), 0)
  close(project(s2, 'eye', p2)[0], 0.32)
  close(project(s2, 'eye', p2)[1], 0.35)
  assert.equal(rawStage(s2).scene.objects[0].camera.focus, 10)
  assert.notEqual(s2.objects[0].camera.focus, 10)
})

test('duplicate remaps internal tracking and focus in keys, keeps outside targets', () => {
  const cam = {
    ...eye,
    tracking: { target, mode: 'upright', focus: { ...target, bone: 'head' } },
    animation: { tracking: { keys: [{ frame: 24, value: lamp.tracking, interp: 'constant' }] } },
  }
  let id = 0
  const [copied, copy] = duplicate([actor, cam], [actor.id, cam.id], () => String(++id))
  assert.equal(copy.tracking.target.object_id, copied.id)
  assert.equal(copy.tracking.focus.object_id, copied.id)
  assert.equal(copy.animation.tracking.keys[0].value.target.object_id, copied.id)
  assert.equal(duplicate([actor, cam], [cam.id], () => String(++id))[0].tracking.target.object_id, actor.id)
  assert.equal(cam.tracking.target.object_id, actor.id)
})
test('native property changes route through the same shot channel as the photographer', () => {
  const stored = scene(lamp, actor)
  stored.timeline.markers = [0, 24, 48].map((frame) => ({ frame, id: 'm' + frame }))
  const update = { object_id: lamp.id, tracking: { ...lamp.tracking, roll_deg: 25 } }
  const { ops, unkeyed } = routeEdit(stored, [{ op: 'update_objects', updates: [update] }], {
    frame: 24,
    autoKey: false,
    scope: 'shot',
    unkeyed: {},
    baseline: {},
  })
  assert.deepEqual(unkeyed, {})
  const next = applyOps({ scene: stored, title: '' }, ops).scene
  assert.equal(evaluateAt(next, 0).objects[0].tracking.roll_deg, undefined)
  assert.equal(evaluateAt(next, 24).objects[0].tracking.roll_deg, 25)
  assert.equal(evaluateAt(next, 48).objects[0].tracking.roll_deg, undefined)
})

test('spot and strip point at the same moving subject and keep their original positions', () => {
  const edit = {}
  const lights = ['area', 'spot'].map((type) => ({
    ...lamp,
    id: type,
    light: { type },
    tracking: { mode: 'upright', target, roll_deg: 25 },
  }))
  const moved = {
    ...actor,
    transform: { ...actor.transform, position: [-2, 0.3, 1], rotation: rotation(0.8) },
  }
  const out = resolveTracking(scene(moved, ...lights))
  const world = worldOf(out.objects)
  for (const lamp of lights) {
    const m = world(lamp.id)
    close(new Vector3(0, 0, -1).transformDirection(m).angleTo(v(moved.transform.position).sub(pos(m))), 0)
    close(v(lamp.transform.position).distanceTo(pos(m)), 0)
  }
  let changes = 0
  Object.assign(edit, { owner: out.objects[1], objects: out.objects, frame: 0, change: () => changes++ })
  for (const overrides of [
    { owner: { ...edit.owner, locked: true } },
    { disabled: true },
    { owner: { ...edit.owner, bone_links: [{ frame: 0, mode: 'bone', actor_id: actor.id }] } },
  ]) {
    const context = { ...edit, ...overrides }
    assert.equal(editable(context), false)
    writeTrack(context, { disabled: true })
    aimAt(context, target)
    fixAim(context)
  }
  assert.equal(changes, 0)
})

test('a small influence never wraps a large manual rotation, and dropping carry preserves the view', () => {
  const turned = { ...actor, transform: { ...actor.transform, rotation: rotation(1.1) } }
  const tracked = {
    ...lamp,
    tracking: { target, mode: 'damped', basis: unit, origin_m: [0, 0, 0], influence: 0.17, roll_deg: 28 },
  }
  const solved = (x) => resolveTracking(scene(x, turned))
  const first = solved(tracked).objects[0]
  const tweaked = editTransform(first, { ...first.transform, rotation: rotation(-2.1) })
  const displayed = solved(tweaked)
  const o = displayed.objects[0]
  close(
    new Quaternion().fromArray(o.transform.rotation).angleTo(new Quaternion().fromArray(rotation(-2.1))),
    0,
  )
  let fixed
  setFollow(
    { objects: displayed.objects, frame: 0, owner: o, change: (x) => (fixed = x) },
    target,
    false,
    false,
  )
  const after = solved(fixed).objects[0]
  close(v(o.transform.position).distanceTo(v(after.transform.position)), 0)
  close(
    new Quaternion()
      .fromArray(o.transform.rotation)
      .angleTo(new Quaternion().fromArray(after.transform.rotation)),
    0,
  )
})

test('a removed target conflicts only with the unsaved relation even for a newly placed lamp', () => {
  const before = scene(actor, eye)
  const pending = framePatch(
    0,
    before,
    scene(actor, { ...eye, camera: { ...eye.camera, focal_mm: 75 } }, lamp),
  )
  const after = reconcileFrame(scene(eye), pending)
  assert.equal(after.canKeep, false)
  assert.match(after.issue, /目标已移除/)
  assert.equal(after.patch.extra.length, 0)
  assert.equal(after.patch.values.eye['camera.focal_mm'], 75)
})

test('adding and fixing a lamp aim retains the existing modifier roll', () => {
  const q = new Quaternion().setFromEuler(new Euler(0.15, 0.25, -0.4, 'YXZ'))
  const base = { ...lamp, tracking: undefined, transform: { ...lamp.transform, rotation: q.toArray() } }
  let input
  aimAt({ owner: base, objects: [base, actor], frame: 0, change: (v) => (input = v) }, target)
  close(input.tracking.roll_deg, (-0.4 * 180) / Math.PI)
  const solved = resolveTracking(scene(input, actor))
  let fixed
  fixAim({ owner: solved.objects[0], objects: solved.objects, frame: 0, change: (v) => (fixed = v) })
  assert.deepEqual(fixed.transform, solved.objects[0].transform)
  assert.deepEqual(fixed.tracking, {})
})
