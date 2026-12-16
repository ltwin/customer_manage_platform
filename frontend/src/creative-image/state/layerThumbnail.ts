import type { ImageManifest } from '../api.ts'
import { inverseAffineMatrix, type Matrix2x3 } from '../engine/geometry.ts'
import type { DeferredTransform } from './localPixels.ts'
import type { Size } from './placement.ts'

type Raster = Size & { pixels: Uint8Array; format: ImageManifest['pixel_format'] }
type Manifest = Omit<ImageManifest, 'tiles'> & { tiles: readonly ImageManifest['tiles'][number][] }
export type ThumbnailReader = (id: string, signal: AbortSignal, wanted?: ReadonlySet<string>) => Promise<Raster>

// Keep only small, session-local copies. Never retain the uploaded buffer or
// trigger a GPU readback for the Layers panel.
export class ThumbnailTiles {
  private readonly cache = new Map<string, Raster>()
  private bytes = 0
  private readonly limit: number
  private edge = 48
  constructor(limit = 8 * 1024 * 1024) {
    this.limit = limit
  }

  // A 20-layer, 8192² document has 5120 distinct image cells. At fit
  // zoom each occupies only a few display pixels in a thumbnail. Use a
  // smaller grid there so opening the last layer won't evict the first.
  sizeForScene(count: number) {
    this.edge = Math.max(12, Math.min(48, Math.floor(Math.sqrt(this.limit / (4 * Math.max(1, count))))))
  }

  get(id: string) {
    const tile = this.cache.get(id)
    if (tile) {
      this.cache.delete(id)
      this.cache.set(id, tile)
    }
    return tile
  }

  capture(id: string, source: Raster): Raster {
    const hit = this.get(id)
    if (hit) return hit
    const width = Math.min(this.edge, source.width)
    const height = Math.min(this.edge, source.height)
    const channels = source.format === 'r8' ? 1 : 4
    const pixels = new Uint8Array(width * height * channels)
    const tile = { width, height, pixels, format: source.format }
    const src =
      channels === 4 && source.pixels.byteOffset % 4 === 0
        ? new Uint32Array(source.pixels.buffer, source.pixels.byteOffset, source.width * source.height)
        : null
    const dst = src && new Uint32Array(pixels.buffer)
    for (let y = 0; y < height; y++) {
      const row = Math.floor(((y + 0.5) * source.height) / height) * source.width
      for (let x = 0; x < width; x++) {
        const i = row + Math.floor(((x + 0.5) * source.width) / width)
        const j = y * width + x
        if (src && dst) dst[j] = src[i]!
        else if (channels === 1) pixels[j] = source.pixels[i]!
        else pixels.set(source.pixels.subarray(i * 4, i * 4 + 4), j * 4)
      }
    }
    this.cache.set(id, tile)
    this.bytes += pixels.byteLength
    while (this.bytes > this.limit && this.cache.size) {
      const oldest = this.cache.keys().next().value!
      this.bytes -= this.cache.get(oldest)!.pixels.byteLength
      this.cache.delete(oldest)
    }
    return tile
  }

  clear() {
    this.cache.clear()
    this.bytes = 0
  }
}

// Map document pixel centres back onto the layer's local tile grid. A mask
// has its own grid and never inherits the deferred source transform.
export function thumbnailMatrix(x: number, y: number, recipe?: DeferredTransform): Matrix2x3 {
  if (!recipe) return { a: 1, b: 0, tx: -x, c: 0, d: 1, ty: -y }
  const m = inverseAffineMatrix(recipe.transform)
  const dx = recipe.output.x - x
  const dy = recipe.output.y - y
  return {
    ...m,
    tx: m.tx + m.a * dx + m.b * dy - recipe.offset_x,
    ty: m.ty + m.c * dx + m.d * dy - recipe.offset_y,
  }
}

