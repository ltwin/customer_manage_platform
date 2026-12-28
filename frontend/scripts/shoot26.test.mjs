import test from 'node:test'
import assert from 'node:assert/strict'
import {
  methods,
  ready,
  reorder,
  changeRow,
  replaceRow,
  selection,
  fromProposal,
  receive,
} from '../src/shootset/group.ts'
import { choiceMessage, fillGaps, readChoices } from '../src/shootset/choices.ts'
import { ratios, directionMessage } from '../src/shootstudio/direction.ts'
import { replayResults } from '../src/shootset/replay.ts'
import {
  parseComposition,
  compositionLabel,
  referencePrompt,
  framingGuide,
  comparisonLens,
  tilts,
  viewpoints,
  framings,
} from '../src/shootset/optics.ts'
import { reviewMessage } from '../src/shootset/review.ts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { packReferences } from '../../docs/prototypes/creative-workspace/v26/pack.mjs'
const count = (n) =>
  Array.from({ length: n }, (_, i) => ({ id: 's' + i, label: '' + (i + 1), suggest: methods[i % 3] }))
const plan = (n) =>
  fromProposal({
    subject: '站台',
    shots: count(n).map((r, i) => ({
      ...r,
      method: r.suggest,
      title: '转身',
      framing: '全身',
      beat: '重心前送',
      mood: '果断',
      aspect: ratios[i % ratios.length],
      story: '连续',
    })),
  })
test('逐镜只预填本人明确的选择，普通问题不能代签', () => {
  for (let i = 1; i <= 8; i++) {
    const rows = count(i),
      q = { options: methods, kind: 'production', rows }
    const prior = rows.map((_, n) => (n === 1 ? '实拍' : ''))
    assert.throws(() => choiceMessage(q, 'card', prior))
    const all = fillGaps(q, prior)
    if (i > 1) assert.equal(all[1], '实拍')
    assert.match(choiceMessage(q, 'card', all), /^开始规划/)
    assert.doesNotMatch(choiceMessage({ ...q, title: '画风', kind: 'choice' }, 'card', all), /开始规划/)
    const g = plan(i)
    assert(ready(g))
    assert(ready({ ...g, rows: g.rows.map((r) => ({ ...r, method: '实拍' })) }))
    assert.equal(ready(changeRow(g, 's0', { method: '' })), false)
  }
  assert.match(directionMessage({ subject: '场照', shots: plan(8).rows }), /21:9/)
})
test('64 组原序、改序与迟到回执', () => {
  const p = plan(3)
  const tasks = replayResults(p.rows)
  const evidence = JSON.parse(
    readFileSync(
      '../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v26-evidence/runs.json',
      'utf8',
    ),
  )
  let g = p
  for (const t of tasks) {
    const a = evidence.runs.find((x) => x.round === 3 && x.group === t.group)
    assert.equal(a.outputs, t.urls.length)
    assert.deepEqual(t.pixels, a.pixels)
    g = receive(
      g,
      t.id,
      1,
      t.urls.map((_, i) => ({ source: t.group + (i + 1), revision: 1 })),
      t.pick - 1,
    )
  }
  const names = (g) =>
    selection(g)
      .map((x) => x[2])
      .join('')
  assert.equal(names(g), 'A1B3C1')
  const combinations = new Set()
  for (let i = 0; i < 64; i++) {
    let d = g
    d.rows.forEach((s, j) => {
      d = replaceRow(d, s.id, { chosen: s.pictures[(i >> (2 * j)) % 4].source })
    })
    combinations.add(names(d))
    assert.equal(names(reorder(reorder(d, 1, 0), 0, 1)), names(d))
  }
  assert.equal(combinations.size, 64)
  const next = changeRow(g, 's1', { method: 'CG 全合成' })
  assert.equal(next.rows[0], g.rows[0])
  assert.equal(next.rows[1].stale, true)
  assert.equal(next.rows[2], g.rows[2])
  for (const d of [next, { ...next, rows: next.rows.slice(2) }])
    assert.deepEqual(receive(d, 's1', 1, [{ source: 'late', revision: 1 }]), d)
})

