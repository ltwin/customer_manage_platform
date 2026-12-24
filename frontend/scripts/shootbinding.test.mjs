import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { Matrix4, Vector3 } from 'three'
import { skeleton } from './direct-frame.mjs'
import { directWithGrips, gripAction } from './scene-grip.mjs'
import { duplicate } from '../src/creative-scene/editing.ts'
import { applyOp, applyOps } from '../src/creative-scene/state/apply.ts'
import { evaluateAt, evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { provideBindings, posePreview } from '../src/creative-scene/rig/attachmentRuntime.ts'
import {
  atFrame,
  follow,
  hand,
  measure,
  quat,
  report,
  space,
  shaft,
  palmPoint,
  needsUniformScale,
} from '../src/creative-scene/rig/attachments.ts'
import { builtinPoses } from '../src/creative-scene/pose/builtin.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { readBuiltin, poseCard } from '../src/shootpose/builtin.ts'
import { BodyRig, female, male, v, up, angles } from '../src/shootpose/body.ts'
import { blankTake, tryPose, whole } from '../src/shootpose/frame.ts'
import { gesture, twist, retarget } from '../src/shootpose/adjust.ts'
import { nativeLayout, studioObjects, placement } from '../src/shootpose/layout.ts'
import { itemKinds } from '../src/shootpose/props.ts'
import { validTake } from '../src/shootpose/assets.ts'
import { start, record, backward, forward } from '../src/shootpose/history.ts'
import {
  syncGrip,
  currentPose,
  gripStats,
  transfer,
  changeProp,
  lockItem,
  releaseItem,
  stand,
  attachKept,
  selectItem,
  dragJoint,
  place,
  addSupport,
  freeSupport,
  poleTurn,
  adjustItem,
} from '../src/shootbinding/grip.ts'
import { sequence, appendShot, withLook, editStrip, shownLook } from '../src/shootbinding/sequence.ts'
import { bindingCommand } from '../src/shootbinding/actions.ts'
import { registerRig, evaluateLinks, routeLinks } from '../src/shootbinding/native.ts'

const local = existsSync(new URL('../../var/v9/builtin/catalog.json', import.meta.url))
function modelCase(name, fn) {
  test(name, { skip: !local }, fn)
}
const make = (id) => new BodyRig(id, skeleton(builtinModel(id)))
const rig = local ? make(female) : null
const rigs = local ? { [female]: rig, [male]: make(male) } : {}
for (const key of Object.keys(rigs)) registerRig('builtin:' + key, make(key).rig)
const get = (k = 'guard') =>
  sync(tryPose(rig, blankTake(), readBuiltin(poseCard('pose_cosplay_' + k + '@1').builtin), whole))
const sync = (t) => syncGrip(rigs[t.body], t)
const prop = (t, i = 0) => currentPose(rigs[t.body], t, t.gear[i])
const gaps = (t) => t.gear.flatMap((g) => gripStats(rigs[t.body], t, g).map((r) => r.error))
const close = (x, y = 0, eps = 0.00001) =>
  assert.ok(Number.isFinite(x) && Math.abs(x - y) < eps, x + ' vs ' + y)
const placed = (a, b, eps = 0.00001) => {
  close(v(a.position).distanceTo(v(b.position)), 0, eps)
  close(quat(a.rotation).angleTo(quat(b.rotation)), 0, eps)
  close(v(a.scale).distanceTo(v(b.scale)), 0, eps)
}
const verify = (t) => {
  assert.ok(validTake(JSON.parse(JSON.stringify(t))))
  for (const d of gaps(t)) close(d)
}
const look = (take, name = '动作') => ({ name, take, description: '', original: take })
const fresh = () => ({
  revision: '1',
  scene: { objects: [], timeline: { fps: 24, markers: [] }, render: { mode: 'clay' } },
  unit_revs: { objects: '1', environment: '1', timeline: '1' },
})
function publish(layout) {
  const d = fresh(),
    p = placement(d, '测试', layout)
  return applyOps({ title: '', scene: d.scene }, p.operations).scene
}
const solve = (scene, frame = 0) => evaluateLinks(evaluateChannelsAt(scene, frame), frame)
const active = (scene, frame = 0) =>
  scene.objects.find((o) => o.visible && o.bone_links && atFrame(o.bone_links, frame))

test('分镜条：查看不入栈，草稿与各镜头互不覆盖，复制、移动、删除可撤销', () => {
  const v = look(blankTake())
  const one = appendShot(v, 'a'),
    two = appendShot(withLook(one, { ...v, name: '第二版' }), 'b')
  const first = { ...two, focusShot: 'a' }
  const h = record(start(first), withLook(first, { ...v, name: '修改第一镜' }))
  assert.equal(h.now.shots[1].name, '第二版')
  assert.equal(h.now.name, '第二版')
  assert.equal(shownLook(backward(h).now).name, '动作')
  assert.equal(shownLook(forward(backward(h)).now).name, '修改第一镜')
  const more = appendShot(h.now, 'c')
  assert.equal(more.focusShot, 'c')
  assert.equal(editStrip(more, 'earlier').shots[1].id, 'c')
  assert.deepEqual(editStrip(more, 'remove').shots, h.now.shots)
})

modelCase('内置 Cosplay 姿态逐一校准，转存到原生模型时保留主副手和局部握点', () => {
  const library = builtinPoses.filter((p) => p.category === 'cosplay')
  assert.ok(library.length >= 55)
  let dual = 0,
    held = 0
  for (const p of library) {
    const t = sync(tryPose(rig, blankTake(), readBuiltin(p), whole))
    verify(t)
    const source = publish(studioObjects(t, rig))
    const result = solve(source)
    assert.equal(result.stats.size, t.gear.length, p.label)
    for (const g of t.gear) {
      held++
      if (g.two) dual++
    }
    for (const [id, s] of result.stats) {
      assert.ifError(s.error)
      for (const r of s.contacts) close(r.error)
      placed(
        result.scene.objects.find((o) => o.id === id).transform,
        source.objects.find((o) => o.id === id).transform,
      )
    }
  }
  assert.ok(held >= 32 && dual >= 10)
})

modelCase('转腕 30° 如实传给刃面；松开手指不等同于解除绑定；固定、换手、松开不跳变', () => {
  for (const name of ['guard', 'draw', 'protect', 'breakthrough']) {
    const t = get(name),
      g = t.gear[0],
      before = prop(t)
    const roll = sync(
      twist(rig, t, hand(g.side), up.clone().applyQuaternion(quat(before.rotation)).toArray(), 30),
    )
    close(quat(before.rotation).angleTo(quat(prop(roll).rotation)), Math.PI / 6)
    verify(roll)
    const relax = sync(gesture(rig, t, g.side, 'relax'))
    placed(prop(relax), before)
    const pinned = lockItem(rig, t, g)
    const tilted = sync(twist(rig, pinned, 'chest', [0, 1, 0], 8))
    placed(prop(tilted), before)
    verify(tilted)
    const free = sync(twist(rig, releaseItem(rig, t, g), 'chest', [0, 1, 0], 10))
    assert.equal(gaps(free).length, 0)
    placed(prop(free), before)
    if (g.two) {
      const switched = sync(transfer(rig, t, g))
      verify(switched)
      placed(prop(switched), before)
      assert.notEqual(switched.gear[0].side, g.side)
    }
  }
})

modelCase('物件的局部握点、骨骼偏移与变换不受父组、人物朝向、统一缩放或非均匀刀身缩放影响', () => {
  const t = get()
  rig.set(t.pose)
  const placeOf = (xyz, q, s) => new Matrix4().compose(v(xyz), angles(q), v([s, s, s]))
  const parent = placeOf([2, 0.3, -1], [23, 0, 18], 0.83)
  const actor = placeOf([0.3, 1.1, 3], [-35, 10, -8], 1.21)
  const s = space(rig.rig, actor, parent)
  const item = { ...prop(t), scale: [1.45, 1.17, 0.96] }
  const socket = measure(s, item, 'rightHand', [0.07, 0.32, -0.155])
  placed(follow(s, socket, item), item)
  const m = rig.point('rightHand')
  rig.set(twist(rig, t, 'chest', [0, 1, 0], 12).pose)
  assert.ok(m.distanceTo(rig.point('rightHand')) > 0.02)
  const next = follow(s, socket, item)
  close(report(s, socket, next).error)
})

modelCase('副手可沿柄滑动、转肘，固定时拖手移动整件。不可达时保留臂长并显示误差', () => {
  const t = get(),
    g = t.gear[0]
  rig.set(t.pose)
  const length = () =>
    rig.point('leftUpperArm').distanceTo(rig.point('leftLowerArm')) +
    rig.point('leftLowerArm').distanceTo(rig.point('leftHand'))
  const original = length()
  const moved = sync(
    dragJoint(
      rig,
      t,
      'leftHand',
      rig.point('leftHand').addScaledVector(up.clone().applyQuaternion(quat(prop(t).rotation)), -0.035),
    ),
  )
  close(moved.gear[0].link.targets[0].point[1], g.link.targets[0].point[1] - 0.035)
  verify(moved)
  rig.set(t.pose)
  const joint = rig.point('leftLowerArm')
  const elbow = sync(poleTurn(rig, t, g, 'left', 12))
  rig.set(elbow.pose)
  assert.ok(joint.distanceTo(rig.point('leftLowerArm')) > 0.03)
  verify(elbow)
  const fixed = lockItem(rig, t, g)
  const pinned = sync(dragJoint(rig, fixed, 'leftHand', rig.point('leftHand').add(new Vector3(0, 0.02, 0))))
  close(prop(pinned).position[1], prop(t).position[1] + 0.02)
  const unreachable = sync(place(fixed, fixed.gear[0], { ...prop(fixed), position: [3, 1, 1] }))
  assert.ok(gaps(unreachable).every((d) => d > 1))
  rig.set(unreachable.pose)
  close(length(), original)
  assert.throws(() => transfer(rig, unreachable, unreachable.gear[0]), /握稳/)
})

modelCase('全部道具可替换；新短柄自动改为单手；手上另拿新物件时不残留旧副手', () => {
  const t = get(),
    g = t.gear[0]
  for (const kind of itemKinds) {
    const next = sync(changeProp(rig, t, g, kind))
    verify(next)
    assert.equal(next.gear[0].kind, kind)
  }
  const chest = sync(attachKept(rig, t, g, 'chest', false))
  placed(prop(t), prop(chest))
  verify(chest)
  const shifted = sync(twist(rig, chest, 'chest', [0, 1, 0], 22))
  assert.ok(v(prop(t).position).distanceTo(v(prop(shifted).position)) > 0.01)
  const pair = sync(selectItem(rig, t, 'left', '圆盾'))
  assert.equal(pair.gear.length, 2)
  assert.equal(pair.gear[0].two, false)
  verify(pair)
  const solo = freeSupport(t, g)
  const again = sync(addSupport(rig, solo, solo.gear[0]))
  verify(again)
  const resized = sync(adjustItem(t, g, { width: 1.3, size: 1.05 }))
  verify(resized)
  const fixed = sync(stand(rig, t, g))
  verify(fixed)
  close(prop(fixed).position[1], 1.24)
})

modelCase('镜像保留跟随、固定和松开状态。换人体重校挂点。拒绝损坏的附件', () => {
  const t = get()
  for (const item of [t, lockItem(rig, t, t.gear[0]), releaseItem(rig, t, t.gear[0])]) {
    const mirrored = sync(
      tryPose(
        rig,
        item,
        { asset: rig.asset(item.pose), guide: item },
        { ...whole, mirror: true, framing: false },
      ),
    )
    verify(mirrored)
    assert.equal(item.gear[0].link.mode, mirrored.gear[0].link.mode)
    close(prop(item).position[0], -prop(mirrored).position[0])
    const next = syncGrip(rigs[male], retarget(rig, rigs[male], item), true)
    verify(next)
  }
  for (const corrupt of [
    (k) => (k.driver.bone = 'missing'),
    (k) => (k.driver.rotation = [0, 0, 0, 0]),
    (k) => (k.driver.point = ['', 0, 0]),
    (k) => (k.targets = [k.driver]),
    (k) => (k.targets = null),
    (k) => (k.actor_id = 'outside'),
    (k) => (k.mode = 'fixed'),
  ]) {
    const bad = structuredClone(t)
    corrupt(bad.gear[0].link)
    assert.ok(!validTake(bad))
  }
})

modelCase('同一人物和物件跨镜头交接。不同身型、空手和换道具不留下幽灵物件', () => {
  const a = get()
  const b = sync(transfer(rig, a, a.gear[0]))
  const c = lockItem(rig, b, b.gear[0])
  const d = releaseItem(rig, c, c.gear[0])
  const e = { ...get('draw'), light: { ...a.light, fill: 0.45 }, lens: { ...a.lens, mm: 28 } }
  const f = syncGrip(rigs[male], retarget(rig, rigs[male], e), true)
  const takes = [a, b, c, d, e, f, blankTake()]
  const plan = sequence(
    takes.map((t, i) => ({ ...look(t), id: String(i) })),
    rigs,
  )
  const scene = publish(plan)
  const propID = active(solve(scene).scene).id
  const modes = ['follow', 'follow', 'fixed', 'free']
  for (const [i, t] of takes.entries()) {
    const frame = 24 * i
    const m = scene.timeline.markers[i]
    assert.equal(m.frame, frame)
    const result = solve(scene, frame)
    const os = result.scene.objects
    close(result.scene.environment.ambient.intensity, t.light.fill)
    assert.equal(os.find((o) => o.id === m.camera_object_id).camera.focal_mm, t.lens.mm)
    assert.equal(os.filter((o) => o.visible && o.model).length, t.gear.length + 1)
    if (i < 4) {
      const k = atFrame(os.find((o) => o.id === propID).bone_links, frame)
      assert.equal(k.mode, modes[i])
      if (i < 2) assert.equal(k.driver.bone, i ? 'leftHand' : 'rightHand')
    }
    for (const stats of result.stats.values()) for (const r of stats.contacts) close(r.error)
  }
  const frozen = solve(scene, 24).scene
  const copied = publish(
    nativeLayout({
      frame: frozen,
      cam: frozen.objects.find((o) => o.id === scene.timeline.markers[1].camera_object_id),
      frameNumber: 24,
    }),
  )
  const clone = active(copied)
  assert.notEqual(clone.id, propID)
  assert.equal(clone.bone_links.length, 1)
  assert.equal(clone.bone_links[0].driver.bone, 'leftHand')
  assert.equal(clone.bone_links[0].frame, 0)
  assert.ok(copied.objects.some((o) => o.id === clone.bone_links[0].actor_id))
  assert.ok(!copied.objects.some((o) => o.animation))
})

modelCase('原生手动和助手复用同一条命令。中间一镜转腕、换手、松开和副手改动不覆盖相邻镜头', () => {
  const t = get()
  let scene = publish(
    sequence(
      [0, 1, 2].map((i) => ({ ...look(t), id: String(i) })),
      rigs,
    ),
  )
  const prop = active(solve(scene).scene)
  const id = prop.id
  const actor = prop.bone_links[0].actor_id
  const before = structuredClone(solve(scene, 0).scene)
  const args = { object_id: id, frame: 24, actor_id: actor }
  const run = (action) => {
    const shown = solve(scene, 24).scene
    const updates = bindingCommand(
      scene,
      shown.objects,
      24,
      shown.objects.find((o) => o.id === actor),
      active(shown, 24),
      action,
    )
    const res = gripAction({ source: scene, args: { ...args, ...action } })
    assert.deepEqual(res.operations[0].updates, updates)
    scene = applyOp({ title: '', scene }, res.operations[0]).scene
    for (const f of [0, 48]) {
      const out = solve(scene, f).scene
      placed(active(out, f).transform, active(before).transform)
      const actorPose = out.objects.find((o) => o.id === actor).pose
      const past = before.objects.find((o) => o.id === actor).pose
      for (const bone of Object.keys(past))
        close(
          quat(actorPose[bone].rotation ?? [0, 0, 0, 1]).angleTo(quat(past[bone].rotation ?? [0, 0, 0, 1])),
        )
    }
    return res.report
  }
  const initial = gripAction({ source: scene, args: { ...args, op: 'inspect' } })
  assert.equal(initial.operations.length, 0)
  const wrist = run({ op: 'turn', degrees: 15 })
  close(quat(wrist.resolved.rotation).angleTo(quat(prop.transform.rotation)), Math.PI / 12)
  const transfer = run({ op: 'transfer' })
  placed(transfer.resolved, wrist.resolved)
  assert.equal(transfer.active.driver.bone, 'leftHand')
  assert.equal(run({ op: 'dropSupport' }).contacts.length, 1)
  assert.equal(run({ op: 'fixed' }).active.mode, 'fixed')
  assert.throws(
    () => gripAction({ source: scene, args: { ...args, op: 'move', axis: 1, metres: 2 } }),
    /还差/,
  )
  assert.equal(run({ op: 'release' }).active.mode, 'free')
  assert.equal(
    run({ op: 'attach', bone: 'hips', point: [0, 0.1, 0], snap: false }).active.driver.bone,
    'hips',
  )
  assert.equal(
    run({ op: 'attach', bone: 'rightHand', point: [0, 0.28, 0], snap: true }).active.driver.bone,
    'rightHand',
  )
})

modelCase('单独复制不争用手，整组复制重映射，删除人物后道具仍在，直接移动道具补偿偏移', () => {
  const t = get()
  const raw = publish(studioObjects(t, rig))
  const shown = solve(raw).scene
  const o = active(shown)
  const actor = o.bone_links[0].actor_id
  const alone = duplicate(raw.objects, [o.id], undefined, shown.objects)
  assert.equal(alone[0].bone_links, undefined)
  placed(alone[0].transform, o.transform)
  const both = duplicate(raw.objects, [o.id, actor])
  const copy = both.find((a) => a.bone_links)
  assert.equal(copy.bone_links[0].actor_id, both.find((a) => !a.bone_links).id)
  assert.notEqual(copy.bone_links[0].actor_id, actor)
  const position = {
    ...o.transform,
    position: v(o.transform.position)
      .add(new Vector3(0.01, 0, 0))
      .toArray(),
  }
  const ops = routeLinks(raw, shown, 0, [
    { op: 'update_objects', updates: [{ object_id: o.id, transform: position }] },
  ])
  const moved = applyOps({ scene: raw, title: '' }, ops).scene
  placed(active(solve(moved).scene).transform, position)
  const deleted = applyOps(
    { scene: raw, title: '' },
    routeLinks(raw, shown, 0, [{ op: 'remove_objects', object_ids: [actor] }]),
  ).scene
  assert.ok(!deleted.objects.some((obj) => obj.id === actor))
  assert.equal(deleted.objects.find((obj) => obj.id === o.id).bone_links[0].mode, 'free')
  placed(active(solve(deleted).scene).transform, o.transform)
})

modelCase('多镜头可单独派生同姿态灯光，编辑后的原场景不被修改', () => {
  const t = get()
  const turn = sync(transfer(rig, t, t.gear[0]))
  const source = publish(
    sequence(
      [t, turn].map((q, i) => ({ ...look(q), id: String(i) })),
      rigs,
    ),
  )
  const kept = structuredClone(source)
  const design = {
    name: '逆光',
    marker: source.timeline.markers[1].id,
    light: { sky: '#191a22', ambient: 0.12, ev: 0, lamps: [] },
  }
  const lit = directWithGrips({ design, source, target: { objects: [] } })
  assert.deepEqual(source, kept)
  const os = lit.operations[0].objects
  assert.equal(os.filter((o) => o.camera).length, 1)
  assert.ok(!os.some((o) => o.animation))
  const item = os.find((o) => o.bone_links?.length)
  assert.equal(item.bone_links[0].driver.bone, 'leftHand')
  assert.equal(item.bone_links[0].frame, 0)
  placed(item.transform, active(solve(source, 24).scene, 24).transform)
})

modelCase('浏览器开启求解器时，预读下一镜不能把工作骨架摆到未来。带实时预览和旋腕后换手仍然贴合', () => {
  provideBindings({ evaluate: (s, f) => evaluateLinks(s, f).scene })
  const t = get(),
    switched = sync(transfer(rig, t, t.gear[0]))
  const held = lockItem(rig, switched, switched.gear[0])
  const pinned = sync(
    place(held, held.gear[0], {
      ...prop(held),
      position: v(prop(held).position)
        .add(new Vector3(0, 0.1, 0))
        .toArray(),
    }),
  )
  const d = sequence(
    [t, switched, pinned].map((take, id) => ({ ...look(take), id: String(id) })),
    rigs,
  )
  let source = publish(d)
  const first = evaluateAt(source, 0)
  const prop0 = active(first)
  const actorID = prop0.bone_links[0].actor_id
  const live = posePreview(first, { objectID: actorID, pose: twist(rig, t, 'rightHand', [0, 1, 0], 15).pose })
  assert.ok(quat(active(live).transform.rotation).angleTo(quat(prop0.transform.rotation)) > 0.22)
  for (const action of [{ op: 'turn', degrees: -15 }, { op: 'transfer' }]) {
    const shown = evaluateAt(source, 24)
    const prop = active(shown, 24)
    const updates = bindingCommand(
      source,
      shown.objects,
      24,
      shown.objects.find((o) => o.id === actorID),
      prop,
      action,
    )
    source = applyOp({ scene: source, title: '' }, { op: 'update_objects', updates }).scene
  }
  const newShot = evaluateAt(source, 24)
  assert.equal(atFrame(active(newShot, 24).bone_links, 24).driver.bone, 'rightHand')
  const saved = active(evaluateAt(source, 48), 48)
  assert.equal(atFrame(saved.bone_links, 48).mode, 'fixed')
  placed(saved.transform, active(publish(d), 48).bone_links[2].placement)
})

modelCase('自建模型沿本地 X、Z 和负轴标记握柄，转面时非原点的握点保持不动', () => {
  const t = get()
  const raw = publish(studioObjects(t, rig))
  const item = active(raw)
  const actor = raw.objects.find((o) => o.id === item.bone_links[0].actor_id)
  const point = [0.07, 0.28, -0.12]
  for (const gripAxis of ['x', 'y', 'z', '-x', '-y', '-z']) {
    const run = (scene, action) => {
      const view = solve(scene).scene
      const objects = view.objects
      const updates = bindingCommand(
        scene,
        objects,
        0,
        objects.find((o) => o.id === actor.id),
        active(view),
        action,
      )
      return applyOp({ scene, title: '' }, { op: 'update_objects', updates }).scene
    }
    const bound = run(raw, { op: 'attach', bone: 'rightHand', point, snap: true, gripAxis })
    const b = solve(bound)
    const attached = active(b.scene)
    const palm = b.stats.get(item.id).contacts[0]
    close(palm.palmGap)
    rig.set(b.scene.objects.find((o) => o.id === actor.id).pose)
    close(v(palmPoint(space(rig.rig), 'rightHand', attached.transform)).distanceTo(v(point)))
    assert.equal(attached.bone_links[0].driver.grip_axis, gripAxis)
    const after = solve(run(run(bound, { op: 'fixed' }), { op: 'roll', degrees: 20 }))
    const rolled = active(after.scene)
    close(palm.socket.distanceTo(after.stats.get(item.id).contacts[0].socket))
    close(
      shaft(gripAxis)
        .applyQuaternion(quat(attached.transform.rotation))
        .distanceTo(shaft(gripAxis).applyQuaternion(quat(rolled.transform.rotation))),
    )
  }
  const s = space(rig.rig, new Matrix4().identity(), new Matrix4().makeScale(1, 2, 1))
  assert.ok(needsUniformScale(s))
  const kept = measure(s, item.transform, 'rightHand', point)
  placed(follow(s, kept, item.transform), item.transform)
})

modelCase('位置接触保留当前指形。替换素体时更新掌心与持握姿态的局部偏移', () => {
  const t = get()
  const source = publish(studioObjects(t, rig))
  const { scene } = solve(source)
  const prop = active(scene)
  const actor = scene.objects.find((o) => o.id === prop.bone_links[0].actor_id)
  const updates = bindingCommand(source, scene.objects, 0, actor, prop, {
    op: 'contact',
    bone: 'rightHand',
    point: prop.bone_links[0].driver.point,
    positionOnly: true,
  })
  const adjusted = applyOp({ scene: source, title: '' }, { op: 'update_objects', updates }).scene
  const live = solve(adjusted).scene
  assert.ok(active(live).bone_links[0].targets[0].position_only)
  assert.deepEqual(
    live.objects.find((o) => o.id === actor.id).pose.rightIndexProximal,
    actor.pose.rightIndexProximal,
  )
  const ops = routeLinks(source, scene, 0, [
    { op: 'set_instance_model', object_id: actor.id, scope: 'this', model: { builtin: male } },
  ])
  assert.equal(ops.length, 2)
  const slot = ops[1].updates[0].bone_links[0].driver
  assert.equal(slot.bone, 'rightHand')
  assert.notDeepEqual(slot.position, prop.bone_links[0].driver.position)
  const swapped = applyOps({ scene: source, title: '' }, ops).scene
  for (const r of solve(swapped).stats.get(prop.id).contacts) close(r.error)
})

modelCase('两镜起初完全相同，原生时间线只改第二镜的肩和手，不应污染第一镜', () => {
  const t = get()
  const source = publish(
    sequence(
      [0, 1].map((i) => ({ ...look(t), id: String(i) })),
      rigs,
    ),
  )
  const actor = source.objects.find((o) => o.model?.builtin === female)
  const before = solve(source).scene
  const patch = ['chest', 'rightHand', 'rightUpperArm'].map((bone) => {
    const path = 'pose.' + bone + '.rotation'
    assert.deepEqual(
      actor.animation[path].keys.map((k) => k.frame),
      [0, 24],
    )
    return { path, frame: 24, value: angles([3, 2, 5]).toArray(), interp: 'constant' }
  })
  const changed = applyOp(
    { scene: source, title: '' },
    { op: 'update_objects', updates: [{ object_id: actor.id, animation: { set: patch } }] },
  ).scene
  placed(active(solve(changed, 0).scene, 0).transform, active(before).transform)
  assert.ok(
    quat(active(solve(changed, 24).scene, 24).transform.rotation).angleTo(
      quat(active(before).transform.rotation),
    ) > 0.01,
  )
})

modelCase('原生场景同时框选人物和武器拖动，平移与旋转各应用一次', () => {
  const raw = publish(studioObjects(get(), rig))
  const view = solve(raw).scene
  const tool = active(view)
  const actor = view.objects.find((o) => o.id === tool.bone_links[0].actor_id)
  const rotation = angles([25, 0, -3])
  const move = (o) => ({
    ...o.transform,
    position: v(o.transform.position)
      .applyQuaternion(rotation)
      .add(new Vector3(1, 0, -0.2))
      .toArray(),
    rotation: rotation.clone().multiply(quat(o.transform.rotation)).toArray(),
  })
  const op = {
    op: 'update_objects',
    updates: [tool, actor].map((o) => ({ object_id: o.id, transform: move(o) })),
  }
  const translated = applyOps({ scene: raw, title: '' }, routeLinks(raw, view, 0, [op])).scene
  const result = solve(translated)
  placed(active(result.scene).transform, move(tool))
  for (const r of result.stats.get(tool.id).contacts) close(r.error)
})
