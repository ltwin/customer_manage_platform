import {
  createContext,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { create } from 'zustand'
import type { components } from '../../api/schema'
import { ApiError } from '../../api/transport.ts'
import { watchStream } from '../../api/watchStream.ts'
import { requestPaintCheck } from '../../creative-image/host/paintProgress.ts'
import type { SceneContext } from '../../creative-scene/context.ts'
import { characterViews, type Character } from '../assets/character.ts'
import * as api from './api.ts'
import {
  applyEvent,
  blockTask,
  newerTask,
  isFinished,
  mergeSnapshot,
  type AgentBlock,
  type RunEvent,
  type RunView,
  type ToolTask,
} from './agentBlocks.ts'
import { builtinSkills, type Skill } from './agentContext.ts'
import { outgoingParts, type MessagePart } from './agentOutgoing.ts'
import { steerSegments, type QueuedMessage, type SteerSegment } from './agentQueue.ts'
import {
  agentSegments,
  draftMaterials,
  revisionText,
  sceneRefsInOrder,
  type AgentMaterial,
  type SceneRefDraft,
} from './agentReferences.ts'
import type { PromptReference } from './promptReferences.ts'
import {
  agentStep,
  definitelyRejected,
  pendingAgentChain,
  readDraft,
  reloadDraft,
  stepBody,
  type AgentDraft,
  type AgentRun,
  type AgentStep,
  type PendingAgentChain,
} from './agentState.ts'
import { notifyCanvasInvalidate } from './canvasEvents.ts'

// Runs live outside the panel: closing it does not stop following a run, and
// reopening it finds every block and every expanded row where they were.
interface RunsState {
  runs: Record<string, RunView | undefined>
  // Expanded/collapsed choices, keyed by block id (`segment:<first block id>`
  // for a segment). Absent means the photographer has not chosen.
  open: Record<string, boolean | undefined>
  // A stop the photographer asked for, until the run's own snapshot says it
  // ended: the view at the click, frozen as stopped, so text still streaming
  // in does not keep growing on screen. The stream folds into `runs` beneath.
  stopping: Record<string, RunView | undefined>
  taskControls: Record<string, TaskControl | undefined>
}

export const useAgentRuns = create<RunsState>(() => ({
  runs: {},
  open: {},
  stopping: {},
  taskControls: {},
}))

// shownRun is the view to draw: a stop on its way wins over the stream.
export function shownRun(state: RunsState, id: string): RunView | undefined {
  return state.stopping[id] ?? state.runs[id]
}

// freezeStopping shows the run as stopped from the click on. Its open blocks
// are interrupted the way the server closes them when the run ends.
export function freezeStopping(run: AgentRun) {
  useAgentRuns.setState((state) => {
    const view = state.runs[run.id] ?? {
      run,
      blocks: [],
      seq: '0',
      runSeq: '0',
      outdated: false,
    }
    const frozen: RunView = {
      ...view,
      run: { ...view.run, state: 'cancelled' },
      blocks: view.blocks.map((block) =>
        block.finished_at ? block : { ...block, state: 'interrupted' },
      ),
    }
    return { stopping: { ...state.stopping, [run.id]: frozen } }
  })
}

// releaseStopping goes back to the stream's view, as when the stop failed.
export function releaseStopping(id: string) {
  useAgentRuns.setState((state) => ({
    stopping: without(state.stopping, id),
  }))
}

function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => key !== id),
  )
}

export function setOpen(id: string, open: boolean) {
  useAgentRuns.setState((state) => ({ open: { ...state.open, [id]: open } }))
}

// Once the run's own view has ended, a frozen stop gives way to it: what the
// server kept is what the conversation shows from then on.
function put(id: string, view: RunView) {
  useAgentRuns.setState((state) => ({
    runs: { ...state.runs, [id]: view },
    ...(isFinished(view.run) && state.stopping[id]
      ? { stopping: without(state.stopping, id) }
      : {}),
  }))
}

const pollMs = 2000
const followers = new Map<string, AbortController>()
let workspaceGeneration = 0

// followRun reads the run once and, while it is unfinished, follows its event
// log. Calling it again for the same run is a no-op.
export function followRun(id: string) {
  const current = useAgentRuns.getState().runs[id]
  if (followers.has(id) || (current && isFinished(current.run))) return
  const controller = new AbortController()
  followers.set(id, controller)
  void follow(id, controller.signal).finally(() => {
    if (followers.get(id) === controller) followers.delete(id)
  })
}

// forgetRuns ends every stream and drops what was read, for when the canvas
// or the account changes.
export function forgetRuns() {
  workspaceGeneration++
  for (const controller of followers.values()) controller.abort()
  followers.clear()
  stepDetails.clear()
  useAgentRuns.setState({ runs: {}, open: {}, stopping: {}, taskControls: {} })
}

async function readRun(id: string, signal: AbortSignal) {
  const generation = workspaceGeneration
  const snapshot = await api.read<AgentRun>(
    `/agent-runs/${encodeURIComponent(id)}`,
    signal,
  )
  if (signal.aborted || generation !== workspaceGeneration) return
  const old = useAgentRuns.getState().runs[id]
  put(id, { ...mergeSnapshot(old, snapshot), outdated: !!old?.outdated })
}

