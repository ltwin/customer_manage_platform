import type { ImageState } from '../api.ts'
import type { ImageOperation } from './apply.ts'

export type UndoEntry = {
  id: string
  label: string
  /** Revision number confirmed on the server by THIS tab session. */
  confirmedRevision: number
  /** Units touched by the original operation and their confirmed revisions right after commit. */
  unitRevsAfter: Record<string, string>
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
  private readonly maxDepth: number

  constructor(maxDepth = 100) {
    this.maxDepth = maxDepth
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }

  get ownRevisionSet(): ReadonlySet<number> {
    return this.ownRevisions
  }

  recordOwnRevision(rev: number): void {
    if (Number.isFinite(rev) && rev > 0) {
      this.ownRevisions.add(rev)
    }
  }

  push(entry: UndoEntry): void {
    this.ownRevisions.add(entry.confirmedRevision)
    this.undoStack.push(entry)
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift()
    }
    this.redoStack.length = 0
  }

  clear(): void {
    this.undoStack.length = 0
    this.redoStack.length = 0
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
        const curNum = Number(curRev)
        if (curRev !== revAfter || !this.ownRevisions.has(curNum)) {
          const who = actorLabelForUnit ? actorLabelForUnit(unit, curRev) : '其他写入者或另一标签页'
          externalConflict = `已被${who}更新（第 ${curRev} 版）`
          break
        }
        expected[unit] = curRev
      }

      if (externalConflict) {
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

  recordUndone(entry: UndoEntry, undoConfirmedRev: number, nextUnitRevs: Readonly<Record<string, string>>): void {
    this.ownRevisions.add(undoConfirmedRev)
    const unitRevsAfterUndo: Record<string, string> = {}
    for (const u of Object.keys(entry.unitRevsAfter)) {
      if (nextUnitRevs[u] !== undefined) {
        unitRevsAfterUndo[u] = nextUnitRevs[u]!
      }
    }
    this.redoStack.push({
      ...entry,
      confirmedRevision: undoConfirmedRev,
      unitRevsAfter: unitRevsAfterUndo,
    })
  }

  popRedoable(currentUnitRevs: Readonly<Record<string, string>>): UndoDecision {
    if (this.redoStack.length === 0) return { kind: 'empty' }
    let skipped = 0
    while (this.redoStack.length > 0) {
      const entry = this.redoStack.pop()!
      const expected: Record<string, string> = {}
      let valid = true
      for (const [unit, revAfterUndo] of Object.entries(entry.unitRevsAfter)) {
        const curRev = currentUnitRevs[unit]
        if (!curRev || curRev !== revAfterUndo || !this.ownRevisions.has(Number(curRev))) {
          valid = false
          break
        }
        expected[unit] = curRev
      }
      if (!valid) {
        skipped++
        continue
      }
      return { kind: 'apply', entry, expected, skipped }
    }
    return { kind: 'blocked_all', skipped, reason: '后续改动已被覆盖，无法重做' }
  }

  recordRedone(entry: UndoEntry, redoConfirmedRev: number, nextUnitRevs: Readonly<Record<string, string>>): void {
    this.ownRevisions.add(redoConfirmedRev)
    const unitRevsAfter: Record<string, string> = {}
    for (const u of Object.keys(entry.unitRevsAfter)) {
      if (nextUnitRevs[u] !== undefined) unitRevsAfter[u] = nextUnitRevs[u]!
    }
    this.undoStack.push({
      ...entry,
      confirmedRevision: redoConfirmedRev,
      unitRevsAfter,
    })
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
    switch (op.op) {
      case 'add_layers':
        inverse.push({ op: 'remove_layers', ids: op.layers.map((l) => l.id) })
        break
      case 'duplicate_layers':
        inverse.push({ op: 'remove_layers', ids: op.layers.map((l) => l.id) })
        break
      case 'remove_layers': {
        const gone = new Set(op.ids)
        const restored = before.layers.filter((l) => gone.has(l.id))
        if (restored.length !== op.ids.length) return null
        inverse.push({ op: 'add_layers', layers: restored })
        break
      }
      case 'update_layers': {
        const patches = op.layers.flatMap((p) => {
          const old = before.layers.find((l) => l.id === p.id)
          if (!old) return []
          return [
            {
              id: old.id,
              ...(p.name !== undefined ? { name: old.name } : {}),
              ...(p.visible !== undefined ? { visible: old.visible } : {}),
              ...(p.color_tag !== undefined ? { color_tag: old.color_tag } : {}),
              ...(p.blend_mode !== undefined ? { blend_mode: old.blend_mode } : {}),
              ...(p.opacity !== undefined ? { opacity: old.opacity } : {}),
              ...(p.fill_opacity !== undefined ? { fill_opacity: old.fill_opacity } : {}),
              ...(p.locked_all !== undefined ? { locked_all: old.locked_all } : {}),
              ...(p.locked_position !== undefined ? { locked_position: old.locked_position } : {}),
              ...(p.offset_x !== undefined ? { offset_x: old.offset_x } : {}),
              ...(p.offset_y !== undefined ? { offset_y: old.offset_y } : {}),
            },
          ]
        })
        inverse.push({ op: 'update_layers', layers: patches })
        break
      }
      case 'reparent_layers': {
        const placements = op.layers.flatMap((p) => {
          const old = before.layers.find((l) => l.id === p.id)
          return old ? [{ id: old.id, parent_id: old.parent_id, order: old.order }] : []
        })
        inverse.push({ op: 'reparent_layers', layers: placements })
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
        inverse.push({ op: 'add_layers', layers: restored })
        break
      }
    }
  }
  return { inverseOps: inverse, isPixelUndo }
}
