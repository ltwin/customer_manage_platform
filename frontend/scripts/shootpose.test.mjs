// Only the model-dependent cases need the locally converted CC0 mannequin.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Quaternion, Vector3 } from 'three'
import { skeleton } from './direct-frame.mjs'
import { studies } from './poses/studies.ts'
import { make } from './poses/compose.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { BodyRig, female, male, sides, v, angles } from '../src/shootpose/body.ts'
import {
  tryPose,
  camera,
  relativeLens,
  blankTake,
  whole,
  fit,
  extent,
  checkFrame,
} from '../src/shootpose/frame.ts'
import { builtinPoses } from '../src/creative-scene/pose/builtin.ts'
import { readBuiltin } from '../src/shootpose/builtin.ts'
import { browseBuiltinPoses } from '../src/creative-canvas/assets/builtin.ts'
import { blank } from '../src/creative-canvas/assets/query.ts'
import { studioObjects, placement, nativeEquipment } from '../src/shootpose/layout.ts'
import {
  gear,
  seat,
  mount,
  supported,
  itemKinds,
  seatKinds,
  propIDs,
  gripRange,
} from '../src/shootpose/props.ts'
import {
  move,
  twist,
  bend,
  gesture,
  put,
  retarget,
  joinGrip,
  centerGrip,
  gripProblem,
  readFinger,
  tuneFinger,
} from '../src/shootpose/adjust.ts'
import { validTake } from '../src/shootpose/assets.ts'
import { backward, forward, promote, record, sameTake, sameLens, start } from '../src/shootpose/history.ts'

const requiresModel = { skip: !existsSync(new URL('../../var/v9/builtin/catalog.json', import.meta.url)) }
const body = (id = female) => new BodyRig(id, skeleton(builtinModel(id)))
const close = (a, b, eps = 0.00002) => assert.ok(Math.abs(a - b) < eps, 'expected ' + a + ' to be near ' + b)
const point = (a, b, eps) => close(a.distanceTo(b), 0, eps)
const guide = (d) => ({ asset: d.pose, title: d.title, description: d.description, guide: d.take })
const actor = (id, position = [0, 0, 0], turn = [0, 0, 0], parent_id = null) => ({
  id,
  kind: 'group',
  parent_id,
  order: 1,
  visible: true,
  locked: false,
  transform: { position, scale: [1, 1, 1], rotation: angles(turn).toArray() },
})
const floor = { ...actor('newFloor'), kind: 'primitive', primitive: { builtin: 'ground@1' }, locked: true }
const fresh = {
  revision: '1',
  scene: { objects: [floor], timeline: { markers: [] } },
  unit_revs: {
    objects: '1',
    timeline: '1',
    environment: '1',
    render: '1',
    'object:newFloor': '1',
    'object:newFloor:content': '1',
  },
}

