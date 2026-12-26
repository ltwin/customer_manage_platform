import assert from 'node:assert/strict'
import test from 'node:test'
import { roleBrief, studioGoal } from '../src/shootgeneration/brief.ts'

test('有角色的委托在确认画布卡后再聊创意，选定创意和空镜可直接继续', () => {
  const b = { subjects: '单人', character: true, theme: '可改写' }
  assert.ok(roleBrief(b))
  for (const task of ['idea', 'compose']) {
    const message = studioGoal(task, b, true)
    assert.match(message, /先准备角色卡.*建好画布角色卡后再提出拍法/)
    assert.doesNotMatch(message, /先给两种|等我选主图|先给两个/)
    const empty = { ...b, subjects: '空镜' }
    assert.ok(!roleBrief(empty))
    assert.doesNotMatch(studioGoal(task, empty, true), /建卡|角色卡|试摆|立绘/)
  }
  assert.match(studioGoal('compose', b, true), /沿用选定创意/)
  assert.ok(!roleBrief({ subjects: '单人' }))
})

import { studyFrom } from '../src/shootroom/study.ts'
import { researchedRole, withSheet, matchingRole } from '../src/shootgeneration/role.ts'
const studyRecord = (tool, out, args = {}) => ({
  tool,
  run: 'turn',
  block: tool,
  detail: { arguments: args, result: JSON.stringify(out) },
})
test('已读资料预填角色卡，考据素材、推演和正式参考分开，换风格保留原组', () => {
  const { research: r } = studyFrom([
    studyRecord('read_webpage', { success: true, has_body: true }, { url: 'https://example.com/source' }),
    studyRecord('import_web_images', {
      items: [
        { status: 'imported', content_revision_id: 'front', page_url: 'https://example.com/front' },
        { status: 'imported', content_revision_id: 'wrong', page_url: 'https://example.com/wrong' },
      ],
    }),
    studyRecord('propose_character', {
      name: '旅人',
      ip: '旷野',
      variant: '巡林',
      style: 'cg',
      appearance: '棕发，深蓝外套',
      references: ['front'],
      missing: '背面待核对',
      after_confirm: 'idea',
      facts: '现场二十分钟',
      question: '是这件吗？',
    }),
  ])
  const original = researchedRole(r)
  assert.equal(original.appearance, '棕发，深蓝外套')
  assert.deepEqual(original.views, [])
  assert.equal(r.after, 'idea')
  assert.equal(r.question, '是这件吗？')
  assert.deepEqual(original.sources, [{ content_revision_id: 'front' }])
  assert.ok(!JSON.stringify(original).includes('wrong'))
  assert.ok(!JSON.stringify(original).includes('现场二十分钟'))
  assert.deepEqual(original.source_urls, ['https://example.com/front', 'https://example.com/source'])
  const sheet = withSheet(original, 'sheet', 'cg', true, r.missing)
  assert.equal(sheet.views[0].view, 'turnaround')
  assert.equal(sheet.views[0].provenance, 'generated')
  assert.match(sheet.views[0].note, /背面待核对/)
  const more = withSheet(original, 'photo', 'realistic', false, '', sheet)
  assert.equal(sheet.style_groups, undefined)
  assert.equal(more.views[0].content_revision_id, 'sheet')
  assert.equal(more.style_groups[0].views[0].content_revision_id, 'photo')
  assert.throws(() => withSheet(original, 'sheet', 'realistic', true, '', sheet))
  const node = {
    metadata: { type_key: 'core.character' },
    status: {},
    content: { payload: { character: more } },
  }
  assert.ok(matchingRole([node], r))
  assert.equal(matchingRole([node], { ...r, variant: '常服' }), undefined)
  assert.equal(matchingRole([node], { ...r, style: 'cel' }), undefined)
})

import {
  changeModel,
  updateParameter,
  styledPrompt,
  promptStyle,
  fromOffer,
  priceText,
  inputIssue,
  withReferences,
} from '../src/shootgeneration/parameters.ts'
test('生成草稿是原生模型目录的投影，隐藏无关参数并保留手写和图片顺序', () => {
  const field = (key, options, modes) => ({
    key,
    label: key,
    type: 'string',
    options,
    modes,
    default: options[0],
  })
  const video = {
    key: 'v',
    parameters: [
      field('generation_mode', ['reference', 'frames']),
      field('aspect_ratio', ['16:9', '4:3'], ['reference']),
      field('duration', ['5', '6', '7']),
      field('resolution', ['2K', '768P']),
    ],
  }
  const image = {
    key: 'i',
    parameters: [field('quality', ['low', 'medium', 'high']), field('resolution', ['1K', '2K', '4K'])],
  }
  const p = withReferences(
    { model_key: 'old', parameters: { quality: 'max', resolution: '2K' }, text: '手改片段' },
    ['one', 'two'],
  )
  const change = changeModel(p, image)
  assert.match(change.notice, /不支持/)
  assert.deepEqual(change.prompt.parameters, { quality: 'high', resolution: '2K' })
  assert.equal(change.prompt.text, p.text)
  const f = updateParameter(
    { ...p, parameters: { aspect_ratio: '4:3', duration: '5', resolution: '2K' } },
    video,
    video.parameters[0],
    'frames',
  )
  assert.deepEqual(f.parameters, { duration: '5', resolution: '2K', generation_mode: 'frames' })
  assert.deepEqual(
    f.references.map((v) => v.content_revision_id),
    ['one', 'two'],
  )
  const c = { edges: [], node_inputs: [] }
  assert.equal(inputIssue(c, { id: 'x' }, f, video), '')
  assert.match(inputIssue(c, { id: 'x' }, withReferences(f, []), video), /首帧/)
  const cg = styledPrompt(styledPrompt(p, 'cel'), 'cg')
  assert.equal(cg.text, '设定图画风：半写实 CG\n手改片段')
  assert.equal(promptStyle(cg.text, 'cel'), 'cg')
  assert.doesNotMatch(priceText({ estimate_micros: null, currency: 'USD' }), /0/)
  assert.match(priceText({ estimate_micros: 40000, currency: 'USD' }), /0\.04/)
  assert.equal(
    fromOffer({ node_id: 'cwnode_fake', status: 'invented', purpose: 'media' }, 'r', 'b'),
    undefined,
  )
})

