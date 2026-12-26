// A small transform hierarchy runs even on machines without the GLB pack.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Object3D, Matrix4 } from 'three'
import { atFrame, insertLink, space, measure, follow } from '../src/creative-scene/rig/attachments.ts'
import { relationsAt, relationCycle } from '../src/creative-scene/rig/relations.ts'
import { appendShot, editStrip } from '../src/shootbinding/sequence.ts'
import { projected } from '../src/creative-canvas/editor/outbox.ts'

test('新建拍摄策划需要服务端分配文档，不能只用本地投影确认', () => {
  for (const type_key of ['photo.shoot_plan', 'core.scene', 'core.layered_image'])
    assert.equal(
      projected({ nodes: [] }, {
        kind: 'actions',
        actions: [{ type: 'add_node', node_id: 'cwnode_doc', type_key, x: 0, y: 0 }],
      }),
      false,
      type_key,
    )
})

test('小骨架 · 更换父级空间和移动手腕均不改变保持偏移的语义', () => {
  const root = new Object3D(),
    hand = new Object3D()
  root.add(hand)
  hand.position.set(0.1, 1, 0.2)
  const s = space(
    { instance: { root }, mapping: { rightHand: hand } },
    new Matrix4().makeTranslation(4, 0, 0),
    new Matrix4().makeTranslation(1, 0, 0),
  )
  const t = { position: [3, 1, 2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }
  const socket = measure(s, t, 'rightHand', [0, 0.1, 0])
  hand.position.x += 1
  const placed = follow(s, socket, t)
  assert.deepEqual(placed.position, [4, 1, 2])
  assert.equal(t.position[0], 3)
})
test('关系仅在本段生效，脱离后不再占用，不构造父级环', () => {
  const actor = { id: 'a' },
    prop = {
      id: 'p',
      bone_links: insertLink([{ frame: 48, mode: 'free' }], {
        frame: 24,
        mode: 'parent',
        actor_id: 'a',
        driver: { bone: 'head' },
      }),
    }
  assert.deepEqual(
    [0, 24, 48].map((f) => atFrame(prop.bone_links, f)?.mode),
    [undefined, 'parent', 'free'],
  )
  assert.deepEqual(
    [0, 24, 48].map((f) => relationsAt([actor, prop], f).byChild.has('p')),
    [false, true, false],
  )
  assert.ok(relationCycle([actor, prop], 'a', 'p'))
})
test('调序只调整分镜身份，保留原取景和来源', () => {
  const take = { body: 'body_female@1', pose: {}, lens: { mm: 45 } }
  const a = appendShot({ name: '基线', take, original: take }, 'a')
  const b = appendShot({ ...a, focusShot: 'a' }, 'b')
  assert.deepEqual(
    editStrip(b, 'earlier').shots.map((s) => s.id),
    ['b', 'a'],
  )
  assert.equal(b.shots[0], a.shots[0])
})

import { applyPreviews, mergePlan, replaceEdition, sameEdition } from '../src/shootdemo/editions.ts'

const one = {
  id: 'm1',
  name: '第一镜',
  scene: 'a',
  marker: 'f',
  adopted: '2',
  cue: '原口令',
  still: '',
  done: false,
}
const base = { shots: [one], order: ['m1'], story: '原稿' }
test('试姿复制只改变新镜，原片和还原基线保留', () => {
  const shot = { id: 'kept', name: '迎锋', take: { mm: 45 }, original: { mm: 45 } }
  const candidate = { name: '破阵', take: { mm: 37 }, original: { mm: 37 } }
  const current = { shots: [shot], focusShot: 'kept' }
  const result = appendShot(current, 'copy', candidate)
  assert.deepEqual(
    result.shots.map((x) => x.take.mm),
    [45, 37],
  )
  assert.equal(result.shots[0], shot)
  assert.equal(result.shots[1].original, candidate.original)
  assert.equal(editStrip(current, 'later').shots[0], shot)
})
test('迟到预览只补同一镜同一来源；同镜换版、删除、锁定不写', () => {
  const updates = [{ base: one, patch: { clay: 'preview' } }]
  const late = { ...base, story: '新稿', shots: [{ ...one, done: true, cue: '新口令' }] }
  const expected = { ...late, shots: [{ ...late.shots[0], clay: 'preview', lit: '', facts: undefined }] }
  assert.deepEqual(applyPreviews(late, updates), expected)
  const merged = mergePlan(base, applyPreviews(base, updates), late)
  assert.equal(merged.shots[0].cue, '新口令')
  assert.equal(merged.shots[0].done, true)
  assert.equal(merged.story, '新稿')
  for (const shots of [
    [],
    [{ ...one, protected: true }],
    [{ ...one, adopted: '3' }],
    [{ ...one, scene: 'b' }],
    [{ ...one, still: 'other' }],
  ]) {
    assert.throws(() => applyPreviews({ ...base, shots }, updates))
    assert.throws(() => mergePlan(base, applyPreviews(base, updates), { ...base, shots }))
  }
})
test('图片、固定结构、成图、取回图片共享同一镜号与执行信息', () => {
  const original = {
    ...one,
    scene: '',
    marker: '',
    adopted: '',
    still: 'upload',
    done: true,
    extra: true,
    framing: '给耳朵留白',
  }
  const preview = { ...one, clay: 'structure' }
  const render = { ...preview, lit: 'lighting', still: 'render' }
  let doc = { ...base, shots: [original] }
  for (const edition of [preview, render, preview, original]) {
    doc = replaceEdition(doc, doc.shots[0], edition)
    assert.equal(doc.shots.length, 1)
    assert.equal(doc.shots[0].id, one.id)
    assert.equal(doc.shots[0].done, true)
    assert.equal(doc.shots[0].framing, original.framing)
    assert.ok(sameEdition(doc.shots[0], edition))
  }
})

import {
  buildDopeTree,
  adjacentKeyFrame,
  keyID,
  moveKeys,
  deleteSelectedKeys,
  duplicateKeys,
} from '../src/creative-scene/timeline/dopeSheet.ts'
import { routeEdit } from '../src/creative-scene/timeline/keys.ts'
import { applyOps } from '../src/creative-scene/state/apply.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { bindingProblem } from '../src/creative-scene/rig/attachmentRuntime.ts'
const transform = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }
const channelScene = {
  objects: [{ id: 's', kind: 'light', name: '主光', light: { type: 'point', intensity: 5 }, transform }],
  timeline: { markers: [0, 24, 48].map((frame) => ({ frame, id: 'mark' + frame })) },
  environment: {},
  render: {},
}
test('摄影表的关系键可定位、移动、复制、删除，通道读取不冒充已求解', () => {
  const s = structuredClone(channelScene),
    o = s.objects[0]
  const start = { frame: 0, mode: 'parent', actor_id: 'p', driver: { bone: 'rightHand' } }
  o.bone_links = [start, { ...start, frame: 24, driver: { bone: 'leftHand' } }]
  const tree = buildDopeTree(s, {}, {}, { selectedOnly: true, selected: ['s'] })
  assert.deepEqual(tree.summaryFrames, [0, 24])
  assert.match(tree.groups[0].children[0].label, /关系/)
  assert.equal(adjacentKeyFrame(s, 0, 1), 24)
  assert.match(bindingProblem(evaluateAt(s, 0)), /未加载/)
  const selection = [keyID('s', 'bone_links', 24)]
  for (const [r, expected] of [
    [moveKeys(s, selection, -12), [0, 12]],
    [duplicateKeys(s, selection, 12), [0, 24, 36]],
    [deleteSelectedKeys(s, selection), [0]],
  ]) {
    const obj = applyOps({ scene: s, title: '' }, r.ops).scene.objects[0]
    assert.deepEqual(
      obj.bone_links.map((k) => k.frame),
      expected,
    )
    assert.ok(!obj.animation)
    if (expected.length > 1) assert.equal(obj.bone_links.at(-1).driver.bone, 'leftHand')
  }
})
test('分镜范围隔离基础位置与灯光通道，普通场景模式不改变历史编辑规则', () => {
  const raw = channelScene,
    edit = {
      op: 'update_objects',
      updates: [
        { object_id: 's', transform: { ...transform, position: [1, 2, 3] }, light: { intensity: 21 } },
      ],
    }
  for (const [scope, expected] of [
    ['shot', [5, 21, 5]],
    ['interval', [5, 21, 21]],
    ['scene', [21, 21, 21]],
  ]) {
    const ops = routeEdit(raw, [edit], { frame: 24, autoKey: false, scope, unkeyed: {}, baseline: {} }).ops
    const updated = applyOps({ scene: raw, title: '' }, ops).scene
    const values = [0, 24, 48].map((f) => evaluateAt(updated, f).objects[0])
    assert.deepEqual(
      values.map((o) => o.light.intensity),
      expected,
    )
    assert.deepEqual(
      values.map((o) => o.transform.position[0]),
      expected.map((n) => (n === 5 ? 0 : 1)),
    )
  }
})