test('103 individually authored performances use ordinary overlapping tags, cues and gear', () => {
  assert.equal(studies.length, 103)
  assert.ok(studies.filter((d) => d.tags.includes('战斗') && d.tags.includes('持剑')).length >= 10)
  for (const values of [
    studies.map((d) => d.title),
    studies.map((d) => d.cue),
    studies.map(({ id: _id, title: _title, tags: _tags, cue: _cue, look: _look, view: _view, ...pose }) =>
      JSON.stringify(pose),
    ),
  ])
    assert.equal(new Set(values).size, studies.length)
  for (const tag of ['甜美', '活泼', '忧郁', '高冷', '立绘感', '战斗', '施法', '战损']) {
    assert.ok(studies.filter((d) => d.tags.split(' ').includes(tag)).length >= 4, tag)
  }
  assert.deepEqual(
    new Set(studies.flatMap((d) => d.gear?.map((g) => g.kind) ?? [])),
    new Set(itemKinds.filter((k) => k !== '握柄')),
  )
  assert.deepEqual(new Set(studies.flatMap((d) => (d.seat ? [d.seat.kind] : []))), new Set(seatKinds))
  for (const d of studies) assert.ok(d.cue.length > 15 && d.look.length > 15)
})
test('prop grip limits account for the actual item, shift and both hands', () => {
  assert.ok(supported({ ...gear('长棍', 'right', true), slide: -0.38 }, 0.72))
  assert.ok(!supported(gear('直剑', 'right', true), 0.32))
  assert.ok(!supported({ ...gear('直剑'), slide: -0.5 }, 0))
  assert.ok(supported(gear('中世纪双手剑', 'right', true), 0.16))
  assert.ok(!supported(gear('中世纪双手剑', 'right', true), 0.055))
})
test('catch damaged rehearsal drafts before mounting a viewport', () => {
  const t = blankTake()
  assert.ok(validTake(t))
  for (const item of [
    null,
    {},
    { ...t, pose: [] },
    { ...t, pose: { hips: { rotation: [2, 0, 0, 0] } } },
    { ...t, gear: [{ ...gear('直剑'), size: -1 }] },
    { ...t, lens: { ...t.lens, sensor: [1, 0] } },
    { ...t, lens: { ...t.lens, aspect: '0:1' } },
    { ...t, pose: { other: {} } },
  ])
    assert.ok(!validTake(item))
})
test('borrow a camera in actor coordinates and preserve field of view including sensor', () => {
  const parent = actor('frame', [6, 1, -5], [40, 4, 0])
  const performer = actor('actor', [0, 0, 0], [0, 0, 0], parent.id)
  const cam = {
    ...actor('cam', [0.12, 0.94, 2.7], [0, 3, -15], parent.id),
    kind: 'camera',
    camera: { aspect: '3:4', focal_mm: 46, sensor_mm: [23.5, 15.6] },
  }
  const l = relativeLens([parent, performer, cam], cam, performer)
  const c = camera(l)
  point(c.position, v(cam.transform.position))
  close(c.quaternion.angleTo(new Quaternion().fromArray(cam.transform.rotation)), 0)
  assert.deepEqual(l.sensor, [23.5, 15.6])
  assert.ok(camera({ ...l, sensor: undefined }).fov > c.fov)
  performer.transform.scale[1] = 1.5
  assert.equal(relativeLens([parent, performer, cam], cam, performer), undefined)
})
test('a copied frame is independent, preserving a custom floor, parents and camera focus', () => {
  const oldFloor = {
    ...floor,
    id: 'original',
    name: '石板',
    transform: { ...floor.transform, position: [0, -0.3, 0] },
  }
  const cam = {
    ...actor('cam', [0, 1, 2], [0, 5, 0], oldFloor.id),
    kind: 'camera',
    camera: { focus_object_id: 'original' },
    animation: { moving: true },
  }
  const layout = { objects: [cam, oldFloor], environment: {}, cameraID: cam.id, render: {} }
  const saved = structuredClone(layout)
  const { operations, expected } = placement(fresh, '复制', layout)
  assert.deepEqual(layout, saved)
  const op = operations[0]
  assert.equal(op.op, 'replace_objects')
  assert.deepEqual(op.remove_object_ids, [floor.id])
  assert.equal(expected['object:newFloor:content'], '1')
  const [copy, ground] = op.add_objects
  assert.notEqual(ground.id, oldFloor.id)
  assert.equal(ground.name, '石板')
  assert.equal(copy.camera.focus_object_id, ground.id)
  assert.equal(copy.parent_id, ground.id)
  assert.ok(!copy.animation)
  assert.equal(operations[1].timeline.markers[0].camera_object_id, copy.id)
  assert.throws(() => placement({ ...fresh, revision: '2' }, '拒绝覆盖', layout), /已被改动/)
})
test(
  'each imported posture survives asset round-trip with in-frame contacts, unchanged wrists and props',
  requiresModel,
  () => {
    const r = body()
    for (const d of studies) {
      const result = make(r, d)
      assert.deepEqual(result.errors, [], d.title)
      const before = structuredClone(result.take)
      const take = tryPose(r, blankTake(), guide(result), whole)
      assert.ok(validTake(take), d.title)
      const view = camera(take.lens)
      for (const p of extent(r, take)) {
        p.project(view)
        assert.ok(Math.max(...p.toArray().map(Math.abs)) <= 1.001, d.title)
      }
      for (const side of sides) {
        const key = side + 'Hand'
        const hand = r.point(key),
          dir = hand
            .clone()
            .sub(r.point(side + 'LowerArm'))
            .normalize()
        const hold = r.palm(side)
        const intended = d[side].grip ?? d[side].wrist
        point(d[side].grip ? hold.point : hand, v(intended).multiplyScalar(0.01), 0.013)
        assert.ok(dir.angleTo(hold.forward) < 1.32, d.title + ' wrist')
      }
      for (const g of take.gear) {
        const mounted = mount(r, g)
        assert.ok(supported(g, mounted.gap), d.title)
        if (g.two) assert.ok(mounted.support > 0.985 && mounted.aligned > 0.985, d.title)
      }
      const layout = studioObjects(take, r)
      const saved = placement(fresh, d.title, layout)
      assert.equal(saved.operations[0].op, 'add_objects')
      assert.equal(saved.operations[0].objects.length, layout.objects.length)
      assert.deepEqual(result.take, before)
    }
  },
)
test('applying upper body preserves hips, leg world positions, lens and current props', requiresModel, () => {
  const r = body(),
    a = make(r, studies[0]),
    b = make(r, studies[12])
  r.set(a.take.pose)
  const keys = [
    'hips',
    'leftUpperLeg',
    'leftLowerLeg',
    'leftFoot',
    'rightUpperLeg',
    'rightLowerLeg',
    'rightFoot',
  ]
  const positions = keys.map((k) => r.point(k))
  const t = tryPose(r, a.take, guide(b), { ...whole, part: 'upper', mirror: true, amount: 0.65 })
  assert.deepEqual(t.lens, a.take.lens)
  assert.deepEqual(t.gear, a.take.gear)
  for (const [i, k] of keys.entries()) {
    assert.deepEqual(t.pose[k], a.take.pose[k])
    point(r.point(k), positions[i])
  }
  assert.notDeepEqual(t.pose.rightUpperArm, a.take.pose.rightUpperArm)
  const partial = r.asset(t.pose, 'upper')
  assert.ok(!partial.bones.hips)
  const applied = tryPose(r, a.take, { ...guide(b), asset: partial, guide: undefined }, whole)
  assert.deepEqual(applied.gear, a.take.gear)
  assert.deepEqual(applied.lens, a.take.lens)
  assert.equal(tryPose(r, a.take, guide(b), { ...whole, amount: 0 }), a.take)
})
test('mirroring twice restores hands, foot positions, prop sides and camera', requiresModel, () => {
  const r = body(),
    item = make(r, studies[34]),
    t = item.take
  const bones = ['leftHand', 'rightHand', 'leftFoot', 'rightFoot', 'head']
  r.set(t.pose)
  const start = bones.map((k) => r.point(k))
  const mirrored = tryPose(r, t, guide(item), { ...whole, mirror: true })
  assert.equal(mirrored.gear[0].side, 'right')
  assert.equal(mirrored.lens.yaw, -t.lens.yaw)
  const b = tryPose(
    r,
    mirrored,
    { ...guide(item), asset: r.asset(mirrored.pose), guide: mirrored },
    { ...whole, mirror: true },
  )
  assert.deepEqual(b.gear, t.gear)
  assert.equal(b.lens.roll, t.lens.roll)
  for (const [i, k] of bones.entries()) point(r.point(k), start[i], 0.0002)
})
test(
  'manual joints, gestures and support hand do not mutate source or silently delete main weapon',
  requiresModel,
  () => {
    const r = body(),
      t = make(r, studies[0]).take,
      saved = structuredClone(t)
    const updated = put(r, t, 'left', '圆盾')
    assert.deepEqual(
      updated.gear.map((x) => [x.kind, x.two]),
      [
        ['中世纪双手剑', false],
        ['圆盾', false],
      ],
    )
    const one = put(r, t, 'left')
    assert.equal(one.gear.length, 1)
    const two = joinGrip(r, one, one.gear[0])
    assert.equal(two.gear[0].two, true)
    assert.ok(!checkFrame(r, two).some((w) => w.includes('握点')))
    const h = gesture(r, t, 'left', 'open')
    assert.notDeepEqual(h.pose.leftIndexProximal, t.pose.leftIndexProximal)
    const q = twist(r, t, 'head', [0, 1, 0], 5)
    assert.notDeepEqual(q.pose.head, t.pose.head)
    r.set(t.pose)
    const wrist = r.point('leftHand')
    bend(r, t, 'leftHand', 10)
    point(wrist, r.point('leftHand'), 0.0003)
    r.set(t.pose)
    const feet = sides.map((s) => r.point(s + 'Foot'))
    move(r, t, 'hips', r.point('hips').add(new Vector3(0, -0.025, 0)))
    for (const [i, s] of sides.entries()) point(r.point(s + 'Foot'), feet[i], 0.0003)
    assert.deepEqual(t, saved)
  },
)
test('change body type and recover a wide framing without touching the reference', requiresModel, () => {
  const r = body(),
    m = body(male),
    d = make(r, studies[32])
  const original = structuredClone(d.take)
  const t = retarget(r, m, d.take)
  t.lens = fit(m, t)
  assert.equal(t.body, male)
  assert.ok(validTake(t))
  assert.ok(!checkFrame(m, t).some((w) => w.includes('裁切')))
  assert.deepEqual(d.take, original)
})

