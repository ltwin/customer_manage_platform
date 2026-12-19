import type { Composition } from './document.ts'

export type Direction = 'undo' | 'redo'
type LocalEdit = {
  order: number
  before: Composition
  after: Composition
  label: string
  merge?: string
  time: number
}

// Edits to masks, participation, and links only belong to the composition.
// Order them on the native editor's clock alongside transforms and animation.
export class CompositionHistory {
  private steps: { undo: LocalEdit[]; redo: LocalEdit[] } = { undo: [], redo: [] }
  private mergeAllowed = false
  branch() {
    this.steps.redo = []
    this.mergeAllowed = false
  }
  push(order: number, before: Composition, after: Composition, label: string, merge?: string) {
    const top = this.steps.undo.at(-1)
    const time = performance.now()
    if (this.mergeAllowed && merge && top?.merge === merge && time - top.time < 550) {
      top.after = after
      top.time = time
    } else this.steps.undo.push({ order, before, after, label, merge, time })
    this.steps.redo = []
    this.mergeAllowed = true
  }
  precedes(direction: Direction, other: number | undefined | null) {
    const edit = this.steps[direction].at(-1)
    return !!edit && (other == null || (direction === 'undo' ? edit.order > other : edit.order < other))
  }
  turn(direction: Direction, current: Composition) {
    const step = this.steps[direction].pop()
    if (!step) return
    this.steps[direction === 'undo' ? 'redo' : 'undo'].push(step)
    this.mergeAllowed = false
    const target = direction === 'undo' ? step.before : step.after
    // Preserve unrelated entries allocated by add/duplicate ops, even when
    // the object is temporarily gone after a native undo. Redo uses its ID.
    const entries = { ...current.entries }
    for (const key of new Set([...Object.keys(step.before.entries), ...Object.keys(step.after.entries)])) {
      if (step.before.entries[key] === step.after.entries[key]) continue
      if (target.entries[key]) entries[key] = target.entries[key]
      else delete entries[key]
    }
    const next = { ...target, entries }
    if (step.before.groups === step.after.groups && current.groups) next.groups = current.groups
    return { next, label: step.label }
  }
}
