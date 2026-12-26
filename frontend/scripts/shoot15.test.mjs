import test from 'node:test'
import assert from 'node:assert/strict'
import { suggestedText, withReply } from '../src/creative-canvas/editor/replyTarget.ts'
test('建议只有可见的明文，不会插入命令、隐藏引用或覆盖手工草稿', () => {
  assert.deepEqual(
    suggestedText({ items: [' /plan', '@[asset]', '<b>', '换一次', '换一次', '二', '三', '四'] }),
    ['换一次', '二', '三'],
  )
  assert.equal(withReply('别动我改好的手', '光更暗一些'), '别动我改好的手\n光更暗一些')
  assert.equal(withReply('我手动改过', '我手动改过'), '我手动改过')
  assert.deepEqual(suggestedText({ items: [] }), [])
})

import { existsSync } from 'node:fs'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { applyOps } from '../src/creative-scene/state/apply.ts'
import { compose } from './shot-series.mjs'
import { rehearse, selectedTakes } from './shot-auditions.mjs'
import { slate, fixture, trial } from './shoot14-fixtures.mjs'
import { contactSheet } from '../src/shootroom/takes.ts'

const model = existsSync(
  new URL('../../var/v9/builtin/models/' + builtinModel('body_female@1').glb.name, import.meta.url),
)
const rigTest = (name, task) => test(name, { skip: !model && process.env.SHOOT_REQUIRE_MODELS !== '1' }, task)
const comparison = () => {
  const still = { id: 'a', at: [0, 0, 0], pose_id: 'natural_stand@1', joints: { chest: { yaw: 1 } } }
  const change = { ...still, pose_id: 'pose_cosplay_command@1', joints: { chest: { roll: 4 } }, mirror: true }
  const design = {
    place: 'hall',
    cast: [{ id: 'a', name: '测试甲', model: 'female' }],
    limits: { retreat_m: 4, headwear_m: 0.23 },
    shots: [
      {
        name: '止步',
        intent: '听到背后声音',
        adaptation: '微微转身',
        camera: { mm: 45, at: [0, 1, 3.8], to: [0, 1, 0], aspect: '2:3' },
        actors: [still],
        alternatives: [
          { name: '侧过身', actors: [{ ...still, yaw: 50, at: [-0.2, 0, 0] }] },
          { name: '挥手', actors: [change] },
        ],
      },
    ],
  }
  return {
    design,
    studio: true,
    target: slate(),
    study: 'id',
    preview: true,
    bindings: [{ id: 'a', node_id: 'n', revision_id: 'r' }],
  }
}

