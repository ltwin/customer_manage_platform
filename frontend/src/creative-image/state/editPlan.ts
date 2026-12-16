import type { ImageLayer, ImageMask, ImageState } from '../api.ts'
import { blendModeMeta, LAYER_COLOR_TAGS } from '../engine/blendModes.ts'
import { isAdjustment } from './adjustment.ts'
import {
  applyImageOps, assertImageCapacity, touchedUnitsForOps, writtenUnitsForOps,
  type ImageOperation, type LayerPatch,
} from './apply.ts'
import {
  clipToggleError, groupLayers, insertLayer, planDrop, siblings, stepDrop, ungroupLayers,
  type LayerDirection, type LayerDrop,
} from './layerStack.ts'
import { layerPath } from './layerPick.ts'

// 编辑器内部输入。新层与分块引用来自可信宿主，不能直接拿工具的 JSON 当成此类型。
export type LayerEdit =
  | { op: 'add_layers'; layer: ImageLayer; anchor: string | null }
  | { op: 'update_layers'; layers: LayerPatch[] }
  | { op: 'translate'; ids: readonly string[]; dx: number; dy: number }
  | { op: 'duplicate_layers'; id: string }
  | { op: 'remove_layers'; ids: readonly string[] }
  | { op: 'reparent_layers'; ids: readonly string[]; destination: LayerDirection | LayerDrop }
  | { op: 'group'; ids: readonly string[]; group: ImageLayer }
  | { op: 'ungroup'; id: string }
  | { op: 'mask'; id: string; mask: ImageMask | null }

type Layers = readonly ImageLayer[]

export function requireLayer(layers: Layers, id: string) {
  const layer = layers.find(l => l.id === id)
  if (!layer) throw new Error('目标图层已变化，请重新选择')
  return layer
}

function unique(ids: readonly string[]) {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('目标图层为空或重复')
}

function subtree(layers: Layers, ids: readonly string[]) {
  unique(ids)
  const children = new Map<string, string[]>()
  for (const l of layers) {
    if (!l.parent_id) continue
    const list = children.get(l.parent_id) ?? []
    list.push(l.id)
    children.set(l.parent_id, list)
  }
  const selected = new Set(ids)
  for (const id of selected) {
    for (const child of children.get(id) ?? []) selected.add(child)
  }
  return selected
}

function checkRemoval(layers: Layers, removed: Set<string>) {
  const removedBase = new Set<string | null>()
  for (const l of [...layers].sort((a, b) => a.order - b.order)) {
    if (!l.clipped) {
      if (removed.has(l.id)) removedBase.add(l.parent_id)
      else removedBase.delete(l.parent_id)
    } else if (!removed.has(l.id) && removedBase.has(l.parent_id)) {
      throw new Error('请先释放上方的剪贴蒙版')
    }
  }
}

function validAmount(v: unknown, max = 1) {
  return typeof v === 'number' && v >= 0 && v <= max
}

function validMask(patch: object, create = false) {
  const fields = Object.entries(patch)
  return fields.length > 0 && fields.every(([key, v]) => {
    if (key === 'enabled') return typeof v === 'boolean'
    if (key === 'density') return validAmount(v)
    if (key === 'feather') return validAmount(v, 250)
    return create && key === 'default_fill' && (v === 'white' || v === 'black')
  }) && (!create || fields.length === 4)
}

function checkPatch(layers: Layers, layer: ImageLayer, patch: LayerPatch) {
  const changes = Object.entries(patch).filter(([key]) => key !== 'id')
  if (!changes.length) throw new Error('没有指定图层属性')
  for (const [key, value] of changes) {
    switch (key) {
      case 'adjustment':
        if (layer.kind === 'adjustment' && isAdjustment(value) && layer.adjustment?.type === value.type) continue
        break
      case 'name':
        if (typeof value === 'string' && value.trim() && [...value].length <= 200) continue
        break
      case 'color_tag':
        if (LAYER_COLOR_TAGS.some(t => t.id === value)) continue
        break
      case 'blend_mode':
        if ((layer.kind === 'group' && value === 'pass_through') || (typeof value === 'string' && blendModeMeta(value))) continue
        break
      case 'opacity':
      case 'fill_opacity':
        if (validAmount(value)) continue
        break
      case 'visible':
      case 'locked_all':
      case 'locked_position':
        if (typeof value === 'boolean') continue
        break
      case 'locked_transparency':
      case 'locked_pixels':
        if (layer.kind === 'pixel' && typeof value === 'boolean') continue
        break
      case 'clipped': {
        if (typeof value !== 'boolean') break
        const error = value !== !!layer.clipped && clipToggleError(layers, layer)
        if (error) throw new Error(error)
        continue
      }
      case 'mask_properties':
        if (layer.mask && value && typeof value === 'object' && validMask(value)) continue
        break
      case 'offset_x':
      case 'offset_y':
        if ((layer.kind === 'pixel' || layer.mask) && !layer.locked_position && typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 100000) continue
        break
    }
    throw new Error('图层属性或目标无效')
  }
}

