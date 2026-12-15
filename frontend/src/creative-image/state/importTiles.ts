import type { ImageSlot, ImageTileDescriptor, ImageTileResult, PreparedUploadTile } from '../api.ts'
import { sha256Hex } from '../workers/lti1.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { runTileTasks } from '../workers/tileTasks.ts'
import { rasterBatches, type ImportSource, type LocalRaster, type LocalTile } from './localPixels.ts'

type Lookup = { items: ImageTileResult[]; source_formats?: string[] }
type ImportIO = {
  pool: Pick<TileWorkerPool, 'workerCount' | 'compressTile'>
  lookup: (items: ImageTileDescriptor[]) => Promise<Lookup>
  importSource: (source: ImportSource, digest: string) => Promise<boolean>
  upload: (tiles: PreparedUploadTile[], progress: (sent: number) => void) => Promise<string[]>
  status: (message: string) => void
  check: () => void
}

const key = (t: LocalTile) => `${t.format ?? 'rgba8'}:${t.block.hash}:${t.width}x${t.height}`

// Includes repeated slots, omits fully transparent slots, preserves hidden RGB
// in partially transparent tiles. Identical canonicalization in source_decode.go.
export function pixelDigest({ manifest, tiles }: LocalRaster) {
  const { width, height } = manifest.bounds
  const text = `${width}x${height}\n` + tiles.map((t) => `${t.tx},${t.ty}:${t.block.hash}\n`).join('')
  return sha256Hex(new TextEncoder().encode(text))
}

// Skip JPEGs known to need a browser-side orientation or CMYK conversion.
// Read only the header, never an embedded thumbnail. This is a bandwidth
// hint; the server must still compare the full pixel digest independently.
function rotatedExif(segment: DataView) {
  if (segment.byteLength < 14 || segment.getUint32(0) !== 0x45786966 || segment.getUint16(4) !== 0) return false
  const le = segment.getUint16(6) === 0x4949
  if (segment.getUint16(8, le) !== 42) return false
  const directory = 6 + segment.getUint32(10, le)
  if (directory + 2 > segment.byteLength) return true
  const count = segment.getUint16(directory, le)
  for (let i = 0; i < count; i++) {
    const offset = directory + 2 + i * 12
    if (offset + 12 > segment.byteLength) return true
    if (segment.getUint16(offset, le) === 0x0112) return segment.getUint16(offset + 8, le) !== 1
  }
  return false
}

export async function jpegNeedsConversion(blob: Blob) {
  const view = new DataView(await blob.slice(0, 256 * 1024).arrayBuffer())
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return true
  for (let offset = 2; offset + 4 <= view.byteLength;) {
    const marker = view.getUint16(offset)
    if (marker === 0xffda) return false
    const len = view.getUint16(offset + 2)
    if (len < 2 || offset + 2 + len > view.byteLength) return true
    if (marker === 0xffe1 && rotatedExif(new DataView(view.buffer, offset + 4, len - 2))) return true
    if ([0xffc0, 0xffc1, 0xffc2].includes(marker) && len >= 8 && view.getUint8(offset + 9) === 4) return true
    offset += 2 + len
  }
  return true
}

// Bandwidth preflight for the bounded server decoder. Stop at the first IDAT;
// the server independently checks the entire file and the decoded tile digest.
export async function isLargeDirectPng(blob: Blob, width: number, height: number) {
  const view = new DataView(await blob.slice(0, 64 * 1024).arrayBuffer())
  if (view.byteLength < 41 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
      view.getUint32(16) !== width || view.getUint32(20) !== height ||
      view.getUint8(24) !== 8 || ![0, 2, 4, 6].includes(view.getUint8(25)) ||
      view.getUint16(26) !== 0 || view.getUint8(28) !== 0) return false
  for (let i = 33; i + 8 <= view.byteLength;) {
    const size = view.getUint32(i)
    const kind = String.fromCharCode(...new Uint8Array(view.buffer, i + 4, 4))
    if (kind === 'IDAT') return true
    if (i + 12 + size > view.byteLength) return false
    if (kind === 'gAMA') {
      if (size !== 4 || view.getUint32(i + 8) !== 45455) return false
    } else if (kind === 'cHRM') {
      const srgb = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000]
      if (size !== srgb.length * 4 || srgb.some((v, j) => view.getUint32(i + 8 + 4 * j) !== v)) return false
    } else if (kind === 'sRGB') {
      if (size !== 1 || view.getUint8(i + 8) > 3) return false
    } else if (!['pHYs', 'tEXt', 'iTXt', 'zTXt', 'tIME'].includes(kind)) return false
    i += 12 + size
  }
  return false
}

