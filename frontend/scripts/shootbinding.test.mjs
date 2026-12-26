import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { Matrix4, Vector3 } from 'three'
import { skeleton } from './direct-frame.mjs'
import { directWithGrips, gripAction } from './scene-grip.mjs'
import { duplicate } from '../src/creative-scene/editing.ts'
import { parentToActive } from '../src/creative-scene/grouping.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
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
import { relationsAt, relationEdges, relationCycle } from '../src/creative-scene/rig/relations.ts'
import { bindingCommand } from '../src/shootbinding/actions.ts'
import { registerRig, evaluateLinks, routeLinks } from '../src/shootbinding/native.ts'

const local = existsSync(new URL('../../var/v9/builtin/catalog.json', import.meta.url))
if (!local && process.env.SHOOT_REQUIRE_MODELS === '1')
  throw Error('缺少 var/v9/builtin/catalog.json，无法验证绑定')
if (!local) console.warn('绑定验证不完整，缺少本地模型。请执行 V13 专项验证。')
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

test('大纲按当前帧展示骨骼父级，IK 和普通父级互相独立，文档层级不变', () => {
  const bone = { bone: 'leftHand' }
  const driver = { bone: 'rightHand' }
  const objects = [
    { id: 'rig' },
    { id: 'group' },
    {
      id: 'blade',
      parent_id: null,
      bone_links: [
        { frame: 0, mode: 'follow', actor_id: 'rig', driver, targets: [bone] },
        { frame: 24, mode: 'fixed', actor_id: 'rig', targets: [driver, bone] },
        { frame: 48, mode: 'free' },
      ],
    },
    { id: 'light', parent_id: 'group', bone_links: [{ frame: 0, mode: 'parent', actor_id: 'rig', driver }] },
  ]
  const initial = structuredClone(objects)
  const first = relationsAt(objects, 0)
  assert.deepEqual(
    first.outline.map((o) => o.parent_id),
    [undefined, undefined, 'rig', 'group'],
  )
  assert.equal(first.byActor.get('rig').length, 2)
  assert.deepEqual(relationEdges(first, 'rig', 'leftHand'), [
    { child: 'blade', parent: 'rig', bone: 'leftHand', ik: true },
  ])
  assert.equal(relationEdges(first, 'light').length, 2)
  assert.equal(relationEdges(first, 'rig', 'rightHand').filter((x) => !x.ik).length, 2)
  const fixed = relationsAt(objects, 24)
  assert.equal(fixed.outline[2].parent_id, null)
  assert.ok(relationEdges(fixed, 'blade').every((e) => e.ik))
  assert.equal(relationEdges(relationsAt(objects, 55), 'blade').length, 0)
  assert.ok(relationCycle(objects, 'group', 'light'))
  assert.ok(relationCycle([{ id: 'base' }, { id: 'rig', parent_id: 'base' }], 'base', 'rig'))
  assert.deepEqual(objects, initial)
})

