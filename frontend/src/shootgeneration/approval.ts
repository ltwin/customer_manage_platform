import { directionIssue } from './artDirection.ts'
import type { components } from '../api/schema'
import {
  currentAccount,
  read,
  send,
  type Canvas,
  type CanvasNode,
  type Receipt,
} from '../creative-canvas/editor/api.ts'
import { type Execution, type Prompt } from '../creative-canvas/editor/generation.ts'
import { checkedDraft, estimate } from './useDraft.ts'
import { executionInput, inputIssue, refIDs, type Model, type Quote, type Offer } from './parameters.ts'
import type { Research } from '../shootroom/study.ts'
import type { Character } from '../creative-canvas/assets/character.ts'
import type { TargetStyle } from './role.ts'
import { visibleImage } from './role.ts'

export type RoleChoice = {
  research: Research
  card: Character
  prompt?: string
  style: TargetStyle
  inspect: boolean
}
export type Approval = {
  operation: components['schemas']['CreativeRequestExecutionRequest']
  output: string
  offer: string
  role?: RoleChoice
  execution?: string
  review?: string
  saved?: string
  savedRevision?: string
  continued?: boolean
  saveOp?: { id: string; created: string }
  stopped?: boolean
}
export function approvalKey(c: string, id: string) {
  return ['shoot16', currentAccount(), c, id].join('.')
}
export function loadApproval(key: string): Approval | undefined {
  try {
    const entry = JSON.parse(localStorage.getItem(key) ?? 'null') as Approval | null
    return entry?.operation?.operation_id && entry.output === entry.operation.payload.node_id
      ? entry
      : undefined
  } catch {
    return
  }
}
export function remember(key: string, value: Approval) {
  localStorage.setItem(key, JSON.stringify(value))
}
export type Target = {
  canvas: Canvas
  node: CanvasNode
  model: Model
  prompt: Prompt
  quote: Quote
  /** Execution verified as terminal by the storyboard retry path. */
  retryOf?: string
  offer: Offer
  role?: RoleChoice
}
export async function validateApproval(input: Target) {
  const { canvas, node, model, prompt, quote, offer, role } = input
  const owner = currentAccount()
  if (!owner) throw Error('请先登录')
  const { current, live } = await checkedDraft(canvas, node, prompt)
  const issue = inputIssue(current, live, prompt, model)
  if (issue) throw Error(issue)
  if (offer.id !== node.id || !live.prompt || live.status.active_execution_id) throw Error('生成目标已变化。')
  if (offer.purpose === 'character_sheet') {
    if (!role?.card.appearance.trim() || !role.card.name.trim() || role.research.question)
      throw Error('请核对角色资料后再生成。')
    if (offer.art) {
      const problem = directionIssue(prompt.text, role.style)
      if (problem) throw Error(problem)
    }
    if (
      role.research.originalCard &&
      !current.nodes.some(
        (n) =>
          n.metadata.type_key === 'core.character' &&
          n.data.content_revision_id === role.research.originalCard,
      )
    )
      throw Error('原角色卡发生了变化，请重新核对。')
    if (refIDs(prompt).some((id) => !visibleImage(current.nodes, id)))
      throw Error('参考图已更新或移除，请重新选择。')
  }
  const value = await estimate(owner, current, live, model)
  if (
    value.provider !== quote.provider ||
    value.currency !== quote.currency ||
    value.estimate_micros !== quote.estimate_micros ||
    value.upper_micros !== quote.upper_micros
  )
    throw Error('估价已经变化，请刷新后确认。')
  if (owner !== currentAccount()) throw Error('登录账号已改变')
  return executionInput(current, live, model)
}

function recordExecution(canvas: string, key: string, entry: Approval, result: Partial<Execution>): Approval {
  const current = loadApproval(key)
  if (
    key !== approvalKey(canvas, entry.output) ||
    current?.operation.operation_id !== entry.operation.operation_id ||
    result.canvas_id !== canvas ||
    result.node_id !== entry.output ||
    !result.execution_id ||
    (current.execution && current.execution !== result.execution_id)
  )
    throw Error('生成回执暂时无法核对。')
  if (current.execution) return current
  const saved = { ...current, execution: result.execution_id }
  remember(key, saved)
  return saved
}

