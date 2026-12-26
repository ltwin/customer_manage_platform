import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { applyOps } from '../src/creative-scene/state/apply.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { frameEdges } from '../src/shootroom/geometry.ts'
import { frameSignature } from '../src/shootdemo/facts.ts'
import { atFrame } from '../src/creative-scene/rig/relations.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import {
  characterViewerSlides,
  missingViews,
  setViews,
  viewGroups,
} from '../src/creative-canvas/assets/character.ts'
import { looksOn, pinnedIn } from '../src/shootroom/looks.ts'
import { contactSheet, requestedTake } from '../src/shootroom/takes.ts'
import { savedConditions, briefField, studyLabel } from '../src/shootroom/resume.ts'
import { sameOutfit, linkTo, studyFrom, suggestedCard } from '../src/shootroom/study.ts'
import { family, primaryShots, variantLabel } from '../src/shootroom/order.ts'
import { compose } from './shot-series.mjs'
import { resolveFrame } from './scene-grip.mjs'
import { fixture, actors, lens, trial, slate, scoutLayout } from './shoot14-fixtures.mjs'

const markers = ['a', 'b', 'c'].map((id, i) => ({
  id,
  frame: i * 24,
  name: '同名的镜头',
  camera_object_id: 'cam' + id,
}))
const record = (tool, args, data) => ({
  tool,
  run: 'r',
  block: 'block',
  detail: { arguments: args, result: JSON.stringify(data) },
})
const view = (id, rev, mode = 'clay', doc = 'd') =>
  record(
    'render_view',
    { document_id: doc, shot: id, mode },
    { scene_revision: rev, content_revision_id: id + rev + mode },
  )
test('画面出界量按所在方向分别计算，取最远的道具端点，裁切面之外不猜方向', () => {
  assert.equal(
    frameEdges([
      [0, 0],
      [100, 100],
    ]),
    '',
  )
  assert.equal(
    frameEdges([
      [-5.44, 40],
      [-7, 120],
    ]),
    '左侧出画 7%、下侧出画 20%',
  )
  assert.equal(frameEdges([[100.03, -2.19]]), '右侧出画 <0.1%、上侧出画 2.2%')
  assert.equal(frameEdges(['behind']), '超出相机取景范围')
})

