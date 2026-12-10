import type { ImageBounds, ImageManifest } from '../api.ts'
import type { DecodedTileBatch, DecodedTileSlice } from './imageDecode.ts'
import type { ImageOperation } from './apply.ts'
import type { PendingImageCommand } from './session.ts'

export type LocalRaster = { manifest: ImageManifest; tiles: readonly DecodedTileSlice[] }
export type PublishedRaster = { id: string; manifest: ImageManifest }
export type LocalPublisher = (raster: LocalRaster, signal: AbortSignal,
  progress: (message: string) => void) => Promise<PublishedRaster>

export function localRaster(root: string, bounds: ImageBounds, tiles: readonly DecodedTileSlice[],
  tileEdge: 256 | 512 = 512): LocalRaster {
  return {
    tiles,
    manifest: {
      bounds, tile_edge: tileEdge, pixel_format: 'rgba8',
      tiles: tiles.map(({ tx, ty }, i) => ({ tx, ty, tile_id: root + '/' + i })),
    },
  }
}

// The decoder can finish and release its bitmap without ever waiting on PUT.
// Publishing only borrows references to immutable, editor-owned pixels.
export async function* rasterBatches(raster: LocalRaster): AsyncGenerator<DecodedTileBatch> {
  const total = raster.tiles.length
  let start = 0
  while (start < total) {
    let bytes = 0
    let end = start
    while (end < total && end - start < 64) {
      const len = raster.tiles[end]!.pixels.byteLength
      if (end > start && bytes + len > 32 * 1024 * 1024) break
      bytes += len
      end++
    }
    yield { tiles: raster.tiles.slice(start, end), scanned: end, total }
    start = end
  }
}

// Visit only manifest fields. A layer name could itself look like a local ID.
export function mapPixelRoots(ops: readonly ImageOperation[], resolve: (id: string) => string): ImageOperation[] {
  const result = structuredClone(ops)
  for (const op of result) {
    if (op.op === 'set_layer_pixels') op.manifest_root_id = resolve(op.manifest_root_id)
    if (op.op === 'set_layer_mask' && op.mask?.manifest_root_id) {
      op.mask.manifest_root_id = resolve(op.mask.manifest_root_id)
    }
    const layers = op.op === 'add_layers' ? op.layers : op.op === 'merge_layers' ? [op.layer] : []
    for (const layer of layers) {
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

export type PixelDraft = { commands: PendingImageCommand[]; rasters: Map<string, LocalRaster> }
export interface PixelDraftStore {
  read(tab: string): Promise<PixelDraft | null>
  write(tab: string, draft: PixelDraft): Promise<void>
}
