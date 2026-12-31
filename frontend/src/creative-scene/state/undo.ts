import type { CommandReceipt, SceneDocument, SceneObject } from '../api.ts'
import {
  contentKeys,
  objectOfUnit,
  placementKeys,
  type ProjectionPatch,
  type SceneState,
  unitChannels,
  sceneUnitChannels,
} from './apply.ts'
import { applyIntent, changedUnits, removedUnits, type Intent } from './intents.ts'
import { rebaseReparent, rebaseReplace, type ReparentOp, type ReplaceObjectsOp } from '../grouping.ts'
import type { SceneSession } from './sync.ts'

// Cmd+Z only reverses this session's own confirmed edits. A step stays valid
// while every revision of each of its units after it came from this session;
// one foreign revision makes it stale for good. Validity is decided when
// undoing, from every revision seen so far, so a read that arrives before
// our own receipt cannot mistake our write for someone else's.
//
// Cmd+Z while the last own edit is still saving waits for its receipt and
// then undoes it; a newer edit, or the edit being rejected, calls that off.

export type Step = {
  seq: number
  order: number
  label: string
  coupledID?: string
  /** Units the step changed, without the objects collection. */
  units: string[]
  before: string
  after: string
  undoPatch: ProjectionPatch
  redoPatch: ProjectionPatch
  /**
   * A grouping or merge step replays reparent_objects or replace_objects both
   * ways: restoring units cannot restore hierarchy or atomic replacements.
   */
  ops?: { undo: ReparentOp; redo: ReparentOp } | { undo: ReplaceObjectsOp; redo: ReplaceObjectsOp }
}

export type UndoResult = 'sent' | 'cancelled' | 'empty' | 'busy'

export type CoupledDraftEvent =
  | 'undo'
  | 'redo'
  | 'saved'
  | 'rollback'
  | 'forget'
  | 'confirm'
  | 'undoRejected'
  | 'redoRejected'
  | 'redoInvalidated'

/** What turning state `from` into state `to` looks like for these units. */
function patchFor(from: SceneState, to: SceneState, units: string[]): ProjectionPatch {
  const fromByID = new Map(from.scene.objects.map((o) => [o.id, o]))
  const toByID = new Map(to.scene.objects.map((o) => [o.id, o]))
  const patch: ProjectionPatch = { put: [], fields: {}, removed: [] }
  const seen = new Set<string>()
  for (const u of units) {
    if (u === 'environment') patch.environment = to.scene.environment
    if (u === 'render') patch.render = to.scene.render
    if (u === 'environment' || u === 'render')
      patch.sceneChannels = { ...patch.sceneChannels, [u]: sceneUnitChannels(to.scene, u) }
    if (u === 'timeline') patch.timeline = to.scene.timeline
    const unit = objectOfUnit(u)
    if (!unit) continue
    const target = toByID.get(unit.id)
    const source = fromByID.get(unit.id)
    if (!target) {
      if (source && !seen.has(unit.id)) patch.removed.push(unit.id)
    } else if (!source) {
      if (!seen.has(unit.id)) patch.put.push(target)
    } else {
      const keys = unit.content ? contentKeys : placementKeys
      const fields: Partial<SceneObject> = { ...patch.fields[unit.id] }
      for (const k of keys) (fields as Record<string, unknown>)[k] = target[k]
      patch.fields[unit.id] = fields
      // As restore.go: an object unit is its fields plus the channels it holds.
      patch.channels = { ...patch.channels, [unit.id]: { ...patch.channels?.[unit.id], [unit.content ? 'content' : 'placement']: unitChannels(target, unit.content) } }
    }
    seen.add(unit.id)
  }
  return patch
}

