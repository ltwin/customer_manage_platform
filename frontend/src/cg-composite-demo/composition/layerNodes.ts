import type { ImageLayer } from '../../creative-image/api.ts'
import type { ImageOperation } from '../../creative-image/state/apply.ts'
import { insertLayer, siblings } from '../../creative-image/state/layerStack.ts'
import type { VfxLayerCarrier } from '../vfxTypes.ts'

export type Registry = Record<string, VfxLayerCarrier>
export type EditAction = 'paint' | 'clip' | 'copy' | 'rasterize'
export type EditPrompt = 'paint' | 'pixels' | 'rasterize' | 'reissue'
export const editLabels = {
  paint: '在上方新建绘画层',
  clip: '新建剪贴绘画层',
  copy: '复制并栅格化',
  rasterize: '原地栅格化',
  reissue: '重新渲染到新图层',
}

export function lockedInStack(l: ImageLayer, byId: Map<string, ImageLayer>) {
  if (l.locked_all || l.locked_pixels || l.locked_transparency) return true
  const seen = new Set<string>()
  let group = l.parent_id
  while (group && !seen.has(group)) {
    seen.add(group)
    const parent = byId.get(group)
    if (parent?.locked_all) return true
    group = parent?.parent_id ?? null
  }
  return false
}

// Native layer kind describes storage. Only a renderPass has a live source
// edge. Origin on a raster is deliberately absent from all dependency walks.
export function contentType(layer: ImageLayer) {
  return layer.kind === 'pixel' ? (layer.demo_node?.type ?? 'raster') : layer.kind
}

// A no-pixel-change check belongs only to the checked layer/version. A
// duplicate may still be frozen or hidden while sharing the same bitmap.
export function verifiedSource(id: string, source: string) {
  return 'verified:' + id + ':' + source
}

export function activeCarriers(layers: readonly ImageLayer[], registry: Registry) {
  const byLayer: Registry = {}
  for (const layer of layers) {
    const ref = layer.demo_node
    if (ref?.type === 'raster') continue
    const meta = ref
      ? (registry[verifiedSource(layer.id, ref.source)] ?? registry[ref.source])
      : registry[layer.id]
    if (meta) byLayer[layer.id] = meta
  }
  return byLayer
}

export function canReissue(layer: ImageLayer, registry: Registry) {
  const node = layer.demo_node
  if (node?.type !== 'raster') return false
  const source = registry[node.origin]
  return (
    (source?.kind === 'composite' && !!source.receipt) ||
    source?.kind === '3d-prop' ||
    source?.kind === '3d-shadow'
  )
}

export function clippingTop(layers: readonly ImageLayer[], layer: ImageLayer) {
  const peers = siblings(layers, layer.parent_id)
  let top = peers.findIndex((l) => l.id === layer.id)
  while (peers[top + 1]?.clipped) top++
  return peers[top]!
}

// Keep the graph bounded to the actual document. Masks and sidecar passes are
// input slots, never extra rows in the visible stack. Raster origins are history.
export function describeContent(layer: ImageLayer, byId: Map<string, ImageLayer>, registry: Registry) {
  const node = layer.demo_node
  const renderer = node?.type === 'renderPass' && registry[node.source]
  return {
    node: contentType(layer),
    canPaint: contentType(layer) === 'raster' && !lockedInStack(layer, byId),
    ...(node?.type === 'renderPass' && {
      source: 'scene3D' as const,
      archived: !!node.archived,
      canRasterize: !lockedInStack(layer, byId),
      ...(renderer && renderer.kind === '3d-prop' && { aux_data: ['depth', 'normal'] }),
    }),
    ...(node?.type === 'raster' && {
      origin: 'renderPass' as const,
      canReissue: canReissue(layer, registry),
    }),
    ...(layer.mask && { mask: { node: 'mask' as const, enabled: layer.mask.enabled } }),
  }
}

export function planContentEdit(
  layers: readonly ImageLayer[],
  id: string,
  action: EditAction,
  newId: string,
) {
  const layer = layers.find((l) => l.id === id)
  const ref = layer?.demo_node
  if (!layer || ref?.type !== 'renderPass') throw Error('请选择 3D 渲染图层')
  if (lockedInStack(layer, new Map(layers.map((l) => [l.id, l])))) throw Error('请先解除图层或所在组的锁定')
  const raster = { type: 'raster' as const, origin: ref.source }
  const ops: ImageOperation[] = []
  if (action === 'rasterize') {
    ops.push({ op: 'update_layers', layers: [{ id, demo_node: raster }] })
    return { ops, id }
  }
  // Don't insert a new base in the middle of the artist's clipping stack.
  const anchor = clippingTop(layers, layer)
  const copy = action === 'copy'
  const clipped = action === 'clip'
  const next: ImageLayer = copy
    ? {
        ...layer,
        id: newId,
        name: layer.name + ' · 像素副本',
        demo_node: raster,
        locked_position: false,
      }
    : {
        id: newId,
        name: layer.name + ' · 手绘',
        kind: 'pixel',
        order: 0,
        parent_id: layer.parent_id,
        visible: true,
        blend_mode: 'normal',
        opacity: 1,
        fill_opacity: 1,
        color_tag: 'none',
        clipped,
        locked_position: false,
        locked_all: false,
        offset_x: 0,
        offset_y: 0,
        pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
      }
  // A hidden clipping base would also suppress all its dependents. Keep the
  // stack intact and let the artist reveal the copy in this case.
  const keepBase = copy && !layer.clipped && anchor !== layer
  if (copy && layer.visible) {
    if (keepBase) next.visible = false
    else ops.push({ op: 'update_layers', layers: [{ id, visible: false }] })
  }
  ops.push(insertLayer(layers, copy && layer.clipped ? layer : anchor, next))
  return { ops, id: newId, hidden: !next.visible }
}

// Keep the artist's 2D affine placement outside the regenerated render.
// The native sampled transform reads the new root using the same coordinates.
export function renderReplacement(
  layer: ImageLayer,
  manifest: string,
  size: { width: number; height: number },
): ImageOperation {
  const source = layer.transform_source
  if (source && (source.pixel_bounds.width !== size.width || source.pixel_bounds.height !== size.height))
    throw Error('渲染尺寸已改变，无法沿用自由变换。请重新分层。')
  return {
    op: 'set_layer_pixels',
    id: layer.id,
    manifest_root_id: manifest,
    pixel_bounds: source ? layer.pixel_bounds : { x: 0, y: 0, ...size },
    ...(source && { transform_source: { ...source, manifest_root_id: manifest } }),
  }
}
