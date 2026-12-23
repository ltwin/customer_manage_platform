import { copyAnchor } from './repaint.ts'
import { cloneAdjustment } from './adjustment.ts'
import type { ImageState } from '../api.ts'
import type { StrokeEvidence } from './strokeCoverage.ts'
import type { Selection } from './selection.ts'
import { replacementUnit, type ImageOperation } from './apply.ts'

type SelectionPair = { before: Selection | null; after: Selection | null; at: string | null }
type SelectionStep = SelectionPair & { sequence: number }

export type UndoEntry = {
  layerImport?: boolean
  material?: boolean
  // One gesture's source, never a previous request's staged authority.
  stroke?: Omit<StrokeEvidence, 'inputID' | 'stageID'>
  id: string
  label: string
  /** Zero while this gesture belongs to an unacknowledged local batch. */
  confirmedRevision: number
  // Original single-gesture revision, preserved across undo/redo.
  sourceRevision?: string | null
  // Unlike the original review source this follows successful reversals,
  // but never adjacent gestures relinking the same face.
  historyRevision?: string
  // Ordered by publication, independent of adjacent gestures on this face.
  // A net-zero reversal drops its own marker only. Older receipts still bind.
  historyMarkers?: readonly string[]
  historyConflict?: boolean
  /** Exact per-unit head, either a server revision or a session-private batch marker. */
  unitRevsAfter: Record<string, string>
  // Exact predecessor, including the shared revision of steps in one save.
  unitRevsBefore: Record<string, string>
  // Read-only guards never grant ownership. A duplicate can be removed
  // without reading its source again, but its redo must see that exact source.
  readRevs?: Record<string, string>
  // A local gesture can cancel another one without writing this unit at all.
  localOnly?: boolean
  /** Revision before a confirmed merge. Later undo/redo relinking can change unit heads. */
  copyRevision?: string
  mergeFrom?: string
  restoreUnits?: string[]
  /** Inverse operations to undo (for pixel changes, swaps directly back to previous immutable manifest_root_id with zero reupload!). */
  inverseOps: ImageOperation[]
  /** Forward operations to redo. */
  forwardOps: ImageOperation[]
  isPixelUndo: boolean
}

function pendingHistory(after: Record<string, string>, prior: readonly string[] = []) {
  const marker = Object.values(after).find(rev => rev.startsWith('pending:'))
  return marker && !prior.includes(marker) ? [...prior, marker] : prior
}

export type HistoryDirection = 'undo' | 'redo'
export type HistoryBlock = { sourceRevision?: string; direction: HistoryDirection; id: string; label: string; reason: string }
export type UndoDecision =
  | { kind: 'empty' }
  | { kind: 'apply'; entry: UndoEntry; expected: Record<string, string> }
  | { kind: 'blocked'; block: HistoryBlock }

// Preflight is read-only. Only a successful reversal or an explicit decision
// to keep the current result can move past an external write.
export class OwnUndoStack {
  private readonly ownRevisions = new Set<number>()
  private readonly undoStack: UndoEntry[] = []
  private readonly redoStack: UndoEntry[] = []
  // The selection only lives in this tab. Its steps are anchored to the
  // document cursor but never serialized into a command, draft or revision.
  private selectionPast: SelectionStep[] = []
  private selectionFuture: SelectionStep[] = []
  private readonly selectionPairs = new Map<string, SelectionPair>()
  private selectionSequence = 0
  private selectionGeneration = 0
  private readonly maxDepth: number
  // One unresolved material receipt per session. Keep the original boundary,
  // not a copy of the document or of the user's pixel/selection history.
  private materialBoundary?: { older: Set<string>; cursor: string | null; selection: number }

  constructor(maxDepth = 100) {
    this.maxDepth = maxDepth
  }

  get cursor(): string | null {
    return this.undoStack.at(-1)?.id ?? null
  }

  get canUndo(): boolean {
    return this.available('undo')
  }

  get canRedo(): boolean {
    return this.available('redo')
  }

  private available(direction: HistoryDirection) {
    const next = this.steps(direction).at(-1)
    return !!next && !this.materialBoundary?.older.has(next.id)
  }

  holdMaterialPosition() {
    this.materialBoundary ??= {
      older: new Set([...this.undoStack, ...this.redoStack].map(step => step.id)),
      cursor: this.cursor, selection: this.selectionSequence,
    }
  }

  releaseMaterialPosition() { this.materialBoundary = undefined }

