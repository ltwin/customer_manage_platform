import type { ImageSlot, ImageTileDescriptor, ImageTileResult, PreparedUploadTile } from '../api.ts'
import { sha256Hex } from '../workers/lti1.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { runTileTasks } from '../workers/tileTasks.ts'
import type { DecodedTileBatch, DecodedTileSlice } from './imageDecode.ts'

type Entry = DecodedTileSlice & { sha256: string; id?: string }
type ImportIO = {
  keepPixels?: boolean
  pool: Pick<TileWorkerPool, 'workerCount' | 'compressTile'>
  lookup: (items: ImageTileDescriptor[]) => Promise<ImageTileResult[]>
  upload: (tiles: PreparedUploadTile[], progress: (sent: number) => void) => Promise<string[]>
  status: (message: string) => void
}

// Only two batches can own compressed bytes: one being sent and one being
// prepared. Keep one raw pixel buffer per unique tile for the compositor.
// A duplicate in the next batch may refer to an upload still in progress.
export async function resolveImportTiles(batches: AsyncIterable<DecodedTileBatch>, io: ImportIO) {
  const unique = new Map<string, Entry>()
  const positions: { tx: number; ty: number; entry: Entry }[] = []
  let pending: Promise<void> = Promise.resolve()
  let failed: { error: unknown } | undefined
  const check = () => { if (failed) throw failed.error }
  let settled = 0
  try {
    for await (const { tiles, scanned, total } of batches) {
      check()
      const hashes = new Array<string>(tiles.length)
      await runTileTasks(tiles, io.pool.workerCount, async (tile, i) => {
        check()
        hashes[i] = tile.sha256 ?? await sha256Hex(tile.pixels)
      })
      const fresh: Entry[] = []
      tiles.forEach((tile, i) => {
        const sha256 = hashes[i]!
        const key = `${sha256}:${tile.width}x${tile.height}`
        let entry = unique.get(key)
        if (!entry) {
          entry = { ...tile, sha256 }
          unique.set(key, entry)
          fresh.push(entry)
        }
        positions.push({ tx: tile.tx, ty: tile.ty, entry })
      })
      check()
      const results = fresh.length ? await io.lookup(fresh.map((t) => ({
        tile_hash: t.sha256, pixel_format: 'rgba8', width: t.width, height: t.height,
      }))) : []
      if (results.length !== fresh.length) throw new Error('分块查重响应不完整')
      const missing = fresh.filter((entry, i) => {
        const result = results[i]!
        if (result.status !== 'ready' || !result.tile_id) return true
        entry.id = result.tile_id
        return false
      })
      const prepared = new Array<PreparedUploadTile>(missing.length)
      await runTileTasks(missing, io.pool.workerCount, async (entry, i) => {
        check()
        const { tx, ty, width, height, pixels, sha256 } = entry
        const wire = await io.pool.compressTile(pixels, width, height)
        prepared[i] = { tx, ty, width, height, sha256, format: 'rgba8', wire }
      })

      // The browser session already owns the originals. Keep only the hash
      // and the future ID for deduplication across batches.
      if (io.keepPixels === false) for (const entry of fresh) entry.pixels = new Uint8Array(0)
      await pending
      check()
      const send = async () => {
        if (prepared.length) {
          const ids = await io.upload(prepared, (sent) => {
            io.status(`正在保存图片 · ${settled + sent} / ${total}`)
          })
          if (ids.length !== missing.length || ids.some((id) => !id)) throw new Error('分块保存响应不完整')
          missing.forEach((entry, i) => { entry.id = ids[i] })
        }
        settled = scanned
        io.status(scanned === total ? '正在校验并保存图片…' : `正在保存图片 · ${settled} / ${total}`)
      }
      // Observe failures immediately, even while the next GPU map is pending.
      pending = send().catch((error: unknown) => { failed = { error } })
    }
  } finally {
    await pending
  }
  check()
  const pixels = new Map<string, DecodedTileSlice>()
  const slots: ImageSlot[] = positions.map(({ tx, ty, entry }) => {
    if (!entry.id) throw new Error(`缺少分块 ID：${tx},${ty}`)
    if (io.keepPixels !== false) pixels.set(entry.id, entry)
    return { tx, ty, tile_id: entry.id }
  })
  return { slots, pixels }
}