async function canUseSource(raster: LocalRaster, source: ImportSource, formats: string[], missing: LocalTile[]) {
  const { width, height } = raster.manifest.bounds
  const { blob } = source
  if (raster.manifest.pixel_format !== 'rgba8' || raster.manifest.tile_edge !== 512 || !formats.includes(blob.type) ||
      !blob.size || blob.size > 50 * 1024 * 1024 || !missing.length) return false
  // A revision reference costs no upload. For local files, prefer individual
  // tiles for small or mostly cached photos, and for large encoded sources.
  const raw = missing.reduce((n, t) => n + t.width * t.height * 4, 0)
  if (!source.revision && (raw < 4 * 1024 * 1024 || blob.size * 3 >= raw)) return false
  if (blob.type === 'image/jpeg') return !await jpegNeedsConversion(blob).catch(() => true)
  if (width * height <= 16 * 1024 * 1024) return true
  return blob.type === 'image/png' && await isLargeDirectPng(blob, width, height).catch(() => false)
}

// Check hashes before touching any evicted pixels. After a server import only
// the original client descriptors can select IDs for the new manifest.
export async function resolveImportTiles(raster: LocalRaster, io: ImportIO): Promise<ImageSlot[]> {
  const ids = new Map<string, string>()
  const unique = new Map<string, LocalTile>()
  for (const tile of raster.tiles) if (!unique.has(key(tile))) unique.set(key(tile), tile)
  let missing = [...unique.values()]
  const lookup = async () => {
    io.check()
    const result = await io.lookup(missing.map(({ block, width, height }) =>
      ({ tile_hash: block.hash, pixel_format: raster.manifest.pixel_format, width, height })))
    if (result.items.length !== missing.length) throw new Error('分块查重响应不完整')
    missing = missing.filter((tile, i) => {
      const item = result.items[i]!
      if (item.status !== 'ready' || !item.tile_id) return true
      ids.set(key(tile), item.tile_id)
      return false
    })
    return result.source_formats ?? []
  }

  const formats = missing.length ? await lookup() : []
  const source = raster.source
  // Never resend a whole original after a lost response. Retrying the queue
  // rechecks the remote cache and only needs the durable local pixel blocks.
  delete raster.source
  if (source && await canUseSource(raster, source, formats, missing)) {
    io.status(source.revision ? '正在复用来源图片…' : '正在上传并校验原图…')
    const digest = await pixelDigest(raster)
    io.check()
    if (await io.importSource(source, digest)) await lookup()
  }
  if (missing.length) await uploadMissing({ manifest: raster.manifest, tiles: missing }, io, ids)
  io.check()
  const slots = raster.tiles.map((tile) => {
    const tile_id = ids.get(key(tile))
    if (!tile_id) throw new Error(`缺少分块 ID：${tile.tx},${tile.ty}`)
    return { tx: tile.tx, ty: tile.ty, tile_id }
  })
  // Untouched published IDs are immutable, already account scoped, and
  // checked again by the server when it assembles the new manifest.
  return slots.concat(raster.manifest.tiles.slice(raster.tiles.length))
}

// At most one bounded batch being prepared while another uploads. Observe a
// failure immediately, stop dispatching new work, then drain in-flight work.
async function uploadMissing(raster: LocalRaster, io: ImportIO, ids: Map<string, string>) {
  let pending: Promise<void> = Promise.resolve()
  let failed: { error: unknown } | undefined
  const check = () => {
    if (failed) throw failed.error
    io.check()
  }
  try {
    for await (const { tiles, scanned, total } of rasterBatches(raster)) {
      check()
      const prepared = new Array<PreparedUploadTile>(tiles.length)
      await runTileTasks(tiles, io.pool.workerCount, async ({ tx, ty, width, height, pixels, sha256 }, i) => {
        check()
        const format = raster.manifest.pixel_format
        const wire = await io.pool.compressTile(pixels, width, height, format)
        prepared[i] = { tx, ty, width, height, sha256, format, wire }
      })
      await pending
      check()
      const start = scanned - prepared.length
      pending = io.upload(prepared, (sent) => {
        io.status(`正在保存图片 · ${start + sent} / ${total}`)
      }).then((result) => {
        if (result.length !== prepared.length || result.some((id) => !id)) throw new Error('分块保存响应不完整')
        result.forEach((id, i) => ids.set(key(raster.tiles[start + i]!), id))
      }).catch((error: unknown) => { failed = { error } })
    }
  } finally {
    await pending
  }
  check()
  io.status('正在校验并保存图片…')
}
