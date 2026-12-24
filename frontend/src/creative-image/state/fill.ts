import type { ImageLayer, ImageState } from '../api.ts'
import type { BrushTool } from './brush.ts'
import type { ImageCompositor, TileColoring } from '../engine/compositor.ts'
import { intersectRect, unionRect, type IntRect } from '../engine/geometry.ts'
import type { ImageOperation } from './apply.ts'
import type { DecodedTileSlice } from './imageDecode.ts'
import { checkImageSize, samplingPlan } from './placement.ts'
import type { ImageSession } from './session.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { bucketByTile } from '../workers/bucket.ts'
import { EDGE, coverageAt, type Selection, type SelectPoint, type SelectSize } from './selection.ts'

export type FillSettings = {
  foreground: string
  background: string
  opacity: number
  tolerance: number
  contiguous: boolean
  kind: 'linear' | 'radial'
  reverse: boolean
  dither: boolean
  colors: { at: number; color: string }[]
  alphas: { at: number; opacity: number }[]
}
export const defaultFill: FillSettings = {
  foreground: '#000000',
  background: '#ffffff',
  opacity: 1,
  tolerance: 32,
  contiguous: true,
  kind: 'linear',
  reverse: false,
  dither: true,
  colors: [
    { at: 0, color: '#000000' },
    { at: 1, color: '#ffffff' },
  ],
  alphas: [
    { at: 0, opacity: 1 },
    { at: 1, opacity: 1 },
  ],
}
export type GradientLine = { start: SelectPoint; end: SelectPoint }
export type PaintRequest =
  | { copy: true }
  | { invert: true }
  | { color: string; opacity: number; seed?: SelectPoint }
  | { line: GradientLine }
export function paintBlockReason(
  layers: readonly ImageLayer[],
  layer: ImageLayer | null,
  mask: boolean,
  selection: Selection | null,
  copying = false,
) {
  if (!layer) return '请先选择图层'
  if (layer.locked_all) return '请先解除图层的全部锁定'
  if (selection?.max === 0) return '选区为空，取消选区后可编辑整个画布'
  if (copying && (mask || !selection)) return '请先在图像图层上建立选区'
  let parent = layer.parent_id
  for (let depth = 0; parent; depth++) {
    const group = layers.find(l => l.id === parent)
    if (!group || group.kind !== 'group' || depth >= layers.length) return '图层组已变化，请重新选择'
    if (group.locked_all) return '请先解除图层或所在组的全部锁定'
    parent = group.parent_id
  }
  if (mask) return layer.mask ? null : '图层蒙版已移除'
  if (layer.kind !== 'pixel') return '请先选中像素图层或组蒙版'
  return !copying && layer.locked_pixels ? '图像像素已锁定' : null
}

export function brushBlockReason(state: ImageState, layer: ImageLayer | null,
  mask: boolean, selection: Selection | null, tool: BrushTool) {
  const reason = paintBlockReason(state.layers, layer, mask, selection)
  if (reason || !layer) return reason
  if (!mask && tool === 'eraser' && layer.locked_transparency) return '擦除图像前请解除透明像素锁定'
  if (mask && !layer.mask?.enabled) return '请先启用图层蒙版'
  let current: ImageLayer | undefined = layer
  while (current) {
    if (!current.visible) return '请先显示图层和所在的组'
    const parent: string | null = current.parent_id
    current = parent ? state.layers.find(l => l.id === parent) : undefined
  }
  return null
}

export function gradientEnd(a: SelectPoint, b: SelectPoint, constrain: boolean) {
  if (!constrain) return b
  const dx = b.x - a.x,
    dy = b.y - a.y,
    d = Math.hypot(dx, dy)
  const unit = Math.PI / 12,
    angle = Math.round(Math.atan2(dy, dx) / unit) * unit
  return { x: a.x + Math.cos(angle) * d, y: a.y + Math.sin(angle) * d }
}

function* blocks(bounds: IntRect) {
  for (let y = 0; y < bounds.height; y += EDGE)
    for (let x = 0; x < bounds.width; x += EDGE) {
      yield {
        tx: x / EDGE,
        ty: y / EDGE,
        x: bounds.x + x,
        y: bounds.y + y,
        width: Math.min(EDGE, bounds.width - x),
        height: Math.min(EDGE, bounds.height - y),
      }
    }
}