modelCase('普通骨骼父级不抢占握持或强改手型，跟随手部并保留相邻分镜和既有动画', () => {
  const t = get()
  const initial = publish(
    sequence(
      [0, 1, 2].map((i) => ({ ...look(t), id: String(i) })),
      rigs,
    ),
  )
  const before = solve(initial, 24).scene
  const actor = before.objects.find((o) => o.model?.builtin === female)
  const camera = before.objects.find((o) => o.id === initial.timeline.markers[1].camera_object_id)
  const light = before.objects.find((o) => o.light)
  assert.ok(camera && light)
  const blade = active(before, 24)
  const lookup = (s, id, frame = 24) => solve(s, frame).scene.objects.find((o) => o.id === id)
  const run = (scene, id, action) => {
    const shown = solve(scene, 24).scene.objects
    const updates = bindingCommand(
      scene,
      shown,
      24,
      shown.find((o) => o.id === actor.id),
      shown.find((o) => o.id === id),
      action,
    )
    assert.equal(updates.length, 1)
    assert.equal(updates[0].object_id, id)
    return applyOp({ scene, title: '' }, { op: 'update_objects', updates }).scene
  }
  const binding = { op: 'parent', bone: 'rightHand', point: [0, 0, 0], snap: false }
  const held = run(initial, camera.id, binding)
  const pair = run(held, light.id, { ...binding, bone: 'leftHand' })
  placed(lookup(pair, camera.id).transform, camera.transform)
  placed(lookup(pair, light.id).transform, light.transform)
  for (const f of [0, 24, 48]) {
    assert.deepEqual(lookup(pair, actor.id, f).pose, lookup(initial, actor.id, f).pose)
    placed(lookup(pair, blade.id, f).transform, lookup(initial, blade.id, f).transform)
  }
  const track = lookup(pair, camera.id).bone_links
  assert.deepEqual(
    track.map((k) => k.mode),
    ['parent', 'free'],
  )
  assert.equal(track[1].placement, undefined)
  const moved = gripAction({
    source: pair,
    args: { object_id: blade.id, op: 'turn', degrees: 15, frame: 24 },
  })
  const rotated = applyOps({ scene: pair, title: '' }, moved.operations).scene
  assert.ok(
    quat(lookup(rotated, camera.id).transform.rotation).angleTo(quat(camera.transform.rotation)) > 0.05,
  )
  const offset = run(rotated, camera.id, {
    op: 'offset',
    position: [0.1, 0, 0],
    rotation: track[0].driver.rotation,
  })
  const child = lookup(offset, camera.id)
  const freed = run(offset, camera.id, { op: 'release' })
  placed(lookup(freed, camera.id).transform, child.transform)
  placed(lookup(freed, camera.id, 48).transform, lookup(initial, camera.id, 48).transform)
  assert.throws(() => run(pair, camera.id, { op: 'transfer' }), /摄像机/)
  const next = {
    ...child.transform,
    position: v(child.transform.position)
      .add(new Vector3(0.2, 0, 0))
      .toArray(),
  }
  const shift = routeLinks(offset, solve(offset, 24).scene, 24, [
    { op: 'update_objects', updates: [{ object_id: camera.id, transform: next }] },
  ])
  const translated = applyOps({ scene: offset, title: '' }, shift).scene
  placed(lookup(translated, camera.id).transform, next)
  assert.equal(lookup(translated, camera.id).bone_links[0].mode, 'parent')
})

modelCase('固定和解除时的局部变换随父级重算，改挂和撤销前后世界位置、旋转、缩放不变', () => {
  const t = get()
  const raw = publish(studioObjects(t, rig))
  const tool = active(solve(raw).scene)
  const id = tool.id
  const initial = raw.objects.find((o) => o.id === id)
  const lock = {
    mode: 'fixed',
    frame: 0,
    actor_id: initial.bone_links[0].actor_id,
    placement: tool.transform,
    targets: contactsForTest(initial),
  }
  function contactsForTest(o) {
    const k = o.bone_links[0]
    return [k.driver, ...k.targets]
  }
  initial.bone_links = [
    lock,
    { mode: 'free', frame: 24, placement: { ...tool.transform, position: [1, 2, 3] } },
  ]
  const group = {
    id: 'new',
    kind: 'group',
    order: 50,
    visible: true,
    locked: false,
    transform: { position: [4, 1, -3], rotation: angles([0, 25, 0]).toArray(), scale: [2, 2, 2] },
  }
  raw.objects.push(group)
  const displayed = solve(raw, 0).scene.objects
  const command = parentToActive(displayed, { active: group.id, selected: [id, group.id] })
  const moved = applyOp({ scene: raw, title: '' }, command.op)
  const restored = applyOp(moved, command.inverse)
  for (const frame of [0, 24]) {
    const world = (doc) => worldOf(solve(doc, frame).scene.objects)(id).elements
    for (const doc of [moved.scene, restored.scene]) world(doc).forEach((val, i) => close(val, world(raw)[i]))
  }
  assert.deepEqual(restored.scene.objects.find((o) => o.id === id).bone_links, initial.bone_links)
})

modelCase('修改现有握点保留副手，拒绝把人物挂到其驱动的物件下', () => {
  const raw = publish(studioObjects(get(), rig))
  const shown = solve(raw).scene
  const obj = active(shown)
  const k = obj.bone_links[0]
  const actor = shown.objects.find((o) => o.id === k.actor_id)
  const updates = bindingCommand(raw, shown.objects, 0, actor, obj, {
    op: 'attach',
    bone: k.driver.bone,
    point: k.driver.point.map((v, i) => (i === 1 ? v + 0.01 : v)),
    snap: false,
  })
  const result = applyOp({ title: '', scene: raw }, { op: 'update_objects', updates })
  const edited = active(solve(result.scene).scene)
  placed(edited.transform, obj.transform)
  assert.deepEqual(edited.bone_links[0].targets, k.targets)
  const cycle = parentToActive(shown.objects, { active: obj.id, selected: [actor.id, obj.id] })
  assert.match(cycle.error, /骨架/)
})

