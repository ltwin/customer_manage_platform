import type { AffineTransform } from '../engine/geometry.ts'
import { sha256Hex } from '../workers/lti1.ts'
import { runTileTasks } from '../workers/tileTasks.ts'
import type { ImageBounds, ImageManifest } from '../api.ts'
import type { DecodedTileSlice } from './imageDecode.ts'
import type { ImageOperation } from './apply.ts'
import type { PendingImageCommand } from './session.ts'

// Coordinates belong to a version. The immutable bytes and their backing file
// belong to the content, shared even when a tile moves across layers or roots.
export type PixelBlock = { hash: string; pixels?: Uint8Array; file?: FileSystemFileHandle }
export type LocalTile = Omit<DecodedTileSlice, 'pixels'> & { block: PixelBlock }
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
  tiles: LocalTile[]
  source?: ImportSource
  deferred?: DeferredTransform
}
export type PublishedRaster = { id: string; manifest: ImageManifest }
export type LocalPublisher = (raster: LocalRaster, signal: AbortSignal,
  progress: (message: string) => void) => Promise<PublishedRaster>

export async function readBlock(block: PixelBlock): Promise<Uint8Array> {
  if (block.pixels) return block.pixels
  if (!block.file) throw new Error('缺少本地像素文件')
  const pixels = new Uint8Array(await (await block.file.getFile()).arrayBuffer())
  if (await sha256Hex(pixels) !== block.hash) throw new Error('本地像素校验失败')
  return pixels
}

export async function localRaster(bounds: ImageBounds, slices: readonly DecodedTileSlice[],
  tileEdge: 256 | 512, existing: Iterable<LocalRaster>): Promise<LocalRaster> {
  const blocks = new Map<string, PixelBlock>()
  for (const raster of existing) for (const { block } of raster.tiles) blocks.set(block.hash, block)
  const hashes = new WeakMap<Uint8Array, Promise<string>>()
  const tiles = new Array<LocalTile>(slices.length)
  await runTileTasks(slices, 4, async ({ pixels, tx, ty, width, height }, i) => {
    if (pixels.length !== width * height * 4) throw new Error('本地像素长度不匹配')
    const pending = hashes.get(pixels) ?? sha256Hex(pixels)
    hashes.set(pixels, pending)
    const hash = await pending
    const block = blocks.get(hash) ?? { hash }
    block.pixels ??= pixels
    blocks.set(hash, block)
    tiles[i] = { tx, ty, width, height, block }
  })
  return {
    tiles,
    manifest: {
      bounds, tile_edge: tileEdge, pixel_format: 'rgba8',
      tiles: tiles.map(({ tx, ty, width, height, block }) =>
        ({ tx, ty, tile_id: 'local-' + block.hash + '/' + width + 'x' + height })),
    },
  }
}

// Newly staged and failed writes stay pinned. This budget covers retained
// pixels, excluding the temporary batches owned by decode, upload and readback.
export function trimPixelCache(rasters: Iterable<LocalRaster>, limit: number) {
  const blocks = new Set<PixelBlock>()
  let logical = 0, resident = 0, unique = 0
  for (const { tiles } of rasters) for (const { block, width, height } of tiles) {
    const bytes = width * height * 4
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
      const len = tile.width * tile.height * 4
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
  candidates?(tab: string): Promise<DraftCandidate[]>
  claim?(candidate: DraftCandidate, discard: boolean): Promise<PixelDraft | null>
  release?(): void
  usage?(): { bytes: number; lowSpace: boolean }
  read(tab: string): Promise<PixelDraft | null>
  write(tab: string, draft: PixelDraft): Promise<void>
}
export const TAB_SESSION_LOCK_PREFIX = 'creative-image:tab-session:'
