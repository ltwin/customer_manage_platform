import { downsampleRgbaToMip } from '../workers/mip.ts'
import { readBlock, type LocalTile, type LocalRaster, type DeferredTransform } from '../state/localPixels.ts'
import compositeWgsl from './shaders/composite.wgsl?raw'
import downsampleWgsl from './shaders/downsample.wgsl?raw'
import presentWgsl from './shaders/present.wgsl?raw'
import resampleWgsl from './shaders/resample.wgsl?raw'
import { blendModeCode, dissolveSeedForLayer } from './blendModes.ts'
import type { ImageGpuDevice } from './device.ts'
import {
  align256,
  computeCrossMipDirtyRects,
  expandRect,
  fnv1aHex,
  intersectRect,
  inverseAffineMatrix,
  selectMipLevel,
  sourceSupportRectForDestTile,
  tileCoordsInRect,
  transformedBoundingRect,
  transformPatches,
  unionRect,
  type AffineTransform,
  type IntRect,
  type Matrix2x3,
} from './geometry.ts'
import {
  FrameDropGovernor,
  GpuPoolTracker,
  type GpuPoolCategory,
  type TierBudget,
} from './profile.ts'
import { StaleEpochError, type TileWorkerPool } from '../workers/pool.ts'
import { TILE_EDGE_DEFAULT, type OpfsCleanKey } from '../workers/protocol.ts'

export type CompositorLayer = {
  id: string
  kind: 'pixel' | 'group'
  parent_id: string | null
  order: number
  visible: boolean
  blend_mode: string
  opacity: number
  fill_opacity: number
  offset_x: number
  offset_y: number
  pixel_bounds: IntRect
  manifest_root_id?: string
  recipe?: DeferredTransform
  deferred?: { root: string; transform: AffineTransform }
  mask?: {
    manifest_root_id?: string
    enabled: boolean
    density: number
    feather: number
    default_fill: 'white' | 'black'
  }
}

export type CompositorManifest = {
  sampledSlots?: Pick<ReadonlyMap<string, string>, 'get'>
  tile_edge: number
  pixel_format: 'rgba8' | 'r8'
  bounds: IntRect
  tiles: readonly { tx: number; ty: number; tile_id: string }[]
}

export type CompositorScene = {
  revisionEpoch: number
  canvasWidth: number
  canvasHeight: number
  /** Crop preview only. The document origin, layer offsets and export grid stay unchanged. */
  cropExtent?: IntRect
  layers: readonly CompositorLayer[]
  manifests: ReadonlyMap<string, CompositorManifest>
}

type DisplayTile = { source: CompositorManifest; recipe: DeferredTransform; rect: IntRect }

// Strict composition uses the displayed tile grid so masks, mip filtering and
// group blending have exactly the same inputs as a previously baked layer.
function exactScene(scene: CompositorScene) {
  const tiles = new Map<string, DisplayTile>()
  const manifests = new Map(scene.manifests)
  const layers = scene.layers.map((layer) => {
    const recipe = layer.recipe
    if (!recipe) return layer
    const key = 'sample-' + JSON.stringify([recipe, layer.pixel_bounds])
    const source = scene.manifests.get(recipe.sourceRoot)
    if (source && !manifests.has(key)) {
      const edge = source.tile_edge
      const b = recipe.output
      const sampledSlots = { get(coord: string) {
        const id = key + '/' + coord
        if (!tiles.has(id)) {
          const [tx, ty] = coord.split(',').map(Number) as [number, number]
          tiles.set(id, { source, recipe, rect: { x: b.x + tx * edge, y: b.y + ty * edge,
            width: Math.min(edge, b.width - tx * edge), height: Math.min(edge, b.height - ty * edge) } })
        }
        return id
      } }
      manifests.set(key, { ...source, bounds: layer.pixel_bounds, tiles: [], sampledSlots })
    }
    return { ...layer, manifest_root_id: key, deferred: undefined, recipe: undefined }
  })
  return { scene: { ...scene, layers, manifests }, tiles }
}

export type ViewportCamera = {
  zoom: number
  panX: number
  panY: number
}

export type TransformPreviewState = {
  layerID: string
  transform: AffineTransform
}

export type TileTicketResolver = (tileIDs: readonly string[]) => Promise<Map<string, string>>

export type CompositorTelemetry = {
  previewMode: 'empty' | 'coarse-preview' | 'hd'
  activeMip: number
  lastFrameMs: number
  p95FrameMs: number
  coldFirstVisibleMs: number | null
  hdConvergenceMs: number | null
  hdConvergenceP95Ms: number
  hdConvergenceSamples: readonly number[]
  poolBytes: number
  peakPoolBytes: number
  poolLimitBytes: number
  poolBreakdown: Record<GpuPoolCategory, number>
  residentTiles: number
  tilesUploadedCount: number
  inFlightTiles: number
  inFlightVisibleTiles: number
  belowCacheHits: number
  belowCacheMisses: number
  partialScissorUpdates: number
  deviceEpoch: number
  revisionEpoch: number
  tier: TierBudget['tier']
}

type LayerTreeNode = {
  layer: CompositorLayer
  children: LayerTreeNode[]
}

type PickTarget = { id: string; branch: LayerTreeNode }

// Front to back, preserving group stacking and masks. A group's own bounds
// need not include its children, so cull only the pixel layers.
function* pickTargets(nodes: LayerTreeNode[], point: IntRect): Generator<PickTarget> {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    const layer = node.layer
    if (!layer.visible || !layer.opacity) continue
    if (layer.kind === 'group') {
      for (const hit of pickTargets(node.children, point)) {
        yield { id: hit.id, branch: { layer, children: [hit.branch] } }
      }
    } else if (layer.manifest_root_id) {
      const bounds = layerWorldRect(layer)
      if (bounds && intersectRect(bounds, point)) yield { id: layer.id, branch: node }
    }
  }
}

type TileTextureRecord = {
  texture: GPUTexture
  width: number
  height: number
  mip: number
  bytes: number
}

type BelowCacheEntry = {
  texture: GPUTexture
  depsHash: string
  region: IntRect
  width: number
  height: number
  bytes: number
}

type TrackedScratchTexture = {
  key: string
  texture: GPUTexture
}

function rectsEqual(a: IntRect, b: IntRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function isPassThroughGroup(l: CompositorLayer): boolean {
  return l.kind === 'group' && l.blend_mode === 'pass_through' && l.opacity >= 0.999 && !(l.mask?.enabled)
}

function flattenPassThroughNodes(nodes: readonly LayerTreeNode[]): LayerTreeNode[] {
  const out: LayerTreeNode[] = []
  for (const node of nodes) {
    if (!node.layer.visible) continue
    if (isPassThroughGroup(node.layer)) {
      out.push(...flattenPassThroughNodes(node.children))
    } else {
      out.push(node)
    }
  }
  return out
}

function nodeContainsLayer(node: LayerTreeNode, layerID: string): boolean {
  if (node.layer.id === layerID) return true
  for (const child of node.children) {
    if (nodeContainsLayer(child, layerID)) return true
  }
  return false
}

function collectVisibleLayersFromNodes(nodes: readonly LayerTreeNode[]): CompositorLayer[] {
  const out: CompositorLayer[] = []
  const visit = (list: readonly LayerTreeNode[]) => {
    for (const n of list) {
      if (!n.layer.visible) continue
      out.push(n.layer)
      if (n.children.length > 0) visit(n.children)
    }
  }
  visit(nodes)
  return out
}

type CompiledDevicePipelines = {
  composite: GPUComputePipeline
  resample: GPUComputePipeline
  downsample: GPUComputePipeline
  presentByFormat: Map<GPUTextureFormat, GPURenderPipeline>
  presentModule: GPUShaderModule
  linearSampler: GPUSampler
  nearestSampler: GPUSampler
}

const devicePipelineCache = new WeakMap<GPUDevice, CompiledDevicePipelines>()

function getOrCreatePipelines(
  device: GPUDevice,
  preferredFormat: GPUTextureFormat,
): {
  composite: GPUComputePipeline
  resample: GPUComputePipeline
  downsample: GPUComputePipeline
  present: GPURenderPipeline
  linearSampler: GPUSampler
  nearestSampler: GPUSampler
} {
  let cached = devicePipelineCache.get(device)
  if (!cached) {
    const compositeModule = device.createShaderModule({ label: 'image-composite', code: compositeWgsl })
    const resampleModule = device.createShaderModule({ label: 'image-resample', code: resampleWgsl })
    const downsampleModule = device.createShaderModule({ label: 'image-downsample', code: downsampleWgsl })
    const presentModule = device.createShaderModule({ label: 'image-present', code: presentWgsl })
    cached = {
      composite: device.createComputePipeline({
        label: 'image-composite-pipeline',
        layout: 'auto',
        compute: { module: compositeModule, entryPoint: 'main' },
      }),
      resample: device.createComputePipeline({
        label: 'image-resample-pipeline',
        layout: 'auto',
        compute: { module: resampleModule, entryPoint: 'main' },
      }),
      downsample: device.createComputePipeline({
        label: 'image-downsample-pipeline',
        layout: 'auto',
        compute: { module: downsampleModule, entryPoint: 'main' },
      }),
      presentByFormat: new Map(),
      presentModule,
      linearSampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
      nearestSampler: device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' }),
    }
    devicePipelineCache.set(device, cached)
  }
  let present = cached.presentByFormat.get(preferredFormat)
  if (!present) {
    present = device.createRenderPipeline({
      label: 'image-present-pipeline',
      layout: 'auto',
      vertex: { module: cached.presentModule, entryPoint: 'vsMain' },
      fragment: {
        module: cached.presentModule,
        entryPoint: 'fsMain',
        targets: [{ format: preferredFormat }],
      },
      primitive: { topology: 'triangle-list' },
    })
    cached.presentByFormat.set(preferredFormat, present)
  }
  return {
    composite: cached.composite,
    resample: cached.resample,
    downsample: cached.downsample,
    present,
    linearSampler: cached.linearSampler,
    nearestSampler: cached.nearestSampler,
  }
}

const COMP_TILE_SIZE = 512
const PAN_MARGIN = 256
const TRANSFORM_HALO = 2

const manifestSlotMapCache = new WeakMap<CompositorManifest, Map<string, string>>()

function getManifestSlotMap(manifest: CompositorManifest): Pick<ReadonlyMap<string, string>, 'get'> {
  if (manifest.sampledSlots) return manifest.sampledSlots
  let cached = manifestSlotMapCache.get(manifest)
  if (!cached) {
    cached = new Map<string, string>()
    for (const s of manifest.tiles) {
      cached.set(`${s.tx},${s.ty}`, s.tile_id)
    }
    manifestSlotMapCache.set(manifest, cached)
  }
  return cached
}

function buildLayerTree(layers: readonly CompositorLayer[]): LayerTreeNode[] {
  const byID = new Map<string, LayerTreeNode>()
  for (const l of layers) {
    byID.set(l.id, { layer: l, children: [] })
  }
  const roots: LayerTreeNode[] = []
  for (const node of byID.values()) {
    if (node.layer.parent_id && byID.has(node.layer.parent_id)) {
      byID.get(node.layer.parent_id)!.children.push(node)
    } else {
      roots.push(node)
    }
  }
  const sortRecursive = (list: LayerTreeNode[]) => {
    list.sort((a, b) => a.layer.order - b.layer.order)
    for (const n of list) sortRecursive(n.children)
  }
  sortRecursive(roots)
  return roots
}

function layerWorldRect(l: CompositorLayer): IntRect | null {
  if (l.kind !== 'pixel' || l.pixel_bounds.width <= 0 || l.pixel_bounds.height <= 0) return null
  return {
    x: l.offset_x + l.pixel_bounds.x,
    y: l.offset_y + l.pixel_bounds.y,
    width: l.pixel_bounds.width,
    height: l.pixel_bounds.height,
  }
}

export function cropPreviewExtent(canvas: Pick<IntRect, 'width' | 'height'>, layers: readonly CompositorLayer[]) {
  let extent: IntRect = { x: 0, y: 0, width: canvas.width, height: canvas.height }
  const include = ({ layer, children }: LayerTreeNode) => {
    if (!layer.visible || !layer.opacity) return
    if (layer.manifest_root_id) extent = unionRect(extent, layerWorldRect(layer))!
    children.forEach(include)
  }
  buildLayerTree(layers).forEach(include)
  return extent
}

function viewportBounds(scene: CompositorScene): IntRect {
  return scene.cropExtent ?? { x: 0, y: 0, width: scene.canvasWidth, height: scene.canvasHeight }
}

function computeP95(samples: readonly number[]): number {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))
  return sorted[idx]!
}

/**
 * Non-blocking native WebGPU WGSL Compute 2D compositor.
 * - Zero onSubmittedWorkDone and zero await fetch on interactive frames.
 * - Resident viewport composite pyramid + coarse mip/preview first frame.
 * - Multi-Worker background HD tile streaming sorted by viewport center distance.
 * - belowCache + cross-mip old∪new invalidation + scissor tile recomposite.
 */
export class ImageCompositor {
  private readonly gpu: ImageGpuDevice
  private readonly pool: TileWorkerPool
  private readonly canvas: HTMLCanvasElement
  private readonly resolveTickets: TileTicketResolver
  private readonly accountID: string
  private readonly tracker: GpuPoolTracker
  private readonly frameGovernor = new FrameDropGovernor(24, 8)
  private readonly frameSamples: number[] = []
  private readonly onTelemetry?: (t: CompositorTelemetry) => void

  private ctx: GPUCanvasContext | null = null
  private compositePipeline: GPUComputePipeline | null = null
  private resamplePipeline: GPUComputePipeline | null = null
  private downsamplePipeline: GPUComputePipeline | null = null
  private presentPipeline: GPURenderPipeline | null = null
  private linearSampler: GPUSampler | null = null
  private nearestSampler: GPUSampler | null = null
  private transparent1x1: GPUTexture | null = null
  private white1x1: GPUTexture | null = null
  private identityLut: GPUTexture | null = null
  private presentUniformBuf: GPUBuffer | null = null

  private previewTexture: GPUTexture | null = null
  private previewDims = { width: 0, height: 0 }

  // Resident source tile textures keyed by `${tileID}:m${mip}` (also local dirty pixels in memory).
  private readonly tileTextures = new Map<string, TileTextureRecord>()
  private readonly localTilePixels = new Map<string, { pixels: Uint8Array; width: number; height: number; format: 'rgba8' | 'r8' }>()
  private readonly inFlightTiles = new Set<string>()
  private readonly inFlightVisibleTiles = new Set<string>()
  private readonly tileTicketCache = new Map<string, string>()
  private readonly missingOffline = new Set<string>()
  private readonly resumeSourceReads = () => {
    this.missingOffline.clear()
    this.scheduleRender()
  }

  // Resident viewport composite pyramid tiles keyed by `vp:${mip}:${tx}:${ty}`.
  private readonly compositeTiles = new Map<string, TileTextureRecord>()
  private readonly dirtyCompositeTiles = new Set<string>()
  private readonly belowCache = new Map<string, BelowCacheEntry>()

  // Resident viewport composite pyramid keyed by mip level (tracked in GpuPoolTracker under 'mips').
  private readonly viewportPyramid = new Map<
    number,
    {
      texture: GPUTexture
      width: number
      height: number
      region: IntRect
      completeDocRect: IntRect | null
      uploadsAtComposite: number
      hasResidentPixels: boolean
    }
  >()
  private activePresentTexture: GPUTexture | null = null

  // Single fallback viewport presentation texture (sized for empty/tiny states).
  private viewportTarget: GPUTexture | null = null
  private viewportTargetSize = { width: 0, height: 0 }
  private viewportTargetRegion = { x: 0, y: 0, width: 1, height: 1 }

  private scene: CompositorScene | null = null
  private prevLayerRects = new Map<string, IntRect | null>()
  private activeLayerID: string | null = null
  private transformPreview: TransformPreviewState | null = null
  private camera: ViewportCamera = { zoom: 1, panX: 0, panY: 0 }

  private rafID: number | null = null
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  private needsRecomposite = false
  private sceneDirtyOtherMips = false
  private fullRecompositeRequired = true
  private pendingDirtyDocRect: IntRect | null = null
  private pendingTileDirtyRect: IntRect | null = null
  private cameraMovedSinceLastFrame = false
  private disposed = false
  private inCommandEncoding = false
  private scratchSeq = 1
  private openedAtMs = performance.now()
  private coldFirstVisibleMs: number | null = null
  private hdRequestStartMs: number | null = null
  private hdConvergenceMs: number | null = null
  private readonly hdConvergenceSamples: number[] = []
  private belowCacheHits = 0
  private belowCacheMisses = 0
  private tilesUploadedCount = 0
  private lastCameraMoveMs = 0
  private lastProgressiveFlushMs = 0
  private partialScissorUpdates = 0
  private lastFrameMs = 0
  private previewMode: CompositorTelemetry['previewMode'] = 'empty'
  private unsubDevice: (() => void) | null = null

  private readonly pendingDestroyTrackedKeys: string[] = []
  private readonly pendingDestroyRawTextures: GPUTexture[] = []
  private readonly pendingDestroyRawBuffers: GPUBuffer[] = []

  constructor(options: {
    gpu: ImageGpuDevice
    pool: TileWorkerPool
    canvas: HTMLCanvasElement
    accountID: string
    resolveTickets: TileTicketResolver
    onTelemetry?: (t: CompositorTelemetry) => void
  }) {
    this.gpu = options.gpu
    this.pool = options.pool
    this.canvas = options.canvas
    this.accountID = options.accountID
    this.resolveTickets = options.resolveTickets
    this.onTelemetry = options.onTelemetry
    window.addEventListener('online', this.resumeSourceReads)
    this.tracker = new GpuPoolTracker(options.gpu.effectiveBudget?.maxPoolBytes ?? 320 * 1024 * 1024)

    this.unsubDevice = this.gpu.subscribe((ev) => {
      if (ev.type === 'budget') {
        // Release potentially pinned High-tier viewport pyramids & belowCache before tightening the cap.
        this.invalidateAll()
        this.tracker.setLimitBytes(ev.budget.maxPoolBytes)
        this.pool.setWorkerCount(ev.budget.workerCount)
        this.scheduleRender()
      } else if (ev.type === 'lost') {
        this.pool.bumpDeviceEpoch(ev.epoch)
        this.releaseGpuObjects()
      } else if (ev.type === 'restored') {
        this.pool.bumpDeviceEpoch(ev.epoch)
        this.tracker.setLimitBytes(ev.budget.maxPoolBytes)
        this.pool.setWorkerCount(ev.budget.workerCount)
        this.initGpuObjects()
        this.invalidateAll()
        this.scheduleRender()
      }
    })

    if (this.gpu.device) {
      this.initGpuObjects()
    }
  }

