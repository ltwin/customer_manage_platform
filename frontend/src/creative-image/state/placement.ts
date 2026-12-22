import type { Content } from '../../creative-canvas/editor/api.ts'
import type { ImageDocument, ImageLayer, ImageState } from '../api.ts'
import { transformedBoundingRect, type AffineTransform, type IntRect } from '../engine/geometry.ts'
import { nextOrderInParent, type ImageOperation } from './apply.ts'

export type Size = Pick<IntRect, 'width' | 'height'>

export type Placement = Size & {
  id: string
  title: string
  first: boolean
  canvas: Size
  layersRev: string
  canvasRev: string
} & (
  | { blob: Blob; url: string; revision?: string; remote?: undefined }
  | { remote: PlacementPreview; revision: string; blob?: undefined; url?: undefined }
)

export type PlacementPreview = Size & { revision: string; role: 'display' | 'thumbnail' }

// Only the original's oriented dimensions can define a placement or its canvas.
export function placementPreview(revision: string, content?: Content): PlacementPreview | undefined {
  if (content?.id !== revision) return
  const media = content.media
  const original = media?.find((item) => item.role === 'original')
  const role = media?.find((item) => item.role === 'display')?.role ??
    media?.find((item) => item.role === 'thumbnail')?.role
  if (!original?.width || !original.height || (role !== 'display' && role !== 'thumbnail')) return
  const size = { width: original.width, height: original.height }
  checkImageSize(size)
  return { ...size, revision, role }
}

// The v1 wire format requires a valid canvas even before the first placement.
// A rename does not count as editing the canvas. Never reset a cleared document.
export function awaitingFirstImage(doc: ImageDocument | null, state: ImageState | null): boolean {
  return Boolean(doc && state && !state.source_origin && !state.layers.length &&
    doc.unit_revs.layers === '1' && doc.unit_revs.canvas === '1' &&
    state.canvas.width === 1920 && state.canvas.height === 1080)
}

export function checkImageSize({ width, height }: Size) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
    width < 1 || height < 1 || width > 20000 || height > 20000 || width * height > 10240 ** 2) {
    throw new Error(`图片尺寸超出平台上限（${width}×${height}）`)
  }
}

export function droppedImage(files: ArrayLike<File>): File {
  if (files.length !== 1) throw new Error('请一次拖入一张 PNG、JPEG 或 WebP 图片')
  const file = files[0]!
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type) &&
      (file.type !== '' || !/\.(png|jpe?g|webp)$/i.test(file.name))) {
    throw new Error('请使用 PNG、JPEG 或 WebP 图片')
  }
  return file
}

export function placementTransform(image: Size, canvas: Size, drop?: { x: number; y: number }): AffineTransform {
  const scale = Math.min(1, canvas.width / image.width, canvas.height / image.height)
  return {
    // Keep the centre under the pointer, including in a panned/zoomed view.
    // On the pasteboard leave the image reachable at the nearest canvas edge.
    pivotX: drop ? Math.max(0, Math.min(canvas.width, drop.x)) : canvas.width / 2,
    pivotY: drop ? Math.max(0, Math.min(canvas.height, drop.y)) : canvas.height / 2,
    tx: 0, ty: 0, rotationRad: 0, scaleX: scale, scaleY: scale,
  }
}

export function placementRect(image: Size, transform: AffineTransform): IntRect {
  const width = Math.max(1, Math.round(image.width * transform.scaleX))
  const height = Math.max(1, Math.round(image.height * transform.scaleY))
  return {
    // Preserve the centre pixel across alternating odd and even sizes.
    x: Math.floor(transform.pivotX) + Math.round(transform.tx) - Math.floor(width / 2),
    y: Math.floor(transform.pivotY) + Math.round(transform.ty) - Math.floor(height / 2),
    width, height,
  }
}

export type TransformSource = NonNullable<ImageLayer['transform_source']>