export function refreshListedRuns(runs: AgentRun[], signal: AbortSignal) {
  // A canvas invalidation can arrive before (or during a break in) run SSE.
  // If the list has seen a newer event, read the blocks at that sequence.
  const cached = useAgentRuns.getState().runs
  for (const run of runs) {
    const view = cached[run.id]
    if (view && BigInt(run.last_event_seq) > BigInt(view.seq))
      void readRun(run.id, signal).catch(() => undefined)
  }
}

export function refreshTaskRuns(conversation: string, signal: AbortSignal) {
  // Canvas invalidation also covers finished runs: their event streams are
  // closed, but a task on one of their cards may still be running.
  const views = Object.values(useAgentRuns.getState().runs).filter(
    (view) => view?.run.conversation_id === conversation &&
      view.blocks.some((block) => blockTask(block)?.state === 'running'),
  )
  return Promise.allSettled(views.map((view) => readRun(view!.run.id, signal)))
}

async function follow(id: string, signal: AbortSignal) {
  const load = () => readRun(id, signal)
  const view = () => useAgentRuns.getState().runs[id]
  while (!view()) {
    try {
      await load()
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiError && [401, 403, 404].includes(error.status))
        return
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
    if (signal.aborted) return
  }
  if (isFinished(view()!.run)) return

  const stream = new AbortController()
  signal.addEventListener('abort', () => stream.abort(), { once: true })
  // While the stream cannot connect, the snapshot is polled instead.
  let poll: ReturnType<typeof setInterval> | undefined
  const stopPolling = () => {
    clearInterval(poll)
    poll = undefined
  }
  const refresh = () =>
    load()
      .catch(() => undefined)
      .then(() => {
        const now = view()
        if (now && isFinished(now.run)) stream.abort()
      })
  try {
    await watchStream({
      connect: (cursor, connection) =>
        api.connectRunEvents(id, cursor, connection),
      signal: stream.signal,
      cursor: () => view()?.seq,
      onEvent: (frame) => {
        stopPolling()
        const old = view()
        if (!old) return 'snapshot'
        const event = JSON.parse(frame.data) as RunEvent
        const next = applyEvent(old, event)
        if (next === 'outdated') {
          // Nothing later can be merged either; fall back to snapshots.
          put(id, { ...old, outdated: true })
          stream.abort()
          return
        }
        if (next === 'resync') return 'snapshot'
        if (next !== old) put(id, next)
        if (event.type === 'background_tool.completed') notifyCanvasInvalidate()
        // Run-level events name only what changed; read the rest. Usage is
        // whole in its event and changes nothing a snapshot would show.
        if (!event.type.startsWith('block.') && event.type !== 'context.usage')
          void refresh()
      },
      onSnapshotRequired: load,
      onError: (error) => {
        if (error.terminal) return
        poll ??= setInterval(() => void refresh(), pollMs)
      },
    })
  } finally {
    stopPolling()
  }
  while (!signal.aborted && view()?.outdated && !isFinished(view()!.run)) {
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    await load().catch(() => undefined)
  }
}

export type TaskControl = {
  action: 'detach' | 'cancel'
  step: AgentStep
  phase: 'sending' | 'unknown' | 'rejected' | 'confirmed'
  receipt?: ToolTask
  error?: string
}

function setTaskControl(handle: string, value: TaskControl) {
  useAgentRuns.setState((state) => ({
    taskControls: { ...state.taskControls, [handle]: value },
  }))
}

function currentTask(task: ToolTask): ToolTask {
  const view = useAgentRuns.getState().runs[task.run_id]
  const current = view?.blocks.map(blockTask).find((entry) => entry?.handle === task.handle)
  return newerTask(task, current)
}

function confirms(task: ToolTask, action: TaskControl['action']): boolean {
  return task.state !== 'running' || (action === 'detach' && task.mode === 'background')
}

function checkPaintTask(account: string, task: ToolTask) {
  if (task.tool_key === 'paint_image' || task.tool_key === 'edit_image_doc') {
    requestPaintCheck(account, task.tool_step_id)
  }
}

export function runningPaintChecks(account: string, run: string) {
  // Capture before freezing the run. A detached sibling keeps its own lease.
  const { runs, taskControls } = useAgentRuns.getState()
  const tasks = runs[run]?.blocks.map(blockTask).map(t => t && newerTask(t, taskControls[t.handle]?.receipt))
    .filter((t): t is ToolTask => t?.state === 'running' && t.mode === 'foreground')
  return () => tasks?.forEach(t => checkPaintTask(account, t))
}

