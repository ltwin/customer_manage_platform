import { currentAccount } from '../creative-canvas/editor/api.ts'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import {
  batchGetImageManifests,
  commandImageDocument,
  createImageManifest,
  lookupImageTiles,
  importImageSource,
  uploadMissingImageTiles,
  publishImagePreview,
  readImageDocument,
  readImageRevision,
  readImageRevisions,
} from './api.ts'
import {
  ImageSession,
  sessionForImage,
  type ImageSessionTransport,
  type SessionClock,
} from './state/session.ts'
import { resolveImportTiles } from './state/importTiles.ts'
import type { LocalPublisher } from './state/localPixels.ts'
import { pixelDraftStore } from './state/pixelDraft.ts'
import { TileWorkerPool } from './workers/pool.ts'

const activePools = new Map<string, TileWorkerPool>()

const browserClock: SessionClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  online: () => navigator.onLine,
}

function rasterPublisher(account: string, documentID: string, pool: TileWorkerPool): LocalPublisher {
  return async (raster, signal, status) => {
    const check = () => {
      signal.throwIfAborted()
      if (currentAccount() !== account) throw new Error('账号已变化，请切回原账号同步')
    }
    const slots = await resolveImportTiles(raster, {
      pool, status, check,
      importSource: (source, digest) => {
        check()
        return importImageSource(documentID, digest, source, signal)
      },
      lookup: (items) => {
        check()
        return lookupImageTiles(documentID, items, signal)
      },
      upload: (tiles, progress) => {
        check()
        return uploadMissingImageTiles(account, documentID, tiles, progress, signal)
      },
    })
    check()
    const { bounds, tile_edge, pixel_format } = raster.manifest
    const id = await createImageManifest({
      document_id: documentID, bounds, tile_edge, pixel_format, put: slots,
    }, signal)
    return { id, manifest: { bounds, tile_edge, pixel_format, tiles: slots } }
  }
}

function browserTransport(account: string): ImageSessionTransport {
  return {
    readDocument: (id, signal) => readImageDocument(id, signal),
    readRevisions: (id, cursor, signal, filter) => readImageRevisions(id, cursor, signal, filter),
    readRevision: (id, rev, units, signal) => readImageRevision(id, rev, units, signal),
    batchGetManifests: (ids, signal) => batchGetImageManifests(ids, signal),
    command: (id, opID, createdAt, payload, keepalive) =>
      commandImageDocument(account, id, opID, createdAt, payload, keepalive),
    publishPreview: (id, opID, createdAt, uploadID, renderedRevision) =>
      publishImagePreview(account, id, opID, createdAt, {
        upload_id: uploadID,
        rendered_revision: renderedRevision,
      }),
  }
}

/**
 * Returns the cached ImageSession AND its paired TileWorkerPool so that React
 * StrictMode unmount+remount shares the live pool during detach grace & OPFS flush,
 * and disposes the pool strictly when the session itself disposes.
 */
export function openImageDocument(
  documentID: string,
  initialWorkers = 4,
): { session: ImageSession; pool: TileWorkerPool } {
  const account = currentAccount() ?? ''
  const key = JSON.stringify([account, documentID])
  let pool = activePools.get(key)
  const session = sessionForImage(key, () => {
    const ownedPool = new TileWorkerPool(initialWorkers)
    activePools.set(key, ownedPool)
    pool = ownedPool
    const created = new ImageSession({
      documentID,
      accountID: account,
      transport: browserTransport(account),
      clock: browserClock,
      publishRaster: rasterPublisher(account, documentID, ownedPool),
      draftStore: pixelDraftStore(account, documentID),
      opfs: {
        putDirty: (key, wire) => ownedPool.putOpfsDirty(key, wire),
        putOpMeta: (acc, doc, tab, op, meta) => ownedPool.putOpfsOpMeta(acc, doc, tab, op, meta),
        deleteOperation: (acc, doc, tab, op) => ownedPool.deleteOpfsOperation(acc, doc, tab, op),
        listDirty: (acc, doc, tab) => ownedPool.listOpfsDirty(acc, doc, tab),
      },
    })
    const onNetworkChange = () => {
      if (account === currentAccount()) created.networkChanged()
    }
    window.addEventListener('online', onNetworkChange)
    window.addEventListener('offline', onNetworkChange)
    created.onDispose.push(
      () => window.removeEventListener('online', onNetworkChange),
      () => window.removeEventListener('offline', onNetworkChange),
      onCanvasInvalidate(() => {
        created.invalidate()
      }),
      () => {
        if (activePools.get(key) === ownedPool) {
          activePools.delete(key)
        }
        ownedPool.dispose()
      },
    )
    created.open()
    return created
  })
  if (!pool) {
    pool = activePools.get(key)!
  }
  return { session, pool }
}
