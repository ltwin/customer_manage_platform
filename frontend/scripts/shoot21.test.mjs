import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { referenceHint, referenceGroups } from '../src/shootstudio/choices.ts'
import { studyFrom } from '../src/shootroom/study.ts'
import { packResearch } from '../../docs/prototypes/creative-workspace/v21/pack.mjs'
import { pictures, pickReference, mention } from '../src/shootstudio/research.ts'
import { baseline } from './shoot20-baseline.mjs'
import { rehearse } from './shot-auditions.mjs'
import { compose } from './shot-series.mjs'
import { trialSheet } from './poses/contact.mjs'
import { applyOps } from '../src/creative-scene/state/apply.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { builtinPoses } from '../src/creative-scene/pose/builtin.ts'

const sheet = {
  search: 'ccst_1234-5678',
  run: 'r',
  block: 'b',
  png: 'image',
  cells: [2, 8, 1, 3, 4, 5].map((number, i) => ({
    number,
    available: i !== 1,
    title: '图',
    page: i === 2 ? 'javascript:bad' : 'https://example.test/ref',
  })),
}
test('不同组的同号图、不可见图、同源局部与重复步骤保持独立含义', () => {
  const crop = { ...sheet, cells: [sheet.cells[0]], crop: [0, 60, 40, 40] }
  const items = pictures([sheet, crop, sheet, { ...sheet, block: 'second' }])
  assert.equal(items.length, 13)
  assert.equal(items[0].position, '0% 0%')
  assert.match(mention(items[6]), /第 2 张.*ccst_1234-5678.*0,60,40,40/)
  assert(!mention(items[0]).includes('example.test'))
  assert.equal(mention({ ...items[0], search: '非法编号' }), '')
  assert.equal(items[1].image, undefined)
  assert.equal(items[2].page, '')
  assert.equal(items[5].position, '100% 100%')
  assert.equal(items[0].key, items[6].key)
  assert.notEqual(items[0].id, items[6].id)
  assert.notEqual(items[0].key, items[7].key)
  assert.equal(pictures([{ ...sheet, png: null }])[0].image, undefined)
})
test('局部和原图只占一次选择，跨批、超过四张及取图失败不混进同一组', () => {
  const refs = pictures([sheet, { ...sheet, block: 'elsewhere' }])
  let picked = pickReference([], refs[0])
  assert.equal(pickReference(picked, refs[7]), picked)
  assert.equal(pickReference(picked, refs[6]), picked)
  for (const x of refs.slice(1, 6)) picked = pickReference(picked, x)
  assert.deepEqual(
    picked.map((x) => x.number),
    [2, 1, 3, 4],
  )
  assert.equal(pickReference(picked, refs[0]).length, 3)
})
test('V21 单独打包，可重复执行，离线保留姿态能力、正式角色卡和手改边界', () => {
  const out = mkdtempSync(join(tmpdir(), 'shoot21-'))
  try {
    packResearch(out)
    const read = (key, file = 'SKILL.md') => readFileSync(join(out, key + '.v1', file), 'utf8')
    const first = read('shoot-previs')
    packResearch(out)
    assert.equal(read('shoot-previs'), first)
    assert.match(read('cosplay-shoot-planning'), /character-binding: required/)
    for (const name of [
      'visual-research',
      'shoot-previs',
      'cosplay-shoot-planning',
      'shoot-direction',
      'shoot-lighting',
      'shoot-review',
    ]) {
      const skill = read(name)
      const allowed = skill.match(/^allowed-tools: (.*)$/m)[1].split(' ')
      for (const tool of ['preview_web_images', 'search_images', 'read_skill_resource'])
        assert(allowed.includes(tool))
      assert.equal(allowed.length, new Set(allowed).size)
      assert(
        !JSON.parse(read(name, 'manifest.json')).required_tools.some((t) =>
          t.startsWith('preview_web_images'),
        ),
      )
      assert.match(read(name, 'references/review-study.md'), /不覆盖手改/)
      for (const topic of ['motion', 'acting-study', 'staging', 'light', 'lens'])
        assert(read(name, 'references/' + topic + '.md').length > 90)
    }
    assert(!read('shoot-adjust').includes('preview_web_images'))
    for (const slug of [
      'cosplay-shoot-planning',
      'character-sheet',
      'character-card',
      'shoot-direction',
      'shoot-previs',
    ]) {
      assert.match(read(slug), /^allowed-tools: .*select_references/m)
      assert.match(read(slug), /^allowed-tools: .*preview_web_images/m)
      assert(!read(slug).includes('可基于文字提案'))
      assert.match(read(slug, 'references/research.md'), /主图必须用 preview_web_images/)
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
const ready = existsSync(
  new URL('../../var/v9/builtin/models/' + builtinModel('body_female@1').glb.name, import.meta.url),
)
const rig = (title, work) => test(title, { skip: !ready && process.env.SHOOT_REQUIRE_MODELS !== '1' }, work)
rig('同一组工具跨六个题材回放，原生关节可再设计，参考取舍只随预演展示', () => {
  for (const [tag, name] of [
    ['起跳', 'wake'],
    ['战损', 'wound'],
    ['甜美', 'secret'],
    ['活泼', 'wind'],
    ['忧郁', 'echo'],
    ['英雄', 'oath'],
  ]) {
    const src = baseline(),
      s = src.design.shots[0],
      id = 'pose_cosplay_' + name + '@1'
    assert(builtinPoses.find((p) => p.id === id)?.tags.includes(tag), tag)
    s.actors = [
      { id: 'a', pose_id: id, at: [0, 0, 0], joints: { chest: { roll: 8 }, leftShoulder: { protract: 12 } } },
    ]
    s.adaptation = '保留原支撑，手臂避开面部'
    const result = rehearse({ ...src, preview: true, proof: true }, compose)
    const o = result.report.options[0].options[0]
    assert.equal(o.adaptation, s.adaptation)
    assert.equal(o.figures[0].inherited, false)
    assert.equal(src.target.timeline.markers.length, 0)
    assert.equal(rehearse(src, compose).report.options[0].options[0].adaptation, undefined)
  }
})
rig('像素贴边检查在辅助线之前，用于提示关节在画内但轮廓出画', async () => {
  const src = baseline()
  const render = async (mm) => {
    src.design.shots[0].camera.mm = mm
    const r = rehearse({ ...src, proof: true }, compose)
    const { scene } = applyOps({ scene: src.target, title: '' }, r.operations)
    const sheet = await trialSheet(scene, scene.timeline.markers, [
      [
        [
          [50, 50],
          [50, 100],
        ],
      ],
    ])
    return sheet.edges[0]
  }
  assert.deepEqual(await render(28), [])
  assert((await render(110)).length > 0)
})

test('同一图号可分别讨论动作与构图，按每组推荐顺序预选，造型不混用', () => {
  const refs = pictures(['pose', 'composition', 'character'].map((purpose) => ({ ...sheet, purpose })))
  const recommend = (purpose, ...numbers) => ({
    purpose,
    selection_id: 'ccst_aa',
    items: numbers.map((number) => ({ run: 'r', block: 'b', number, use: purpose + number })),
  })
  const groups = referenceGroups(refs, [
    recommend('pose', 1),
    recommend('composition', 2),
    recommend('pose', 3, 2),
    recommend('character', 5, 8),
  ])
  assert.deepEqual(
    groups.map((g) => [g.purpose, g.picks.map((p) => p.number)]),
    [
      ['pose', [3, 2]],
      ['composition', [2]],
      ['character', [5]],
    ],
  )
  assert.equal(groups[0].items[0].use, 'pose3')
  const initial = groups[2].picks
  assert.equal(pickReference(initial, groups[0].picks[0]), initial)
  const other = pictures([{ ...sheet, block: 'other', purpose: 'character' }])
  assert.deepEqual(
    pickReference(initial, other[0]).map((x) => x.key),
    ['b/5', 'other/2'],
  )
})
test('准备三视图保留默认组或手选修订，无图时不宣称已确认', () => {
  assert.match(referenceHint([], 'ccst_ab-cd'), /selection_id ccst_ab-cd/)
  assert(!referenceHint([], 'ccst_ab-cd\nopen').includes('open'))
  assert.match(referenceHint(['r1', 'r2'], 'ccst_ab-cd'), /r1、r2/)
  assert(!referenceHint([]).includes('已确认'))
})
test('造型以导入后复核的实际修订为准，不沿用淘汰图和早期备注', () => {
  const rec = (tool, result, args = {}) => ({
    tool,
    run: 'r',
    block: 'b',
    detail: { arguments: args, result: JSON.stringify(result) },
  })
  const { research: r } = studyFrom([
    rec('select_references', {
      purpose: 'character',
      selection_id: 'a',
      items: [
        { block: 'first', number: 2 },
        { block: 'other', number: 5 },
      ],
    }),
    rec(
      'import_web_images',
      {
        items: [
          { status: 'failed' },
          { status: 'imported', content_revision_id: 'ccrv_2', page_url: 'https://example.org/work' },
        ],
      },
      { selection_id: 'a' },
    ),
    rec('propose_character', { name: '旅人', references: ['old'], uses: ['错版'], question: '确定吗？' }),
    rec('propose_character', { name: '旅人', selection_id: 'a', references: ['ccrv_2'], uses: ['右肩甲'] }),
  ])
  assert.deepEqual(r.webInputs, { 'other/5': 'ccrv_2' })
  assert.equal(r.selection, 'a')
  assert.deepEqual(r.referenceUses, { ccrv_2: '右肩甲' })
  assert.equal(r.referenceURLs.ccrv_2, 'https://example.org/work')
  assert.equal(r.question, undefined)
})
