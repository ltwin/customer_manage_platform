import type { ImageCanvas, ImageLayer, ImageManifest, ImageState } from '../api.ts'
import { crc32, sha256Hex } from '../workers/lti1.ts'
import { iterDirEntries, sanitizeSegment } from '../workers/opfs.ts'
import { rasterThumbnail, thumbnailMatrix } from './layerThumbnail.ts'
import { readBlock, type LocalRaster, type LocalTile } from './localPixels.ts'
import { samplingPlan } from './placement.ts'

// These are unblended layer faces, not the composited document preview. Only
// inputs to their projection belong in the cache key. In particular, a rename,
// visibility toggle, reorder, or mask edit must not invalidate the image.
export function thumbnailPlan(layer: ImageLayer, canvas: ImageCanvas, mask: boolean) {
  const source = !mask && layer.transform_source?.sampling ? samplingPlan(layer.transform_source) : undefined
  const root = mask ? layer.mask?.manifest_root_id : (source?.sourceRoot ?? layer.manifest_root_id)
  const background: 0 | 255 | null = mask ? (layer.mask?.default_fill === 'white' ? 255 : 0) : null
  const { width, height } = canvas
  const scale = Math.min(88 / width, 64 / height)
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const matrix = thumbnailMatrix(
    layer.offset_x + (source ? layer.pixel_bounds.x : 0),
    layer.offset_y + (source ? layer.pixel_bounds.y : 0),
    source,
  )
  const signature = JSON.stringify([width, height, w, h, matrix, background])
  return { root, signature, matrix, background, width, height, w, h }
}

type Plan = ReturnType<typeof thumbnailPlan>
type Pixels = Uint8ClampedArray<ArrayBuffer>
type Entry = { root: string; signature: string; pixels: Promise<Pixels> }
type Store = {
  get(key: string): Promise<Uint8Array | undefined>
  put(key: string, bytes: Uint8Array): Promise<void>
}

const diskLimit = 1024 // At most 22 KiB per face. Trim in batches, outside the edit path.
async function prune(dir: FileSystemDirectoryHandle) {
  const files = (await iterDirEntries(dir)).filter(([, f]) => f.kind === 'file')
  if (files.length <= diskLimit) return
  const ages: { name: string; time: number }[] = []
  for (const [name, handle] of files) {
    const file = await (handle as FileSystemFileHandle).getFile().catch(() => null)
    if (file) ages.push({ name, time: file.lastModified })
  }
  ages.sort((a, b) => b.time - a.time)
  for (const { name } of ages.slice(diskLimit - 128)) await dir.removeEntry(name).catch(() => {})
}

function thumbnailStore(account: string): Store | undefined {
  if (!account || typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return
  // Keep this inside the existing purgeable clean-cache tree. Never touch
  // the dirty or recoverable draft directories on a miss or quota failure.
  let dir: Promise<FileSystemDirectoryHandle> | undefined
  const directory = () =>
    (dir ??= (async () => {
      let current = await navigator.storage.getDirectory()
      for (const part of ['creative-image', 'clean', sanitizeSegment(account), 'thumbnails-v1']) {
        current = await current.getDirectoryHandle(part, { create: true })
      }
      return current
    })())
  // The entire clean tree can disappear while this session is open. Share
  // reopen work among concurrent requests, and never discard a newer handle
  // after an earlier request failed. A fresh file miss or quota error is final.
  async function access<T>(write: boolean, run: (folder: FileSystemDirectoryHandle) => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
      const reused = !!dir
      const opening = directory()
      let ready = false
      try {
        const folder = await opening
        ready = true
        return await run(folder)
      } catch (err) {
        const missing = err instanceof DOMException && err.name === 'NotFoundError'
        if (ready && !write && missing && (!reused || attempt > 0)) return
        const stale = missing || (err instanceof DOMException && err.name === 'InvalidStateError')
        if (dir === opening && (!ready || stale)) dir = undefined
        if (attempt > 0 || !stale) throw err
      }
    }
  }

  let written = 0
  return {
    get(key) {
      return access(false, async (folder) => {
        const handle = await folder.getFileHandle(key)
        const file = await handle.getFile()
        if (file.size > 88 * 64 * 4 + 4) return
        return new Uint8Array(await file.arrayBuffer())
      })
    },
    async put(key, bytes) {
      await access(true, async (folder) => {
        const handle = await folder.getFileHandle(key, { create: true })
        const stream = await handle.createWritable()
        try {
          await stream.write(new Uint8Array(bytes))
          await stream.close()
        } catch (err) {
          await stream.abort().catch(() => {})
          throw err
        }
        if (written++ % 64 === 0) void prune(folder).catch(() => {})
      })
    },
  }
}

export class LayerThumbnailCache {
  private readonly entries = new Map<string, Entry>()
  private readonly writes = new Set<Promise<void>>()
  private readonly store?: Store
  private readonly scope: string

  constructor(account: string, documentID: string, store = thumbnailStore(account)) {
    this.scope = JSON.stringify([account, documentID])
    this.store = store
  }