  settleMaterial(entry: UndoEntry, revision: number, after: Record<string, string>, undo?: boolean) {
    const held = this.materialBoundary
    this.releaseMaterialPosition()
    const branched = held && (this.selectionSequence > held.selection ||
      [...this.undoStack, ...this.redoStack].some(step => !held.older.has(step.id)))
    if (!held || !branched) {
      if (undo === undefined) this.push(entry)
      else if (undo) this.recordUndone(entry, revision, after)
      else this.recordRedone(entry, revision, after)
      return
    }
    this.recordOwnRevision(revision)
    // New gestures already branched off the original redo chain. Settle the
    // older receipt below them without branching again or losing their redo.
    const at = held.cursor === null ? 0 : this.undoStack.findIndex(step => step.id === held.cursor) + 1
    if (!at && held.cursor !== null) return // trimmed or reset
    let anchor: string | null
    if (undo) {
      if (this.undoStack[at - 1]?.id !== entry.id) return
      this.undoStack.splice(at - 1, 1)
      anchor = this.undoStack[at - 2]?.id ?? null
    } else {
      this.undoStack.splice(at, 0, {
        ...entry, confirmedRevision: revision, historyRevision: String(revision),
        sourceRevision: entry.sourceRevision ?? String(revision),
        unitRevsBefore: undo === false ? entry.unitRevsAfter : entry.unitRevsBefore, unitRevsAfter: after,
      })
      anchor = entry.id
      if (this.undoStack.length > this.maxDepth) this.forgetSelections(this.undoStack.shift()!.id)
    }
    for (const step of [...this.selectionPast, ...this.selectionFuture]) {
      if (step.at === held.cursor && step.sequence > held.selection) step.at = anchor
    }
  }