test('消息回看使用实际来源、模式、版本和标记，不靠名称、顺序或当前画布选中项', () => {
  const create = record(
    'compose_shots',
    { document_id: 'd', design_json: '{"shots":[{"actors":[{"mirror":true}]}]}' },
    {
      revision: 2,
      shots: markers.map((marker) => ({
        marker,
        intent: '动作意图',
        actors: [{ object_id: 'hero', pose_id: 'p' }],
      })),
    },
  )
  const inputs = [create, ...[2, 3, 4].flatMap((v) => markers.map((m) => view(m.id, v)))]
  const result = contactSheet(inputs)
  assert.equal(result.length, 3)
  assert.equal(result[1].takes.length, 3)
  assert.deepEqual(
    result.map((s) => s.takes.at(-1).image),
    ['a4clay', 'b4clay', 'c4clay'],
  )
  assert.equal(result[0].takes.at(-1).bases[0].mirror, true)
  assert.equal(result[0].takes.at(-1).beat, '动作意图')
  assert.equal(contactSheet([...inputs, view('', 5), view('b', 3), view('b', 4, 'lit')])[1].takes.length, 4)
  assert.equal(contactSheet([...inputs, view('b', 4, 'clay', 'other')]).length, 4)
  assert.equal(
    contactSheet([
      record(
        'render_view',
        { document_id: 'd', preset: 'side' },
        { scene_revision: 2, content_revision_id: 'image' },
      ),
    ]).length,
    0,
  )
})
test('只讨论布光，没有生成截图也能定位委托时的精确镜头。拒绝无场景标签或多来源歧义', () => {
  const ref = {
    type: 'scene_ref',
    scene: { document_id: 'cwdoc_one', revision: 9, objects: [{ id: 'sobj_cam' }] },
  }
  const text = {
    type: 'text',
    text: '本次只针对「画外」 · 24 帧 · v8（场景 cwdoc_one，分镜 smk_test，相机 sobj_cam，结构）。',
  }
  assert.equal(requestedTake([ref, text]).marker, 'smk_test')
  assert.equal(requestedTake([ref, text]).revision, '8')
  assert.equal(requestedTake([text]), undefined)
  assert.equal(requestedTake([ref, ref, text]), undefined)
  assert.equal(
    requestedTake([ref, { ...text, text: text.text.replace('sobj_cam', 'sobj_wrong') }]),
    undefined,
  )
  assert.equal(requestedTake([ref, { ...text, text: text.text.replace('v8', 'v99') }]), undefined)
})
test('资料、影像候选、创作提案各自保留出处。仅有摘要、失败、无检索和无可信链接可区分', () => {
  assert.equal(studyFrom([]).research, undefined)
  assert.equal(studyFrom([record('search_web', {}, { results: [] })]).research.failed, false)
  assert.equal(studyFrom([record('search_web', {}, { success: false })]).research.failed, true)
  const A = 'https://example.com/notes'
  const r = studyFrom([
    record('search_web', {}, { results: [{ url: A }, { url: 'https://example.org/summary' }] }),
    record('read_webpage', { url: A }, { success: true, title: '角色设定', has_body: true }),
    record(
      'search_images',
      {},
      {
        items: [
          { image_url: 'javascript:alert(1)' },
          { image_url: 'https://example.com/a.jpg', page_url: A },
        ],
      },
    ),
    record(
      'propose_character',
      {},
      {
        name: '测试角色',
        variant: '常服',
        facts: '已有设定',
        appearance: '红色外套',
        style: 'cel',
        performance: '背向门口',
        picks: [2],
      },
    ),
  ]).research
  assert.deepEqual(
    r.sources.map((x) => x.read),
    [true, false],
  )
  assert.equal(r.batches[0].hits.length, 1)
  assert.equal(r.batches[0].hits[0].number, 2)
  assert.equal(r.batches[0].hits[0].pick, true)
  assert.equal(linkTo('file:///var/tmp/a'), '')
  assert.equal(linkTo('https://name:secret@example.com/'), '')
  const c = suggestedCard(r, [A, A])
  assert.deepEqual(c.source_urls, [A])
  assert.deepEqual(c.views, [])
  assert.equal(r.appearance, '红色外套')
  assert.equal(c.appearance, '', '造型特征由摄影师选入，现场约束不随提案自动填入角色卡')
  assert.ok(!JSON.stringify(c).includes(r.performance))
})
test('原卡依然只有默认组。换风格和切换默认组不混用修订，原始素材不成为渲染引用', () => {
  const image = (id, view = 'front') => ({ content_revision_id: id, view })
  const basic = {
    name: 'A',
    variant: '常服',
    views: [image('front')],
    sources: [{ content_revision_id: 'source-only' }],
  }
  assert.equal(viewGroups(basic)[0].style, 'unclassified')
  const cg = setViews(basic, 'cg', [image('detail', 'side')])
  let edited = setViews(cg, 'realistic', [image('actual', 'turnaround')])
  edited = setViews(edited, 'cg', viewGroups(edited).find((x) => x.style === 'cg').views, true)
  assert.equal(edited.view_style, 'cg')
  assert.deepEqual(
    edited.views.map((x) => x.content_revision_id),
    ['detail'],
  )
  assert.equal(characterViewerSlides({ ...basic, ...edited }).at(-1).kind, 'source')
  assert.match(missingViews(edited.views), /正面、背面/)
  const node = {
    id: 'a',
    metadata: { type_key: 'core.character' },
    data: { content_revision_id: 'v1' },
    content: { kind: 'character', id: 'v1', payload: { character: { ...basic, ...edited } } },
  }
  const options = looksOn([node])
  assert.equal(options.length, 3)
  const pin = options[0].pin
  assert.equal(pinnedIn({ nodes: [node] }, 'detail', pin), true)
  assert.equal(pinnedIn({ nodes: [node] }, 'front', pin), false)
  assert.equal(pinnedIn({ nodes: [node] }, 'detail', { ...pin, angle: 'front' }), false)
  assert.equal(pinnedIn({ nodes: [{ ...node, data: { content_revision_id: 'v2' } }] }, 'detail', pin), false)
  assert.equal(pinnedIn({ nodes: [node] }, 'source-only'), false)
  assert.equal(viewGroups(setViews(edited, 'cg', [])).length, 2)
  assert.equal(basic.views[0].content_revision_id, 'front')
})
test('备选继承原镜号，选择它替换组内代表，同名主镜相互独立', () => {
  const variant = { ...markers[0], frame: 72, id: 'b-l', variant_of: 'b', variant_kind: 'light' }
  const all = [...markers, variant]
  assert.deepEqual(
    primaryShots(all, variant).map((x) => x.id),
    ['a', 'b-l', 'c'],
  )
  assert.equal(family(all, 'b-l'), 'b')
  assert.match(variantLabel(all, variant), /02 · 试灯/)
  assert.match(variantLabel([variant], variant), /原镜已移除/)
})
const apply = (scene, ops) => applyOps({ scene, title: '' }, ops).scene
const emptyShot = { name: 'empty', actors: [], camera: lens(38) }
test('既有布景不可被误当成空场景整组重写，混放、重号和未指明来源均拒绝', () => {
  const first = { cast: [], place: 'hall', shots: [emptyShot] }
  const base = slate()
  const result = compose({ target: base, design: first })
  const scene = apply(base, result.operations)
  assert.equal(scene.timeline.markers.length, 1)
  assert.throws(() => compose({ target: scene, design: first }), /已有布景/)
  const from = result.report.shots[0].marker.id
  assert.throws(
    () =>
      compose({ target: scene, design: { from, shots: [{ name: '错镜', camera: lens(40), light: {} }] } }),
    /只能指定/,
  )
  assert.throws(
    () => compose({ target: scene, design: { from, shots: [emptyShot], place: 'booth' } }),
    /布景/,
  )
  assert.throws(() => compose({ target: scene, design: { from: 'bad', shots: [emptyShot] } }), /标记/)
  assert.throws(() => compose({ target: slate(), design: { ...first, limits: { headwear_m: -1 } } }), /头顶/)
  const conflict = fixture()
  conflict.cast[1].id = 'a'
  assert.throws(() => compose({ target: slate(), design: conflict }), /唯一/)
})
const hasModel = existsSync(
  new URL('../../var/v9/builtin/models/' + builtinModel('body_female@1').glb.name, import.meta.url),
)
const rigTest = (name, task) =>
  test(name, { skip: !hasModel && process.env.SHOOT_REQUIRE_MODELS !== '1' }, task)
