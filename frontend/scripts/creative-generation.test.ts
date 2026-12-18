import test from 'node:test'
import assert from 'node:assert/strict'
import {
  activeGenerationMode,
  applyGenerationMode,
  assertGenerationSnapshot,
  consecutiveIntegerOptions,
  defaultModelKeyForNode,
  eligibleCanvasReferenceNodes,
  emptyNodeRatio,
  emptyNodePreviewSize,
  framesReferenceAnalysis,
  framesReferenceBadges,
  generationSummary,
  isPromptDraftDirty,
  optionLabel,
  parameterValue,
  promptFromNode,
  supportsPromptPanel,
  visibleParameters,
  type GenerationCatalog,
  type GenerationParameter,
} from '../src/creative-canvas/editor/generation.ts'
import { acceptsCharacterReference } from '../src/creative-canvas/editor/assetPlacement.ts'
import type { Canvas, CanvasNode } from '../src/creative-canvas/editor/api.ts'

function fixture(): Canvas {
  const node: CanvasNode = {
    id: 'n',
    parent_id: null,
    placement_revision: '1',
    data_revision: '1',
    metadata: {
      type_key: 'core.text',
      type_version: 1,
      title: '文字',
      intent: '',
      x: 0,
      y: 0,
      width: 260,
      height: 160,
      z_order: 0,
    },
    data: {
      schema_version: 1,
      config: {},
      content_id: null,
      content_revision_id: null,
      selected_version_id: null,
      document_id: null,
    },
    status: {
      content_state: 'empty',
      generation_state: 'idle',
      active_execution_id: null,
      latest_execution_id: null,
      status_revision: '1',
    },
    capabilities: { actions: ['edit'], prompt_mode: 'generate' },
    prompt: null,
  }
  return {
    id: 'c',
    project_id: 'p',
    project_name: '创作',
    project_revision: '1',
    archived: false,
    revision: '1',
    topology_revision: '1',
    nodes: [node],
    edges: [],
    node_inputs: [],
    changes: [],
    object_states: [],
  }
}
test('生成必须固定保存后的草稿revision与点击时作品读集', () => {
  const before = fixture(),
    fresh = structuredClone(before)
  fresh.nodes[0].prompt = {
    draft_id: 'd',
    draft_revision: '1',
    action_key: 'gateway.generation',
    model_key: 'm',
    text: '描述',
    parameters: {},
    references: [],
  }
  assert.equal(assertGenerationSnapshot(before, fresh, 'n', '1').id, 'n')
  fresh.nodes[0].prompt.draft_revision = '2'
  assert.throws(
    () => assertGenerationSnapshot(before, fresh, 'n', '1'),
    /提示词已变化/,
  )
  fresh.nodes[0].prompt.draft_revision = '1'
  fresh.nodes[0].data_revision = '2'
  assert.throws(() => assertGenerationSnapshot(before, fresh, 'n', '1'), /节点/)
})
test('草稿参数与引用拷贝，编辑不修改服务端快照', () => {
  const c = fixture()
  c.nodes[0].prompt = {
    draft_id: 'd',
    draft_revision: '1',
    action_key: 'gateway.generation',
    model_key: 'm',
    text: '描述',
    parameters: { count: 2 },
    references: [],
  }
  const d = promptFromNode(c, c.nodes[0])
  d.parameters.count = 3
  d.text = 'changed'
  assert.equal(c.nodes[0].prompt.parameters.count, 2)
  assert.equal(c.nodes[0].prompt.text, '描述')
})
test('整数不允许悄悄丢精度，零和false不会变为默认值', () => {
  const field = {
    key: 'count',
    label: '数量',
    type: 'integer' as const,
    required: true,
    options: [],
  }
  assert.equal(parameterValue(field, '0'), 0)
  assert.equal(parameterValue(field, ''), undefined)
  assert.throws(() => parameterValue(field, '9007199254740993'))
  assert.throws(() => parameterValue(field, '1.5'))
  assert.equal(parameterValue({ ...field, type: 'boolean' }, 'false'), false)
})