  // A skipped pixel result may still be the target of undo or redo. This
  // iterator is for cache retention only, never for draft serialization.
  *pixelHistory(): IterableIterator<ImageOperation[]> {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const entry of stack) {
        yield entry.inverseOps
        yield entry.forwardOps
      }
    }
  }

  get ownRevisionSet(): ReadonlySet<number> {
    return this.ownRevisions
  }

  recordOwnRevision(rev: number): void {
    if (Number.isFinite(rev) && rev > 0) {
      this.ownRevisions.add(rev)
    }
  }

  // Once a gesture disappears its anchored steps can never be reached.
  // Leaving one on top would hide older, still usable selection history.
  forgetSelections(id: string): void {
    this.selectionPairs.delete(id)
    this.selectionPast = this.selectionPast.filter((step) => step.at !== id)
    this.selectionFuture = this.selectionFuture.filter((step) => step.at !== id)
  }

  private branch(): void {
    for (const step of this.redoStack) this.selectionPairs.delete(step.id)
    this.redoStack.length = 0
    this.selectionFuture.length = 0
  }

  resetSelections(): void {
    this.selectionGeneration++
    this.selectionPast.length = 0
    this.selectionFuture.length = 0
    this.selectionPairs.clear()
  }

  recordSelection(before: Selection | null, after: Selection | null): void {
    if (before === after) return
    this.branch()
    const past = this.selectionPast
    past.push({ before, after, at: this.cursor, sequence: ++this.selectionSequence })
    let bytes = 0
    for (let i = past.length - 1; i >= 0; i--) {
      const item = past[i]!.before
      if (item) for (const tile of item.tiles.values()) if (typeof tile !== 'number') bytes += tile.byteLength
      if (bytes > 64 * 1024 * 1024 || past.length - i > 40) {
        past.splice(0, i + 1)
        break
      }
    }
  }

  // Cropping and selection-to-mask are one gesture, not two undo steps.
  pairSelection(before: Selection | null, after: Selection | null): void {
    const at = this.cursor
    if (!at || before === after) return
    const pairs = this.selectionPairs
    pairs.set(at, { before, after, at })
    if (pairs.size > 20) pairs.delete(pairs.keys().next().value!)
  }

  pairedSelection(id: string, redo: boolean): Selection | null | undefined {
    const pair = this.selectionPairs.get(id)
    return redo ? pair?.after : pair?.before
  }

  canStepSelection(redo: boolean): boolean {
    const step = (redo ? this.selectionFuture : this.selectionPast).at(-1)
    return !!step && step.at === this.cursor && (!this.materialBoundary || step.sequence > this.materialBoundary.selection)
  }

  // Undefined delegates to a document gesture. Null explicitly clears the selection.
  stepSelection(redo: boolean): Selection | null | undefined {
    if (!this.canStepSelection(redo)) return
    const step = (redo ? this.selectionFuture : this.selectionPast).pop()!
    const to = redo ? this.selectionPast : this.selectionFuture
    to.push(step)
    return redo ? step.after : step.before
  }

  push(entry: UndoEntry): void {
    if (!entry.localOnly) this.recordOwnRevision(entry.confirmedRevision)
    if (entry.confirmedRevision > 0 && entry.sourceRevision === undefined)
      entry.sourceRevision = String(entry.confirmedRevision)
    if (entry.confirmedRevision > 0) entry.historyRevision = String(entry.confirmedRevision)
    entry.historyMarkers = pendingHistory(entry.unitRevsAfter)
    this.branch()
    this.undoStack.push(entry)
    if (this.undoStack.length > this.maxDepth) {
      this.forgetSelections(this.undoStack.shift()!.id)
    }
  }

  // A shared revision cannot undo just one gesture. Remember this at
  // coalescing time, even if a later edit branches or trims this stack.
  markSharedBatch(marker: string): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const entry of stack) {
        if (entry.sourceRevision === undefined && Object.values(entry.unitRevsAfter).includes(marker))
          entry.sourceRevision = null
      }
    }
  }

  // Bind only this batch's references, including predecessors on the opposite
  // stack. A newer gesture or an intervening external revision must survive.
  settleBatch(marker: string, revisions: Record<string, string>, confirmed?: string): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const entry of stack) {
        // The first command can still be in flight when the user undoes
        // it. Its receipt belongs to that edit, never to the reversal.
        if (entry.sourceRevision === undefined && marker === 'pending:' + entry.id)
          entry.sourceRevision = confirmed ?? null
        if (entry.historyMarkers?.includes(marker)) {
          if (confirmed) entry.historyRevision = confirmed
          entry.historyMarkers = entry.historyMarkers.filter(value => value !== marker)
        }
        for (const refs of [entry.unitRevsBefore, entry.unitRevsAfter, entry.readRevs ?? {}]) {
          for (const [unit, rev] of Object.entries(refs)) {
            if (rev !== marker || !revisions[unit]) continue
            refs[unit] = revisions[unit]!
            if (refs === entry.unitRevsAfter && confirmed && revisions[unit] === confirmed) {
              entry.confirmedRevision = Number(confirmed)
              entry.localOnly = false
            }
          }
        }
      }
    }
  }

  // A transformed mask can resolve to its previous root. Its no-op command
  // would invalidate the entire batch and incorrectly claim a version on undo.
  omitUnchangedFaces(marker: string, units: ReadonlySet<string>): void {
    const keep = (op: ImageOperation) => !units.has(replacementUnit(op) ?? '')
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const entry of stack) {
        if (!Object.entries(entry.unitRevsAfter).some(([unit, rev]) => rev === marker && units.has(unit))) continue
        entry.forwardOps = entry.forwardOps.filter(keep)
        entry.inverseOps = entry.inverseOps.filter(keep)
        for (const unit of units) {
          delete entry.unitRevsBefore[unit]
          delete entry.unitRevsAfter[unit]
        }
      }
    }
  }

  confirmMerge(gesture: string, previous: string): void {
    const entry = this.undoStack.findLast((step) => step.id === gesture)
      ?? this.redoStack.findLast((step) => step.id === gesture)
    if (entry) entry.mergeFrom = previous
  }

  // Do not use a whole pre-merge root for a personal inverse. A burst
  // needs all of its intermediate roots, so refuse a single-root rewrite.
  rebaseFace(marker: string, before: ImageState, ops: ImageOperation[], head: Record<string, string>): boolean {
    const entries = [...this.undoStack, ...this.redoStack].filter(e => Object.values(e.unitRevsAfter).includes(marker))
    const entry = entries[0]
    const inverse = buildInverseOps(before, ops)
    if (entries.length !== 1 || !entry || !inverse || !this.undoStack.includes(entry)) return false
    entry.inverseOps = inverse.inverseOps
    entry.forwardOps = ops
    this.rebaseBatch(marker, head)
    return true
  }

  // A disjoint remote patch can be retained when retrying. It still breaks
  // the chain to older gestures on that unit, even in the same account.
  rebaseBatch(marker: string, head: Record<string, string>): void {
    for (const entry of this.undoStack) {
      for (const [unit, rev] of Object.entries(entry.unitRevsAfter)) {
        if (rev === marker && entry.unitRevsBefore[unit] !== marker && head[unit]) {
          entry.unitRevsBefore[unit] = head[unit]!
        }
      }
    }
  }

  // A definitive refusal invalidates the speculative history on those
  // units, but unrelated steps still belong to this session.
  discardBatch(marker: string): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (Object.values(stack[i]!.unitRevsAfter).includes(marker)) {
          this.forgetSelections(stack[i]!.id)
          stack.splice(i, 1)
        }
      }
    }
  }

  private owns(entry: UndoEntry, revision: string): boolean {
    return !!entry.localOnly || revision.startsWith('pending:') || this.ownRevisions.has(Number(revision))
  }

  clear(): void {
    this.resetSelections()
    this.undoStack.length = 0
    this.redoStack.length = 0
    this.ownRevisions.clear()
    this.releaseMaterialPosition()
  }

  // Local history can be projected before the receipt. Retain just the
  // version maps and cursor positions, never copy image data or selections.
  checkpoint(gesture: string) {
    const copy = (entry: UndoEntry) => ({
      ...entry, unitRevsBefore: { ...entry.unitRevsBefore }, unitRevsAfter: { ...entry.unitRevsAfter },
      readRevs: entry.readRevs && { ...entry.readRevs },
    })
    const history = new OwnUndoStack(this.maxDepth)
    history.undoStack.push(...this.undoStack.map(copy))
    history.redoStack.push(...this.redoStack.map(copy))
    history.selectionSequence = this.selectionSequence
    history.selectionGeneration = this.selectionGeneration
    const pair = this.selectionPairs.get(gesture)
    if (pair) history.selectionPairs.set(gesture, pair)
    return history
  }

  restorePositions(saved: OwnUndoStack, direction: HistoryDirection): Selection | null | undefined {
    this.undoStack.splice(0, this.undoStack.length, ...saved.undoStack)
    this.redoStack.splice(0, this.redoStack.length, ...saved.redoStack)
    if (this.selectionGeneration !== saved.selectionGeneration) return
    // The optimistic step may have consumed a paired selection or moved
    // the cursor underneath new selection edits. Keep those edits and bind
    // their first undo to the actual state preceding the refused command.
    const gesture = saved.steps(direction).at(-1)?.id
    const pair = gesture && saved.selectionPairs.get(gesture)
    if (gesture && pair) this.selectionPairs.set(gesture, pair)
    const restore = pair ? direction === 'undo' ? pair.after : pair.before : undefined
    let first: SelectionStep | undefined
    let changed = false
    for (const stack of [this.selectionPast, this.selectionFuture]) {
      for (const step of stack) {
        if (step.sequence <= saved.selectionSequence) continue
        step.at = this.cursor
        if (stack === this.selectionPast) changed = true
        if (!first || first.sequence > step.sequence) first = step
      }
    }
    if (first && restore !== undefined) first.before = restore
    return changed ? undefined : restore
  }

  private steps(direction: HistoryDirection) {
    return direction === 'undo' ? this.undoStack : this.redoStack
  }

  keep(direction: HistoryDirection, id: string) {
    const stack = this.steps(direction)
    if (stack.at(-1)?.id !== id) return false
    stack.pop()
    this.forgetSelections(id)
    return true
  }

  blockProtected(direction: HistoryDirection) {
    const entry = this.steps(direction).at(-1)
    if (entry) entry.historyConflict = true
  }

  plan(direction: HistoryDirection, head: Readonly<Record<string, string>>,
    actor?: (unit: string, rev: string) => string): UndoDecision {
    const entry = this.steps(direction).at(-1)
    if (!entry || !this.available(direction)) return { kind: 'empty' }
    const [unit = '', extra] = Object.keys(entry.unitRevsAfter)
    const single = !extra && unit.startsWith('layer:') && entry.forwardOps.length === 1 &&
      ['update_layers', 'set_mask_pixels', 'set_layer_pixels'].includes(entry.forwardOps[0]!.op)
    const blocked = (reason: string): UndoDecision => ({
      kind: 'blocked', block: { direction, id: entry.id, label: entry.label, reason,
        ...(single && head[unit] && entry.sourceRevision && { sourceRevision: entry.sourceRevision }) },
    })
    const expected: Record<string, string> = {}
    for (const [unit, revision] of Object.entries(entry.unitRevsAfter)) {
      const current = head[unit]
      if (!current) return blocked(entry.material ? '工程素材已恢复到更早版本' : '图层或蒙版已移除')
      // The server checks the actual entry IDs and every intervening
      // event, including edit-then-revert. Other items can still change.
      if (entry.material && unit === 'cg:materials') {
        expected[unit] = current
        continue
      }
      if (current !== revision || !this.owns(entry, current)) {
        const who = actor?.(unit, current) ?? '其他写入者或另一标签页'
        return blocked(`${who}已更新该内容（第 ${current} 版）`)
      }
      expected[unit] = current
    }
    for (const [unit, revision] of Object.entries(entry.readRevs ?? {})) {
      if (head[unit] !== revision && (direction === 'redo' || unit === 'canvas'))
        return blocked(unit === 'canvas' ? '画布定位已变化' : '读取的来源已变化')
    }
    if (entry.historyConflict) return blocked(entry.material ? '这次收录中的素材有新的改动，请核对后处理' : '后续操作已保护或使用这部分内容，请核对后处理')
    return { kind: 'apply', entry, expected }
  }

  // Undo/redo itself changes the revision. Relink only the adjacent step on
  // this unit, and never cross an intervening external edit or skipped step.
  private relink(stack: UndoEntry[], previous: Record<string, string>, next: Record<string, string>): void {
    for (const [unit, rev] of Object.entries(next)) {
      // An exact reversal of our own crop/parameter edit also restores
      // earlier read-only guards, but never rebase through an external write.
      for (const step of stack) {
        if (step.readRevs?.[unit] && step.readRevs[unit] === previous[unit]) step.readRevs[unit] = rev
      }
      const prior = stack.findLast((step) => step.unitRevsAfter[unit] !== undefined)
      if (prior && prior.unitRevsAfter[unit] === previous[unit]) prior.unitRevsAfter[unit] = rev
    }
  }

  private reverse(
    entry: UndoEntry, revision: number, after: Record<string, string>,
    remaining: UndoEntry[], target: UndoEntry[],
  ): void {
    if (remaining.at(-1) !== entry) return
    remaining.pop()
    this.recordOwnRevision(revision)
    // Structural inverses can remove or recreate units. Use the post-edit
    // units, then bind their temporary markers when the receipt arrives.
    if (after['*'] || !Object.keys(after).length) return
    this.relink(remaining, entry.unitRevsBefore, after)
    target.push({
      ...entry, confirmedRevision: revision, localOnly: revision === 0,
      historyRevision: revision > 0 ? String(revision) : entry.historyRevision,
      historyMarkers: pendingHistory(after, entry.historyMarkers),
      unitRevsBefore: entry.unitRevsAfter, unitRevsAfter: after,
    })
  }

  recordUndone(entry: UndoEntry, revision: number, after: Record<string, string>): void {
    this.reverse(entry, revision, after, this.undoStack, this.redoStack)
  }

  recordRedone(entry: UndoEntry, revision: number, after: Record<string, string>): void {
    this.reverse(entry, revision, after, this.redoStack, this.undoStack)
  }
}

