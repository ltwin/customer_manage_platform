import type { PixelFormat } from '../workers/protocol.ts'
import type { AffineTransform } from '../engine/geometry.ts'
import { sha256Hex } from '../workers/lti1.ts'
import { runTileTasks } from '../workers/tileTasks.ts'
import type { ImageBounds, ImageLayer, ImageManifest } from '../api.ts'
import type { DecodedTileSlice } from './imageDecode.ts'
import type { ImageOperation } from './apply.ts'
import { checkImageSize } from './placement.ts'
import type { StrokePatch } from './strokes.ts'
import type { PendingImageCommand } from './session.ts'

// Coordinates belong to a version. The immutable bytes and their backing file
// belong to the content, shared even when a tile moves across layers or roots.
export type PixelBlock = { hash: string; pixels?: Uint8Array; file?: FileSystemFileHandle
  // Ephemeral comparison compositors can page in compressed previews.
  loadPreview?: () => Promise<Uint8Array>
}
export type LocalTile = Omit<DecodedTileSlice, 'pixels'> & { block: PixelBlock; format?: PixelFormat }

export function tileBytes({ width, height, format }: Pick<LocalTile, 'width' | 'height' | 'format'>) {
  return width * height * (format === 'r8' ? 1 : 4)
}

export function localTileID(hash: string, width: number, height: number, format: PixelFormat) {
  // Preserve the v2–4 RGBA cache ID for drafts already on disk.
  return `local-${format === 'r8' ? 'r8-' : ''}${hash}/${width}x${height}`
}

// A transient optimization only. The journal and undo history never depend
// on access to the original file or a still-readable media revision.
export type ImportSource = { blob: Blob; revision?: string }
export type DeferredTransform = {
  sourceRoot: string
  offset_x: number
  offset_y: number
  transform: AffineTransform
  output: ImageBounds
}
export type TransformRenderer = (recipe: DeferredTransform, source: ImageManifest, local?: LocalRaster) =>
  Promise<readonly DecodedTileSlice[]>
export type LocalRaster = {
  manifest: ImageManifest
  // These local blocks match the manifest prefix by index. The suffix
  // consists only of previously published slots, with no local byte copies.
  tiles: LocalTile[]
  source?: ImportSource
  deferred?: DeferredTransform
}
export type PublishedRaster = { id: string; manifest: ImageManifest }
export type LocalPublisher = (raster: LocalRaster, signal: AbortSignal,
  progress: (message: string) => void) => Promise<PublishedRaster>

export async function readBlock(block: PixelBlock): Promise<Uint8Array> {
  if (block.pixels) return block.pixels
  if (block.loadPreview) return block.loadPreview()
  if (!block.file) throw new Error('缺少本地像素文件')
  const pixels = new Uint8Array(await (await block.file.getFile()).arrayBuffer())
  if (await sha256Hex(pixels) !== block.hash) throw new Error('本地像素校验失败')
  return pixels
}

export async function localRaster(bounds: ImageBounds, slices: readonly DecodedTileSlice[],
  tileEdge: 256 | 512, existing: Iterable<LocalRaster>, format: PixelFormat = 'rgba8'): Promise<LocalRaster> {
  const blocks = new Map<string, PixelBlock>()
  for (const raster of existing) {
    if (raster.manifest.pixel_format !== format) continue
    for (const { block, width, height } of raster.tiles) blocks.set(localTileID(block.hash, width, height, format), block)
  }
  const hashes = new WeakMap<Uint8Array, Promise<string>>()
  const tiles = new Array<LocalTile>(slices.length)
  await runTileTasks(slices, 4, async ({ pixels, tx, ty, width, height }, i) => {
    if (pixels.length !== tileBytes({ width, height, format })) throw new Error('本地像素长度不匹配')
    const pending = hashes.get(pixels) ?? sha256Hex(pixels)
    hashes.set(pixels, pending)
    const hash = await pending
    const key = localTileID(hash, width, height, format)
    const block = blocks.get(key) ?? { hash }
    block.pixels ??= pixels
    blocks.set(key, block)
    tiles[i] = { tx, ty, width, height, block, format }
  })
  return {
    tiles,
    manifest: {
      bounds, tile_edge: tileEdge, pixel_format: format,
      tiles: tiles.map(({ tx, ty, width, height, block }) =>
        ({ tx, ty, tile_id: localTileID(block.hash, width, height, format) })),
    },
  }
}