export function layerTransform(layer: ImageLayer): AffineTransform {
  const { pixel_bounds: b, transform_source: source } = layer
  return {
    pivotX: layer.offset_x + b.x + b.width / 2, pivotY: layer.offset_y + b.y + b.height / 2,
    tx: 0, ty: 0, scaleX: source?.scale_x ?? 1, scaleY: source?.scale_y ?? 1,
    rotationRad: source?.rotation_rad ?? 0,
  }
}

export function originalSize(t: AffineTransform): AffineTransform {
  return { ...t, scaleX: 1, scaleY: 1, rotationRad: 0 }
}

// Draft coordinates describe the displayed centre. Always sample the original
// grid. Round the requested size once so odd edges fit without a transparent rim.
export function planTransform(src: IntRect, draft: AffineTransform) {
  const rect = placementRect(src, draft)
  const rotationRad = draft.rotationRad % (2 * Math.PI)
  const pivotX = src.x + src.width / 2
  const pivotY = src.y + src.height / 2
  const transform = {
    pivotX, pivotY, tx: rect.x + rect.width / 2 - pivotX, ty: rect.y + rect.height / 2 - pivotY,
    scaleX: rect.width / src.width, scaleY: rect.height / src.height, rotationRad,
  }
  const output = rotationRad ? transformedBoundingRect(src, transform) : rect
  const identity = rect.width === src.width && rect.height === src.height && !rotationRad
  return { transform, output, identity }
}

export function transformSource(root: string, bounds: IntRect, draft: AffineTransform): TransformSource {
  return { manifest_root_id: root, pixel_bounds: { ...bounds }, scale_x: draft.scaleX,
    scale_y: draft.scaleY, rotation_rad: draft.rotationRad % (2 * Math.PI) }
}

// The sampling grid stays frozen when the layer is moved or the canvas is cropped.
export function sampledSource(root: string, bounds: IntRect, draft: AffineTransform, originX: number, originY: number): TransformSource {
  const rect = placementRect(bounds, draft)
  return { ...transformSource(root, bounds, draft),
    sampling: { origin_x: originX, origin_y: originY, left: rect.x, top: rect.y } }
}

export function samplingPlan(source: TransformSource) {
  const grid = source.sampling!
  const b = source.pixel_bounds
  const w = Math.max(1, Math.round(b.width * source.scale_x))
  const h = Math.max(1, Math.round(b.height * source.scale_y))
  const plan = planTransform({ ...b, x: grid.origin_x + b.x, y: grid.origin_y + b.y }, {
    pivotX: grid.left + w / 2, pivotY: grid.top + h / 2, tx: 0, ty: 0,
    scaleX: source.scale_x, scaleY: source.scale_y, rotationRad: source.rotation_rad,
  })
  return { sourceRoot: source.manifest_root_id, offset_x: grid.origin_x, offset_y: grid.origin_y,
    transform: plan.transform, output: plan.output }
}

export function fitZoom(canvas: Size, viewport: Size): number {
  return Math.min(1, Math.max(1, viewport.width - 96) / canvas.width,
    Math.max(1, viewport.height - 96) / canvas.height)
}

export function placementOps(
  state: ImageState, draft: Pick<Placement, 'id' | 'first' | 'title'>, rect: IntRect, root: string, source?: TransformSource,
): ImageOperation[] {
  const { width, height } = rect
  const layer: ImageLayer = {
    id: draft.id, kind: 'pixel', name: Array.from(draft.title.trim()).slice(0, 200).join('') || '置入图片',
    parent_id: null, order: nextOrderInParent(state.layers, null), visible: true,
    blend_mode: 'normal', opacity: 1, fill_opacity: 1, color_tag: 'none',
    locked_position: false, locked_all: false, offset_x: rect.x, offset_y: rect.y,
    pixel_bounds: { x: 0, y: 0, width, height }, manifest_root_id: root,
    ...(source && { transform_source: source }),
  }
  const ops: ImageOperation[] = []
  if (draft.first && (state.canvas.width !== width || state.canvas.height !== height)) {
    ops.push({ op: 'resize_canvas', canvas: { ...state.canvas, width, height } })
  }
  ops.push({ op: 'add_layers', layers: [layer] })
  return ops
}