import { routeEdit } from '../src/creative-scene/timeline/keys.ts'
import { resolveFrame } from './scene-grip.mjs'

modelCase('换镜隔离 · 主光、相机和剑拖动只影响当前镜，删除骨架逐镜固定', () => {
  const t = get()
  const turns = [t, sync(twist(rig, t, 'chest', [0, 1, 0], 18)), sync(twist(rig, t, 'chest', [0, 1, 0], -12))]
  const raw = publish(
    sequence(
      turns.map((p, i) => ({ ...look(p), id: String(i) })),
      rigs,
    ),
  )
  const actor = raw.objects.find((o) => o.model?.builtin === female)
  const prop = raw.objects.find((o) => o.bone_links?.length)
  const at = (scene, id, f) => solve(scene, f).scene.objects.find((o) => o.id === id)
  const read = (scene, id, f) => at(scene, id, f).transform
  const frames = [0, 24, 48]
  for (const item of [raw.objects.find((o) => o.light), raw.objects.find((o) => o.camera), prop]) {
    let scene = raw
    if (item !== prop) {
      const objects = solve(raw, 24).scene.objects
      const changes = bindingCommand(raw, objects, 24, at(raw, actor.id, 24), at(raw, item.id, 24), {
        op: 'parent',
        bone: 'head',
        point: [0, 0, 0],
        snap: false,
      })
      scene = applyOps({ scene, title: '' }, [{ op: 'update_objects', updates: changes }]).scene
    }
    const target = structuredClone(read(scene, item.id, 24))
    target.position[0] += 1
    const ops = routeLinks(scene, solve(scene, 24).scene, 24, [
      { op: 'update_objects', updates: [{ object_id: item.id, transform: target }] },
    ])
    for (const autoKey of [true, false]) {
      const change = routeEdit(scene, ops, { frame: 24, autoKey, unkeyed: {}, baseline: {} })
      const next = applyOps({ scene, title: '' }, change.ops).scene
      const reopened = JSON.parse(JSON.stringify(next))
      for (const f of frames) {
        placed(read(reopened, item.id, f), f === 24 ? target : read(scene, item.id, f))
      }
      assert.deepEqual(change.unkeyed, {})
    }
  }
  const deleted = routeLinks(raw, solve(raw, 24).scene, 24, [
    { op: 'remove_objects', object_ids: [actor.id] },
  ])
  const removed = applyOps({ scene: raw, title: '' }, deleted).scene
  for (const f of frames) placed(read(removed, prop.id, f), read(raw, prop.id, f))
  const offline = resolveFrame({ source: raw, resolve_frame: 24 })
  placed(offline.solved.find((o) => o.id === prop.id).transform, read(raw, prop.id, 24))
})