type TilePosition = Pick<LocalTile, 'tx' | 'ty'>

const position = ({ tx, ty }: TilePosition) => tx + ',' + ty

// A patched root is self contained. A preceding local root can be discarded,
// acknowledged or undone without leaving a reference to its temporary ID.
export async function patchRaster(
  base: ImageManifest,
  local: readonly LocalTile[],
  changed: readonly DecodedTileSlice[],
  removed: readonly TilePosition[],
  existing: Iterable<LocalRaster>,
): Promise<LocalRaster> {
  const { tile_edge: edge, pixel_format: format, bounds } = base
  if (edge !== 512 && edge !== 256) throw new Error('不支持的分块尺寸')
  const touched = new Set<string>()
  for (const tile of [...changed, ...removed]) {
    const { tx, ty } = tile
    if (!Number.isInteger(tx) || !Number.isInteger(ty) || tx < 0 || ty < 0 ||
        tx * edge >= bounds.width || ty * edge >= bounds.height || touched.has(position(tile))) {
      throw new Error('分块位置无效或重复')
    }
    touched.add(position(tile))
  }
  for (const tile of changed) {
    if (tile.width !== Math.min(edge, bounds.width - tile.tx * edge) ||
        tile.height !== Math.min(edge, bounds.height - tile.ty * edge)) throw new Error('分块尺寸不匹配')
  }
  const next = await localRaster(bounds, changed, edge, existing, format)
  base.tiles.forEach((slot, i) => {
    if (touched.has(position(slot))) return
    const tile = local[i]
    if (tile) {
      if (position(tile) !== position(slot)) throw new Error('本地分块位置不匹配')
      next.tiles.push(tile)
    } else if (slot.tile_id.startsWith('local-')) throw new Error('缺少未发布的本地分块')
    next.manifest.tiles.push(slot)
  })
  return next
}

// Preserve all straight colour channels, including RGB underneath alpha zero.
// The right/bottom edge is tight so padding a last cell cannot cross the
// document size limits. A full interior cell only needs the empty check.
function occupied(tile: DecodedTileSlice, channels: number, fill: number, interior: boolean) {
  const { width, height, pixels } = tile
  if (pixels.length !== width * height * channels) throw new Error('笔迹分块长度不匹配')
  const aligned = channels === 4 && pixels.byteOffset % 4 === 0
  const data = aligned ? new Uint32Array(pixels.buffer, pixels.byteOffset, width * height) : pixels
  const stride = aligned ? 1 : channels
  let right = 0, bottom = 0
  for (let y = height - 1; y >= 0; y--) {
    const start = y * width * stride
    for (let i = start + width * stride - 1; i >= start + right * stride; i--) {
      if (data[i] === fill) continue
      if (interior) return { width, height }
      bottom ||= y + 1
      right = Math.floor((i - start) / stride) + 1
      break
    }
    if (right === width) break
  }
  return right ? { width: right, height: bottom } : null
}

function resizeCell(source: DecodedTileSlice, width: number, height: number, channels: number, fill: number) {
  if (source.pixels.length !== source.width * source.height * channels) throw new Error('原始分块长度不匹配')
  if (source.width === width && source.height === height) return source
  const pixels = new Uint8Array(width * height * channels)
  if (fill) pixels.fill(fill)
  const bytes = Math.min(width, source.width) * channels
  for (let y = 0; y < Math.min(height, source.height); y++) {
    const from = y * source.width * channels
    pixels.set(source.pixels.subarray(from, from + bytes), y * width * channels)
  }
  return { tx: source.tx, ty: source.ty, width, height, pixels }
}