export async function controlToolTask(
  account: string,
  task: ToolTask,
  action: TaskControl['action'],
) {
  const before = useAgentRuns.getState().taskControls[task.handle]
  if (before?.phase === 'sending') return
  const step = before?.phase === 'unknown' && before.action === action
    ? before.step
    : agentStep(`/agent-tool-tasks/${encodeURIComponent(task.handle)}/${action}`, {})
  const pending: TaskControl = { action, step, phase: 'sending', receipt: before?.receipt }
  setTaskControl(task.handle, pending)
  const owns = () => useAgentRuns.getState().taskControls[task.handle] === pending

  const confirm = (receipt: ToolTask) => {
    setTaskControl(task.handle, { ...pending, phase: 'confirmed', receipt })
    if (receipt.state === 'cancelled') checkPaintTask(account, receipt)
  }
  const send = () => api.send<ToolTask>(account, step.path, stepBody(step), step.operation, AbortSignal.timeout(8000))
  const refresh = () => readRun(task.run_id, AbortSignal.timeout(5000)).catch(() => undefined)
  try {
    let receipt: ToolTask
    try {
      receipt = await send()
    } catch (error) {
      if (definitelyRejected(error) || !owns()) throw error
      await refresh()
      if (!owns()) return
      const seen = currentTask(task)
      receipt = confirms(seen, action) ? seen : await send()
    }
    if (owns()) {
      confirm(receipt)
      notifyCanvasInvalidate()
    }
  } catch (error) {
    if (!owns()) return
    if (definitelyRejected(error)) {
      setTaskControl(task.handle, { ...pending, phase: 'rejected', error: error.message })
      void refresh()
      return
    }
    await refresh()
    if (!owns()) return
    const seen = currentTask(task)
    if (confirms(seen, action)) {
      confirm(seen)
      return
    }
    setTaskControl(task.handle, { ...pending, phase: 'unknown', error: '暂时无法确认结果，请重试确认。' })
  }
}

// What rows need from the page around them. Only the rows that use it
// subscribe, so a canvas edit does not re-render the conversation.
export interface TurnContext {
  chooseTrial?: (run: string, ordinal: number, id: string) => void
  canvas?: api.Canvas | null
  // The page's account: restoring a scene from the run's change list writes as it.
  account?: string
  taskReadOnly?: boolean
  stopRun?: { id: string; stop: () => void }
  // Re-runs one failed read of a finished run; absent while it cannot be sent.
  retry?: (runID: string, stepID: string) => void
  // Titles of what the photographer referenced, for messages drawn in a run.
  titleOf?: (revisionID: string) => string | undefined
  // Opens CharacterDialog in edit mode for a character card asset.
  onEditCharacter?: (asset: api.Asset) => void
  // Places the current latest version of a character card asset onto the canvas.
  onPlaceCharacter?: (asset: api.Asset) => Promise<boolean>
}
export const AgentTurnContext = createContext<TurnContext>({})

type BlockDetail = components['schemas']['CreativeAgentBlockDetail']
type SkillPage = components['schemas']['CreativeAgentSkillPage']
type Segment = components['schemas']['CreativeAgentInstructionSegment']

const stepDetails = new Map<string, Promise<BlockDetail>>()

/** Cached step detail per (run, step/block); clears on workspace change or read failure. */
export function cachedStepDetail(
  block: Pick<AgentBlock, 'id' | 'run_id' | 'payload'>,
  read: <T>(path: string) => Promise<T> = api.read,
): Promise<BlockDetail> {
  const stepKey =
    (typeof block.payload.detail_ref === 'string' && block.payload.detail_ref) ||
    (typeof block.payload.step_id === 'string' && block.payload.step_id) ||
    block.id
  const cacheKey = `${block.run_id}:${stepKey}`
  let promise = stepDetails.get(cacheKey)
  if (!promise) {
    promise = read<BlockDetail>(
      `/agent-runs/${encodeURIComponent(block.run_id)}/blocks/${encodeURIComponent(block.id)}/detail`,
    )
    stepDetails.set(cacheKey, promise)
    promise.catch(() => {
      if (stepDetails.get(cacheKey) === promise) stepDetails.delete(cacheKey)
    })
  }
  return promise
}

export type CharacterToolKey = 'create_character' | 'revise_character'

export function isCharacterToolKey(key: string): key is CharacterToolKey {
  return key === 'create_character' || key === 'revise_character'
}

export type CharacterViewValue = Character['views'][number]['view']

export const CHARACTER_VIEW_VALUES: ReadonlySet<CharacterViewValue> = new Set(
  characterViews.map((item) => item.value),
)

const characterAssetIDPattern = /^ccas_[0-9a-f-]{36}$/i
const contentRevisionIDPattern = /^ccrv_[0-9a-f-]{36}$/i
const positiveRevisionPattern = /^[1-9]\d*$/

function isCharacterViewValue(value: string): value is CharacterViewValue {
  return characterViews.some((item) => item.value === value)
}

export interface CharacterCardView {
  content_revision_id: string
  view: CharacterViewValue
}

export interface CharacterCardBrief {
  name: string
  variant?: string
  ip?: { name: string; key?: string }
  work?: string
  view_count: number
  views: CharacterCardView[]
}

