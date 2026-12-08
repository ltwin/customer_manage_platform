import { currentAccount } from '../creative-canvas/editor/api.ts'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import {
  batchGetImageManifests,
  commandImageDocument,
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
import { TileWorkerPool } from './workers/pool.ts'

const activePools = new Map<string, TileWorkerPool>()

const browserClock: SessionClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  online: () => navigator.onLine,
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
  let pool = activePools.get(documentID)
  const session = sessionForImage(documentID, () => {
    const ownedPool = new TileWorkerPool(initialWorkers)
    activePools.set(documentID, ownedPool)
    pool = ownedPool
    const created = new ImageSession({
      documentID,
      accountID: account,
      transport: browserTransport(account),
      clock: browserClock,
      opfs: {
        putDirty: (key, wire) => ownedPool.putOpfsDirty(key, wire),
        putOpMeta: (acc, doc, tab, op, meta) => ownedPool.putOpfsOpMeta(acc, doc, tab, op, meta),
        deleteOperation: (acc, doc, tab, op) => ownedPool.deleteOpfsOperation(acc, doc, tab, op),
        listDirty: (acc, doc, tab) => ownedPool.listOpfsDirty(acc, doc, tab),
      },
    })
    created.onDispose.push(
      onCanvasInvalidate(() => {
        created.invalidate()
      }),
      () => {
        if (activePools.get(documentID) === ownedPool) {
          activePools.delete(documentID)
        }
        ownedPool.dispose()
      },
    )
    void created.start()
    return created
  })
  if (!pool) {
    pool = activePools.get(documentID)!
  }
  return { session, pool }
}
