import { PaintBudget } from '../../creative-scene/sandbox/paintBudget.ts'
import { compilePainting } from '../../creative-scene/sandbox/paintHost.ts'
import { batchGetImageManifests, generateLayerID, readPaintSource, type ImageState, type PaintSource } from '../api.ts'
import { applyImageOps, type ImageOperation } from '../state/apply.ts'
import { toCompositorScene } from '../engine/renderEdits.ts'
import { requireLayer } from '../state/editPlan.ts'
import { paintBlockReason } from '../state/fill.ts'
import type { DecodedTileSlice } from '../state/imageDecode.ts'
import type { ImageSession } from '../state/session.ts'
import { paintingEnvironment } from '../state/brush.ts'
import { paintFaces, type ShowPaintProgress } from './paintProgress.ts'
import { drawingInput } from './codePainting.ts'
import { check, face, num, object, str } from './input.ts'
import type { Render } from './execute.ts'
import { blankLayer, loadCoverage, outputs, paintRaster, type PaintSurface } from './paintRaster.ts'

type RepaintRequest = Pick<PaintSurface, 'used' | 'gpu' | 'pool' | 'device' | 'signal'> & {
  state: ImageState
  onProgress?: ShowPaintProgress
  sources: PaintSource[]
  params: Record<string, number>
  mode: 'single' | 'group' | 'copy'
}

type Repaint = RepaintRequest & { session: ImageSession }

function sameSize({ width, height }: ImageState['canvas'], b: ImageState['canvas']) {
  return width === b.width && height === b.height
}

function validateTargets({ state, sources, mode }: RepaintRequest, layers: ReturnType<typeof outputs>) {
  const first = sources[0]
  const keys = new Set(sources.map(s => s.output_key + ':' + s.face))
  const joint = sources.length > 1
  check(keys.size === sources.length && !(mode === 'single' && joint))
  if (joint && (first.outputs.length !== layers.length || first.outputs.some(row => {
    const layer = layers.find(l => l.key === row.key)
    return !layer || !!layer.mask !== row.mask || !keys.has(row.key + ':image') ||
      (row.mask && !keys.has(row.key + ':mask'))
  }) || first.outputs.reduce((n, row) => n + 1 + Number(row.mask), 0) !== keys.size)) {
    throw new Error('重画结果的图层或蒙版已变化，请检查原组')
  }
  for (const s of sources) {
    check(s.output_group_id === first.output_group_id && s.code === first.code && s.seed === first.seed &&
      s.version === first.version && JSON.stringify(s.layout) === JSON.stringify(first.layout) &&
      s.rng_version === first.rng_version && sameSize(first.canvas, s.canvas) &&
      s.coverage_root_id === first.coverage_root_id)
    const layer = requireLayer(state.layers, s.layer_id)
    if (mode === 'copy') continue
    const reason = paintBlockReason(state.layers, layer, s.face === 'mask', null)
    if (reason) throw new Error(reason)
    if (!s.clean || layer.transform_source || (s.face === 'image' && layer.locked_transparency && !s.base.preserve_alpha) || !sameSize(state.canvas, s.canvas) ||
        layer.offset_x !== s.base.x || layer.offset_y !== s.base.y) {
      throw new Error('原图层或画幅已更改，请另建效果组')
    }
  }
}

// The local session owns provisional roots. Keep a separate list until all
// faces are ready, including roots produced just as the dialog was dismissed.
function staging(session: ImageSession, roots: Set<string>): PaintSurface['session'] {
  let bytes = 0
  const reserve = (tiles: readonly DecodedTileSlice[]) => {
    for (const tile of tiles) bytes += tile.pixels.byteLength
    if (bytes > 512 * 1024 * 1024) throw new Error('重画像素过多，请选择单面重画')
  }
  const keep = (root: string) => { roots.add(root); return root }
  return {
    pixelsForRead: session.pixelsForRead.bind(session),
    stageMask: (bounds, tiles) => {
      reserve(tiles)
      return session.stageMask(bounds, tiles).then(keep)
    },
    stagePixels: (bounds, tiles) => {
      reserve(tiles)
      return session.stagePixels(bounds, tiles).then(keep)
    },
    stagePatch: (root, tiles, removed) => {
      reserve(tiles)
      return session.stagePatch(root, tiles, removed).then(keep)
    },
  }
}

async function repaintFace(r: PaintSurface, s: PaintSource, output: ReturnType<typeof outputs>[number],
  params: Repaint['params'], clip: ImageState['canvas'] | undefined, joint: boolean, copyID?: string): Promise<ImageOperation> {
  const { base, layer_id: id, face, output_group_id, output_key } = s
  const layer = blankLayer(id)
  layer.offset_x = base.x
  layer.offset_y = base.y
  layer.locked_transparency = base.preserve_alpha
  const mask = face === 'mask'
  if (mask) {
    check(output.mask && (base.default === 0 || base.default === 255) && output.mask.default === base.default)
    layer.mask = { enabled: true, density: 1, feather: 0, default_fill: base.default ? 'white' : 'black',
      manifest_root_id: base.manifest_root_id }
  } else if (base.manifest_root_id) {
    check(base.pixel_bounds)
    layer.manifest_root_id = base.manifest_root_id
    layer.pixel_bounds = base.pixel_bounds
  }
  const result = await paintRaster(r, layer, mask, mask ? output.mask!.ops : output.ops, output.prefix, clip)
  check(!result || result.op === 'set_layer_pixels' || result.op === 'set_mask_pixels')
  const origin = { x: base.x, y: base.y, default: base.default }
  return {
    op: 'repaint_layer', id, face, output_key, params, ...(joint && { output_group_id }),
    ...(copyID && { new_layer_id: copyID, local_origin: origin }),
    manifest_root_id: result?.manifest_root_id ?? base.manifest_root_id ?? '',
    ...(!mask && { pixel_bounds: result?.op === 'set_layer_pixels' ? result.pixel_bounds : layer.pixel_bounds }),
  }
}

