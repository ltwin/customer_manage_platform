import type { components } from '../../api/schema'
import { currentAccount } from '../../creative-canvas/editor/api.ts'
import { batchGetImageManifests, decodeRunImage, issueImageTileTickets, readImageRevision,
  type ImageBounds, type ImageManifest, type ImageState } from '../api.ts'
import { ImageCompositor } from '../engine/compositor.ts'
import { acquireSharedImageGpuDevice, releaseSharedImageGpuDevice } from '../engine/device.ts'
import { readPerformanceMode } from '../engine/profile.ts'
import { readSelectionSnapshot } from '../../creative-canvas/editor/selectionSnapshots.ts'
import { waitForTrialInputs } from '../state/session.ts'
import { trialOnMatte } from '../state/layerPick.ts'
import { SharedSelection } from '../state/editRegion.ts'
import { rasterPublisher, stageSharedSelection } from '../session.ts'
import { collectManifestRootIDs, type ImageOperation } from '../state/apply.ts'
import type { DecodedTileSlice } from '../state/imageDecode.ts'
import { localRaster, patchRaster, mapPixelRoots, localRoots, tileBytes, type LocalRaster, type ImportSource } from '../state/localPixels.ts'
import { TileWorkerPool } from '../workers/pool.ts'
import { check, face, object, str } from './input.ts'
import { pause, type ImageJob } from './jobs.ts'
import { stagePreview } from './preview.ts'
import { toCompositorScene } from '../engine/renderEdits.ts'
import { deliver } from './delivery.ts'
import { edit, transform } from './edit.ts'
import { UsedBrushes } from '../state/borrow.ts'
import type { ShowPaintProgress } from './paintProgress.ts'

export type Render = {
  onProgress?: ShowPaintProgress
  used: UsedBrushes
  account: string
  canvas: string
  state: ImageState
  job: ImageJob
  signal: AbortSignal
  ready: () => Promise<void>
  gpu: ImageCompositor
  device: GPUDevice
  pool: TileWorkerPool
  session: ReturnType<typeof stage>
}

function stage(manifests: Map<string, ImageManifest>, publisher: ReturnType<typeof rasterPublisher>,
  signal: AbortSignal, ready: Render['ready'], gpu: ImageCompositor) {
  const pending = new Map<string, LocalRaster>()
  const unique = new Set<string>()
  let total = 0
  const put = async (raster: LocalRaster) => {
    await ready()
    const id = 'local-' + crypto.randomUUID()
    for (const [index, tile] of raster.tiles.entries()) {
      const key = raster.manifest.tiles[index].tile_id
      if (unique.has(key)) continue
      unique.add(key)
      total += tileBytes(tile)
      if (total > 512 * 1024 * 1024) throw new Error('本次生成的像素过多，请拆分操作')
      gpu.adoptImportedTile(key, tile)
    }
    pending.set(id, raster)
    manifests.set(id, raster.manifest)
    return id
  }
  return {
    manifests,
    // Make intermediate layers readable from this job only. New roots do
    // not need remote read tickets before adoption, or an editor outbox.
    async publish(ops: ImageOperation[]) {
      const published = new Map<string, string>()
      for (const id of localRoots(ops)) {
        const raster = pending.get(id)
        check(raster)
        await ready()
        const result = await publisher(raster, signal, () => {})
        published.set(id, result.id)
      }
      return mapPixelRoots(ops, id => published.get(id) ?? id)
    },
    pixelsForRead: async () => { await ready(); return manifests },
    async stageMask(bounds: ImageBounds, tiles: readonly DecodedTileSlice[], edge: 256 | 512 = 512) {
      return put(await localRaster(bounds, tiles, edge, pending.values(), 'r8'))
    },
    async stagePixels(bounds: ImageBounds, tiles: readonly DecodedTileSlice[], edge: 256 | 512 = 512, source?: ImportSource) {
      const raster = await localRaster(bounds, tiles, edge, pending.values())
      raster.source = source
      return put(raster)
    },
    async stagePatch(root: string, tiles: readonly DecodedTileSlice[], removed: readonly { tx: number; ty: number }[]) {
      const base = manifests.get(root)
      check(base)
      return put(await patchRaster(base, pending.get(root)?.tiles ?? [], tiles, removed, pending.values()))
    },
  }
}

function isImage(image: unknown): image is components['schemas']['CreativeImageState'] {
  return !!image && typeof image === 'object' && 'layers' in image && Array.isArray(image.layers) &&
    'canvas' in image && !!image.canvas
}

// The original tab is the only source for this job. A changed live selection
// must never be substituted, even if it has exactly the same bounding box.
async function fetchSelection(account: string, job: ImageJob, state: ImageState, signal: AbortSignal) {
  const p = job.input
  const sessionID = str(p.selection_snapshot)
  const source = { account, document: job.document_id, revision: job.revision,
    canvasID: job.canvas_id, nodeID: str(p.document_node_id) }
  const selection = readSelectionSnapshot(sessionID, { ...source,
    revision: p.selection_revision === undefined ? source.revision : str(p.selection_revision) })
  check(selection?.max && (p.usage === 'reference' || p.usage === 'limited'))
  const draft = new SharedSelection({ ...source, sessionID, layerID: str(p.layer_id), face: face(p.face) },
    state, selection, p.usage)
  const pool = new TileWorkerPool(2)
  try {
    const result = await stageSharedSelection(draft, pool, crypto.randomUUID(), new Date().toISOString(), signal)
    return { input_id: result.input_id }
  } finally {
    pool.dispose()
    draft.remove()
  }
}