export async function rasterThumbnail(
  canvas: Size,
  width: number,
  height: number,
  manifest: Manifest | undefined,
  matrix: Matrix2x3,
  maskDefault: 0 | 255 | null,
  read: ThumbnailReader,
  signal: AbortSignal,
  progress?: (pixels: Uint8ClampedArray<ArrayBuffer>) => void,
  previous?: { manifest: Manifest; pixels: Uint8ClampedArray },
) {
  signal.throwIfAborted()
  const pixels = new Uint8ClampedArray(width * height * 4)
  const mask = maskDefault !== null
  if (mask) {
    if (maskDefault) pixels.fill(255)
    else for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
  }
  if (!manifest?.tiles.length) return pixels

  // Index only the source cells sampled by this tiny output. A repeated
  // solid tile, even across the entire image, needs only one read.
  const { tile_edge: edge, bounds } = manifest
  const stride = Math.ceil(bounds.width / edge)
  const ids = new Map(manifest.tiles.map((slot) => [slot.ty * stride + slot.tx, slot.tile_id]))
  // A sparse paint changes the manifest ID even when all but one sample
  // remain valid. Reuse only immutable slots at the same document location.
  const old = previous?.manifest
  const unchanged = new Set<number>()
  if (old && old.tile_edge === edge && old.pixel_format === manifest.pixel_format) {
    const dx = (old.bounds.x - bounds.x) / edge
    const dy = (old.bounds.y - bounds.y) / edge
    if (Number.isInteger(dx) && Number.isInteger(dy)) {
      for (const slot of old.tiles) {
        const tx = slot.tx + dx, ty = slot.ty + dy
        if (tx < 0 || ty < 0 || tx >= stride || ty * edge >= bounds.height) continue
        const pos = ty * stride + tx
        if (ids.get(pos) === slot.tile_id &&
            Math.min(edge, old.bounds.width - slot.tx * edge) === Math.min(edge, bounds.width - tx * edge) &&
            Math.min(edge, old.bounds.height - slot.ty * edge) === Math.min(edge, bounds.height - ty * edge))
          unchanged.add(pos)
      }
    }
  }
  const samples = new Map<string, number[]>()
  for (let y = 0; y < height; y++) {
    const cy = ((y + 0.5) * canvas.height) / height
    for (let x = 0; x < width; x++) {
      const cx = ((x + 0.5) * canvas.width) / width
      const sx = matrix.a * cx + matrix.b * cy + matrix.tx - bounds.x
      const sy = matrix.c * cx + matrix.d * cy + matrix.ty - bounds.y
      if (sx < 0 || sy < 0 || sx >= bounds.width || sy >= bounds.height) continue
      const tx = Math.floor(sx / edge)
      const ty = Math.floor(sy / edge)
      const pos = ty * stride + tx
      const id = ids.get(pos)
      if (!id) continue
      if (previous && unchanged.has(pos)) {
        const dest = (y * width + x) * 4
        for (let i = dest; i < dest + 4; i++) pixels[i] = previous.pixels[i]!
        continue
      }
      let list = samples.get(id)
      if (!list) {
        list = []
        samples.set(id, list)
      }
      list.push(
        (y * width + x) * 4,
        (sx - tx * edge) / Math.min(edge, bounds.width - tx * edge),
        (sy - ty * edge) / Math.min(edge, bounds.height - ty * edge),
      )
    }
  }
  // Match the viewport's centre-first loading order. For large, cold
  // documents draw the available centre without waiting for every corner.
  const groups = [...samples]
  // Only these slots can benefit from opportunistic viewport captures.
  const wanted = new Set(samples.keys())
  const distance = (list: number[]) => {
    const i = list[0]! / 4
    return ((i % width) - width / 2) ** 2 + (Math.floor(i / width) - height / 2) ** 2
  }
  if (groups.length > 16) groups.sort((a, b) => distance(a[1]) - distance(b[1]))
  let lastDraw = performance.now()
  let done = 0
  for (const [id, list] of groups) {
    signal.throwIfAborted()
    const tile = await read(id, signal, wanted)
    wanted.delete(id)
    signal.throwIfAborted()
    if (tile.format !== manifest.pixel_format) throw new Error('缩略图分块格式不匹配')
    for (let i = 0; i < list.length; i += 3) {
      const dest = list[i]!
      const src = Math.floor(list[i + 2]! * tile.height) * tile.width + Math.floor(list[i + 1]! * tile.width)
      if (mask) pixels[dest] = pixels[dest + 1] = pixels[dest + 2] = tile.pixels[src]!
      else pixels.set(tile.pixels.subarray(src * 4, src * 4 + 4), dest)
    }
    done++
    if (progress && done >= 4 && done < groups.length && performance.now() - lastDraw >= 180) {
      progress(pixels)
      lastDraw = performance.now()
    }
  }
  return pixels
}