// A refreshed node may already show a result before the POST reaches the
// tab. Bind the original operation, never infer ownership from a thumbnail.
export async function recoverExecution(canvas: string, key: string, entry: Approval, signal?: AbortSignal) {
  const op = entry.operation.operation_id
  if (key !== approvalKey(canvas, entry.output)) throw Error('会话已改变')
  const receipt = await read<Receipt>('/operations/' + encodeURIComponent(op), signal)
  if (
    signal?.aborted ||
    receipt.operation_id !== op ||
    receipt.operation_type !== 'canvas.submit_generation' ||
    receipt.result_kind !== 'node_execution' ||
    typeof receipt.response.execution_id !== 'string' ||
    receipt.response.execution_id !== receipt.result_id
  )
    throw Error('未能核对提交记录。')
  return recordExecution(canvas, key, entry, receipt.response)
}

export async function submitOnce(canvas: string, key: string, entry: Approval): Promise<Approval> {
  const account = currentAccount()
  if (!account || key !== approvalKey(canvas, entry.output)) throw Error('会话已改变')
  const current = loadApproval(key)
  if (current?.operation.operation_id !== entry.operation.operation_id) throw Error('请核对最新的执行记录。')
  if (current.execution) return current
  let result: Execution
  try {
    result = await send<Execution>(
      account,
      '/canvases/' + canvas + '/executions',
      JSON.stringify(entry.operation),
      entry.operation.operation_id,
    )
  } catch (e) {
    // Only a definitive refusal can discard an unsent operation. A lost
    // receipt must be recovered with the same idempotency key.
    if (
      e instanceof Error &&
      'status' in e &&
      [400, 401, 403, 404, 409, 422].includes(Number(e.status)) &&
      loadApproval(key)?.operation.operation_id === entry.operation.operation_id
    ) {
      localStorage.removeItem(key)
      throw e
    }
    try {
      return await recoverExecution(canvas, key, entry)
    } catch {
      throw e
    }
  }
  return recordExecution(canvas, key, entry, result)
}

// Persist the intent before sending. A lost response can only replay that
// exact operation. No automatic retry of a completed or rejected job.
export async function approve(input: Target, onPrepared?: (operation: string) => void) {
  const key = approvalKey(input.canvas.id, input.node.id)
  const commit = async () => {
    const old = loadApproval(key)
    if (old && !old.execution) throw Error('先核对上一次生成回执。')
    // A later manual retry may also have failed. Only supersede the known
    // failed receipt from this exact card. checkedDraft rechecks the latest ID.
    const status = input.node.status
    const priorFailure =
      input.retryOf &&
      old?.execution === input.retryOf &&
      old.offer === input.offer.block &&
      status.generation_state === 'failed' &&
      status.error !== 'generation_unverified'
    if (old && old.execution !== status.latest_execution_id && !priorFailure)
      throw Error('这份任务已有新执行，请核对画布。')
    const payload = await validateApproval(input)
    const entry: Approval = {
      output: input.node.id,
      offer: input.offer.block,
      role: input.role,
      operation: {
        operation_id: crypto.randomUUID(),
        client_created_at: new Date().toISOString(),
        payload,
      },
    }
    if (key !== approvalKey(input.canvas.id, input.node.id)) throw Error('账号已切换。')
    remember(key, entry)
    // On a reused node only this operation can supply the new receipt.
    onPrepared?.(entry.operation.operation_id)
    return submitOnce(input.canvas.id, key, entry)
  }
  return navigator.locks
    ? navigator.locks.request(key, { ifAvailable: true }, (lock) => {
        if (!lock) throw Error('另一个窗口正在提交')
        return commit()
      })
    : commit()
}