export function visibleCoverage(
  selection: Selection | null,
  region: IntRect,
  canvas: SelectSize,
  bucket?: Map<number, Uint8Array>,
) {
  const clip = intersectRect(region, { ...canvas, x: 0, y: 0 })
  if (!clip) return
  const size = region.width * region.height
  if (!bucket && !selection && clip.width === region.width && clip.height === region.height)
    return new Uint8Array(size).fill(255)
  let data: Uint8Array | undefined
  // Iterate cells before rows: most tiles under a sparse selection have no
  // coverage at all, and must cost neither a pixel allocation nor a read.
  for (let y = clip.y; y < clip.y + clip.height; ) {
    const rows = Math.min(EDGE - (y & 511), clip.y + clip.height - y)
    for (let x = clip.x; x < clip.x + clip.width; ) {
      const left = x & 511,
        n = Math.min(EDGE - left, clip.x + clip.width - x)
      const index = (y >> 9) * 64 + (x >> 9)
      const tile = bucket
        ? (bucket.get(index) ?? 0)
        : (selection?.tiles.get(index) ?? selection?.background ?? 255)
      if (tile) {
        data ??= new Uint8Array(size)
        const stride = bucket ? Math.min(EDGE, canvas.width - (x - left)) : EDGE
        for (let row = 0; row < rows; row++) {
          const start = (y + row - region.y) * region.width + x - region.x
          if (typeof tile === 'number') data.fill(tile, start, start + n)
          else {
            const pos = ((y & 511) + row) * stride + left
            data.set(tile.subarray(pos, pos + n), start)
          }
        }
      }
      x += n
    }
    y += rows
  }
  return data?.some(Boolean) ? data : undefined
}

// A partial cell straddling the layer edge can still be entirely inside
// the existing pixel grid. Avoid moving its origin just to store empty space.
function coverageRect(block: IntRect, tile: Uint8Array, stride: number): IntRect | null {
  let left = block.width,
    top = block.height,
    right = -1,
    bottom = -1
  for (let y = 0; y < block.height; y++) {
    for (let x = 0; x < block.width; x++) {
      if (!tile[y * stride + x]) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = y
    }
  }
  return right < 0
    ? null
    : { x: block.x + left, y: block.y + top, width: right - left + 1, height: bottom - top + 1 }
}

