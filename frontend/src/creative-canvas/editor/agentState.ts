import { isBrushHint, type BrushHint } from './brushHints.ts'
import {
  isAgentMaterialKind,
  type AgentMaterial,
  type SceneRefDraft,
} from './agentReferences.ts'
import type { SceneContext } from '../../creative-scene/context.ts'
import type { components } from '../../api/schema'

export type AgentRun = components['schemas']['CreativeAgentRun']
export type ReasoningEffort =
  components['schemas']['CreativeAgentReasoningEffort']
export const reasoningEffortMeta: Record<
  ReasoningEffort,
  { label: string; description: string }
> = {
  none: { label: '关闭', description: '不开启深度思考，响应最快' },
  minimal: { label: '极低', description: '极轻度思考，速度优先' },
  low: { label: '低', description: '轻度思考，响应更快' },
  medium: { label: '中', description: '均衡速度与思考深度' },
  high: { label: '高', description: '更深入的分析与规划' },
  xhigh: { label: '极高', description: '面向复杂多步任务的深度思考' },
  max: { label: '最高', description: '无限制深度思考，耗时与消耗最高' },
}
// 解析该模型下有效的思考强度：模型不支持切换时返回空串；否则优先沿用当前值，
// 不在该模型支持的枚举内时回落到模型默认值。
export function resolveReasoningEffort(
  model: components['schemas']['CreativeAgentModel'] | undefined,
  current?: string,
): ReasoningEffort | '' {
  const allowed = model?.capability.reasoning_efforts
  if (!model || !allowed?.length) return ''
  if (current && allowed.includes(current as ReasoningEffort))
    return current as ReasoningEffort
  return model.default_reasoning_effort ?? allowed[0]
}
export const runLabels: Record<AgentRun['state'], string> = {
  queued: '排队中',
  running: '正在处理',
  waiting_input: '等待补充',
  waiting_apply: '等待采纳',
  // 页面正在执行助手派出的任务（烘焙模型、截图）。
  waiting_client: '等待页面执行',
  reconciling: '正在核实调用结果',
  succeeded: '已完成',
  partial: '部分完成',
  failed: '未完成',
  cancelled: '已取消',
}
export function isActiveRun(run: AgentRun): boolean {
  return ['queued', 'running', 'reconciling', 'waiting_client'].includes(
    run.state,
  )
}
// 回到一个会话时沿用它最近一次运行的模型；模型已下架或不可用就不沿用。
export function recalledModel(
  runs: readonly AgentRun[],
  conversation: string,
  models: readonly components['schemas']['CreativeAgentModel'][],
): string {
  let last: AgentRun | undefined
  for (const run of runs) {
    if (run.conversation_id !== conversation) continue
    if (!last || Date.parse(run.created_at) > Date.parse(last.created_at))
      last = run
  }
  return (
    models.find((m) => m.available && m.model_key === last?.model_key)
      ?.model_key ?? ''
  )
}
// 沿用最近一次运行在该模型下使用的思考强度；不支持切换或档位已移除时返回空串。
export function recalledReasoningEffort(
  runs: readonly AgentRun[],
  conversation: string,
  model: components['schemas']['CreativeAgentModel'] | undefined,
): string {
  const allowed = model?.capability.reasoning_efforts
  if (!model || !allowed?.length) return ''
  let last: AgentRun | undefined
  for (const run of runs) {
    if (run.conversation_id !== conversation) continue
    if (!last || Date.parse(run.created_at) > Date.parse(last.created_at))
      last = run
  }
  if (
    last?.model_key === model.model_key &&
    last.reasoning_effort &&
    allowed.includes(last.reasoning_effort)
  )
    return last.reasoning_effort
  return model.default_reasoning_effort ?? allowed[0]
}
// 一条待确认链：每一步的请求在发出前就定好并存进本机，结果不确定时只能按
// 原操作身份重放（包括刷新之后），不能再起一次运行。建对话返回的 ID 填进后续
// 路径里的 {conversation}。外发按账号的同意核对（见 useEgressConsent），链里
// 没有授权这一步。
export type AgentStep = {
  path: string
  operation: string
  createdAt: string
  payload: Record<string, unknown>
}
export type PendingAgentChain = {
  steps: AgentStep[]
  draft?: AgentDraft
  // 运行还没建好时摄影师就点了停止：链无论何时走完，建出的运行都要随即取消。
  stopped?: true
}
export type AgentDraft = {
  conversation: string
  model: string
  reasoningEffort?: string
  skill: string
  text: string
  materials?: AgentMaterial[]
  omitPixels?: true
  omitMaterials?: true
  brush?: { document: string; hint: BrushHint }
  // 来自队列的发送：链落盘后队列移出这一条，被拒时放回队首而不是回填输入框。
  queueItem?: string
  // 恢复草稿时不会静默丢掉原有的选区限制。像素本身不写 sessionStorage。
  selectionRequired?: true
  // 仅恢复发送限制，不能把冲突说明草稿静默改成普通编辑请求。
  resolutionRequired?: true
  // 正文里用到的场景引用，按本机键存；恢复草稿时放回引用表。
  scenes?: Record<string, SceneRefDraft>
}
// 每张画布一个待确认槽位，每个标签页一份。
export const agentPendingKey = (account: string, canvasID: string) =>
  `creative-agent-pending:${account}:${canvasID}`