  private initGpuObjects(): void {
    const device = this.gpu.device
    if (!device || this.disposed) return

    this.releaseGpuObjects()
    const ctx = this.canvas.getContext('webgpu')
    if (!ctx) return
    ctx.configure({
      device,
      format: this.gpu.preferredFormat,
      alphaMode: 'opaque',
    })
    this.ctx = ctx

    const pipes = getOrCreatePipelines(device, this.gpu.preferredFormat)
    this.compositePipeline = pipes.composite
    this.resamplePipeline = pipes.resample
    this.downsamplePipeline = pipes.downsample
    this.presentPipeline = pipes.present
    this.linearSampler = pipes.linearSampler
    this.nearestSampler = pipes.nearestSampler

    this.transparent1x1 = this.createSolidTexture(device, new Uint8Array([0, 0, 0, 0]), 'rgba8unorm')
    this.white1x1 = this.createSolidTexture(device, new Uint8Array([255, 255, 255, 255]), 'rgba8unorm')

    // Identity 256x1 LUT for binding 5 (forward-compatible 4-sampled-texture compute contract).
    const lutData = new Uint8Array(256 * 4)
    for (let i = 0; i < 256; i++) {
      lutData[i * 4] = i
      lutData[i * 4 + 1] = i
      lutData[i * 4 + 2] = i
      lutData[i * 4 + 3] = 255
    }
    this.identityLut = device.createTexture({
      size: [256, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    device.queue.writeTexture(
      { texture: this.identityLut },
      lutData,
      { bytesPerRow: 256 * 4 },
      [256, 1],
    )

    this.presentUniformBuf = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })

    // Re-upload any locally cached dirty pixel tiles so device.lost rebuilds cleanly with zero diff!
    for (const [tileID, rec] of this.localTilePixels.entries()) {
      this.uploadTileTexture(tileID, rec.pixels, rec.width, rec.height, rec.format)
    }
  }

  private createSolidTexture(device: GPUDevice, rgba: Uint8Array, format: GPUTextureFormat): GPUTexture {
    const tex = device.createTexture({
      size: [1, 1],
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    device.queue.writeTexture({ texture: tex }, rgba.buffer, { bytesPerRow: 4 }, [1, 1])
    return tex
  }

  private destroyTextureSafe(tex: GPUTexture): void {
    if (this.inCommandEncoding) {
      this.pendingDestroyRawTextures.push(tex)
    } else {
      tex.destroy()
    }
  }

  private destroyBufferSafe(buf: GPUBuffer): void {
    if (this.inCommandEncoding) {
      this.pendingDestroyRawBuffers.push(buf)
    } else {
      buf.destroy()
    }
  }

  private allocateTrackedScratchTexture(
    device: GPUDevice,
    label: string,
    width: number,
    height: number,
    strict = false,
  ): TrackedScratchTexture {
    const key = `scratch:${this.scratchSeq++}:${label}`
    const bytes = width * height * 4
    const tex = device.createTexture({
      label,
      size: [width, height],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    })
    const ok = this.tracker.allocate({
      key,
      category: 'scratch',
      bytes,
      pinned: true,
      dispose: () => {
        this.destroyTextureSafe(tex)
      },
    })
    if (!ok) {
      tex.destroy()
      if (strict) {
        throw new Error(`GPU 显存池预算不足，无法分配合成临时纹理 (${width}x${height})`)
      }
      throw new Error(`GPU 显存池超限，无法分配临时纹理 (${width}x${height})`)
    }
    return { key, texture: tex }
  }

  private allocateTrackedBuffer(
    device: GPUDevice,
    label: string,
    size: number,
    usage: GPUBufferUsageFlags,
    pinned = true,
  ): { key: string; buffer: GPUBuffer } {
    const key = `buf:${this.scratchSeq++}:${label}`
    const buf = device.createBuffer({ label, size, usage })
    const ok = this.tracker.allocate({
      key,
      category: 'buffers',
      bytes: size,
      pinned,
      dispose: () => {
        this.destroyBufferSafe(buf)
      },
    })
    if (!ok) {
      buf.destroy()
      throw new Error(`GPU 显存池预算不足，无法分配缓冲区 (${size} B)`)
    }
    return { key, buffer: buf }
  }

  private releaseGpuObjects(): void {
    this.inCommandEncoding = false
    this.flushPendingDestroy()
    this.tracker.clear()
    this.tileTextures.clear()
    this.compositeTiles.clear()
    this.viewportPyramid.clear()
    this.activePresentTexture = null
    this.belowCache.clear()
    this.inFlightTiles.clear()
    this.inFlightVisibleTiles.clear()
    this.pendingDirtyDocRect = null
    this.pendingTileDirtyRect = null
    this.fullRecompositeRequired = true
    this.viewportTarget?.destroy()
    this.viewportTarget = null
    this.viewportTargetSize = { width: 0, height: 0 }
    this.previewTexture?.destroy()
    this.previewTexture = null
    this.transparent1x1?.destroy()
    this.transparent1x1 = null
    this.white1x1?.destroy()
    this.white1x1 = null
    this.identityLut?.destroy()
    this.identityLut = null
    this.presentUniformBuf?.destroy()
    this.presentUniformBuf = null
    this.compositePipeline = null
    this.resamplePipeline = null
    this.downsamplePipeline = null
    this.presentPipeline = null
  }

  /** Registers an already-loaded coarse preview bitmap for zero-block cold first frame (< 1s). */
  setCoarsePreviewBitmap(bitmap: ImageBitmap): void {
    const device = this.gpu.device
    if (!device || this.disposed) return
    this.previewTexture?.destroy()
    const tex = device.createTexture({
      size: [bitmap.width, bitmap.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    })
    device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: tex }, [bitmap.width, bitmap.height])
    this.previewTexture = tex
    this.previewDims = { width: bitmap.width, height: bitmap.height }
    if (this.previewMode === 'empty') {
      this.previewMode = 'coarse-preview'
    }
    this.scheduleRender()
  }

  private readonly imported = new Map<string, LocalTile>()

  releaseInactiveImports(live: ReadonlySet<string>): void {
    for (const id of this.imported.keys()) if (!live.has(id)) this.imported.delete(id)
  }

  // Keep the block, never a second strong reference to its evictable bytes.
  adoptImportedTile(tileID: string, tile: LocalTile): void {
    if (!this.disposed) this.imported.set(tileID, tile)
  }

  /** Seeds a tile's straight-alpha pixels directly (used for newly created/placed/transformed/OPFS-recovered tiles). */
  putLocalTilePixels(
    tileID: string,
    pixels: Uint8Array,
    width: number,
    height: number,
    format: 'rgba8' | 'r8' = 'rgba8',
  ): void {
    this.localTilePixels.set(tileID, { pixels: pixels.slice(), width, height, format })
    this.uploadTileTexture(tileID, pixels, width, height, format)
    this.fullRecompositeRequired = true
    this.needsRecomposite = true
    this.scheduleRender()
  }

  getLocalTilePixels(tileID: string): { pixels: Uint8Array; width: number; height: number; format: 'rgba8' | 'r8' } | undefined {
    return this.localTilePixels.get(tileID)
  }

  getGpuDevice(): GPUDevice | null {
    return this.gpu.device
  }

  resetPeakPoolBytes(): void {
    this.tracker.resetPeak()
  }

  setActiveLayer(layerID: string | null): void {
    if (this.activeLayerID === layerID) return
    this.activeLayerID = layerID
    this.tracker.evictCategory('belowCache')
    this.belowCache.clear()
  }

  setCamera(camera: ViewportCamera): void {
    if (
      this.camera.zoom === camera.zoom &&
      this.camera.panX === camera.panX &&
      this.camera.panY === camera.panY
    ) {
      return
    }
    // The source mip of a transformed layer can switch even if the viewport
    // stays at the same mip (e.g. a small placed image viewed at 200–400%).
    const sourceMipChanged = camera.zoom !== this.camera.zoom && this.scene?.layers.some((layer) => {
      const t = this.layerPreview(layer)
      return t && this.previewMip(t) !== this.previewMip(t, camera.zoom)
    })
    this.camera = { ...camera }
    if (sourceMipChanged) {
      this.belowCache.clear()
      this.tracker.evictCategory('belowCache')
      this.fullRecompositeRequired = true
      this.needsRecomposite = true
    }
    this.lastCameraMoveMs = performance.now()
    this.cameraMovedSinceLastFrame = true
    this.scheduleRender()
  }

  isCameraRecentlyActive(windowMs = 600): boolean {
    return this.cameraMovedSinceLastFrame || performance.now() - this.lastCameraMoveMs < windowMs
  }

  setTransformPreview(preview: TransformPreviewState | null): void {
    if (!preview && !this.transformPreview) return
    this.transformPreview = preview
    // Active layer transform preview keeps belowCache intact and recomposites active+above only.
    this.fullRecompositeRequired = true
    this.needsRecomposite = true
    this.scheduleRender()
  }

  /**
   * Updates the scene snapshot. Computes exact Old∪New dirty rects across mips
   * so moving/hiding/editing a layer only invalidates affected dirty rects & belowCache
   * (keeping belowCache warm when editing the active layer or layers above it).
   */
  setScene(next: CompositorScene): void {
    const prev = this.scene
    this.scene = next
    this.pool.bumpRevisionEpoch(next.revisionEpoch)

    if (!prev || prev.canvasWidth !== next.canvasWidth || prev.canvasHeight !== next.canvasHeight ||
        !rectsEqual(viewportBounds(prev), viewportBounds(next))) {
      this.invalidateAll()
    } else {
      const nextRects = new Map<string, IntRect | null>()
      let anyDirty = false
      let dirtyBelow = false
      let dirtyDocUnion: IntRect | null = null
      const maxMip = this.gpu.effectiveBudget?.maxPyramidMip ?? 3
      const prevByID = new Map(prev.layers.map((l) => [l.id, l]))
      const nextByID = new Map(next.layers.map((l) => [l.id, l]))

      // Determine which layers are strictly below activeLayerID in the new tree.
      const belowIDs = new Set<string>()
      if (this.activeLayerID) {
        const flat = flattenPassThroughNodes(buildLayerTree(next.layers))
        const activeIdx = flat.findIndex((n) => nodeContainsLayer(n, this.activeLayerID!))
        if (activeIdx > 0) {
          for (const l of collectVisibleLayersFromNodes(flat.slice(0, activeIdx))) {
            belowIDs.add(l.id)
          }
        }
      }

      for (const l of next.layers) {
        const curRect = layerWorldRect(l)
        nextRects.set(l.id, curRect)
        const old = prevByID.get(l.id)
        const oldRect = this.prevLayerRects.get(l.id) ?? null
        const changed =
          !old ||
          old.visible !== l.visible ||
          old.blend_mode !== l.blend_mode ||
          old.opacity !== l.opacity ||
          old.fill_opacity !== l.fill_opacity ||
          old.offset_x !== l.offset_x ||
          old.offset_y !== l.offset_y ||
          old.order !== l.order ||
          old.parent_id !== l.parent_id ||
          old.manifest_root_id !== l.manifest_root_id ||
          old.deferred?.root !== l.deferred?.root ||
          (l.manifest_root_id && prev.manifests.get(l.manifest_root_id) !== next.manifests.get(l.manifest_root_id)) ||
          (l.mask?.manifest_root_id && prev.manifests.get(l.mask.manifest_root_id) !== next.manifests.get(l.mask.manifest_root_id)) ||
          old.pixel_bounds.x !== l.pixel_bounds.x ||
          old.pixel_bounds.y !== l.pixel_bounds.y ||
          old.pixel_bounds.width !== l.pixel_bounds.width ||
          old.pixel_bounds.height !== l.pixel_bounds.height ||
          old.mask?.manifest_root_id !== l.mask?.manifest_root_id ||
          old.mask?.enabled !== l.mask?.enabled ||
          old.mask?.density !== l.mask?.density ||
          old.mask?.default_fill !== l.mask?.default_fill

        if (changed) {
          anyDirty = true
          if (!old || old.order !== l.order || old.parent_id !== l.parent_id || belowIDs.has(l.id) || l.kind === 'group') {
            dirtyBelow = true
          }
          const layerUnion = unionRect(oldRect, curRect)
          if (layerUnion) {
            dirtyDocUnion = unionRect(dirtyDocUnion, layerUnion)
          } else {
            this.fullRecompositeRequired = true
          }
          const mipRects = computeCrossMipDirtyRects(oldRect, curRect, maxMip, 1)
          this.invalidateMipRects(mipRects, dirtyBelow)
        }
      }
      for (const [oldID, oldRect] of this.prevLayerRects.entries()) {
        if (!nextByID.has(oldID)) {
          anyDirty = true
          dirtyBelow = true
          if (oldRect) {
            dirtyDocUnion = unionRect(dirtyDocUnion, oldRect)
          } else {
            this.fullRecompositeRequired = true
          }
          const mipRects = computeCrossMipDirtyRects(oldRect, null, maxMip, 1)
          this.invalidateMipRects(mipRects, true)
        }
      }
      this.prevLayerRects = nextRects
      if (!anyDirty) return
      this.sceneDirtyOtherMips = true
      if (dirtyBelow) {
        this.tracker.evictCategory('belowCache')
        this.belowCache.clear()
      }
      if (dirtyDocUnion) {
        this.pendingDirtyDocRect = unionRect(this.pendingDirtyDocRect, dirtyDocUnion)
      } else {
        this.fullRecompositeRequired = true
      }
    }

    this.prevLayerRects = new Map(next.layers.map((l) => [l.id, layerWorldRect(l)]))
    this.needsRecomposite = true
    this.scheduleRender()
  }

  private invalidateMipRects(mipRects: Map<number, IntRect>, invalidateBelow = true): void {
    for (const [mip, rect] of mipRects.entries()) {
      const tx0 = Math.floor(rect.x / COMP_TILE_SIZE)
      const ty0 = Math.floor(rect.y / COMP_TILE_SIZE)
      const tx1 = Math.floor((rect.x + rect.width - 1) / COMP_TILE_SIZE)
      const ty1 = Math.floor((rect.y + rect.height - 1) / COMP_TILE_SIZE)
      for (let ty = ty0; ty <= ty1; ty++) {
        for (let tx = tx0; tx <= tx1; tx++) {
          const key = `vp:${mip}:${tx}:${ty}`
          this.dirtyCompositeTiles.add(key)
          this.tracker.release(key)
          this.compositeTiles.delete(key)
        }
      }
      if (invalidateBelow) {
        const bKey = `below:${mip}`
        this.tracker.release(bKey)
        this.belowCache.delete(bKey)
      }
    }
  }

  invalidateAll(): void {
    this.tracker.evictCategory('mips')
    this.tracker.evictCategory('belowCache')
    this.compositeTiles.clear()
    this.viewportPyramid.clear()
    this.activePresentTexture = null
    this.belowCache.clear()
    this.dirtyCompositeTiles.clear()
    this.pendingDirtyDocRect = null
    this.pendingTileDirtyRect = null
    this.fullRecompositeRequired = true
    this.needsRecomposite = true
  }

  /** Evicts all resident GPU tile textures & pyramids (keeping OPFS clean cache intact). */
  evictGpuTiles(): void {
    this.tracker.evictCategory('tiles')
    this.tileTextures.clear()
    this.invalidateAll()
    this.previewMode = this.previewTexture ? 'coarse-preview' : 'empty'
  }

  scheduleRender(): void {
    if (this.disposed || this.rafID !== null) return
    this.rafID = requestAnimationFrame(() => {
      this.rafID = null
      this.renderFrame()
    })
  }

  private visibleDocRect(viewWidth: number, viewHeight: number): IntRect {
    const scene = this.scene
    if (!scene) return { x: 0, y: 0, width: 1, height: 1 }
    const zoom = Math.max(Number.EPSILON, this.camera.zoom)
    const halfW = viewWidth / (2 * zoom)
    const halfH = viewHeight / (2 * zoom)
    const cx = scene.canvasWidth / 2 - this.camera.panX / zoom
    const cy = scene.canvasHeight / 2 - this.camera.panY / zoom
    const bounds = viewportBounds(scene)
    const x0 = Math.max(bounds.x, Math.floor(cx - halfW))
    const y0 = Math.max(bounds.y, Math.floor(cy - halfH))
    const x1 = Math.min(bounds.x + bounds.width, Math.ceil(cx + halfW))
    const y1 = Math.min(bounds.y + bounds.height, Math.ceil(cy + halfH))
    return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) }
  }