// Read straight, unmasked pixels. Align each source independently rather than
// clipping it to the visible canvas, so a later crop can reveal stored pixels.
export async function paintFace(args: {
  session: Pick<ImageSession, 'pixelsForRead' | 'stagePatch' | 'stagePixels' | 'stageMask'>
  gpu: Pick<ImageCompositor, 'adoptImportedTile' | 'readRawTile' | 'renderDeferred' | 'colorTile'>
  pool: Pick<TileWorkerPool, 'bucket'>
  layers: readonly ImageLayer[]
  layer: ImageLayer
  mask: boolean
  canvas: SelectSize
  selection: Selection | null
  settings: FillSettings
  request: PaintRequest
  // Online strokes supply the same per-tile brush shader and a conservative
  // work rectangle. The selection is still applied once inside the shader.
  paintTile?: (tile: TileColoring, read: (region: IntRect) => Promise<Uint8Array>) => Promise<Uint8Array>
  footprint?: IntRect
  // Only a new copy after a canvas change crops its frozen base to the view.
  clipBase?: SelectSize
  onBlock?: (tile: number, tiles: number) => void
  yieldForDrawing?: () => Promise<void>
  signal: AbortSignal
}): Promise<ImageOperation | null> {
  const { session, gpu, pool, layer, mask, canvas, selection, settings, request, signal } = args
  signal.throwIfAborted()
  const copy = 'copy' in request
  const blocked = paintBlockReason(args.layers, layer, mask, selection, copy)
  if (blocked) throw new Error(blocked)
  const seed = 'seed' in request ? request.seed : undefined
  if (seed) {
    const x = Math.floor(seed.x),
      y = Math.floor(seed.y)
    if (!(x >= 0 && y >= 0 && x < canvas.width && y < canvas.height) || !coverageAt(selection, x, y))
      return null
  }
  const channels = mask ? 1 : 4
  const defaultValue = mask && layer.mask?.default_fill === 'white' ? 255 : 0
  const root = mask ? layer.mask?.manifest_root_id : layer.manifest_root_id
  const manifests = await session.pixelsForRead([layer], (id, t) => gpu.adoptImportedTile(id, t))
  signal.throwIfAborted()
  const manifest = root ? manifests.get(root) : undefined
  if (root && !manifest) throw new Error('编辑目标清单未就绪')
  const edge = manifest?.tile_edge ?? EDGE
  const local = mask ? manifest?.bounds : layer.pixel_bounds
  const src =
    local && local.width && local.height
      ? { ...local, x: local.x + layer.offset_x, y: local.y + layer.offset_y }
      : null
  const view = { x: 0, y: 0, width: canvas.width, height: canvas.height }
  const slots = new Map<string, string>()
  const plan = !mask && layer.transform_source?.sampling ? samplingPlan(layer.transform_source) : null
  if (manifest && !plan) for (const slot of manifest.tiles) slots.set([slot.tx, slot.ty].join(), slot.tile_id)
  // A bucket scan transfers its private cell buffers. Keep a few source
  // cells to reuse during painting. Bake transformed cells individually so
  // Esc or a new gradient position can interrupt a large rasterization.
  const recent = new Map<string, Uint8Array | undefined>()
  const sourcePixels = async (tx: number, ty: number) => {
    if (!manifest) return
    const key = [tx, ty].join()
    const id = plan ? key : slots.get(key)
    if (!id) return
    if (recent.has(id)) return recent.get(id)
    let pixels: Uint8Array | undefined
    if (plan) {
      const { output } = plan
      const region = {
        x: output.x + tx * edge,
        y: output.y + ty * edge,
        width: Math.min(edge, output.width - tx * edge),
        height: Math.min(edge, output.height - ty * edge),
      }
      pixels = (await gpu.renderDeferred({ ...plan, output: region }, manifest))[0]?.pixels
    } else pixels = (await gpu.readRawTile(id, signal)).pixels
    signal.throwIfAborted()
    if (seed || plan) {
      if (recent.size >= 4) recent.delete(recent.keys().next().value!)
      recent.set(id, pixels)
    }
    return pixels
  }
  const read = async (region: IntRect) => {
    const buf = new Uint8Array(region.width * region.height * channels)
    if (defaultValue) buf.fill(defaultValue)
    if (!src) return buf
    const rect = intersectRect(region, src)
    if (!rect) return buf
    for (let sy = src.y + Math.floor((rect.y - src.y) / edge) * edge; sy < rect.y + rect.height; sy += edge) {
      for (
        let sx = src.x + Math.floor((rect.x - src.x) / edge) * edge;
        sx < rect.x + rect.width;
        sx += edge
      ) {
        signal.throwIfAborted()
        const tile = await sourcePixels((sx - src.x) / edge, (sy - src.y) / edge)
        if (!tile) continue
        const w = Math.min(edge, src.width - (sx - src.x))
        const x = Math.max(sx, rect.x),
          n = (Math.min(sx + w, rect.x + rect.width) - x) * channels
        for (let y = Math.max(sy, rect.y); y < Math.min(rect.y + rect.height, sy + edge); y++) {
          const from = ((y - sy) * w + x - sx) * channels
          buf.set(tile.subarray(from, from + n), ((y - region.y) * region.width + x - region.x) * channels)
        }
      }
    }
    return buf
  }
  let bucket: Map<number, Uint8Array> | undefined
  if (seed) {
    bucket = await bucketByTile(
      {
        ...canvas,
        channels,
        defaultValue,
        selection,
        seed,
        tolerance: settings.tolerance,
        contiguous: settings.contiguous,
      },
      read,
      (task, abort) => pool.bucket(task, abort),
      signal,
    )
  }
  const gradient: TileColoring['gradient'] =
    'line' in request
      ? {
          ...request.line,
          kind: settings.kind,
          colors: settings.colors,
          alphas: settings.alphas,
          reverse: settings.reverse,
          dither: settings.dither,
        }
      : undefined
  const invert = 'invert' in request
  const lockAlpha = !mask && (invert || !!layer.locked_transparency)
  let paintBounds: IntRect | null = null
  for (const block of blocks(view)) {
    const k = block.ty * 64 + block.tx
    const tile = bucket ? bucket.get(k) : (selection?.tiles.get(k) ?? selection?.background ?? 255)
    if (!tile) continue
    const extendsGrid =
      src &&
      (block.x < src.x ||
        block.y < src.y ||
        block.x + block.width > src.x + src.width ||
        block.y + block.height > src.y + src.height)
    const region =
      extendsGrid && !copy && !lockAlpha && typeof tile !== 'number'
        ? coverageRect(block, tile, bucket ? block.width : EDGE)
        : { x: block.x, y: block.y, width: block.width, height: block.height }
    paintBounds = unionRect(paintBounds, args.footprint && region ? intersectRect(region, args.footprint) : region)
  }
  const cropped = args.clipBase && src ? intersectRect({ ...args.clipBase, x: 0, y: 0 }, src) : src
  const clipping = src && (cropped?.width !== src.width || cropped.height !== src.height)
  if ((!paintBounds && !clipping) || (!src && lockAlpha)) return null
  const bounds = copy
    ? src && paintBounds && intersectRect(src, paintBounds)
    : lockAlpha
      ? cropped
      : unionRect(cropped, paintBounds)
  if (!bounds) {
    if (!clipping) return null
    return mask
      ? { op: 'set_mask_pixels', id: layer.id, manifest_root_id: '' }
      : { op: 'set_layer_pixels', id: layer.id, manifest_root_id: '', pixel_bounds: { x: 0, y: 0, width: 0, height: 0 } }
  }
  checkImageSize(bounds)
  // Keep the original grid for sparse edits. A moved grid or an affine bake
  // still needs reconstruction so clipped pixels outside the canvas survive.
  const patch =
    !copy &&
    root &&
    manifest &&
    src &&
    edge === EDGE &&
    (mask || !layer.transform_source) &&
    src.x === bounds.x &&
    src.y === bounds.y &&
    src.width === bounds.width &&
    src.height === bounds.height
  const removed: { tx: number; ty: number }[] = []
  let changed = !!clipping
  const tiles: DecodedTileSlice[] = []
  const count = Math.ceil(bounds.width / EDGE) * Math.ceil(bounds.height / EDGE)
  let index = 0
  for (const block of blocks(bounds)) {
    signal.throwIfAborted()
    args.onBlock?.(++index, count)
    const { tx, ty, width, height, x, y } = block
    const coverage = args.footprint && !intersectRect(args.footprint, block)
      ? undefined : visibleCoverage(selection, block, canvas, bucket)
    if (!coverage && (patch || copy)) continue
    if (args.yieldForDrawing) await args.yieldForDrawing()
    const before = await read(block)
    signal.throwIfAborted()
    let pixels: Uint8Array = before
    if (copy && coverage) {
      // The read buffer is private to this block. Keep straight RGB and
      // multiply only alpha by the selection. Never retain unselected RGB.
      const rgba = new Uint32Array(before.buffer)
      for (let i = 0; i < coverage.length; i++) {
        const alpha = Math.round((before[i * 4 + 3]! * coverage[i]!) / 255)
        if (!alpha) rgba[i] = 0
        else {
          before[i * 4 + 3] = alpha
          changed = true
        }
      }
    } else if (coverage) {
      const target = {
        pixels: before,
        coverage,
        width,
        height,
        x,
        y,
        mask,
        lockAlpha,
        invert,
        color: 'color' in request ? request.color : undefined,
        opacity: invert ? 1 : 'opacity' in request ? request.opacity : settings.opacity,
        gradient,
      }
      pixels = args.paintTile ? await args.paintTile(target,read) : await gpu.colorTile(target)
      const different = pixels.some((v, i) => v !== before[i])
      if (patch && !different) continue
      if (different) changed = true
    }
    if (pixels.some((v) => v !== defaultValue)) tiles.push({ tx, ty, width, height, pixels })
    else if (patch && slots.has([tx, ty].join())) removed.push({ tx, ty })
  }
  signal.throwIfAborted()
  if (!changed) return null
  const localBounds = { ...bounds, x: bounds.x - layer.offset_x, y: bounds.y - layer.offset_y }
  const hasPixels = !!tiles.length || (patch && slots.size > removed.length)
  const nextRoot = !hasPixels
    ? ''
    : patch
      ? await session.stagePatch(root, tiles, removed)
      : mask
        ? await session.stageMask(localBounds, tiles)
        : await session.stagePixels(localBounds, tiles)
  if (mask) return { op: 'set_mask_pixels', id: layer.id, manifest_root_id: nextRoot }
  return {
    op: 'set_layer_pixels',
    id: layer.id,
    manifest_root_id: nextRoot,
    pixel_bounds: hasPixels ? localBounds : { x: 0, y: 0, width: 0, height: 0 },
  }
}
