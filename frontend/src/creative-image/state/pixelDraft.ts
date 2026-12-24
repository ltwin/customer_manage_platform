import { extendedAdjustment, isAdjustment } from './adjustment.ts'
import { imageCommandReader, type ImageLayer } from '../api.ts'
import { iterDirEntries, sanitizeSegment } from '../workers/opfs.ts'
import { StreamingPngEncoder } from '../workers/pngCodec.ts'
import { runTileTasks } from '../workers/tileTasks.ts'
import { localRaster, localRoots, localTileID, readBlock, tileBytes, TAB_SESSION_LOCK_PREFIX, type DraftCandidate, type LocalRaster,
  type LocalTile, type PixelBlock, type PixelDraft, type PixelDraftStore } from './localPixels.ts'

type Rect = Omit<LocalTile, 'block'>
type Asset<T> = { manifest: LocalRaster['manifest']; tiles: T[] }
type Legacy = { version: 1; commands: PixelDraft['commands']; assets: Record<string, Asset<Rect>> }
type Index = { version: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11; commands: PixelDraft['commands']; assets: Record<string,
  Asset<Rect & { hash: string }> & { deferred?: LocalRaster['deferred'] }>
  token: string; bytes: number; preview?: string }
type Dir = FileSystemDirectoryHandle
const indexName = 'pending.json'
const blockName = (key: string) => 'block-' + key
function blockKey(tile: LocalTile, typed: boolean) {
  if (!typed) return tile.block.hash
  return `${tile.format ?? 'rgba8'}-${tile.width}x${tile.height}-${tile.block.hash}`
}
const missing = (err: unknown) => err instanceof DOMException && err.name === 'NotFoundError'

async function replace(dir: Dir, name: string, data: string | Uint8Array) {
  const file = await dir.getFileHandle(name, { create: true })
  const out = await file.createWritable()
  try {
    await out.write(typeof data === 'string' ? data : data.buffer instanceof ArrayBuffer
      ? new Uint8Array(data.buffer, data.byteOffset, data.length) : data.slice())
    await out.close()
    return file
  } catch (error) {
    await out.abort().catch(() => {})
    throw error
  }
}

// Mark a journal containing the new rendering semantics before an older tab
// can claim it and replay a source as if it were a baked display raster.
function hasSampledLayer(command: PixelDraft['commands'][number]) {
  if (command.beforeState?.layers.some((layer) => layer.transform_source?.sampling)) return true
  return command.ops.some((op) => {
    if (op.op === 'set_layer_pixels') return !!op.transform_source?.sampling
    if (op.op === 'add_layers') return op.layers.some((layer) => layer.transform_source?.sampling)
    return op.op === 'merge_layers' && !!op.layer.transform_source?.sampling
  })
}

function hasMaskEditing(command: PixelDraft['commands'][number]) {
  const needsNewReader = (layer: ImageLayer) =>
    layer.mask || layer.clipped || layer.locked_transparency || layer.locked_pixels
  if (command.undoMerge || command.beforeState?.layers.some(needsNewReader)) return true
  return command.ops.some((op) => {
    if ('placements' in op && op.placements?.length) return true
    if (op.op === 'set_layer_mask' || op.op === 'set_mask_pixels') return true
    if (op.op === 'update_layers') return op.layers.some((patch) =>
      patch.mask_properties || patch.clipped !== undefined ||
      patch.locked_pixels !== undefined || patch.locked_transparency !== undefined)
    if (op.op === 'add_layers') return op.layers.some(needsNewReader)
    return op.op === 'merge_layers' && !!needsNewReader(op.layer)
  })
}

// Preserve the renderer capability before older tabs can claim the journal.
function requiresPaint(command: PixelDraft['commands'][number]) {
  return command.wireReader === 'paint-v1' || command.beforeState?.layers.some(l => l.paint_source || l.mask?.paint_source) ||
    command.ops.some(op => op.op === 'repaint_layer')
}