test('明确的生成配置冲突可解除队列，失联后的原操作仍保持身份', async () => {
  const { SaveQueue } = await import('../src/creative-canvas/editor/queue.ts')
  const { emptyJournal } =
    await import('../src/creative-canvas/editor/journal.ts')
  for (const rejectionCode of [
    'creative_generation_conflict',
    'creative_generation_parameters',
    'creative_budget_exceeded',
    'creative_generation_facts_pending',
    'creative_generation_unavailable',
    'creative_action_unavailable',
  ])
    for (const uncertain of [false, true]) {
      const sent: { operation: string; body: string }[] = []
      const q = new SaveQueue(
        { load: async () => emptyJournal(), save: async () => {} },
        {
          send: async (job) => {
            sent.push({ operation: job.operation, body: job.body })
            throw Object.assign(new Error('configuration changed'), {
              status: uncertain && sent.length === 1 ? 503 : 409,
              code:
                uncertain && sent.length === 1 ? 'unavailable' : rejectionCode,
            })
          },
          lookup: async () => {
            throw Object.assign(new Error('not found'), { status: 404 })
          },
        },
        () => {},
      )
      await q.load()
      await q.enqueue('/canvases/c/executions', {
        configuration_revision: 'old',
      })
      if (uncertain) {
        assert.equal(q.value.job?.state, 'unknown')
        await q.flush(true)
        assert.deepEqual(sent[0], sent[1])
      }
      assert.equal(q.value.job?.state, 'rejected')
      // 工作区据此让模型目录失效（首次提交与恢复原操作两条路径）。
      assert.equal(q.value.job?.code, rejectionCode)
      await q.dismissRejected()
      assert.equal(q.value.job, null)
    }
})

test('组节点与不可写提示词的节点不弹出生成面板', () => {
  const base = fixture().nodes[0]!
  const nodeWith = (type_key: string, prompt_mode: string): CanvasNode => ({
    ...base,
    metadata: { ...base.metadata, type_key },
    capabilities: { ...base.capabilities, prompt_mode },
  })
  for (const type of [
    'core.text',
    'core.link',
    'core.image',
    'core.video',
    'core.audio',
  ]) {
    assert.equal(supportsPromptPanel(nodeWith(type, 'draft')), true, type)
  }
  for (const mode of ['scope', 'draft', 'unavailable']) {
    assert.equal(
      supportsPromptPanel(nodeWith('core.group', mode)),
      false,
      `core.group:${mode}`,
    )
  }
  assert.equal(
    supportsPromptPanel(nodeWith('core.character', 'unavailable')),
    false,
  )
  assert.equal(
    supportsPromptPanel(nodeWith('core.scene', 'unavailable')),
    false,
  )
})

test('提示词草稿仅在相对服务端发生实质变更时触发自动保存', () => {
  const c = fixture()
  const n = c.nodes[0]!
  const empty = promptFromNode(c, n)
  assert.equal(isPromptDraftDirty(n, empty), false)
  assert.equal(isPromptDraftDirty(n, { ...empty, text: '逆光人像' }), true)
  assert.equal(isPromptDraftDirty(n, { ...empty, model_key: 'm' }), true)
  assert.equal(
    isPromptDraftDirty(n, { ...empty, parameters: { count: 2 } }),
    true,
  )
  n.prompt = {
    draft_id: 'd',
    draft_revision: '1',
    action_key: 'gateway.generation',
    model_key: 'm',
    text: '逆光人像',
    parameters: { count: 2, quality: 'high' },
    references: [],
  }
  const same = promptFromNode(c, n)
  assert.equal(
    isPromptDraftDirty(n, {
      ...same,
      parameters: { quality: 'high', count: 2 },
    }),
    false,
  )
  assert.equal(isPromptDraftDirty(n, { ...same, text: '窗边柔光' }), true)
  assert.equal(
    isPromptDraftDirty(n, { ...same, parameters: { count: 3, quality: 'high' } }),
    true,
  )
})