export interface CharacterToolReceipt {
  tool: CharacterToolKey
  asset_id: string
  revision: string
  content_revision_id: string
  title: string
  character: CharacterCardBrief
  previous_content_revision_id?: string
  undo_expires_at?: string
  reused: boolean
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Parses a confirmed character card receipt from step detail result JSON.
 * Never returns a card for unknown/failed/incomplete or corrupted summaries.
 */
export function parseCharacterToolResult(
  toolKey: string,
  rawResult: string | undefined,
): CharacterToolReceipt | null {
  if (!isCharacterToolKey(toolKey) || !rawResult) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(rawResult)
  } catch {
    return null
  }
  const obj = asObject(parsed)
  if (!obj) return null
  if (
    obj.success === false ||
    obj.outcome === 'unknown' ||
    obj.status === 'unknown'
  )
    return null
  const assetID = typeof obj.asset_id === 'string' ? obj.asset_id.trim() : ''
  const revision = typeof obj.revision === 'string' ? obj.revision.trim() : ''
  const contentRevisionID =
    typeof obj.content_revision_id === 'string'
      ? obj.content_revision_id.trim()
      : ''
  const charObj = asObject(obj.character)
  if (
    !characterAssetIDPattern.test(assetID) ||
    !positiveRevisionPattern.test(revision) ||
    !contentRevisionIDPattern.test(contentRevisionID) ||
    !charObj
  )
    return null
  const name = typeof charObj.name === 'string' ? charObj.name.trim() : ''
  if (!name || !Array.isArray(charObj.views) || !charObj.views.length)
    return null
  const views: CharacterCardView[] = []
  for (const item of charObj.views) {
    const entry = asObject(item)
    const rev =
      entry && typeof entry.content_revision_id === 'string'
        ? entry.content_revision_id.trim()
        : ''
    const view =
      entry && typeof entry.view === 'string' ? entry.view.trim() : ''
    if (!contentRevisionIDPattern.test(rev) || !isCharacterViewValue(view))
      return null
    views.push({ content_revision_id: rev, view })
  }
  const ipObj = asObject(charObj.ip)
  const ipName =
    ipObj && typeof ipObj.name === 'string' ? ipObj.name.trim() : ''
  const ipKey = ipObj && typeof ipObj.key === 'string' ? ipObj.key.trim() : ''
  const variant =
    typeof charObj.variant === 'string' && charObj.variant.trim()
      ? charObj.variant.trim()
      : undefined
  const work =
    typeof charObj.work === 'string' && charObj.work.trim()
      ? charObj.work.trim()
      : undefined
  const viewCount =
    typeof charObj.view_count === 'number' && charObj.view_count > 0
      ? charObj.view_count
      : views.length
  const title =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : name
  const reused = toolKey === 'revise_character' && obj.reused === true
  let previousRevisionID: string | undefined
  if (
    obj.previous_content_revision_id !== undefined &&
    obj.previous_content_revision_id !== null
  ) {
    if (typeof obj.previous_content_revision_id !== 'string') return null
    const trimmedPrev = obj.previous_content_revision_id.trim()
    if (!contentRevisionIDPattern.test(trimmedPrev)) return null
    previousRevisionID = trimmedPrev
  }
  const undoExpiresAt =
    typeof obj.undo_expires_at === 'string' && obj.undo_expires_at.trim()
      ? obj.undo_expires_at.trim()
      : undefined
  return {
    tool: toolKey,
    asset_id: assetID,
    revision,
    content_revision_id: contentRevisionID,
    title,
    character: {
      name,
      ...(variant ? { variant } : {}),
      ...(ipName ? { ip: { name: ipName, ...(ipKey ? { key: ipKey } : {}) } } : {}),
      ...(work ? { work } : {}),
      view_count: viewCount,
      views,
    },
    ...(previousRevisionID
      ? { previous_content_revision_id: previousRevisionID }
      : {}),
    ...(undoExpiresAt ? { undo_expires_at: undoExpiresAt } : {}),
    reused,
  }
}

export type CharacterAssetObservation =
  | { kind: 'loading' }
  | { kind: 'active'; asset: api.Asset }
  | { kind: 'trashed'; revision: string; asset?: api.Asset }
  | { kind: 'deleted' }
  | { kind: 'error'; message: string }

export type CharacterUndoOutcome =
  | 'idle'
  | 'undone_create'
  | 'undone_revise'
  | 'conflict_create'
  | 'conflict_revise'
  | 'expired_revise'

export interface CharacterCardControls {
  statusBadge: string
  canEdit: boolean
  canPlace: boolean
  undoMode: 'hidden' | 'undo' | 'restore'
  undoDisabled: boolean
  undoExpired: boolean
  conflictNotice: string
  showOpenEditAction: boolean
}

export function isReviseUndoExpired(
  receipt: CharacterToolReceipt,
  nowMs = Date.now(),
): boolean {
  if (receipt.tool !== 'revise_character' || receipt.reused) return false
  if (
    !receipt.previous_content_revision_id ||
    !contentRevisionIDPattern.test(receipt.previous_content_revision_id)
  )
    return true
  if (!receipt.undo_expires_at) return true
  const parsed = Date.parse(receipt.undo_expires_at)
  return !Number.isFinite(parsed) || parsed <= nowMs
}

