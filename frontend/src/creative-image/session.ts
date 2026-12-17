import { currentAccount } from '../creative-canvas/editor/api.ts'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import {
  issueImageTileTickets,
  batchGetImageManifests,
  commandImageDocument,
  createImageManifest,
  createImageInput,
  protectImageStroke,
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
import { ImageCompositor } from './engine/compositor.ts'
import { acquireSharedImageGpuDevice, releaseSharedImageGpuDevice } from './engine/device.ts'
import { readPerformanceMode } from './engine/profile.ts'
import type { SharedSelection } from './state/editRegion.ts'
import { localRaster, type LocalPublisher, type TransformRenderer } from './state/localPixels.ts'
import { sha256Hex } from './workers/lti1.ts'
import { coverageBytes } from './state/strokeCoverage.ts'
import { pixelDraftStore } from './state/pixelDraft.ts'
import { TileWorkerPool } from './workers/pool.ts'

const activePools = new Map<string, TileWorkerPool>()

const browserClock: SessionClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  online: () => navigator.onLine,
}

export function rasterPublisher(account: string, documentID: string, pool: TileWorkerPool): LocalPublisher {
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

// 发送前按独立快照上传。不会排入摄影师的命令队列或改变本地历史。
export async function stageSharedSelection(
  draft: SharedSelection, pool: TileWorkerPool, operationID: string, createdAt: string, signal: AbortSignal,
  revision = draft.binding.revision,
) {
  const b = draft.binding
  const active = AbortSignal.any([signal, draft.signal])
  active.throwIfAborted()
  const { width, height, tiles } = draft.raster()
  const raster = await localRaster({ x: 0, y: 0, width, height }, tiles, 512, [], 'r8')
  const publish = rasterPublisher(b.account, b.document, pool)
  const { id } = await publish(raster, active, () => {})
  active.throwIfAborted()
  const result = await createImageInput(b.account, b.document, {
    operation_id: operationID, client_created_at: createdAt,
    payload: { kind: 'selection', revision, upload_id: id, width, height,
      canvas_id: b.canvasID, document_node_id: b.nodeID, session_id: b.sessionID,
      layer_id: b.layerID, face: b.face, usage: draft.usage },
  }, active)
  active.throwIfAborted()
  if (currentAccount() !== b.account) throw new Error('账号已变化，请重新选择')
  return result
}

const viewports = new WeakMap<TileWorkerPool, ImageCompositor>()

export function bindTransformViewport(pool: TileWorkerPool, viewport: ImageCompositor) {
  viewports.set(pool, viewport)
  return () => { if (viewports.get(pool) === viewport) viewports.delete(pool) }
}

// Reuse warm viewport textures, including while offline. A journal can also
// resume before the viewport mounts or after the user closes the editor.
function transformRenderer(account: string, pool: TileWorkerPool): TransformRenderer {
  return async (recipe, source, local) => {
    const gpu = acquireSharedImageGpuDevice()
    let sampler: ImageCompositor | undefined
    try {
      if (currentAccount() !== account) throw new Error('账号已变化，请切回原账号同步')
      const viewport = viewports.get(pool)
      if (viewport) return await viewport.renderDeferred(recipe, source, local)
      if (!gpu.device) await gpu.initialize(readPerformanceMode(window.localStorage))
      pool.bumpDeviceEpoch(gpu.deviceEpoch)
      sampler = new ImageCompositor({
        gpu, pool, accountID: account, canvas: document.createElement('canvas'),
        resolveTickets: async (ids) => {
          if (currentAccount() !== account) throw new Error('账号已变化')
          const tickets = await issueImageTileTickets([...ids])
          return new Map(tickets.map((item) => [item.tile_id, item.url]))
        },
      })
      return await sampler.renderDeferred(recipe, source, local)
    } finally {
      sampler?.dispose()
      releaseSharedImageGpuDevice(gpu)
    }
  }
}

function browserTransport(account: string): ImageSessionTransport {
  return {
    readDocument: (id, signal) => readImageDocument(id, signal),
    readRevisions: (id, cursor, signal, filter) => readImageRevisions(id, cursor, signal, filter),
    readRevision: (id, rev, units, signal) => readImageRevision(id, rev, units, signal),
    batchGetManifests: (ids, signal) => batchGetImageManifests(ids, signal),
    command: (id, opID, createdAt, payload, keepalive, reader) =>
      commandImageDocument(account, id, opID, createdAt, payload, keepalive, reader),
    mergeFace: async (id, revision, layer, face, root, signal) => {
      const { forward } = await createImageInput(account, id, {
        operation_id: crypto.randomUUID(), client_created_at: new Date().toISOString(),
        payload: { kind: 'forward', revision, layer_id: layer, face, upload_id: root },
      }, signal)
      return forward
    },
    stageEvidence: async (id, key, created, target, e, signal) => {
      const hash = await sha256Hex(coverageBytes(e.encoded))
      signal.throwIfAborted()
      const { input_id } = await createImageInput(account, id, {
        operation_id: key, client_created_at: created, payload: {
          kind: 'evidence', upload_id: 'cov_' + hash, coverage: e.encoded,
          target_operation_id: target, revision: e.revision, read_revision: e.readRevision, sample_revision: e.sampleRevision,
          face: e.face, layer_id: e.layerID, session_id: e.sessionID,
        },
      }, signal)
      return input_id
    },
    protectStroke: async (id, key, created, e) => {
      const result = await protectImageStroke(account, id, {
        operation_id: key, client_created_at: created,
        payload: { layer_id: e.layerID, face: e.face, revision: e.revision, evidence_id: e.inputID! },
      })
      if (BigInt(result.revision) < BigInt(e.revision) || !result.seq) throw new Error('笔迹回执无效')
    },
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
      renderTransform: transformRenderer(account, ownedPool),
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
