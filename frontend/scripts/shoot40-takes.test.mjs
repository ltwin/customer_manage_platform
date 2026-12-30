import assert from 'node:assert/strict'
import test from 'node:test'
import { cameraDefaults } from '../src/creative-scene/state/cameraDefaults.ts'
import { applyOps } from '../src/creative-scene/state/apply.ts'
import { evaluateAt, evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { trackingOf } from '../src/creative-scene/rig/tracking.ts'
import { capture } from '../src/shootphoto/scene.ts'
import { update } from '../src/shootphoto/update.ts'
import { temporary } from '../src/shootphoto/grounds.ts'
import { groupedSite, removableSet } from '../src/shootphoto/sites.ts'
import { fieldSheet } from '../src/shootphoto/fieldSheet.ts'
import { incident } from '../src/creative-scene/fixtures/incident.ts'
import { Vector3 } from 'three'

const obj = (scene, id) => scene.objects.find((o) => o.id === id)
const unit = [0, 0, 0, 1]
const item = (kind, id, position) => ({
  id,
  kind,
  order: 0,
  name: id,
  visible: true,
  locked: false,
  parent_id: null,
  transform: { position, rotation: unit, scale: [1, 1, 1] },
})
function take() {
  const doc = temporary()
  const actor = { ...item('group', 'subject', [0.2, 1.2, 0]), name: '白模 <script> & 运镜' }
  const target = { object_id: actor.id }
  const camera = {
    ...item('camera', 'eye', [0.3, 1.2, 4]),
    camera: { ...cameraDefaults, exposure_mode: 'photo', depth_of_field: true, aspect: '2:3' },
    tracking: { mode: 'upright', target, focus: target, anchor: [1 / 3, 0.27], roll_deg: 7 },
  }
  const lamp = {
    ...item('light', 'key', [1.2, 2.1, 1.1]),
    light: { type: 'spot', color: '#ffffff', intensity: 140, angle: 0.6, penumbra: 0.2 },
    tracking: { mode: 'upright', target: { ...target, offset_m: [0, 0, 0.15] }, roll_deg: 25 },
  }
  const marks = [0, 24, 48].map((frame, i) => ({
    id: 'm' + i,
    frame,
    name: '取景 ' + i,
    camera_object_id: camera.id,
  }))
  doc.scene.objects = [actor, camera, lamp]
  doc.scene.timeline.markers = marks
  const recorded = evaluateChannelsAt(doc.scene, 24)
  const shown = evaluateAt(doc.scene, 24)
  const b = {
    actor,
    recorded,
    doc,
    shot: marks[1],
    hasMarker: true,
    base: { state: recorded, view: { camera: obj(shown, camera.id) } },
  }
  return { b, actor, lamp, camera, recorded, shown, doc }
}

test('only the middle cut changes, with a separate tracking camera on the alternate', () => {
  const { b, camera, lamp, doc, recorded } = take()
  const changed = {
    ...recorded,
    objects: recorded.objects.map((o) =>
      o === lamp ? { ...o, tracking: { ...o.tracking, roll_deg: 52 } } : o,
    ),
  }
  const shot = update(b, changed, b.shot.name)
  const stored = applyOps(doc, shot.ops)
  for (const frame of [0, 23, 24, 47, 48, 81]) {
    const at = evaluateChannelsAt(stored.scene, frame)
    assert.equal(obj(at, lamp.id).tracking.roll_deg, frame >= 24 && frame < 48 ? 52 : 25)
    assert.deepEqual(obj(at, camera.id).tracking, camera.tracking)
  }
  const trial = capture(b, changed, '试灯', true)
  assert.equal(trial.marker.variant_kind, 'light')
  const framed = {
    ...changed,
    objects: changed.objects.map((o) =>
      o === camera ? { ...o, tracking: { ...o.tracking, anchor: [2 / 3, 1 / 3] } } : o,
    ),
  }
  const alternate = capture(b, framed, '另一构图', true)
  const next = applyOps(doc, alternate.ops)
  const id = alternate.marker.camera_object_id
  assert.notEqual(id, camera.id)
  assert.equal(alternate.marker.variant_kind, 'camera')
  assert.equal(alternate.marker.variant_of, b.shot.id)
  const cut = evaluateChannelsAt(next.scene, alternate.marker.frame)
  assert.deepEqual(obj(cut, id).tracking.anchor, [2 / 3, 1 / 3])
  assert.deepEqual(obj(cut, camera.id).tracking, camera.tracking)
  assert.deepEqual(obj(cut, id).transform, camera.transform)
  assert.equal(obj(cut, lamp.id).tracking.roll_deg, 52)
  assert.equal(obj(evaluateChannelsAt(next.scene, 48), lamp.id).tracking.roll_deg, 25)
})
test('a new aimed lamp starts and stops with this cut, even if its target already existed', () => {
  const { b, lamp, doc, recorded } = take()
  const extra = { ...lamp, id: 'rim' }
  const { ops } = update(b, { ...recorded, objects: [...recorded.objects, extra] }, b.shot.name)
  const stored = applyOps(doc, ops)
  for (const frame of [0, 24, 48]) {
    const o = obj(evaluateAt(stored.scene, frame), extra.id)
    assert.equal(o.visible, frame === 24)
    assert.equal(!!trackingOf(o)?.point, frame === 24)
  }
})
test('field sheets preserve the meter, offsets and image anchors without exporting internal identifiers or markup', () => {
  const { camera, shown } = take()
  const m = incident(shown, camera.id, new Vector3(0.2, 1.2, 0))
  const result = fieldSheet(shown, camera.id, '场照', '面部', m)
  for (const text of [
    '取景跟踪',
    '照向',
    '前15 cm',
    '灯面旋转 25°',
    '画幅左起 33.3%、上起 27%',
    '对焦',
    '&lt;script&gt;',
  ])
    assert.ok(result.includes(text), text)
  assert.doesNotMatch(result, /sobj_|cwdoc_|<script|NaN|undefined/)
})
test('replacing a set flags external tracking references even on a different shot', () => {
  const site = groupedSite('hall')
  const target = { object_id: site.at(-1).id }
  const light = {
    ...item('light', 'outside', [1, 2, 3]),
    animation: {
      tracking: { keys: [{ frame: 24, value: { mode: 'upright', target }, interp: 'constant' }] },
    },
  }
  assert.match(removableSet([...site, light], site[0].id), /物体约束/)
})