// 只构造命令。人工编辑交由现有会话投影，避免在每次调参或移动时克隆两次图层树。
export function layerCommand(
  layers: Layers, edit: Exclude<LayerEdit, { op: 'translate' | 'reparent_layers' }>, newID: () => string,
): ImageOperation
export function layerCommand(layers: Layers, edit: LayerEdit, newID: () => string): ImageOperation | null
export function layerCommand(layers: Layers, edit: LayerEdit, newID: () => string): ImageOperation | null {
  const index = new Map(layers.map(l => [l.id, l]))
  const writable = (id: string, moving = false, unlock = false) => {
    const layer = requireLayer(layers, id)
    for (const l of layerPath(layer, index)) {
      if (l.locked_all && !(unlock && l === layer)) throw new Error('请先解除图层或所在组的全部锁定')
      if (moving && l.locked_position) throw new Error('图层或所在组的位置已锁定')
    }
    return layer
  }
  const checkNew = (l: ImageLayer) => {
    if (l.kind !== 'adjustment' && l.kind !== 'group' && l.kind !== 'pixel') throw new Error('未知的图层类型')
    checkPatch(layers, l, {
      id: l.id, name: l.name, opacity: l.opacity, fill_opacity: l.fill_opacity, color_tag: l.color_tag,
      blend_mode: l.blend_mode, visible: l.visible, locked_position: l.locked_position, locked_all: l.locked_all,
    })
    if (l.mask) {
      const { enabled, density, feather, default_fill } = l.mask
      if (!validMask({ enabled, density, feather, default_fill }, true)) throw new Error('蒙版参数无效')
    }
    if (!l.id || index.has(l.id)) throw new Error('新图层标识重复或为空')
    if (l.kind === 'adjustment' ? !isAdjustment(l.adjustment) : !!l.adjustment)
      throw new Error('调整图层参数无效')
  }
  switch (edit.op) {
    case 'add_layers': {
      checkNew(edit.layer)
      const anchor = edit.anchor === null ? null : requireLayer(layers, edit.anchor)
      return insertLayer(layers, anchor, edit.layer)
    }
    case 'update_layers':
      unique(edit.layers.map(l => l.id))
      for (const patch of edit.layers) {
        const unlock = patch.locked_all === false && Object.keys(patch).length === 2
        const layer = writable(patch.id, patch.offset_x !== undefined || patch.offset_y !== undefined, unlock)
        checkPatch(layers, layer, patch)
      }
      return { op: 'update_layers', layers: structuredClone(edit.layers) }
    case 'translate': {
      if (!Number.isSafeInteger(edit.dx) || !Number.isSafeInteger(edit.dy)) throw new Error('图层位移须为整数')
      const changes: LayerPatch[] = []
      for (const id of subtree(layers, edit.ids)) {
        const layer = writable(id, true)
        if (layer.kind === 'pixel' || layer.mask) {
          const patch = { id, offset_x: layer.offset_x + edit.dx, offset_y: layer.offset_y + edit.dy }
          checkPatch(layers, layer, patch)
          changes.push(patch)
        }
      }
      if (!changes.length) throw new Error('所选图层没有可移动的内容')
      return edit.dx || edit.dy ? { op: 'update_layers', layers: changes } : null
    }
    case 'duplicate_layers': {
      const source = writable(edit.id)
      const fresh = new Set(index.keys())
      const allocate = () => {
        const id = newID()
        if (!id || fresh.has(id)) throw new Error('新图层标识重复或为空')
        fresh.add(id)
        return id
      }
      const op = insertLayer(layers, source, { ...source, id: allocate(), locked_position: false }, true)
      if (op.op !== 'duplicate_layers') throw new Error('无法复制图层')
      for (const spec of op.layers) {
        writable(spec.source_id)
        for (const child of siblings(layers, spec.source_id)) {
          op.layers.push({ source_id: child.id, id: allocate(), parent_id: spec.id, order: child.order })
        }
      }
      return op
    }
    case 'remove_layers': {
      const removed = subtree(layers, edit.ids)
      for (const id of removed) writable(id)
      checkRemoval(layers, removed)
      return { op: 'remove_layers', ids: [...removed] }
    }
    case 'reparent_layers': {
      unique(edit.ids)
      for (const id of edit.ids) writable(id, true)
      const drop = typeof edit.destination === 'string' ? stepDrop(layers, edit.ids, edit.destination) : edit.destination
      if (!drop) return null
      requireLayer(layers, drop.id)
      const placements = planDrop(layers, edit.ids, drop)
      return placements.length ? { op: 'reparent_layers', layers: placements } : null
    }
    case 'group':
      checkNew(edit.group)
      if (edit.group.kind !== 'group') throw new Error('目标不是图层组')
      return groupLayers(layers, edit.ids, edit.group)
    case 'ungroup':
      return ungroupLayers(layers, writable(edit.id, true))
    case 'mask': {
      const target = writable(edit.id)
      if (!!target.mask === !!edit.mask || (edit.mask && !validMask(edit.mask, true)))
        throw new Error('蒙版状态已改变或参数无效')
      return { op: 'set_layer_mask', id: edit.id, mask: edit.mask && { ...edit.mask } }
    }
  }
}

