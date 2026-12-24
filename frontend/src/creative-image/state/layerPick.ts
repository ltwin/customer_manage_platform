import type { ImageLayer } from '../api.ts'
import type { Point } from './boxGestures.ts'
import { layerTransform, placementRect, type Size } from './placement.ts'

export type LayerMove = {
  layer?: ImageLayer
  delta: Point
  released: boolean
}

// A click may include small hand movements. Keep the threshold in CSS pixels
// so a tiny wobble at 5% zoom does not become a large document edit.
export function moveDelta(dx: number, dy: number, zoom: number): Point {
  if (Math.hypot(dx, dy) < 3) return { x: 0, y: 0 }
  return { x: Math.round(dx / zoom), y: Math.round(dy / zoom) }
}

export function layerPath(layer: ImageLayer, byID: ReadonlyMap<string, ImageLayer>): ImageLayer[] {
  const path = [layer]
  let parent = layer.parent_id
  while (parent && path.length < byID.size) {
    const group = byID.get(parent)
    if (!group) break
    path.push(group)
    parent = group.parent_id
  }
  return path
}

// Replace complete faces first, then isolate the selected subtrees.
// Never detach a changed child from an already selected group.
export function trialOnMatte(layers: ImageLayer[], targets: ReadonlySet<string>): ImageLayer[] {
  const byID = new Map(layers.map(l => [l.id, l]))
  return layers.flatMap((layer): ImageLayer[] => {
    if (layerPath(layer, byID).slice(1).some(p => targets.has(p.id))) return [layer]
    if (!targets.has(layer.id)) return []
    return [{ ...layer, parent_id: null, visible: true, clipped: false, blend_mode: 'normal' }]
  })
}

export function movableLayer(layer: ImageLayer, layers: readonly ImageLayer[]): boolean {
  return layer.kind === 'pixel' && layerPath(layer, new Map(layers.map((l) => [l.id, l])))
    .every((l) => !l.locked_all && !l.locked_position)
}

// Clip the rotated layer outline to the document, including layers that still
// have pixels outside a non-destructive crop. Never draw into the GPU canvas.
function clip(points: Point[], axis: 'x' | 'y', edge: number, minimum: boolean): Point[] {
  const result: Point[] = []
  let a = points[points.length - 1]
  for (const b of points) {
    const insideA = minimum ? a[axis] >= edge : a[axis] <= edge
    const insideB = minimum ? b[axis] >= edge : b[axis] <= edge
    if (insideA !== insideB) {
      const t = (edge - a[axis]) / (b[axis] - a[axis])
      result.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) })
    }
    if (insideB) result.push(b)
    a = b
  }
  return result
}

export function selectionOutlines(
  layers: readonly ImageLayer[], ids: readonly string[], canvas: Size,
  move: { layerID: string; dx: number; dy: number } | null,
) {
  const selected = new Set(ids)
  const byID = new Map(layers.map((layer) => [layer.id, layer]))
  const outlines: { id: string; points: Point[] }[] = []
  for (const layer of layers) {
    if (layer.kind !== 'pixel' || !layer.manifest_root_id) continue
    const path = layerPath(layer, byID)
    if (!path.some((l) => selected.has(l.id)) || path.some((l) => !l.visible || l.opacity <= 0)) continue
    const dx = move?.layerID === layer.id ? move.dx : 0
    const dy = move?.layerID === layer.id ? move.dy : 0
    const b = layer.pixel_bounds
    const left = layer.offset_x + dx + b.x
    const top = layer.offset_y + dy + b.y
    if (!b.width || !b.height || left >= canvas.width || top >= canvas.height ||
        left + b.width <= 0 || top + b.height <= 0) continue
    const t = layerTransform(layer)
    const rect = placementRect(layer.transform_source?.pixel_bounds ?? b, t)
    const cos = Math.cos(t.rotationRad)
    const sin = Math.sin(t.rotationRad)
    const w = rect.width / 2
    const h = rect.height / 2
    let points = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({
      x: rect.x + w + dx + x * cos - y * sin,
      y: rect.y + h + dy + x * sin + y * cos,
    }))
    points = clip(clip(points, 'x', 0, true), 'x', canvas.width, false)
    points = clip(clip(points, 'y', 0, true), 'y', canvas.height, false)
    if (points.length >= 3) outlines.push({ id: layer.id, points })
  }
  return outlines
}
