/// <reference lib="webworker" />
import { downsampleRgbaToMip } from './mip.ts'
import { decodeLti1, decodeLti1Sync, encodeLti1, encodeLti1Sync, type DecodedLti1Tile } from './lti1.ts'
import { createMemoryOpfsBackend, createNativeOpfsBackend, type OpfsBackend } from './opfs.ts'
import { LTI1_HEADER_SIZE, type TileWorkerRequest, type TileWorkerResponse } from './protocol.ts'

const opfs: OpfsBackend = createNativeOpfsBackend() ?? createMemoryOpfsBackend()

function respond(msg: TileWorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer)
}

self.onmessage = async (event: MessageEvent<TileWorkerRequest>) => {
  const req = event.data
  try {
    switch (req.op) {
      case 'compressTile': {
        const wire = encodeLti1Sync(req.pixels, req.width, req.height, 'rgba8')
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

      case 'fetchAndDecodeTile': {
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
        if (!decoded) {
          if (!req.url) throw new Error('部分原图分块尚未缓存，请联网后重试')
          const res = await fetch(req.url, { credentials: 'omit' })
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
        let outPixels = decoded.pixels
        let outWidth = decoded.width
        let outHeight = decoded.height
        if (req.downsampleMip && req.downsampleMip > 0 && decoded.format === 'rgba8') {
          const ds = downsampleRgbaToMip(outPixels, outWidth, outHeight, req.downsampleMip)
          outPixels = ds.pixels
          outWidth = ds.width
          outHeight = ds.height
        }
        respond(
          {
            id: req.id,
            ok: true,
            op: 'fetchAndDecodeTile',
            pixels: outPixels,
            width: outWidth,
            height: outHeight,
            format: decoded.format,
            sha256: '',
            fromCleanCache,
          },
          [outPixels.buffer],
        )
        // Populate clean OPFS cache asynchronously after delivering decoded pixels to GPU.
        if (!fromCleanCache && req.cleanCache && wire) {
          void opfs.putClean(req.cleanCache, wire).catch(() => {})
        }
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
  }
}