function units(layer: ImageLayer) {
  const key = 'layer:' + layer.id
  return [key, ...(layer.kind === 'pixel' ? [key + ':pixels'] : []), ...(layer.mask ? [key + ':mask'] : [])]
}

// 依赖包含读取的源面和祖先，撤销只归属实际写入。新单元尚无 expected 版本。
export function planLayerEdit(state: ImageState, edit: LayerEdit, newID: () => string) {
  const op = layerCommand(state.layers, edit, newID)
  const ops = op ? [op] : []
  const after = applyImageOps(state, ops)
  assertImageCapacity(after)
  const reads = new Set(touchedUnitsForOps(state, ops))
  const writes = new Set(writtenUnitsForOps(state, ops))
  const index = new Map(state.layers.map(l => [l.id, l]))
  if (!op) return { ops, after, reads: [], writes: [] }

  const ids = new Set<string>()
  if (op.op === 'duplicate_layers') {
    for (const { source_id } of op.layers) {
      for (const key of units(index.get(source_id)!)) reads.add(key)
      ids.add(source_id)
    }
  }
  if (op.op === 'update_layers' || op.op === 'reparent_layers') for (const l of op.layers) ids.add(l.id)
  if (op.op === 'set_layer_mask') ids.add(op.id)
  if (op.op === 'remove_layers') for (const id of op.ids) ids.add(id)
  if (edit.op === 'add_layers' && edit.anchor) ids.add(edit.anchor)
  if (edit.op === 'reparent_layers' && typeof edit.destination !== 'string') ids.add(edit.destination.id)
  if (edit.op === 'translate') for (const id of edit.ids) ids.add(id)
  if ('placements' in op) for (const placement of op.placements ?? []) ids.add(placement.id)
  for (const id of ids) {
    const l = index.get(id)
    if (l) for (const node of layerPath(l, index)) reads.add('layer:' + node.id)
  }
  for (const layer of after.layers) {
    const old = index.get(layer.id)
    if (!old) for (const key of units(layer)) writes.add(key)
    else if (layer.mask && !old.mask) writes.add('layer:' + layer.id + ':mask')
  }
  // 父级变化会改变有效锁，即使原先位于顶层也要保护此读取。
  if (ids.size) reads.add('layers')
  return { ops, after, reads: [...reads].sort(), writes: [...writes].sort() }
}
