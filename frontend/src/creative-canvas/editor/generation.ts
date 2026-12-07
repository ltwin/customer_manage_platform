import type { components } from '../../api/schema'
import type { Canvas, CanvasNode } from './api.ts'
import type { ConfirmedPrompt } from './queue.ts'
import { nodeSizeLimits } from './outbox.ts'
import { cleanMentions } from './promptReferences.ts'

export type Prompt = components['schemas']['CreativeSavePromptPayload']
export type GenerationCatalog =
  components['schemas']['CreativeGenerationCatalog']
export type GenerationParameter =
  components['schemas']['CreativeGenerationParameter']
export type Versions = components['schemas']['CreativeNodeVersionPage']
export type Execution = components['schemas']['CreativeNodeExecution']
export type InputSource = components['schemas']['CreativeInputSource']

/**
 * 节点是否展示下方提示词生成面板。
 * 组节点、角色卡节点以及 prompt_mode 为 unavailable / scope 的节点都不弹出。
 */
export function supportsPromptPanel(node: CanvasNode): boolean {
  return (
    node.metadata.type_key !== 'core.group' &&
    node.metadata.type_key !== 'core.character' &&
    node.capabilities.prompt_mode !== 'unavailable' &&
    node.capabilities.prompt_mode !== 'scope'
  )
}

function stableParameters(value: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(value)
      .sort()
      .map((k) => [k, value[k]]),
  )
}

function normalizedReferences(
  refs: readonly {
    source_node_id?: string | null
    content_revision_id?: string | null
  }[],
) {
  return refs.map((r) => ({
    source_node_id: r.source_node_id ?? null,
    content_revision_id: r.content_revision_id ?? null,
  }))
}

/** 当前草稿是否与服务端已保存的 prompt 存在差异，需要自动同步。 */
export function isPromptDraftDirty(
  node: Pick<CanvasNode, 'prompt'>,
  prompt: Pick<Prompt, 'text' | 'model_key' | 'parameters' | 'references'>,
): boolean {
  const saved = node.prompt
  if (!saved) {
    return (
      prompt.text !== '' ||
      prompt.model_key !== '' ||
      Object.keys(prompt.parameters).length > 0 ||
      prompt.references.length > 0
    )
  }
  return (
    prompt.text !== saved.text ||
    prompt.model_key !== saved.model_key ||
    stableParameters(prompt.parameters) !== stableParameters(saved.parameters) ||
    JSON.stringify(normalizedReferences(prompt.references)) !==
      JSON.stringify(normalizedReferences(saved.references))
  )
}

export type PromptDraftEvaluation = {
  dirty: boolean
  conflict: boolean
  equivalentToSaved: boolean
  needsCleanupOnGenerate: boolean
  displayText: string
}

export type PromptEvaluationOptions = {
  /** 与队列回执原子同步、尚未被快照吸收的本机确认结果。 */
  confirmed?: ConfirmedPrompt | null
  /** 当前节点是否有本机 save_prompt 正在排队或发送中。 */
  inFlightSave?: boolean
}

/**
 * 计算节点的有效已保存提示词基线：
 * 若本机已收到更新的 save_prompt 确认回执且权威快照尚未追上，则以该确认结果作为有效基线，
 * 避免快照到达前输入框回退旧文或将已推进的本地基线误判为冲突。
 */
export function effectiveNodePrompt(
  node: Pick<CanvasNode, 'id' | 'prompt'>,
  confirmed?: ConfirmedPrompt | null,
): CanvasNode['prompt'] {
  const snapshotPrompt = node.prompt ?? null
  if (!confirmed) return snapshotPrompt
  const snapshotRev = snapshotPrompt
    ? BigInt(snapshotPrompt.draft_revision)
    : null
  const confirmedRev = BigInt(confirmed.draftRevision)
  if (snapshotRev !== null && snapshotRev >= confirmedRev) {
    return snapshotPrompt
  }
  return {
    draft_id: snapshotPrompt?.draft_id ?? '',
    draft_revision: confirmed.draftRevision,
    action_key: confirmed.prompt.action_key,
    model_key: confirmed.prompt.model_key,
    text: confirmed.prompt.text,
    parameters: confirmed.prompt.parameters,
    references: confirmed.prompt.references.map((r, idx) => ({
      id: `confirmed:${idx}`,
      node_id: node.id,
      slot: r.slot,
      ordinal: r.ordinal,
      role: r.role,
      source_node_id: r.source_node_id ?? null,
      content_revision_id: r.content_revision_id ?? null,
      revision: confirmed.draftRevision,
    })),
  }
}