test(
  'single-finger adjustments round-trip and leave the other four fingers and lens alone',
  requiresModel,
  () => {
    const rig = body()
    const t = make(rig, studies[5]).take
    for (const s of sides) {
      const b = tuneFinger(rig, t, s, 'index', { curl: 0.34, spread: -0.63 })
      const values = readFinger(rig, b, s, 'index')
      close(values.curl, 0.34, 0.002)
      close(values.spread, -0.63, 0.002)
      assert.deepEqual(t.lens, b.lens)
      for (const k of Object.keys(t.pose))
        if (!k.startsWith(s + 'Index')) assert.deepEqual(t.pose[k], b.pose[k])
      assert.ok(rig.matches(rig.asset(b.pose, s + '_arm'), s + '_arm', false))
      assert.ok(!rig.matches(rig.asset(b.pose, s + '_arm'), s + '_arm', true))
    }
  },
)
test(
  'explicit two-arm refit works on each start pose without moving hips, feet or camera',
  requiresModel,
  () => {
    const rig = body()
    for (const d of studies) {
      const { take } = make(rig, d)
      for (const kind of ['中世纪双手剑', '双手斧']) {
        const t = centerGrip(rig, take, gear(kind, 'right', true))
        assert.equal(gripProblem(rig, t.gear[0]), '', d.title + ' ' + kind)
        for (const k of ['hips', 'leftFoot', 'rightFoot', 'head']) assert.deepEqual(t.pose[k], take.pose[k])
        assert.deepEqual(t.lens, take.lens)
      }
    }
  },
)

