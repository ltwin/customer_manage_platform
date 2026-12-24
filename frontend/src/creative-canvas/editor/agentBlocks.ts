import { isBrushHint, type BrushHint } from './brushHints.ts'
import type { components } from '../../api/schema'
import type { ContextUsage } from './agentContext.ts'
import { runLabels, type AgentRun } from './agentState.ts'

export type AgentBlock = components['schemas']['CreativeAgentBlock']
export type RunEvent = components['schemas']['CreativeAgentRunEvent']
export type ToolTask = components['schemas']['CreativeAgentToolTask']
type ToolPayload = components['schemas']['CreativeAgentToolPayload']
type BlockUpdated = components['schemas']['CreativeAgentBlockUpdated']

// What one run looks like right now: the snapshot plus every event after it.
export interface RunView {
  run: AgentRun
  // Ordered by ordinal. Blocks are only appended, never removed or reordered.
  blocks: AgentBlock[]
  // The last event folded in; the stream resumes after it.
  seq: string
  // The last run-level event folded in. A snapshot at or past it has run
  // fields at least as new as ours.
  runSeq: string
  // The server speaks an envelope this page does not know.
  outdated: boolean
  // The context this run's last model request carried, from its events.
  usage?: ContextUsage
}

// 'resync': the local copy cannot absorb this event; re-read the snapshot.
export type Applied = RunView | 'resync' | 'outdated'

// Payload versions this page renders. A newer one degrades that block alone.
const supported: Record<string, number> = {
  text: 1,
  thinking: 1,
  tool: 1,
  plan: 1,
  notice: 1,
  compaction: 1,
  input: 1,
}
const processTypes = new Set(['thinking', 'tool', 'plan'])

export function renderable(block: AgentBlock): boolean {
  return block.payload_version <= (supported[block.type] ?? 0)
}

// 运行里画得出来的 input 块所带的消息：对话里不再单独画一遍。画不出来的
// 块只剩占位，那条消息仍由对话画。
export function blockTask(block: AgentBlock): ToolTask | undefined {
  if (block.type !== 'tool' || !renderable(block)) return
  const task = (block.payload as ToolPayload).task
  if (task?.run_id === block.run_id && /^cctask_/.test(task.handle) && /^\d+$/.test(task.revision))
    return task
}

export function newerTask(left: ToolTask, right?: ToolTask): ToolTask {
  return right?.handle === left.handle && BigInt(right.revision) > BigInt(left.revision)
    ? right
    : left
}

// An old run can gain a task result without advancing its closed SSE log.
function mergeTaskBlocks(old: AgentBlock[], next: AgentBlock[]): AgentBlock[] {
  const prior = new Map(old.map((block) => [block.id, blockTask(block)]))
  return next.map((block) => {
    const task = blockTask(block)
    const prev = prior.get(block.id)
    if (!prev || !task || newerTask(task, prev) === task) return block
    return { ...block, payload: { ...block.payload, task: prev } }
  })
}

export function inputMessageIDs(blocks: AgentBlock[]): string[] {
  return blocks.flatMap((block) =>
    block.type === 'input' && renderable(block)
      ? [String((block.payload as { message_id?: unknown }).message_id)]
      : [],
  )
}

export function fromSnapshot(snapshot: AgentRun): RunView {
  const { blocks, snapshot_seq: seq, ...run } = snapshot
  const at = seq ?? run.last_event_seq
  return { run, blocks: blocks ?? [], seq: at, runSeq: at, outdated: false }
}

// A snapshot read can race the stream. One behind our events still knows the
// run's own fields if it is not behind the last run-level event.
export function mergeSnapshot(
  old: RunView | undefined,
  snapshot: AgentRun,
): RunView {
  const next = fromSnapshot(snapshot)
  // Usage arrives only as events; a snapshot never carries it.
  if (!old) return next
  if (BigInt(next.seq) >= BigInt(old.seq))
    return { ...next, blocks: mergeTaskBlocks(old.blocks, next.blocks), usage: old.usage }
  if (BigInt(next.seq) >= BigInt(old.runSeq))
    return { ...old, run: next.run, runSeq: next.seq }
  return old
}