/** Constructs exact inverse ops from beforeState + forwardOps (zero pixel reupload!). */
export function buildInverseOps(
  before: ImageState,
  ops: readonly ImageOperation[],
): { inverseOps: ImageOperation[]; isPixelUndo: boolean } | null {
  if (ops[0]?.op === 'repaint_layer') {
    const anchor = copyAnchor(before, ops)
    if (anchor) {
      const ids = [...new Set(ops.flatMap(o => o.op === 'repaint_layer' && o.new_layer_id ? [o.new_layer_id] : []))]
      const placements = anchor.shifted.map(({ id, parent_id, order }) => ({ id, parent_id, order }))
      return { inverseOps: [{ op: 'remove_layers', ids, placements }], isPixelUndo: true }
    }
    const inverseOps: ImageOperation[] = []
    for (const op of ops) {
      if (op.op !== 'repaint_layer') return null
      const layer = before.layers.find(l => l.id === op.id)
      const face = op.face === 'mask' ? layer?.mask : layer
      if (!layer || !face?.paint_source) return null
      inverseOps.push({ ...op, params: { ...face.paint_source.params }, manifest_root_id: face.manifest_root_id ?? '',
        ...(op.face !== 'mask' && { pixel_bounds: { ...layer.pixel_bounds } }) })
    }
    return { inverseOps, isPixelUndo: true }
  }
  const inverse: ImageOperation[] = []
  let isPixelUndo = false

  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]!
    const placements = op.op === 'reparent_layers' ? op.layers : 'placements' in op ? op.placements : undefined
    const previous = placements?.flatMap((p) => {
      const old = before.layers.find((l) => l.id === p.id)
      return old ? [{ id: old.id, parent_id: old.parent_id, order: old.order }] : []
    })
    const restore = previous?.length ? { placements: previous } : {}
    switch (op.op) {
      case 'add_layers':
      case 'duplicate_layers':
        inverse.push({ op: 'remove_layers', ids: op.layers.map((l) => l.id), ...restore })
        break
      case 'remove_layers': {
        const gone = new Set(op.ids)
        const restored = before.layers.filter((l) => gone.has(l.id))
        if (restored.length !== op.ids.length) return null
        inverse.push({ op: 'add_layers', layers: structuredClone(restored), ...restore })
        break
      }
      case 'update_layers': {
        const patches = op.layers.flatMap((p) => {
          const old = before.layers.find((l) => l.id === p.id)
          if (!old) return []
          return [
            {
              id: old.id,
              ...(p.adjustment && old.adjustment ? { adjustment: cloneAdjustment(old.adjustment) } : {}),
              ...(p.name !== undefined ? { name: old.name } : {}),
              ...(p.visible !== undefined ? { visible: old.visible } : {}),
              ...(p.color_tag !== undefined ? { color_tag: old.color_tag } : {}),
              ...(p.blend_mode !== undefined ? { blend_mode: old.blend_mode } : {}),
              ...(p.opacity !== undefined ? { opacity: old.opacity } : {}),
              ...(p.fill_opacity !== undefined ? { fill_opacity: old.fill_opacity } : {}),
              ...(p.locked_all !== undefined ? { locked_all: old.locked_all } : {}),
              ...(p.locked_position !== undefined ? { locked_position: old.locked_position } : {}),
              ...(p.locked_pixels !== undefined ? { locked_pixels: old.locked_pixels ?? false } : {}),
              ...(p.locked_transparency !== undefined ? { locked_transparency: old.locked_transparency ?? false } : {}),
              ...(p.clipped !== undefined ? { clipped: old.clipped ?? false } : {}),
              ...(p.mask_properties && old.mask ? {
                mask_properties: {
                  ...(p.mask_properties.enabled !== undefined && { enabled: old.mask.enabled }),
                  ...(p.mask_properties.density !== undefined && { density: old.mask.density }),
                  ...(p.mask_properties.feather !== undefined && { feather: old.mask.feather }),
                },
              } : {}),
              ...(p.offset_x !== undefined ? { offset_x: old.offset_x } : {}),
              ...(p.offset_y !== undefined ? { offset_y: old.offset_y } : {}),
            },
          ]
        })
        inverse.push({ op: 'update_layers', layers: patches })
        break
      }
      case 'reparent_layers': {
        inverse.push({ op: 'reparent_layers', layers: previous ?? [] })
        break
      }
      case 'set_layer_pixels': {
        const old = before.layers.find((l) => l.id === op.id)
        if (!old) return null
        isPixelUndo = true
        inverse.push({
          op: 'set_layer_pixels',
          id: old.id,
          manifest_root_id: old.manifest_root_id ?? '',
          ...(old.transform_source && { transform_source: structuredClone(old.transform_source) }),
          pixel_bounds: { ...old.pixel_bounds },
        })
        break
      }
      case 'set_mask_pixels': {
        const old = before.layers.find((l) => l.id === op.id)
        if (!old?.mask) return null
        isPixelUndo = true
        inverse.push({ op: 'set_mask_pixels', id: old.id, manifest_root_id: old.mask.manifest_root_id ?? '' })
        break
      }
      case 'set_layer_mask': {
        const old = before.layers.find((l) => l.id === op.id)
        if (!old) return null
        isPixelUndo = true
        inverse.push({ op: 'set_layer_mask', id: old.id, mask: old.mask ? { ...old.mask } : null })
        break
      }
      case 'resize_canvas': {
        const shiftX = op.shift_x ?? 0
        const shiftY = op.shift_y ?? 0
        inverse.push({
          op: 'resize_canvas',
          canvas: { ...before.canvas },
          ...(shiftX !== 0 ? { shift_x: -shiftX } : {}),
          ...(shiftY !== 0 ? { shift_y: -shiftY } : {}),
        })
        break
      }
      case 'merge_layers': {
        const gone = new Set(op.ids)
        const restored = before.layers.filter((l) => gone.has(l.id))
        if (restored.length !== op.ids.length) return null
        isPixelUndo = true
        inverse.push({ op: 'remove_layers', ids: [op.layer.id] })
        inverse.push({ op: 'add_layers', layers: structuredClone(restored) })
        break
      }
    }
  }
  return { inverseOps: inverse, isPixelUndo }
}
