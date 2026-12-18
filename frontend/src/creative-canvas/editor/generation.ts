import { acceptsCharacterReference } from './assetPlacement.ts'
import type { components } from '../../api/schema'
import type { Asset, Canvas, CanvasNode } from './api.ts'
import { characterOf } from '../assets/character.ts'
import type { ConfirmedPrompt } from './queue.ts'
import type { Journal } from './journal.ts'
import { nodeSizeLimits } from './outbox.ts'
import { cleanMentions, type PromptReference } from './promptReferences.ts'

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
  let width = Math.min(
    nodeSizeLimits.maxWidth,
    Math.max(nodeSizeLimits.minWidth, node.metadata.width),
  )
  const height = Math.max(
    nodeSizeLimits.minHeight,
    Math.round((width * h) / w),
  )
  // 窄视频节点触及最小高度时补足宽度，保留所选宽高比。图片沿用固定宽度预览。
  if (
    node.metadata.type_key === 'core.video' &&
    height === nodeSizeLimits.minHeight
  ) {
    width = Math.min(
      nodeSizeLimits.maxWidth,
      Math.max(width, Math.round((height * w) / h)),
    )
  }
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
export const generationParameterKeys = [
  'generation_mode',
  'aspect_ratio',
  'quality',
  'resolution',
  'duration',
  'background',
  'count',
] as const

const optionLabels: Record<string, Record<string, string>> = {
  generation_mode: { reference: '全能参考', frames: '首尾帧' },
  quality: {
    low: '低画质',
    medium: '标准画质',
    high: '高画质',
    xhigh: '超高画质',
    max: '最高画质',
  },
  background: { auto: '自动', opaque: '不透明', transparent: '透明背景' },
  aspect_ratio: { auto: '自动', adaptive: '自适应' },
}

export function optionLabel(key: string, value: string) {
  if (key === 'count') return `${value}张`
  if (key === 'duration') return `${value}秒`
  return optionLabels[key]?.[value] ?? value
}

export function selectedOption(
  field: GenerationParameter,
  values: Record<string, unknown>,
) {
  const v = values[field.key]
  return v === undefined || v === null ? (field.default ?? '') : String(v)
}

/** 解析当前激活的 generation_mode；无模式参数的模型返回空串。 */
export function activeGenerationMode(
  fields: readonly GenerationParameter[],
  values: Record<string, unknown>,
): string {
  const modeField = fields.find((f) => f.key === 'generation_mode')
  return modeField ? selectedOption(modeField, values) : ''
}

/** 按当前 generation_mode 过滤出本模式下生效的参数（由目录 modes 元数据驱动，零前端硬编码）。 */
export function visibleParameters(
  fields: readonly GenerationParameter[],
  values: Record<string, unknown>,
): GenerationParameter[] {
  const mode = activeGenerationMode(fields, values)
  return fields.filter(
    (f) => !f.modes?.length || (!!mode && f.modes.includes(mode)),
  )
}

/**
 * 切换 generation_mode：保留两模式共有的参数（如清晰度、时长），
 * 仅清理在新模式下失效的专属参数（如 MiniMax H3 切首尾帧时移除 aspect_ratio）。
 */
export function applyGenerationMode(
  fields: readonly GenerationParameter[],
  values: Record<string, unknown>,
  nextMode: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...values, generation_mode: nextMode }
  const known = new Set(fields.map((f) => f.key))
  const allowed = new Set(visibleParameters(fields, next).map((f) => f.key))
  for (const key of Object.keys(next)) {
    if (known.has(key) && !allowed.has(key)) delete next[key]
  }
  return next
}

/** 连续整数枚举（至少 4 档，如 5..15）适合渲染为滑块；否则回退分段按钮。 */
export function consecutiveIntegerOptions(
  options: readonly string[],
): { min: number; max: number } | null {
  if (options.length < 4) return null
  const nums: number[] = []
  for (const item of options) {
    if (!/^-?\d+$/.test(item)) return null
    nums.push(Number(item))
  }
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] !== nums[i - 1]! + 1) return null
  }
  return { min: nums[0]!, max: nums[nums.length - 1]! }
}