test('视频与图片参数摘要、模式切换、滑块判定及 adaptive 清晰度联动正确', () => {
  const h3Fields: GenerationParameter[] = [
    { key: 'generation_mode', label: '生成方式', type: 'string', required: false, options: ['reference', 'frames'], default: 'reference' },
    { key: 'aspect_ratio', label: '比例', type: 'string', required: false, options: ['adaptive', '16:9', '21:9'], default: '16:9', modes: ['reference'] },
    { key: 'resolution', label: '清晰度', type: 'string', required: false, options: ['768P', '2K'], default: '2K' },
    { key: 'duration', label: '时长', type: 'string', required: false, options: ['5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15'], default: '5' },
  ]
  const imgFields: GenerationParameter[] = [
    { key: 'aspect_ratio', label: '比例', type: 'string', required: false, options: ['auto', '1:1'], default: '1:1' },
    { key: 'resolution', label: '清晰度', type: 'string', required: false, options: ['1K', '2K'], default: '2K' },
    { key: 'count', label: '生成数量', type: 'integer', required: false, options: ['1'], default: '1' },
  ]
  assert.equal(optionLabel('duration', '5'), '5秒')
  assert.equal(optionLabel('aspect_ratio', 'adaptive'), '自适应')
  assert.equal(optionLabel('generation_mode', 'reference'), '全能参考')
  assert.equal(optionLabel('generation_mode', 'frames'), '首尾帧')
  assert.equal(activeGenerationMode(h3Fields, {}), 'reference')
  assert.equal(activeGenerationMode(h3Fields, { generation_mode: 'frames' }), 'frames')
  assert.deepEqual(
    visibleParameters(h3Fields, { generation_mode: 'frames' }).map((f) => f.key),
    ['generation_mode', 'resolution', 'duration'],
  )
  // 切换模式保留公共参数（清晰度/时长），清理新模式不适用的 aspect_ratio。
  assert.deepEqual(
    applyGenerationMode(h3Fields, { aspect_ratio: '21:9', resolution: '768P', duration: '8' }, 'frames'),
    { generation_mode: 'frames', resolution: '768P', duration: '8' },
  )
  assert.deepEqual(consecutiveIntegerOptions(['5', '6', '7', '8']), { min: 5, max: 8 })
  assert.equal(consecutiveIntegerOptions(['5', '10']), null)
  assert.equal(generationSummary(h3Fields, {}), '全能参考 · 16:9 · 2K · 5秒')
  assert.equal(
    generationSummary(h3Fields, { aspect_ratio: 'adaptive', resolution: '768P', duration: '6' }),
    '全能参考 · 自适应 · 768P · 6秒',
  )
  assert.equal(
    generationSummary(h3Fields, { generation_mode: 'frames', resolution: '768P', duration: '8' }),
    '首尾帧 · 768P · 8秒',
  )
  assert.equal(generationSummary(imgFields, { aspect_ratio: 'auto', resolution: '2K', count: 1 }), '自动 · 1张')
})