  private filename(key: string) {
    return sha256Hex(new TextEncoder().encode(this.scope + key))
  }

  private remember(entry: Entry, write: boolean) {
    const key = entry.root + ':' + entry.signature
    this.entries.set(key, entry)
    if (this.entries.size > 256) this.entries.delete(this.entries.keys().next().value!)
    void entry.pixels.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key)
    })
    const store = this.store
    if (!write || !store || entry.root.startsWith('local-')) return
    const task = entry.pixels
      .then(async (pixels) => {
        const bytes = new Uint8Array(pixels.length + 4)
        bytes.set(pixels, 4)
        new DataView(bytes.buffer).setUint32(0, crc32(bytes.subarray(4)))
        await store.put(await this.filename(key), bytes)
      })
      .catch(() => {})
    this.writes.add(task)
    void task.then(() => this.writes.delete(task))
  }

  async lookup({ root, signature, w, h }: Plan) {
    if (!root) return
    const key = root + ':' + signature
    const entry = this.entries.get(key)
    if (entry) {
      this.entries.delete(key)
      this.entries.set(key, entry)
      const pixels = await entry.pixels.catch(() => undefined)
      if (pixels) return { pixels, source: 'memory' as const }
    }
    if (!this.store || root.startsWith('local-')) return
    try {
      const bytes = await this.store.get(await this.filename(key))
      if (!bytes || bytes.byteLength !== w * h * 4 + 4) return
      if (new DataView(bytes.buffer, bytes.byteOffset).getUint32(0) !== crc32(bytes.subarray(4))) return
      const pixels = new Uint8ClampedArray(bytes.subarray(4))
      this.remember({ root, signature, pixels: Promise.resolve(pixels) }, false)
      return { pixels, source: 'disk' as const }
    } catch {
      // Missing, evicted, corrupt or unavailable storage is just a cache miss.
      return
    }
  }

  save({ root, signature }: Plan, pixels: Pixels) {
    if (root && !this.entries.has(root + ':' + signature)) {
      this.remember({ root, signature, pixels: Promise.resolve(pixels) }, true)
    }
  }

  // At commit time the decoded import/edit blocks are already in RAM. Build
  // even a collapsed layer's preview before OPFS can evict its source pixels.
  prepare(state: ImageState, rasters: ReadonlyMap<string, LocalRaster>, roots?: ReadonlySet<string>,
    previous?: { state: ImageState; manifests: ReadonlyMap<string, ImageManifest> }) {
    for (const layer of state.layers) {
      for (const mask of [false, true]) {
        const root = mask ? layer.mask?.manifest_root_id : layer.manifest_root_id
        if (!root || (roots && !roots.has(root))) continue
        const raster = rasters.get(root)
        if (!raster || raster.deferred) continue
        const plan = thumbnailPlan(layer, state.canvas, mask)
        if (plan.root !== root || this.entries.has(root + ':' + plan.signature)) continue
        // A sparse edit retains remote slots without staging their bytes.
        // Match by location so publication order cannot swap samples.
        const stride = Math.ceil(raster.manifest.bounds.width / raster.manifest.tile_edge)
        const bySlot = new Map(raster.tiles.map((t) => [t.ty * stride + t.tx, t]))
        const tiles = new Map<string, LocalTile>()
        for (const slot of raster.manifest.tiles) {
          const tile = bySlot.get(slot.ty * stride + slot.tx)
          if (tile) tiles.set(slot.tile_id, tile)
        }
        const old = previous?.state.layers.find(l => l.id === layer.id)
        const prior = previous && old && thumbnailPlan(old, previous.state.canvas, mask)
        const original = prior?.root && previous?.manifests.get(prior.root)
        const reuse = original && prior?.signature === plan.signature && prior.root !== root
          ? this.lookup(prior).then(hit => hit && ({ manifest: original, pixels: hit.pixels }))
          : undefined
        const render = (seed?: Awaited<typeof reuse>) => rasterThumbnail(
          plan,
          plan.w,
          plan.h,
          raster.manifest,
          plan.matrix,
          plan.background,
          async (id) => {
            const tile = tiles.get(id)
            if (!tile) throw new Error('缩略图需按需读取原始分块')
            return {
              pixels: tile.block.pixels ?? await readBlock(tile.block),
              width: tile.width,
              height: tile.height,
              format: raster.manifest.pixel_format,
            }
          },
          new AbortController().signal,
          undefined,
          seed,
        )
        this.remember({ root, signature: plan.signature, pixels: reuse ? reuse.then(render) : render() }, false)
      }
    }
  }

  // Publication changes tile names and the manifest ID, not the sampled
  // content. Transfer the promise too if saving beats the last sample.
  promote(local: string, published: string) {
    for (const entry of [...this.entries.values()]) {
      if (entry.root === local && !this.entries.has(published + ':' + entry.signature)) {
        this.remember({ ...entry, root: published }, true)
      }
    }
  }

  async flush() {
    await Promise.all(this.writes)
  }
}