export class UndoStack {
  private undoSteps: Step[] = []
  private redoSteps: Step[] = []
  private seq = 0
  private orderSeq = 0
  private intentOrders = new Map<string, number>()
  /** In-flight undos begun before a new edit cannot repopulate redo. */
  private invalidRedo = new Set<string>()
  /** In-flight redos begun before a new edit cannot restore a cleared redo branch if rejected. */
  private invalidatedRedo = new Set<string>()
  /** In-flight coupled writes whose local half was already evicted by the draft history cap. */
  private evictedCoupled = new Set<string>()
  /** Every revision seen per unit, from reads and from expected revisions. */
  private seen = new Map<string, Set<number>>()
  /** The latest document revision at which a known unit was missing. */
  private gone = new Map<string, number>()
  private known = new Set<string>()
  private own = new Set<number>()
  /** The latest own revision that removed each unit. */
  private ownRemoved = new Map<string, number>()
  private inFlight = new Map<string, Step>()
  private readonly session: SceneSession
  private listeners = new Set<() => void>()
  private coupledListeners = new Set<(id: string, event: CoupledDraftEvent) => void>()
  private noticeListeners = new Set<(text: string) => void>()
  private stop: (() => void) | null = null
  /** Cmd+Z presses waiting for the edit in flight to land. */
  private deferred = 0
  /** The latest notice, for example 「这一步之后物件已被修改，无法撤销」. */
  notice = ''

  // Retain personal steps and conflict evidence across shot switches without
  // keeping an inactive document session, renderer or subscription alive.
  checkpoint() {
    if (this.session.hasUnsaved() || this.inFlight.size) throw Error('当前操作尚未保存')
    return {
      key: this.session.documentID, undo: this.undoSteps, redo: this.redoSteps,
      seq: this.seq, order: this.orderSeq, seen: this.seen, known: this.known,
      gone: this.gone, own: this.own, removed: this.ownRemoved,
    }
  }

  constructor(session: SceneSession, saved?: ReturnType<UndoStack['checkpoint']>) {
    this.session = session
    if (saved) {
      if (saved.key !== session.documentID) throw Error('不能跨分镜读取撤销历史')
      this.undoSteps = saved.undo
      this.redoSteps = saved.redo
      this.seq = saved.seq
      this.orderSeq = saved.order
      this.seen = saved.seen
      this.known = saved.known
      this.gone = saved.gone
      this.own = saved.own
      this.ownRemoved = saved.removed
    }
    this.connect()
  }

  /**
   * Follows the session; returns the disconnect. An effect calls it, so
   * StrictMode's disconnect and reconnect keep the steps and keep tracking.
   */
  connect(): () => void {
    if (!this.stop) {
      this.stop = this.session.observe({
        confirmed: (intent, receipt, before) => this.confirmed(intent, receipt, before),
        read: (doc) => this.observe(doc),
        sending: (intent) => this.sending(intent),
        queued: (intent) => {
          if (!intent.step) {
            this.deferred = 0
            this.intentOrders.set(intent.id, intent.historyOrder ?? this.allocateOrder())
            this.clearRedo()
          }
          this.changed()
        },
        rejected: (intent) => this.removed(intent),
        cancelled: (intent) => this.removed(intent),
        restored: () => this.clear(),
      })
      const base = this.session.state.base
      if (base) this.observe(base)
    }
    return () => this.dispose()
  }