const actual = (scene, frame) => {
  const { solved } = resolveFrame({ source: scene, resolve_frame: frame })
  const byID = new Map(solved.map((o) => [o.id, o]))
  const raw = evaluateChannelsAt(scene, frame)
  return { ...raw, objects: raw.objects.map((o) => ({ ...o, ...byID.get(o.id) })) }
}
rigTest('勘景与真正要拍的空镜分开。保留手改与空镜，在同一布景加入人物', () => {
  const initial = slate()
  const layout = scoutLayout()
  const scouting = compose({ target: initial, design: layout })
  const scene = apply(initial, scouting.operations)
  assert.deepEqual(scouting.report.shots, [])
  assert.equal(scene.timeline.markers.length, 0)
  assert.ok(scene.objects.some((o) => o.camera && o.id === scouting.report.scout_camera))
  assert.throws(() => compose({ target: initial, design: { ...fixture(), layout_only: true } }), /只搭景/)
  assert.throws(() => compose({ target: scene, design: fixture() }), /已有内容/)
  const pillar = scene.objects.find((o) => o.primitive)
  pillar.transform.position[0] += 0.59
  scene.environment.sky.color = '#455366'
  const cast = { ...fixture(), place: 'existing' }
  assert.throws(() => compose({ target: scene, design: { ...cast, sky: '#999999' } }), /天空/)
  assert.throws(() => compose({ target: scene, design: { ...cast, blocks: [] } }), /大型/)
  const out = apply(scene, compose({ target: scene, design: cast }).operations)
  assert.equal(out.timeline.markers.length, 3)
  assert.deepEqual(out.objects.slice(0, scene.objects.length), scene.objects)
  assert.deepEqual(out.environment, scene.environment)
  const plate = apply(
    initial,
    compose({ target: initial, design: { ...layout, layout_only: false } }).operations,
  )
  const mark = plate.timeline.markers[0]
  assert.throws(() => compose({ target: plate, design: cast }), /保留已有空镜/)
  const spec = { ...cast, from: mark.id, append: true }
  const next = apply(plate, compose({ target: plate, design: spec }).operations)
  assert.equal(next.timeline.markers.length, 4)
  assert.equal(
    frameSignature(actual(plate, 0), mark.camera_object_id),
    frameSignature(actual(next, 0), mark.camera_object_id),
  )
  assert.equal(actual(next, 0).objects.filter((o) => o.model && o.visible).length, 0)
  assert.equal(actual(next, 24).objects.filter((o) => o.model && o.visible).length, 3)
  assert.throws(() => compose({ target: next, design: spec }), /已经有人物/)
})
rigTest('同款双人换位、武器换手。机位、亮暗版和动作备选不扰动原帧', () => {
  const target = slate()
  const design = fixture()
  const first = compose({ target, design })
  assert.equal(target.objects.length, 0)
  const scene = apply(target, first.operations)
  const main = scene.timeline.markers
  assert.deepEqual(
    main.map((x) => x.frame),
    [0, 24, 48],
  )
  assert.equal(scene.objects.filter((o) => o.model?.builtin === 'body_female@1').length, 2)
  const sword = scene.objects.find((o) => o.model?.builtin === 'cosplay_jian@1')
  const lead = first.report.roles.find((x) => x.id === 'a')
  assert.equal(atFrame(sword.bone_links, 24).actor_id, lead.actor)
  assert.notEqual(atFrame(sword.bone_links, 0).driver.bone, atFrame(sword.bone_links, 24).driver.bone)
  const second = compose({
    target: scene,
    design: {
      from: main[1].id,
      shots: [
        { name: '另一个角度', camera: lens(50) },
        trial('亮', 26),
        trial('暗', 7),
        {
          name: '握得更低',
          intent: '收势',
          adaptation: '沉肩',
          actors: [{ object_id: lead.actor, joints: { chest: { pitch: 12 } } }],
        },
      ],
    },
  })
  const variants = second.report.shots.map((x) => x.marker)
  assert.deepEqual(
    variants.map((x) => x.frame),
    [24, 72, 96, 120],
  )
  assert.ok(variants.every((x) => x.variant_of === main[1].id))
  const out = apply(scene, second.operations)
  for (const m of main) {
    const signature = (state) => frameSignature(actual(state, m.frame), m.camera_object_id)
    assert.equal(signature(out), signature(scene), m.name)
  }
  const figures = (state) =>
    state.objects.filter((o) => o.model).map((o) => [o.id, o.pose, o.transform, o.visible])
  const mid = actual(out, 24)
  for (const f of [72, 96]) {
    const state = actual(out, f)
    assert.deepEqual(figures(state), figures(mid))
    assert.equal(state.objects.filter((o) => o.light && o.visible).length, 1)
    assert.equal(out.timeline.markers.find((x) => x.frame === f).camera_object_id, main[1].camera_object_id)
  }
  assert.notDeepEqual(figures(actual(out, 120)), figures(mid))
  assert.notEqual(actual(out, 72).environment.sky.color, actual(out, 96).environment.sky.color)
  const view = second.report.shots[0]
  const owner = view.actors.findIndex((p) => p.object_id === lead.actor) + 1
  assert.ok(owner > 0)
  assert.ok(view.screen_percent[owner + '.prop_high'])
  assert.equal(view.screen_percent[(owner === 1 ? 2 : 1) + '.prop_high'], undefined)
})
rigTest('同底姿、同机位仍有不同的动作表达。保留整姿要有理由。实际实物长度进场景', () => {
  const base = { id: 'a', at: [0, 0, 0], pose_id: 'natural_stand@1' }
  const actor = actors()[0]
  const shot = (p) => ({
    name: '同名',
    intent: '看向威胁',
    adaptation: '重心与肩胯重设',
    camera: lens(46),
    actors: [p],
  })
  const design = {
    place: 'empty',
    limits: { props: 'available', headwear_m: 0.24 },
    cast: [{ id: 'a', name: '主角', model: 'female', prop: { kind: '直剑', hand: 'right', length_m: 1 } }],
    shots: [shot(base)],
  }
  const run = () => compose({ target: slate(), design })
  assert.throws(run, /资产原动作/)
  design.shots = [shot({ ...base, keep_reason: '明确照用原姿，便于同机位比对' })]
  assert.match(run().report.shots[0].actors[0].study.keep_reason, /明确照用/)
  design.shots = [
    shot({
      ...base,
      joints: { hips: { yaw: -9 }, chest: { pitch: 6 }, leftUpperArm: { abduct: 25 } },
      offset: [-0.07, -0.08, 0],
    }),
    shot({
      ...base,
      joints: { hips: { yaw: 14 }, chest: { pitch: 18 }, leftUpperArm: { raise: 46 } },
      offset: [0.11, -0.08, 0.12],
    }),
  ]
  const out = run()
  const [a, b] = out.report.shots
  assert.ok(a.actors[0].study.support_changed)
  assert.notDeepEqual(a.screen_percent['1.leftHand'], b.screen_percent['1.leftHand'])
  assert.ok(a.screen_percent['1.headwear'][1] < a.screen_percent['1.crown'][1])
  assert.ok(
    Math.abs(Math.hypot(...a.metres['1.prop_high'].map((v, i) => v - a.metres['1.prop_low'][i])) - 1) < 0.004,
  )
  design.shots = [shot({ ...actor, grip: { kind: '大剑' } })]
  assert.throws(run, /换武器/)
  design.shots = [shot(actor)]
  design.limits.props = 'none'
  assert.throws(run, /空手/)
})