import { readFacts, describeLamp, strengthLabel, cameraLabel, factsMatch } from '../src/shootdemo/facts.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'

test('按帧提取机位与灯光，隐藏祖先、改名、父级缩放和物理单位', () => {
  const object = (id, p, extra = {}) => ({
    id,
    name: id,
    kind: 'group',
    visible: true,
    transform: { ...transform, position: p },
    ...extra,
  })
  const camera = object('camera', [0, 0.326, 1.5], {
    kind: 'camera',
    parent_id: 'scaled',
    camera: { aspect: '4:5', focal_mm: 45 },
  })
  const box = object('scaled', [0, 0, 0], { transform: { ...transform, scale: [2, 2, 2] } })
  const key = object('预演主光', [1, 2, 3], {
    kind: 'light',
    parent_id: 'scaled',
    light: { type: 'area', width: 0.3, height: 0.4, intensity: 12 },
    animation: {
      'transform.position': {
        keys: [
          { frame: 0, value: [1, 2, 3] },
          { frame: 24, value: [-1, 1.5, -2] },
        ],
      },
    },
  })
  const hidden = object('hidden', [0, 0, 0], { visible: false })
  const scene = {
    ...channelScene,
    objects: [
      camera,
      box,
      key,
      hidden,
      object('off', [0, 1, 1], { kind: 'light', parent_id: 'hidden', light: { type: 'area' } }),
      object('parallel', [0, 0, 0], { kind: 'light', light: { type: 'directional', intensity: 2 } }),
      object('p', [1, 2, 3], { kind: 'light', light: { type: 'point', intensity: 5 } }),
      object('spot', [2, 1, 3], { kind: 'light', light: { type: 'spot', intensity: 4 } }),
      object('actor', [0, 0, 0], { kind: 'model_instance', model: { builtin: 'body_female@1' } }),
    ],
  }
  const get = () => {
    const frame = evaluateAt(scene, 24)
    return readFacts({ id: 'd', revision: '3' }, 'm', 24, frame, camera, worldOf(frame.objects))
  }
  const facts = get()
  assert.equal(facts.lamps.length, 4)
  assert.deepEqual(facts.lamps[0].at, [-2, 3, -4])
  assert.deepEqual(facts.lamps[0].size, [0.6, 0.8])
  assert.equal(facts.lamps[1].at, undefined)
  assert.deepEqual(facts.lamps.map(strengthLabel), ['12 cd/m²', '2（场景强度）', '5 cd', '4 cd'])
  assert.match(describeLamp(facts.lamps[0], facts), /画面左后方/)
  assert.match(cameraLabel(facts), /0.65 m/)
  assert.ok(factsMatch(facts, { scene: 'd', marker: 'm', adopted: '3' }))
  assert.ok(!factsMatch(facts, { scene: 'd', marker: 'm', adopted: '4' }))
  for (const lamps of [[null], [{ ...facts.lamps[0], at: undefined }]])
    assert.ok(!factsMatch({ ...facts, lamps }, { scene: 'd', marker: 'm', adopted: '3' }))
  key.name = '任意灯名'
  assert.deepEqual(get().lamps[0].at, facts.lamps[0].at)
})