modelCase('生成握持和换手校验实际掌距，拒绝 51.6 / 117.0 mm 悬空，保留普通跟随', () => {
  const design = {
    name: '挥剑',
    place: 'hall',
    body: {
      model: 'female',
      name: '测试',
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
      name: '木剑',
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
  }
  const result = directWithGrips({ design })
  const source = {
    objects: result.operations[0].objects,
    timeline: result.operations[1].timeline,
    environment: {},
  }
  const blade = source.objects.find((o) => o.bone_links)
  const args = { object_id: blade.id, frame: 0 }
  const run = (op) => gripAction({ source, args: { ...args, op } })
  assert.ok(run('transfer').report.contacts.every((c) => c.within_3mm))
  for (const x of [-0.3, -0.4]) {
    const bad = structuredClone(design)
    bad.sword.grip[0] = x
    assert.throws(() => directWithGrips({ design: bad }), /不可达/)
  }
  blade.bone_links[0].targets[0].position[0] += 0.12
  assert.ok(run('inspect').report.contacts.some((c) => !c.within_3mm))
  assert.throws(() => run('transfer'), /副手尚未贴合/)
})

modelCase('通用委托 · 双人空手、只有握柄、展馆空镜、实景和不同棚体', () => {
  const camera = { at: [0, 1.4, 1.8], to: [0, 1.33, 0], mm: 29, aspect: '3:2' }
  const a = { name: '青', at: [-0.32, 0, 0], model: 'female', pose_id: 'pose_cosplay_laugh@1' }
  const b = {
    name: '雨',
    at: [0.32, 0, 0.08],
    model: 'male',
    pose_id: 'look_back@1',
    yaw: 20,
    joints: { chest: { yaw: -5 } },
  }
  const run = (d) =>
    directWithGrips({ design: { name: '等一等', place: 'glass', camera, actors: [a, b], ...d } })
  const pair = run({ limits: { props: 'none', retreat_m: 2 } })
  const objects = pair.operations[0].objects
  assert.equal(objects.filter((o) => o.model).length, 2)
  assert.equal(objects.filter((o) => o.bone_links).length, 0)
  assert.equal(pair.report.actors.length, 2)
  assert.deepEqual(pair.report.warnings, [])
  assert.ok(run({ limits: { retreat_m: 1 } }).report.warnings.length > 0)
  assert.throws(
    () => run({ actors: [{ ...a, prop: { kind: '大剑', hand: 'right' } }], limits: { props: 'grip' } }),
    /握柄/,
  )
  const handle = run({
    actors: [{ ...a, pose_id: 'pose_cosplay_guard@1', prop: { kind: '握柄', hand: 'right', two: true } }],
    limits: { props: 'grip' },
  })
  for (const pose_id of ['pose_cosplay_laugh@1', 'look_back@1', 'walk_stride@1']) {
    assert.throws(
      () =>
        run({
          actors: [{ ...a, pose_id, prop: { kind: '握柄', hand: 'right', two: true } }],
          limits: { props: 'grip' },
        }),
      /超出可握范围/,
    )
  }
  const grip = handle.operations[0].objects.filter((o) => o.bone_links)
  assert.equal(grip.length, 1)
  assert.equal(grip[0].model.builtin, 'cosplay_grip@1')
  assert.equal(grip[0].bone_links[0].targets.length, 1)
  const inspect = gripAction({
    source: {
      objects: handle.operations[0].objects,
      environment: {},
      timeline: handle.operations[1].timeline,
    },
    args: { frame: 0, object_id: grip[0].id, op: 'inspect' },
  })
  assert.ok(inspect.report.contacts.every((r) => r.within_3mm))
  assert.ok(!run({ actors: [] }).operations[0].objects.some((o) => o.model))
  const blocks = [{ name: '石阶', at: [0, 0, -2], size: [3, 0.35, 0.6] }]
  const site = run({ place: 'custom', blocks, actors: [a] })
  assert.ok(site.operations[0].objects.some((o) => o.name === '石阶'))
  for (const [place, size] of Object.entries({
    studio_small: [4, 4, 4],
    studio_medium: [6, 5, 4],
    studio_large: [8, 6, 5],
  })) {
    const studio = run({ place, actors: [] })
    assert.deepEqual(studio.report.studio_m, size)
    assert.equal(studio.operations[0].objects.filter((o) => o.name.startsWith('弧面')).length, 12)
  }
  assert.throws(() => run({ actors: [], light: { lamps: [{}] }, limits: { lights: 0 } }), /灯数超出/)
})

modelCase('孤立的末帧键不会把 24 帧的转腕反向外推给前镜', () => {
  const take = get()
  const scene = publish(
    sequence(
      [0, 1, 2].map((i) => ({ ...look(take), id: String(i) })),
      rigs,
    ),
  )
  const actor = scene.objects.find((o) => o.model?.builtin === female),
    blade = scene.objects.find((o) => o.bone_links)
  const channel = actor.animation['pose.rightHand.rotation']
  channel.keys = channel.keys.slice(-1)
  assert.equal(channel.keys[0].frame, 48)
  const handQ = (s, f) =>
    quat(evaluateAt(s, f).objects.find((o) => o.id === actor.id).pose.rightHand.rotation)
  const turn = gripAction({
    source: scene,
    args: { frame: 24, op: 'turn', degrees: 15, object_id: blade.id },
  })
  const after = applyOps({ scene, title: '' }, turn.operations).scene
  assert.deepEqual(
    [0, 24, 48].map((f) => Math.round((handQ(scene, f).angleTo(handQ(after, f)) * 180) / Math.PI)),
    [0, 15, 0],
  )
})