test('相同名字不代表同一套造型，未确认版本时不能默认补入同名卡', () => {
  const q = { name: '角色A', ip: '故事', variant: '近卫' }
  const card = { name: 'A', aliases: ['角色Ａ'], ip: { name: '故事' }, variant: '近卫' }
  assert.ok(sameOutfit(q, card))
  for (const change of [{ variant: '术师' }, { variant: '' }, { ip: '另一部作品' }])
    assert.ok(!sameOutfit({ ...q, ...change }, card))
})
test('换浏览器沿用上次已发送的实物和点位，不带走本轮问题或被替换的卡', () => {
  const nodes = [{ metadata: { type_key: 'core.text' }, data: { content_revision_id: 'v2' }, id: 'n' }]
  const text = {
    type: 'text',
    text: '创意　角色出场\n场地　立柱长廊（hall）　远景\n携带实物，未说明的类型和规格先确认。\n现场限制　一盏灯\n成片目标　3 镜（备选另计）\n\n只给提案，先别搭景。',
  }
  const blocks = [{ type: 'skill_ref' }, { type: 'content_ref', ref_id: 'v1' }, text]
  const value = savedConditions(blocks, nodes)
  assert.equal(value.request, '')
  assert.equal(value.card, '')
  assert.equal(value.prop, '有实物')
  assert.equal(value.venue, 'hall')
  assert.equal(value.count, '3')
  assert.doesNotMatch(JSON.stringify(value), /别搭景/)
  assert.equal(savedConditions([text], nodes), undefined)
  assert.equal(savedConditions([...blocks, { type: 'content_ref', ref_id: 'v2' }], nodes).card, 'n')
})