test('空视频节点比例解析由目录 modes 驱动，覆盖默认 16:9、adaptive 与首尾帧随首帧', () => {
  const catalog: GenerationCatalog = {
    disabled_reason: '',
    models: [
      {
        configuration_revision: 'v1',
        key: 'minimax-h3',
        label: 'MiniMax H3',
        kind: 'video',
        parameters: [
          { key: 'generation_mode', label: '生成方式', type: 'string', required: false, options: ['reference', 'frames'], default: 'reference' },
          { key: 'aspect_ratio', label: '比例', type: 'string', required: false, options: ['adaptive', '16:9'], default: '16:9', modes: ['reference'] },
          { key: 'resolution', label: '清晰度', type: 'string', required: false, options: ['768P', '2K'], default: '2K' },
          { key: 'duration', label: '时长', type: 'string', required: false, options: ['5'], default: '5' },
        ],
      },
      {
        // 未来模型（如首尾帧仍支持宽高比）无 modes 限制时，切首尾帧仍保留比例，验证零前端硬编码。
        configuration_revision: 'v1',
        key: 'seedance-mock',
        label: 'Seedance Mock',
        kind: 'video',
        parameters: [
          { key: 'generation_mode', label: '生成方式', type: 'string', required: false, options: ['reference', 'frames'], default: 'reference' },
          { key: 'aspect_ratio', label: '比例', type: 'string', required: false, options: ['16:9', '9:16'], default: '16:9' },
        ],
      },
    ],
  }
  const base = fixture().nodes[0]!
  base.prompt = {
    draft_id: 'd',
    draft_revision: '1',
    action_key: 'gateway.generation',
    model_key: 'minimax-h3',
    text: '镜头',
    parameters: { aspect_ratio: '16:9' },
    references: [],
  }
  assert.equal(emptyNodeRatio(base, { model_key: 'minimax-h3', parameters: {} }, catalog), '16:9')
  assert.equal(emptyNodeRatio(base, { model_key: 'minimax-h3', parameters: { aspect_ratio: 'adaptive' } }, catalog), 'adaptive')
  // 同模型切到首尾帧模式时立即返回 first_frame（即使旧草稿残存 aspect_ratio 也被 modes 过滤）。
  assert.equal(emptyNodeRatio(base, { model_key: 'minimax-h3', parameters: { generation_mode: 'frames' } }, catalog), 'first_frame')
  assert.equal(emptyNodeRatio(base, { model_key: 'seedance-mock', parameters: { generation_mode: 'frames' } }, catalog), '16:9')
  // 新建尚未保存提示词的节点默认选中同类型首个模型，空节点比例随之回落到该模型默认值。
  const freshVideo: CanvasNode = {
    ...fixture().nodes[0]!,
    metadata: { ...fixture().nodes[0]!.metadata, type_key: 'core.video' },
    prompt: null,
  }
  assert.equal(defaultModelKeyForNode(freshVideo, catalog), 'minimax-h3')
  assert.equal(emptyNodeRatio(freshVideo, undefined, catalog), '16:9')
  // 已有保存提示词（含原模型下架）与无匹配模型的节点不覆盖或误选。
  assert.equal(defaultModelKeyForNode(base, catalog), '')
  assert.equal(defaultModelKeyForNode(fixture().nodes[0]!, catalog), '')
  assert.equal(defaultModelKeyForNode(freshVideo, null), '')
})

test('窄空节点选 21:9 严格兜底最小高度 100 且角色卡放行视频节点', () => {
  const base = fixture().nodes[0]!
  const video = (width: number) => ({
    ...base,
    metadata: { ...base.metadata, type_key: 'core.video', width, height: width },
  })
  assert.deepEqual(emptyNodePreviewSize(video(160), '21:9'), { width: 233, height: 100 })
  assert.deepEqual(emptyNodePreviewSize(video(300), '16:9'), { width: 300, height: 169 })
  assert.equal(emptyNodePreviewSize(video(300), 'adaptive'), null)
  assert.equal(acceptsCharacterReference('core.video'), true)
  assert.equal(acceptsCharacterReference('core.image'), true)
  assert.equal(acceptsCharacterReference('core.text'), false)
})

