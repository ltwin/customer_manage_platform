import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { directionMessage } from '../src/shootstudio/direction.ts'
import { packReview } from '../../docs/prototypes/creative-workspace/v24/pack.mjs'
import { compose } from './shot-series.mjs'
import { rehearse, selectedTakes } from './shot-auditions.mjs'
import { slate, lens } from './shoot14-fixtures.mjs'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { existsSync } from 'node:fs'
const models = existsSync(
  new URL('../../var/v9/builtin/models/' + builtinModel('body_female@1').glb.name, import.meta.url),
)
const rig = (name, fn) => test(name, { skip: !models && process.env.SHOOT_REQUIRE_MODELS !== '1' }, fn)

test('建卡后确认方向，同组连续镜和独立镜分别保留情绪、瞬间、画幅与审片选择', () => {
  const shot = {
    title: '驻足',
    story: '送信',
    beat: '前脚刚落地',
    mood: '警惕',
    framing: '全身',
    aspect: '2:3',
  }
  const d = {
    subject: '信使',
    shots: [
      shot,
      { ...shot, title: '回望', framing: '半身' },
      { ...shot, story: '', title: '肖像', aspect: '1:1' },
    ],
  }
  const lines = directionMessage(d).split('\n')
  assert.equal(lines.length, 5)
  assert.match(lines[0], /执行白模试摆.*独立审片/)
  assert.match(lines[2], /01｜送信/)
  assert.match(lines[3], /02｜送信/)
  assert.match(lines[4], /03｜独立.*1:1/)
  assert.match(directionMessage(d, true), /跳过审片/)
  for (const extra of [{ mood: '' }, { beat: 'a｜b' }, { aspect: '5:9' }])
    assert.throws(() => directionMessage({ ...d, shots: [{ ...shot, ...extra }] }))
})
test('造型、创意和试摆三个入口使用同一方向约定，保留 V23，禁止复用旧指令', () => {
  const root = mkdtempSync(join(tmpdir(), 'shoot24-'))
  try {
    packReview(root)
    for (const s of ['shoot-previs', 'cosplay-shoot-planning', 'shoot-direction']) {
      const body = readFileSync(join(root, s + '.v1/SKILL.md'), 'utf8')
      assert.match(body, /propose_shots/)
      assert.match(body, /确认前不搭景/)
      assert.match(body, /visual-review/)
      assert.doesNotMatch(body, /无需先确定构图|首次拍人按下文直接试镜/)
    }
    assert.match(readFileSync(join(root, 'shoot-previs.v1/references/geometry.md'), 'utf8'), /relative_to/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const hand = { end: 'rightHand', relative_to: 'hips', offset_m: [-0.16, 0.15, 0.2], pole: [-1, -0.2, -0.4] }
function make(patch = {}, goals = [hand]) {
  const actor = {
    id: 'a',
    at: [0, 0, 0],
    balance: { left: [0.18, 0], right: [-0.22, 0.1], left_pct: 41, bend: 28 },
    ik: goals,
    ...patch,
  }
  const shot = { name: '挡在前方', intent: '往前挡', adaptation: '收拳', actors: [actor], camera: lens(42) }
  return { place: 'hall', cast: [{ model: 'female', id: 'a', name: '演员' }], shots: [shot] }
}
function solve(design) {
  return compose({ target: slate(), design, studio: true, audition: true }).report.shots[0]
}
rig('转身和移动后手的位置由解算后的髋推导，双手独立', () => {
  for (const yaw of [0, 53, -35]) {
    const q = solve(
      make({ yaw, at: [0.12, 0, -0.23] }, [
        hand,
        { ...hand, end: 'leftHand', offset_m: [0.22, 0.19, 0.16], pole: [1, -0.4, -0.7] },
      ]),
    )
    for (const [key, x, z] of [
      ['rightHand', -0.16, 0.2],
      ['leftHand', 0.22, 0.16],
    ]) {
      const off = q.metres['1.' + key].map((v, i) => v - q.metres['1.hips'][i])
      const a = (yaw * Math.PI) / 180
      const expected = [
        x * Math.cos(a) + z * Math.sin(a),
        key === 'rightHand' ? 0.15 : 0.19,
        -x * Math.sin(a) + z * Math.cos(a),
      ]
      assert.ok(
        off.every((v, i) => Math.abs(v - expected[i]) < 0.012),
        JSON.stringify({ yaw, off, expected }),
      )
    }
  }
})
rig('拒绝歧义手目标和不可用的锚点', () => {
  for (const patch of [
    { at: [0, 1, 0] },
    { relative_to: 'unknown' },
    { offset_m: [3, 0, 0] },
    { bend: 25 },
    { end: 'leftFoot' },
  ])
    assert.throws(() => solve(make({}, [{ ...hand, ...patch }])))
  assert.throws(() => solve(make({}, [hand, hand])))
})
rig('三镜与同镜备选分开，按相同顺序回收手腕实际画面坐标', () => {
  const d = make()
  const first = d.shots[0]
  d.shots.push({ ...first, name: '回头' }, { ...first, name: '肖像' })
  first.alternatives = [{ name: '回收', actors: make({ yaw: 35 }).shots[0].actors }]
  const r = rehearse(
    { design: d, target: slate(), study: 'test', preview: true, visualReview: true },
    compose,
  )
  assert.deepEqual(
    r.report.options.map((s) => s.options.length),
    [2, 1, 1],
  )
  assert.equal(r.report.markers.length, 4)
  assert.deepEqual(
    selectedTakes(d, [2, 1, 1]).shots.map((s) => s.name),
    ['回收', '回头', '肖像'],
  )
  assert.ok(r.report.options[0].options[0].figures[0].wrists.rightHand.every(Number.isFinite))
})

rig('任意指向的手势可留肘部余量，精确目标仍如实显示不可达', () => {
  const goal = { ...hand, relative_to: 'chest', offset_m: [-0.83, 0.04, 0.1] }
  const before = solve(make({}, [goal]))
  const after = solve(make({}, [{ ...goal, reserve_bend: 45 }]))
  assert.ok(before.actors[0].ik.some((k) => !k.reached))
  assert.ok(after.actors[0].ik.every((k) => k.reached))
  assert.ok(Math.abs(after.actors[0].performance.elbows_deg[1] - 45) < 2)
  assert.ok(after.warnings.some((x) => x.includes('回收')))
  assert.throws(() => solve(make({}, [{ ...goal, reserve_bend: 199 }])))
})

rig('确认的故事名沿用到原生分镜，保存选中版本不改变正式镜序', () => {
  const d = make()
  const first = d.shots[0]
  d.shots.push({ ...first, name: '换镜' }, { ...first, name: '单片' })
  first.alternatives = [{ name: '另一版', actors: make({ yaw: 35 }).shots[0].actors }]
  const shotDirections = [
    { title: '发现', story: '同行' },
    { title: '停步', story: '同行' },
    { title: '肖像' },
  ]
  const input = {
    design: d,
    target: slate(),
    study: 'story',
    studio: true,
    preview: true,
    visualReview: true,
    shotDirections,
  }
  let marked = []
  rehearse(input, (params) => {
    const all = compose(params)
    marked = all.report.shots.map((s) => s.marker.name)
    return all
  })
  const selected = compose({ ...input, picks: [2, 1, 1] }).report.shots.map((s) => s.marker.name)
  assert.deepEqual(selected, ['同行 · 发现', '同行 · 停步', '独立 · 肖像'])
  assert.deepEqual(marked, [selected[0], ...selected])
})

rig('匿名评审图与结构图用同一机位，简化场景不会污染剪影或裁切检查', async () => {
  const { trialSheet } = await import('./poses/contact.mjs')
  const { applyOps } = await import('../src/creative-scene/state/apply.ts')
  const target = slate()
  const r = compose({ design: make(), target, studio: true, audition: true })
  const { scene } = applyOps({ scene: target, title: '' }, r.operations)
  const markers = scene.timeline.markers
  const pose = await trialSheet(scene, markers)
  const stage = await trialSheet(scene, markers, [], true)
  assert.notDeepEqual(stage.png(), pose.png())
  assert.deepEqual(stage.silhouette(), pose.silhouette())
  assert.deepEqual(stage.edges, pose.edges)
})