test('同镜试摆禁换相机、错人、缺人、越界选择，不因挑选改动原稿', () => {
  const { design } = comparison()
  assert.throws(() => selectedTakes(design, [4]), /选项/)
  assert.throws(() => selectedTakes(design, [1, 1]), /镜数/)
  assert.equal(selectedTakes(design, [3]).shots[0].name, '挥手')
  assert.equal(design.shots[0].name, '止步')
  const second = design.shots[0].alternatives[0]
  second.camera = {}
  assert.throws(() => selectedTakes(design, [1]), /相机/)
  delete second.camera
  second.actors[0].id = 'x'
  assert.throws(() => selectedTakes(design, [1]), /角色/)
  second.actors = []
  assert.throws(() => selectedTakes(design, [1]), /人数/)
})
rigTest('同一实际素体的微动被识别，整个人转向不会冒充动作变化，选定稿保留真实姿态、造型与场地条件', () => {
  const input = comparison()
  const { report } = rehearse(input, compose)
  const [a, b, c] = report.options[0].options.map((o) => o.figures[0])
  assert.equal(a.near_neutral, true)
  assert.equal(b.difference.similar, true)
  assert.equal(c.difference.similar, false)
  assert.equal(c.near_neutral, false)
  assert.equal(input.target.timeline.markers.length, 0)
  assert.throws(() => compose({ ...input, picks: [1] }), /自然站立/)
  const picked = compose({ ...input, picks: [3] })
  const { scene } = applyOps({ scene: input.target, title: '' }, picked.operations)
  assert.equal(scene.render.engine, 'realtime_gi')
  assert.equal(scene.timeline.markers.length, 1)
  const m = scene.timeline.markers[0]
  assert.equal(m.name, '挥手')
  assert.equal(m.cast_refs[0].revision_id, 'r')
  const [stack] = contactSheet([
    {
      tool: 'compose_shots',
      detail: {
        arguments: { document_id: 'd', design_json: '{"study":"id","picks":[3]}' },
        result: JSON.stringify({ ...picked.report, revision: 2 }),
      },
    },
  ])
  const t = stack.takes[0]
  assert.equal(t.bases[0].mirror, true)
  assert.equal(t.headwear, 0.23)
  assert.equal(t.retreat, 4)
  input.design.shots[0].actors[0].keep_reason = '仪式正面静立，保留制服轮廓'
  assert.equal(compose({ ...input, picks: [1] }).report.shots[0].actors[0].performance.near_neutral, true)
})
rigTest('双人调位仍按人固定造型，试灯沿用原镜的引用并维持 GI', () => {
  const before = slate()
  const bindings = ['a', 'b'].map((id) => ({ id, node_id: 'n' + id, revision_id: 'v' + id }))
  const { operations } = compose({ design: fixture(), studio: true, bindings, target: before })
  const { scene } = applyOps({ scene: before, title: '' }, operations)
  const [a, b] = scene.timeline.markers
  assert.deepEqual(a.cast_refs[0], b.cast_refs[1])
  assert.deepEqual(a.cast_refs[1], b.cast_refs[0])
  const trialTakes = compose({
    design: { from: b.id, shots: [trial('明', 22), trial('暗', 6)] },
    target: scene,
    studio: true,
  })
  assert.deepEqual(trialTakes.report.shots[1].marker.cast_refs, b.cast_refs)
  assert.equal(applyOps({ scene, title: '' }, trialTakes.operations).scene.render.engine, 'realtime_gi')
})

import { preferLitPreview, previewScene } from '../src/creative-scene/host/previewEngine.ts'
import { lightStatus } from '../src/shootstudio/light.ts'
import { messagePreview } from '../src/creative-canvas/editor/messagePreview.ts'

test('只在指定的光影回看采用 GI，兼容设备、代理几何和状态缺失均不会标为完整追踪', () => {
  const doc = slate()
  assert.equal(previewScene(doc, true), doc)
  preferLitPreview('realtime_gi')
  try {
    assert.equal(previewScene(doc, false), doc)
    assert.equal(previewScene(doc, true).render.engine, 'realtime_gi')
    assert.equal(doc.render.engine, 'workbench')
    const live = { backend: 'webgpu', world_trace: { state: 'ready_full' } }
    assert.ok(lightStatus(live).full)
    assert.ok(!lightStatus({ ...live, backend: 'compatibility' }).full)
    for (const state of [
      'ready_proxy',
      'preparing',
      'off_device',
      'off_disabled',
      'too_large',
      'failed',
      'off_compatibility',
    ]) {
      assert.equal(lightStatus({ backend: 'webgpu', world_trace: { state } }).full, false)
    }
    assert.ok(!lightStatus().ready)
    assert.ok(!lightStatus({ backend: 'webgpu' }).ready)
  } finally {
    preferLitPreview()
  }
})

test('长消息可收拢，预览不显示技术编号，原文不变', () => {
  const text = '请读取 cwnode_efb77c9f7-8701 并核对。\n换一组更明亮的光。'
  const parts = [{ kind: 'text', text }]
  assert.equal(messagePreview(parts), '换一组更明亮的光。')
  assert.equal(parts[0].text, text)
  assert.equal(messagePreview([{ kind: 'text', text: '再试试侧光' }]), undefined)
})

test('同机位比较支持两份完整候选或者主方案与备选，漏给演员会被明确拒绝', () => {
  const { design } = comparison()
  delete design.shots[0].actors
  assert.equal(selectedTakes(design, [2]).shots[0].name, '挥手')
  assert.equal(selectedTakes(design, [1]).shots[0].name, '侧过身')
  design.shots[0].alternatives = []
  assert.throws(() => selectedTakes(design, [1]), /actors/)
})

