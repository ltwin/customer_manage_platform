import type { ImageDocument, ImageLayer, ImageState } from '../api.ts'
import type { AffineTransform, IntRect } from '../engine/geometry.ts'
import { nextOrderInParent, type ImageOperation } from './apply.ts'

export type Size = Pick<IntRect, 'width' | 'height'>

export type Placement = Size & {
  id: string
  title: string
  blob: Blob
  revision?: string
  url: string
  first: boolean
  canvas: Size
  layersRev: string
  canvasRev: string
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

export function placementTransform(image: Size, canvas: Size): AffineTransform {
  const scale = Math.min(1, canvas.width / image.width, canvas.height / image.height)
  return {
    pivotX: canvas.width / 2, pivotY: canvas.height / 2,
    tx: 0, ty: 0, rotationRad: 0, scaleX: scale, scaleY: scale,
  }
}

export function placementRect(image: Size, transform: AffineTransform): IntRect {
  const width = Math.max(1, Math.round(image.width * transform.scaleX))
  const height = Math.max(1, Math.round(image.height * transform.scaleY))
  return {
    x: Math.round(transform.pivotX + transform.tx - width / 2),
    y: Math.round(transform.pivotY + transform.ty - height / 2),
    width, height,
  }
}

export function fitZoom(canvas: Size, viewport: Size): number {
  return Math.min(1, Math.max(1, viewport.width - 96) / canvas.width,
    Math.max(1, viewport.height - 96) / canvas.height)
}

export function placementOps(
  state: ImageState, draft: Pick<Placement, 'id' | 'first' | 'title'>, rect: IntRect, root: string,
): ImageOperation[] {
  const { width, height } = rect
  const layer: ImageLayer = {
    id: draft.id, kind: 'pixel', name: Array.from(draft.title.trim()).slice(0, 200).join('') || '置入图片',
    parent_id: null, order: nextOrderInParent(state.layers, null), visible: true,
    blend_mode: 'normal', opacity: 1, fill_opacity: 1, color_tag: 'none',
    locked_position: false, locked_all: false, offset_x: rect.x, offset_y: rect.y,
    pixel_bounds: { x: 0, y: 0, width, height }, manifest_root_id: root,
  }
  const ops: ImageOperation[] = []
  if (draft.first && (state.canvas.width !== width || state.canvas.height !== height)) {
    ops.push({ op: 'resize_canvas', canvas: { ...state.canvas, width, height } })
  }
  ops.push({ op: 'add_layers', layers: [layer] })
  return ops
}