/** Button state machine for AgentCharacterCard (design.md §2). */
export function characterCardControls(
  receipt: CharacterToolReceipt,
  observation: CharacterAssetObservation,
  options: {
    readOnly: boolean
    busy: boolean
    undoOutcome: CharacterUndoOutcome
    nowMs?: number
  },
): CharacterCardControls {
  const { readOnly, busy, undoOutcome, nowMs = Date.now() } = options
  const undoExpired =
    undoOutcome === 'expired_revise' || isReviseUndoExpired(receipt, nowMs)

  let statusBadge = ''
  if (observation.kind === 'deleted') statusBadge = '角色卡已删除'
  else if (observation.kind === 'trashed')
    statusBadge = undoOutcome === 'undone_create' ? '已撤回' : '在回收站中'
  else if (undoOutcome === 'undone_revise') statusBadge = '已撤回'
  else if (receipt.reused) statusBadge = '内容无变化'

  const active = observation.kind === 'active'
  const canEdit = active && !readOnly && !busy
  const canPlace = active && !readOnly && !busy

  let undoMode: CharacterCardControls['undoMode']
  let undoDisabled: boolean
  if (observation.kind === 'trashed') {
    undoMode = 'restore'
    undoDisabled = readOnly || busy
  } else if (receipt.reused) {
    undoMode = 'hidden'
    undoDisabled = true
  } else if (observation.kind === 'deleted') {
    undoMode = 'undo'
    undoDisabled = true
  } else {
    undoMode = 'undo'
    undoDisabled =
      readOnly ||
      busy ||
      !active ||
      undoExpired ||
      undoOutcome === 'undone_revise' ||
      undoOutcome === 'conflict_create' ||
      undoOutcome === 'conflict_revise'
  }

  let conflictNotice = ''
  let showOpenEditAction = false
  if (active) {
    if (undoOutcome === 'conflict_create') {
      conflictNotice = '角色卡已被修改，未撤回'
      showOpenEditAction = !readOnly
    } else if (undoOutcome === 'conflict_revise') {
      conflictNotice = '这张卡之后又改过，打开编辑'
      showOpenEditAction = !readOnly
    } else if (undoExpired) {
      conflictNotice = '撤回已过期，请打开编辑'
      showOpenEditAction = !readOnly
    }
  }

  return {
    statusBadge,
    canEdit,
    canPlace,
    undoMode,
    undoDisabled,
    undoExpired,
    conflictNotice,
    showOpenEditAction,
  }
}

export function selectionSignature(
  canvas: api.Canvas | null | undefined,
  selection: readonly string[],
): string {
  if (!selection.length) return ''
  const byID = new Map((canvas?.nodes ?? []).map((node) => [node.id, node]))
  return [...selection]
    .map((id) => `${id}:${byID.get(id)?.content?.id ?? ''}`)
    .sort()
    .join(',')
}

/** Ready canvas image revisions from a multi-selection (`selection.length > 1`). */
export function extractSelectedReadyImages(
  canvas: api.Canvas | null | undefined,
  selection: readonly string[],
): AgentMaterial[] {
  if (selection.length <= 1 || !canvas) return []
  const byID = new Map(canvas.nodes.map((node) => [node.id, node]))
  const seen = new Set<string>()
  const result: AgentMaterial[] = []
  for (const id of selection) {
    const node = byID.get(id)
    const content = node?.content
    if (
      !node ||
      !content ||
      content.kind !== 'image' ||
      node.status.content_state !== 'ready' ||
      !content.id.startsWith('ccrv_')
    )
      continue
    if (seen.has(content.id)) continue
    seen.add(content.id)
    result.push({
      id: content.id,
      title: node.metadata.title || '图片',
      kind: 'image',
      content,
    })
  }
  return result
}

export type SelectionAttachmentPlan =
  | { mode: 'none'; attached: AgentMaterial[]; message: '' }
  | { mode: 'dismissed'; attached: AgentMaterial[]; message: '' }
  | { mode: 'attached'; attached: AgentMaterial[]; message: '' }
  | { mode: 'already_referenced'; attached: AgentMaterial[]; message: string }
  | { mode: 'over_selection_limit'; attached: AgentMaterial[]; message: string }
  | { mode: 'over_merged_limit'; attached: AgentMaterial[]; message: string }

/** Multi-select image attachment bar state (design.md §3). */
export function planSelectionAttachments({
  canvas,
  selection,
  existingReferenced,
  dismissed,
  suppressed,
  imageCap = 8,
  totalCap = 10,
}: {
  canvas: api.Canvas | null | undefined
  selection: readonly string[]
  existingReferenced: readonly AgentMaterial[]
  dismissed: boolean
  suppressed: boolean
  imageCap?: number
  totalCap?: number
}): SelectionAttachmentPlan {
  if (suppressed || selection.length <= 1)
    return { mode: 'none', attached: [], message: '' }
  const readyImages = extractSelectedReadyImages(canvas, selection)
  if (!readyImages.length) return { mode: 'none', attached: [], message: '' }
  if (readyImages.length > imageCap)
    return {
      mode: 'over_selection_limit',
      attached: [],
      message: `选中了 ${readyImages.length} 张图，超过 ${imageCap} 张不随消息附带`,
    }
  if (dismissed) return { mode: 'dismissed', attached: [], message: '' }
  const existingIDs = new Set(existingReferenced.map((item) => item.id))
  const newImages = readyImages.filter((item) => !existingIDs.has(item.id))
  if (!newImages.length)
    return {
      mode: 'already_referenced',
      attached: [],
      message: '选中的图已在消息中引用',
    }
  const existingImageCount = existingReferenced.filter(
    (item) => item.kind === 'image',
  ).length
  if (existingImageCount + newImages.length > imageCap)
    return {
      mode: 'over_merged_limit',
      attached: [],
      message: `合并后超过本轮 ${imageCap} 张图片上限，不自动附带选中的图`,
    }
  if (existingReferenced.length + newImages.length > totalCap)
    return {
      mode: 'over_merged_limit',
      attached: [],
      message: `合并后超过本轮 ${totalCap} 个引用上限，不自动附带选中的图`,
    }
  return { mode: 'attached', attached: newImages, message: '' }
}

