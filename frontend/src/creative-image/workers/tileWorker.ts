import { accumulateChanges, resolvePixels } from './pixelResolution.ts'
import { bucketCoverage } from './bucket.ts'
import { applySelection } from '../state/selection.ts'
/// <reference lib="webworker" />
import { downsampleR8ToMip, downsampleRgbaToMip } from './mip.ts'
import { decodeLti1, decodeLti1Sync, encodeLti1, encodeLti1Sync, type DecodedLti1Tile } from './lti1.ts'
import { coarseWriteBudget, createMemoryOpfsBackend, createNativeOpfsBackend, type OpfsBackend } from './opfs.ts'
import { LTI1_HEADER_SIZE, type TileWorkerRequest, type TileWorkerResponse } from './protocol.ts'

let activeRead: { id: number; controller: AbortController } | undefined
const allowCoarseWrite = coarseWriteBudget()
const opfs: OpfsBackend = createNativeOpfsBackend() ?? createMemoryOpfsBackend()

function respond(msg: TileWorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer)
}

self.onmessage = async (event: MessageEvent<TileWorkerRequest>) => {
  const req = event.data
  try {
    switch (req.op) {
      case 'resolvePixels': {
        const result = resolvePixels(req.input, true)
        respond({ id: req.id, ok: true, op: req.op, result }, [result.pixels.buffer, result.conflicts.buffer])
        return
      }
      case 'accumulateChanges': {
        const result = accumulateChanges(req.input)
        respond({ id: req.id, ok: true, op: req.op, result }, [result.buffer])
        return
      }
      case 'bucket': {
        const result = bucketCoverage(req.input)
        respond({ id: req.id, ok: true, op: 'bucket', result }, Array.from(result.values(), (tile) => tile.buffer))
        return
      }
      case 'select': {
        const result = applySelection(req.old, req.size, req.command)
        const transfers: Transferable[] = []
        for (const tile of result.tiles.values()) if (typeof tile !== 'number') transfers.push(tile.buffer)
        respond({ id: req.id, ok: true, op: 'select', result }, transfers)
        return
      }
      case 'compressTile': {
        const wire = encodeLti1Sync(req.pixels, req.width, req.height, req.format ?? 'rgba8')
        respond({ id: req.id, ok: true, op: 'compressTile', wire }, [wire.buffer])
        return
      }

      case 'encodeTile': {
        const encoded = await encodeLti1(req.pixels, req.width, req.height, req.format)
        if (req.opfs) {
          await opfs.putDirty(req.opfs, encoded.wire)
        }
        respond(
          {
            id: req.id,
            ok: true,
            op: 'encodeTile',
            wire: encoded.wire,
            sha256: encoded.sha256,
            declaredSize: encoded.declaredSize,
          },
          [encoded.wire.buffer],
        )
        return
      }

      case 'decodeTile': {
        const decoded = await decodeLti1(req.wire, {
          width: req.expectedWidth,
          height: req.expectedHeight,
          format: req.expectedFormat,
        })
        if (req.cleanCache) {
          await opfs.putClean(req.cleanCache, req.wire).catch(() => {})
        }
        respond(
          {
            id: req.id,
            ok: true,
            op: 'decodeTile',
            pixels: decoded.pixels,
            width: decoded.width,
            height: decoded.height,
            format: decoded.format,
            sha256: decoded.sha256,
            fromCleanCache: false,
          },
          [decoded.pixels.buffer],
        )
        return
      }

      case 'cacheViewportMip': {
        if (req.key.mip >= 2) {
          const wire = encodeLti1Sync(req.pixels, req.width, req.height, req.format)
          await opfs.putClean(req.key, wire)
        }
        respond({ id: req.id, ok: true, op: req.op })
        return
      }
      case 'cancelFetch': {
        if (activeRead?.id === req.id) activeRead.controller.abort()
        return // The original task replies once, after cleanup.
      }
      case 'fetchAndDecodeTile': {
        const controller = new AbortController()
        activeRead = { id: req.id, controller }
        const mip = req.downsampleMip ?? 0
        const reduced = mip >= 2 && req.cleanCache ? { ...req.cleanCache, mip: 2 } : undefined
        let fromCleanCache = false
        let wire: Uint8Array | null = null
        let decoded: Omit<DecodedLti1Tile, 'sha256'> | null = null
        if (req.cleanCache) {
          const cachedWire = await opfs.getClean(req.cleanCache).catch(() => null)
          if (cachedWire && cachedWire.byteLength > LTI1_HEADER_SIZE) {
            try {
              decoded = decodeLti1Sync(cachedWire, {
                width: req.expectedWidth,
                height: req.expectedHeight,
                format: req.expectedFormat,
              })
              fromCleanCache = true
            } catch {
              // Concurrent clean-cache write or partial OPFS file: cleanly fall back to network fetch.
              decoded = null
            }
          }
        }
        // Fit-to-window scans can exceed the full-resolution cache budget.
        // Never lend a reduced tile to picking, editing or exact export.
        if (!decoded && reduced) {
          // A quarter-size tile can also supply the Layers panel (m3).
          // Keep the old exact-level lookup for imports and existing caches.
          for (const level of mip === 2 ? [2] : [2, mip]) {
            const cached = await opfs.getClean({ ...reduced, mip: level }).catch(() => null)
            if (!cached) continue
            const dimension = (n?: number) => n === undefined ? undefined : Math.ceil(n / (1 << level))
            try {
              const tile = decodeLti1Sync(cached, {
                width: dimension(req.expectedWidth), height: dimension(req.expectedHeight), format: req.expectedFormat,
              })
              const downsample = tile.format === 'r8' ? downsampleR8ToMip : downsampleRgbaToMip
              const out = downsample(tile.pixels, tile.width, tile.height, mip - level)
              respond({ id: req.id, ok: true, op: req.op, ...out, format: tile.format, sha256: '', fromCleanCache: true },
                [out.pixels.buffer])
              return
            } catch {
              // A partial or outdated entry is a cache miss.
            }
          }
        }
        controller.signal.throwIfAborted()
        if (!decoded) {
          if (!req.url) throw new Error('部分原图分块尚未缓存，请联网后重试')
          const res = await fetch(req.url, { credentials: 'omit', signal: controller.signal })
          if (!res.ok) {
            throw new Error(`Tile fetch failed (${res.status})`)
          }
          wire = new Uint8Array(await res.arrayBuffer())
          decoded = decodeLti1Sync(wire, {
            width: req.expectedWidth,
            height: req.expectedHeight,
            format: req.expectedFormat,
          })
        }
        // When a thumbnail downloads an original past the full-size
        // budget, keep m2 instead of m3. A 1600px card from an 8K document
        // needs this exact intermediate level. One entry, same disk reserve.
        const downsample = decoded.format === 'r8' ? downsampleR8ToMip : downsampleRgbaToMip
        const level = reduced ? 2 : mip
        const tile = downsample(decoded.pixels, decoded.width, decoded.height, level)
        if (!fromCleanCache && req.cleanCache && wire) {
          if (!mip || allowCoarseWrite(wire.byteLength, performance.now())) {
            void opfs.putClean(req.cleanCache, wire).catch(() => {})
          } else if (reduced) {
            const compact = encodeLti1Sync(tile.pixels, tile.width, tile.height, decoded.format)
            void opfs.putClean(reduced, compact).catch(() => {})
          }
        }
        const out = downsample(tile.pixels, tile.width, tile.height, mip - level)
        respond(
          {
            id: req.id,
            ok: true,
            op: 'fetchAndDecodeTile',
            ...out,
            format: decoded.format,
            sha256: '',
            fromCleanCache,
          },
          [out.pixels.buffer],
        )
        return
      }

      case 'putOpfsDirty': {
        await opfs.putDirty(req.key, req.wire)
        respond({ id: req.id, ok: true, op: 'putOpfsDirty' })
        return
      }

      case 'putOpfsOpMeta': {
        await opfs.putOpMeta?.(req.accountID, req.documentID, req.tabSessionID, req.operationID, req.meta)
        respond({ id: req.id, ok: true, op: 'putOpfsOpMeta' })
        return
      }

      case 'getOpfsDirty': {
        const wire = await opfs.getDirty(req.key)
        respond(
          { id: req.id, ok: true, op: 'getOpfsDirty', wire },
          wire ? [wire.buffer] : [],
        )
        return
      }

      case 'deleteOpfsOperation': {
        await opfs.deleteOperation(req.accountID, req.documentID, req.tabSessionID, req.operationID)
        respond({ id: req.id, ok: true, op: 'deleteOpfsOperation' })
        return
      }

      case 'listOpfsDirty': {
        const entries = await opfs.listDirty(req.accountID, req.documentID, req.tabSessionID)
        respond(
          { id: req.id, ok: true, op: 'listOpfsDirty', entries },
          entries.map((e) => e.wire.buffer),
        )
        return
      }

      case 'clearAccountCleanCache': {
        await opfs.clearAccountClean(req.accountID)
        respond({ id: req.id, ok: true, op: 'clearAccountCleanCache' })
        return
      }
    }
  } catch (err) {
    respond({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    })
  } finally {
    if (req.op === 'fetchAndDecodeTile' && activeRead?.id === req.id) activeRead = undefined
  }
}