test('首尾帧参考分析遇到未加载直接引用或未知视角角色卡时停止猜标，已知双视角正常标首尾帧', () => {
  const c = fixture()
  const imgNode: CanvasNode = {
    ...c.nodes[0]!,
    id: 'img-1',
    metadata: { ...c.nodes[0]!.metadata, type_key: 'core.image' },
  }
  const nodes = [c.nodes[0]!, imgNode]

  // 1. 直接修订未加载（无 source 且无 content，可能是文本修订）+ 一张已连接图片：必须停止猜标，不误标文本为首帧、图片为尾帧。
  const unknownThenImage = framesReferenceAnalysis(
    true,
    [
      { key: '0:0', kind: 'image', sourceID: 'rev-text-unloaded', revisionID: 'rev-text-unloaded' },
      { key: '2:e1', kind: 'image', sourceID: 'img-1', revisionID: 'rev-img-1' },
    ],
    nodes,
  )
  assert.equal(unknownThenImage.badges.size, 0)
  assert.equal(unknownThenImage.uncertain, true)

  // 2. 已加载正文的双视角角色卡（即使缺少 asset.character 摘要），仍可从 payload 解析 2 视角并标「首帧/尾帧」。
  const cardBadges = framesReferenceBadges(
    true,
    [
      {
        key: '0:card',
        kind: 'character',
        sourceID: 'rev-card',
        revisionID: 'rev-card',
        content: {
          id: 'rev-card',
          content_id: 'cid-card',
          kind: 'character',
          schema_version: 1,
          payload: {
            character: {
              name: '芙宁娜',
              appearance: '蓝白礼服',
              views: [
                { content_revision_id: 'v1', view: 'front' },
                { content_revision_id: 'v2', view: 'side' },
              ],
            },
          },
          media: [],
          truncated: false,
        },
      },
    ],
    nodes,
  )
  assert.equal(cardBadges.get('0:card'), '首帧/尾帧')

  // 3. 已连接文本节点 + 已连接图片节点：跳过文本，唯一图片标「首帧」；非图片媒体置 hasNonImageMedia。
  const textThenImage = framesReferenceAnalysis(
    true,
    [
      { key: '2:e-text', kind: 'text', sourceID: 'n', revisionID: 'rev-t' },
      { key: '2:e-img', kind: 'image', sourceID: 'img-1', revisionID: 'rev-i' },
    ],
    nodes,
  )
  assert.equal(textThenImage.badges.get('2:e-text'), undefined)
  assert.equal(textThenImage.badges.get('2:e-img'), '首帧')
  assert.equal(textThenImage.imageCount, 1)
  assert.equal(textThenImage.hasNonImageMedia, false)
})

test('从画布添加参考按模式与环路过滤候选节点', () => {
  const c = fixture()
  const base = c.nodes[0]!
  const videoNode: CanvasNode = { ...base, id: 'vid', metadata: { ...base.metadata, type_key: 'core.video' } }
  const imgReady: CanvasNode = {
    ...base,
    id: 'img-ok',
    metadata: { ...base.metadata, type_key: 'core.image' },
    content: { id: 'r1', content_id: 'c1', kind: 'image', schema_version: 1, payload: {}, media: [], truncated: false },
  }
  const imgEmpty: CanvasNode = { ...base, id: 'img-empty', metadata: { ...base.metadata, type_key: 'core.image' }, content: null }
  const imgDownstream: CanvasNode = { ...imgReady, id: 'img-down' }
  const audioReady: CanvasNode = {
    ...base,
    id: 'aud-ok',
    metadata: { ...base.metadata, type_key: 'core.audio' },
    content: { id: 'r2', content_id: 'c2', kind: 'audio', schema_version: 1, payload: {}, media: [], truncated: false },
  }
  const char3: CanvasNode = {
    ...base,
    id: 'char-3',
    metadata: { ...base.metadata, type_key: 'core.character' },
    character: { name: '三视角', cover_revision_id: 'r1', view_count: 3 },
    content: { id: 'r3', content_id: 'c3', kind: 'character', schema_version: 1, payload: {}, media: [], truncated: false },
  }
  const canvas = {
    nodes: [videoNode, imgReady, imgEmpty, imgDownstream, audioReady, char3],
    edges: [
      { id: 'e-down', source_node_id: 'vid', target_node_id: 'img-down', source_port: 'output', target_port: 'reference', role: 'reference' as const, ordinal: 0, revision: '1' },
    ],
  }
  // 全能参考：允许非空图、音频、角色卡，排除自身、空节点与下游会成环的节点。
  assert.deepEqual(
    eligibleCanvasReferenceNodes(canvas, videoNode, { framesOnly: false }).map((n) => n.id),
    ['img-ok', 'aud-ok', 'char-3'],
  )
  // 首尾帧（剩余 1 槽）：只允许图片（排除音频与 3 视角角色卡），支持上传中的图片节点。
  assert.deepEqual(
    eligibleCanvasReferenceNodes(canvas, videoNode, { framesOnly: true, remainingFrames: 1, uploadingNodeIDs: new Set(['img-empty']) }).map((n) => n.id),
    ['img-ok', 'img-empty'],
  )
})