// Explicit preview only. Historical reads and ordinary opens never execute
// code. The caller either discards these staged roots or queues one command.
export async function repaint(args: Repaint): Promise<ImageOperation[]> {
  const { session, signal } = args
  const roots = new Set<string>()
  const ready = async () => {
    signal.throwIfAborted()
    if (session.isDisposed) throw new Error('图像会话已关闭')
  }
  try {
    return await renderFaces(args, staging(session, roots), ready, session.registerManifest.bind(session))
  } catch (error) {
    session.discardStagedRoots(roots)
    throw error
  }
}

// A rendered frame owns its bytes. Keep the session roots for confirmation,
// but do not keep temporary full-size imports in the viewport compositor.
export async function renderRepaintPreview(session: ImageSession, gpu: PaintSurface['gpu'],
  state: ImageState, ops: ImageOperation[], signal: AbortSignal) {
  const owned = new Set<string>()
  try {
    signal.throwIfAborted()
    const next = applyImageOps(state, ops)
    const manifests = await session.pixelsForRead(next.layers, (key, tile) => {
      signal.throwIfAborted()
      owned.add(key)
      gpu.adoptImportedTile(key, tile)
    })
    signal.throwIfAborted()
    const scene = toCompositorScene(next, manifests, session.snapshot().revisionEpoch, null)
    return await gpu.renderPreviewRGBA(scene, 900, signal)
  } finally {
    const live = new Set<string>()
    session.seedLocalPixels(id => live.add(id))
    gpu.releaseInactiveImports(live, owned)
  }
}

async function renderFaces(args: RepaintRequest, session: PaintSurface['session'], ready: PaintSurface['ready'],
  register: ImageSession['registerManifest']) {
  const { signal, state, params, sources, mode } = args
  await ready()
  const first = sources[0]
  check(first)
  const { isolated, protocol } = drawingInput({ ...first, params }, first.canvas)
  for (const s of sources.slice(1)) {
    const other = drawingInput({ ...s, params }, s.canvas)
    check(other.protocol === protocol && other.isolated.brush_features?.length === isolated.brush_features?.length)
  }
  const layers = outputs(await compilePainting(isolated, signal, protocol))
  validateTargets(args, layers)
  const ids = sources.flatMap(s => [s.base.manifest_root_id, s.coverage_root_id].filter((v): v is string => !!v))
  const manifests = await batchGetImageManifests(ids, signal)
  signal.throwIfAborted()
  for (const id of ids) {
    check(manifests[id])
    register(id, manifests[id])
  }
  const canvas = { width: Math.min(first.canvas.width, state.canvas.width),
    height: Math.min(first.canvas.height, state.canvas.height) }
  const clip = mode === 'copy' && !sameSize(first.canvas, state.canvas) ? state.canvas : undefined
  const coverage = first.coverage_root_id ? await loadCoverage({ ...args, ready, canvas: first.canvas },
    manifests[first.coverage_root_id]) : null
  const startFace = paintFaces(sources.length, args.onProgress)
  const r = { ...args, startFace, canvas, session, contour: !!isolated.brush_features?.[2], brushes: isolated.brushes, selection: coverage, ready,
    budget: protocol === 2 ? new PaintBudget(canvas) : undefined }
  const ops: ImageOperation[] = []
  const copies = new Map<string, string>()
  for (const s of sources) {
    signal.throwIfAborted()
    const output = layers.find(l => l.key === s.output_key)
    if (!output || (s.face === 'mask' && !output.mask)) throw new Error('重画结果缺少原有图层或蒙版')
    if (mode === 'copy' && !copies.has(s.output_key)) copies.set(s.output_key, generateLayerID())
    ops.push(await repaintFace(r, s, output, params, clip, sources.length > 1, copies.get(s.output_key)))
  }
  signal.throwIfAborted()
  return ops
}

// The model supplies only targets and numeric parameters. Code and retained
// bases travel directly from the content revision to the trusted renderer.
export async function repaintJob(r: Render) {
  const { mode, targets, params } = object(r.job.input.repaint)
  check(mode === 'single' || mode === 'group' || mode === 'copy')
  check(Array.isArray(targets) && targets.length >= 1 && targets.length <= 32)
  const sources: PaintSource[] = []
  for (let i = 0; i < targets.length; i += 4) {
    await r.ready()
    sources.push(...await Promise.all(targets.slice(i, i + 4).map(value => {
      const t = object(value)
      return readPaintSource(r.job.document_id, r.job.revision, str(t.id), face(t.face), r.signal)
    })))
  }
  // An old lease must never acquire a newer interpreter through a source read.
  const environment = paintingEnvironment(r.job.input.brush_features)
  check(sources.every(s => paintingEnvironment(s.brush_features) === environment))
  const values = Object.fromEntries(Object.entries(object(params)).map(([name, value]) => [name, num(value)]))
  const ops = await renderFaces({ ...r, mode, sources, params: values }, r.session, r.ready,
    (id, manifest) => { r.session.manifests.set(id, manifest) })
  await r.ready()
  r.onProgress?.({ phase: 'publishing' })
  const published = await r.session.publish(ops)
  return { faces: published.map(op => {
    check(op.op === 'repaint_layer')
    return { id: op.id, face: op.face, manifest_root_id: op.manifest_root_id, pixel_bounds: op.pixel_bounds }
  }) }
}