/**
 * 统一评估提示词草稿状态：
 * - 无显式 local 草稿时绝不因 cleanMentions 展示态判脏（杜绝浏览幽灵保存）；
 * - 若服务端原文含失效 @ 引用但无 local 草稿，仅标记 needsCleanupOnGenerate 供显式生成前清理；
 * - 有本机 save_prompt 在途/排队中时：
 *   1) 绝不把撤回至旧正文误判为 equivalentToSaved（删除回旧文是更新的编辑意图，必须保留）；
 *   2) 绝不因自身 SSE 抢先推进快照而提前误报 conflict（等待本机操作回执判定）；
 * - expected_draft_revision 与有效基线不一致（且非本机在途）时标记 conflict，绝不自动清理或静默发送。
 */
export function evaluatePromptDraft(
  node: Pick<CanvasNode, 'prompt'> & { id?: string },
  local: Prompt | undefined,
  allowed: ReadonlySet<string>,
  options?: PromptEvaluationOptions,
): PromptDraftEvaluation {
  const savedPrompt = effectiveNodePrompt(
    { id: node.id ?? '', prompt: node.prompt },
    options?.confirmed,
  )
  const rawSavedText = savedPrompt?.text ?? ''
  const savedClean = cleanMentions(rawSavedText, allowed)
  if (!local) {
    return {
      dirty: false,
      conflict: false,
      equivalentToSaved: false,
      needsCleanupOnGenerate: savedClean !== rawSavedText,
      displayText: savedClean,
    }
  }
  const inFlightSave = !!options?.inFlightSave
  const conflict =
    !inFlightSave &&
    (local.expected_draft_revision ?? null) !==
      (savedPrompt?.draft_revision ?? null)
  const localClean = cleanMentions(local.text, allowed)
  const same =
    !conflict &&
    !inFlightSave &&
    !isPromptDraftDirty(
      { prompt: savedPrompt ? { ...savedPrompt, text: savedClean } : null },
      { ...local, text: localClean },
    )
  return {
    dirty: !conflict && !same,
    conflict,
    equivalentToSaved: same,
    needsCleanupOnGenerate: false,
    displayText: localClean,
  }
}

/**
 * 计算空图片/视频节点按画幅比例调整后的合法预览尺寸。
 * 复用 outbox.nodeSizeLimits 钳位宽度与最小高度（>= 100），
 * 避免如 300 宽选 4:1 算出高度 75 触发服务端 400，同时模型参数仍保留原比例值。
 * 若节点已有内容、非图片/视频、比例无效或尺寸未变化，返回 null。
 */
export function emptyNodePreviewSize(
  node: Pick<CanvasNode, 'content' | 'metadata' | 'data'>,
  aspectRatio: string,
): { width: number; height: number } | null {
  if (
    node.content ||
    node.data.content_revision_id ||
    !['core.image', 'core.video'].includes(node.metadata.type_key)
  )
    return null
  const parts = aspectRatio.split(':')
  if (parts.length !== 2) return null
  const w = Number(parts[0])
  const h = Number(parts[1])
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0)
    return null
  const width = Math.min(
    nodeSizeLimits.maxWidth,
    Math.max(nodeSizeLimits.minWidth, node.metadata.width),
  )
  const height = Math.max(
    nodeSizeLimits.minHeight,
    Math.round((width * h) / w),
  )
  if (
    Math.abs(width - node.metadata.width) < 1 &&
    Math.abs(height - node.metadata.height) < 1
  )
    return null
  return { width, height }
}

export function promptFromNode(canvas: Canvas, node: CanvasNode): Prompt {
  return {
    type: 'save_prompt',
    node_id: node.id,
    expected_draft_revision: node.prompt?.draft_revision ?? null,
    expected_topology_revision: canvas.topology_revision,
    // 读集仅在发包时基于最新画布现算，避免每次按键把整张画布的节点/边/输入序列化进草稿。
    read_set: [],
    action_key: 'gateway.generation',
    text: node.prompt?.text ?? '',
    model_key: node.prompt?.model_key ?? '',
    parameters: structuredClone(node.prompt?.parameters ?? {}),
    references: (node.prompt?.references ?? []).map((r) => ({
      slot: 'reference',
      ordinal: r.ordinal,
      role: 'reference',
      source_node_id: r.source_node_id,
      content_revision_id: r.content_revision_id,
    })),
  }
}

