import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { compose } from './shot-series.mjs'
import { rehearse } from './shot-auditions.mjs'
import { baseline, briefs } from './shoot20-baseline.mjs'
import { validSupport } from './poses/compose.ts'
import { applyOps } from '../src/creative-scene/state/apply.ts'
import { referenceSheet, trialSheet } from './poses/contact.mjs'
import { builtinPoses } from '../src/creative-scene/pose/builtin.ts'
import { actionStudies } from './poses/action.ts'

const ready = existsSync(
  new URL('../../var/v9/builtin/models/' + builtinModel('body_female@1').glb.name, import.meta.url),
)
const rig = (title, run) => test(title, { skip: !ready && process.env.SHOOT_REQUIRE_MODELS !== '1' }, run)
rig('A2 回放 · 远离站姿仍会把肘拉直，临时试摆无写入', () => {
  const src = baseline()
  assert.equal(briefs.length, 8)
  const trial = rehearse(src, compose).report.options[0].options[0]
  assert.equal(trial.figures[0].near_neutral, false)
  assert.match(trial.warnings.join(' '), /rightHand 未到目标 6.2/)
  assert.deepEqual(src.target.timeline.markers, [])
  const s = compose({ ...src, picks: [1] }).report.shots[0]
  assert.equal(s.screen_percent['1.hips'][1] - s.screen_percent['1.rightHand'][1], 9)
})

test('默认贴地，腾空必须声明两脚高度，穿地不能放行', () => {
  const feet = [
    [0.1, 0.2, 0, 0, 44],
    [-0.1, -0.3, 0, 0, 28],
  ]
  assert(!validSupport({ feet }, 0.13))
  assert(validSupport({ feet, airborne: true }, 0.13))
  assert(!validSupport({ feet, airborne: true }, -0.01))
  assert(!validSupport({ feet: [[1, 2], feet[1]], airborne: true }, 0.13))
})
rig('可选屈角保持方向并正确测量，精确 IK 保持旧语义', () => {
  const s = baseline()
  const get = () => rehearse(s, compose).report.options[0].options[0].figures[0]
  assert.deepEqual(get().elbows, [10, 2])
  const actor = s.design.shots[0].actors[0]
  actor.ik[2].bend = 36
  actor.ik[3].bend = 73
  actor.ik[3].pole = [0, -1, 0]
  assert.deepEqual(get().elbows, [73, 36])
  assert.deepEqual(get().missed, [])
  actor.ik[2].bend = 160
  assert.throws(get, /bend/)
})

test('战斗专题保留分组、标签、描述、参考机位和不同的离地条件', () => {
  assert.equal(actionStudies.length, 48)
  assert.equal(actionStudies.filter((s) => s.airborne).length, 9)
  assert.equal(actionStudies.filter((s) => s.tags.includes('战斗')).length > 25, true)
  for (const s of actionStudies) assert.equal(!!s.airborne, s.tags.includes('腾空'))
})
rig('试摆按左上到右下顺序编号，合成占位只出现在审片图，不能变成器材', async () => {
  const input = baseline()
  const s = input.design.shots[0]
  s.guides = [{ actor: 'a', from: 'rightHand', to: [5, 87] }]
  s.alternatives = [{ name: '收肘', actors: [structuredClone(s.actors[0])] }]
  s.alternatives[0].actors[0].ik[3].bend = 66
  const r = rehearse({ ...input, proof: true }, compose)
  const marks = r.report.options[0].options.map((o) => o.guides)
  assert.deepEqual(marks[0], [
    [
      [46, 43],
      [5, 87],
    ],
  ])
  const { scene } = applyOps({ scene: input.target, title: '' }, r.operations)
  assert.equal(scene.timeline.markers.length, 2)
  assert(!JSON.stringify(scene).includes('"guides"'))
  assert.equal(scene.objects.filter((o) => o.model).length, 1)
  const board = await trialSheet(scene, scene.timeline.markers, marks)
  const plain = await trialSheet(scene, scene.timeline.markers)
  assert.equal(board.png().readUInt32BE(16), 880)
  assert(!board.png().equals(plain.png()))
  assert(!board.silhouette().equals(board.png()))
  s.guides[0].to = [-1, 2]
  assert.throws(() => rehearse(input, compose), /guides/)
})
rig('联系表跨镜连续编号，选稿逐镜计数，自由支撑不误报髋部承重', () => {
  const input = baseline()
  const shot = input.design.shots[0]
  shot.alternatives = [{ name: '对照', actors: structuredClone(shot.actors) }]
  input.design.shots.push({ ...structuredClone(shot), name: '第二镜' })
  const rows = rehearse({ ...input, proof: true }, compose).report.options
  assert.deepEqual(
    rows.flatMap((r) => r.options.map((o) => [o.cell, o.option])),
    [
      [1, 1],
      [2, 2],
      [3, 1],
      [4, 2],
    ],
  )
  const f = rows[0].options[0].figures[0]
  assert.equal(f.support, 'free')
  assert.equal(f.hip_left_pct, undefined)
  assert.equal(f.ankle_height_cm.length, 2)
})
rig('同一套工具核对八种委托。转向与平移独立于肢体改编', async () => {
  const cases = ['wake', 'siege', 'brace', 'revenant', 'vow', 'listen', 'flare', 'wind']
  const ids = cases.map((name) => 'pose_cosplay_' + name + '@1')
  for (const [i, id] of ids.entries()) {
    const item = builtinPoses.find((p) => p.id === id)
    assert(item, briefs[i][0])
    const input = baseline(),
      shot = input.design.shots[0]
    const actor = { id: 'a', pose_id: id, at: [0, 0, 0], yaw: 21, offset: [0.01, 0, 0], gaze: [1, 1, 4] }
    shot.actors = [actor]
    shot.name = briefs[i][0]
    shot.intent = briefs[i][1]
    input.design.cast[0].model = i === 5 ? 'male' : 'female'
    let proof = rehearse(input, compose)
    assert.equal(proof.report.options[0].options[0].figures[0].inherited, true, item.label)
    actor.joints = { chest: { roll: -9 }, leftShoulder: { protract: 10 } }
    proof = rehearse(input, compose)
    assert.equal(proof.report.options[0].options[0].figures[0].inherited, false, item.label)
    assert.equal(compose({ ...input, picks: [1] }).report.shots.length, 1)
    assert.equal(input.target.timeline.markers.length, 0)
  }
  const image = await referenceSheet(ids)
  assert.equal(image.readUInt32BE(16), 900)
  if (process.env.SHOOT_STUDY_PROOF) writeFileSync(process.env.SHOOT_STUDY_PROOF, image)
})