export const conversationSlot = '{conversation}'
// 新会话先用这个名字；第一次回答完成后由服务端按对话内容改名。
export const untitledConversation = '新对话'
type Segment = components['schemas']['CreativeAgentInstructionSegment']

export function agentStep(
  path: string,
  payload: Record<string, unknown>,
  createdAt = new Date().toISOString(),
): AgentStep {
  return { path, operation: crypto.randomUUID(), createdAt, payload }
}
export function stepBody(step: AgentStep): string {
  return JSON.stringify({
    operation_id: step.operation,
    client_created_at: step.createdAt,
    payload: step.payload,
  })
}
export function conversationStep(canvasID: string): AgentStep {
  return agentStep(`/canvases/${canvasID}/conversations`, {
    title: untitledConversation,
  })
}
// 发一条消息：建一次运行。外发按账号的同意核对，请求里不带授权；首页和画布内
// 助手都用它组装，两处的请求因此不会走样。
export function messageSteps(
  conversation: string,
  message: {
    model: string
    reasoningEffort?: string
    segments: Segment[]
    // Sent from the scene editor: the run works on its scene. Selected
    // objects travel as scene_ref segments in the text now.
    image?: components['schemas']['CreativeAgentRunPayload']['image_context']
    scene?: SceneContext | null
  },
): AgentStep[] {
  return [
    agentStep(
      `/conversations/${conversation}/runs`,
      {
        model_key: message.model,
        ...(message.reasoningEffort
          ? { reasoning_effort: message.reasoningEffort }
          : {}),
        instruction: {
          schema_version: 1,
          instruction_segments: message.segments,
        },
        ...(message.image ? { image_context: message.image } : {}),
        ...(!message.image && message.scene
          ? {
              scene_context: {
                document_id: message.scene.documentID,
                selected_object_ids: message.scene.shot ? message.scene.selected.slice(0,50) : [],
                ...(message.scene.shot ? { shot: message.scene.shot } : {}),
                ...(message.scene.studio ? { studio: message.scene.studio } : {}),
                ...(message.scene.renderCapability
                  ? { render_capability: message.scene.renderCapability }
                  : {}),
              },
            }
          : {}),
      },
    ),
  ]
}
// 第一步完成后剩下的链；走完了返回 null。
export function advanceChain(
  chain: PendingAgentChain,
  reply: unknown,
): PendingAgentChain | null {
  const [done, ...rest] = chain.steps
  if (!rest.length) return null
  if (!record(reply) || typeof reply.id !== 'string' || !reply.id)
    throw new Error('服务端回执缺少编号，请保留记录')
  const id = reply.id
  let steps = rest
  let draft = chain.draft
  if (done.path.endsWith('/conversations')) {
    steps = steps.map((step) => ({
      ...step,
      path: step.path.replace(conversationSlot, id),
    }))
    if (draft) draft = { ...draft, conversation: id }
  }
  return {
    steps,
    ...(draft ? { draft } : {}),
    ...(chain.stopped ? { stopped: true as const } : {}),
  }
}
export function ownsPendingChain(
  storage: Pick<Storage, 'getItem'>,
  key: string,
  expected: PendingAgentChain | null,
): boolean {
  const saved = pendingAgentChain(storage.getItem(key))
  // Decode both sides: JSON object property order is not command identity.
  return (
    JSON.stringify(saved) ===
    JSON.stringify(
      pendingAgentChain(expected ? JSON.stringify(expected) : null),
    )
  )
}
export function replacePendingChain(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  key: string,
  expected: PendingAgentChain | null,
  next: PendingAgentChain | null,
): boolean {
  if (!ownsPendingChain(storage, key, expected)) return false
  if (next) {
    const serialized = JSON.stringify(next)
    // 写入前校验可回读，避免将无法反序列化的待确认记录写入存储导致后续锁死。
    pendingAgentChain(serialized)
    storage.setItem(key, serialized)
  } else storage.removeItem(key)
  return true
}
// 4xx（408 除外）说明服务端明确拒绝了这次操作；其余情况（断网、超时、5xx、
// 408）服务端可能已经受理，结果未知。429 只有带下面这些代码时才算明确拒绝：
// 会话正忙、额度用尽都是整事务回滚后给出的，按原操作重发只会再被拒，留着待确认
// 链只会把面板锁死；不带这些代码的 429（限流）仍算结果未知。
const refusedWhenBusy = new Set(['creative_agent_busy', 'creative_llm_budget_exceeded'])
export function definitelyRejected(
  e: unknown,
): e is Error & { status: number; code?: string } {
  if (!(e instanceof Error) || !('status' in e)) return false
  const status = e.status
  if (status === 429)
    return 'code' in e && typeof e.code === 'string' && refusedWhenBusy.has(e.code)
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    status !== 408
  )
}
export type ChainSlot = {
  owns(chain: PendingAgentChain): boolean
  save(expected: PendingAgentChain, next: PendingAgentChain | null): boolean
}
export type ChainOutcome =
  | { kind: 'done'; reply: unknown }
  // 槽位里已经不是这条链（换了主人或已经卸载），什么都不做。
  | { kind: 'lost' }
  | {
      kind: 'rejected'
      error: Error & { code?: string }
      chain: PendingAgentChain
    }
  | { kind: 'unknown'; error: unknown; chain: PendingAgentChain }