export interface FrozenSubmission {
  saved: AgentDraft
  send: QueuedMessage['send']
  parts: MessagePart[]
  steer: SteerSegment[] | null
  hasImage: boolean
  referenced: AgentMaterial[]
}

/**
 * Freezes one submission snapshot from composer text, @ mentions, uploads,
 * multi-selected canvas images, and optional Skill before capability checks,
 * EgressNotice consent, or AgentQueue enqueue.
 */
export function freezeComposerSubmission({
  draft,
  references,
  mentioned,
  uploaded,
  selectionAttached,
  scenesUsed,
  sceneRefs,
  conversation,
  model,
  reasoningEffort,
  skill,
  selectedSkill,
  openScene,
  titleOf,
}: {
  draft: string
  references: PromptReference[]
  mentioned: readonly AgentMaterial[]
  uploaded: readonly AgentMaterial[]
  selectionAttached: readonly AgentMaterial[]
  scenesUsed: Record<string, SceneRefDraft>
  sceneRefs: Readonly<Record<string, SceneRefDraft>>
  conversation: string
  model: string
  reasoningEffort?: string
  skill: string
  selectedSkill?: Skill
  openScene: SceneContext | null
  titleOf: (revisionID: string) => string | undefined
}): FrozenSubmission {
  const mentionedIDs = new Set(mentioned.map((item) => item.id))
  const extraSeen = new Set<string>()
  const extraImages: AgentMaterial[] = []
  for (const item of [...uploaded, ...selectionAttached]) {
    if (mentionedIDs.has(item.id) || extraSeen.has(item.id)) continue
    extraSeen.add(item.id)
    extraImages.push({ id: item.id, title: item.title, kind: item.kind })
  }
  const referenced = [
    ...new Map(
      [
        ...mentioned.map((item) => ({
          id: item.id,
          title: item.title,
          kind: item.kind,
        })),
        ...extraImages,
      ].map((item) => [item.id, item]),
    ).values(),
  ]
  const labels: string[] = []
  const segments: Segment[] = agentSegments(draft, references, title => labels.push(title))
  for (const item of extraImages) {
    segments.push({ type: 'content_ref', content_revision_id: item.id })
  }
  if (selectedSkill) {
    segments.unshift({
      type: 'skill_ref',
      skill_id: selectedSkill.skill_id,
      skill_version_id: selectedSkill.skill_version_id,
    })
  }
  const titles = new Map(referenced.map((item) => [item.id, item.title]))
  const frozenTitleOf = (revisionID: string) =>
    titles.get(revisionID) ?? titleOf(revisionID)
  const parts = outgoingParts(
    segments,
    frozenTitleOf,
    selectedSkill,
    sceneRefsInOrder(draft, sceneRefs),
    labels,
  )
  const saved: AgentDraft = {
    conversation,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    skill,
    text: [
      revisionText(draft, references),
      ...extraImages.map((item) => `@[${item.id}]`),
    ]
      .filter(Boolean)
      .join(' '),
    materials: draftMaterials([...mentioned, ...extraImages]),
    ...(Object.keys(scenesUsed).length ? { scenes: scenesUsed } : {}),
  }
  return {
    saved,
    send: {
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      segments,
      scene: targetForReferences(openScene,scenesUsed),
    },
    parts,
    steer: steerSegments(segments),
    hasImage: referenced.some((item) => item.kind === 'image'),
    referenced,
  }
}

// A handoff from a review, plan or contact sheet can open the composer
// without an editor. Never silently send its changes to the main world.
export function targetForReferences(
  open: SceneContext | null,
  refs: Record<string, SceneRefDraft>,
): SceneContext | null {
  if (open?.targetWarning) throw Error(open.targetWarning)
  let current = open
  const list = Object.values(refs)
  for (const ref of list) {
    const shot = ref.shot
    if (!shot) continue
    if (!shot.shot_id.startsWith('cshot_') || !shot.generation || !shot.revision)
      throw Error('分镜引用缺少版本，请重新选择')
    if (current && (
      current.documentID !== ref.documentID || current.shot?.shot_id !== shot.shot_id ||
      current.shot.generation !== shot.generation || current.shot.revision !== shot.revision
    )) throw Error('引用与当前编辑的分镜或版本不同，请回到这镜或重新选择引用')
    current ??= {
      documentID: ref.documentID, shot, selected: ref.objectIDs,
      names: Object.fromEntries(ref.objectIDs.map((id, i) => [id, ref.names[i] ?? ''])),
    }
  }
  // A plain canvas node can name the open scene. A selection of specific
  // objects without a shot ID belongs to the main world, even if IDs overlap.
  if (current?.shot && list.some((ref) =>
    !ref.shot && !ref.image && ref.documentID === current?.documentID && ref.objectIDs.length
  )) throw Error('选择的物件来自主世界，请在当前分镜内重新选择')
  return current
}

export const characterSheetSlug = 'character-sheet'