// The immutable revision is the only source. No access to viewport drafts,
// selection, OPFS outbox, private history or the user's unsaved layers.
export async function executeJob(account: string, canvas: string, job: ImageJob, parent: AbortSignal,
  drawing: () => boolean, deviceLost?: () => void, onProgress?: ShowPaintProgress) {
  if (job.input.trial_ready !== undefined) {
    const { trial_ready, targets } = job.input
    check(job.kind === 'edit_image_doc' && typeof trial_ready === 'string' && trial_ready.length > 0 &&
      Array.isArray(targets) && targets.every(x => typeof x === 'string'))
    const original = job.input.trial_editor
    check(original === undefined || typeof original === 'string' && original.length > 0)
    await waitForTrialInputs(account, job.document_id, targets, parent, original)
    parent.throwIfAborted()
    check(currentAccount() === account)
    return { trial_ready }
  }
  const lost = new AbortController()
  const signal = AbortSignal.any([parent, lost.signal])
  const ready = async () => {
    signal.throwIfAborted()
    while (drawing()) await pause(32, signal)
    if (currentAccount() !== account) throw new Error('登录账号已变化')
  }
  await ready()
  const view = await readImageRevision(job.document_id, job.revision, undefined, signal)
  check(view.revision === job.revision && isImage(view.view.image))
  const state = decodeRunImage(view.view.image)
  // Only the server can supply this overlay. Substitute the complete
  // changed faces before collecting tile roots, including erased pixels.
  if (job.input.trial_id !== undefined || job.input.trial_layers !== undefined || job.input.backdrop !== undefined) {
    const { trial_id, trial_layers, backdrop } = job.input
    check(job.kind === 'inspect_image' && job.input.view === 'composite' && str(trial_id).length > 0 &&
      (backdrop === 'composite' || backdrop === 'light' || backdrop === 'dark') &&
      Array.isArray(trial_layers) && trial_layers.length > 0)
    const changed = decodeRunImage({ ...view.view.image, layers: trial_layers }).layers
    const ids = new Set(changed.map(l => l.id))
    check(ids.size === changed.length)
    const combined = [...state.layers.filter(l => !ids.has(l.id)), ...changed]
    state.layers = backdrop === 'composite' ? combined : trialOnMatte(combined, ids)
  }
  if (job.kind === 'get_image_selection') return fetchSelection(account, job, state, signal)
  const roots = collectManifestRootIDs(state)
  const sharedInput = job.input.reference_selection ?? job.input.selection
  if (sharedInput) roots.add(str(object(sharedInput).manifest_root_id))
  await ready()
  const manifests = new Map(Object.entries(await batchGetImageManifests([...roots], signal)))
  for (const id of roots) check(manifests.has(id))
  await ready()
  const shared = acquireSharedImageGpuDevice()
  const off = shared.subscribe(e => { if (e.type === 'lost') { lost.abort(); deviceLost?.() } })
  let gpu: ImageCompositor | undefined
  let pool: TileWorkerPool | undefined
  try {
    if (!shared.device) await shared.initialize(readPerformanceMode(window.localStorage))
    const device = shared.device
    if (!device) throw new Error('图形设备未就绪')
    pool = new TileWorkerPool(2)
    pool.bumpDeviceEpoch(shared.deviceEpoch)
    gpu = new ImageCompositor({ gpu: shared, pool, accountID: account, canvas: document.createElement('canvas'),
      resolveTickets: async ids => {
        await ready()
        const tickets = await issueImageTileTickets([...ids], signal)
        return new Map(tickets.map(i => [i.tile_id, i.url]))
      } })
    const session = stage(manifests, rasterPublisher(account, job.document_id, pool), signal, ready, gpu)
    const used = new UsedBrushes()
    const render: Render = { onProgress, used, account, canvas, job, state, session, gpu, device, pool, signal, ready }
    const result = await run(render)
    await ready()
    return { ...result, ...used.receipt() }
  } finally {
    off()
    gpu?.dispose()
    pool?.dispose()
    releaseSharedImageGpuDevice(shared)
  }
}

function run(render: Render): Promise<Record<string, unknown>> {
  const { kind, input } = render.job
  if (kind === 'transform_image_layer' || (kind === 'edit_image_doc' && input.layer_id)) return transform(render)
  if (kind === 'edit_image_doc' && input.repaint) return import('./repaint.ts').then(({ repaintJob }) => repaintJob(render))
  if (kind === 'edit_image_doc') return edit(render)
  if (kind === 'refresh_preview') {
    const scene = toCompositorScene(render.state, render.session.manifests, 1, null)
    return stagePreview(render.gpu, scene, render.job.document_id, render.job.revision,
      render.signal, render.ready).then(upload => ({ upload_id: upload.id }))
  }
  if (kind === 'paint_image') return import('./codePainting.ts').then(({ paintImage }) => paintImage(render))
  if (kind === 'inspect_image' || kind === 'export_image') return deliver(render, kind)
  throw new Error('当前浏览器不支持此类任务')
}
