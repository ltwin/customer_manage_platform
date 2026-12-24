import type { ImageLayer, ImageState, PaintSource } from '../api.ts'
import type { ImageOperation } from './apply.ts'
import { siblings } from './layerStack.ts'

export type RepaintOp = {
  op: 'repaint_layer'
  id: string
  face?: 'image' | 'mask'
  output_group_id?: string
  output_key?: string
  new_layer_id?: string
  params: Record<string, number>
  manifest_root_id: string
  pixel_bounds?: ImageLayer['pixel_bounds']
  // Local only. Used for the preview and the optimistic projection of copies.
  local_origin?: { x: number; y: number; default?: number }
}

export function copyAnchor(state: ImageState, ops: readonly ImageOperation[]) {
  const ids = new Set(ops.flatMap(o => o.op === 'repaint_layer' && o.new_layer_id ? [o.id] : []))
  if (!ids.size) return
  const layers = state.layers.filter(l => ids.has(l.id))
  const parent = layers[0]?.parent_id
  if (parent === undefined || layers.length !== ids.size || layers.some(l => l.parent_id !== parent))
    throw new Error('绘画组已变化，请重新选择图层')
  const peers = siblings(state.layers, parent)
  let anchor = peers.findLastIndex(l => ids.has(l.id))
  const count = new Set(ops.flatMap(o => o.op === 'repaint_layer' && o.new_layer_id ? [o.new_layer_id] : [])).size
  // Keep this placement in sync with insertPaintSlots. Only displace
  // contiguous peers, and never split a clipping chain at a locked peer.
  let crossedLock = false
  for (;;) {
    while (peers[anchor + 1]?.clipped) anchor++
    const order = peers[anchor]!.order + 1
    let end = anchor + 1, next = order + count
    while (end < peers.length && peers[end]!.order < next) {
      if (peers[end]!.locked_all || peers[end]!.locked_position) break
      next++
      end++
    }
    if (end === peers.length || peers[end]!.order >= next)
      return { order, shifted: peers.slice(anchor + 1, end), crossedLock }
    anchor = end
    crossedLock = true
  }
}

export function applyRepaint(next: ImageState, op: RepaintOp, order?: number) {
  const source = next.layers.find(l => l.id === op.id)
  if (!source) throw new Error('绘画图层已移除')
  let layer = source
  if (op.new_layer_id) {
    const origin = op.local_origin
    if (op.face === 'mask') {
      const copy = next.layers.find(l => l.id === op.new_layer_id)
      if (!copy) throw new Error('缺少新建蒙版的图层')
      layer = copy
      layer.mask = { default_fill: origin?.default === 0 ? 'black' : 'white', density: 1, enabled: true, feather: 0 }
    } else {
      const slot = order ?? copyAnchor(next, [op])!.order
      let occupied = slot
      for (const other of siblings(next.layers, source.parent_id)) {
        if (other.order < occupied) continue
        if (other.order !== occupied) break
        other.order++
        occupied++
      }
      layer = {
        id: op.new_layer_id, name: source.name, kind: 'pixel', parent_id: source.parent_id, order: slot,
        blend_mode: source.blend_mode, opacity: source.opacity, fill_opacity: 1, color_tag: 'none',
        visible: true, locked_position: false, locked_all: false, pixel_bounds: source.pixel_bounds,
        offset_x: origin?.x ?? source.offset_x, offset_y: origin?.y ?? source.offset_y,
      }
      next.layers.push(layer)
    }
  }
  const face = op.face === 'mask' ? layer.mask : layer
  if (!face) throw new Error('绘画蒙版已移除')
  if (face.paint_source) face.paint_source = { ...face.paint_source, params: { ...op.params }, clean: true }
  face.manifest_root_id = op.manifest_root_id || undefined
  if (op.face !== 'mask' && op.pixel_bounds) layer.pixel_bounds = { ...op.pixel_bounds }
}

export function repaintBlock(state: ImageState, source: PaintSource) {
  const layer = state.layers.find(l => l.id === source.layer_id)
  const mask = source.face === 'mask'
  const ref = mask ? layer?.mask?.paint_source : layer?.paint_source
  if (!ref || !layer) return '原图层或蒙版已移除'
  if (layer.locked_all || (!mask && (layer.locked_pixels || (layer.locked_transparency && !source.base.preserve_alpha)))) return layer.name + ' 已锁定'
  if (layer.transform_source || layer.offset_x !== source.base.x || layer.offset_y !== source.base.y)
    return layer.name + ' 的位置或变换已改变'
  if (state.canvas.width !== source.canvas.width || state.canvas.height !== source.canvas.height)
    return '画布尺寸已改变'
  if (!source.clean || !ref.clean) return layer.name + (mask ? ' 的蒙版已手修' : ' 的像素已手修')
  for (let parent = layer.parent_id; parent;) {
    const ancestor = state.layers.find(l => l.id === parent)
    if (!ancestor || ancestor.locked_all) return '所在图层组已锁定或移除'
    parent = ancestor.parent_id
  }
  return null
}

export function snapParameter(value: number, { min, max, step }: PaintSource['params_schema'][string]) {
  const n = Math.min(Math.round((Math.min(value, max) - min) / step), Math.floor((max - min) / step + 1e-9))
  return Math.min(max, Math.max(min, Number((min + n * step).toPrecision(15))))
}
