import type { components } from '../api/schema'
import type { Canvas, CanvasNode } from '../creative-canvas/editor/api.ts'
import {
  applyGenerationMode,
  generationReadSet,
  optionLabel,
  parameterValue,
  selectedOption,
  visibleParameters,
  type GenerationParameter,
  type Prompt,
} from '../creative-canvas/editor/generation.ts'
import { styleNames } from '../creative-canvas/assets/character.ts'
import { artOf, type Art } from './artDirection.ts'
import type { TargetStyle } from './role.ts'

export type Model = components['schemas']['CreativeGenerationModel']
export type ExecutionRequest = components['schemas']['CreativeRequestExecutionPayload']
export type Quote = {
  provider?: string
  currency: string
  estimate_micros: number | null
  upper_micros: number | null
}
export type Offer = {
  art?: Art
  purpose: 'media' | 'character_sheet' | 'storyboard'
  id: string
  run: string
  block: string
  shot?: { document: string; revision: string; marker: string }
}
export function fromOffer(value: Record<string, unknown>, run: string, block: string): Offer | undefined {
  const { node_id: id, purpose, status } = value
  if (
    typeof id !== 'string' ||
    !id.startsWith('cwnode_') ||
    status !== 'awaiting_confirmation' ||
    !(purpose === 'media' || purpose === 'character_sheet' || purpose === 'storyboard')
  )
    return
  const result: Offer = { purpose, id, run, block }
  if (purpose === 'character_sheet' && artOf(value)) result.art = artOf(value)
  if (purpose === 'storyboard') {
    if (
      typeof value.document_id !== 'string' ||
      typeof value.shot !== 'string' ||
      !value.shot ||
      !value.scene_revision
    )
      return
    result.shot = {
      document: value.document_id,
      revision: String(value.scene_revision),
      marker: value.shot,
    }
  }
  return result
}
export function executionInput(c: Canvas, n: CanvasNode, m: Model): ExecutionRequest {
  if (!n.prompt || n.prompt.model_key !== m.key || n.metadata.type_key !== 'core.' + m.kind)
    throw Error('请核对当前模型。')
  return {
    node_id: n.id,
    action_key: 'gateway.generation',
    configuration_revision: m.configuration_revision,
    draft_revision: n.prompt.draft_revision,
    expected_data_revision: n.data_revision,
    read_set: generationReadSet(c, n.id),
  }
}
export function changeModel(p: Prompt, m: Model) {
  const params: Record<string, unknown> = {},
    removed: string[] = []
  // Compute visibility from the new model's supported mode. Unsupported
  // values never survive under an old parameter name in a new request.
  const mode = m.parameters.find((f) => f.key === 'generation_mode')
  const previous = p.parameters
  if (mode && mode.options.includes(String(previous.generation_mode)))
    params.generation_mode = previous.generation_mode
  const active = visibleParameters(m.parameters, params)
  for (const [key, value] of Object.entries(previous)) {
    const field = active.find((f) => f.key === key)
    if (field && (!field.options.length || field.options.includes(String(value)))) {
      try {
        params[key] = parameterValue(field, String(value))
        continue
      } catch {
        /* reset unsupported type */
      }
    }
    const fallback = field?.options.at(-1)
    if (field && field.key === 'quality' && fallback) params[key] = parameterValue(field, fallback)
    if (field) removed.push(field.label + '改为' + optionLabel(key, selectedOption(field, params)))
    else removed.push('移除' + optionLabel(key, String(value)))
  }
  return {
    prompt: { ...p, model_key: m.key, parameters: params },
    notice: removed.length ? '新模型不支持原设置，' + removed.join('、') + '。' : '',
  }
}
export function updateParameter(p: Prompt, m: Model, f: GenerationParameter, raw: string) {
  const v = parameterValue(f, raw)
  const values =
    f.key === 'generation_mode'
      ? applyGenerationMode(m.parameters, p.parameters, String(v))
      : { ...p.parameters, [f.key]: v }
  if (f.key === 'aspect_ratio' && v === 'auto') delete values.resolution
  if (v === undefined) delete values[f.key]
  return { ...p, parameters: values }
}
export function priceText(q?: Quote) {
  if (!q) return '核算中…'
  if (q.estimate_micros === null) return '暂无报价'
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: q.currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 5,
  }).format(q.estimate_micros / 1e6)
}
const styleLine = /^设定图画风[：:] *(2D 赛璐璐|半写实 CG|写实摄影)\s*\n?/
export function styledPrompt(p: Prompt, style: TargetStyle) {
  return { ...p, text: '设定图画风：' + styleNames[style] + '\n' + p.text.replace(styleLine, '') }
}
export function promptStyle(text: string, fallback: TargetStyle) {
  const label = text.match(styleLine)?.[1]
  if (label === styleNames.cel) return 'cel'
  if (label === styleNames.cg) return 'cg'
  if (label === styleNames.realistic) return 'realistic'
  return fallback
}

export function inputIssue(c: Canvas, node: CanvasNode, p: Prompt, model?: Model) {
  if (!model) return '当前模型不可用，请切换。'
  if (!p.text.trim()) return '请补充提示词。'
  if (c.archived) return '项目已归档。'
  if (
    c.edges.some((e) => e.target_node_id === node.id) ||
    c.node_inputs.some((i) => i.node_id === node.id && !i.draft_id) ||
    p.references.some((i) => !!i.source_node_id)
  )
    return '画布还有其他连线输入，请在原节点核对后操作。'
  const fields = visibleParameters(model.parameters, p.parameters)
  if (Object.keys(p.parameters).some((k) => !fields.some((f) => f.key === k)))
    return '模型参数已变化，请重新选择模型。'
  for (const f of fields) {
    const val = selectedOption(f, p.parameters)
    if ((!val && f.required) || (!!val && f.options.length && !f.options.includes(val)))
      return '请核对' + f.label + '。'
  }
  if (p.parameters.generation_mode === 'frames' && (p.references.length < 1 || p.references.length > 2))
    return '请选择首帧，可以再补一张尾帧。'
  return ''
}
export function refIDs(p: Prompt) {
  return p.references.flatMap((v) => (v.content_revision_id ? [v.content_revision_id] : []))
}
export function withReferences(p: Prompt, ids: string[]): Prompt {
  return {
    ...p,
    references: ids.map((id, ordinal) => ({
      slot: 'reference',
      role: 'reference',
      ordinal,
      content_revision_id: id,
    })),
  }
}
