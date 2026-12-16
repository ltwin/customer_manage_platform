import type { ImageLayer } from '../api.ts'
import type { ImageOperation } from './apply.ts'

export type LayerFocus = { id: string | null; ids: string[]; mask: boolean }
type Layers = readonly ImageLayer[]
export type LayerChange = {
  step: string
  direction?: 'undo' | 'redo'
  before: Layers
  op: ImageOperation
}

export function singleLayer(id: string | null, mask = false): LayerFocus {
  return { id, ids: id ? [id] : [], mask }
}

// Prefer a surviving selection, then the layer immediately underneath in the
// same group. If a whole group vanished, repeat at its position in the parent.
export function reconcileFocus(focus: LayerFocus, layers: Layers, before: Layers): LayerFocus {
  const byID = new Map(layers.map(l => [l.id, l]))
  const ids = focus.ids.filter(id => byID.has(id))
  if (ids.length) {
    const id = focus.id && byID.has(focus.id) ? focus.id : ids.at(-1)!
    const mask = id === focus.id && focus.mask && !!byID.get(id)?.mask
    return id === focus.id && ids.length === focus.ids.length && mask === focus.mask
      ? focus : { id, ids, mask }
  }
  if (!layers.length) return focus.id ? singleLayer(null) : focus
  let lost = before.find(l => l.id === focus.id)
  while (lost) {
    const { parent_id, order } = lost
    const peers = before.filter(l => l.parent_id === parent_id && byID.has(l.id)).sort((a, b) => a.order - b.order)
    const nearest = peers.findLast(l => l.order < order) ?? peers[0]
    if (nearest) return singleLayer(nearest.id)
    if (!parent_id) break
    if (byID.has(parent_id)) return singleLayer(parent_id)
    lost = before.find(l => l.id === parent_id)
  }
  const roots = layers.filter(l => !l.parent_id)
  return singleLayer((roots.length ? roots : layers).reduce((a, b) => b.order > a.order ? b : a).id)
}

function afterEdit(focus: LayerFocus, layers: Layers, { op, before }: LayerChange): LayerFocus {
  switch (op.op) {
    case 'repaint_layer':
      if (op.new_layer_id) return singleLayer(op.new_layer_id)
      break
    case 'duplicate_layers':
    case 'add_layers':
      if (op.layers.length) return singleLayer(op.layers[0]!.id)
      break
    case 'merge_layers':
      return singleLayer(op.layer.id)
    case 'set_layer_mask':
      if (focus.id === op.id) return { ...focus, mask: !!op.mask }
      break
    case 'remove_layers': {
      const child = op.placements?.findLast(p => before.some(l => l.id === p.id && l.parent_id === focus.id))
      if (child) return singleLayer(child.id)
    }
  }
  return reconcileFocus(focus, layers, before)
}

// View-only bookmarks. Never put the user's layer selection in synced edits.
export class LayerFocusHistory {
  private readonly steps = new Map<string, { before: LayerFocus; after: LayerFocus }>()

  private readonly limit: number

  constructor(limit: number) { this.limit = limit }

  project(current: LayerFocus, layers: Layers, change: LayerChange): LayerFocus {
    const { step, direction, before } = change
    if (!direction) {
      const after = afterEdit(current, layers, change)
      this.steps.set(step, { before: current, after })
      if (this.steps.size > this.limit) this.steps.delete(this.steps.keys().next().value!)
      return after
    }
    const pair = this.steps.get(step)
    if (pair) {
      const from = direction === 'undo' ? pair.after : pair.before
      const to = direction === 'undo' ? pair.before : pair.after
      // A manual switch since this edit takes priority while its target exists.
      const matches = current.id === from.id && current.mask === from.mask &&
        current.ids.length === from.ids.length && current.ids.every((id, i) => id === from.ids[i])
      if (matches || (current.id && !layers.some(l => l.id === current.id)))
        return reconcileFocus(to, layers, before)
    }
    return reconcileFocus(current, layers, before)
  }
}