test('逐镜摄影参数按确认值传递，未指定不暗填，允许全部清空', () => {
  const full = { focal_mm: 24, aspect: '21:9', viewpoint: '低机位', framing: '大景全身', tilt: '荷兰角' }
  const shots = [full, { tilt: '保持水平' }, {}]
  const q = { kind: 'production', options: methods, rows: count(3).map((r) => ({ ...r, focal_mm: 85 })) }
  const source = 'ccrn_1'
  const values = [...methods].reverse()
  const receipt = choiceMessage(q, source, values, shots)
  assert.equal(
    receipt,
    '开始规划 · 逐镜制作方式\n01 · CG 全合成 · 24mm · 21:9 · 低机位 · 大景全身 · 荷兰角\n02 · CG 半合成 · 保持水平\n03 · 实拍\n选择单 ccrn_1',
  )
  assert.deepEqual(readChoices(receipt), { source, values, shots })
  assert.deepEqual(readChoices(choiceMessage(q, source, values)).shots, [
    { focal_mm: 85 },
    { focal_mm: 85 },
    { focal_mm: 85 },
  ])
  assert.deepEqual(readChoices(choiceMessage(q, source, values, [{}, {}, {}])).shots, [{}, {}, {}])
  assert.doesNotMatch(
    choiceMessage({ ...q, title: '画风', kind: 'choice' }, source, values, shots),
    /24mm|荷兰角|85mm/,
  )
  assert.throws(() => choiceMessage(q, source, values, [{ focal_mm: 801 }, {}, {}]))
  for (const t of [
    '7mm',
    '0mm',
    '-1mm',
    '801mm',
    '2:3 · 4:5',
    '中机位 · 高机位',
    '保持水平 · 荷兰角',
    '9:4',
    '没有',
  ])
    assert.equal(parseComposition(t), undefined)
  for (const v of [...tilts, ...viewpoints, ...framings, ...ratios, '8mm', '800mm']) {
    assert.equal(compositionLabel(parseComposition(v)), v)
  }
})
test('焦距和构图随镜头移动并进入试摆、审片、参考图，独立改值保留动作提示词', () => {
  let g = plan(2)
  g = replaceRow(g, 's0', {
    focal_mm: 50,
    viewpoint: '高机位',
    tilt: '荷兰角',
    prompt: 'Full body portrait 3:2',
  })
  g = changeRow(g, 's0', { tilt: '保持水平', focal_mm: 35 })
  g = reorder(g, 0, 1)
  assert.equal(g.rows[0].focal_mm, undefined)
  assert.equal(referencePrompt(g.rows[1]), '35mm lens, high angle, level horizon. Full body portrait')
  assert.match(directionMessage({ subject: g.subject, shots: g.rows }), /02｜.*｜35mm · 高机位 · 保持水平$/)
  for (const r of g.rows) g = receive(g, r.id, r.revision, [{ revision: r.revision, source: 'pic-' + r.id }])
  assert.match(reviewMessage(g), /02 · .*35mm · 2:3 · 高机位 · 全身 · 保持水平/)
  assert.equal(ready(changeRow(g, 's0', { focal_mm: 5 })), false)
  for (let i = 1; i < framings.length; i++)
    assert(framingGuide(framings[i - 1])[0] > framingGuide(framings[i])[0])
})

test('对照预演使用确认的焦距、画幅、俯仰与倾斜，旧卡仍能解析机位说明', () => {
  const base = { target: [0, 0.91, 0], mm: 55, distance: 3, elevation: 0, yaw: 0, roll: 0, aspect: '4:5' }
  const legacy = { camera: '建议 35mm', aspect: '21:9', framing: '大景全身' }
  assert.equal(comparisonLens(legacy, base).mm, 35)
  const low = comparisonLens({ ...legacy, focal_mm: 24, viewpoint: '低机位', tilt: '荷兰角' }, base)
  assert.equal(low.mm, 24)
  assert.equal(low.aspect, '21:9')
  assert(low.elevation < 0 && low.roll !== 0)
  const high = comparisonLens({ ...legacy, viewpoint: '高机位', tilt: '保持水平' }, base)
  assert(high.elevation > 0 && high.roll === 0)
  const mid = comparisonLens({ ...legacy, viewpoint: '中机位', framing: '近景' }, base)
  assert(mid.elevation === 0 && mid.distance < high.distance)
  assert.equal(base.mm, 55)
  for (const focal_mm of [8, 24, 50, 85, 135, 800]) {
    const lens = comparisonLens({ ...legacy, focal_mm, viewpoint: '低机位' }, base)
    assert(lens.target[1] + lens.distance * Math.sin((lens.elevation * Math.PI) / 180) > 0)
  }
})

test('已有卡、建卡与方向入口共用视觉调研，离线仍能装载，选图无写入权限', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'shot-research-'))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  packReferences(out)
  for (const key of ['shoot-set', 'cosplay-shoot-planning', 'shoot-direction', 'shoot-previs']) {
    const read = (name) => readFileSync(join(out, key + '.v1', name), 'utf8')
    const skill = read('SKILL.md')
    const tools = skill.match(/^allowed-tools: (.+)$/m)[1].split(' ')
    const required = JSON.parse(read('manifest.json')).required_tools
    for (const name of ['search_images', 'preview_web_images', 'select_references']) {
      assert(tools.includes(name))
      assert(!required.some((ref) => ref.startsWith(name + '@')))
    }
    if (key === 'shoot-set') assert(!tools.includes('import_web_images'))
    assert.match(read('references/field.md'), /小红书/)
    assert.match(skill, /site:xiaohongshu.com.*site:pinterest.com.*site:artstation.com/)
    assert.match(skill, /未获授权或看图不可用时，不发站外请求/)
    assert.match(skill, /收到实际附图/)
    assert.doesNotMatch(skill, /然后立即调 propose_shots|已有足够信息时不查其他资料/)
  }
})

test('借鉴点按镜头保留，不把来源、内部编号或调研笔记发给生图和审片', () => {
  const note = {
    basis: 'selected',
    inspiration: '构图备注',
    selection_ids: ['ccst_demo'],
    sources: [{ purpose: 'pose', host: 'example.org', number: 4, use: '图上观察' }],
    prompt: 'off-centre full figure, raised blade',
  }
  const value = plan(3)
  let g = fromProposal({
    subject: '场照',
    shots: value.rows.map((r, i) => (i === 1 ? { ...r, ...note } : r)),
  })
  g = reorder(g, 1, 0)
  g = changeRow(g, g.rows[0].id, { aspect: '21:9' })
  assert.deepEqual(g.rows[0].sources, note.sources)
  assert.equal(g.rows[2].basis, undefined)
  assert.equal(referencePrompt(g.rows[0]), note.prompt)
  for (const r of g.rows) g = receive(g, r.id, r.revision, [{ revision: r.revision, source: 'pic-' + r.id }])
  assert.doesNotMatch(
    reviewMessage(g) + directionMessage({ subject: g.subject, shots: g.rows }),
    /ccst_demo|example.org|图上观察|构图备注/,
  )
})