// Older readers must not replay a settings patch as ordinary attributes,
// even when the final operation removes the last adjustment from the tree.
function adjustmentVersion(command: PixelDraft['commands'][number]): number {
  let version = command.wireReader === 'adjustments-v2' ? 8 : 0
  const check = (layer: ImageLayer) => {
    if (layer.kind === 'adjustment') {
      if (!isAdjustment(layer.adjustment)) throw new Error('本地草稿的调整图层参数无效')
      version = Math.max(version, extendedAdjustment(layer.adjustment) ? 8 : 7)
    } else if (layer.adjustment !== undefined) throw new Error('本地草稿的图层类型无效')
  }
  command.beforeState?.layers.forEach(check)
  for (const op of [...command.ops, ...(command.wireOps ?? [])]) {
    if (op.op === 'add_layers') op.layers.forEach(check)
    if (op.op === 'merge_layers') check(op.layer)
    if (op.op === 'update_layers') for (const patch of op.layers) {
      if (patch.adjustment === undefined) continue
      if (!isAdjustment(patch.adjustment)) throw new Error('本地草稿的调整参数无效')
      version = Math.max(version, extendedAdjustment(patch.adjustment) ? 8 : 7)
    }
  }
  return version
}

async function indexOf(dir: Dir) {
  let file: File
  try {
    file = await (await dir.getFileHandle(indexName)).getFile()
  } catch (err) {
    if (missing(err)) return null
    throw err
  }
  if (!file.size) return null
  const index: Legacy | Index = JSON.parse(await file.text())
  if (![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].includes(index.version)) throw new Error('不支持的本地草稿版本')
  const token = index.version !== 1 ? index.token : file.lastModified + '-' + file.size
  return { index, updated: file.lastModified, token }
}

// A source-layer thumbnail, not a composited document preview. Sample only
// already-resident pixels and never make a draft depend on GPU readback.
function thumbnail(raster: LocalRaster) {
  if (raster.tiles.length !== raster.manifest.tiles.length) return
  const { bounds, tile_edge: edge, pixel_format: format } = raster.manifest
  const scale = Math.min(1, 96 / Math.max(bounds.width, bounds.height))
  const w = Math.max(1, Math.round(bounds.width * scale)), h = Math.max(1, Math.round(bounds.height * scale))
  const pixels = new Uint8Array(w * h * 4)
  const slots = new Map(raster.tiles.map((t) => [t.tx + ',' + t.ty, t]))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.floor(x * bounds.width / w), sy = Math.floor(y * bounds.height / h)
    const t = slots.get(Math.floor(sx / edge) + ',' + Math.floor(sy / edge))
    if (!t) continue
    if (!t.block.pixels) return
    const offset = (sy % edge) * t.width + sx % edge
    const dst = (y * w + x) * 4
    if (format === 'r8') {
      pixels.fill(t.block.pixels[offset]!, dst, dst + 3)
      pixels[dst + 3] = 255
    } else {
      pixels.set(t.block.pixels.subarray(offset * 4, offset * 4 + 4), dst)
    }
  }
  const png = new StreamingPngEncoder(w, h, 65536)
  png.pushStrip(pixels, h)
  return 'data:image/png;base64,' + btoa(String.fromCharCode(...png.finish()))
}

