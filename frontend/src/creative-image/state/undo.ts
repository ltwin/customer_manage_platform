import { cloneAdjustment } from './adjustment.ts'
import type { ImageState } from '../api.ts'
import type { Selection } from './selection.ts'
import { replacementUnit, type ImageOperation } from './apply.ts'

type SelectionStep = { before: Selection | null; after: Selection | null; at: string | null }

export type UndoEntry = {
  id: string
  label: string
  /** Zero while this gesture belongs to an unacknowledged local batch. */
  confirmedRevision: number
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
  mergeFrom?: string
  /** Inverse operations to undo (for pixel changes, swaps directly back to previous immutable manifest_root_id with zero reupload!). */
  inverseOps: ImageOperation[]
  /** Forward operations to redo. */
  forwardOps: ImageOperation[]
  isPixelUndo: boolean
}

export type UndoDecision =
  | { kind: 'empty' }
  | { kind: 'apply'; entry: UndoEntry; expected: Record<string, string>; skipped: number; skippedReason?: string }
  | { kind: 'blocked_all'; skipped: number; reason: string }

/**
 * Own-only undo stack for a single tab session (design §4 R8):
 * Tracks confirmed revisions in `ownRevisions: Set<number>`. Any unit advanced
 * by another actor OR another tab of the same account is absent from `ownRevisions`
 * (or differs from the step's expected post-commit revision), so Cmd+Z skips it
 * cleanly and notifies who advanced that unit.
 */
export class OwnUndoStack {
  private readonly ownRevisions = new Set<number>()
  private readonly undoStack: UndoEntry[] = []
  private readonly redoStack: UndoEntry[] = []
  // The selection only lives in this tab. Its steps are anchored to the
  // document cursor but never serialized into a command, draft or revision.
  private selectionPast: SelectionStep[] = []
  private selectionFuture: SelectionStep[] = []
  private readonly selectionPairs = new Map<string, SelectionStep>()
  private readonly maxDepth: number

  constructor(maxDepth = 100) {
    this.maxDepth = maxDepth
  }

  get cursor(): string | null {
    return this.undoStack.at(-1)?.id ?? null
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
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
    this.selectionPast.length = 0
    this.selectionFuture.length = 0
    this.selectionPairs.clear()
  }

  recordSelection(before: Selection | null, after: Selection | null): void {
    if (before === after) return
    this.branch()
    const past = this.selectionPast
    past.push({ before, after, at: this.cursor })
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
    return (redo ? this.selectionFuture : this.selectionPast).at(-1)?.at === this.cursor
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
    this.branch()
    this.undoStack.push(entry)
    if (this.undoStack.length > this.maxDepth) {
      this.forgetSelections(this.undoStack.shift()!.id)
    }
  }

  // Bind only this batch's references, including predecessors on the opposite
  // stack. A newer gesture or an intervening external revision must survive.
  settleBatch(marker: string, revisions: Record<string, string>, confirmed?: string): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const entry of stack) {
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
  }

  /**
   * Resolves the next undoable own-step against current authoritative unit_revs.
   * Skips any entry whose touched units were advanced externally (another actor or tab).
   */
  popUndoable(
    currentUnitRevs: Readonly<Record<string, string>>,
    actorLabelForUnit?: (unit: string, rev: string) => string,
  ): UndoDecision {
    if (this.undoStack.length === 0) return { kind: 'empty' }

    let skipped = 0
    let lastReason = ''
    while (this.undoStack.length > 0) {
      const entry = this.undoStack.pop()!
      let externalConflict: string | null = null
      const expected: Record<string, string> = {}

      for (const [unit, revAfter] of Object.entries(entry.unitRevsAfter)) {
        const curRev = currentUnitRevs[unit]
        if (curRev === undefined) {
          externalConflict = '该图层已被外部删除'
          break
        }
        if (curRev !== revAfter || !this.owns(entry, curRev)) {
          const who = actorLabelForUnit ? actorLabelForUnit(unit, curRev) : '其他写入者或另一标签页'
          externalConflict = `已被${who}更新（第 ${curRev} 版）`
          break
        }
        expected[unit] = curRev
      }

      if (entry.readRevs?.canvas && currentUnitRevs.canvas !== entry.readRevs.canvas)
        externalConflict = '画布定位已变化'
      if (externalConflict) {
        this.forgetSelections(entry.id)
        skipped++
        lastReason = `已跳过「${entry.label}」（${externalConflict}）`
        continue
      }

      return {
        kind: 'apply',
        entry,
        expected,
        skipped,
        skippedReason: skipped > 0 ? lastReason : undefined,
      }
    }

    return {
      kind: 'blocked_all',
      skipped,
      reason: lastReason || '没有可撤销的本人操作',
    }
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
    this.recordOwnRevision(revision)
    // Structural inverses can remove or recreate units. Use the post-edit
    // units, then bind their temporary markers when the receipt arrives.
    if (after['*'] || !Object.keys(after).length) return
    this.relink(remaining, entry.unitRevsBefore, after)
    target.push({
      ...entry, confirmedRevision: revision, localOnly: revision === 0,
      unitRevsBefore: entry.unitRevsAfter, unitRevsAfter: after,
    })
  }

  recordUndone(entry: UndoEntry, revision: number, after: Record<string, string>): void {
    this.reverse(entry, revision, after, this.undoStack, this.redoStack)
  }

  popRedoable(currentUnitRevs: Readonly<Record<string, string>>): UndoDecision {
    if (this.redoStack.length === 0) return { kind: 'empty' }
    let skipped = 0
    while (this.redoStack.length > 0) {
      const entry = this.redoStack.pop()!
      const expected: Record<string, string> = {}
      let valid = Object.entries(entry.readRevs ?? {}).every(([unit, rev]) => currentUnitRevs[unit] === rev)
      for (const [unit, revAfterUndo] of Object.entries(entry.unitRevsAfter)) {
        const curRev = currentUnitRevs[unit]
        if (!curRev || curRev !== revAfterUndo || !this.owns(entry, curRev)) {
          valid = false
          break
        }
        expected[unit] = curRev
      }
      if (!valid) {
        this.forgetSelections(entry.id)
        skipped++
        continue
      }
      return { kind: 'apply', entry, expected, skipped,
        skippedReason: skipped ? '已跳过画布、来源或内容有变化的重做操作' : undefined }
    }
    return { kind: 'blocked_all', skipped, reason: '画布、来源或后续改动已变化，无法重做' }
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