// 从槽位里已存好的链开始逐步执行：每一步成功后先替换槽位里的链，再发下一步。
// 明确被拒就清掉链；结果未知时链原样留着，只能按原身份重放。
export async function performAgentChain(
  chain: PendingAgentChain,
  slot: ChainSlot,
  send: (path: string, body: string, operation: string) => Promise<unknown>,
): Promise<ChainOutcome> {
  let current = chain
  try {
    for (;;) {
      const step = current.steps[0]
      if (step.path.includes(conversationSlot))
        throw new Error('待发送对话身份缺失，请保留记录')
      const reply = await send(step.path, stepBody(step), step.operation)
      if (!slot.owns(current)) return { kind: 'lost' }
      const next = advanceChain(current, reply)
      if (!slot.save(current, next)) return { kind: 'lost' }
      if (!next) return { kind: 'done', reply }
      current = next
    }
  } catch (e) {
    let owned = false
    try {
      owned = slot.owns(current)
    } catch (ownError) {
      return { kind: 'unknown', error: ownError, chain: current }
    }
    if (!owned) return { kind: 'lost' }
    if (definitelyRejected(e)) {
      try {
        slot.save(current, null)
      } catch (saveError) {
        return { kind: 'unknown', error: saveError, chain: current }
      }
      return { kind: 'rejected', error: e, chain: current }
    }
    return { kind: 'unknown', error: e, chain: current }
  }
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const stepPath =
  /^\/(canvases\/[^/]+\/conversations|conversations\/[^/]+\/(egress-consents|runs)|agent-runs\/[^/]+\/(cancel|close-reconciliation|supplements|steers|retry))$/
function readStep(value: unknown): AgentStep {
  if (
    !record(value) ||
    typeof value.path !== 'string' ||
    typeof value.operation !== 'string' ||
    !value.operation ||
    typeof value.createdAt !== 'string' ||
    !record(value.payload)
  )
    throw new Error('待确认操作记录损坏，请保留记录并重新加载')
  if (!stepPath.test(value.path)) throw new Error('待确认操作路径无效')
  return {
    path: value.path,
    operation: value.operation,
    createdAt: value.createdAt,
    payload: value.payload,
  }
}
// 说明更新、刷新页面前存下的输入框草稿（见 AgentPanel 的 keepForReload）。
export const agentReloadDraftKey = (account: string, canvasID: string) =>
  `creative-agent-reload-draft:${account}:${canvasID}`
export function reloadDraft(raw: string | null): AgentDraft | null {
  if (!raw) return null
  try {
    return readDraft(JSON.parse(raw))
  } catch {
    return null
  }
}
export function readDraft(d: unknown): AgentDraft {
  if (
    !record(d) ||
    typeof d.conversation !== 'string' ||
    typeof d.model !== 'string' ||
    (d.reasoningEffort !== undefined && typeof d.reasoningEffort !== 'string') ||
    (d.selectionRequired !== undefined && d.selectionRequired !== true) ||
    (d.resolutionRequired !== undefined && d.resolutionRequired !== true) ||
    typeof d.skill !== 'string' ||
    typeof d.text !== 'string'
  )
    throw new Error('待发送草稿损坏')
  if (
    d.materials !== undefined &&
    (!Array.isArray(d.materials) ||
      !d.materials.every(
        (m: unknown) =>
          record(m) &&
          typeof m.id === 'string' &&
          typeof m.title === 'string' &&
          (m.alias === undefined || (m.kind === 'image' && typeof m.alias === 'string' && /^mref_[\w-]+$/.test(m.alias))) &&
          isAgentMaterialKind(m.kind),
      ))
  )
    throw new Error('待发送素材记录损坏')
  if (
    d.scenes !== undefined &&
    (!record(d.scenes) ||
      !Object.entries(d.scenes).every(
        ([key, s]: [string, unknown]) =>
          /^sref_[\w-]+$/.test(key) &&
          record(s) &&
          typeof s.documentID === 'string' &&
          (s.shot===undefined || (record(s.shot) && typeof s.shot.shot_id==='string' && typeof s.shot.revision==='string' && typeof s.shot.generation==='number')) &&
          typeof s.title === 'string' &&
          (s.image === undefined || s.image === true) &&
          (s.mask === undefined || (s.image === true && s.mask === true)) &&
          Array.isArray(s.objectIDs) &&
          s.objectIDs.every((id: unknown) => typeof id === 'string') &&
          Array.isArray(s.names) &&
          s.names.every((name: unknown) => typeof name === 'string'),
      ))
  )
    throw new Error('待发送场景引用记录损坏')
  return {
    conversation: d.conversation,
    model: d.model,
    ...(typeof d.reasoningEffort === 'string' && d.reasoningEffort
      ? { reasoningEffort: d.reasoningEffort }
      : {}),
    skill: d.skill,
    text: d.text,
    ...(d.omitPixels === true && { omitPixels: true as const }),
    ...(d.brush && typeof d.brush === 'object' && 'document' in d.brush && typeof d.brush.document === 'string' &&
      'hint' in d.brush && isBrushHint(d.brush.hint) && !d.resolutionRequired
      ? { brush: { document: d.brush.document, hint: d.brush.hint } } : {}),
    ...(d.omitMaterials === true && { omitMaterials: true as const }),
    ...(d.selectionRequired === true && { selectionRequired: true as const }),
    ...(d.resolutionRequired === true && { resolutionRequired: true as const }),
    ...(d.materials ? { materials: d.materials as AgentMaterial[] } : {}),
    ...(typeof d.queueItem === 'string' && d.queueItem
      ? { queueItem: d.queueItem }
      : {}),
    ...(d.scenes
      ? { scenes: d.scenes as Record<string, SceneRefDraft> }
      : {}),
  }
}
// 旧版本存的是「当前一步 + 可选的下一次运行」，转换成链；请求体逐字保留，
// 重放时与原请求一致（逐条授权那一步随后由 withoutGrants 去掉）。
function legacySteps(value: Record<string, unknown>): AgentStep[] {
  if (typeof value.path !== 'string' || typeof value.body !== 'string')
    throw new Error('待确认操作记录损坏，请保留记录并重新加载')
  const body: unknown = JSON.parse(value.body)
  if (
    !record(body) ||
    body.operation_id !== value.operation ||
    typeof body.client_created_at !== 'string' ||
    !record(body.payload)
  )
    throw new Error('待确认操作身份不一致')
  const steps = [
    readStep({
      path: value.path,
      operation: value.operation,
      createdAt: body.client_created_at,
      payload: body.payload,
    }),
  ]
  if (value.nextRun === undefined) return steps
  if (!value.path.endsWith('/egress-consents'))
    throw new Error('待确认操作路径无效')
  steps.push(
    readStep({
      path: value.path.replace(/\/egress-consents$/, '/runs'),
      operation: value.nextOperation,
      createdAt: value.nextCreatedAt,
      payload: value.nextRun,
    }),
  )
  return steps
}
// 本机可能还存着上线前的链：逐条授权那一步已经没有接口，去掉；随后那次运行
// 的 egress_consent_id 也不再被接受，一并去掉。运行那一步若已经发出、结果
// 不确定，重放会被当作另一请求拒绝，摄影师重新发送即可。
function withoutGrants(steps: AgentStep[]): AgentStep[] {
  return steps
    .filter((step) => !step.path.endsWith('/egress-consents'))
    .map((step) => {
      if (!('egress_consent_id' in step.payload)) return step
      const payload = { ...step.payload }
      delete payload.egress_consent_id
      return { ...step, payload }
    })
}
export function pendingAgentChain(
  raw: string | null,
): PendingAgentChain | null {
  if (!raw) return null
  const value: unknown = JSON.parse(raw)
  if (!record(value))
    throw new Error('待确认操作记录损坏，请保留记录并重新加载')
  let steps: AgentStep[]
  if (value.steps === undefined) steps = legacySteps(value)
  else if (Array.isArray(value.steps) && value.steps.length)
    steps = value.steps.map(readStep)
  else throw new Error('待确认操作记录损坏，请保留记录并重新加载')
  steps = withoutGrants(steps)
  if (!steps.length)
    throw new Error('待确认操作记录损坏，请保留记录并重新加载')
  // 只有第一步可能还要建对话，之后的步骤才会用到它的编号。
  if (steps[0].path.includes(conversationSlot))
    throw new Error('待发送对话身份缺失，请保留记录')
  return {
    steps,
    ...(value.draft !== undefined ? { draft: readDraft(value.draft) } : {}),
    ...(value.stopped === true ? { stopped: true as const } : {}),
  }
}

// Every code the run can end with has its own words; the fallback is only for
// a server newer than this page.
const failures: Record<string, string> = {
  creative_run_cancelled: '已取消后续执行',
  creative_run_deadline_exceeded: '已超过本次运行期限',
  creative_run_interrupted: '运行被中断，请重新发送',
  creative_run_superseded: '这次运行已被新的操作取代',
  creative_reconciliation_closed: '已停止',
  creative_observation_stalled: '画面检查未取得新信息，本轮未完成',
  creative_checkpoint_missing: '恢复记录不完整，已停止自动继续',
  creative_checkpoint_incompatible: '运行版本已变化，无法自动恢复',
  creative_checkpoint_inconsistent: '恢复记录不一致，已停止自动继续',
  creative_llm_unknown: '暂时无法确认这次是否完成，请先查看已有结果。',
  creative_model_request_too_large: '这次发送的内容过大，请减少附图或分几次发送。已完成的编辑仍然保留。',
  creative_model_result_unknown: '暂时无法确认这次是否完成，请先查看已有结果。',
  creative_model_providers_exhausted: '这次没能完成回复，请稍后再试。',
  creative_model_unavailable: '当前模型暂时不可用，请换一个模型',
  creative_model_rejected: '模型服务拒绝了这次请求，请重试或换一个模型',
  creative_model_balance_exhausted: '模型服务额度不足，请稍后再试或换一个模型',
  creative_model_capability_missing: '当前模型不支持这次请求，请换一个模型',
  creative_model_empty_result: '模型没有给出回答，请重试',
  creative_model_turn_limit: '已达到本次思考轮数上限',
  creative_tool_limit: '模型一次发起的工具调用过多，已停止',
  creative_tool_not_allowed: '模型调用了未授权的工具，已停止',
  creative_egress_revoked: '外发同意已撤回，已停止',
  creative_egress_required: '发送前说明有更新，重新同意后才能继续',
  creative_egress_library_closed:
    '素材库检索已关闭，本次运行已停止；需要时在「外发说明」里重新打开',
  creative_skill_unavailable: '所选 Skill 已不可用',
  creative_llm_budget_exceeded: '本月模型额度已用完',
  creative_turn_reserve_limit: '整理后仍超过单次请求的预留上限，下一步尚未发送。已完成的编辑仍保留，可从当前作品分段继续。',
  creative_turn_message_limit: '这次操作积累的消息过多。已完成的编辑仍保留，请从当前作品接着做剩余部分。',
  creative_turn_window_limit: '整理后的必要内容仍超出本轮输入窗口。已完成的编辑仍保留，可分开处理参考或换用更大窗口的模型。',
  creative_context_limit: '本次所需内容超出上下文容量。请缩小读取范围、分次提供参考，或换用更大窗口的模型。已完成的编辑仍保留。',
  creative_input_unavailable: '引用的内容已不可读',
  creative_canvas_integrity: '画布数据校验未通过，已停止修改，请联系我们处理',
  creative_tool_failing: '同一工具多次出错，已停止执行，请稍后再试',
  creative_compaction_failed: '上下文整理没有完成，会话保持原样',
}
export function runFailure(code?: string): string {
  if (!code) return ''
  return failures[code] ?? '本次执行未能完成，请重试'
}
// 首页发送被明确拒绝时说明原因。参考图过期在服务端看来就是找不到。
const refusals: Record<string, string> = {
  archived_read_only: '项目已归档，恢复后才能发送',
  creative_segment_unsupported: '所选 Skill 或引用的内容暂不能使用',
}
export function sendRefusal(
  error: Error & { code?: string },
  hasImages: boolean,
): string {
  const code = error.code ?? ''
  if (code === 'not_found' && hasImages) return '参考图已过期，请重新添加'
  return failures[code] ?? refusals[code] ?? error.message
}

// 发送前说明的版本：这一版前端展示的说明文字。与后端 creativeagent.policyVersion
// 一致，两边一起改（单测会核对）。服务端报的版本与这里不同，说明页面是旧的，
// 不能拿旧文字去换新版本的同意，提示刷新。
export const egressPolicyVersion = 'egress-2026-11-1'
