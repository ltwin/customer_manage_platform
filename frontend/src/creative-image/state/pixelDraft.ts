import { sanitizeSegment } from '../workers/opfs.ts'
import type { DecodedTileSlice } from './imageDecode.ts'
import type { LocalRaster, PixelDraft, PixelDraftStore } from './localPixels.ts'

type RasterIndex = {
  manifest: LocalRaster['manifest']
  tiles: Omit<DecodedTileSlice, 'pixels'>[]
}
type Index = { version: 1; commands: PixelDraft['commands']; assets: Record<string, RasterIndex> }

// Atomic OPFS replacement on close. Publish the index last so an interrupted
// raster write can never make a partial edit eligible for recovery.
async function replace(dir: FileSystemDirectoryHandle, name: string, write: (out: FileSystemWritableFileStream) => Promise<void>) {
  const out = await (await dir.getFileHandle(name, { create: true })).createWritable()
  try {
    await write(out)
    await out.close()
  } catch (error) {
    await out.abort().catch(() => {})
    throw error
  }
}

export function pixelDraftStore(account: string, documentID: string): PixelDraftStore {
  async function directory(tab: string, create: boolean) {
    let dir = await navigator.storage.getDirectory()
    for (const part of ['creative-image', 'draft-v1', account, documentID, tab]) {
      dir = await dir.getDirectoryHandle(sanitizeSegment(part), { create })
    }
    return dir
  }
  const written = new Set<string>()
  return {
    async read(tab) {
      if (!navigator.storage?.getDirectory) return null
      let file: File
      let dir: FileSystemDirectoryHandle
      try {
        dir = await directory(tab, false)
        file = await (await dir.getFileHandle('pending.json')).getFile()
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotFoundError') return null
        throw error
      }
      if (!file.size) return null
      const index: Index = JSON.parse(await file.text())
      if (index.version !== 1) throw new Error('不支持的本地草稿版本')
      const rasters = new Map<string, LocalRaster>()
      for (const [root, meta] of Object.entries(index.assets)) {
        const raw = await (await dir.getFileHandle(sanitizeSegment(root))).getFile()
        const tiles: DecodedTileSlice[] = []
        let offset = 0
        for (const rect of meta.tiles) {
          const end = offset + rect.width * rect.height * 4
          if (end > raw.size) throw new Error('本地像素不完整')
          const pixels = new Uint8Array(await raw.slice(offset, end).arrayBuffer())
          tiles.push({ ...rect, pixels })
          offset = end
        }
        if (offset !== raw.size || tiles.length !== meta.manifest.tiles.length) throw new Error('本地像素清单不一致')
        rasters.set(root, { manifest: meta.manifest, tiles })
        written.add(root)
      }
      return { commands: index.commands, rasters }
    },
    async write(tab, { commands, rasters }) {
      const dir = await directory(tab, true)
      const assets: Index['assets'] = {}
      for (const [root, raster] of rasters) {
        if (!written.has(root)) {
          await replace(dir, sanitizeSegment(root), async (out) => {
            for (const { pixels } of raster.tiles) {
              await out.write(pixels.buffer instanceof ArrayBuffer
                ? new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.length) : pixels.slice())
            }
          })
          written.add(root)
        }
        assets[root] = { manifest: raster.manifest,
          tiles: raster.tiles.map(({ tx, ty, width, height }) => ({ tx, ty, width, height })) }
      }
      const index: Index = { version: 1, commands, assets }
      await replace(dir, 'pending.json', (out) => out.write(JSON.stringify(index)))
      for (const root of written) {
        if (rasters.has(root)) continue
        await dir.removeEntry(sanitizeSegment(root)).catch(() => {})
        written.delete(root)
      }
    },
  }
}