function isRunState(value: unknown): value is AgentRun['state'] {
  return typeof value === 'string' && value in runLabels
}

export function applyEvent(view: RunView, event: RunEvent): Applied {
  // Only the envelope version gates merging; block payloads carry their own.
  if ((event.schema_version as number) !== 1) return 'outdated'
  const seq = BigInt(event.seq)
  if (seq <= BigInt(view.seq)) return view
  if (seq !== BigInt(view.seq) + 1n) return 'resync'
  if (event.type === 'block.created') {
    const block = event.payload as AgentBlock
    const last = view.blocks.at(-1)
    if (last && BigInt(block.ordinal) <= BigInt(last.ordinal)) return 'resync'
    return { ...view, seq: event.seq, blocks: [...view.blocks, block] }
  }
  if (event.type === 'block.updated') {
    const change = event.payload as BlockUpdated
    const index = view.blocks.findLastIndex(
      (block) => block.id === change.block_id,
    )
    const old = view.blocks[index] as AgentBlock | undefined
    if (!old || BigInt(change.revision) !== BigInt(old.revision) + 1n)
      return 'resync'
    const block: AgentBlock = { ...old, revision: change.revision }
    if (change.state) block.state = change.state
    if (change.finished_at) block.finished_at = change.finished_at
    if (change.payload_version) block.payload_version = change.payload_version
    if (change.patch?.set) {
      block.payload = change.patch.set
      const task = blockTask(block)
      const prior = blockTask(old)
      if (task && prior && newerTask(task, prior) === prior)
        block.payload = { ...block.payload, task: prior }
    }
    else if (change.patch?.append) {
      const { path, text } = change.patch.append
      const before = old.payload[path]
      block.payload = {
        ...old.payload,
        [path]: (typeof before === 'string' ? before : '') + text,
      }
    }
    const blocks = view.blocks.slice()
    blocks[index] = block
    return { ...view, seq: event.seq, blocks }
  }
  if (event.type === 'context.usage')
    return { ...view, seq: event.seq, usage: event.payload as ContextUsage }
  // Run-level events name only what changed; the caller re-reads the snapshot
  // for the rest (revision, waiting token, timestamps).
  const { state, error_code: code, settlement_state: settlement } =
    event.payload
  const run = { ...view.run }
  if (isRunState(state)) run.state = state
  if (typeof code === 'string' && code) run.error_code = code
  if (
    settlement === 'not_started' ||
    settlement === 'pending' ||
    settlement === 'settled' ||
    settlement === 'unknown'
  )
    run.settlement_state = settlement
  return { ...view, run, seq: event.seq, runSeq: event.seq }
}

export function isFinished(run: AgentRun): boolean {
  return ['succeeded', 'partial', 'failed', 'cancelled'].includes(run.state)
}

// A segment is the longest stretch of adjacent process blocks; any conclusion
// block ends it. It only ever grows at its tail, so its first block names it.
export type TurnItem =
  | { kind: 'block'; block: AgentBlock }
  | { kind: 'segment'; id: string; blocks: AgentBlock[] }

export function layout(blocks: AgentBlock[]): TurnItem[] {
  const items: TurnItem[] = []
  let run: AgentBlock[] = []
  const close = () => {
    if (run.length > 1) items.push({ kind: 'segment', id: run[0].id, blocks: run })
    else if (run.length) items.push({ kind: 'block', block: run[0] })
    run = []
  }
  for (const block of blocks) {
    if (block.hidden) continue
    if (processTypes.has(block.type)) {
      run.push(block)
      continue
    }
    close()
    items.push({ kind: 'block', block })
  }
  close()
  return items
}

export function seconds(ms: number): string {
  return `${Math.max(1, Math.round(ms / 1000))} 秒`
}