/** 底栏 chip 的摘要，例如「2:3 · 标准画质 · 2K · 1张」「全能参考 · 16:9 · 2K · 5秒」「首尾帧 · 2K · 5秒」。 */
export function generationSummary(
  fields: GenerationParameter[],
  values: Record<string, unknown>,
) {
  const active = visibleParameters(fields, values)
  const value = (key: string) => {
    const field = active.find((f) => f.key === key)
    return field ? selectedOption(field, values) : ''
  }
  const modeField = active.find((f) => f.key === 'generation_mode')
  const modeLabel =
    modeField && modeField.options.length > 1
      ? optionLabel('generation_mode', selectedOption(modeField, values))
      : ''
  const ratio = value('aspect_ratio')
  return [
    modeLabel,
    ratio && optionLabel('aspect_ratio', ratio),
    value('quality') && optionLabel('quality', value('quality')),
    // 仅图片 auto 比例由模型决定尺寸；视频 adaptive 自适应画幅仍可选清晰度。
    ratio !== 'auto' && value('resolution'),
    value('duration') && optionLabel('duration', value('duration')),
    value('count') && optionLabel('count', value('count')),
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * 节点尚未保存过提示词时，默认选中该节点类型在目录里的第一个生成模型。
 * 已有已保存提示词（含原模型下架场景）时返回空串，由调用方保留原模型，不静默替换。
 */
export function defaultModelKeyForNode(
  node: Pick<CanvasNode, 'metadata' | 'prompt'>,
  catalog: GenerationCatalog | null,
): string {
  if (node.prompt) return ''
  const first = catalog?.models.find(
    (m) => `core.${m.kind}` === node.metadata.type_key,
  )
  return first?.key ?? ''
}

/**
 * 解析空媒体节点当前应展示的比例标识：
 * - 当前模式下不暴露 aspect_ratio 参数时（如 MiniMax H3 首尾帧模式）返回 'first_frame'；
 * - 其余优先本地/服务端草稿显式值，否则回落到当前模型或默认首个模型的目录默认值。
 */
export function emptyNodeRatio(
  node: Pick<CanvasNode, 'prompt'> & Partial<Pick<CanvasNode, 'metadata'>>,
  draft: Pick<Prompt, 'model_key' | 'parameters'> | undefined,
  catalog: GenerationCatalog | null,
): string {
  const active = draft ?? node.prompt
  const modelKey =
    active?.model_key ||
    (node.metadata
      ? defaultModelKeyForNode(
          { metadata: node.metadata, prompt: node.prompt },
          catalog,
        )
      : '')
  if (!active && !modelKey) return ''
  const params = active?.parameters ?? {}
  const model = catalog?.models.find((m) => m.key === modelKey)
  if (model) {
    const visible = visibleParameters(model.parameters, params)
    const ratioField = visible.find((f) => f.key === 'aspect_ratio')
    if (!ratioField) return 'first_frame'
    const explicit = params.aspect_ratio
    if (typeof explicit === 'string' && explicit) return explicit
    return ratioField.default ?? ''
  }
  const raw = params.aspect_ratio
  return typeof raw === 'string' ? raw : ''
}

// 本机草稿优先，其次为新于快照的回执。其余节点由 CanvasView 直接读取快照。
export function pendingNodeRatios(
  canvas: Pick<Canvas, 'id' | 'nodes'>,
  drafts: Journal['drafts'],
  confirmed: Iterable<ConfirmedPrompt>,
  catalog: GenerationCatalog | null,
): Record<string, string> {
  const next: Record<string, string> = {}
  const prefix = `prompt:${canvas.id}:`
  for (const saved of confirmed) {
    if (saved.canvasID !== canvas.id) continue
    const node = canvas.nodes.find((n) => n.id === saved.nodeID)
    if (!node) continue
    const prompt = effectiveNodePrompt(node, saved)
    if (prompt !== node.prompt)
      next[node.id] = emptyNodeRatio({ prompt }, undefined, catalog)
  }
  for (const [key, draft] of Object.entries(drafts)) {
    if (!key.startsWith(prefix) || !draft.prompt) continue
    next[key.slice(prefix.length)] = emptyNodeRatio({ prompt: null }, draft.prompt, catalog)
  }
  return next
}

export type FramesReferenceAnalysis = {
  badges: Map<string, string>
  imageCount: number
  hasNonImageMedia: boolean
  uncertain: boolean
}

/**
 * 首尾帧模式下，按画布既定参考顺序分析前两张图片（含角色卡展开视角）的槽位归属。
 * 遇到未加载且无法确认真实类型的直接修订引用，或视角数未知的角色卡时停止向后猜标，避免误导创作者。
 */
export function framesReferenceAnalysis(
  isFramesMode: boolean,
  references: Pick<
    PromptReference,
    'key' | 'kind' | 'sourceID' | 'revisionID' | 'content'
  >[],
  nodes: CanvasNode[],
  assets: Asset[] = [],
): FramesReferenceAnalysis {
  const badges = new Map<string, string>()
  if (!isFramesMode)
    return { badges, imageCount: 0, hasNonImageMedia: false, uncertain: false }
  let imgIdx = 0
  let hasNonImageMedia = false
  let uncertain = false
  for (const r of references) {
    const source = r.sourceID
      ? nodes.find((n) => n.id === r.sourceID)
      : undefined
    // 无源节点且未加载内容时，promptReferences 仅默认兜底为 image，无法确认真实类型（可能是文本或角色卡），停止猜标。
    if (!source && !r.content) {
      uncertain = true
      break
    }
    if (r.kind === 'image') {
      imgIdx += 1
      if (imgIdx === 1) badges.set(r.key, '首帧')
      else if (imgIdx === 2) badges.set(r.key, '尾帧')
    } else if (r.kind === 'character') {
      const asset = r.revisionID
        ? assets.find((a) => a.content_revision_id === r.revisionID)
        : undefined
      const views =
        source?.character?.view_count ??
        asset?.character?.view_count ??
        characterOf(r.content)?.views.length ??
        0
      if (views <= 0) {
        uncertain = true
        break
      }
      if (imgIdx === 0 && views === 1) badges.set(r.key, '首帧')
      else if (imgIdx === 0 && views === 2) badges.set(r.key, '首帧/尾帧')
      else if (imgIdx === 1 && views === 1) badges.set(r.key, '尾帧')
      imgIdx += views
    } else if (r.kind === 'video' || r.kind === 'audio') {
      hasNonImageMedia = true
    }
  }
  return { badges, imageCount: imgIdx, hasNonImageMedia, uncertain }
}

export function framesReferenceBadges(
  isFramesMode: boolean,
  references: Pick<
    PromptReference,
    'key' | 'kind' | 'sourceID' | 'revisionID' | 'content'
  >[],
  nodes: CanvasNode[],
  assets: Asset[] = [],
): Map<string, string> {
  return framesReferenceAnalysis(isFramesMode, references, nodes, assets).badges
}

const canvasReferenceTypes = new Set([
  'core.image',
  'core.video',
  'core.audio',
  'core.character',
  'core.text',
])

/**
 * 筛选画布上可作为参考连接到目标节点的候选节点：
 * 排除自身、已连入源、会构成环路的下游节点、空节点，并按模式（首尾帧 vs 全能参考）过滤类型。
 */
export function eligibleCanvasReferenceNodes(
  canvas: Pick<Canvas, 'nodes' | 'edges'>,
  targetNode: Pick<CanvasNode, 'id' | 'metadata'>,
  options: {
    framesOnly: boolean
    remainingFrames?: number
    uploadingNodeIDs?: ReadonlySet<string>
  },
): CanvasNode[] {
  const connected = new Set(
    canvas.edges
      .filter((e) => e.target_node_id === targetNode.id)
      .map((e) => e.source_node_id),
  )
  // 下游可达集合：连回它们会造成环路。
  const descendants = new Set<string>([targetNode.id])
  const queue = [targetNode.id]
  while (queue.length) {
    const cur = queue.shift()!
    for (const edge of canvas.edges) {
      if (edge.source_node_id === cur && !descendants.has(edge.target_node_id)) {
        descendants.add(edge.target_node_id)
        queue.push(edge.target_node_id)
      }
    }
  }
  const allowCharacter = acceptsCharacterReference(targetNode.metadata.type_key)
  const remaining = options.remainingFrames ?? 2
  return canvas.nodes.filter((n) => {
    if (connected.has(n.id) || descendants.has(n.id)) return false
    if (!canvasReferenceTypes.has(n.metadata.type_key)) return false
    if (n.metadata.type_key === 'core.character' && !allowCharacter)
      return false
    if (!n.content && !options.uploadingNodeIDs?.has(n.id)) return false
    if (options.framesOnly) {
      if (n.metadata.type_key === 'core.image') return remaining >= 1
      if (n.metadata.type_key === 'core.character') {
        const views =
          n.character?.view_count ?? characterOf(n.content)?.views.length ?? 0
        return views > 0 && views <= remaining
      }
      return false
    }
    return true
  })
}