rigTest('两套素体不同站位与朝向，髋在双脚之间的位置精确，双脚接地，强弱腿可换，不用写死旋转', () => {
  for (const model of ['female', 'male']) {
    const input = comparison()
    input.design.cast[0] = {
      ...input.design.cast[0],
      model,
      prop: { kind: '直剑', length_m: 1, hand: 'left' },
    }
    const shot = input.design.shots[0]
    delete shot.alternatives
    for (const left_pct of [18, 43, 65, 82]) {
      shot.actors = [
        {
          id: 'a',
          at: [-0.1, 0, 0.1],
          yaw: model === 'female' ? -12 : 68,
          joints: { chest: { roll: 7, yaw: 10 }, hips: { yaw: -8 } },
          balance: { left: [0.23, -0.31], right: [-0.2, 0.28], left_pct, bend: 32 },
          left_foot_yaw: 24,
          right_foot_yaw: -14,
        },
      ]
      const out = compose(input).report.shots[0].actors[0]
      assert.equal(out.performance.hip_toward_left_pct, left_pct)
      assert.ok(out.performance.knees_deg[left_pct >= 50 ? 0 : 1] >= 31)
      assert.ok(out.study.ankle_height_cm.every((v) => Math.abs(v) < 0.2))
      assert.ok(out.prop.estimated_palm_gap_mm.every((mm) => mm <= 3))
      assert.equal(out.performance.near_neutral, false)
    }
    const p = shot.actors[0]
    p.balance.left = [1.9, 1.9]
    assert.throws(() => compose(input), /跨步/)
    p.hips_shift_m = [0, 0.08]
    assert.throws(() => compose(input), /hips_shift_m.*balance/)
    delete p.hips_shift_m
    p.offset = [0, 0, 0]
    assert.throws(() => compose(input), /不可混用|不再传/)
  }
})

import { readShot } from './read-shot.mjs'

rigTest('试摆若全是微动，先请助手调整受力方式。明确的静立意图可以保留', () => {
  const input = comparison()
  const scene = input.design.shots[0]
  scene.alternatives = []
  const row = rehearse(input, compose).report
  assert.match(row.options[0].revisit, /balance/)
  assert.match(row.next, /调整/)
  scene.actors[0].keep_reason = '收住呼吸准备听宣誓，留住全身垂线'
  assert.equal(rehearse(input, compose).report.options[0].revisit, undefined)
})

rigTest('用实际帧核对人、道具、机位和光线，目录不泄出整份骨骼数据', () => {
  const before = slate()
  const design = fixture()
  const bindings = ['a', 'b'].map((id) => ({ id, node_id: 'n' + id, revision_id: 'v' + id }))
  const first = compose({ studio: true, target: before, design, bindings })
  const { scene } = applyOps({ scene: before, title: '' }, first.operations)
  const second = scene.timeline.markers[1]
  const additional = compose({
    design: { from: second.id, shots: [trial('亮', 22), trial('暗', 6)] },
    target: scene,
    studio: true,
  })
  const { scene: target } = applyOps({ scene, title: '' }, additional.operations)
  const directory = readShot({ target })
  assert.equal(directory.total, 5)
  assert.equal(directory.engine, 'realtime_gi')
  assert.equal(directory.actors, undefined)
  const marker = target.timeline.markers.at(-1)
  const fromID = readShot({ target, shot: marker.id })
  const fromFrame = readShot({ target, frame: marker.frame })
  assert.deepEqual(fromID, fromFrame)
  assert.deepEqual(fromID.camera, readShot({ target, shot: second.id }).camera)
  assert.notDeepEqual(fromID.lights, readShot({ target, shot: second.id }).lights)
  assert.equal(fromID.actors.length, 2)
  for (const subject of fromID.actors) {
    assert.ok(subject.card && subject.performance)
    assert.ok(subject.head.every(Number.isFinite))
    assert.equal(subject.card, marker.cast_refs.find((x) => x.actor_id === subject.id).revision_id)
  }
  assert.ok(fromID.actors.some((x) => x.prop_high?.length === 3))
  assert.doesNotMatch(JSON.stringify(fromID), /leftUpperArm|animation|position_tracks/)
  assert.throws(() => readShot({ target, shot: 'missing' }), /标记不存在/)
  assert.throws(() => readShot({ target, shot: marker.id, frame: 0 }), /帧号与标记不符/)
})