// The header of a folded segment. Time runs from its first block starting to
// its last one finishing, so waiting for the photographer is not counted.
export function segmentSummary(blocks: AgentBlock[]): string {
  const end = blocks.at(-1)?.finished_at
  const parts = [
    end
      ? `已处理 ${seconds(Date.parse(end) - Date.parse(blocks[0].started_at))}`
      : '处理中',
  ]
  const tools = blocks.filter((block) => block.type === 'tool')
  if (tools.length) parts.push(`${tools.length} 次操作`)
  const failed = tools.filter((block) => block.state === 'failed').length
  if (failed) parts.push(`${failed} 项失败`)
  if (blocks.some((block) => block.state === 'interrupted')) parts.push('已停止')
  return parts.join(' · ')
}

// The tail segment of a live run is the current work: its rows show and it has
// no header yet. Once something follows it or the run ends it folds, and from
// then on the photographer's choice stands.
export function segmentOpen(
  chosen: boolean | undefined,
  settled: boolean,
): boolean {
  return settled ? (chosen ?? false) : true
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export interface PlanStep {
  key: string
  title: string
  state: string
}
export function planSteps(block: AgentBlock): PlanStep[] {
  const steps = block.payload.steps
  if (!Array.isArray(steps)) return []
  return steps.flatMap((step: unknown) =>
    typeof step === 'object' && step !== null
      ? [
          {
            key: text((step as Record<string, unknown>).key),
            title: text((step as Record<string, unknown>).title),
            state: text((step as Record<string, unknown>).state),
          },
        ]
      : [],
  )
}

export function nodeRefs(block: AgentBlock): string[] {
  const refs = block.payload.node_refs
  if (!Array.isArray(refs)) return []
  return refs.flatMap((ref: unknown) => {
    const id =
      typeof ref === 'object' && ref !== null
        ? text((ref as Record<string, unknown>).node_id)
        : ''
    return id ? [id] : []
  })
}

// What the status row says the run is doing right now.
export function currentStep(view: RunView): string {
  if (view.run.state === 'waiting_client') {
    if (view.run.wait_reason === 'slot_busy') return '等待其他助手运行结束'
    if (view.run.wait_reason === 'tool_task') return '等待工具完成'
    return runLabels.waiting_client
  }
  const open = view.blocks.findLast(
    (block) => !block.hidden && !block.finished_at,
  )
  if (open?.type === 'tool') return text(open.payload.title) || '正在处理'
  if (open?.type === 'text') return '正在回复'
  if (open?.type === 'compaction') return '正在整理上下文'
  return view.run.state === 'running' ? '正在思考' : runLabels[view.run.state]
}

export type ImageRunTarget = { documentID: string; nodeID: string }

export function imageWriteBlock(block: AgentBlock, target: ImageRunTarget) {
  if (block.payload.trial_action === 'draw' || block.payload.trial_action === 'discard') return false
  if (block.type !== 'tool' || !renderable(block) ||
      !['edit_image_doc', 'transform_image_layer', 'paint_image'].includes(text(block.payload.tool_key))) return false
  // A run can write several documents. Only use a node reference if there
  // is no explicit document and the tool has a single, unambiguous target.
  if (block.payload.document_id !== undefined) return block.payload.document_id === target.documentID
  const refs = nodeRefs(block)
  return refs.length === 1 && refs[0] === target.nodeID
}

// Destructive edits are actionable only on the original live tool call.
// A later step cannot reuse the same card to ask for a different document.
export function imageDecisionPlan(block: AgentBlock, runID: string, finished = false) {
  if (block.type !== 'tool' || block.hidden || !renderable(block) || block.run_id !== runID) return
  const task = blockTask(block)
  if (task && (task.state !== 'running' || task.tool_key !== block.payload.tool_key)) return
  if ((finished || block.state !== 'running') && task?.mode !== 'background') return
  const payload = block.payload as ToolPayload
  const plan = payload.image_plan
  if (!plan || plan.state === 'applied' || plan.run_id !== runID || !text(payload.document_id) ||
      !['edit_image_doc', 'export_image', 'transform_image_layer', 'paint_image'].includes(payload.tool_key) ||
      !text(plan.resolution_id) || !/^[1-9]\d*$/.test(text(plan.at_revision))) return
  for (const items of [plan.targets, plan.operations]) {
    if (!Array.isArray(items) || !items.length || !items.every(item => text(item).trim())) return
  }
  return { documentID: text(payload.document_id), plan }
}

// Only the server's matching successful task may offer settings. Ignore
// prose, proposed tool arguments, failed jobs and other document tabs.
export function paintedBrushes(blocks: readonly AgentBlock[], run: string, document: string) {
  const tips = new Map<string, BrushHint>()
  let partial = false
  for (const b of blocks) {
    if (b.hidden || b.run_id !== run || b.type !== 'tool') continue
    const task = blockTask(b)
    const r = task?.result
    if (!r || task.state !== 'succeeded' || task.tool_key !== b.payload.tool_key ||
        !['paint_image', 'edit_image_doc'].includes(task.tool_key) ||
        task.tool_step_id !== b.payload.step_id || r.document_id !== document ||
        (b.payload.document_id && b.payload.document_id !== document) ||
        (!/^\d+$/.test(text(r.written_revision)) && !(b.payload.trial_action === 'draw' && /^trial_[a-f0-9-]{36}$/.test(text(r.trial_id))))) continue
    partial ||= r.brush_partial === true
    if (Array.isArray(r.brush_hints)) for (const hint of r.brush_hints.filter(isBrushHint)) tips.set(JSON.stringify(hint), hint)
  }
  return { hints: [...tips.values()], partial }
}

export type ImageTrial = {
  id: string
  document: string
  base: string
  ordinal: number
  targets: string[]
  views: { revision: string; backdrop: string }[]
}

// Reconstruct choices from receipts, including after a page refresh. Neither
// a proposed tool input nor an observation by itself creates an option.
export function imageTrials(blocks: readonly AgentBlock[], run: string) {
  const byID = new Map<string, ImageTrial>()
  let ordinal = 0
  for (const block of blocks) {
    if (block.hidden || block.run_id !== run || !renderable(block) || block.type !== 'tool') continue
    const p = block.payload
    const decision = byID.get(text(p.trial_id))
    if (decision && p.document_id === decision.document && block.state === 'succeeded' &&
        (p.trial_action === 'apply' || p.trial_action === 'discard')) byID.delete(decision.id)
    const task = blockTask(block)
    const r = task?.result
    if (!r || task.state !== 'succeeded' || task.tool_key !== p.tool_key || r.document_id !== p.document_id) continue
    const id = text(r.trial_id)
    const document = text(r.document_id)
    if (!document || !/^trial_[a-f0-9-]{36}$/.test(id)) continue
    if ((p.tool_key === 'paint_image' || p.tool_key === 'edit_image_doc') &&
        p.trial_action === 'draw' && /^\d+$/.test(text(r.base_revision)) && !byID.has(id)) {
      const targets = Array.isArray(r.target_layer_ids) ? r.target_layer_ids.filter((x): x is string => typeof x === 'string') : []
      byID.set(id, { id, document, base: text(r.base_revision), ordinal: ++ordinal, targets, views: [] })
    }
    const item = byID.get(id)
    const revision = text(r.content_revision_id)
    if (item && p.tool_key === 'inspect_image' && item.document === document && item.base === r.rendered_revision &&
        revision && ['composite', 'light', 'dark'].includes(text(r.backdrop)) && !item.views.some(v => v.revision === revision))
      item.views.push({ revision, backdrop: text(r.backdrop) })
  }
  return Array.from(byID.values())
}

// Only the explicit marker inserted by the choice button is a UI action.
// Free text goes straight to the assistant. Actual adoption always rechecks.
export function selectedTrialTargets(trials: ImageTrial[], doc: string,
  segments: readonly { type: string; text?: string }[]) {
  const lines = new Set(segments.flatMap(s => s.type === 'text' ? s.text?.split('\n') ?? [] : []))
  const selected = trials.filter(t => t.document === doc && lines.has(trialChoice(t.ordinal, t.id)))
  return selected.length ? [...new Set(selected.flatMap(t => t.targets))] : undefined
}

export function trialChoice(ordinal: number, id: string) {
  return '请采用试画 ' + ordinal + '（' + id + '）。'
}