  /**
   * Non-blocking interactive frame: NEVER awaits fetch, NEVER calls onSubmittedWorkDone.
   * Draws resident composite pyramid or coarse preview immediately and queues
   * missing HD tiles in the background Worker pool ordered by center distance.
   */
  private renderFrame(): void {
    if (this.disposed || this.closeAfterSampling || !this.gpu.device || !this.ctx || !this.presentPipeline) return
    const frameStart = performance.now()
    const device = this.gpu.device
    const dpr = Math.max(1, globalThis.devicePixelRatio || 1)
    const cssW = Math.max(1, Math.floor(this.canvas.clientWidth))
    const cssH = Math.max(1, Math.floor(this.canvas.clientHeight))
    const pxW = Math.min(4096, Math.max(1, Math.floor(cssW * dpr)))
    const pxH = Math.min(4096, Math.max(1, Math.floor(cssH * dpr)))
    if (this.canvas.width !== pxW || this.canvas.height !== pxH) {
      this.canvas.width = pxW
      this.canvas.height = pxH
      this.needsRecomposite = true
    }

    const scene = this.scene
    const budget = this.gpu.effectiveBudget
    const maxMip = budget?.maxPyramidMip ?? 3
    const mip = selectMipLevel(this.camera.zoom, maxMip)
    const visRect = this.visibleDocRect(cssW, cssH)

    if (scene && scene.layers.length > 0) {
      const cameraMoving = this.cameraMovedSinceLastFrame
      this.cameraMovedSinceLastFrame = false
      const cached = this.viewportPyramid.get(mip)
      const rectContains = (outer: IntRect, inner: IntRect) =>
        inner.x >= outer.x &&
        inner.y >= outer.y &&
        inner.x + inner.width <= outer.x + outer.width &&
        inner.y + inner.height <= outer.y + outer.height
      const rectCovers = (region: IntRect) => rectContains(region, visRect)
      if (!cameraMoving && this.pendingTileDirtyRect !== null) {
        if (this.belowCache.size > 0) {
          this.tracker.evictCategory('belowCache')
          this.belowCache.clear()
        }
        this.pendingDirtyDocRect = unionRect(this.pendingDirtyDocRect, this.pendingTileDirtyRect)
        this.pendingTileDirtyRect = null
        this.needsRecomposite = true
      }
      const residentBeforeEnqueue = this.areVisibleTilesResidentInRect(scene, visRect, mip)
      // The padded region may only be partly loaded. A pan into the portion
      // backed by the same resident tiles is still exact. New arrivals must
      // first be composited, even when they are already resident on the GPU.
      const cachedCompleteForVis = cached !== undefined && (
        (cached.completeDocRect !== null && rectContains(cached.completeDocRect, visRect)) ||
        (residentBeforeEnqueue && cached.uploadsAtComposite === this.tilesUploadedCount)
      )
      const coversVis =
        !this.needsRecomposite &&
        cached !== undefined &&
        rectCovers(cached.region) &&
        (cachedCompleteForVis || !residentBeforeEnqueue)
      // During continuous pan/zoom, if the exact mip pyramid misses visRect but a covering
      // sibling mip is already resident, present it without stalling the interactive frame
      // and schedule a crisp settle pass once camera motion pauses.
      let motionFallback: {
        mip: number
        entry: {
          texture: GPUTexture
          width: number
          height: number
          region: IntRect
          completeDocRect: IntRect | null
          hasResidentPixels: boolean
        }
      } | null = null
      if (!this.needsRecomposite && !coversVis && cameraMoving) {
        const candidates = [...this.viewportPyramid.entries()]
          .filter(([m, entry]) => m !== mip && entry.hasResidentPixels && rectCovers(entry.region))
          .sort((a, b) => Math.abs(a[0] - mip) - Math.abs(b[0] - mip))
        if (candidates.length > 0) {
          motionFallback = { mip: candidates[0]![0], entry: candidates[0]![1] }
        }
      }
      // An incomplete padded edge must keep streaming, even during a long drag.
      const fastPyramidHit = (coversVis && cachedCompleteForVis) || motionFallback !== null
      // Skip streaming transient intermediate-zoom tiles while actively dragging/zooming with a
      // resident pyramid covering the viewport; the settle timer triggers HD streaming on pause.
      const deferredMotionStream = cameraMoving && fastPyramidHit
      const missingCount = deferredMotionStream
        ? (residentBeforeEnqueue ? 0 : 1)
        : this.enqueueMissingVisibleTiles(scene, visRect, budget?.prefetchRings ?? 1)
      let presentedExactMipHD = false
      if (coversVis && cached) {
        this.tracker.touch(`vppyr:${mip}`)
        this.activePresentTexture = cached.texture
        this.viewportTargetRegion = cached.region
        // No texture can change between these tests on a deferred motion frame.
        const allVisResident = deferredMotionStream
          ? residentBeforeEnqueue
          : this.areVisibleTilesResidentInRect(scene, visRect, mip)
        presentedExactMipHD =
          cachedCompleteForVis &&
          allVisResident &&
          this.pendingTileDirtyRect === null &&
          this.inFlightVisibleTiles.size === 0
        if (cameraMoving || this.pendingTileDirtyRect !== null || !presentedExactMipHD) {
          if (this.settleTimer !== null) clearTimeout(this.settleTimer)
          this.settleTimer = setTimeout(() => {
            this.settleTimer = null
            if (!this.disposed) this.scheduleRender()
          }, 32)
        }
      } else if (motionFallback) {
        // Presenting a coarser/sibling mip during camera motion is NEVER true target-mip HD.
        this.tracker.touch(`vppyr:${motionFallback.mip}`)
        this.activePresentTexture = motionFallback.entry.texture
        this.viewportTargetRegion = motionFallback.entry.region
        presentedExactMipHD = false
        if (this.settleTimer !== null) clearTimeout(this.settleTimer)
        this.settleTimer = setTimeout(() => {
          this.settleTimer = null
          if (!this.disposed) this.scheduleRender()
        }, 32)
      } else if (
        this.needsRecomposite &&
        !this.fullRecompositeRequired &&
        this.pendingDirtyDocRect !== null &&
        cached !== undefined &&
        rectCovers(cached.region)
      ) {
        // Local scissor / dirty sub-rect update into existing viewport pyramid texture!
        const updated = this.recompositeViewportDirtySubRect(device, scene, cached, mip, this.pendingDirtyDocRect)
        this.pendingDirtyDocRect = null
        this.needsRecomposite = false
        if (this.sceneDirtyOtherMips) {
          this.sceneDirtyOtherMips = false
          for (const m of [...this.viewportPyramid.keys()]) {
            if (m !== mip) {
              this.tracker.release(`vppyr:${m}`)
              this.viewportPyramid.delete(m)
            }
          }
        }
        if (!updated) {
          this.pendingTileDirtyRect = null
          this.recompositeViewport(device, scene, visRect, mip)
        }
        const allVisResident = this.areVisibleTilesResidentInRect(scene, visRect, mip)
        const updatedEntry = this.viewportPyramid.get(mip)
        if (updated && updatedEntry) {
          updatedEntry.uploadsAtComposite = -1 // A scissor pass only refreshed its own sub-rectangle.
          updatedEntry.completeDocRect = this.areVisibleTilesResidentInRect(scene, updatedEntry.region, mip)
            ? updatedEntry.region
            : allVisResident
              ? visRect
              : null
          updatedEntry.hasResidentPixels = this.hasAnyVisibleTileResidentInRect(scene, updatedEntry.region, mip)
        }
        presentedExactMipHD =
          allVisResident &&
          missingCount === 0 &&
          this.inFlightVisibleTiles.size === 0 &&
          this.pendingTileDirtyRect === null &&
          this.activePresentTexture !== null
      } else {
        if (this.needsRecomposite && (this.sceneDirtyOtherMips || this.fullRecompositeRequired)) {
          for (const m of [...this.viewportPyramid.keys()]) {
            this.tracker.release(`vppyr:${m}`)
          }
          this.viewportPyramid.clear()
        }
        this.needsRecomposite = false
        this.sceneDirtyOtherMips = false
        this.fullRecompositeRequired = false
        this.pendingDirtyDocRect = null
        // Full recomposite incorporates every currently resident GPU tile for this region,
        // so any pending tile arrival rect collected before this frame is now subsumed.
        this.pendingTileDirtyRect = null
        this.recompositeViewport(device, scene, visRect, mip)
        const allVisResident = this.areVisibleTilesResidentInRect(scene, visRect, mip)
        presentedExactMipHD =
          allVisResident &&
          missingCount === 0 &&
          this.inFlightVisibleTiles.size === 0 &&
          this.pendingTileDirtyRect === null &&
          this.activePresentTexture !== null
      }
      if (presentedExactMipHD) {
        this.previewMode = 'hd'
        if (this.hdRequestStartMs !== null) {
          const convMs = performance.now() - this.hdRequestStartMs
          this.hdConvergenceMs = convMs
          this.hdConvergenceSamples.push(convMs)
          if (this.hdConvergenceSamples.length > 64) this.hdConvergenceSamples.shift()
          this.hdRequestStartMs = null
        }
      } else {
        this.previewMode = 'coarse-preview'
        if (this.hdRequestStartMs === null) {
          this.hdRequestStartMs = performance.now()
        }
        // Guarantee forward convergence whenever no in-flight visible tile callback will wake us up.
        if (this.inFlightVisibleTiles.size === 0 && this.settleTimer === null) {
          const delayMs = cameraMoving ? 32 : 16
          this.settleTimer = setTimeout(() => {
            this.settleTimer = null
            if (!this.disposed) this.scheduleRender()
          }, delayMs)
        }
      }
    } else if (scene) {
      this.previewMode = 'empty'
      this.ensureViewportTarget(device, 64, 64)
      this.clearTexture(device, this.viewportTarget!)
      this.activePresentTexture = this.viewportTarget
      this.viewportTargetRegion = { x: 0, y: 0, width: scene.canvasWidth, height: scene.canvasHeight }
    }

    this.presentToCanvas(device, cssW, cssH, dpr)

    const frameMs = performance.now() - frameStart
    this.lastFrameMs = frameMs
    this.frameSamples.push(frameMs)
    if (this.frameSamples.length > 120) this.frameSamples.shift()
    if (this.coldFirstVisibleMs === null && scene) {
      this.coldFirstVisibleMs = performance.now() - this.openedAtMs
    }
    if (this.frameGovernor.recordFrame(frameMs)) {
      this.gpu.stepDownTier()
    }
    this.emitTelemetry(mip)
  }

  private emitTelemetry(activeMip: number): void {
    if (!this.onTelemetry) return
    this.onTelemetry(this.getTelemetry(activeMip))
  }

  // The preview reads a source-space window. Its mip can differ from
  // the viewport mip when the layer itself has been scaled.
  private layerPreview(layer: CompositorLayer) {
    return this.transformPreview?.layerID === layer.id ? this.transformPreview.transform : layer.deferred?.transform
  }

  private previewWindow(layer: CompositorLayer, manifest: CompositorManifest, rect: IntRect) {
    const t = this.layerPreview(layer)
    if (!t) return null
    const b = manifest.bounds
    const world = { ...b, x: b.x + layer.offset_x, y: b.y + layer.offset_y }
    const mip = this.previewMip(t)
    const src = sourceSupportRectForDestTile(rect, inverseAffineMatrix(t), world)
    return { rect: src && mip > 0 ? intersectRect(expandRect(src, 1 << mip), world) : src, mip }
  }

  private previewMip(t: AffineTransform, zoom = this.camera.zoom) {
    return selectMipLevel(zoom * Math.min(t.scaleX, t.scaleY), 3)
  }