export async function resolveCharacterSheetSkill(
  catalogSkills: readonly Skill[],
  listSkills: (query: string, cursor?: string) => Promise<SkillPage>,
  firstPageNextCursor?: string,
): Promise<Skill | null> {
  const direct = builtinSkills([...catalogSkills]).find(
    (item) => item.slug === characterSheetSlug,
  )
  if (direct) return direct
  if (
    catalogSkills.some(
      (item) => item.origin === 'platform' && item.slug === characterSheetSlug,
    )
  )
    return null
  if (firstPageNextCursor === '') return null
  let cursor = ''
  for (let pageIndex = 0; pageIndex < 5; pageIndex++) {
    const page = await listSkills(characterSheetSlug, cursor)
    const found = builtinSkills(page.items).find(
      (item) => item.slug === characterSheetSlug,
    )
    if (found) return found
    if (
      page.items.some(
        (item) =>
          item.origin === 'platform' && item.slug === characterSheetSlug,
      )
    )
      return null
    if (!page.next_cursor) return null
    cursor = page.next_cursor
  }
  return null
}

export interface AgentQuickIntent {
  id: string
  canvasID: string
  skillID: string
  skillVersionID: string
  skillDisplayName: string
  skillVersionNumber: number
  contentRevisionID: string
  contentTitle: string
  text: string
}

export function freezeQuickIntentSubmission(
  intent: AgentQuickIntent,
  conversation: string,
  model: string,
  openScene: SceneContext | null,
  reasoningEffort?: string,
): FrozenSubmission {
  const segments: Segment[] = [
    {
      type: 'skill_ref',
      skill_id: intent.skillID,
      skill_version_id: intent.skillVersionID,
    },
    {
      type: 'content_ref',
      content_revision_id: intent.contentRevisionID,
    },
    {
      type: 'text',
      text: intent.text,
    },
  ]
  const referenced: AgentMaterial[] = [
    {
      id: intent.contentRevisionID,
      title: intent.contentTitle,
      kind: 'image',
    },
  ]
  const parts = outgoingParts(
    segments,
    (id) => (id === intent.contentRevisionID ? intent.contentTitle : undefined),
    {
      skill_id: intent.skillID,
      skill_version_id: intent.skillVersionID,
      display_name: intent.skillDisplayName,
      version_number: intent.skillVersionNumber,
    },
  )
  const saved: AgentDraft = {
    conversation,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    skill: intent.skillVersionID,
    text: `@[${intent.contentRevisionID}] ${intent.text}`,
    materials: referenced,
  }
  return {
    saved,
    send: {
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      segments,
      scene: openScene,
    },
    parts,
    steer: null,
    hasImage: true,
    referenced,
  }
}

export type QuickIntentDecision =
  | { action: 'wait' }
  | { action: 'canvas_archived'; message: string }
  | { action: 'waiting_input'; message: string }
  | { action: 'model_unavailable'; message: string; switchToFreshChat: boolean }
  | { action: 'unsupported_image'; message: string; switchToFreshChat: boolean }
  | { action: 'enqueue' }
  | { action: 'send'; switchToFreshChat: boolean }

export function decideQuickIntentAction({
  canvasArchived,
  panelReady,
  archivedView,
  conversationArchived,
  hasWaitingRun,
  hasActiveRun,
  chosenModel,
}: {
  canvasArchived: boolean
  panelReady: boolean
  archivedView: boolean
  conversationArchived: boolean
  hasWaitingRun: boolean
  hasActiveRun: boolean
  chosenModel?: { available: boolean; capability: { image_input: boolean } }
}): QuickIntentDecision {
  if (canvasArchived) {
    return {
      action: 'canvas_archived',
      message: '画布已归档，无法生成角色设定图',
    }
  }
  if (!panelReady) return { action: 'wait' }
  const switchToFreshChat = archivedView || conversationArchived
  if (!switchToFreshChat && hasWaitingRun) {
    return {
      action: 'waiting_input',
      message: '当前任务正在等待补充，请先完成或停止后再生成角色设定图',
    }
  }
  if (!chosenModel?.available) {
    return {
      action: 'model_unavailable',
      message: '当前模型暂不可用，请切换可用视觉模型后再发送「生成角色设定图」',
      switchToFreshChat,
    }
  }
  if (!chosenModel.capability.image_input) {
    return {
      action: 'unsupported_image',
      message:
        '当前模型不支持图片理解，请切换视觉模型后再发送「生成角色设定图」',
      switchToFreshChat,
    }
  }
  if (!switchToFreshChat && hasActiveRun) return { action: 'enqueue' }
  return { action: 'send', switchToFreshChat }
}

/** Retries a failed catalog load at most once on a closed -> open transition. */
export function shouldRetryCatalogOnOpen({
  wasOpen,
  isOpen,
  canvasID,
  hasCatalog,
  failed,
}: {
  wasOpen: boolean
  isOpen: boolean
  canvasID: string
  hasCatalog: boolean
  failed: boolean
}): boolean {
  return !wasOpen && isOpen && !!canvasID && !hasCatalog && failed
}

type AgentCatalog = components['schemas']['CreativeAgentCatalog']

/**
 * Loads `/agent/catalog` once per canvas and resolves the pinned `character-sheet`
 * builtin skill. Retries a failed load at most once when the panel transitions
 * from closed -> open (never looping while open under continuous failure).
 */
