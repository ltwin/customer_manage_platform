// Synthetic geometry fixture only. Director scenes never load this file.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { direct } from './direct-frame.mjs'
const floor = { id: 'floor', kind: 'primitive', primitive: { builtin: 'ground@1' }, order: 0 }
const camera = { id: 'camera', parent_id: null, kind: 'camera', camera: { focal_mm: 42 }, order: 1 }
const marker = { id: 'old', camera_object_id: camera.id, frame: 0 }
const source = {
  timeline: { markers: [marker] },
  objects: [floor, camera, { kind: 'light', light: { type: 'area' }, order: 2 }],
}
const target = { objects: [{ ...floor, id: 'newFloor' }] }
const design = {
  name: 'test',
  marker: marker.id,
  light: {
    sky: '#101820',
    ambient: 0.23,
    ev: -0.1,
    lamps: [
      { name: 'test', at: [1, 2, 3], to: [0, 1, 0], tint: '#bbeecc', power: 4, width: 0.8, height: 0.3 },
    ],
  },
}
test('relighting preserves shot, leaves one floor and replaces lights', () => {
  const before = JSON.stringify(source)
  const { operations, report } = direct({ source, target, design })
  const os = operations[0].objects
  assert.equal(JSON.stringify(source), before)
  assert.deepEqual(
    os.find((o) => o.camera),
    camera,
  )
  assert.equal(os.filter((o) => o.light).length, 1)
  assert.equal(os.find((o) => o.light).light.color, '#bbeecc')
  assert.deepEqual(
    os.map((o) => o.order),
    [1, 2],
  )
  assert.equal(report.marker.camera_object_id, camera.id)
  assert.notEqual(report.marker.id, marker.id)
  assert.equal(operations[3].render.exposure_ev, -0.1)
  assert.throws(() => direct({ source, target, design: { ...design, marker: 'missing' } }), /marker/)
  assert.throws(() => direct({ source, target, design: { ...design, body: {} } }), /派生/)
})
test(
  'geometry follows intent and independent camera choices',
  { skip: !existsSync(new URL('../../var/v9/builtin/catalog.json', import.meta.url)) },
  () => {
    const draft = {
      design: {
        name: '测试',
        place: 'hall',
        body: {
          model: 'female',
          name: 'test',
          offset: [0, -0.09, 0],
          hips: [0, 0, 0],
          spine: [0, 0, 0],
          chest: [0, 0, 0],
          gaze: [1, 1, 3],
          elbows: [
            [1, -1, 0],
            [-1, -1, 0],
          ],
          feet: [
            [0.25, 0.2],
            [-0.25, -0.1],
          ],
        },
        sword: {
          name: 'testblade',
          hand: 'right',
          grip: [-0.13, 1.14, 0.37],
          gap: 0.12,
          direction: [-1, 1, 0],
          length: 1.1,
          width: 0.06,
          guard: 0.2,
          roll: 20,
        },
        camera: { at: [0, 1, 3], to: [0, 1, 0], mm: 45, aspect: '4:5' },
      },
    }.design
    const a = direct({ design: draft })
    const b = direct({
      design: {
        ...draft,
        place: 'glass',
        sword: { ...draft.sword, direction: [1, 1, 0], width: 0.09 },
        camera: { ...draft.camera, mm: 33 },
        body: { ...draft.body, chest: [11, 0, 0] },
      },
    })
    const get = (s, kind) => s.operations[0].objects.find((o) => o.kind === kind)
    assert.ok(a.report.grip_error_cm < 1)
    assert.notDeepEqual(get(a, 'model_instance').pose, get(b, 'model_instance').pose)
    assert.notDeepEqual(get(a, 'group').transform.rotation, get(b, 'group').transform.rotation)
    assert.notDeepEqual(a.report.screen_percent.tip, b.report.screen_percent.tip)
    assert.equal(get(b, 'camera').camera.focal_mm, 33)
    assert.equal(get(a, 'light'), undefined)
    assert.throws(() => direct({ design: { name: 'test', place: 'hall' } }))
  },
)

test('派生光影时移除旧灯，保留挂在灯下的相机世界构图', () => {
  const transform = (x, y, z) => ({ position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })
  const lamp = { id: 'a', kind: 'light', light: { type: 'point' }, transform: transform(2, 3, 1) }
  const nested = { ...camera, parent_id: 'a', transform: transform(-2, -2, 2) }
  const copy = direct({ source: { ...source, objects: [floor, lamp, nested] }, target, design })
  const newCamera = copy.operations[0].objects.find((o) => o.camera)
  assert.equal(newCamera.parent_id, null)
  assert.deepEqual(newCamera.transform.position, [0, 1, 3])
  assert.equal(nested.parent_id, lamp.id)
})

test('面光估算在灯组过亮时提醒，保留场景设计参数', () => {
  const bright = structuredClone(design)
  const area = bright.light.lamps[0]
  Object.assign(area, { at: [1, 2, 0], to: [1, 1, 0], width: 0.6, height: 0.6, power: 1200 })
  bright.light.ev = -1
  const { report, operations } = direct({ source, target, design: bright })
  assert.equal(report.area_guide[0].relative, 216)
  assert.match(report.warnings[0], /亮度估算偏高/)
  assert.equal(operations[0].objects.find((o) => o.light).light.intensity, 1200)
})