async function decode(dir: Dir, index: Legacy | Index): Promise<PixelDraft> {
  const rasters = new Map<string, LocalRaster>()
  if (index.version === 1) {
    for (const [root, meta] of Object.entries(index.assets)) {
      const raw = await (await dir.getFileHandle(sanitizeSegment(root))).getFile()
      const slices = []
      let offset = 0
      for (const rect of meta.tiles) {
        const end = offset + rect.width * rect.height * 4
        if (end > raw.size) throw new Error('本地像素不完整')
        slices.push({ ...rect, pixels: new Uint8Array(await raw.slice(offset, end).arrayBuffer()) })
        offset = end
      }
      if (offset !== raw.size || slices.length !== meta.manifest.tiles.length) throw new Error('本地像素清单不一致')
      const edge = meta.manifest.tile_edge === 256 ? 256 : 512
      rasters.set(root, await localRaster(meta.manifest.bounds, slices, edge, rasters.values()))
    }
  } else {
    const blocks = new Map<string, { block: PixelBlock; size: number; key: string }>()
    for (const [root, meta] of Object.entries(index.assets)) {
      const format = meta.manifest.pixel_format ?? 'rgba8'
      if (meta.tiles.length > meta.manifest.tiles.length ||
          (meta.tiles.length !== meta.manifest.tiles.length && (index.version < 6 || meta.deferred)) ||
          (format !== 'rgba8' && (format !== 'r8' || index.version < 5 || meta.deferred))) {
        throw new Error('本地像素清单不一致')
      }
      if (index.version >= 6 && !meta.deferred) {
        const { bounds, tile_edge: edge } = meta.manifest
        const seen = new Set<string>()
        for (const [i, slot] of meta.manifest.tiles.entries()) {
          const { tx, ty, tile_id: id } = slot
          const key = tx + ',' + ty
          if ((edge !== 256 && edge !== 512) || !Number.isInteger(tx) || !Number.isInteger(ty) ||
              tx < 0 || ty < 0 || tx * edge >= bounds.width || ty * edge >= bounds.height ||
              seen.has(key) || typeof id !== 'string' || !id || id.startsWith('local-') !== (i < meta.tiles.length)) {
            throw new Error('本地像素清单不一致')
          }
          seen.add(key)
        }
      }
      const tiles = meta.tiles.map(({ hash, ...rect }, i) => {
        const tile = { ...rect, format, block: { hash } }
        const size = tileBytes(tile)
        const key = blockKey(tile, index.version >= 5)
        const entry = blocks.get(key) ?? { block: tile.block, size, key }
        const slot = meta.manifest.tiles[i]!
        if (!/^[a-f0-9]{64}$/.test(hash) || size !== entry.size ||
          (rect.format !== undefined && rect.format !== format) ||
          ![rect.width, rect.height].every((n) => Number.isInteger(n) && n > 0 && n <= 512) ||
          slot.tx !== rect.tx || slot.ty !== rect.ty || slot.tile_id !== localTileID(hash, rect.width, rect.height, format)) {
          throw new Error('本地像素清单不一致')
        }
        blocks.set(key, entry)
        return { ...tile, block: entry.block }
      })
      const recipe = meta.deferred
      if (recipe) {
        const { output, transform, offset_x, offset_y, sourceRoot } = recipe
        const bounds = meta.manifest.bounds
        if (index.version < 3 || tiles.length || !sourceRoot || !output || !transform ||
          ![offset_x, offset_y, output.x, output.y, output.width, output.height].every(Number.isSafeInteger) ||
          ![transform.tx, transform.ty, transform.pivotX, transform.pivotY, transform.rotationRad,
            transform.scaleX, transform.scaleY].every(Number.isFinite) ||
          transform.scaleX <= 0 || transform.scaleY <= 0 || output.width < 1 || output.height < 1 ||
          output.width > 20000 || output.height > 20000 || output.width * output.height > 10240 ** 2 ||
          bounds.width !== output.width || bounds.height !== output.height ||
          bounds.x !== output.x - offset_x || bounds.y !== output.y - offset_y) {
          throw new Error('草稿变换参数无效')
        }
      }
      rasters.set(root, { manifest: meta.manifest, tiles, deferred: recipe })
    }
    // Validate every block before resuming a command, with bounded scratch space.
    await runTileTasks([...blocks.values()], 4, async ({ block, size, key }) => {
      block.file = await dir.getFileHandle(blockName(key))
      if ((await readBlock(block)).length !== size) throw new Error('本地像素不完整')
    })
  }
  for (const { deferred } of rasters.values()) {
    if (deferred?.sourceRoot.startsWith('local-')) {
      const source = rasters.get(deferred.sourceRoot)
      if (!source || source.deferred) throw new Error('草稿缺少变换原图')
    }
  }
  for (const cmd of index.commands) {
    if (cmd.evidence && (index.version < 9 || !cmd.evidence.encoded || !cmd.evidence.stageID || !cmd.evidence.sessionID ||
        !cmd.evidence.layerID || !['mask', 'image'].includes(cmd.evidence.face) || !cmd.evidence.readRevision || !cmd.evidence.revision))
      throw new Error('笔迹覆盖草稿无效')
    if (index.version < 11 && (cmd.wireReader === 'composite-v1' || cmd.beforeState?.composition)) throw new Error('工程素材的草稿版本无效')
    if (index.version < 10 && requiresPaint(cmd)) throw new Error('绘画图层的草稿版本无效')
    if (index.version < adjustmentVersion(cmd)) throw new Error('调整图层的草稿版本无效')
    if (cmd.wireReader !== undefined && !['affine-v1', 'masks-v1', 'adjustments-v1', 'adjustments-v2', 'paint-v1', 'composite-v1'].includes(cmd.wireReader))
      throw new Error('本地草稿的读取版本无效')
    // The file version covers the whole queue. An offline append can put
    // an older frozen request next to a new adjustment before its first retry.
    if (cmd.wireOps && !cmd.wireReader) {
      cmd.wireReader = imageCommandReader({ operations: cmd.wireOps, expected: cmd.expected }, 'masks-v1')
    }
    for (const root of localRoots(cmd.ops)) {
      if (!rasters.has(root)) throw new Error('草稿缺少本地像素清单')
    }
  }
  return { commands: index.commands, rasters }
}