export function useAgentCatalog(
  account: string,
  canvasID: string,
  agentOpen: boolean,
): {
  catalog: AgentCatalog | null
  failed: boolean
  characterSheetSkill: Skill | null
  reload: () => void
} {
  const [catalog, setCatalog] = useState<AgentCatalog | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const [characterSheetSkill, setCharacterSheetSkill] = useState<Skill | null>(
    null,
  )
  const prevAgentOpenRef = useRef(agentOpen)
  const catalogRef = useRef(catalog)
  catalogRef.current = catalog
  const failedRef = useRef(failed)
  failedRef.current = failed

  const reload = useCallback(() => setTick((v) => v + 1), [])

  useEffect(() => {
    if (!canvasID) {
      setCatalog(null)
      setFailed(false)
      setCharacterSheetSkill(null)
      return
    }
    const abort = new AbortController()
    setFailed(false)
    void api
      .read<AgentCatalog>('/agent/catalog', abort.signal)
      .then(async (directory) => {
        if (abort.signal.aborted) return
        setCatalog(directory)
        const resolved = await resolveCharacterSheetSkill(
          directory.skills,
          (query, cursor) => {
            const params = new URLSearchParams({ q: query, limit: '20' })
            if (cursor) params.set('cursor', cursor)
            return api.read<SkillPage>(
              `/agent/skills?${params}`,
              abort.signal,
            )
          },
        ).catch(() => null)
        if (abort.signal.aborted) return
        setCharacterSheetSkill(resolved)
        if (
          resolved &&
          !directory.skills.some(
            (item) => item.skill_version_id === resolved.skill_version_id,
          )
        ) {
          setCatalog({
            ...directory,
            skills: [...directory.skills, resolved],
          })
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setFailed(true)
          setCharacterSheetSkill(null)
        }
      })
    return () => abort.abort()
  }, [account, canvasID, tick])

  useEffect(() => {
    const wasOpen = prevAgentOpenRef.current
    prevAgentOpenRef.current = agentOpen
    if (
      shouldRetryCatalogOnOpen({
        wasOpen,
        isOpen: agentOpen,
        canvasID,
        hasCatalog: !!catalogRef.current,
        failed: failedRef.current,
      })
    ) {
      reload()
    }
  }, [agentOpen, canvasID, reload])

  return { catalog, failed, characterSheetSkill, reload }
}

/**
 * Separate storage slot for pending quick-intent (or keepDraft) commands so
 * reloading while pending never overwrites the creator's unsent composer draft.
 */
export const agentQuickIntentPendingKey = (
  account: string,
  canvasID: string,
) => `creative-agent-quick-intent-pending:${account}:${canvasID}`

export interface QuickIntentPendingRecord {
  operations: string[]
  composerDraft?: AgentDraft
}

export function readQuickIntentPending(
  raw: string | null,
): QuickIntentPendingRecord | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    const obj = asObject(parsed)
    if (
      !obj ||
      !Array.isArray(obj.operations) ||
      !obj.operations.length ||
      !obj.operations.every((op) => typeof op === 'string' && op.length > 0)
    )
      return null
    const composerDraft =
      obj.composerDraft !== undefined
        ? readDraft(obj.composerDraft)
        : undefined
    return {
      operations: obj.operations,
      ...(composerDraft && !composerDraft.queueItem ? { composerDraft } : {}),
    }
  } catch {
    return null
  }
}

export function writeQuickIntentPending(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined,
  key: string,
  chain: PendingAgentChain,
  composerDraft?: AgentDraft,
): void {
  if (!storage) return
  const operations = chain.steps.map((step) => step.operation)
  if (!operations.length) return
  const record: QuickIntentPendingRecord = {
    operations,
    ...(composerDraft && !composerDraft.queueItem ? { composerDraft } : {}),
  }
  try {
    storage.setItem(key, JSON.stringify(record))
  } catch {
    // Non-fatal: pending chain stays safe without touching the composer draft.
  }
}

export function clearQuickIntentPending(
  storage: Pick<Storage, 'removeItem'> | null | undefined,
  key: string,
): void {
  if (!storage) return
  try {
    storage.removeItem(key)
  } catch {
    // Ignore storage cleanup errors.
  }
}

export interface PendingMountRecovery {
  pending: PendingAgentChain | null
  draftToRestore: AgentDraft | null
  isQuickIntent: boolean
}

export function recoverPendingOnMount(
  storage: Pick<Storage, 'getItem' | 'removeItem'>,
  keys: {
    pendingKey: string
    reloadKey: string
    quickIntentKey: string
  },
): PendingMountRecovery {
  const pending = pendingAgentChain(storage.getItem(keys.pendingKey))
  const kept = reloadDraft(storage.getItem(keys.reloadKey))
  storage.removeItem(keys.reloadKey)
  const safeKept = kept && !kept.queueItem ? kept : null
  const quick = readQuickIntentPending(storage.getItem(keys.quickIntentKey))
  const matchesQuick =
    !!pending &&
    !pending.draft &&
    !!quick &&
    pending.steps.every((step) => quick.operations.includes(step.operation))
  if (!matchesQuick && quick) {
    storage.removeItem(keys.quickIntentKey)
  }
  if (!pending) {
    return {
      pending: null,
      draftToRestore: safeKept,
      isQuickIntent: false,
    }
  }
  if (matchesQuick) {
    return {
      pending,
      draftToRestore: quick.composerDraft ?? safeKept,
      isQuickIntent: true,
    }
  }
  if (pending.draft) {
    return {
      pending,
      draftToRestore: pending.draft.queueItem ? safeKept : pending.draft,
      isQuickIntent: false,
    }
  }
  return {
    pending,
    draftToRestore: safeKept,
    isQuickIntent: false,
  }
}
