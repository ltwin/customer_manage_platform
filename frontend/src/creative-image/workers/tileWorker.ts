/// <reference lib="webworker" />
import { decodeLti1, encodeLti1 } from './lti1.ts'
import { createMemoryOpfsBackend, createNativeOpfsBackend, type OpfsBackend } from './opfs.ts'
import type { TileWorkerRequest, TileWorkerResponse } from './protocol.ts'

const opfs: OpfsBackend = createNativeOpfsBackend() ?? createMemoryOpfsBackend()

function respond(msg: TileWorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer)
}

self.onmessage = async (event: MessageEvent<TileWorkerRequest>) => {
  const req = event.data
  try {
    switch (req.op) {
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
        if (req.cleanCache) {
          wire = await opfs.getClean(req.cleanCache).catch(() => null)
          if (wire) fromCleanCache = true
        }
        if (!wire) {
          const res = await fetch(req.url, { credentials: 'omit' })
          if (!res.ok) {
            throw new Error(`Tile fetch failed (${res.status})`)
          }
          wire = new Uint8Array(await res.arrayBuffer())
          if (req.cleanCache) {
            await opfs.putClean(req.cleanCache, wire).catch(() => {})
          }
        }
        const decoded = await decodeLti1(wire, {
          width: req.expectedWidth,
          height: req.expectedHeight,
          format: req.expectedFormat,
        })
        respond(
          {
            id: req.id,
            ok: true,
            op: 'fetchAndDecodeTile',
            pixels: decoded.pixels,
            width: decoded.width,
            height: decoded.height,
            format: decoded.format,
            sha256: decoded.sha256,
            fromCleanCache,
          },
          [decoded.pixels.buffer],
        )
        return
      }

      case 'putOpfsDirty': {
        await opfs.putDirty(req.key, req.wire)
        respond({ id: req.id, ok: true, op: 'putOpfsDirty' })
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