import { shotPlacement } from '../src/shootgeneration/placement.ts'
test('同镜结构、光影、成图连排，移动过的草稿和已有卡片都保持原位', () => {
  const root = (id, x, y, width = 300, height = 300) => ({ id, metadata: { x, y, width, height } })
  const scene = root('set', 100, 700, 380, 260)
  const output = root('out', 1296, 700)
  const place = (nodes, draft = output) => shotPlacement({ nodes }, scene, draft)
  const before = JSON.stringify([scene, output])
  const shot = place([scene, output])
  assert.deepEqual(shot, { x: 552, y: 700, step: 372 })
  assert.equal(shot.x + 2 * shot.step, output.metadata.x)
  const moved = root('out', -400, 1100)
  const held = root('manual', -810, 1100)
  assert.equal(place([scene, moved, held]).x, -28)
  const group = root('group', 1668, 700, 900, 600)
  const notes = root('notes', 551, 1200)
  const other = place([scene, output, group, notes])
  assert.ok(other.y >= 1572)
  assert.deepEqual(shotPlacement({ nodes: [scene] }, scene), { x: 552, y: 700, step: 372 })
  assert.equal(JSON.stringify([scene, output]), before)
})

import { sheetSource } from '../src/shootgeneration/sheetSource.ts'

function reviewFixture() {
  const image = (id) => ({
    id,
    metadata: { type_key: 'core.image' },
    status: { content_state: 'ready' },
    data: { content_revision_id: id + '-image' },
    content: { id: id + '-image', kind: 'image' },
  })
  const output = image('out')
  output.prompt = { draft_revision: '5', text: '下一版的文字' }
  output.data.selected_version_id = 'v2'
  Object.assign(output.status, {
    generation_state: 'succeeded',
    apply_state: 'applied',
    latest_execution_id: 'exec',
  })
  const ref = image('source')
  const base = { metadata: { type_key: 'core.character' }, status: {}, data: { content_revision_id: 'base' } }
  const c = { revision: '23', nodes: [image('other'), output, ref, base] }
  const a = {
    output: 'out',
    execution: 'exec',
    operation: { payload: { node_id: 'out', draft_revision: '3' } },
    role: {
      card: { sources: [{ content_revision_id: 'source-image' }] },
      research: { originalCard: 'base' },
    },
  }
  const v = {
    id: 'v2',
    node_id: 'out',
    content_revision_id: 'out-image',
    execution_id_snapshot: 'exec',
    inputs: [{ content_revision_id: 'source-image' }],
  }
  const versions = { selected_version_id: v.id, items: [v] }
  const check = () => sheetSource(c, a, 'out-image', versions)
  return { c, a, output, ref, base, v, versions, check }
}
test('生成后核对沿用提交时的图片，移动节点、增删无关素材和继续写提示词不影响', () => {
  const { c, output, ref, check } = reviewFixture()
  c.nodes.shift()
  c.nodes.push({ metadata: { type_key: 'core.text' } })
  c.revision = '24'
  output.metadata.x = 410
  ref.placement_revision = '26'
  assert.deepEqual(check(), { target: output, pictures: [ref] })
  assert.equal(output.prompt.text, '下一版的文字')
})
test('替换输出、固定旧主图、重新生成、参考丢失或角色卡变更均停止自动采用', () => {
  for (const change of [
    ({ output }) => {
      output.status.latest_execution_id = 'other'
    },
    ({ output }) => {
      output.status.active_execution_id = 'other'
    },
    ({ output }) => {
      output.status.apply_state = 'conflicted'
    },
    ({ output }) => {
      output.data.content_revision_id = 'other'
    },
    ({ output }) => {
      output.status.content_state = 'unavailable'
    },
    ({ a }) => {
      a.review = 'other'
    },
    ({ c }) => {
      c.archived = true
    },
    ({ c }) => {
      c.nodes.splice(2, 1)
    },
    ({ base }) => {
      base.data.content_revision_id = 'new-card'
    },
    ({ ref }) => {
      ref.content.id = ref.data.content_revision_id = 'replacement'
    },
    ({ versions }) => {
      versions.selected_version_id = 'v1'
    },
    ({ v }) => {
      v.execution_id_snapshot = 'older'
    },
    ({ v }) => {
      v.inputs[0].content_revision_id = 'other-image'
    },
  ]) {
    const t = reviewFixture()
    change(t)
    assert.ok(t.check().issue, String(change))
  }
})