test('the first joint edit promotes the displayed trial before recording the edit', () => {
  const a = blankTake(),
    b = blankTake()
  const before = { name: 'A', original: a, take: a }
  const current = { name: 'B', original: b, take: b }
  const trial = { version: current, options: whole, noMatch: false }
  const zoomed = { ...current, take: { ...b, lens: { ...b.lens, mm: 48 } } }
  const turned = { ...zoomed, take: { ...zoomed.take, pose: { head: { rotation: [0, 0, 1, 0] } } } }
  const snapshots = record(start(trial), { ...trial, version: zoomed })
  assert.equal(backward(snapshots).now, trial)
  assert.equal(backward(start(trial)).now, trial)
  const edited = record(promote(start(before), snapshots), turned)
  const reverted = backward(edited)
  assert.equal(reverted.now, zoomed)
  assert.equal(reverted.now.original, b)
  assert.equal(forward(reverted).now, turned)
  assert.equal(backward(reverted).now, current)
  assert.equal(backward(backward(reverted)).now, before)
  const afterReset = record(edited, { ...turned, take: turned.original })
  assert.equal(afterReset.now.take, b)
  assert.equal(backward(afterReset).now, turned)
  const unmatched = record(start({ ...trial, noMatch: true }), trial)
  assert.deepEqual(promote(start(before), unmatched).past, [before])
})
test('pause within one drag, separate quick gestures, redo branch and bounded history', () => {
  const drag = Symbol('slider')
  let h = record(start(0), 1, drag, 10)
  h = record(h, 2, drag, 1130)
  h = record(h, 3, Symbol('slider'), 1140)
  assert.deepEqual(h.past, [0, 2])
  assert.equal(backward(backward(h)).now, 0)
  const alternate = record(backward(h), 4, 'zoom', 1150)
  assert.equal(forward(alternate).now, 4)
  const zoom = record(record(alternate, 5, 'zoom', 1200), 6, 'zoom', 1900)
  assert.deepEqual(zoom.past, [0, 2, 5])
  for (let n = 7; n < 110; n++) h = record(h, n)
  assert.equal(h.past.length, 60)
  assert.equal(h.past[0], 49)
})
test('reset compares the full camera separately from body, gear and light', () => {
  const original = blankTake()
  assert.ok(sameTake(original, structuredClone(original)))
  for (const patch of [
    { mm: 24 },
    { roll: 1 },
    { elevation: 1 },
    { yaw: -10 },
    { distance: 2 },
    { target: [1, 1, -1] },
    { aspect: '16:9' },
    { sensor: [23.5, 15.6] },
  ]) {
    const changed = { ...original, lens: { ...original.lens, ...patch } }
    assert.ok(!sameLens(changed.lens, original.lens))
    assert.ok(!sameTake(changed, original))
  }
  for (const patch of [
    { body: male },
    { gear: [gear('大剑')] },
    { light: { ...original.light, fill: 0 } },
    { seat: { kind: '椅子' } },
  ]) {
    const changed = { ...original, ...patch }
    assert.ok(sameLens(changed.lens, original.lens))
    assert.ok(!sameTake(changed, original))
  }
})
test(
  'a full pose keeps the authored off-centre shot rather than auto-fitting an edited camera',
  requiresModel,
  () => {
    const r = body(),
      asset = make(r, studies[0])
    asset.take.lens = {
      ...asset.take.lens,
      mm: 77,
      target: [0.35, 1.42, -0.3],
      distance: 1.2,
      roll: -9,
      sensor: [23.5, 15.6],
    }
    const t = tryPose(r, blankTake(), guide(asset), whole)
    assert.deepEqual(t.lens, asset.take.lens)
    assert.notDeepEqual(fit(r, t), t.lens)
    const other = blankTake()
    assert.deepEqual(tryPose(r, other, guide(asset), { ...whole, framing: false }).lens, other.lens)
  },
)