  /** Stops following the session; the editor closed. */
  dispose() {
    this.stop?.()
    this.stop = null
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Notices as they happen, so the same notice twice is shown twice. */
  onNotice(listener: (text: string) => void): () => void {
    this.noticeListeners.add(listener)
    return () => this.noticeListeners.delete(listener)
  }

  onCoupledStep(listener: (id: string, event: CoupledDraftEvent) => void) {
    this.coupledListeners.add(listener)
    return () => { this.coupledListeners.delete(listener) }
  }

  private coupled(id: string | undefined, event: CoupledDraftEvent) {
    if (id) for (const listener of this.coupledListeners) listener(id, event)
  }

  private changed() {
    for (const l of this.listeners) l()
  }

  private say(text: string) {
    this.notice = text
    for (const l of this.noticeListeners) l(text)
  }

  get canUndo(): boolean {
    return this.undoSteps.length > 0 || this.unsentEdit() !== undefined
  }

  get canRedo(): boolean {
    return this.redoSteps.length > 0
  }

  allocateOrder(): number {
    return ++this.orderSeq
  }

  latestUndoOrder(): number | null {
    let order = this.undoSteps.at(-1)?.order ?? null
    for (const intent of this.session.state.queue) {
      const queued = !intent.step && !intent.held ? this.intentOrders.get(intent.id)
        : intent.step?.kind === 'redo' ? this.inFlight.get(intent.id)?.order : undefined
      if (queued !== undefined && (order === null || queued > order)) order = queued
    }
    return order
  }

  earliestRedoOrder(): number | null {
    let order = this.redoSteps.at(-1)?.order ?? null
    for (const intent of this.session.state.queue) {
      if (intent.step?.kind !== 'undo' || this.invalidRedo.has(intent.id)) continue
      const queued = this.inFlight.get(intent.id)?.order
      if (queued !== undefined && (order === null || queued < order)) order = queued
    }
    return order
  }

  clearRedo() {
    this.deferred = 0
    const hadRedo = this.earliestRedoOrder() !== null
    this.redoSteps = []
    for (const intent of this.session.state.queue) {
      if (intent.step?.kind === 'undo') this.invalidRedo.add(intent.id)
      else if (intent.step?.kind === 'redo') this.invalidatedRedo.add(intent.id)
    }
    if (hadRedo) this.changed()
  }

  /** Drops the server half when the local draft history cap evicts a coupled step. */
  forgetCoupled(coupledID: string) {
    const hadUndo = this.undoSteps.some((step) => step.coupledID === coupledID)
    const hadRedo = this.redoSteps.some((step) => step.coupledID === coupledID)
    if (hadUndo) this.undoSteps = this.undoSteps.filter((step) => step.coupledID !== coupledID)
    if (hadRedo) this.redoSteps = this.redoSteps.filter((step) => step.coupledID !== coupledID)
    if (this.session.state.queue.some((intent) => !intent.step && intent.coupledID === coupledID))
      this.evictedCoupled.add(coupledID)
    if (hadUndo || hadRedo) this.changed()
  }

  private removed(intent: Intent) {
    this.intentOrders.delete(intent.id)
    this.invalidRedo.delete(intent.id)
    const invalidatedRedo = this.invalidatedRedo.delete(intent.id)
    if (intent.coupledID) this.evictedCoupled.delete(intent.coupledID)
    const pending = this.inFlight.get(intent.id)
    this.inFlight.delete(intent.id)
    if (pending?.coupledID && intent.step) {
      if (intent.step.kind === 'undo') {
        this.rememberUndo(pending)
        this.coupled(pending.coupledID, 'undoRejected')
      } else if (invalidatedRedo) {
        this.coupled(pending.coupledID, 'redoInvalidated')
      } else {
        this.redoSteps.push(pending)
        this.redoSteps.sort((a, b) => b.order - a.order)
        this.coupled(pending.coupledID, 'redoRejected')
      }
    } else if (!intent.step) this.coupled(intent.coupledID, 'rollback')
    if (!intent.step) this.deferred = 0
    this.changed()
  }

  valid(step: Step): boolean {
    const after = Number(step.after)
    return step.units.every((u) => {
      for (const r of this.seen.get(u) ?? [])
        if (r > after && !this.own.has(r)) return false
      const missing = this.gone.get(u)
      if (missing === undefined || missing <= after) return true
      // Missing after the step is fine when this session removed it in or after the step.
      const removed = this.ownRemoved.get(u)
      return removed !== undefined && removed >= after && removed <= missing
    })
  }

  private see(unit: string, rev: string) {
    const revs = this.seen.get(unit) ?? new Set<number>()
    revs.add(Number(rev))
    this.seen.set(unit, revs)
  }

  private observe(doc: SceneDocument) {
    const at = Number(doc.revision)
    for (const [u, rev] of Object.entries(doc.unit_revs)) this.see(u, rev)
    for (const u of this.known)
      if (!(u in doc.unit_revs)) this.gone.set(u, Math.max(this.gone.get(u) ?? 0, at))
    this.known = new Set(Object.keys(doc.unit_revs))
  }

  private sending(intent: Intent) {
    for (const [u, e] of Object.entries(intent.expected)) if (typeof e === 'string') this.see(u, e)
  }

  private confirmed(intent: Intent, receipt: CommandReceipt, before: SceneState) {
    this.record(intent, receipt, before)
    this.settle()
  }

  /** Undoes what waited for the save, once nothing of ours is in flight. */
  private settle() {
    if (!this.deferred || this.busy()) return
    const n = this.deferred
    this.deferred = 0
    for (let k = 0; k < n; k++) if (this.undo() === 'empty') break
  }

  private busy(): boolean {
    return this.session.state.queue.some((i) => !i.step && (i.state === 'sent' || i.state === 'unknown'))
  }

  private record(intent: Intent, receipt: CommandReceipt, before: SceneState) {
    const r = Number(receipt.revision)
    this.own.add(r)
    // A large receipt lists nothing; the intent says what it removed.
    const removed = receipt.reset_required ? removedUnits(intent, before) : receipt.removed_units
    for (const u of removed) this.ownRemoved.set(u, r)
    const pending = this.inFlight.get(intent.id)
    if (pending) {
      this.inFlight.delete(intent.id)
      const invalidRedo = this.invalidRedo.delete(intent.id)
      this.invalidatedRedo.delete(intent.id)
      if (intent.step?.kind === 'undo') {
        if (!invalidRedo) {
          this.redoSteps.push(pending)
          this.redoSteps.sort((a, b) => b.order - a.order)
        }
      } else this.rememberUndo(pending)
      this.coupled(pending.coupledID, 'confirm')
      this.changed()
      return
    }
    if (intent.step) return
    const order = this.intentOrders.get(intent.id) ?? this.allocateOrder()
    this.intentOrders.delete(intent.id)
    const evicted = intent.coupledID ? this.evictedCoupled.delete(intent.coupledID) : false
    const units = changedUnits(intent, before).filter((u) => u !== 'objects')
    let ops: Step['ops']
    if (intent.inverse?.op === 'reparent_objects') {
      const redo = intent.ops.length === 1 && intent.ops[0].op === 'reparent_objects' ? intent.ops[0] : null
      if (redo) ops = { undo: intent.inverse, redo }
    } else if (intent.inverse?.op === 'replace_objects') {
      const redo = intent.ops.find((op): op is ReplaceObjectsOp => op.op === 'replace_objects') ?? null
      if (redo) ops = { undo: intent.inverse, redo }
    }
    // Other hierarchy-only edits cannot be restored per unit; they are not steps.
    if (!units.length && !ops) {
      this.coupled(intent.coupledID, 'forget')
      this.changed()
      return
    }
    if (evicted) {
      this.coupled(intent.coupledID, 'saved')
      this.changed()
      return
    }
    const after = applyIntent(before, intent)
    this.seq++
    this.rememberUndo({
      seq: this.seq,
      order,
      label: intent.label,
      coupledID: intent.coupledID,
      units,
      before: receipt.before_revision ?? String(r - 1),
      after: receipt.revision,
      undoPatch: patchFor(after, before, units),
      redoPatch: patchFor(before, after, units),
      ...(ops ? { ops } : {}),
    })
    this.coupled(intent.coupledID, 'saved')
    this.changed()
  }

  private rememberUndo(step: Step) {
    this.undoSteps.push(step)
    this.undoSteps.sort((a, b) => a.order - b.order)
  }

  private clear() {
    this.undoSteps = []
    this.redoSteps = []
    this.invalidRedo.clear()
    this.invalidatedRedo.clear()
    this.evictedCoupled.clear()
    this.deferred = 0
    this.changed()
  }

  private unsentEdit(): Intent | undefined {
    const queue = this.session.state.queue
    const last = queue.at(-1)
    return last && !last.step && last.state === 'pending' && !last.held ? last : undefined
  }

  undo(): UndoResult {
    this.notice = ''
    const unsent = this.unsentEdit()
    if (unsent && this.intentOrders.get(unsent.id) === this.latestUndoOrder()) {
      if (this.session.cancel(unsent.id)) {
        this.changed()
        return 'cancelled'
      }
    }
    if (this.session.state.queue.some((intent) => intent.step?.kind === 'redo' && this.inFlight.get(intent.id)?.order === this.latestUndoOrder())) {
      this.say('正在保存，保存后可撤销')
      return 'busy'
    }
    if (this.busy()) {
      this.deferred++
      this.say('正在保存，保存后撤销')
      this.changed()
      return 'busy'
    }
    while (this.undoSteps.length) {
      const step = this.undoSteps.pop()!
      if (!this.valid(step)) {
        this.coupled(step.coupledID, 'forget')
        this.say('这一步之后物件已被修改，无法撤销')
        if (step.coupledID) { this.changed(); return 'empty' }
        continue
      }
      const result = this.submit(step, 'undo')
      if (result === 'skipped') {
        this.say('层级已被修改，无法撤销')
        continue
      }
      return result
    }
    this.changed()
    return 'empty'
  }

  redo(): UndoResult {
    this.notice = ''
    const order = this.earliestRedoOrder()
    if (order !== null && order !== this.redoSteps.at(-1)?.order) {
      this.say('正在保存，保存后可重做')
      return 'busy'
    }
    while (this.redoSteps.length) {
      const step = this.redoSteps.pop()!
      if (!this.valid(step)) {
        this.coupled(step.coupledID, 'forget')
        this.say('这一步之后物件已被修改，无法重做')
        if (step.coupledID) { this.changed(); return 'empty' }
        continue
      }
      const result = this.submit(step, 'redo')
      if (result === 'skipped') {
        this.say('层级已被修改，无法重做')
        continue
      }
      return result
    }
    this.changed()
    return 'empty'
  }

  private submit(step: Step, kind: 'undo' | 'redo'): UndoResult | 'skipped' {
    if (step.ops) return this.submitOps(step, kind)
    const intent = this.session.edit(
      [{ op: 'restore_units', from_revision: kind === 'undo' ? step.before : step.after, units: step.units }],
      `${kind === 'undo' ? '撤销' : '重做'}${step.label}`,
      { projection: kind === 'undo' ? step.undoPatch : step.redoPatch, step: { kind, seq: step.seq }, coupledID: step.coupledID },
    )
    if (!intent) {
      ;(kind === 'undo' ? this.undoSteps : this.redoSteps).push(step)
      this.changed()
      return 'empty'
    }
    this.inFlight.set(intent.id, step)
    this.coupled(step.coupledID, kind)
    this.changed()
    return 'sent'
  }

  /**
   * Replays a grouping step's reparent on the current view: skipped when a
   * group or parent it needs is gone, orders that now clash go last.
   */
  private submitOps(step: Step, kind: 'undo' | 'redo'): UndoResult | 'skipped' {
    const view = this.session.state.view
    const raw = kind === 'undo' ? step.ops!.undo : step.ops!.redo
    const op = view && (raw.op === 'replace_objects' ? rebaseReplace(raw, view.scene.objects) : rebaseReparent(raw, view.scene.objects))
    if (!op) return 'skipped'

    const intent = this.session.edit([op], `${kind === 'undo' ? '撤销' : '重做'}${step.label}`, { step: { kind, seq: step.seq } })
    if (!intent) {
      ;(kind === 'undo' ? this.undoSteps : this.redoSteps).push(step)
      this.changed()
      return 'empty'
    }
    this.inFlight.set(intent.id, step)
    this.changed()
    return 'sent'
  }
}