  private enqueueMissingVisibleTiles(
    scene: CompositorScene,
    visRect: IntRect,
    prefetchRings: number,
  ): number {
    const maxMip = this.gpu.effectiveBudget?.maxPyramidMip ?? 3
    const targetMip = selectMipLevel(this.camera.zoom, maxMip)
    const centerX = visRect.x + visRect.width / 2
    const centerY = visRect.y + visRect.height / 2
    // Don't fetch tiles beyond the region the viewport texture can display.
    // Inverse-mapping a full prefetch ring into a reduced layer can otherwise
    // mark the entire original as visible.
    const pad = this.transformPreview
      ? TRANSFORM_HALO << targetMip
      : targetMip >= 2 ? 0 : Math.min(PAN_MARGIN << targetMip, prefetchRings * TILE_EDGE_DEFAULT)
    const expanded = intersectRect(expandRect(visRect, pad), viewportBounds(scene)) ?? visRect

    type TileNeed = {
      tileID: string
      width: number
      height: number
      format: 'rgba8' | 'r8'
      priority: 0 | 1
      distanceSq: number
      manifestRootID: string
      uploadMip: number
      docRect: IntRect
    }

    const needed: TileNeed[] = []
    const seen = new Set<string>()
    let alreadyInFlightVisible = 0
    const inspectManifest = (
      manifestRootID: string | undefined,
      offsetX: number,
      offsetY: number,
      layer?: CompositorLayer,
    ) => {
      if (!manifestRootID) return
      const manifest = scene.manifests.get(manifestRootID)
      if (!manifest) return
      const slotMap = getManifestSlotMap(manifest)
      const preview = layer && this.previewWindow(layer, manifest, expanded)
      if (preview && !preview.rect) return
      const uploadMip = preview?.mip ?? targetMip
      const coords = tileCoordsInRect(preview?.rect ?? expanded, offsetX, offsetY, manifest.bounds, manifest.tile_edge)
      for (const c of coords) {
        const tileID = slotMap.get(`${c.tx},${c.ty}`)
        if (!tileID || seen.has(tileID + ':' + uploadMip)) continue
        seen.add(tileID + ':' + uploadMip)
        const m0Key = `${tileID}:m0`
        const mipKey = `${tileID}:m${uploadMip}`
        if (this.tileTextures.has(m0Key)) {
          this.tracker.touch(m0Key)
          continue
        }
        if (uploadMip > 0 && this.tileTextures.has(mipKey)) {
          this.tracker.touch(mipKey)
          continue
        }
        const inView = !!preview ||
          intersectRect(visRect, { x: c.docX, y: c.docY, width: c.tileWidth, height: c.tileHeight }) !== null
        const flightKey = `${tileID}:m${uploadMip}`
        if (this.inFlightTiles.has(flightKey)) {
          if (inView) {
            this.inFlightVisibleTiles.add(flightKey)
            alreadyInFlightVisible += 1
          }
          continue
        }
        const imported = this.imported.get(tileID)
        if (!imported && this.missingOffline.has(tileID) && globalThis.navigator?.onLine === false) {
          if (inView) alreadyInFlightVisible++
          continue
        }
        if (imported?.block.pixels) {
          this.uploadTileTexture(tileID, imported.block.pixels, imported.width, imported.height, 'rgba8', false, uploadMip)
          continue
        }
        const local = this.localTilePixels.get(tileID)
        if (local) {
          this.uploadTileTexture(tileID, local.pixels, local.width, local.height, local.format, false, uploadMip)
          continue
        }
        const dx = c.docX + c.tileWidth / 2 - centerX
        const dy = c.docY + c.tileHeight / 2 - centerY
        needed.push({
          tileID,
          width: c.tileWidth,
          height: c.tileHeight,
          format: manifest.pixel_format,
          priority: inView ? 0 : 1,
          distanceSq: dx * dx + dy * dy,
          manifestRootID,
          // At mip >= 2 (<= 42% zoom), upload downsampled mip tiles directly (16x-64x smaller VRAM!)
          // so 20-layer 67MP documents never thrash the GPU pool when zoomed out.
          uploadMip,
          docRect: preview ? visRect : { x: c.docX, y: c.docY, width: c.tileWidth, height: c.tileHeight },
        })
      }
    }

    const visibleLayers = collectVisibleLayersFromNodes(buildLayerTree(scene.layers))
    for (const l of visibleLayers) {
      if (l.kind === 'pixel') inspectManifest(l.manifest_root_id, l.offset_x, l.offset_y, l)
      if (l.mask?.enabled && l.mask.manifest_root_id) {
        inspectManifest(l.mask.manifest_root_id, l.offset_x, l.offset_y)
      }
    }

    const visibleNeeded = needed.filter((n) => n.priority === 0)
    const visibleNeededCount = visibleNeeded.length
    const totalVisibleMissing = visibleNeededCount + alreadyInFlightVisible
    if (needed.length === 0) return totalVisibleMissing
    // Prioritize visible tiles first; defer offscreen prefetch ring while visible tiles are loading
    // or while the camera is actively moving so interactive pan/zoom never competes with prefetch uploads.
    const allowPrefetch =
      totalVisibleMissing === 0 &&
      this.inFlightVisibleTiles.size === 0 &&
      performance.now() - this.lastCameraMoveMs >= 180
    const eligible = allowPrefetch ? needed : visibleNeeded
    if (eligible.length === 0) return totalVisibleMissing
    eligible.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.distanceSq - b.distanceSq))

    // Sliding-window streaming cap: keep the Worker pool saturated with the closest visible
    // tiles to the CURRENT camera without queueing thousands of tiles that go stale on pan/zoom.
    const workerCount = this.gpu.effectiveBudget?.workerCount ?? 4
    const maxInFlight = Math.max(128, workerCount * 16)
    const availableSlots = Math.max(0, maxInFlight - this.inFlightTiles.size)
    if (availableSlots === 0) return totalVisibleMissing
    // Cold OPFS reads produce full-resolution RGBA. Limit outstanding reads
    // independently from the remote worker window, especially at low zoom.
    const toDispatch = eligible.slice(0, eligible.some((item) => this.imported.has(item.tileID))
      ? Math.min(availableSlots, Math.max(0, workerCount - this.inFlightTiles.size)) : availableSlots)
    if (!toDispatch.length) return totalVisibleMissing

    if (visibleNeededCount > 0 && this.hdRequestStartMs === null) {
      this.hdRequestStartMs = performance.now()
    }

    // Batch-resolve tickets asynchronously without blocking this frame.
    const uncached = toDispatch.map((n) => n.tileID).filter((id) => !this.tileTicketCache.has(id) && !id.startsWith('local-') && !this.imported.has(id))
    for (const item of toDispatch) {
      const fk = `${item.tileID}:m${item.uploadMip}`
      this.inFlightTiles.add(fk)
      if (item.priority === 0) this.inFlightVisibleTiles.add(fk)
    }

    const boundDeviceEpoch = this.gpu.deviceEpoch
    const boundRevEpoch = scene.revisionEpoch
    const kickOff = async () => {
      try {
        const offline = globalThis.navigator?.onLine === false
        if (!offline && uncached.length > 0) {
          for (let i = 0; i < uncached.length; i += 256) {
            const batch = uncached.slice(i, i + 256)
            const resolved = await this.resolveTickets(batch)
            for (const [id, url] of resolved.entries()) {
              this.tileTicketCache.set(id, url)
            }
          }
        }
        for (const item of toDispatch) {
          const fk = `${item.tileID}:m${item.uploadMip}`
          if (this.disposed || this.gpu.deviceEpoch !== boundDeviceEpoch || this.scene?.revisionEpoch !== boundRevEpoch) {
            this.inFlightTiles.delete(fk)
            this.inFlightVisibleTiles.delete(fk)
            continue
          }
          const url = this.tileTicketCache.get(item.tileID)
          const imported = this.imported.get(item.tileID)
          if (!url && !imported && !offline) {
            this.inFlightTiles.delete(fk)
            this.inFlightVisibleTiles.delete(fk)
            continue
          }
          const cleanCache: OpfsCleanKey = { accountID: this.accountID, tileID: item.tileID }
          const loaded = imported
            ? readBlock(imported.block).then((pixels) => ({ pixels, width: imported.width,
              height: imported.height, format: 'rgba8' as const }))
            : this.pool.fetchAndDecodeTile(offline ? null : url!, {
              expectedWidth: item.width,
              expectedHeight: item.height,
              expectedFormat: item.format,
              cleanCache,
              downsampleMip: item.uploadMip,
              priority: item.priority,
              distanceSq: item.distanceSq,
              epoch: {
                deviceEpoch: boundDeviceEpoch,
                revisionEpoch: boundRevEpoch,
                manifestRootID: item.manifestRootID,
              },
            })
          void loaded.then((decoded) => {
              this.inFlightTiles.delete(fk)
              const wasVisible = this.inFlightVisibleTiles.delete(fk)
              if (
                this.disposed ||
                this.gpu.deviceEpoch !== boundDeviceEpoch ||
                this.scene?.revisionEpoch !== boundRevEpoch
              ) {
                return
              }
              this.uploadTileTexture(
                item.tileID,
                decoded.pixels,
                decoded.width,
                decoded.height,
                decoded.format,
                false,
                item.uploadMip,
                !imported && item.uploadMip > 0 && decoded.format === 'rgba8',
              )
              const curMip = selectMipLevel(this.camera.zoom, this.gpu.effectiveBudget?.maxPyramidMip ?? 3)
              let touchedCurrent = false
              for (const [m, entry] of [...this.viewportPyramid.entries()]) {
                if (m === curMip && intersectRect(entry.region, item.docRect)) {
                  touchedCurrent = true
                }
              }
              if (touchedCurrent || this.viewportPyramid.size === 0 || item.priority === 0 || wasVisible) {
                this.pendingTileDirtyRect = unionRect(this.pendingTileDirtyRect, item.docRect)
                if (!this.cameraMovedSinceLastFrame) {
                  // Coalesce multi-layer tile arrivals: composite immediately once the visible
                  // batch completes, or progressively every 80ms on slow networks (avoids redundant
                  // 20-layer GPU recomposites on every individual tile arrival).
                  const now = performance.now()
                  if (this.inFlightVisibleTiles.size === 0 || now - this.lastProgressiveFlushMs >= 80) {
                    this.lastProgressiveFlushMs = now
                    this.scheduleRender()
                  }
                }
              }
            })
            .catch((err) => {
              this.inFlightTiles.delete(fk)
              this.inFlightVisibleTiles.delete(fk)
              if (!(err instanceof StaleEpochError)) {
                if (offline && !imported && globalThis.navigator?.onLine === false) {
                  this.missingOffline.add(item.tileID)
                  return
                }
                // Allow retry on next navigation if transient.
                this.tileTicketCache.delete(item.tileID)
                if (item.priority === 0 && !this.disposed) {
                  setTimeout(() => {
                    if (!this.disposed) this.scheduleRender()
                  }, 40)
                }
              }
            })
        }
      } catch {
        for (const item of toDispatch) {
          const fk = `${item.tileID}:m${item.uploadMip}`
          this.inFlightTiles.delete(fk)
          this.inFlightVisibleTiles.delete(fk)
        }
      }
    }
    void kickOff()
    return totalVisibleMissing
  }

  private uploadTileTexture(
    tileID: string,
    pixels: Uint8Array,
    width: number,
    height: number,
    format: 'rgba8' | 'r8',
    pinned = false,
    targetMip = 0,
    alreadyDownsampled = false,
  ): boolean {
    const device = this.gpu.device
    if (!device || this.disposed) return false

    // Expand r8 masks into rgba8unorm (R channel) so the 4-sampled-texture pipeline stays uniform.
    let rgba: Uint8Array
    if (format === 'rgba8') {
      rgba = pixels
    } else {
      rgba = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) {
        const v = pixels[i]!
        rgba[i * 4] = v
        rgba[i * 4 + 1] = v
        rgba[i * 4 + 2] = v
        rgba[i * 4 + 3] = 255
      }
    }

    let upW = width
    let upH = height
    if (targetMip > 0 && !alreadyDownsampled) {
      const ds = downsampleRgbaToMip(rgba, width, height, targetMip)
      rgba = ds.pixels
      upW = ds.width
      upH = ds.height
    }

    const tex = this.allocateTileTexture(device, tileID, upW, upH, targetMip, pinned)
    if (!tex) return false
    device.queue.writeTexture(
      { texture: tex },
      rgba.buffer,
      { offset: rgba.byteOffset, bytesPerRow: upW * 4 },
      [upW, upH],
    )
    this.tilesUploadedCount += 1
    return true
  }

  private allocateTileTexture(device: GPUDevice, tileID: string, width: number, height: number, targetMip: number, pinned: boolean) {
    const bytes = width * height * 4
    const key = `${tileID}:m${targetMip}`
    const tex = device.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    })
    const ok = this.tracker.allocate({
      key,
      category: targetMip === 0 ? 'tiles' : 'mips',
      bytes,
      pinned,
      dispose: () => {
        this.destroyTextureSafe(tex)
        this.tileTextures.delete(key)
      },
    })
    if (!ok) {
      tex.destroy()
      return null
    }
    this.tileTextures.set(key, { texture: tex, width, height, mip: targetMip, bytes })
    return tex
  }

  private ensureViewportTarget(device: GPUDevice, width: number, height: number): GPUTexture {
    const w = Math.min(4096, Math.max(1, width))
    const h = Math.min(4096, Math.max(1, height))
    if (this.viewportTarget && this.viewportTargetSize.width === w && this.viewportTargetSize.height === h) {
      return this.viewportTarget
    }
    this.viewportTarget?.destroy()
    this.viewportTarget = device.createTexture({
      size: [w, h],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    })
    this.viewportTargetSize = { width: w, height: h }
    return this.viewportTarget
  }

  private clearTextureOnGpu(encoder: GPUCommandEncoder, tex: GPUTexture): void {
    const pass = encoder.beginRenderPass({
      label: 'clear-scratch-patch',
      colorAttachments: [
        {
          view: tex.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
        },
      ],
    })
    pass.end()
  }

  private clearTexture(device: GPUDevice, tex: GPUTexture): void {
    const w = tex.width
    const h = tex.height
    const rowBytes = align256(w * 4)
    const zeros = new Uint8Array(rowBytes * Math.min(h, 64))
    for (let y = 0; y < h; y += 64) {
      const rows = Math.min(64, h - y)
      device.queue.writeTexture(
        { texture: tex, origin: [0, y, 0] },
        zeros.buffer,
        { bytesPerRow: rowBytes },
        [w, rows],
      )
    }
  }

  private areNodesTilesResident(
    scene: CompositorScene,
    nodes: readonly LayerTreeNode[],
    docRect: IntRect,
    mipLevel = 0,
  ): boolean {
    const hasTile = (tileID: string, mip = mipLevel): boolean =>
      this.tileTextures.has(`${tileID}:m0`) || (mip > 0 && this.tileTextures.has(`${tileID}:m${mip}`))
    const layers = collectVisibleLayersFromNodes(nodes)
    for (const l of layers) {
      if (l.kind === 'pixel' && l.manifest_root_id) {
        const m = scene.manifests.get(l.manifest_root_id)
        if (!m) return false
        const slotMap = getManifestSlotMap(m)
        const preview = this.previewWindow(l, m, docRect)
        if (preview && !preview.rect) continue
        const coords = tileCoordsInRect(preview?.rect ?? docRect, l.offset_x, l.offset_y, m.bounds, m.tile_edge)
        for (const c of coords) {
          const tileID = slotMap.get(`${c.tx},${c.ty}`)
          if (tileID && !hasTile(tileID, preview?.mip)) return false
        }
      }
      if (l.mask?.enabled && l.mask.manifest_root_id) {
        const m = scene.manifests.get(l.mask.manifest_root_id)
        if (!m) return false
        const slotMap = getManifestSlotMap(m)
        const coords = tileCoordsInRect(docRect, l.offset_x, l.offset_y, m.bounds, m.tile_edge)
        for (const c of coords) {
          const tileID = slotMap.get(`${c.tx},${c.ty}`)
          if (tileID && !hasTile(tileID)) return false
        }
      }
    }
    return true
  }

  // Resolve alpha at the clicked document pixel with the same transform,
  // dissolve, opacity, fill and mask passes as the viewport. Never read the
  // whole viewport or download lower layers underneath an opaque hit.
  pickLayerAt(x: number, y: number, signal: AbortSignal): Promise<string | null> {
    const scene = this.scene
    if (!scene || x < 0 || y < 0 || x >= scene.canvasWidth || y >= scene.canvasHeight) {
      return Promise.resolve(null)
    }
    const point = { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 }
    const stale = () => signal.aborted || this.disposed || this.scene !== scene
    return this.queueReadback(async () => {
      if (stale()) return null
      const targets = [...pickTargets(buildLayerTree(scene.layers), point)]
      for (let i = 0; i < targets.length;) {
        const batch: PickTarget[] = []
        // Batch already resident candidates into one small readback. A cold
        // candidate needs just its own source footprint and ancestor masks.
        while (i < targets.length && batch.length < 8 &&
            this.areNodesTilesResident(scene, [targets[i]!.branch], point)) {
          batch.push(targets[i++]!)
        }
        let pins: string[] = []
        if (!batch.length) {
          const target = targets[i++]!
          batch.push(target)
          const layers = collectVisibleLayersFromNodes([target.branch])
          const ids = this.collectTileIDsInRect({ ...scene, layers }, point, true)
          pins = await this.ensureTilesResidentPinned(ids)
        }
        try {
          if (stale()) return null
          const id = await this.readPickBatch(scene, point, batch)
          if (stale()) return null
          if (id) return id
        } finally {
          this.unpinTiles(pins)
        }
      }
      return null
    })
  }

  private async readPickBatch(scene: CompositorScene, point: IntRect, batch: PickTarget[]) {
    const device = this.gpu.device
    if (!device) return null
    const rb = this.allocateTrackedBuffer(device, 'pick-alpha', batch.length * 4,
      GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ)
    try {
      const encoder = device.createCommandEncoder({ label: 'pick-layer' })
      this.inCommandEncoding = true
      try {
        for (const [index, target] of batch.entries()) {
          const pixel = this.compositeNodeList(device, encoder, scene, [target.branch], point, 1, 1, 1, false)
          this.pendingDestroyTrackedKeys.push(pixel.key)
          encoder.copyTextureToBuffer({ texture: pixel.texture }, { buffer: rb.buffer, offset: index * 4 }, [1, 1])
        }
        device.queue.submit([encoder.finish()])
      } finally {
        this.inCommandEncoding = false
        this.flushPendingDestroy()
      }
      await rb.buffer.mapAsync(GPUMapMode.READ)
      const pixels = new Uint8Array(rb.buffer.getMappedRange())
      const hit = batch.find((_, i) => pixels[i * 4 + 3] > 0)
      rb.buffer.unmap()
      return hit?.id ?? null
    } finally {
      this.tracker.release(rb.key)
    }
  }

  private areVisibleTilesResidentInRect(
    scene: CompositorScene,
    docRect: IntRect,
    mipLevel = 0,
  ): boolean {
    return this.areNodesTilesResident(scene, buildLayerTree(scene.layers), docRect, mipLevel)
  }

  private hasAnyVisibleTileResidentInRect(
    scene: CompositorScene,
    docRect: IntRect,
    mipLevel = 0,
  ): boolean {
    const hasTile = (tileID: string, mip = mipLevel): boolean =>
      this.tileTextures.has(`${tileID}:m0`) || (mip > 0 && this.tileTextures.has(`${tileID}:m${mip}`))
    const layers = collectVisibleLayersFromNodes(buildLayerTree(scene.layers))
    let anySlotted = false
    for (const l of layers) {
      if (l.kind === 'pixel' && l.manifest_root_id) {
        const m = scene.manifests.get(l.manifest_root_id)
        if (!m) continue
        const slotMap = getManifestSlotMap(m)
        const preview = this.previewWindow(l, m, docRect)
        if (preview && !preview.rect) continue
        const coords = tileCoordsInRect(preview?.rect ?? docRect, l.offset_x, l.offset_y, m.bounds, m.tile_edge)
        for (const c of coords) {
          const tileID = slotMap.get(`${c.tx},${c.ty}`)
          if (!tileID) continue
          anySlotted = true
          if (hasTile(tileID, preview?.mip)) return true
        }
      }
    }
    return !anySlotted
  }

  private splitNodesForBelowCache(scene: CompositorScene): {
    allNodes: LayerTreeNode[]
    belowNodes: LayerTreeNode[]
    aboveNodes: LayerTreeNode[]
    belowSig: string
  } {
    const allNodes = flattenPassThroughNodes(buildLayerTree(scene.layers))
    if (!this.activeLayerID) {
      return { allNodes, belowNodes: [], aboveNodes: allNodes, belowSig: '' }
    }
    const activeIdx = allNodes.findIndex((n) => nodeContainsLayer(n, this.activeLayerID!))
    if (activeIdx <= 0) {
      return { allNodes, belowNodes: [], aboveNodes: allNodes, belowSig: '' }
    }
    const belowNodes = allNodes.slice(0, activeIdx)
    const aboveNodes = allNodes.slice(activeIdx)
    const belowSig = ImageCompositor.belowDepsSignature(collectVisibleLayersFromNodes(belowNodes))
    return { allNodes, belowNodes, aboveNodes, belowSig }
  }

  /**
   * Local scissor / dirty sub-rect update into an existing cached viewport pyramid
   * texture using belowCache when layers below activeLayerID did not change.
   */
  private recompositeViewportDirtySubRect(
    device: GPUDevice,
    scene: CompositorScene,
    cached: { texture: GPUTexture; width: number; height: number; region: IntRect },
    mip: number,
    dirtyDocRect: IntRect,
  ): boolean {
    const scale = 1 << mip
    const expanded = expandRect(dirtyDocRect, 2 * scale)
    const clipped = intersectRect(cached.region, expanded)
    if (!clipped) {
      this.tracker.touch(`vppyr:${mip}`)
      this.activePresentTexture = cached.texture
      this.viewportTargetRegion = cached.region
      return true
    }

    const pxX0 = Math.max(0, Math.floor((clipped.x - cached.region.x) / scale))
    const pxY0 = Math.max(0, Math.floor((clipped.y - cached.region.y) / scale))
    const pxX1 = Math.min(cached.width, Math.ceil((clipped.x + clipped.width - cached.region.x) / scale))
    const pxY1 = Math.min(cached.height, Math.ceil((clipped.y + clipped.height - cached.region.y) / scale))
    const subW = pxX1 - pxX0
    const subH = pxY1 - pxY0
    if (subW <= 0 || subH <= 0) {
      this.tracker.touch(`vppyr:${mip}`)
      this.activePresentTexture = cached.texture
      this.viewportTargetRegion = cached.region
      return true
    }
    if (subW >= cached.width && subH >= cached.height) {
      return false
    }

    const subDocRect: IntRect = {
      x: cached.region.x + pxX0 * scale,
      y: cached.region.y + pxY0 * scale,
      width: subW * scale,
      height: subH * scale,
    }

    const encoder = device.createCommandEncoder({ label: `viewport-dirty-subrect-m${mip}` })
    this.inCommandEncoding = true
    try {
      const { allNodes, belowNodes, aboveNodes, belowSig } = this.splitNodesForBelowCache(scene)
      const belowKey = `below:${mip}`
      const cachedBelow = this.belowCache.get(belowKey)
      let pinnedBelowKey: string | null = null
      let subRes: TrackedScratchTexture
      try {
        if (
          belowNodes.length > 0 &&
          cachedBelow &&
          cachedBelow.depsHash === belowSig &&
          cachedBelow.width === cached.width &&
          cachedBelow.height === cached.height &&
          rectsEqual(cachedBelow.region, cached.region)
        ) {
          this.belowCacheHits += 1
          this.tracker.touch(belowKey)
          this.tracker.setPinned(belowKey, true)
          pinnedBelowKey = belowKey
          subRes = this.compositeNodeList(
            device,
            encoder,
            scene,
            aboveNodes,
            subDocRect,
            subW,
            subH,
            scale,
            false,
            { texture: cachedBelow.texture, srcOriginX: pxX0, srcOriginY: pxY0 },
          )
        } else {
          subRes = this.compositeNodeList(
            device,
            encoder,
            scene,
            allNodes,
            subDocRect,
            subW,
            subH,
            scale,
            false,
          )
        }
        encoder.copyTextureToTexture(
          { texture: subRes.texture },
          { texture: cached.texture, origin: [pxX0, pxY0, 0] },
          [subW, subH],
        )
        this.pendingDestroyTrackedKeys.push(subRes.key)
        device.queue.submit([encoder.finish()])
        this.partialScissorUpdates += 1
        this.tracker.touch(`vppyr:${mip}`)
        this.activePresentTexture = cached.texture
        this.viewportTargetRegion = cached.region
        return true
      } finally {
        if (pinnedBelowKey) this.tracker.setPinned(pinnedBelowKey, false)
      }
    } finally {
      this.inCommandEncoding = false
      this.flushPendingDestroy()
    }
  }

  /**
   * Composites visible document region at the selected mip level using the
   * 4-sampled-texture WGSL compute pipeline, real belowCache, and tracked scratch pool.
   */
  private recompositeViewport(
    device: GPUDevice,
    scene: CompositorScene,
    visRect: IntRect,
    mip: number,
  ): void {
    const scale = 1 << mip
    // A live transform invalidates its output every frame. Keep only the
    // sampling halo, not the speculative pan margin, for this short-lived target.
    const padDoc = (this.transformPreview ? TRANSFORM_HALO : PAN_MARGIN) * scale
    const maxEdge = 2560
    const maxSpanDoc = maxEdge * scale
    const bounds = viewportBounds(scene)
    const right = bounds.x + bounds.width
    const bottom = bounds.y + bounds.height
    let paddedX0 = Math.max(bounds.x, visRect.x - padDoc)
    let paddedY0 = Math.max(bounds.y, visRect.y - padDoc)
    let paddedX1 = Math.min(right, visRect.x + visRect.width + padDoc)
    let paddedY1 = Math.min(bottom, visRect.y + visRect.height + padDoc)
    if (paddedX1 - paddedX0 > maxSpanDoc) {
      const cx = Math.floor(visRect.x + visRect.width / 2)
      paddedX0 = Math.max(bounds.x, Math.min(right - maxSpanDoc, cx - Math.floor(maxSpanDoc / 2)))
      paddedX1 = Math.min(right, paddedX0 + maxSpanDoc)
    }
    if (paddedY1 - paddedY0 > maxSpanDoc) {
      const cy = Math.floor(visRect.y + visRect.height / 2)
      paddedY0 = Math.max(bounds.y, Math.min(bottom - maxSpanDoc, cy - Math.floor(maxSpanDoc / 2)))
      paddedY1 = Math.min(bottom, paddedY0 + maxSpanDoc)
    }
    const outW = Math.min(maxEdge, Math.max(1, Math.ceil((paddedX1 - paddedX0) / scale)))
    const outH = Math.min(maxEdge, Math.max(1, Math.ceil((paddedY1 - paddedY0) / scale)))
    const region: IntRect = {
      x: paddedX0,
      y: paddedY0,
      width: outW * scale,
      height: outH * scale,
    }

    const encoder = device.createCommandEncoder({ label: `viewport-recomposite-m${mip}` })
    this.inCommandEncoding = true
    let newlyPromotedBelowKey: string | null = null
    try {
      const { allNodes, belowNodes, aboveNodes, belowSig } = this.splitNodesForBelowCache(scene)
      const belowKey = `below:${mip}`
      const cachedBelow = this.belowCache.get(belowKey)
      let pinnedBelowKey: string | null = null
      let result: TrackedScratchTexture
      try {
        if (
          belowNodes.length > 0 &&
          cachedBelow &&
          cachedBelow.depsHash === belowSig &&
          cachedBelow.width === outW &&
          cachedBelow.height === outH &&
          rectsEqual(cachedBelow.region, region)
        ) {
          this.belowCacheHits += 1
          this.tracker.touch(belowKey)
          this.tracker.setPinned(belowKey, true)
          pinnedBelowKey = belowKey
          result = this.compositeNodeList(
            device,
            encoder,
            scene,
            aboveNodes,
            region,
            outW,
            outH,
            scale,
            false,
            { texture: cachedBelow.texture, srcOriginX: 0, srcOriginY: 0 },
          )
        } else if (belowNodes.length > 0 && this.areNodesTilesResident(scene, belowNodes, region, mip)) {
          this.belowCacheMisses += 1
          const belowRes = this.compositeNodeList(
            device,
            encoder,
            scene,
            belowNodes,
            region,
            outW,
            outH,
            scale,
            false,
          )
          const promotedBelow = this.tracker.reclassify(
            belowRes.key,
            belowKey,
            'belowCache',
            true,
            () => {
              this.destroyTextureSafe(belowRes.texture)
              if (this.belowCache.get(belowKey)?.texture === belowRes.texture) {
                this.belowCache.delete(belowKey)
              }
            },
          )
          if (promotedBelow) {
            pinnedBelowKey = belowKey
            newlyPromotedBelowKey = belowKey
            this.belowCache.set(belowKey, {
              texture: belowRes.texture,
              depsHash: belowSig,
              region,
              width: outW,
              height: outH,
              bytes: outW * outH * 4,
            })
          } else {
            this.pendingDestroyTrackedKeys.push(belowRes.key)
          }
          result = this.compositeNodeList(
            device,
            encoder,
            scene,
            aboveNodes,
            region,
            outW,
            outH,
            scale,
            false,
            { texture: belowRes.texture, srcOriginX: 0, srcOriginY: 0 },
          )
        } else {
          if (belowNodes.length > 0) this.belowCacheMisses += 1
          result = this.compositeNodeList(
            device,
            encoder,
            scene,
            allNodes,
            region,
            outW,
            outH,
            scale,
            false,
          )
        }
      } finally {
        if (pinnedBelowKey) this.tracker.setPinned(pinnedBelowKey, false)
      }

      const pyrKey = `vppyr:${mip}`
      const pinPyramid = this.tracker.limitBytes > 200 * 1024 * 1024
      const promoted = this.tracker.reclassify(result.key, pyrKey, 'mips', pinPyramid, () => {
        this.destroyTextureSafe(result.texture)
        if (this.viewportPyramid.get(mip)?.texture === result.texture) {
          this.viewportPyramid.delete(mip)
        }
        if (this.activePresentTexture === result.texture) {
          this.activePresentTexture = null
        }
      })

      const completeDocRect: IntRect | null = this.areVisibleTilesResidentInRect(scene, region, mip)
        ? region
        : this.areVisibleTilesResidentInRect(scene, visRect, mip)
          ? visRect
          : null
      const hasResidentPixels = this.hasAnyVisibleTileResidentInRect(scene, region, mip)
      if (promoted) {
        this.viewportPyramid.set(mip, {
          texture: result.texture,
          width: outW,
          height: outH,
          region,
          completeDocRect,
          uploadsAtComposite: this.tilesUploadedCount,
          hasResidentPixels,
        })
        device.queue.submit([encoder.finish()])
        newlyPromotedBelowKey = null
        this.activePresentTexture = result.texture
        this.viewportTargetRegion = region
      } else {
        const target = this.ensureViewportTarget(device, outW, outH)
        encoder.copyTextureToTexture({ texture: result.texture }, { texture: target }, [outW, outH])
        this.pendingDestroyTrackedKeys.push(result.key)
        device.queue.submit([encoder.finish()])
        newlyPromotedBelowKey = null
        this.activePresentTexture = target
        this.viewportTargetRegion = region
      }
    } catch (err) {
      if (newlyPromotedBelowKey) {
        this.tracker.release(newlyPromotedBelowKey)
        this.belowCache.delete(newlyPromotedBelowKey)
      }
      throw err
    } finally {
      this.inCommandEncoding = false
      this.flushPendingDestroy()
    }
  }

  /**
   * Shared WGSL Compute composite kernel used by BOTH viewport rendering AND
   * striped offscreen export so viewport & exported RGBA match with maxAbsDiff === 0.
   * Returns a tracked scratch texture whose lifetime is owned by the caller
   * (must be released/destroyed strictly AFTER device.queue.submit).
   */
  compositeRectToTexture(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    scene: CompositorScene,
    docRect: IntRect,
    outW: number,
    outH: number,
    mipScale: number,
    strictTiles = false,
  ): TrackedScratchTexture {
    const tree = buildLayerTree(scene.layers)
    return this.compositeNodeList(device, encoder, scene, tree, docRect, outW, outH, mipScale, strictTiles)
  }

  /**
   * Recursive composite pass with dedicated local ping/pong scratch textures per
   * isolated group so nested isolated groups NEVER clobber outer ping/pong buffers
   * and NEVER destroy any texture before queue.submit().
   */
  private compositeNodeList(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    scene: CompositorScene,
    nodes: readonly LayerTreeNode[],
    docRect: IntRect,
    outW: number,
    outH: number,
    mipScale: number,
    strictTiles: boolean,
    initialBottom?: { texture: GPUTexture; srcOriginX: number; srcOriginY: number },
  ): TrackedScratchTexture {
    // Track EVERY scratch texture allocated in this recursive frame so any allocation failure
    // (e.g. deeply nested isolated groups exceeding Low-tier budget) releases 100% of held scratch.
    const localOwned = new Set<string>()
    try {
      const ping = this.allocateTrackedScratchTexture(device, 'comp-ping', outW, outH, strictTiles)
      localOwned.add(ping.key)
      // A cached bottom starting at (0,0) can be sampled directly. Never write
      // into it or return it as our output. One top layer then needs only ping.
      const direct = initialBottom?.srcOriginX === 0 && initialBottom.srcOriginY === 0
      const copyBottom = () => {
        if (!initialBottom) return
        encoder.copyTextureToTexture(
          { texture: initialBottom.texture, origin: [initialBottom.srcOriginX, initialBottom.srcOriginY, 0] },
          { texture: ping.texture },
          [outW, outH],
        )
      }
      if (!direct) copyBottom()
      let cur: TrackedScratchTexture | null = direct ? null : ping
      let pong: TrackedScratchTexture | undefined
      const nextTarget = () => {
        if (cur !== ping) return ping
        if (!pong) {
          pong = this.allocateTrackedScratchTexture(device, 'comp-pong', outW, outH, strictTiles)
          localOwned.add(pong.key)
        }
        return pong
      }
      // Reuse a single GPU-cleared layer scratch & mask scratch across all sibling layers in this
      // encoder pass (cuts 20-layer peak scratch VRAM by 20x from ~168 MiB down to ~8 MiB).
      const scratch: { layer: TrackedScratchTexture | null; mask: TrackedScratchTexture | null } = {
        layer: null,
        mask: null,
      }
      const walkNodes = (list: readonly LayerTreeNode[]) => {
        for (const node of list) {
          const l = node.layer
          if (!l.visible) continue
          if (l.kind === 'group') {
            if (isPassThroughGroup(l)) {
              walkNodes(node.children)
            } else {
              // Isolated group renders its children into its own private ping/pong textures.
              const iso = this.compositeNodeList(
                device,
                encoder,
                scene,
                node.children,
                docRect,
                outW,
                outH,
                mipScale,
                strictTiles,
              )
              localOwned.add(iso.key)

              let groupMask: TrackedScratchTexture | null = null
              if (l.mask?.enabled && l.mask.manifest_root_id) {
                groupMask = this.assembleManifestPatch(
                  device,
                  encoder,
                  scene.manifests.get(l.mask.manifest_root_id),
                  l.offset_x,
                  l.offset_y,
                  docRect,
                  outW,
                  outH,
                  mipScale,
                  strictTiles,
                  scratch.mask ?? undefined,
                )
                if (groupMask && !scratch.mask) {
                  scratch.mask = groupMask
                  localOwned.add(groupMask.key)
                }
              }

              const dst = nextTarget()
              this.dispatchCompositePass(device, encoder, {
                bottom: cur?.texture ?? initialBottom!.texture,
                top: iso.texture,
                mask: groupMask?.texture ?? this.white1x1!,
                output: dst.texture,
                mode: blendModeCode(l.blend_mode === 'pass_through' ? 'normal' : l.blend_mode),
                docOriginX: docRect.x,
                docOriginY: docRect.y,
                seed: dissolveSeedForLayer(l.id),
                opacity: l.opacity,
                fillOpacity: l.fill_opacity,
                hasMask: Boolean(groupMask),
                maskDefault: l.mask?.enabled ? (l.mask.default_fill === 'black' ? 0 : 1) : 1,
                maskDensity: l.mask?.density ?? 1,
                mipScale,
              })
              cur = dst
            }
            continue
          }

          const isTransformed = !strictTiles && !!this.layerPreview(l)
          const layerPatch = this.assembleLayerPatch(
            device,
            encoder,
            scene,
            l,
            docRect,
            outW,
            outH,
            mipScale,
            strictTiles,
            isTransformed ? undefined : (scratch.layer ?? undefined),
          )
          if (!layerPatch) continue
          if (isTransformed) {
            localOwned.add(layerPatch.key)
          } else if (!scratch.layer) {
            scratch.layer = layerPatch
            localOwned.add(layerPatch.key)
          }

          let maskPatch: TrackedScratchTexture | null = null
          const hasMask = Boolean(l.mask?.enabled && l.mask.manifest_root_id)
          if (hasMask && l.mask?.manifest_root_id) {
            maskPatch = this.assembleManifestPatch(
              device,
              encoder,
              scene.manifests.get(l.mask.manifest_root_id),
              l.offset_x,
              l.offset_y,
              docRect,
              outW,
              outH,
              mipScale,
              strictTiles,
              scratch.mask ?? undefined,
            )
            if (maskPatch && !scratch.mask) {
              scratch.mask = maskPatch
              localOwned.add(maskPatch.key)
            }
          }

          const dst = nextTarget()
          this.dispatchCompositePass(device, encoder, {
            bottom: cur?.texture ?? initialBottom!.texture,
            top: layerPatch.texture,
            mask: maskPatch?.texture ?? this.white1x1!,
            output: dst.texture,
            mode: blendModeCode(l.blend_mode),
            docOriginX: docRect.x,
            docOriginY: docRect.y,
            seed: dissolveSeedForLayer(l.id),
            opacity: l.opacity,
            fillOpacity: l.fill_opacity,
            hasMask: Boolean(maskPatch),
            maskDefault: l.mask?.enabled ? (l.mask.default_fill === 'black' ? 0 : 1) : 1,
            maskDensity: l.mask?.density ?? 1,
            mipScale,
          })
          cur = dst
        }
      }

      walkNodes(nodes)
      // No drawable upper layer (hidden, outside the view, or still loading).
      if (!cur) {
        copyBottom()
        cur = ping
      }
      for (const k of localOwned) {
        if (k !== cur.key) {
          this.pendingDestroyTrackedKeys.push(k)
        }
      }
      return cur
    } catch (err) {
      for (const k of localOwned) {
        this.pendingDestroyTrackedKeys.push(k)
      }
      if (!this.inCommandEncoding) {
        this.flushPendingDestroy()
      }
      throw err
    }
  }

  flushPendingDestroy(): void {
    while (this.pendingDestroyTrackedKeys.length > 0) {
      this.tracker.release(this.pendingDestroyTrackedKeys.pop()!)
    }
    while (this.pendingDestroyRawTextures.length > 0) {
      this.pendingDestroyRawTextures.pop()!.destroy()
    }
    while (this.pendingDestroyRawBuffers.length > 0) {
      this.pendingDestroyRawBuffers.pop()!.destroy()
    }
  }

  private assembleLayerPatch(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    scene: CompositorScene,
    layer: CompositorLayer,
    docRect: IntRect,
    outW: number,
    outH: number,
    mipScale: number,
    strictTiles: boolean,
    reuse?: TrackedScratchTexture,
  ): TrackedScratchTexture | null {
    if (!layer.manifest_root_id) return null
    const manifest = scene.manifests.get(layer.manifest_root_id)
    if (!manifest) {
      if (strictTiles) {
        throw new Error(`图层 ${layer.id} 缺少分块清单：${layer.manifest_root_id}`)
      }
      return null
    }

    const preview = !strictTiles && this.layerPreview(layer)
    if (preview) {
      return this.renderTransformedPatch(
        device,
        encoder,
        manifest,
        layer.offset_x,
        layer.offset_y,
        preview,
        docRect,
        outW,
        outH,
        strictTiles,
        mipScale,
      )
    }

    return this.assembleManifestPatch(
      device,
      encoder,
      manifest,
      layer.offset_x,
      layer.offset_y,
      docRect,
      outW,
      outH,
      mipScale,
      strictTiles,
      reuse,
    )
  }

  private assembleManifestPatch(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    manifest: CompositorManifest | undefined,
    offsetX: number,
    offsetY: number,
    docRect: IntRect,
    outW: number,
    outH: number,
    mipScale: number,
    strictTiles: boolean,
    reuse?: TrackedScratchTexture,
  ): TrackedScratchTexture | null {
    if (!manifest || (!manifest.tiles.length && !manifest.sampledSlots)) return null
    const coords = tileCoordsInRect(docRect, offsetX, offsetY, manifest.bounds, manifest.tile_edge)
    if (coords.length === 0) return null

    const slotMap = getManifestSlotMap(manifest)

    const mipLevelCheck = mipScale > 1 ? Math.round(Math.log2(mipScale)) : 0
    let anySlotted = false
    let anyResident = false
    for (const c of coords) {
      const tileID = slotMap.get(`${c.tx},${c.ty}`)
      if (!tileID) continue
      anySlotted = true
      if (this.tileTextures.has(`${tileID}:m0`) || (mipLevelCheck > 0 && this.tileTextures.has(`${tileID}:m${mipLevelCheck}`))) {
        anyResident = true
      } else if (strictTiles) {
        throw new Error(`导出/重采样所需分块缺失（未驻留或已被淘汰）：${tileID}`)
      }
    }
    if (!anySlotted || !anyResident) return null

    let patch: TrackedScratchTexture
    if (reuse) {
      patch = reuse
      this.clearTextureOnGpu(encoder, patch.texture)
    } else {
      patch = this.allocateTrackedScratchTexture(device, 'layer-patch', outW, outH, strictTiles)
      // Freshly allocated WebGPU GPUTextures are guaranteed zero-initialized per W3C WebGPU spec §12.1.
    }

    if (mipScale === 1) {
      for (const c of coords) {
        const tileID = slotMap.get(`${c.tx},${c.ty}`)
        if (!tileID) continue
        const rec = this.tileTextures.get(`${tileID}:m0`)
        if (!rec) {
          if (strictTiles) {
            throw new Error(`导出/重采样分块缺失：${tileID}`)
          }
          continue
        }
        this.tracker.touch(`${tileID}:m0`)
        const clip = intersectRect(docRect, { x: c.docX, y: c.docY, width: c.tileWidth, height: c.tileHeight })
        if (!clip) continue
        const srcX = clip.x - c.docX
        const srcY = clip.y - c.docY
        const dstX = clip.x - docRect.x
        const dstY = clip.y - docRect.y
        const copyW = Math.min(clip.width, outW - dstX, rec.width - srcX)
        const copyH = Math.min(clip.height, outH - dstY, rec.height - srcY)
        if (copyW <= 0 || copyH <= 0) continue
        encoder.copyTextureToTexture(
          { texture: rec.texture, origin: [srcX, srcY, 0] },
          { texture: patch.texture, origin: [dstX, dstY, 0] },
          [copyW, copyH],
        )
      }
      return patch
    }

    // Mip-scaled assembly via GPU downsample chain on resident tiles so cross-mip rendering matches downsample.wgsl.
    const mipLevel = Math.round(Math.log2(mipScale))
    for (const c of coords) {
      const tileID = slotMap.get(`${c.tx},${c.ty}`)
      if (!tileID) continue
      const mipRec = this.ensureTileMip(device, encoder, tileID, mipLevel, strictTiles)
      if (!mipRec) {
        if (strictTiles) {
          throw new Error(`导出/重采样分块 mip 缺失：${tileID}:m${mipLevel}`)
        }
        continue
      }
      const clip = intersectRect(docRect, { x: c.docX, y: c.docY, width: c.tileWidth, height: c.tileHeight })
      if (!clip) continue
      const srcX = Math.floor((clip.x - c.docX) / mipScale)
      const srcY = Math.floor((clip.y - c.docY) / mipScale)
      const dstX = Math.floor((clip.x - docRect.x) / mipScale)
      const dstY = Math.floor((clip.y - docRect.y) / mipScale)
      const copyW = Math.min(Math.ceil(clip.width / mipScale), outW - dstX, mipRec.width - srcX)
      const copyH = Math.min(Math.ceil(clip.height / mipScale), outH - dstY, mipRec.height - srcY)
      if (copyW <= 0 || copyH <= 0) continue
      encoder.copyTextureToTexture(
        { texture: mipRec.texture, origin: [srcX, srcY, 0] },
        { texture: patch.texture, origin: [dstX, dstY, 0] },
        [copyW, copyH],
      )
    }
    return patch
  }

  private ensureTileMip(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    tileID: string,
    mipLevel: number,
    strictTiles = false,
  ): TileTextureRecord | null {
    const key = `${tileID}:m${mipLevel}`
    const existing = this.tileTextures.get(key)
    if (existing) {
      this.tracker.touch(key)
      return existing
    }
    const base = this.tileTextures.get(`${tileID}:m0`)
    if (!base || !this.downsamplePipeline) return null
    if (mipLevel <= 0) return base

    const prev = this.ensureTileMip(device, encoder, tileID, mipLevel - 1, strictTiles)
    if (!prev) return null
    const nextW = Math.max(1, Math.ceil(prev.width / 2))
    const nextH = Math.max(1, Math.ceil(prev.height / 2))
    const bytes = nextW * nextH * 4
    const tex = device.createTexture({
      size: [nextW, nextH],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_SRC,
    })
    const ok = this.tracker.allocate({
      key,
      category: 'mips',
      bytes,
      pinned: false,
      dispose: () => {
        this.destroyTextureSafe(tex)
        this.tileTextures.delete(key)
      },
    })
    if (!ok) {
      tex.destroy()
      if (strictTiles) {
        throw new Error(`GPU 显存池预算不足，无法生成分块 mip：${key}`)
      }
      return prev
    }
    const bg = device.createBindGroup({
      layout: this.downsamplePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: prev.texture.createView() },
        { binding: 1, resource: tex.createView() },
      ],
    })
    const pass = encoder.beginComputePass()
    pass.setPipeline(this.downsamplePipeline)
    pass.setBindGroup(0, bg)
    pass.dispatchWorkgroups(Math.ceil(nextW / 8), Math.ceil(nextH / 8))
    pass.end()
    const rec: TileTextureRecord = { texture: tex, width: nextW, height: nextH, mip: mipLevel, bytes }
    this.tileTextures.set(key, rec)
    return rec
  }

  private renderTransformedPatch(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    manifest: CompositorManifest,
    offsetX: number,
    offsetY: number,
    transform: AffineTransform,
    destRect: IntRect,
    outW: number,
    outH: number,
    strictTiles = false,
    destStep = 1,
  ): TrackedScratchTexture | null {
    if (!this.resamplePipeline) return null
    const inv = inverseAffineMatrix(transform)
    const layerWorld: IntRect = {
      x: offsetX + manifest.bounds.x,
      y: offsetY + manifest.bounds.y,
      width: manifest.bounds.width,
      height: manifest.bounds.height,
    }
    const footprint = sourceSupportRectForDestTile(destRect, inv, layerWorld)
    if (!footprint) return null
    // At minification, prefilter the original tiles before the final bilinear
    // sample. Align the window to the layer grid so neighbouring patches agree.
    const mip = strictTiles
      ? Math.min(3, Math.max(0, Math.floor(-Math.log2(Math.max(transform.scaleX, transform.scaleY)))))
      : this.previewMip(transform)
    const step = 1 << mip
    const region = step === 1 ? footprint : intersectRect(expandRect(footprint, step), layerWorld)!
    const x = layerWorld.x + Math.floor((region.x - layerWorld.x) / step) * step
    const y = layerWorld.y + Math.floor((region.y - layerWorld.y) / step) * step
    const support = { x, y, width: region.x + region.width - x, height: region.y + region.height - y }
    const supW = Math.ceil(support.width / step)
    const supH = Math.ceil(support.height / step)
    const srcPatch = this.assembleManifestPatch(
      device, encoder, manifest, offsetX, offsetY, support, supW, supH, step, strictTiles,
    )
    if (!srcPatch) return null
    this.pendingDestroyTrackedKeys.push(srcPatch.key)

    const outTex = this.allocateTrackedScratchTexture(device, 'resample-out', outW, outH, strictTiles)
    try {
      this.dispatchResample(device, encoder, srcPatch.texture, outTex.texture, {
        destX: destRect.x, destY: destRect.y, destStep,
        srcX: (x - layerWorld.x) / step, srcY: (y - layerWorld.y) / step, srcStep: step,
        layerX: layerWorld.x, layerY: layerWorld.y, inv,
      })
      return outTex
    } catch (err) {
      this.pendingDestroyTrackedKeys.push(outTex.key)
      if (!this.inCommandEncoding) {
        this.flushPendingDestroy()
      }
      throw err
    }
  }

  // One layout for resample.wgsl across live transforms, commits and exports.
  // Source origins are in mip texels. Layer origins and steps are in document pixels.
  private dispatchResample(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    source: GPUTexture,
    output: GPUTexture,
    params: {
      destX: number; destY: number; destStep: number
      srcX: number; srcY: number; srcStep: number
      layerX: number; layerY: number; inv: Matrix2x3
    },
  ): void {
    const { destX, destY, destStep, srcX, srcY, srcStep, layerX, layerY, inv } = params
    const data = new ArrayBuffer(80)
    new Int32Array(data).set([
      destX, destY, srcX, srcY, source.width, source.height, layerX, layerY, 0, 0, srcStep, destStep,
    ])
    new Float32Array(data).set([inv.a, inv.b, inv.tx, inv.c, inv.d, inv.ty], 12)
    const uniform = this.allocateTrackedBuffer(
      device, 'resample-uniform', data.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, true,
    )
    this.pendingDestroyTrackedKeys.push(uniform.key)
    device.queue.writeBuffer(uniform.buffer, 0, data)
    const pipeline = this.resamplePipeline!
    const bg = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: source.createView() },
        { binding: 1, resource: output.createView() },
        { binding: 2, resource: { buffer: uniform.buffer } },
      ],
    })
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bg)
    pass.dispatchWorkgroups(Math.ceil(output.width / 8), Math.ceil(output.height / 8))
    pass.end()
  }

  private dispatchCompositePass(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    args: {
      bottom: GPUTexture
      top: GPUTexture
      mask: GPUTexture
      output: GPUTexture
      mode: number
      docOriginX: number
      docOriginY: number
      seed: number
      opacity: number
      fillOpacity: number
      hasMask: boolean
      maskDefault: number
      maskDensity: number
      mipScale: number
    },
  ): void {
    if (!this.compositePipeline || !this.identityLut) return
    const buf = new ArrayBuffer(48)
    const u32 = new Uint32Array(buf)
    const i32 = new Int32Array(buf)
    const f32 = new Float32Array(buf)
    u32[0] = args.mode
    i32[1] = args.docOriginX
    i32[2] = args.docOriginY
    u32[3] = args.seed
    f32[4] = args.opacity
    f32[5] = args.fillOpacity
    u32[6] = args.hasMask ? 1 : 0
    f32[7] = args.maskDefault
    f32[8] = args.maskDensity
    u32[9] = args.mipScale
    u32[10] = 0
    u32[11] = 0

    const uBuf = this.allocateTrackedBuffer(
      device,
      'comp-uniform',
      48,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      true,
    )
    this.pendingDestroyTrackedKeys.push(uBuf.key)
    device.queue.writeBuffer(uBuf.buffer, 0, buf)

    const bg = device.createBindGroup({
      layout: this.compositePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: args.bottom.createView() },
        { binding: 1, resource: args.top.createView() },
        { binding: 2, resource: args.mask.createView() },
        { binding: 3, resource: args.output.createView() },
        { binding: 4, resource: { buffer: uBuf.buffer } },
        { binding: 5, resource: this.identityLut.createView() },
      ],
    })
    const pass = encoder.beginComputePass()
    pass.setPipeline(this.compositePipeline)
    pass.setBindGroup(0, bg)
    pass.dispatchWorkgroups(Math.ceil(args.output.width / 8), Math.ceil(args.output.height / 8))
    pass.end()
  }

  private presentToCanvas(device: GPUDevice, cssW: number, cssH: number, dpr: number): void {
    if (!this.ctx || !this.presentPipeline || !this.presentUniformBuf || !this.linearSampler || !this.nearestSampler) {
      return
    }
    const scene = this.scene
    const canvasW = scene?.canvasWidth ?? 1920
    const canvasH = scene?.canvasHeight ?? 1080
    const bounds = scene ? viewportBounds(scene) : { x: 0, y: 0, width: canvasW, height: canvasH }

    const activePyrHasPixels = [...this.viewportPyramid.values()].some(
      (entry) => entry.texture === this.activePresentTexture && entry.hasResidentPixels,
    )
    const useCoarsePreview =
      this.previewMode === 'coarse-preview' &&
      !activePyrHasPixels &&
      this.previewTexture !== null &&
      this.previewDims.width > 0
    const tex = useCoarsePreview
      ? this.previewTexture!
      : (this.activePresentTexture ?? this.viewportTarget ?? this.transparent1x1!)
    const region = useCoarsePreview
      ? { x: 0, y: 0, width: canvasW, height: canvasH }
      : this.viewportTargetRegion

    // Only the presenter needs a zero-based rectangle. Keep sampling, masks
    // and dissolve in signed document coordinates, including the hidden edges.
    const uniforms = new Float32Array([
      cssW,
      cssH,
      bounds.width,
      bounds.height,
      this.camera.panX + (bounds.x + (bounds.width - canvasW) / 2) * this.camera.zoom,
      this.camera.panY + (bounds.y + (bounds.height - canvasH) / 2) * this.camera.zoom,
      this.camera.zoom,
      dpr,
      region.x - bounds.x,
      region.y - bounds.y,
      region.width,
      region.height,
    ])
    device.queue.writeBuffer(this.presentUniformBuf, 0, uniforms)

    const bg = device.createBindGroup({
      layout: this.presentPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: tex.createView() },
        { binding: 1, resource: this.camera.zoom >= 2 ? this.nearestSampler : this.linearSampler },
        { binding: 2, resource: { buffer: this.presentUniformBuf } },
      ],
    })

    const encoder = device.createCommandEncoder({ label: 'viewport-present' })
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.ctx.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 11 / 255, g: 11 / 255, b: 12 / 255, a: 1 },
        },
      ],
    })
    pass.setPipeline(this.presentPipeline)
    pass.setBindGroup(0, bg)
    pass.draw(3)
    pass.end()
    device.queue.submit([encoder.finish()])
    this.flushPendingDestroy()
  }

  /**
   * Collects the exact unique tile IDs from visible layers & enabled masks whose
   * document-space rectangles intersect `docRect`.
   */
  collectTileIDsInRect(scene: CompositorScene, docRect: IntRect, usePreview = false): string[] {
    const visibleLayers = collectVisibleLayersFromNodes(buildLayerTree(scene.layers))
    const ids = new Set<string>()
    const inspect = (manifestID: string | undefined, offsetX: number, offsetY: number, layer?: CompositorLayer) => {
      if (!manifestID) return
      const m = scene.manifests.get(manifestID)
      if (!m) {
        throw new Error(`缺少分块清单：${manifestID}`)
      }
      const preview = usePreview && layer ? this.previewWindow(layer, m, docRect) : null
      if (preview && !preview.rect) return
      const slotMap = getManifestSlotMap(m)
      const coords = tileCoordsInRect(preview?.rect ?? docRect, offsetX, offsetY, m.bounds, m.tile_edge)
      for (const c of coords) {
        const tileID = slotMap.get(`${c.tx},${c.ty}`)
        if (tileID) ids.add(tileID)
      }
    }
    for (const l of visibleLayers) {
      if (l.kind === 'pixel') inspect(l.manifest_root_id, l.offset_x, l.offset_y, l)
      if (l.mask?.enabled) inspect(l.mask.manifest_root_id, l.offset_x, l.offset_y)
    }
    return [...ids]
  }

  /**
   * Loads and pins ONLY the tile IDs required for the current strip / tile rect.
   * Caller MUST unpin all returned keys via `unpinTiles(pinnedKeys)` in a finally block!
   */
  async ensureTilesResidentPinned(
    tileIDs: readonly string[],
    strict = true,
    sourceTiles?: ReadonlyMap<string, LocalTile>,
  ): Promise<string[]> {
    const device = this.gpu.device
    if (!device) throw new Error('WebGPU 设备未就绪')

    const unique = [...new Set(tileIDs.filter(Boolean))]
    const pinnedKeys: string[] = []
    const toLoad: string[] = []

    const unpinAll = () => {
      for (const k of pinnedKeys) {
        this.tracker.setPinned(k, false)
      }
    }

    try {
      // Resolve generated tiles before pinning ordinary tiles. Sampling briefly
      // pins source tiles which may themselves be inputs of another layer in this batch.
      for (const tileID of unique) {
        const tile = this.displayTiles?.get(tileID)
        if (!tile) continue
        const key = tileID + ':m0'
        if (!this.tileTextures.has(key)) await this.renderDisplayTile(device, tileID, tile)
        this.tracker.setPinned(key, true)
        pinnedKeys.push(key)
      }
      for (const tileID of unique) {
        if (this.displayTiles?.has(tileID)) continue
        const key = `${tileID}:m0`
        if (this.tileTextures.has(key)) {
          this.tracker.touch(key)
          this.tracker.setPinned(key, true)
          pinnedKeys.push(key)
        } else {
          toLoad.push(tileID)
        }
      }

      const remoteMissing: string[] = []
      for (const tileID of toLoad) {
        const imported = sourceTiles?.get(tileID) ?? this.imported.get(tileID)
        const local = imported ? { pixels: await readBlock(imported.block), width: imported.width,
          height: imported.height, format: 'rgba8' as const } : this.localTilePixels.get(tileID)
        if (local) {
          const ok = this.uploadTileTexture(tileID, local.pixels, local.width, local.height, local.format, true)
          if (!ok) {
            if (strict) throw new Error(`导出所需分块超出显存池预算：${tileID}`)
          } else {
            pinnedKeys.push(`${tileID}:m0`)
          }
        } else {
          if (tileID.startsWith('local-')) throw new Error('本地像素暂不可用')
          remoteMissing.push(tileID)
        }
      }

      if (remoteMissing.length > 0) {
        const offline = globalThis.navigator?.onLine === false
        const tickets = offline ? new Map<string, string>() : await this.resolveTickets(remoteMissing)
        const epoch = this.gpu.deviceEpoch
        const concurrency = Math.max(2, this.gpu.effectiveBudget?.workerCount ?? 4)
        let aborted = false
        for (let i = 0; i < remoteMissing.length; i += concurrency) {
          if (aborted) break
          const batch = remoteMissing.slice(i, i + concurrency)
          // Use Promise.allSettled + aborted flag so if ANY tile in this batch fails,
          // we wait for all in-flight siblings to settle and NEVER leave a late-arriving
          // tile pinned after unpinAll() runs!
          const settled = await Promise.allSettled(
            batch.map(async (tileID) => {
              if (aborted) return
              const url = tickets.get(tileID)
              if (!url && !offline) {
                if (strict) {
                  aborted = true
                  throw new Error(`无法获取分块读票据：${tileID}`)
                }
                return
              }
              try {
                const decoded = await this.pool.fetchAndDecodeTile(url ?? null, {
                  priority: 0,
                  // Export/transform reads immutable content-addressed tiles for an explicit frozen
                  // scene snapshot; bind only deviceEpoch so concurrent revision bumps don't abort it.
                  epoch: { deviceEpoch: epoch },
                  cleanCache: { accountID: this.accountID, tileID },
                })
                if (aborted) return
                if (this.disposed || !this.gpu.device || this.gpu.deviceEpoch !== epoch) {
                  aborted = true
                  throw new Error('GPU 设备已变更，导出已中止')
                }
                const ok = this.uploadTileTexture(
                  tileID,
                  decoded.pixels,
                  decoded.width,
                  decoded.height,
                  decoded.format,
                  true,
                )
                if (!ok) {
                  if (strict) {
                    aborted = true
                    throw new Error(`导出所需分块超出显存池预算：${tileID}`)
                  }
                } else {
                  pinnedKeys.push(`${tileID}:m0`)
                }
              } catch (taskErr) {
                aborted = true
                throw taskErr
              }
            }),
          )
          const firstFailure = settled.find(
            (r): r is PromiseRejectedResult => r.status === 'rejected',
          )
          if (firstFailure) {
            throw firstFailure.reason
          }
        }
      }

      if (strict) {
        for (const tileID of unique) {
          if (!this.tileTextures.has(`${tileID}:m0`)) {
            throw new Error(`导出所需分块未能驻留：${tileID}`)
          }
        }
      }
      return pinnedKeys
    } catch (err) {
      unpinAll()
      throw err
    }
  }

  private readonly exactScenes = new WeakMap<CompositorScene, ReturnType<typeof exactScene>>()
  // Bound only for the duration of a serialized strict read.
  private displayTiles?: ReadonlyMap<string, DisplayTile>

  private async renderDisplayTile(device: GPUDevice, id: string, { source, recipe, rect }: DisplayTile) {
    const texture = this.allocateTileTexture(device, id, rect.width, rect.height, 0, true)
    if (!texture) throw new Error('变换所需分块超出显存预算')
    const { offset_x: ox, offset_y: oy, transform } = recipe
    const world = { ...source.bounds, x: source.bounds.x + ox, y: source.bounds.y + oy }
    const slots = getManifestSlotMap(source)
    try {
      for (const { patch, support } of transformPatches(rect, inverseAffineMatrix(transform), world)) {
        const coords = tileCoordsInRect(expandRect(support, 8), ox, oy, source.bounds, source.tile_edge)
        const ids = coords.flatMap(({ tx, ty }) => slots.get(tx + ',' + ty) ?? [])
        if (!ids.length) continue
        const pins = await this.ensureTilesResidentPinned(ids)
        try {
          if (this.disposed || this.gpu.device !== device || !this.resamplePipeline) throw new Error('变换采样设备已重置')
          const encoder = device.createCommandEncoder({ label: 'sample-display-tile' })
          this.inCommandEncoding = true
          const sampled = this.renderTransformedPatch(device, encoder, source, ox, oy, transform, patch,
            patch.width, patch.height, true)
          if (sampled) {
            this.pendingDestroyTrackedKeys.push(sampled.key)
            encoder.copyTextureToTexture({ texture: sampled.texture },
              { texture, origin: [patch.x - rect.x, patch.y - rect.y] }, [patch.width, patch.height])
          }
          device.queue.submit([encoder.finish()])
        } finally {
          this.inCommandEncoding = false
          this.flushPendingDestroy()
          this.unpinTiles(pins)
        }
      }
    } catch (err) {
      this.tracker.release(id + ':m0')
      throw err
    }
  }

  private unpinTiles(pinnedKeys: readonly string[]): void {
    for (const key of pinnedKeys) {
      this.tracker.setPinned(key, false)
    }
  }

  // Placement uses the same cross-tile sampler as a regular transform. Input
  // tiles exist only for this operation and never acquire tickets or server IDs.
  async transformPlacement(
    rect: IntRect,
    tiles: readonly { tx: number; ty: number; pixels: Uint8Array; width: number; height: number }[],
    transform: AffineTransform,
    output: IntRect,
  ) {
    const prefix = `placement-${crypto.randomUUID()}-`
    const slots = tiles.map(({ tx, ty }, i) => ({ tx, ty, tile_id: prefix + i }))
    const bounds = { x: 0, y: 0, width: rect.width, height: rect.height }
    const manifest: CompositorManifest = { tile_edge: TILE_EDGE_DEFAULT, bounds, tiles: slots, pixel_format: 'rgba8' }
    try {
      tiles.forEach((tile, i) => this.localTilePixels.set(slots[i]!.tile_id, { ...tile, format: 'rgba8' }))
      return await this.commitFreeTransform({ offset_x: rect.x, offset_y: rect.y }, manifest, transform, output)
    } finally {
      for (const slot of slots) {
        this.localTilePixels.delete(slot.tile_id)
        for (let mip = 0; mip <= 3; mip++) this.tracker.release(`${slot.tile_id}:m${mip}`)
      }
    }
  }

  // Strict readbacks share tile pins and the scratch pool. Input and viewport
  // rendering stay interactive while publication and destructive edits take turns.
  private readbackQueue: Promise<void> = Promise.resolve()

  private queueReadback<T>(read: () => Promise<T>): Promise<T> {
    const result = this.readbackQueue.then(read)
    this.readbackQueue = result.then(() => {}, () => {})
    return result
  }

  private activeSamples = 0
  private closeAfterSampling = false

  async renderDeferred(recipe: DeferredTransform, source: CompositorManifest, local?: LocalRaster) {
    this.activeSamples++
    try {
      const tiles = new Map<string, LocalTile>()
      if (local) {
        const slots = getManifestSlotMap(source)
        for (const tile of local.tiles) {
          const id = slots.get(tile.tx + ',' + tile.ty)
          if (id) tiles.set(id, tile)
        }
      }
      return (await this.commitFreeTransform(recipe, source, recipe.transform, recipe.output, tiles)).tiles
    } finally {
      this.activeSamples--
      if (this.closeAfterSampling && !this.activeSamples) this.dispose()
    }
  }

  /**
   * Commits a free transform on GPU across 512px tile boundaries using resample.wgsl,
   * loading & pinning ONLY the source tiles intersecting each output tile's support rect.
   */
  commitFreeTransform(
    layer: Pick<CompositorLayer, 'offset_x' | 'offset_y'>,
    manifest: CompositorManifest,
    transform: AffineTransform,
    output?: IntRect,
    sourceTiles?: ReadonlyMap<string, LocalTile>,
  ) {
    return this.queueReadback(() => this.transformTiles(layer, manifest, transform, output, sourceTiles))
  }

  private async transformTiles(
    layer: Pick<CompositorLayer, 'offset_x' | 'offset_y'>,
    manifest: CompositorManifest,
    transform: AffineTransform,
    output?: IntRect,
    sourceTiles?: ReadonlyMap<string, LocalTile>,
  ): Promise<{
    bounds: IntRect
    tileEdge: 256 | 512
    tiles: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[]
  }> {
    const device = this.gpu.device
    if (this.disposed || !device || !this.resamplePipeline) throw new Error('WebGPU 变换采样器未就绪')

    const srcWorld: IntRect = {
      x: layer.offset_x + manifest.bounds.x,
      y: layer.offset_y + manifest.bounds.y,
      width: manifest.bounds.width,
      height: manifest.bounds.height,
    }
    const inv = inverseAffineMatrix(transform)
    const dstWorld = output ?? transformedBoundingRect(srcWorld, transform)
    const edge = manifest.tile_edge || TILE_EDGE_DEFAULT
    const tilesX = Math.ceil(dstWorld.width / edge)
    const tilesY = Math.ceil(dstWorld.height / edge)
    const slotMap = new Map<string, string>()
    for (const s of manifest.tiles) slotMap.set(`${s.tx},${s.ty}`, s.tile_id)
    const outTiles: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] = []

    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const w = Math.min(edge, dstWorld.width - tx * edge)
        const h = Math.min(edge, dstWorld.height - ty * edge)
        const destTile: IntRect = {
          x: dstWorld.x + tx * edge,
          y: dstWorld.y + ty * edge,
          width: w,
          height: h,
        }
        const pixels = new Uint8Array(w * h * 4)
        let nonEmpty = false
        for (const { patch, support } of transformPatches(destTile, inv, srcWorld)) {
          const { width: w, height: h } = patch
          // Keep the mip filter neighbourhood resident too.
          const coords = tileCoordsInRect(expandRect(support, 8), layer.offset_x, layer.offset_y, manifest.bounds, manifest.tile_edge)
          const neededTileIDs = coords
            .map((c) => slotMap.get(`${c.tx},${c.ty}`))
            .filter((id): id is string => Boolean(id))
          if (neededTileIDs.length === 0) continue

          const pinnedKeys = await this.ensureTilesResidentPinned(
            neededTileIDs, true, sourceTiles,
          )
          let readbackKey: string | null = null
          let readbackBuf: GPUBuffer | null = null
          try {
            const encoder = device.createCommandEncoder({ label: `transform-tile-${tx}-${ty}` })
            let tex: TrackedScratchTexture | null = null
            this.inCommandEncoding = true
            try {
              tex = this.renderTransformedPatch(
                device,
                encoder,
                manifest,
                layer.offset_x,
                layer.offset_y,
                transform,
                patch,
                w,
                h,
                true,
              )
              if (!tex) continue
              this.pendingDestroyTrackedKeys.push(tex.key)
              const rowBytes = align256(w * 4)
              const rb = this.allocateTrackedBuffer(
                device,
                `transform-readback-${tx}-${ty}`,
                rowBytes * h,
                GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
                true,
              )
              readbackKey = rb.key
              readbackBuf = rb.buffer
              encoder.copyTextureToBuffer(
                { texture: tex.texture },
                { buffer: rb.buffer, bytesPerRow: rowBytes },
                [w, h],
              )
              device.queue.submit([encoder.finish()])
            } finally {
              this.inCommandEncoding = false
              this.flushPendingDestroy()
            }

            if (!readbackBuf) continue
            const rowBytes = align256(w * 4)
            await readbackBuf.mapAsync(GPUMapMode.READ)
            const mapped = new Uint8Array(readbackBuf.getMappedRange())
            for (let row = 0; row < h; row++) {
              const srcRow = mapped.subarray(row * rowBytes, row * rowBytes + w * 4)
              pixels.set(srcRow, ((patch.y - destTile.y + row) * destTile.width + patch.x - destTile.x) * 4)
              if (!nonEmpty) {
                for (let i = 3; i < srcRow.length; i += 4) {
                  if (srcRow[i]! !== 0) {
                    nonEmpty = true
                    break
                  }
                }
              }
            }
            readbackBuf.unmap()
          } finally {
            if (readbackKey) this.tracker.release(readbackKey)
            this.unpinTiles(pinnedKeys)
          }
        }
        if (nonEmpty) outTiles.push({ tx, ty, width: w, height: h, pixels })
      }
    }

    if (this.disposed || this.gpu.device !== device) throw new Error('变换期间图形设备已重置，请重试')
    return {
      bounds: {
        x: dstWorld.x - layer.offset_x,
        y: dstWorld.y - layer.offset_y,
        width: dstWorld.width,
        height: dstWorld.height,
      },
      tileEdge: edge === 256 ? 256 : 512,
      tiles: outTiles,
    }
  }

  private collectManifestTileIDsInRect(
    scene: CompositorScene,
    manifestID: string | undefined,
    offsetX: number,
    offsetY: number,
    docRect: IntRect,
    into: Set<string>,
  ): void {
    if (!manifestID) return
    const m = scene.manifests.get(manifestID)
    if (!m) {
      throw new Error(`缺少分块清单：${manifestID}`)
    }
    const slotMap = getManifestSlotMap(m)
    const coords = tileCoordsInRect(docRect, offsetX, offsetY, m.bounds, m.tile_edge)
    for (const c of coords) {
      const tileID = slotMap.get(`${c.tx},${c.ty}`)
      if (tileID) into.add(tileID)
    }
  }

  private collectLayerTileIDsInRect(
    scene: CompositorScene,
    layer: CompositorLayer,
    docRect: IntRect,
  ): string[] {
    const ids = new Set<string>()
    if (layer.kind === 'pixel') {
      this.collectManifestTileIDsInRect(scene, layer.manifest_root_id, layer.offset_x, layer.offset_y, docRect, ids)
    }
    if (layer.mask?.enabled) {
      this.collectManifestTileIDsInRect(scene, layer.mask.manifest_root_id, layer.offset_x, layer.offset_y, docRect, ids)
    }
    return [...ids]
  }

  /**
   * Assembles a single manifest (pixel layer or mask) across `docRect` into one
   * scratch texture in pool-budgeted tile chunks. Because tiles within one manifest
   * are disjoint in document space, each chunk is pinned -> stamped into the shared
   * `patch` texture -> submitted -> unpinned before loading the next chunk, allowing
   * even an extreme 20000x5000 single layer (400+ unique 1 MiB tiles) to composite
   * accurately inside Low tier's 192 MiB VRAM cap with zero scratch leak on failure.
   */
  private async assembleManifestPatchBudgeted(
    device: GPUDevice,
    manifest: CompositorManifest | undefined,
    offsetX: number,
    offsetY: number,
    docRect: IntRect,
    outW: number,
    outH: number,
    mipScale: number,
    strictTiles: boolean,
    computeChunkMaxTiles: () => number,
  ): Promise<TrackedScratchTexture | null> {
    if (!manifest || (!manifest.tiles.length && !manifest.sampledSlots)) return null
    const coords = tileCoordsInRect(docRect, offsetX, offsetY, manifest.bounds, manifest.tile_edge)
    if (coords.length === 0) return null

    const slotMap = getManifestSlotMap(manifest)
    const slotted: { coord: (typeof coords)[number]; tileID: string }[] = []
    for (const coord of coords) {
      const tileID = slotMap.get(`${coord.tx},${coord.ty}`)
      if (tileID) slotted.push({ coord, tileID })
    }
    if (slotted.length === 0) return null

    const patch = this.allocateTrackedScratchTexture(device, 'layer-patch-chunked', outW, outH, strictTiles)
    const mipLevel = mipScale > 1 ? Math.round(Math.log2(mipScale)) : 0
    try {
      let idx = 0
      while (idx < slotted.length) {
        const chunkCap = Math.max(1, computeChunkMaxTiles())
        const chunk: typeof slotted = []
        const chunkTileIDs = new Set<string>()
        while (idx < slotted.length) {
          const item = slotted[idx]!
          if (chunk.length > 0 && !chunkTileIDs.has(item.tileID) && chunkTileIDs.size >= chunkCap) {
            break
          }
          chunk.push(item)
          chunkTileIDs.add(item.tileID)
          idx += 1
        }
        const pinned = await this.ensureTilesResidentPinned([...chunkTileIDs], strictTiles)
        try {
          const encoder = device.createCommandEncoder({ label: `manifest-chunk-${chunk.length}` })
          this.inCommandEncoding = true
          try {
            if (mipScale === 1) {
              for (const { coord: c, tileID } of chunk) {
                const rec = this.tileTextures.get(`${tileID}:m0`)
                if (!rec) {
                  if (strictTiles) {
                    throw new Error(`导出/重采样分块缺失：${tileID}`)
                  }
                  continue
                }
                this.tracker.touch(`${tileID}:m0`)
                const clip = intersectRect(docRect, { x: c.docX, y: c.docY, width: c.tileWidth, height: c.tileHeight })
                if (!clip) continue
                const srcX = clip.x - c.docX
                const srcY = clip.y - c.docY
                const dstX = clip.x - docRect.x
                const dstY = clip.y - docRect.y
                const copyW = Math.min(clip.width, outW - dstX, rec.width - srcX)
                const copyH = Math.min(clip.height, outH - dstY, rec.height - srcY)
                if (copyW <= 0 || copyH <= 0) continue
                encoder.copyTextureToTexture(
                  { texture: rec.texture, origin: [srcX, srcY, 0] },
                  { texture: patch.texture, origin: [dstX, dstY, 0] },
                  [copyW, copyH],
                )
              }
            } else {
              for (const { coord: c, tileID } of chunk) {
                const mipRec = this.ensureTileMip(device, encoder, tileID, mipLevel, strictTiles)
                if (!mipRec) {
                  if (strictTiles) {
                    throw new Error(`导出/重采样分块 mip 缺失：${tileID}:m${mipLevel}`)
                  }
                  continue
                }
                const clip = intersectRect(docRect, { x: c.docX, y: c.docY, width: c.tileWidth, height: c.tileHeight })
                if (!clip) continue
                const srcX = Math.floor((clip.x - c.docX) / mipScale)
                const srcY = Math.floor((clip.y - c.docY) / mipScale)
                const dstX = Math.floor((clip.x - docRect.x) / mipScale)
                const dstY = Math.floor((clip.y - docRect.y) / mipScale)
                const copyW = Math.min(Math.ceil(clip.width / mipScale), outW - dstX, mipRec.width - srcX)
                const copyH = Math.min(Math.ceil(clip.height / mipScale), outH - dstY, mipRec.height - srcY)
                if (copyW <= 0 || copyH <= 0) continue
                encoder.copyTextureToTexture(
                  { texture: mipRec.texture, origin: [srcX, srcY, 0] },
                  { texture: patch.texture, origin: [dstX, dstY, 0] },
                  [copyW, copyH],
                )
              }
            }
            device.queue.submit([encoder.finish()])
          } finally {
            this.inCommandEncoding = false
            this.flushPendingDestroy()
          }
        } finally {
          this.unpinTiles(pinned)
        }
      }
      return patch
    } catch (err) {
      this.tracker.release(patch.key)
      throw err
    }
  }

  /**
   * Budgeted async layer-tree compositor for offscreen export & scaled preview.
   * Streams consecutive pixel layers in pool-budgeted batches, AND splits any single
   * oversized layer or mask (e.g. valid 20000×5000 single layer downscaled under Low tier)
   * into intra-layer tile chunks assembled into a shared scratch texture before one blend pass.
   */
  private async compositeNodeListBudgeted(
    device: GPUDevice,
    scene: CompositorScene,
    nodes: readonly LayerTreeNode[],
    docRect: IntRect,
    outW: number,
    outH: number,
    mipScale: number,
    strictTiles: boolean,
  ): Promise<TrackedScratchTexture> {
    const flat = flattenPassThroughNodes(nodes)
    const owned = new Set<string>()
    try {
      const ping = this.allocateTrackedScratchTexture(device, 'exp-comp-ping', outW, outH, strictTiles)
      owned.add(ping.key)
      const pong = this.allocateTrackedScratchTexture(device, 'exp-comp-pong', outW, outH, strictTiles)
      owned.add(pong.key)
      let cur = ping

      // Account for m0 (1 MiB) + optional GPU mip chain (~0.4 MiB) per 512px tile.
      const perTileBytes = mipScale > 1 ? Math.ceil(1.45 * 1024 * 1024) : 1024 * 1024
      const computeBatchMaxTiles = (): number => {
        const headroom = Math.max(0, this.tracker.limitBytes - this.tracker.pinnedBytes)
        // Reserve generous room for scratch textures, mip chains, and readback buffer.
        const usable = Math.max(16 * 1024 * 1024, Math.floor(headroom * 0.55))
        return Math.max(1, Math.floor(usable / perTileBytes))
      }

      const flushPixelBatch = async (batchLayers: readonly CompositorLayer[], batchTileIDs: readonly string[]) => {
        if (batchLayers.length === 0) return
        const pinnedKeys = await this.ensureTilesResidentPinned(batchTileIDs, strictTiles)
        const batchOwned = new Set<string>()
        try {
          const encoder = device.createCommandEncoder({ label: `export-batch-${batchLayers.length}` })
          this.inCommandEncoding = true
          try {
            let layerScratch: TrackedScratchTexture | null = null
            let maskScratch: TrackedScratchTexture | null = null
            for (const l of batchLayers) {
              const layerPatch = this.assembleLayerPatch(
                device,
                encoder,
                scene,
                l,
                docRect,
                outW,
                outH,
                mipScale,
                strictTiles,
                layerScratch ?? undefined,
              )
              if (!layerPatch) continue
              if (!layerScratch) {
                layerScratch = layerPatch
                batchOwned.add(layerPatch.key)
              }

              let maskPatch: TrackedScratchTexture | null = null
              if (l.mask?.enabled && l.mask.manifest_root_id) {
                maskPatch = this.assembleManifestPatch(
                  device,
                  encoder,
                  scene.manifests.get(l.mask.manifest_root_id),
                  l.offset_x,
                  l.offset_y,
                  docRect,
                  outW,
                  outH,
                  mipScale,
                  strictTiles,
                  maskScratch ?? undefined,
                )
                if (maskPatch && !maskScratch) {
                  maskScratch = maskPatch
                  batchOwned.add(maskPatch.key)
                }
              }

              const dst = cur === ping ? pong : ping
              this.dispatchCompositePass(device, encoder, {
                bottom: cur.texture,
                top: layerPatch.texture,
                mask: maskPatch?.texture ?? this.white1x1!,
                output: dst.texture,
                mode: blendModeCode(l.blend_mode),
                docOriginX: docRect.x,
                docOriginY: docRect.y,
                seed: dissolveSeedForLayer(l.id),
                opacity: l.opacity,
                fillOpacity: l.fill_opacity,
                hasMask: Boolean(maskPatch),
                maskDefault: l.mask?.enabled ? (l.mask.default_fill === 'black' ? 0 : 1) : 1,
                maskDensity: l.mask?.density ?? 1,
                mipScale,
              })
              cur = dst
            }
            for (const k of batchOwned) {
              this.pendingDestroyTrackedKeys.push(k)
            }
            batchOwned.clear()
            device.queue.submit([encoder.finish()])
          } catch (err) {
            for (const k of batchOwned) {
              this.pendingDestroyTrackedKeys.push(k)
            }
            batchOwned.clear()
            throw err
          } finally {
            this.inCommandEncoding = false
            this.flushPendingDestroy()
          }
        } finally {
          this.unpinTiles(pinnedKeys)
        }
      }

      const flushSingleLayerBudgeted = async (l: CompositorLayer) => {
        if (!l.manifest_root_id) return
        const layerManifest = scene.manifests.get(l.manifest_root_id)
        if (!layerManifest) {
          if (strictTiles) {
            throw new Error(`图层 ${l.id} 缺少分块清单：${l.manifest_root_id}`)
          }
          return
        }
        const singleOwned = new Set<string>()
        try {
          const layerPatch = await this.assembleManifestPatchBudgeted(
            device,
            layerManifest,
            l.offset_x,
            l.offset_y,
            docRect,
            outW,
            outH,
            mipScale,
            strictTiles,
            computeBatchMaxTiles,
          )
          if (!layerPatch) return
          singleOwned.add(layerPatch.key)

          let maskPatch: TrackedScratchTexture | null = null
          if (l.mask?.enabled && l.mask.manifest_root_id) {
            const maskManifest = scene.manifests.get(l.mask.manifest_root_id)
            if (!maskManifest && strictTiles) {
              throw new Error(`缺少分块清单：${l.mask.manifest_root_id}`)
            }
            maskPatch = await this.assembleManifestPatchBudgeted(
              device,
              maskManifest,
              l.offset_x,
              l.offset_y,
              docRect,
              outW,
              outH,
              mipScale,
              strictTiles,
              computeBatchMaxTiles,
            )
            if (maskPatch) singleOwned.add(maskPatch.key)
          }

          const encoder = device.createCommandEncoder({ label: `export-single-chunked-${l.id}` })
          this.inCommandEncoding = true
          try {
            const dst = cur === ping ? pong : ping
            this.dispatchCompositePass(device, encoder, {
              bottom: cur.texture,
              top: layerPatch.texture,
              mask: maskPatch?.texture ?? this.white1x1!,
              output: dst.texture,
              mode: blendModeCode(l.blend_mode),
              docOriginX: docRect.x,
              docOriginY: docRect.y,
              seed: dissolveSeedForLayer(l.id),
              opacity: l.opacity,
              fillOpacity: l.fill_opacity,
              hasMask: Boolean(maskPatch),
              maskDefault: l.mask?.enabled ? (l.mask.default_fill === 'black' ? 0 : 1) : 1,
              maskDensity: l.mask?.density ?? 1,
              mipScale,
            })
            cur = dst
            for (const k of singleOwned) {
              this.pendingDestroyTrackedKeys.push(k)
            }
            singleOwned.clear()
            device.queue.submit([encoder.finish()])
          } catch (err) {
            for (const k of singleOwned) {
              this.pendingDestroyTrackedKeys.push(k)
            }
            singleOwned.clear()
            throw err
          } finally {
            this.inCommandEncoding = false
            this.flushPendingDestroy()
          }
        } catch (err) {
          for (const k of singleOwned) {
            this.tracker.release(k)
          }
          singleOwned.clear()
          throw err
        }
      }

      let pendingBatch: CompositorLayer[] = []
      let pendingTiles = new Set<string>()
      let batchMaxTiles = computeBatchMaxTiles()

      for (const node of flat) {
        const l = node.layer
        if (!l.visible) continue
        if (l.kind === 'group') {
          // Flush preceding sibling pixel layers before descending into isolated group.
          if (pendingBatch.length > 0) {
            await flushPixelBatch(pendingBatch, [...pendingTiles])
            pendingBatch = []
            pendingTiles = new Set<string>()
          }
          const iso = await this.compositeNodeListBudgeted(
            device,
            scene,
            node.children,
            docRect,
            outW,
            outH,
            mipScale,
            strictTiles,
          )
          owned.add(iso.key)

          const maskIDs = new Set<string>()
          if (l.mask?.enabled) {
            this.collectManifestTileIDsInRect(scene, l.mask.manifest_root_id, l.offset_x, l.offset_y, docRect, maskIDs)
          }
          const isoMaskOwned = new Set<string>()
          let groupMask: TrackedScratchTexture | null = null
          let pinnedMask: string[] = []
          try {
            if (l.mask?.enabled && l.mask.manifest_root_id) {
              const maskManifest = scene.manifests.get(l.mask.manifest_root_id)
              if (maskIDs.size > computeBatchMaxTiles()) {
                groupMask = await this.assembleManifestPatchBudgeted(
                  device,
                  maskManifest,
                  l.offset_x,
                  l.offset_y,
                  docRect,
                  outW,
                  outH,
                  mipScale,
                  strictTiles,
                  computeBatchMaxTiles,
                )
                if (groupMask) isoMaskOwned.add(groupMask.key)
              } else if (maskIDs.size > 0) {
                pinnedMask = await this.ensureTilesResidentPinned([...maskIDs], strictTiles)
              }
            }
            const encoder = device.createCommandEncoder({ label: `export-iso-group-${l.id}` })
            this.inCommandEncoding = true
            try {
              if (!groupMask && l.mask?.enabled && l.mask.manifest_root_id) {
                groupMask = this.assembleManifestPatch(
                  device,
                  encoder,
                  scene.manifests.get(l.mask.manifest_root_id),
                  l.offset_x,
                  l.offset_y,
                  docRect,
                  outW,
                  outH,
                  mipScale,
                  strictTiles,
                )
                if (groupMask) isoMaskOwned.add(groupMask.key)
              }
              const dst = cur === ping ? pong : ping
              this.dispatchCompositePass(device, encoder, {
                bottom: cur.texture,
                top: iso.texture,
                mask: groupMask?.texture ?? this.white1x1!,
                output: dst.texture,
                mode: blendModeCode(l.blend_mode === 'pass_through' ? 'normal' : l.blend_mode),
                docOriginX: docRect.x,
                docOriginY: docRect.y,
                seed: dissolveSeedForLayer(l.id),
                opacity: l.opacity,
                fillOpacity: l.fill_opacity,
                hasMask: Boolean(groupMask),
                maskDefault: l.mask?.enabled ? (l.mask.default_fill === 'black' ? 0 : 1) : 1,
                maskDensity: l.mask?.density ?? 1,
                mipScale,
              })
              cur = dst
              owned.delete(iso.key)
              this.pendingDestroyTrackedKeys.push(iso.key)
              for (const k of isoMaskOwned) this.pendingDestroyTrackedKeys.push(k)
              isoMaskOwned.clear()
              device.queue.submit([encoder.finish()])
            } catch (err) {
              for (const k of isoMaskOwned) this.pendingDestroyTrackedKeys.push(k)
              isoMaskOwned.clear()
              throw err
            } finally {
              this.inCommandEncoding = false
              this.flushPendingDestroy()
            }
          } catch (err) {
            for (const k of isoMaskOwned) this.tracker.release(k)
            isoMaskOwned.clear()
            throw err
          } finally {
            this.unpinTiles(pinnedMask)
          }
          batchMaxTiles = computeBatchMaxTiles()
          continue
        }

        const layerTiles = this.collectLayerTileIDsInRect(scene, l, docRect)
        if (layerTiles.length === 0) continue

        // If this single layer alone exceeds available pool headroom, flush preceding layers
        // and assemble this layer (plus optional mask) in intra-layer tile chunks!
        if (layerTiles.length > batchMaxTiles) {
          if (pendingBatch.length > 0) {
            await flushPixelBatch(pendingBatch, [...pendingTiles])
            pendingBatch = []
            pendingTiles = new Set<string>()
            batchMaxTiles = computeBatchMaxTiles()
          }
          if (layerTiles.length > batchMaxTiles) {
            await flushSingleLayerBudgeted(l)
            batchMaxTiles = computeBatchMaxTiles()
            continue
          }
        }

        // Count unique tiles if we add this layer to the current batch.
        let additional = 0
        for (const id of layerTiles) {
          if (!pendingTiles.has(id)) additional += 1
        }
        if (pendingBatch.length > 0 && pendingTiles.size + additional > batchMaxTiles) {
          await flushPixelBatch(pendingBatch, [...pendingTiles])
          pendingBatch = []
          pendingTiles = new Set<string>()
          batchMaxTiles = computeBatchMaxTiles()
        }
        pendingBatch.push(l)
        for (const id of layerTiles) pendingTiles.add(id)
      }

      if (pendingBatch.length > 0) {
        await flushPixelBatch(pendingBatch, [...pendingTiles])
      }

      const unused = cur === ping ? pong : ping
      owned.delete(unused.key)
      this.tracker.release(unused.key)
      owned.delete(cur.key)
      return cur
    } catch (err) {
      for (const k of owned) {
        this.tracker.release(k)
      }
      throw err
    }
  }

  /**
   * Composites a rectangular band and reads back exact straight-alpha RGBA8 bytes.
   * - Dynamically subdivides output sub-strips so each source document region fits well
   *   inside the active GPU pool budget, AND accumulates layers in pool-budgeted batches
   *   via `compositeNodeListBudgeted` so even 8192² × 20 unique layers scaled to 1600²
   *   complete cleanly under Low tier's 192 MiB budget without OOM.
   * - strictTiles=true: any missing/evicted tile throws immediately and aborts export.
   */
  readbackCompositedBand(scene: CompositorScene, docY: number, bandHeight: number, outWidth: number, outHeight: number) {
    return this.queueReadback(async () => {
      if (!scene.layers.some((layer) => layer.recipe)) return this.readBand(scene, docY, bandHeight, outWidth, outHeight)
      let exact = this.exactScenes.get(scene)
      if (!exact) { exact = exactScene(scene); this.exactScenes.set(scene, exact) }
      this.displayTiles = exact.tiles
      try { return await this.readBand(exact.scene, docY, bandHeight, outWidth, outHeight) }
      finally { this.displayTiles = undefined }
    })
  }

  private async readBand(
    scene: CompositorScene,
    docY: number,
    bandHeight: number,
    outWidth: number,
    outHeight: number,
  ): Promise<Uint8Array> {
    const device = this.gpu.device
    if (!device) throw new Error('WebGPU 设备未就绪')

    const isOneToOne = outWidth === scene.canvasWidth && outHeight === scene.canvasHeight
    const scaleX = scene.canvasWidth / outWidth
    const scaleY = scene.canvasHeight / outHeight
    const pow2 =
      isOneToOne || !this.resamplePipeline
        ? 1
        : Math.max(1, 1 << Math.min(3, Math.floor(Math.log2(Math.max(1, Math.min(scaleX, scaleY))))))

    const isConstrainedPool = this.tracker.limitBytes <= 256 * 1024 * 1024
    const maxSrcDocSpan = isConstrainedPool ? 2048 : 4096
    // Allow sub-strip width down to 1px on extreme downscales (e.g. 20000x5000 -> 32x8) so
    // srcDocRect does not inflate across full canvas width; intra-layer chunking in
    // compositeNodeListBudgeted also bounds even single-pixel regions covering >192 MiB of tiles.
    // Reserve the bilinear halo on both edges before applying the texture cap.
    const maxStripWBySrc = isOneToOne
      ? maxSrcDocSpan
      : Math.max(1, Math.floor((maxSrcDocSpan - 2 * pow2) / Math.max(1, scaleX)))
    const maxStripW = Math.min(
      this.gpu.effectiveBudget?.tier === 'low' ? 2048 : 4096,
      maxStripWBySrc,
    )
    const maxSubBandH = isOneToOne
      ? bandHeight
      : Math.max(1, Math.min(bandHeight, Math.floor((maxSrcDocSpan - 2 * pow2) / Math.max(1, scaleY))))

    const tree = buildLayerTree(scene.layers)
    const band = new Uint8Array(outWidth * bandHeight * 4)

    for (let relY = 0; relY < bandHeight; relY += maxSubBandH) {
      const subH = Math.min(maxSubBandH, bandHeight - relY)
      const curOutY = docY + relY

      for (let x = 0; x < outWidth; x += maxStripW) {
        const subW = Math.min(maxStripW, outWidth - x)
        const srcDocRect: IntRect =
          isOneToOne || !this.resamplePipeline
            ? { x, y: curOutY, width: subW, height: subH }
            : (() => {
                const rawX0 = Math.max(0, Math.floor(x * scaleX) - pow2)
                const rawY0 = Math.max(0, Math.floor(curOutY * scaleY) - pow2)
                const srcX0 = Math.floor(rawX0 / pow2) * pow2
                const srcY0 = Math.floor(rawY0 / pow2) * pow2
                const rawX1 = Math.min(scene.canvasWidth, Math.ceil((x + subW) * scaleX) + pow2)
                const rawY1 = Math.min(scene.canvasHeight, Math.ceil((curOutY + subH) * scaleY) + pow2)
                const srcX1 = Math.min(scene.canvasWidth, Math.ceil(rawX1 / pow2) * pow2)
                const srcY1 = Math.min(scene.canvasHeight, Math.ceil(rawY1 / pow2) * pow2)
                return {
                  x: srcX0,
                  y: srcY0,
                  width: Math.max(1, srcX1 - srcX0),
                  height: Math.max(1, srcY1 - srcY0),
                }
              })()

        const compW = isOneToOne || !this.resamplePipeline
          ? subW
          : Math.min(4096, Math.max(1, Math.ceil(srcDocRect.width / pow2)))
        const compH = isOneToOne || !this.resamplePipeline
          ? subH
          : Math.min(4096, Math.max(1, Math.ceil(srcDocRect.height / pow2)))

        const compTex = await this.compositeNodeListBudgeted(
          device,
          scene,
          tree,
          srcDocRect,
          compW,
          compH,
          pow2,
          true,
        )

        let readbackKey: string | null = null
        let readbackBuf: GPUBuffer | null = null
        let compTexReleased = false

        try {
          const encoder = device.createCommandEncoder({ label: `export-strip-${x}-${curOutY}` })
          const rowBytes = align256(subW * 4)
          this.inCommandEncoding = true
          try {
            this.pendingDestroyTrackedKeys.push(compTex.key)
            compTexReleased = true
            let readTex: TrackedScratchTexture
            if (isOneToOne || !this.resamplePipeline) {
              readTex = compTex
            } else {
              const outTex = this.allocateTrackedScratchTexture(device, 'export-resample-out', subW, subH, true)
              this.pendingDestroyTrackedKeys.push(outTex.key)

              this.dispatchResample(device, encoder, compTex.texture, outTex.texture, {
                destX: x, destY: curOutY, destStep: 1,
                srcX: srcDocRect.x / pow2, srcY: srcDocRect.y / pow2, srcStep: pow2,
                layerX: 0, layerY: 0,
                inv: { a: scaleX, b: 0, tx: 0, c: 0, d: scaleY, ty: 0 },
              })
              readTex = outTex
            }

            const rb = this.allocateTrackedBuffer(
              device,
              `export-readback-${x}-${curOutY}`,
              rowBytes * subH,
              GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
              true,
            )
            readbackKey = rb.key
            readbackBuf = rb.buffer
            encoder.copyTextureToBuffer(
              { texture: readTex.texture },
              { buffer: rb.buffer, bytesPerRow: rowBytes },
              [subW, subH],
            )
            device.queue.submit([encoder.finish()])
          } finally {
            this.inCommandEncoding = false
            this.flushPendingDestroy()
          }

          await readbackBuf!.mapAsync(GPUMapMode.READ)
          const mapped = new Uint8Array(readbackBuf!.getMappedRange())
          for (let row = 0; row < subH; row++) {
            const srcRow = mapped.subarray(row * rowBytes, row * rowBytes + subW * 4)
            band.set(srcRow, ((relY + row) * outWidth + x) * 4)
          }
          readbackBuf!.unmap()
        } finally {
          if (!compTexReleased) this.tracker.release(compTex.key)
          if (readbackKey) this.tracker.release(readbackKey)
        }
      }
    }
    return band
  }

  /**
   * Reads back the currently resident viewport composite pyramid texture (for
   * verifying viewport output === export output === CPU reference with maxAbsDiff === 0).
   */
  async readbackViewportPyramidRgba(mip?: number): Promise<{
    width: number
    height: number
    region: IntRect
    rgba: Uint8Array
  } | null> {
    const device = this.gpu.device
    if (!device) return null
    const maxMip = this.gpu.effectiveBudget?.maxPyramidMip ?? 3
    const targetMip = mip ?? selectMipLevel(this.camera.zoom, maxMip)
    const entry = this.viewportPyramid.get(targetMip)
    if (!entry) return null
    const { texture, width, height, region } = entry
    const rowBytes = align256(width * 4)
    const rb = this.allocateTrackedBuffer(
      device,
      'vp-readback',
      rowBytes * height,
      GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      true,
    )
    try {
      const encoder = device.createCommandEncoder({ label: 'vp-readback' })
      encoder.copyTextureToBuffer({ texture }, { buffer: rb.buffer, bytesPerRow: rowBytes }, [width, height])
      device.queue.submit([encoder.finish()])
      await rb.buffer.mapAsync(GPUMapMode.READ)
      const mapped = new Uint8Array(rb.buffer.getMappedRange())
      const rgba = new Uint8Array(width * height * 4)
      for (let row = 0; row < height; row++) {
        rgba.set(mapped.subarray(row * rowBytes, row * rowBytes + width * 4), row * width * 4)
      }
      rb.buffer.unmap()
      return { width, height, region, rgba }
    } finally {
      this.tracker.release(rb.key)
    }
  }

  /** Renders a scaled preview RGBA8 image (max 1600px edge) via the same WGSL compositor. */
  async renderPreviewRGBA(
    scene: CompositorScene,
    maxEdge = 1600,
  ): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    const scale = Math.min(1, maxEdge / Math.max(scene.canvasWidth, scene.canvasHeight))
    const width = Math.max(1, Math.round(scene.canvasWidth * scale))
    const height = Math.max(1, Math.round(scene.canvasHeight * scale))
    const rgba = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y += 64) {
      const rows = Math.min(64, height - y)
      const band = await this.readbackCompositedBand(scene, y, rows, width, height)
      rgba.set(band, y * width * 4)
    }
    return { width, height, rgba }
  }

  resetFrameStats(): void {
    this.frameSamples.length = 0
    this.hdConvergenceSamples.length = 0
    this.hdConvergenceMs = null
  }

  getTelemetry(explicitActiveMip?: number): CompositorTelemetry {
    const maxMip = this.gpu.effectiveBudget?.maxPyramidMip ?? 3
    return {
      previewMode: this.previewMode,
      activeMip: explicitActiveMip ?? selectMipLevel(this.camera.zoom, maxMip),
      lastFrameMs: this.lastFrameMs,
      p95FrameMs: computeP95(this.frameSamples),
      coldFirstVisibleMs: this.coldFirstVisibleMs,
      hdConvergenceMs: this.hdConvergenceMs,
      hdConvergenceP95Ms: computeP95(this.hdConvergenceSamples),
      hdConvergenceSamples: [...this.hdConvergenceSamples],
      poolBytes: this.tracker.totalBytes,
      peakPoolBytes: this.tracker.peakBytes,
      poolLimitBytes: this.tracker.limitBytes,
      poolBreakdown: this.tracker.breakdown(),
      residentTiles: this.tileTextures.size,
      tilesUploadedCount: this.tilesUploadedCount,
      inFlightTiles: this.inFlightTiles.size,
      inFlightVisibleTiles: this.inFlightVisibleTiles.size,
      belowCacheHits: this.belowCacheHits,
      belowCacheMisses: this.belowCacheMisses,
      partialScissorUpdates: this.partialScissorUpdates,
      deviceEpoch: this.gpu.deviceEpoch,
      revisionEpoch: this.scene?.revisionEpoch ?? 0,
      tier: this.gpu.effectiveBudget?.tier ?? 'standard',
    }
  }

  /** Signature hash for belowCache validation in tests & diagnostics. */
  static belowDepsSignature(layersBelow: readonly CompositorLayer[]): string {
    return fnv1aHex(
      layersBelow
        .filter((l) => l.visible)
        .map(
          (l) =>
            `${l.id}:${l.kind}:${l.blend_mode}:${l.opacity}:${l.fill_opacity}:${l.offset_x},${l.offset_y}:${l.pixel_bounds.x},${l.pixel_bounds.y},${l.pixel_bounds.width},${l.pixel_bounds.height}:${l.deferred?.root ?? l.manifest_root_id ?? ''}:${l.mask?.enabled ? `${l.mask.manifest_root_id ?? ''}:${l.mask.density}:${l.mask.default_fill}` : ''}`,
        )
        .join('|'),
    )
  }

  dispose(): void {
    if (this.activeSamples) {
      this.closeAfterSampling = true
      return
    }
    if (this.disposed) return
    this.disposed = true
    window.removeEventListener('online', this.resumeSourceReads)
    if (this.rafID !== null) {
      cancelAnimationFrame(this.rafID)
      this.rafID = null
    }
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer)
      this.settleTimer = null
    }
    this.unsubDevice?.()
    this.unsubDevice = null
    this.releaseGpuObjects()
    this.localTilePixels.clear()
    this.imported.clear()
  }
}