// Use the latest accepted root, not the root captured when the GPU started.
// Translate slots, not pixel buffers. Only a changed edge stride needs a read.
export async function strokeRaster(
  layer: ImageLayer, mask: boolean, patch: StrokePatch,
  base: ImageManifest | undefined, local: readonly LocalTile[], existing: Iterable<LocalRaster>,
  published?: LocalRaster,
): Promise<LocalRaster> {
  const { edge, x, y } = patch
  const channels = mask ? 1 : 4
  const format = mask ? 'r8' : 'rgba8'
  const fill = mask && layer.mask?.default_fill === 'white' ? 255 : 0
  const bake = !mask && layer.transform_source?.sampling
  const source = mask ? base?.bounds : layer.pixel_bounds
  const old = source?.width && source.height ? source : undefined
  if (!base && !bake && (mask ? layer.mask?.manifest_root_id : layer.manifest_root_id)) {
    throw new Error('编辑目标清单未就绪')
  }
  if (base && !bake && (base.pixel_format !== format || base.tile_edge !== edge)) {
    throw new Error('笔迹与图层分块格式不一致')
  }
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) ||
      (old && ((old.x - x) % edge || (old.y - y) % edge))) throw new Error('笔迹与图层网格不对齐')

  let left = old?.x ?? Infinity, top = old?.y ?? Infinity
  let right = old ? old.x + old.width : -Infinity
  let bottom = old ? old.y + old.height : -Infinity
  const dirty: DecodedTileSlice[] = []
  const cleared: TilePosition[] = []
  for (const tile of patch.tiles) {
    if (!Number.isSafeInteger(tile.tx) || !Number.isSafeInteger(tile.ty) ||
        tile.width !== edge || tile.height !== edge) throw new Error('笔迹分块尺寸无效')
    const px = x + tile.tx * edge, py = y + tile.ty * edge
    const extent = occupied(tile, channels, fill, px + edge <= right && py + edge <= bottom)
    if (!extent) {
      if (old && px >= old.x && py >= old.y && px < old.x + old.width && py < old.y + old.height) cleared.push(tile)
      continue
    }
    left = Math.min(left, px)
    top = Math.min(top, py)
    right = Math.max(right, px + extent.width)
    bottom = Math.max(bottom, py + extent.height)
    dirty.push(tile)
  }
  if (!old && !dirty.length) return localRaster({ x: 0, y: 0, width: 0, height: 0 }, [], edge, [], format)
  const bounds = { x: left, y: top, width: right - left, height: bottom - top }
  checkImageSize(bounds)
  const shiftX = (x - left) / edge, shiftY = (y - top) / edge
  const translate = ({ tx, ty }: TilePosition) => ({ tx: tx + shiftX, ty: ty + shiftY })
  const size = ({ tx, ty }: TilePosition) => ({
    width: Math.min(edge, bounds.width - tx * edge), height: Math.min(edge, bounds.height - ty * edge),
  })
  const removed = cleared.map(translate)
  const changed = dirty.map((tile) => {
    const moved = { ...tile, ...translate(tile) }
    const { width, height } = size(moved)
    return resizeCell(moved, width, height, channels, fill)
  })
  const next: ImageManifest = { bounds, tile_edge: edge, pixel_format: format, tiles: [] }
  if (!old) return patchRaster(next, [], changed, removed, existing)
  const dx = (old.x - left) / edge, dy = (old.y - top) / edge
  if (!bake && base && !dx && !dy && bounds.width === old.width && bounds.height === old.height) {
    return patchRaster({ ...base, bounds }, local, changed, removed, existing)
  }
  const touched = new Set([...changed, ...removed].map(position))
  if (bake) {
    if (!patch.baked) throw new Error('缺少已固定的变换像素')
    for (const tile of patch.baked) {
      const moved = { ...tile, tx: tile.tx + dx, ty: tile.ty + dy }
      if (touched.has(position(moved)) || !occupied(tile, channels, fill, true)) continue
      const { width, height } = size(moved)
      changed.push(resizeCell(moved, width, height, channels, fill))
    }
    return patchRaster(next, [], changed, removed, existing)
  }
  if (!base) throw new Error('编辑目标清单未就绪')
  const kept: LocalTile[] = []
  const edges: { index: number; width: number; height: number }[] = []
  base.tiles.forEach((slot, i) => {
    const moved = { ...slot, tx: slot.tx + dx, ty: slot.ty + dy }
    if (touched.has(position(moved))) return
    const width = Math.min(edge, old.width - slot.tx * edge)
    const height = Math.min(edge, old.height - slot.ty * edge)
    const now = size(moved)
    if (width !== now.width || height !== now.height) {
      edges.push({ index: i, width, height })
      return
    }
    next.tiles.push(moved)
    const tile = local[i]
    if (tile) kept.push({ ...tile, tx: moved.tx, ty: moved.ty })
  })
  const cached = published && edges.length ? new Map(published.tiles.map((tile) => [position(tile), tile])) : undefined
  await runTileTasks(edges, 4, async ({ index, width, height }, i) => {
    const slot = base.tiles[index]!
    const tile = local[index] ?? cached?.get(position(slot))
    const pixels = tile ? await readBlock(tile.block) : await patch.read?.(slot.tile_id)
    if (!pixels) throw new Error('缺少扩边所需的原始分块')
    const src = { tx: slot.tx + dx, ty: slot.ty + dy, width, height, pixels }
    const now = size(src)
    changed[dirty.length + i] = resizeCell(src, now.width, now.height, channels, fill)
  })
  return patchRaster(next, kept, changed, removed, existing)
}

