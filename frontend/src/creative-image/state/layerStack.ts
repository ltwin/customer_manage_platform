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

export function canClip(layers: Layers, layer: ImageLayer): boolean {
  return clipToggleError(layers, layer) === null
}

export function clipToggleError(layers: Layers, layer: ImageLayer): string | null {
  if (layer.locked_all) return '请先解除图层锁定'
  // Called for each row. Find the nearest base and the upper clip chain
  // without sorting or constructing a candidate tree for each button.
  let base: ImageLayer | undefined
  let nextBase = Infinity, nextClipped = Infinity, nextAdjustment = Infinity
  for (const other of layers) {
    if (other.parent_id !== layer.parent_id) continue
    if (other.order < layer.order && !other.clipped && (!base || other.order > base.order)) base = other
    if (other.order <= layer.order) continue
    if (!other.clipped) nextBase = Math.min(nextBase, other.order)
    else {
      nextClipped = Math.min(nextClipped, other.order)
      if (other.kind === 'adjustment') nextAdjustment = Math.min(nextAdjustment, other.order)
    }
  }
  if (nextAdjustment < nextBase) return '这会改变上方调整图层的剪贴基底，请先释放它的剪贴蒙版'
  if (layer.clipped) {
    return layer.kind === 'adjustment' && nextClipped < nextBase
      ? '调整图层不能作为剪贴基底，请先释放上方的剪贴蒙版' : null
  }
  if (!base) return '下方没有可用的同组基底'
  return base.kind === 'adjustment' ? '调整图层不能作为剪贴基底' : null
}

const locked = (layer: ImageLayer) => layer.locked_all || layer.locked_position
const missingBase = '剪贴基底须为同组像素层或组，请先释放剪贴蒙版'
function checkBottom(list: Layers) {
  let base: ImageLayer | undefined
  for (const layer of list) {
    if (!layer.clipped) base = layer
    else if (!base || base.kind === 'adjustment') throw new Error(missingBase)
  }
}

function clipBases(layers: Layers): Map<string, string> {
  const bases = new Map<Parent, ImageLayer>()
  const result = new Map<string, string>()
  for (const layer of [...layers].sort((a, b) => a.order - b.order)) {
    if (!layer.clipped) {
      bases.set(layer.parent_id, layer)
      continue
    }
    const base = bases.get(layer.parent_id)
    if (!base || base.kind === 'adjustment') throw new Error(missingBase)
    if (layer.kind === 'adjustment') result.set(layer.id, base.id)
  }
  return result
}

export function assertClipBases(before: Layers, after: Layers): void {
  const original = clipBases(before)
  for (const [id, base] of clipBases(after)) {
    if (original.has(id) && original.get(id) !== base)
      throw new Error('调整图层的剪贴基底将改变，请先释放剪贴蒙版')
  }
}

type MergePlan =
  | { error: string }
  | { error: null; render: ImageLayer[]; ids: string[]; parent: Parent; order: number; top: ImageLayer }

// null = Merge Visible. A single selection means Merge Down (or Merge Group).
// Keep the render tree separate from the removal list: a group containing a
// hidden child still supplies its mask and blend mode, but must survive.
export function planLayerMerge(layers: Layers, selection: readonly string[] | null): MergePlan {
  const byID = new Map(layers.map(l => [l.id, l]))
  const children = new Map<Parent, ImageLayer[]>()
  const bases = new Map<Parent, ImageLayer>()
  const clips = new Map<ImageLayer, ImageLayer>()
  for (const l of [...layers].sort((a,b) => a.order - b.order)) {
    const list = children.get(l.parent_id) ?? []
    list.push(l)
    children.set(l.parent_id, list)
    const base = bases.get(l.parent_id)
    if (!l.clipped) bases.set(l.parent_id, l)
    else if (base) clips.set(l, base)
  }
  const shown = (l: ImageLayer) => l.visible && (!l.clipped || !!clips.get(l)?.visible)
  const insufficient = { error: '请至少选择两个可见图层，底层须为像素图层' }
  const wanted = selection && new Set(selection)
  let parent: Parent = null
  if (selection && wanted) {
    if (!selection.length || selection.some(id => !byID.has(id))) return insufficient
    const active = byID.get(selection[0]!)!
    if (selection.length === 1 && active.kind !== 'group') {
      const list = children.get(active.parent_id)!
      const below = list[list.indexOf(active) - 1]
      if (!shown(active) || !below || !shown(below)) return { error: '向下合并需要相邻的两个可见图层' }
      if (below.kind !== 'pixel') return { error: '向下合并的目标须为像素图层' }
      wanted.add(below.id)
    }
    const selected = layers.filter(l => wanted.has(l.id) && shown(l))
    parent = selected[0]?.parent_id ?? null
    if (selected.some(l => l.parent_id !== parent)) return { error: '请选择同组图层，或使用合并可见图层' }
    for (let group = parent; group;) {
      const node = byID.get(group)
      if (!node || !shown(node)) return insufficient
      if (node.locked_all) return { error: '请先解除图层组锁定' }
      group = node.parent_id
    }
  }

  const render: ImageLayer[] = []
  const remove = new Set<string>()
  function include(l: ImageLayer): boolean {
    if (!shown(l)) return false
    if (l.kind === 'group') {
      const start = render.length
      render.push(l)
      let complete = true
      for (const child of children.get(l.id) ?? []) if (!include(child)) complete = false
      if (render.length === start + 1) render.pop()
      if (!complete || render.length === start) return false
    } else render.push(l)
    remove.add(l.id)
    return true
  }
  const list = children.get(parent) ?? []
  for (const l of list) if (!wanted || wanted.has(l.id)) include(l)
  const inputs = render.filter(l => l.kind !== 'group')
  if (inputs.length < 2) return insufficient
  if (inputs[0]!.kind !== 'pixel') return { error: '合并范围最下方的可见图层须为像素图层' }
  if (render.some(l => locked(l) || l.locked_pixels || l.locked_transparency))
    return { error: '请先解除图层锁定' }
  const included = new Set(render)
  for (const [clip, base] of clips) {
    if ((included.has(clip) && !included.has(base)) || (remove.has(base.id) && !remove.has(clip.id)))
      return { error: '请选择完整的剪贴关系，或先释放剪贴蒙版' }
  }
  const roots = list.filter(l => included.has(l))
  const order = roots.find(l => remove.has(l.id))?.order ?? list.at(-1)!.order + 1
  return { error: null, render, ids: [...remove], parent, order, top: roots.at(-1)! }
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
  const placements = arrange(list, parent, moving).filter((p) => {
    const old = layers.find((l) => l.id === p.id)!
    return old.order !== p.order || old.parent_id !== p.parent_id
  })
  const byId = new Map(placements.map((p) => [p.id, p]))
  assertClipBases(layers, layers.map((l) => ({ ...l, ...byId.get(l.id) })))
  return placements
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
  let index = inside || !active ? list.length : list.findIndex((l) => l.id === active.id) + 1
  // Start a new adjustment above the whole stack. An ordinary insertion
  // must not silently become the base of an existing clipped adjustment either.
  if (!layer.clipped) {
    let top = index
    while (list[top]?.clipped) top++
    if (layer.kind === 'adjustment' || list.slice(index, top).some((l) => l.kind === 'adjustment')) index = top
  }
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