test('多行创意、选定设定和仅有画布卡的委托也能恢复。创意中的换行不会改变实物选择', () => {
  const nodes = [{ metadata: { type_key: 'core.text' }, data: { content_revision_id: 'v1' }, id: 'n' }]
  const theme = '一段创意\n\n携带实物，只是讨论时写在卡片中的一句话'
  const research = '作品 · 主角\n资料要点　留白\n本次演绎　不动声色'
  const limits = '20 分钟\n摄影助理一人'
  const saved = (title, rev = 'v1') =>
    savedConditions(
      [
        { type: 'skill_ref' },
        { type: 'content_ref', ref_id: rev },
        {
          type: 'text',
          text: [
            title ? '创意　' + briefField(title) : '参考画布卡',
            '已确认空手，不添加手持物。',
            '现场限制　' + briefField(limits),
            studyLabel + '\n　' + briefField(research),
            '成片目标　3 镜（备选另计）',
            '',
            '请先别搭景',
          ].join('\n'),
        },
      ],
      nodes,
    )
  const value = saved(theme)
  assert.equal(value.theme, theme)
  assert.equal(value.limits, limits)
  assert.equal(value.research, research)
  assert.equal(value.prop, '空手')
  assert.equal(value.count, '3')
  assert.equal(saved('').card, 'n')
  assert.equal(saved('', '旧卡'), undefined)
  assert.doesNotMatch(JSON.stringify(value), /先别搭景/)
})

test('旧版的机位变换可以局部还原。全局天空类型改变后停止派生，保留新布景', () => {
  const target = slate()
  const base = apply(
    target,
    compose({ target, design: { cast: [], place: 'empty', shots: [emptyShot] } }).operations,
  )
  const next = structuredClone(base)
  const design = { from: base.timeline.markers[0].id, shots: [trial('试灯', 10)] }
  const moved = next.objects.find((o) => o.camera)
  moved.transform.position[0] += 0.27
  const alt = compose({ target: next, source: base, design })
  const scene = apply(next, alt.operations)
  const position = (scene, f) => evaluateChannelsAt(scene, f).objects.find((o) => o.camera).transform.position
  assert.deepEqual(position(scene, 0), position(next, 0))
  assert.deepEqual(position(scene, 24), position(base, 0))
  next.environment.sky = slate().environment.sky
  assert.throws(() => compose({ target: next, source: base, design }), /全局改变/)
  assert.equal(next.timeline.markers.length, 1)
})