// Newly staged and failed writes stay pinned. This budget covers retained
// pixels, excluding the temporary batches owned by decode, upload and readback.
export function trimPixelCache(rasters: Iterable<LocalRaster>, limit: number) {
  const blocks = new Set<PixelBlock>()
  let logical = 0, resident = 0, unique = 0
  for (const { tiles } of rasters) for (const tile of tiles) {
    const { block } = tile
    const bytes = tileBytes(tile)
    logical += bytes
    if (blocks.has(block)) continue
    blocks.add(block)
    unique += bytes
    resident += block.pixels?.byteLength ?? 0
  }
  for (const block of blocks) {
    if (resident <= limit) break
    if (block.file && block.pixels) {
      resident -= block.pixels.byteLength
      block.pixels = undefined
    }
  }
  return { logical, unique, resident, limit }
}

type HashedSlice = DecodedTileSlice & { sha256: string }

export async function* rasterBatches(raster: LocalRaster) {
  const total = raster.tiles.length
  let start = 0
  while (start < total) {
    let bytes = 0
    let end = start
    while (end < total && end - start < 64) {
      const tile = raster.tiles[end]!
      const len = tileBytes(tile)
      if (end > start && bytes + len > 32 * 1024 * 1024) break
      bytes += len
      end++
    }
    const tiles = new Array<HashedSlice>(end - start)
    await runTileTasks(raster.tiles.slice(start, end), 4, async ({ block, ...rect }, i) => {
      tiles[i] = { ...rect, pixels: await readBlock(block), sha256: block.hash }
    })
    yield { tiles, scanned: end, total }
    start = end
  }
}

// Visit only manifest fields. A layer name could itself look like a local ID.
export function mapPixelRoots(ops: readonly ImageOperation[], resolve: (id: string) => string): ImageOperation[] {
  const result = structuredClone(ops)
  for (const op of result) {
    if (op.op === 'set_layer_pixels') {
      if (op.transform_source) op.transform_source.manifest_root_id = resolve(op.transform_source.manifest_root_id)
      op.manifest_root_id = resolve(op.manifest_root_id)
    }
    if ((op.op === 'set_mask_pixels' || op.op === 'repaint_layer') && op.manifest_root_id) op.manifest_root_id = resolve(op.manifest_root_id)
    if (op.op === 'set_layer_mask' && op.mask?.manifest_root_id) {
      op.mask.manifest_root_id = resolve(op.mask.manifest_root_id)
    }
    const layers = op.op === 'add_layers' ? op.layers : op.op === 'merge_layers' ? [op.layer] : []
    for (const layer of layers) {
      if (layer.transform_source) layer.transform_source.manifest_root_id = resolve(layer.transform_source.manifest_root_id)
      if (layer.manifest_root_id) layer.manifest_root_id = resolve(layer.manifest_root_id)
      if (layer.mask?.manifest_root_id) layer.mask.manifest_root_id = resolve(layer.mask.manifest_root_id)
    }
  }
  return [...result]
}

export function localRoots(ops: readonly ImageOperation[]): Set<string> {
  const roots = new Set<string>()
  mapPixelRoots(ops, (id) => {
    if (id.startsWith('local-')) roots.add(id)
    return id
  })
  return roots
}

export type PixelDraft = { commands: PendingImageCommand[]; rasters: Map<string, LocalRaster>; retained?: LocalRaster[] }
export type DraftCandidate = { tab: string; updated: number; bytes: number; count: number; label: string; token: string; preview?: string }
export interface PixelDraftStore {
  hasPending?(tab: string): Promise<boolean>
  candidates?(tab: string): Promise<DraftCandidate[]>
  claim?(candidate: DraftCandidate, discard: boolean): Promise<PixelDraft | null>
  release?(): void
  usage?(): { bytes: number; lowSpace: boolean }
  read(tab: string): Promise<PixelDraft | null>
  write(tab: string, draft: PixelDraft): Promise<void>
}
export const TAB_SESSION_LOCK_PREFIX = 'creative-image:tab-session:'