import { measure as brightness, meterLabel } from '../src/shootdemo/meter.ts'
test('全画面读数跳过透明蒙版，保留白边提示，不根据背景推断脸部', () => {
  const meter = brightness(
    new Uint8ClampedArray([255, 255, 255, 0, 0, 0, 0, 255, 45, 45, 45, 255, 255, 255, 255, 255]),
  )
  assert.equal(
    meter.bins.reduce((a, b) => a + b),
    3,
  )
  assert.match(meterLabel(meter), /45\/255 · 近黑 33.3% · 近白 33.3%/)
  assert.equal(brightness(new Uint8ClampedArray(4)), undefined)
})

import { preparationLines, spoken } from '../src/shootdemo/checklist.ts'
test('按行交接保留句内停顿，消除重复方框，未填口令不代替摄影师做决定', () => {
  assert.deepEqual(
    preparationLines(
      '☐ 机位退距、站位不堵通道\n- [ ] 试灯。核对玻璃、额头和手指\n□ 软剑；不带真刃\n软剑；不带真刃',
    ),
    ['机位退距、站位不堵通道', '试灯。核对玻璃、额头和手指', '软剑；不带真刃'],
  )
  assert.equal(spoken('口令：抬手，停。'), '抬手，停。')
  assert.equal(spoken(' '), '动作口令未填写')
})

import { frameSignature } from '../src/shootdemo/facts.ts'
test('选定机位的父相机移动会提示换版，不相关机位和名称不干扰', () => {
  const cam = (id) => ({
    id,
    kind: 'camera',
    transform: structuredClone(transform),
    camera: { focal_mm: 35 },
  })
  const [bound, parent, independent] = ['one', 'two', 'three'].map(cam)
  bound.parent_id = parent.id
  const signature = () => frameSignature({ objects: [bound, parent, independent] }, bound.id)
  const before = signature()
  independent.transform.position[0] += 2
  parent.camera.focal_mm = 85
  bound.name = '新机位名'
  assert.equal(signature(), before)
  parent.transform.position[0] += 1
  assert.notEqual(signature(), before)
})
test('同焦距区分传感器，无人物不猜测距离', () => {
  const f = { sensor: [23.5, 15.6], mm: 35, aspect: '3:2', camera: [0, 1, 3], people: [] }
  assert.match(cameraLabel(f), /APS-C/)
  assert.doesNotMatch(cameraLabel(f), /退距/)
  assert.match(cameraLabel({ ...f, forward: [0, 0, -1], people: [{ at: [0, 0, 0] }] }), /水平退距 3 m/)
})