test('all studies publish to the native catalog; only tagged assets and no account data supply the stage', () => {
  const catalog = builtinPoses.filter((p) => p.category === 'cosplay')
  assert.equal(catalog.length, studies.length)
  for (const s of studies) {
    const entry = catalog.find((p) => p.id === s.id)
    assert.equal(entry.label, s.title)
    const base = readBuiltin(entry)
    assert.deepEqual(base.guide.pose, {})
    assert.equal(Object.keys(base.asset.bones).length, 52)
    assert.equal(base.description, s.cue + '\n' + s.look)
    for (const g of [...base.guide.gear, ...(base.guide.seat ? [base.guide.seat] : [])]) {
      assert.equal(builtinModel(propIDs[g.kind]).label, g.kind)
      assert.ok(entry.tags.includes(g.kind), entry.id)
    }
  }
  const q = { ...blank(), kind: 'pose', group: 'cosplay', tags: ['战斗', '双手'] }
  const all = browseBuiltinPoses(q),
    any = browseBuiltinPoses({ ...q, mode: 'any' })
  assert.ok(all.items.some((p) => p.label === '破阵前一刻'))
  assert.ok(all.items.every((p) => q.tags.every((t) => p.tags.includes(t))))
  assert.ok(any.items.length > all.items.length)
  assert.equal(
    browseBuiltinPoses({ ...q, q: '来势' }).items.some((p) => p.label === '迎锋'),
    true,
  )
})
test(
  'native model anchors agree with the rehearsal after scaling, turning and changing grips',
  requiresModel,
  () => {
    const rig = body()
    const t = make(rig, studies[0]).take
    const at = (o, id) => {
      const m = builtinModel(o.model.builtin)
      const a = m.manifest.anchors.find((k) => k.id === id)
      const { rotation, position, scale } = o.transform
      return v(a.position)
        .multiply(v(scale))
        .applyQuaternion(new Quaternion().fromArray(rotation))
        .add(v(position))
    }
    for (const kind of itemKinds) {
      const primary = { ...gear(kind, 'left'), size: 1.29, width: 1.3, roll: 41, slide: 0.027, reverse: true }
      const [o] = nativeEquipment({ ...t, seat: undefined, gear: [primary] }, rig)
      assert.equal(o.model.builtin, propIDs[kind])
      assert.deepEqual(o.material_slots, builtinModel(propIDs[kind]).materials)
      assert.notEqual(o.material_slots, builtinModel(propIDs[kind]).materials)
      const { origin, axis } = mount(rig, primary)
      point(at(o, 'grip'), origin)
      const [low, high] = gripRange(kind)
      point(at(o, 'grip_low'), origin.clone().addScaledVector(axis, low * primary.size))
      point(at(o, 'grip_high'), origin.clone().addScaledVector(axis, high * primary.size))
    }
    for (const kind of seatKinds) {
      const s = seat(kind, 0.14, -0.53, 53)
      if (kind !== '椅子') s.height *= 1.25
      const [o] = nativeEquipment({ ...t, gear: [], seat: s }, rig)
      assert.equal(o.model.builtin, propIDs[kind])
      point(at(o, 'base'), v(s.pos))
      point(at(o, 'support'), v(s.pos).add(new Vector3(0, s.height, 0)))
    }
    const custom = nativeEquipment(
      { ...t, gear: [{ ...gear('双截棍'), hinge: 107 }], seat: { ...seat('椅子'), height: 0.73 } },
      rig,
    )
    assert.equal(custom.filter((o) => o.kind === 'group').length, 2)
    assert.ok(custom.some((o) => o.name === '副柄'))
    assert.ok(custom.some((o) => o.name === '靠背'))
  },
)
