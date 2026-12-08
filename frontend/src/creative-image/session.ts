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
import type { TileWorkerPool } from './workers/pool.ts'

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

export function openImageDocument(
  documentID: string,
  pool?: TileWorkerPool,
): ImageSession {
  const account = currentAccount() ?? ''
  return sessionForImage(documentID, () => {
    const session = new ImageSession({
      documentID,
      accountID: account,
      transport: browserTransport(account),
      clock: browserClock,
      opfs: pool
        ? {
            putDirty: (key, wire) => pool.putOpfsDirty(key, wire),
            deleteOperation: (acc, doc, tab, op) => pool.deleteOpfsOperation(acc, doc, tab, op),
            listDirty: (acc, doc, tab) => pool.listOpfsDirty(acc, doc, tab),
          }
        : undefined,
    })
    session.onDispose.push(
      onCanvasInvalidate(() => {
        session.invalidate()
      }),
    )
    void session.start()
    return session
  })
}
