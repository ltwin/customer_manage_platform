import type { Draft, Journal, JournalStorage, Job } from './journal.ts'
import { canvasHistory, selectionRoots } from './graph.ts'
import { emptyJournal } from './journal.ts'
import { previewAliases, remapActions } from './structuralPreview.ts'
import type { Canvas, CanvasNode, Command } from './api.ts'
import {
  coalesce,
  intentReadSet,
  localNodeIDs,
  projectCanvas,
  unabsorbedRevision,
  type Intent,
  type Receipt,
} from './outbox.ts'

// 消费方先持久接收回执，再由队列清除原操作；失败时保留原身份供恢复。
export type ReceiptHandoff = (result: unknown, job: Readonly<Job>) => void

export type ReconcileUnknownOutcome =
  | { outcome: 'noop' }
  | { outcome: 'completed'; job: Readonly<Job>; result: unknown }
  | { outcome: 'pending'; job: Readonly<Job> }
  | { outcome: 'expired'; job: Readonly<Job> }
  | { outcome: 'error'; job: Readonly<Job>; error: unknown }

export type QueueTransport = {
  send(job: Job): Promise<unknown>
  lookup(operation: string): Promise<unknown>
}
const statusOf = (error: unknown) =>
  error && typeof error === 'object' && 'status' in error
    ? error.status
    : undefined
const codeOf = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? error.code : undefined
export const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : '请求结果待确认，请保留草稿后重试'

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const revision = (v: unknown): v is string =>
  typeof v === 'string' && /^[1-9][0-9]*$/.test(v)
const expiredOperationMessage =
  '原操作记录已超过恢复期限，无法继续查询结果；请关闭本提示（本地草稿会保留）并核对画布后重试'

function stableValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`
  if (record(value)) {
    const entries = Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableValue(value[k])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

function sameDraft(a: Draft | undefined, b: Draft | undefined): boolean {
  if (JSON.stringify(a) === JSON.stringify(b)) return true
  if (!a?.prompt || !b?.prompt) return false
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.value === b.value &&
    a.prompt.node_id === b.prompt.node_id &&
    a.prompt.action_key === b.prompt.action_key &&
    a.prompt.expected_draft_revision === b.prompt.expected_draft_revision &&
    a.prompt.text === b.prompt.text &&
    a.prompt.model_key === b.prompt.model_key &&
    stableValue(a.prompt.parameters) === stableValue(b.prompt.parameters) &&
    JSON.stringify(a.prompt.references) === JSON.stringify(b.prompt.references)
  )
}

function savePromptExpectedRevision(
  job: Readonly<Job>,
): { isSavePrompt: true; expected: string | null } | { isSavePrompt: false } {
  try {
    const parsed: unknown = JSON.parse(job.body)
    if (
      record(parsed) &&
      record(parsed.payload) &&
      parsed.payload.type === 'save_prompt'
    ) {
      const expected = parsed.payload.expected_draft_revision
      if (expected === null || typeof expected === 'string')
        return { isSavePrompt: true, expected }
    }
  } catch {
    // 忽略无法解析的 body，回退到草稿副本字段。
  }
  if (job.draftValue?.prompt?.type === 'save_prompt') {
    return {
      isSavePrompt: true,
      expected: job.draftValue.prompt.expected_draft_revision ?? null,
    }
  }
  return { isSavePrompt: false }
}
// Outcomes decided on this machine: the edit never became a server error.
export const withdrawn = {
  cancelled: '已在本机撤销',
  rejected: '保存被拒绝，本机修改已撤回',
}
export const isWithdrawn = (e: unknown) =>
  e instanceof Error && Object.values(withdrawn).includes(e.message)

// One immutable request is in flight per editor session; everything else
// waits locally. Canvas edits queue in the outbox and are projected onto the
// canvas at once, so the editor never waits for the server to answer.
export class SaveQueue {
  value: Journal = emptyJournal()
  busy = false
  localPending = 0
  private closed = false
  private writes: Promise<void> = Promise.resolve()
  private storage: JournalStorage
  private transport: QueueTransport
  private changed: () => void
  private waiters: (() => void)[] = []
  private confirmations = new Map<
    string,
    { resolve: (r: Receipt) => void; reject: (e: Error) => void }
  >()
  constructor(
    storage: JournalStorage,
    transport: QueueTransport,
    changed: () => void,
  ) {
    this.storage = storage
    this.transport = transport
    this.changed = changed
  }
  async close(): Promise<void> {
    this.closed = true
    await this.writes.catch(() => {})
  }
  async load() {
    const loaded = await this.storage.load()
    // Journals written before moves joined the outbox kept drag targets in
    // `positions`; unsynced ones become ordinary move intents.
    const { positions, ...rest } = loaded as Journal & {
      positions?: Record<
        string,
        {
          canvasID: string
          nodeID: string
          x: number
          y: number
          synced: boolean
        }
      >
    }
    this.value = rest
    for (const p of Object.values(positions ?? {})) {
      if (p.synced) continue
      this.value = {
        ...this.value,
        outbox: coalesce(this.outbox, {
          id: crypto.randomUUID(),
          canvasID: p.canvasID,
          kind: 'actions',
          state: 'pending',
          actions: [{ type: 'move_node', node_id: p.nodeID, x: p.x, y: p.y }],
        }).outbox,
      }
    }
    if (positions) await this.update(this.value)
    this.changed()
  }
  update(next: Journal): Promise<void> {
    if (this.closed) return Promise.reject(new Error('编辑会话已关闭'))
    this.value = structuredClone(next)
    const copy = structuredClone(next)
    this.changed()
    this.localPending++
    const write = this.writes
      .catch(() => {})
      .then(() => this.storage.save(copy))
      .finally(() => {
        this.localPending--
        this.changed()
      })
    this.writes = write
    return write
  }
  // claim takes the single request slot once nothing is in flight. The check
  // and the claim run in one continuation, so two callers cannot both win.
  // A settled job needing recovery still refuses new work: its outcome is
  // never silently overtaken.
  private async claim() {
    while (this.busy)
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    if (this.value.job) throw new Error('请先处理上一次保存，再提交新的修改')
    this.busy = true
    this.changed()
  }
  private release() {
    const waiting = this.waiters
    this.waiters = []
    for (const resolve of waiting) resolve()
  }
  get outbox(): Intent[] {
    return this.value.outbox ?? []
  }
  // stageIntent records a canvas edit locally and returns its identity plus a
  // promise for the server receipt. Layout bursts merge into the pending tail.
  stageIntent(
    canvasID: string,
    intent: Omit<Intent, 'id' | 'canvasID' | 'state'>,
  ): { id: string; done: Promise<Receipt> } {
    const next: Intent = {
      ...intent,
      actions: intent.actions
        ? remapActions(
            intent.actions,
            Object.assign(
              {},
              ...this.outbox
                .filter((i) => i.canvasID === canvasID)
                .map(previewAliases),
            ),
          )
        : undefined,
      id: crypto.randomUUID(),
      canvasID,
      state: 'pending',
      stagedAt: new Date().toISOString(),
    }
    const merged = coalesce(this.outbox, next)
    const done = new Promise<Receipt>((resolve, reject) => {
      this.confirmations.set(next.id, { resolve, reject })
    })
    done.catch(() => {})
    if (merged.id !== next.id) {
      // Merged into the tail: settle alongside it.
      const tail = this.confirmations.get(merged.id)
      this.confirmations.set(merged.id, {
        resolve: (r) => {
          tail?.resolve(r)
          this.confirmations.get(next.id)?.resolve(r)
        },
        reject: (e) => {
          tail?.reject(e)
          this.confirmations.get(next.id)?.reject(e)
        },
      })
    }
    void this.update({ ...this.value, outbox: merged.outbox }).catch(
      (e: unknown) => this.settle(next.id, errorMessage(e)),
    )
    return { id: merged.id, done }
  }
  // cancelTail drops the newest intent when it has not left this machine.
  cancelTail(
    canvasID: string,
    kind: Intent['kind'] = 'actions',
  ): Intent | null {
    const outbox = this.outbox
    const tail = outbox.at(-1)
    if (
      !tail ||
      tail.canvasID !== canvasID ||
      tail.state !== 'pending' ||
      tail.kind !== kind
    )
      return null
    this.settle(tail.id, withdrawn.cancelled)
    void this.update({ ...this.value, outbox: outbox.slice(0, -1) })
    return tail
  }
  // cancelTailGroup withdraws the still-pending tail intents of one undo
  // group (an import batch and its fills) in one step.
  cancelTailGroup(canvasID: string, group: string): Intent[] {
    const outbox = this.outbox
    let cut = outbox.length
    while (cut > 0) {
      const i = outbox[cut - 1]!
      if (i.canvasID !== canvasID || i.state !== 'pending' || i.changeGroupID !== group) break
      cut--
    }
    const removed = outbox.slice(cut)
    if (!removed.length) return []
    for (const i of removed) this.settle(i.id, withdrawn.cancelled)
    void this.update({ ...this.value, outbox: outbox.slice(0, cut) })
    return removed
  }
  private settle(id: string, error: string | null, receipt?: Receipt) {
    const waiter = this.confirmations.get(id)
    this.confirmations.delete(id)
    if (!waiter) return
    if (receipt) waiter.resolve(receipt)
    else waiter.reject(new Error(error ?? '操作未能保存'))
  }
  // pruneOutbox forgets confirmed intents once the snapshot includes them.
  pruneOutbox(canvas: Canvas) {
    const kept = this.outbox.filter(
      (i) =>
        i.canvasID !== canvas.id ||
        !i.receipt ||
        BigInt(i.receipt.result_revision) > BigInt(canvas.revision),
    )
    return kept.length === this.outbox.length
      ? Promise.resolve()
      : this.update({ ...this.value, outbox: kept })
  }
  // sendNextIntent turns the head pending intent into one immutable request.
  // Positions of already committed nodes go first. The read set comes from
  // the snapshot plus every receipt before this intent (revisions the
  // snapshot may lack), never from the intent's own projected effect.
  async sendNextIntent(canvasID: string, canvas: Canvas) {
    if (this.closed || this.busy || this.value.job || canvas.id !== canvasID)
      return
    const local = localNodeIDs(this.outbox)
    // A 'sent' intent without a job never reached the journal as a request
    // (the page closed in between); it is still pending.
    const head = this.outbox.find(
      (i) => i.canvasID === canvasID && i.state !== 'confirmed',
    )
    if (!head) return
    // Previews cannot supply copied versions/inputs or every layout adjustment.
    // Dependent requests therefore wait for the authoritative snapshot.
    const headIndex = this.outbox.indexOf(head)
    if (unabsorbedRevision(canvas, this.outbox.slice(0, headIndex)) !== null)
      return
    // Everything before the head, including receipts newer than the
    // snapshot, is the state this intent was made against.
    const view = projectCanvas(canvas, this.outbox.slice(0, headIndex))
    await this.claim()
    let payload: Command
    let changeID: string | undefined
    if (head.kind === 'actions') {
      payload = {
        type: 'batch',
        expected_topology_revision: view.topology_revision,
        read_set: intentReadSet(view, head, undefined, local),
        actions: head.actions ?? [],
        ...(head.changeGroupID ? { change_group_id: head.changeGroupID } : {}),
      }
    } else {
      const history = canvasHistory(view.changes)
      changeID = head.kind === 'undo' ? history.undo : history.redo
      if (!changeID) {
        this.settle(head.id, '没有可撤销的操作')
        try {
          await this.update({
            ...this.value,
            outbox: this.outbox.filter((i) => i.id !== head.id),
          })
        } finally {
          this.busy = false
          this.changed()
          this.release()
        }
        return
      }
      const group = head.kind === 'undo' ? history.undoGroup : undefined
      payload = group
        ? {
            type: 'undo',
            change_group_id: group,
            read_set: intentReadSet(view, head, changeID, local, history.undoIDs),
          }
        : {
            type: head.kind,
            change_id: changeID,
            read_set: intentReadSet(view, head, changeID, local),
          }
    }
    const outbox = this.outbox.map((i) =>
      i.id === head.id ? { ...i, state: 'sent' as const, changeID } : i,
    )
    return this.dispatch(
      { ...this.value, outbox },
      `/canvases/${canvasID}/commands`,
      payload,
      head.draftKey,
      head,
    )
  }
  // stageMoves turns a drop into one move intent for the selection roots that
  // actually moved. Bursts merge with a still-pending tail; a move landing
  // while a request is in flight simply becomes the next intent.
  stageMoves(
    view: Canvas,
    moves: { node: CanvasNode; x: number; y: number }[],
  ): { id: string; done: Promise<Receipt> } | null {
    const roots = new Set(
      selectionRoots(
        view.nodes,
        moves.map((m) => m.node.id),
      ),
    )
    const actions: Extract<
      NonNullable<Intent['actions']>[number],
      { type: 'move_node' }
    >[] = []
    for (const m of moves) {
      const current = view.nodes.find((n) => n.id === m.node.id)
      if (
        !roots.has(m.node.id) ||
        !current ||
        !Number.isFinite(m.x) ||
        !Number.isFinite(m.y) ||
        (current.metadata.x === m.x && current.metadata.y === m.y)
      )
        continue
      actions.push({ type: 'move_node', node_id: m.node.id, x: m.x, y: m.y })
    }
    if (!actions.length) return null
    return this.stageIntent(view.id, { kind: 'actions', actions })
  }
  async enqueue(
    path: string,
    payload: unknown,
    draftKey?: string,
    handoff?: ReceiptHandoff,
    draftValue?: Draft,
  ): Promise<unknown> {
    // 在 await claim() 之前同步深拷贝固定提交草稿副本，避免等待发送槽期间继续输入被回执误删。
    const fixedDraft =
      draftValue !== undefined
        ? structuredClone(draftValue)
        : draftKey && this.value.drafts[draftKey] !== undefined
          ? structuredClone(this.value.drafts[draftKey])
          : undefined
    await this.claim()
    return this.dispatch(
      this.value,
      path,
      payload,
      draftKey,
      undefined,
      handoff,
      fixedDraft,
    )
  }
  // dispatch persists the immutable request in the claimed slot, then sends.
  private async dispatch(
    base: Journal,
    path: string,
    payload: unknown,
    draftKey?: string,
    intent?: Intent,
    handoff?: ReceiptHandoff,
    fixedDraft?: Draft,
  ): Promise<unknown> {
    if (this.closed) {
      this.busy = false
      return
    }
    const operation = crypto.randomUUID()
    // The submitted draft is the one captured when the edit was staged/enqueued, so
    // typing that happened while it waited is never mistaken for saved.
    const job: Job = {
      path,
      operation,
      draftKey,
      intent: intent?.id,
      draftValue: intent ? intent.draftValue : fixedDraft,
      state: 'ready',
      message: '',
      body: JSON.stringify({
        operation_id: operation,
        client_created_at: new Date().toISOString(),
        payload,
      }),
    }
    // Preparation is part of the active save, never an idle recovery prompt.
    try {
      await this.update({ ...base, job })
    } catch (error) {
      if (intent) {
        this.settle(intent.id, errorMessage(error))
        await this.update({
          ...this.value,
          outbox: this.outbox.filter((i) => i.id !== intent.id),
        }).catch(() => {})
      }
      throw error
    } finally {
      this.busy = false
      this.changed()
      this.release()
    }
    return this.flush(false, handoff)
  }
  async flush(recover = true, handoff?: ReceiptHandoff): Promise<unknown> {
    if (this.closed || this.busy || !this.value.job) return
    const job = structuredClone(this.value.job)
    if (job.state === 'rejected') return
    this.busy = true
    this.changed()
    let uncertain = recover || job.state === 'unknown'
    try {
      // Durable 'unknown' is written BEFORE dispatch, covering a crash during fetch.
      await this.update({
        ...this.value,
        job: { ...job, state: 'unknown', message: '正在确认保存结果' },
      })
      if (this.closed) return
      if (recover) {
        try {
          const result = await this.transport.lookup(job.operation)
          if (this.closed) return
          await this.complete(job, result, handoff)
          return result
        } catch (e) {
          if (statusOf(e) !== 404) throw e
        }
      }
      if (this.closed) return
      const result = await this.transport.send(job)
      if (this.closed) return
      await this.complete(job, result, handoff)
      return result
    } catch (e) {
      if (this.closed) return
      const code = codeOf(e)
      const groupRestoreRefused =
        /^\/asset-groups\/deletions\/[^/]+\/restore$/.test(job.path) &&
        code === 'creative_group_restore_limit'
      // 此入口在查询回执后才执行模型/预算守卫。这些明确的领域拒绝证明
      // 本operation没有提交；通用503和creative_commit_unknown仍保持unknown。
      const generationRejected =
        /^\/canvases\/[^/]+\/executions$/.test(job.path) &&
        typeof code === 'string' &&
        [
          'creative_generation_conflict',
          'creative_generation_parameters',
          'creative_budget_exceeded',
          'creative_generation_facts_pending',
          'creative_generation_unavailable',
          'creative_action_unavailable',
        ].includes(code)
      const expiredRefused =
        statusOf(e) === 409 && code === 'creative_operation_expired'
      const definitive =
        expiredRefused ||
        generationRejected ||
        groupRestoreRefused ||
        (!uncertain &&
          (statusOf(e) === 400 ||
            statusOf(e) === 403 ||
            code === 'creative_revision_conflict' ||
            code === 'archived_read_only' ||
            code === 'creative_asset_trashed' ||
            code === 'creative_group_name_taken' ||
            statusOf(e) === 422 ||
            statusOf(e) === 404))
      // Version/state conflicts prove this operation never committed even after a retry:
      // an existing receipt would have replayed before these domain guards.
      if (
        code === 'creative_revision_conflict' ||
        code === 'archived_read_only' ||
        code === 'creative_asset_trashed' ||
        code === 'creative_group_name_taken'
      )
        uncertain = false
      const rejected =
        definitive ||
        (!uncertain &&
          (code === 'creative_revision_conflict' ||
            code === 'archived_read_only' ||
            code === 'creative_asset_trashed' ||
            code === 'creative_group_name_taken'))
      // A rejected intent and everything queued after it on that canvas are
      // dropped now: the projection must not keep showing a refused edit.
      const outbox =
        rejected && job.intent ? this.dropFrom(job.intent) : this.outbox
      await this.update({
        ...this.value,
        outbox,
        job: {
          ...job,
          state: rejected ? 'rejected' : 'unknown',
          message: expiredRefused
            ? expiredOperationMessage
            : /^\/asset-groups\/deletions\/[^/]+\/restore$/.test(job.path) &&
                code === 'creative_revision_conflict'
              ? '分组已经有新的调整，无法撤销'
              : errorMessage(e),
          ...(rejected && code === 'creative_revision_conflict'
            ? { conflict: true }
            : {}),
          ...(rejected && typeof code === 'string' ? { code } : {}),
        },
      })
    } finally {
      this.busy = false
      this.changed()
      this.release()
    }
  }
  /**
   * 受控只读自查：复用单槽 busy 互斥，仅对调用方明确拥有消费权的 unknown 任务发起只读 lookup。
   * 返回后复核队列未关且 job.operation 未变，并基于最新 this.value 合并以保留查询期间新 stage 意图。
   */
  async reconcileUnknown(
    canConsume: (job: Readonly<Job>) => boolean,
    handoff?: ReceiptHandoff,
  ): Promise<ReconcileUnknownOutcome> {
    if (this.closed || this.busy) return { outcome: 'noop' }
    const current = this.value.job
    if (!current || current.state !== 'unknown') return { outcome: 'noop' }
    const snapshot = structuredClone(current)
    if (!canConsume(snapshot)) return { outcome: 'noop' }

    const op = snapshot.operation
    this.busy = true
    this.changed()
    try {
      const result = await this.transport.lookup(op)
      if (this.closed || this.value.job?.operation !== op)
        return { outcome: 'noop' }
      const latestJob = structuredClone(this.value.job)
      await this.complete(latestJob, result, handoff)
      return { outcome: 'completed', job: latestJob, result }
    } catch (e) {
      if (this.closed || this.value.job?.operation !== op)
        return { outcome: 'noop' }
      if (statusOf(e) === 404) {
        return { outcome: 'pending', job: structuredClone(this.value.job) }
      }
      if (statusOf(e) === 409 && codeOf(e) === 'creative_operation_expired') {
        const expiredJob: Job = {
          ...structuredClone(this.value.job),
          state: 'rejected',
          code: 'creative_operation_expired',
          message: expiredOperationMessage,
        }
        const outbox = expiredJob.intent
          ? this.dropFrom(expiredJob.intent)
          : this.outbox
        await this.update({
          ...this.value,
          outbox,
          job: expiredJob,
        })
        return { outcome: 'expired', job: expiredJob }
      }
      return {
        outcome: 'error',
        job: structuredClone(this.value.job),
        error: e,
      }
    } finally {
      this.busy = false
      this.changed()
      this.release()
    }
  }
  private dropFrom(intentID: string): Intent[] {
    const outbox = this.outbox
    const index = outbox.findIndex((i) => i.id === intentID)
    if (index < 0) return outbox
    const canvasID = outbox[index]!.canvasID
    const kept: Intent[] = []
    for (const [i, intent] of outbox.entries()) {
      if (i >= index && intent.canvasID === canvasID) {
        this.settle(intent.id, withdrawn.rejected)
        continue
      }
      kept.push(intent)
    }
    return kept
  }
  private async complete(job: Job, result: unknown, handoff?: ReceiptHandoff) {
    handoff?.(result, job)
    const drafts = { ...this.value.drafts }
    if (job.draftKey && job.draftKey in drafts) {
      const currentDraft = drafts[job.draftKey]
      if (sameDraft(currentDraft, job.draftValue)) {
        delete drafts[job.draftKey]
      } else {
        // save_prompt 回执到达时若草稿在等待/发送期间已被继续编辑，且期望基线仍对应原提交，
        // 保留最新内容并把 expected_draft_revision 推进到回执的 draft_revision。
        const savePrompt = savePromptExpectedRevision(job)
        if (
          savePrompt.isSavePrompt &&
          currentDraft?.prompt &&
          record(result) &&
          revision(result.draft_revision) &&
          (currentDraft.prompt.expected_draft_revision ?? null) ===
            savePrompt.expected
        ) {
          drafts[job.draftKey] = {
            ...currentDraft,
            prompt: {
              ...currentDraft.prompt,
              expected_draft_revision: result.draft_revision,
            },
          }
        }
      }
    }
    let outbox = this.outbox
    if (job.intent) {
      const intent = outbox.find((i) => i.id === job.intent)
      if (
        !record(result) ||
        typeof result.change_id !== 'string' ||
        !revision(result.result_revision) ||
        !revision(result.result_topology_revision) ||
        !Array.isArray(result.object_results)
      )
        throw new Error('画布保存回执无法识别，请恢复原操作')
      const ids = (v: unknown) =>
        Array.isArray(v)
          ? v.filter((x): x is string => typeof x === 'string')
          : []
      const receipt: Receipt = {
        change_id: result.change_id,
        inverse_of:
          intent && intent.kind !== 'actions'
            ? (intent.changeID ?? null)
            : null,
        result_revision: result.result_revision,
        result_topology_revision: result.result_topology_revision,
        object_results: result.object_results as Receipt['object_results'],
        created_ids: ids(result.created_ids),
        omitted_reference_ids: ids(result.omitted_reference_ids),
        id_mapping: record(result.id_mapping)
          ? Object.fromEntries(
              Object.entries(result.id_mapping).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === 'string',
              ),
            )
          : {},
      }
      outbox = outbox.map((i) =>
        i.id === job.intent
          ? { ...i, state: 'confirmed' as const, receipt }
          : i,
      )
      const confirmed = outbox.find((i) => i.id === job.intent)
      if (confirmed) {
        const aliases = previewAliases(confirmed)
        outbox = outbox.map((i) =>
          i.state === 'pending' &&
          i.canvasID === confirmed.canvasID &&
          i.actions
            ? { ...i, actions: remapActions(i.actions, aliases) }
            : i,
        )
      }
      this.settle(job.intent, null, receipt)
    }
    await this.update({ ...this.value, job: null, drafts, outbox })
  }
  async dismissRejected() {
    if (this.busy || this.value.job?.state !== 'rejected') return
    await this.update({ ...this.value, job: null })
    this.release()
  }
}
