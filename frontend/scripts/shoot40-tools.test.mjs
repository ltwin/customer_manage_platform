import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { studioTool } from './studio-tools.mjs'
import { bench } from './shoot37-bench.mjs'
import { fixtureAt } from '../src/shootphoto/spatial.ts'
import { female, v } from '../src/shootpose/body.ts'
import { resolveFrame } from './scene-grip.mjs'

function rig() {
  const { capture, cam } = bench('realtime_gi')
  const main = fixtureAt('strip', v([1.4, 1.7, 1]), v([0, 0, 0]))
  const model = {
    id: 'hero',
    kind: 'model_instance',
    visible: true,
    model: { builtin: female },
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  }
  const source = capture({ aspect: '2:3' }, [main], 0.22, [model])
  source.timeline = { fps: 24, markers: [{ frame: 0, id: 'first', name: '一', camera_object_id: cam.id }] }
  const call = (id, patch, opts = {}) =>
    studioTool({
      source,
      args: { object_id: id, frame: 0, ...patch },
      metering: true,
      photometric: true,
      constraints: true,
      ...opts,
    })
  const adjust = (id, patch) => {
    const { operations, report } = call(id, patch)
    const item = source.objects.find((o) => o.id === id)
    const { tracking, transform, camera } = operations[0].updates[0]
    if (tracking) item.tracking = tracking
    if (camera) Object.assign(item.camera, camera)
    if (transform) Object.assign(item.transform, transform)
    return report
  }
  return { main, cam, source, model, adjust, call }
}
test('inspect and adjust existing modifier angle and feather without moving or adding lights', () => {
  const { main, cam, source, model, adjust, call } = rig()
  const position = main.transform.position.slice()
  const written = adjust(main.id, {
    track: { mode: 'upright', bone: 'rightShoulder', offset_m: [0, 0.12, -0.18] },
    roll_deg: 31,
  })
  assert.deepEqual(written.paths, ['tracking'])
  assert.equal(written.tracking.target.object_id, model.id)
  assert.equal(written.tracking.roll_deg, 31)
  assert.deepEqual(main.transform.position, position)
  const earlier = call(cam.id, {}, { inspect: true }).report
  assert.deepEqual(earlier.lights[0].tracking.target.offset_m, [0, 0.12, -0.18])
  const next = adjust(main.id, { distance_m: 1.7 })
  assert.deepEqual(next.paths, ['transform.position'])
  assert.deepEqual(next.tracking.target, written.tracking.target)
  assert.equal(next.tracking.roll_deg, 31)
  const visible = () => resolveFrame({ source, resolve_frame: 0 }).solved.find((o) => o.id === main.id)
  const after = visible()
  adjust(main.id, { track: { mode: 'fixed' } })
  assert.deepEqual(visible().transform, after.transform)
})
test('camera anchor, follow and optical target work independently and respect a pending hand edit', () => {
  const { cam, source, model, adjust, call } = rig()
  const track = { mode: 'upright', bone: 'chest', anchor: [0.33, 0.3], focus_bone: 'head' }
  const a = adjust(cam.id, { track, roll_deg: -12 })
  assert.equal(a.tracking.focus.bone, 'head')
  assert.equal(a.tracking.roll_deg, -12)
  assert.equal(a.tracking.origin_m, undefined)
  assert.equal(a.tracking.basis, undefined)
  assert.throws(() => call(cam.id, { track, carry: 'move' }), /分别设置/)
  adjust(cam.id, { carry: 'move' })
  const initial = a.tracking.focus_m
  model.transform.position[0] += 1
  const b = call(cam.id, {}, { inspect: true }).report
  assert.ok(Math.abs(b.camera_tracking.focus_m - initial) < 0.000001)
  const solved = resolveFrame({ source, resolve_frame: 0 }).solved.find((o) => o.id === cam.id)
  assert.equal(solved.transform.position[0], 1)
  assert.ok(Math.abs(solved.camera.focus - initial) < 0.000001)
  assert.equal(solved.camera.depth_of_field, true)
  assert.throws(() => call(cam.id, { track: { anchor: [0.3, -0.4] } }), /锚点/)
  assert.throws(() => call(cam.id, { track: { target_id: cam.id } }), /跟踪目标/)
  assert.throws(() => call(cam.id, { track }, { studio: { frame: 0, pending_ids: [cam.id] } }), /手动/)
})

test('retargeting clears a deliberate feather, optical changes recompute the actual framed view', () => {
  const { cam, main, adjust, call } = rig()
  adjust(main.id, { track: { bone: 'chest', offset_m: [0.1, 0.25, 0] } })
  const next = adjust(main.id, { track: { bone: 'rightShoulder' } })
  assert.equal(next.tracking.target.offset_m, undefined)
  const setup = adjust(cam.id, {
    track: { mode: 'upright', bone: 'head', anchor: [0.25, 0.33], focus_id: main.id },
  })
  assert.equal(setup.tracking.focus.bone, undefined)
  assert.equal(setup.tracking.focus.object_id, main.id)
  const view = adjust(cam.id, { focal_mm: 65, aspect: '21:9' })
  assert.deepEqual(view.paths.sort(), ['camera.aspect', 'camera.focal_mm'])
  const stored = call(cam.id, {}, { inspect: true }).report
  assert.deepEqual(view.view, stored.view)
  assert.equal(view.tracking.focus_m, stored.camera_tracking.focus_m)
})

test('agent moves a fixed light without implicitly aiming it at the model', () => {
  const { main, adjust } = rig()
  const initial = main.transform.rotation.slice()
  const out = adjust(main.id, { height_m: 2.2 })
  assert.deepEqual(out.paths, ['transform.position'])
  assert.deepEqual(main.transform.rotation, initial)
  const single = adjust(main.id, { aim: 'rightHand' })
  assert.ok(single.paths.includes('transform.rotation'))
  assert.notDeepEqual(main.transform.rotation, initial)
  assert.equal(main.tracking, undefined)
})
