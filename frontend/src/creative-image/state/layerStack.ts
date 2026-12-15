import type { ImageLayer } from '../api.ts'
import type { ImageOperation, LayerPlacement } from './apply.ts'

type Layers = readonly ImageLayer[]
type Parent = string | null
export type DropPosition = 'above' | 'inside' | 'below'
export type LayerDrop = { id: string; position: DropPosition }
export type LayerDirection = 'up' | 'down' | 'top' | 'bottom'

export function siblings(layers: Layers, parent: Parent) {
  return layers.filter((l) => l.parent_id === parent).sort((a, b) => a.order - b.order)
}

export function neighbor(layers: Layers, layer: ImageLayer, up: boolean) {
  const list = siblings(layers, layer.parent_id)
  return list[list.findIndex((l) => l.id === layer.id) + (up ? 1 : -1)]
}

export function canClip(layers: Layers, layer: ImageLayer) {
  return (
    !layer.locked_all &&
    layers.some((l) => l.parent_id === layer.parent_id && l.order < layer.order && !l.clipped)
  )
}

const locked = (layer: ImageLayer) => layer.locked_all || layer.locked_position
const missingBase = '剪贴图层下方需要同组基底，请先释放剪贴蒙版'
function checkBottom(list: Layers) {
  if (list[0]?.clipped) throw new Error(missingBase)
}

function checkParent(layers: Layers, parent: Parent, moving: Layers) {
  const seen = new Set(moving.map((l) => l.id))
  while (parent) {
    if (seen.has(parent)) throw new Error('不能把图层组拖入自身或它的子组')
    const group = layers.find((l) => l.id === parent)
    if (group?.kind !== 'group' || locked(group)) throw new Error('图层组已锁定或不存在')
    seen.add(parent)
    parent = group.parent_id
  }
}

// Allocate integer slots bottom to top. Reserve locked slots first, reuse
// existing gaps and only write siblings whose placement actually changes.
function arrange(list: Layers, parent: Parent, inserted: Layers): LayerPlacement[] {
  checkBottom(list)
  const fresh = new Set(inserted.map((l) => l.id))
  const cap: number[] = []
  let limit = Number.MAX_SAFE_INTEGER
  for (let i = list.length - 1; i >= 0; --i) {
    const l = list[i]!
    if (locked(l) && !fresh.has(l.id)) limit = l.order
    cap[i] = limit--
  }
  const changes: LayerPlacement[] = []
  let next = 0
  for (let i = 0; i < list.length; ++i) {
    const l = list[i]!
    const order = Math.max(next, Math.min(cap[i]!, fresh.has(l.id) ? next : l.order))
    if (order !== l.order || l.parent_id !== parent || fresh.has(l.id)) {
      if (locked(l)) throw new Error('图层位置已锁定')
      changes.push({ id: l.id, parent_id: parent, order })
    }
    next = order + 1
  }
  return changes
}

function selectedSiblings(layers: Layers, ids: readonly string[]) {
  const chosen = layers.filter((l) => ids.includes(l.id)).sort((a, b) => a.order - b.order)
  if (
    !chosen.length ||
    chosen.length !== ids.length ||
    chosen.some((l) => l.parent_id !== chosen[0]!.parent_id)
  )
    throw new Error('请选择同一组内的图层')
  if (chosen.some(locked)) throw new Error('图层位置已锁定')
  checkParent(layers, chosen[0]!.parent_id, [])
  return chosen
}

export function planDrop(layers: Layers, ids: readonly string[], drop: LayerDrop): LayerPlacement[] {
  const target = layers.find((l) => l.id === drop.id)
  if (!target || ids.includes(target.id)) return []
  const moving = selectedSiblings(layers, ids)
  const source = moving[0]!.parent_id
  const parent = drop.position === 'inside' ? target.id : target.parent_id
  checkParent(layers, parent, moving)
  const remaining = layers.filter((l) => !ids.includes(l.id))
  if (source !== parent) checkBottom(siblings(remaining, source))
  const list = siblings(remaining, parent)
  const index =
    drop.position === 'inside' ? list.length : list.indexOf(target) + Number(drop.position === 'above')
  list.splice(index, 0, ...moving)
  const original = siblings(layers, parent)
  if (source === parent && list.every((l, i) => l === original[i])) return []
  return arrange(list, parent, moving).filter((p) => {
    const old = layers.find((l) => l.id === p.id)!
    return old.order !== p.order || old.parent_id !== p.parent_id
  })
}

export function stepDrop(
  layers: Layers,
  ids: readonly string[],
  direction: LayerDirection,
): LayerDrop | null {
  const moving = selectedSiblings(layers, ids)
  const up = direction === 'up' || direction === 'top'
  const list = siblings(layers, moving[0]!.parent_id).filter((l) => !ids.includes(l.id))
  const target =
    direction === 'top'
      ? list.at(-1)
      : direction === 'bottom'
        ? list[0]
        : up
          ? list.find((l) => l.order > moving.at(-1)!.order)
          : list.reverse().find((l) => l.order < moving[0]!.order)
  return target ? { id: target.id, position: up ? 'above' : 'below' } : null
}

export function insertLayer(
  layers: Layers,
  active: ImageLayer | null,
  layer: ImageLayer,
  duplicate = false,
): ImageOperation {
  const inside = active?.kind === 'group' && !layer.clipped && !duplicate
  const parent = inside ? active.id : (active?.parent_id ?? null)
  checkParent(layers, parent, [])
  const list = siblings(layers, parent)
  const index = inside || !active ? list.length : list.findIndex((l) => l.id === active.id) + 1
  list.splice(index, 0, layer)
  const positions = arrange(list, parent, [layer])
  const at = positions.find((p) => p.id === layer.id)!
  const placements = positions.filter((p) => p !== at)
  const shifts = placements.length ? { placements } : {}
  if (duplicate && active)
    return { op: 'duplicate_layers', layers: [{ ...at, source_id: active.id }], ...shifts }
  return { op: 'add_layers', layers: [{ ...layer, ...at }], ...shifts }
}

export function groupLayers(layers: Layers, ids: readonly string[], group: ImageLayer): ImageOperation {
  const moving = selectedSiblings(layers, ids)
  const top = moving.at(-1)!
  const list = siblings(layers, top.parent_id)
  for (const [i, layer] of list.entries()) {
    if (layer.clipped && ids.includes(layer.id) !== ids.includes(list[i - 1]!.id))
      throw new Error('编组时请选择完整的剪贴关系')
  }
  checkBottom(moving)
  const placements = moving.map((l, order) => ({ id: l.id, parent_id: group.id, order }))
  return { op: 'add_layers', layers: [{ ...group, parent_id: top.parent_id, order: top.order }], placements }
}

export function ungroupLayers(layers: Layers, selected: ImageLayer): ImageOperation {
  const group = layers.find((l) => l.id === selected.id)
  if (group?.kind !== 'group' || locked(group)) throw new Error('请先选中未锁定的图层组')
  if (group.mask || group.clipped || neighbor(layers, group, true)?.clipped)
    throw new Error('请先移除组蒙版或释放剪贴关系')
  checkParent(layers, group.parent_id, [])
  const list = siblings(layers, group.parent_id)
  const children = siblings(layers, group.id)
  list.splice(list.indexOf(group), 1, ...children)
  return { op: 'remove_layers', ids: [group.id], placements: arrange(list, group.parent_id, children) }
}