export function pixelDraftStore(account: string, documentID: string): PixelDraftStore {
  let owner: string | undefined
  let release: (() => void) | undefined
  let bytes = 0, lowSpace = false
  let preview: string | undefined
  let previewRoot: string | undefined
  const known = new Map<string, FileSystemFileHandle>()
  const backed = new Map<string, WeakRef<PixelBlock>>()
  let garbage: Set<string> | undefined
  let typed = false
  async function directory(tab?: string, create = false) {
    let dir = await navigator.storage.getDirectory()
    const parts = ['creative-image', 'draft-v1', account, documentID]
    if (tab) parts.push(tab)
    for (const part of parts) dir = await dir.getDirectoryHandle(sanitizeSegment(part), { create })
    return dir
  }

  async function load(dir: Dir, index: Legacy | Index) {
    const draft = await decode(dir, index)
    known.clear()
    backed.clear()
    typed = index.version >= 5
    for (const { tiles } of draft.rasters.values()) for (const tile of tiles) {
      const { block } = tile
      if (block.file) {
        const key = blockKey(tile, typed)
        known.set(key, block.file)
        backed.set(key, new WeakRef(block))
      }
    }
    bytes = sizeOf(index)
    preview = index.version !== 1 ? index.preview : undefined
    previewRoot = Object.keys(index.assets)[0]
    return draft
  }

  function sizeOf(index: Legacy | Index) {
    return index.version !== 1 ? index.bytes : Object.values(index.assets)
      .reduce((sum, asset) => sum + asset.tiles.reduce((n, t) => n + tileBytes(t), 0), 0)
  }

  return {
    usage: () => ({ bytes, lowSpace }),
    release: () => release?.(),
    // Only inspect the journal while holding the departed editor's lock.
    // Do not decode pixels, claim the draft or prune undo files here.
    async hasPending(tab) {
      if (!navigator.storage?.getDirectory) return true
      let dir: Dir
      try { dir = await directory(tab) } catch (err) {
        if (missing(err)) return false
        throw err
      }
      const saved = await indexOf(dir)
      return !!saved?.index.commands.length
    },
    async read(tab) {
      if (!navigator.storage?.getDirectory) return null
      let dir: Dir
      try {
        dir = await directory(tab)
      } catch (err) {
        if (missing(err)) return null
        throw err
      }
      const saved = await indexOf(dir)
      if (saved?.index.commands.length) return load(dir, saved.index)
      // A previous session can leave an empty journal and undo-only blocks.
      // This tab already holds its own exclusive lease.
      if (saved) await (await directory()).removeEntry(tab, { recursive: true }).catch(() => {})
      return null
    },
    async candidates(tab) {
      if (!navigator.storage?.getDirectory || !navigator.locks?.query) return []
      const held = new Set((await navigator.locks.query()).held?.map((lock) => lock.name))
      if (!held.has(TAB_SESSION_LOCK_PREFIX + tab)) return []
      let parent: Dir
      try { parent = await directory() } catch (err) {
        if (missing(err)) return []
        throw err
      }
      const result: DraftCandidate[] = []
      for (const [id, handle] of await iterDirEntries(parent)) {
        if (handle.kind !== 'directory' || id === tab || held.has(TAB_SESSION_LOCK_PREFIX + id)) continue
        const saved = await indexOf(handle as Dir).catch(() => null)
        if (!saved) continue
        if (!saved.index.commands.length) {
          // A crash after committing an empty index can interrupt GC. Never
          // clean a reopened owner or a directory whose index changed.
          await navigator.locks.request(TAB_SESSION_LOCK_PREFIX + id, { ifAvailable: true }, async (lock) => {
            if (!lock) return
            const current = await indexOf(handle as Dir)
            if (current?.token === saved.token && !current.index.commands.length) {
              await parent.removeEntry(id, { recursive: true })
            }
          }).catch(() => {})
          continue
        }
        const { index, updated, token } = saved
        result.push({ tab: id, token, updated, count: index.commands.length, bytes: sizeOf(index),
          label: index.commands.at(-1)!.label, preview: index.version !== 1 ? index.preview : undefined })
      }
      return result.sort((a, b) => b.updated - a.updated)
    },
    async claim(candidate, discard) {
      // Recheck both ownership and index generation under the same Web Lock as
      // an ordinary tab. Continue in place: copying a large directory is neither
      // atomic nor safe when storage is nearly full.
      if (owner || !navigator.locks) throw new Error('当前无法接管草稿')
      return new Promise<PixelDraft | null>((resolve, reject) => {
        void navigator.locks.request(TAB_SESSION_LOCK_PREFIX + candidate.tab, { ifAvailable: true }, async (lock) => {
          if (!lock) throw new Error('草稿已由其他标签页接管')
          const dir = await directory(candidate.tab)
          const saved = await indexOf(dir)
          if (!saved?.index.commands.length || saved.token !== candidate.token) throw new Error('草稿已更新，请重新打开文档')
          if (discard) {
            await (await directory()).removeEntry(candidate.tab, { recursive: true })
            resolve(null)
            return
          }
          const draft = await load(dir, saved.index)
          owner = candidate.tab
          await new Promise<void>((unlock) => {
            release = unlock
            resolve(draft)
          })
        }).catch(reject)
      })
    },
    async write(tab, { commands, rasters, retained }) {
      const dir = await directory(owner ?? tab, true)
      if (!garbage) garbage = new Set((await iterDirEntries(dir)).map(([name]) => name)
        .filter((name) => /^(block-((rgba8|r8)-\d+x\d+-)?[a-f0-9]{64}|local-[a-f0-9-]+)$/.test(name)))
      // Once a journal uses v5 names, keep them stable through later edits.
      const patched = [...rasters.values()].some(raster => raster.tiles.length !== raster.manifest.tiles.length)
      const adjustments = commands.reduce((v, cmd) => Math.max(v, adjustmentVersion(cmd)), 0)
      const painting = commands.some(requiresPaint)
      typed ||= painting || commands.some(c => c.evidence) || adjustments > 0 || patched || commands.some(hasMaskEditing) || [...rasters.values(), ...(retained ?? [])]
        .some((raster) => raster.manifest.pixel_format === 'r8')
      const keyOf = (tile: LocalTile) => blockKey(tile, typed)
      const assets: Index['assets'] = {}
      const blocks = new Map<string, LocalTile>()
      for (const [root, raster] of rasters) {
        assets[root] = { manifest: raster.manifest, deferred: raster.deferred, tiles: raster.tiles.map(({ block, ...rect }) =>
          ({ ...rect, hash: block.hash })) }
        for (const tile of raster.tiles) blocks.set(keyOf(tile), tile)
      }
      const first = [...rasters].find(([, raster]) => !raster.deferred)?.[0]
      if (first !== previewRoot || !preview) {
        previewRoot = first
        preview = first ? thumbnail(rasters.get(first)!) : undefined
      }
      const size = [...blocks.values()].reduce((n, t) => n + tileBytes(t), 0)
      const fresh = [...blocks.values()].filter((t) => !known.has(keyOf(t)))
      const estimate = await navigator.storage.estimate?.().catch(() => undefined)
      const required = fresh.reduce((n, t) => n + tileBytes(t), 0)
      lowSpace = !!estimate?.quota && estimate.quota - (estimate.usage ?? 0) < required + 64 * 1024 ** 2
      const writeBlock = async (tile: LocalTile) => {
        const key = keyOf(tile)
        const name = blockName(key)
        garbage!.add(name)
        const file = await replace(dir, name, await readBlock(tile.block))
        known.set(key, file)
      }
      await runTileTasks(fresh, 4, writeBlock)
      const composite = commands.some(c => c.wireReader === 'composite-v1' || c.beforeState?.composition)
      const version = composite ? 11 : painting ? 10 : commands.some(c => c.evidence) ? 9 : adjustments === 8 ? 8 : adjustments ? 7 : patched ? 6 : typed ? 5 : commands.some(hasSampledLayer) ? 4 : Object.values(assets).some((asset) => asset.deferred) ? 3 : 2
      // A drawing draft needs the original pixels and masks. Copying the
      // entire material directory into every stroke would exhaust local disk.
      const journal = composite ? commands.map(cmd => {
        if (!cmd.beforeState?.composition) return cmd
        const beforeState = { ...cmd.beforeState }
        delete beforeState.composition
        return { ...cmd, beforeState, wireReader: cmd.wireReader ?? 'composite-v1' as const }
      }) : commands
      const index: Index = { version, token: crypto.randomUUID(), commands: journal, assets, bytes: size, preview }
      await replace(dir, indexName, JSON.stringify(index))
      bytes = size
      // A rapid edit can supersede a raster before the next snapshot. Cache
      // its blocks only after the recoverable state is committed. No history
      // references go into the index, and a cache miss leaves its RAM pinned.
      if (retained?.length && !lowSpace) {
        const extra = new Map<string, LocalTile>()
        for (const raster of retained) for (const tile of raster.tiles) {
          if (!known.has(keyOf(tile))) extra.set(keyOf(tile), tile)
        }
        const need = [...extra.values()].reduce((n, t) => n + tileBytes(t), 0)
        if (!estimate?.quota || estimate.quota - (estimate.usage ?? 0) >= required + need + 64 * 1024 ** 2) {
          await runTileTasks([...extra.values()], 4, writeBlock).catch(() => { lowSpace = true })
        } else lowSpace = true
      }
      const keep = new Set<string>()
      for (const { tiles } of [...rasters.values(), ...(retained ?? [])]) for (const tile of tiles) {
        const key = keyOf(tile)
        const { block } = tile
        if (known.has(key)) {
          block.file = known.get(key)
          if (backed.get(key)?.deref() !== block) backed.set(key, new WeakRef(block))
          keep.add(blockName(key))
        } else if (block.file) {
          // An older undo-only block may remain on disk during a low-space v5 migration.
          keep.add(block.file.name)
        }
      }
      for (const name of garbage) {
        if (keep.has(name)) continue
        const key = name.slice('block-'.length)
        const cached = backed.get(key)?.deref()
        if (cached && cached.file === known.get(key)) cached.file = undefined
        backed.delete(key)
        try { await dir.removeEntry(name) } catch (err) { if (!missing(err)) continue }
        garbage.delete(name)
        known.delete(key)
      }
      if (owner && !commands.length && !keep.size) {
        // Subsequent edits belong to the current tab. Do not hold the old
        // tab's other documents hostage after this draft is synchronized.
        release?.()
        owner = release = garbage = undefined
        known.clear()
        backed.clear()
      }
    },
  }
}