export function parameterValue(
  field: GenerationParameter,
  input: string,
): string | number | boolean | undefined {
  if (input === '') return undefined
  if (field.type === 'boolean') {
    if (!['true', 'false'].includes(input))
      throw new Error(`${field.label}格式不正确`)
    return input === 'true'
  }
  if (field.type === 'number' || field.type === 'integer') {
    const n = Number(input)
    if (
      !Number.isFinite(n) ||
      (field.type === 'integer' && !Number.isSafeInteger(n))
    )
      throw new Error(
        `${field.label}需要有效${field.type === 'integer' ? '整数' : '数值'}`,
      )
    return n
  }
  return input
}

export function generationReadSet(canvas: Canvas, nodeID: string) {
  const ids = new Set([nodeID])
  for (const r of canvas.node_inputs)
    if (r.node_id === nodeID && r.source_node_id) ids.add(r.source_node_id)
  for (const e of canvas.edges)
    if (e.target_node_id === nodeID) ids.add(e.source_node_id)
  return canvas.nodes
    .filter((n) => ids.has(n.id))
    .map((n) => ({
      kind: 'node' as const,
      id: n.id,
      data_revision: n.data_revision,
    }))
}

export const executionLabel = (state: string) =>
  ({
    idle: '尚未生成',
    queued: '等待生成',
    running: '正在生成',
    succeeded: '生成已完成',
    failed: '生成失败',
    cancelled: '已停止',
    reconciling: '结果待核实',
  })[state] ?? '状态待确认'

export function assertGenerationSnapshot(
  before: Canvas,
  fresh: Canvas,
  nodeID: string,
  revision: string,
) {
  const target = fresh.nodes.find((n) => n.id === nodeID)
  const previous = before.nodes.find((n) => n.id === nodeID)
  if (
    !target?.prompt ||
    target.prompt.draft_revision !== revision ||
    target.data_revision !== previous?.data_revision
  )
    throw new Error('节点或提示词已变化，请核对后再生成')
  const externalReferences = (c: Canvas) =>
    JSON.stringify(
      [
        ...c.edges
          .filter((e) => e.target_node_id === nodeID)
          .map((e) => `edge:${e.id}:${e.revision}`),
        ...c.node_inputs
          .filter((i) => i.node_id === nodeID && !i.draft_id)
          .map((i) => `input:${i.id}:${i.revision}`),
      ].sort(),
    )
  if (externalReferences(before) !== externalReferences(fresh))
    throw new Error('参考关系已变化，请核对后再生成')
  for (const ref of generationReadSet(fresh, nodeID)) {
    if (
      before.nodes.find((n) => n.id === ref.id)?.data_revision !==
      ref.data_revision
    )
      throw new Error('参考节点已变化，请核对后再生成')
  }
  return target
}

// 这些参数有专用控件；其余参数仍走通用表单，接入其他模型时不会丢参数。
export const imageParameterKeys = [
  'quality',
  'resolution',
  'background',
  'aspect_ratio',
  'count',
] as const

const optionLabels: Record<string, Record<string, string>> = {
  quality: {
    low: '低画质',
    medium: '标准画质',
    high: '高画质',
    xhigh: '超高画质',
    max: '最高画质',
  },
  background: { auto: '自动', opaque: '不透明', transparent: '透明背景' },
  aspect_ratio: { auto: '自动' },
}

export function optionLabel(key: string, value: string) {
  if (key === 'count') return `${value}张`
  return optionLabels[key]?.[value] ?? value
}

export function selectedOption(
  field: GenerationParameter,
  values: Record<string, unknown>,
) {
  const v = values[field.key]
  return v === undefined || v === null ? (field.default ?? '') : String(v)
}

/** 底栏 chip 的摘要，例如「2:3 · 标准画质 · 2K · 1张」。 */
export function imageSummary(
  fields: GenerationParameter[],
  values: Record<string, unknown>,
) {
  const value = (key: string) => {
    const field = fields.find((f) => f.key === key)
    return field ? selectedOption(field, values) : ''
  }
  const ratio = value('aspect_ratio')
  return [
    ratio && optionLabel('aspect_ratio', ratio),
    value('quality') && optionLabel('quality', value('quality')),
    // 自动比例由模型决定尺寸，清晰度不生效。
    ratio !== 'auto' && value('resolution'),
    value('count') && optionLabel('count', value('count')),
  ]
    .filter(Boolean)
    .join(' · ')
}
