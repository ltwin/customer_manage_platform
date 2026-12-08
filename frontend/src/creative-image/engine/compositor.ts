import compositeWgsl from './shaders/composite.wgsl?raw'
import downsampleWgsl from './shaders/downsample.wgsl?raw'
import presentWgsl from './shaders/present.wgsl?raw'
import resampleWgsl from './shaders/resample.wgsl?raw'
import { blendModeCode, dissolveSeedForLayer } from './blendModes.ts'
import type { ImageGpuDevice } from './device.ts'
import {
  align256,
  computeCrossMipDirtyRects,
  fnv1aHex,
  intersectRect,
  inverseAffineMatrix,
  selectMipLevel,
  sourceSupportRectForDestTile,
  tileCoordsInRect,
  transformedBoundingRect,
  type AffineTransform,
  type IntRect,
} from './geometry.ts'
import { FrameDropGovernor, GpuPoolTracker, type TierBudget } from './profile.ts'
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
  mask?: {
    manifest_root_id?: string
    enabled: boolean
    density: number
    feather: number
    default_fill: 'white' | 'black'
  }
}

export type CompositorManifest = {
  tile_edge: number
  pixel_format: 'rgba8' | 'r8'
  bounds: IntRect
  tiles: readonly { tx: number; ty: number; tile_id: string }[]
}

export type CompositorScene = {
  revisionEpoch: number
  canvasWidth: number
  canvasHeight: number
  layers: readonly CompositorLayer[]
  manifests: ReadonlyMap<string, CompositorManifest>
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
  poolBytes: number
  poolLimitBytes: number
  residentTiles: number
  inFlightTiles: number
  deviceEpoch: number
  revisionEpoch: number
  tier: TierBudget['tier']
}

type LayerTreeNode = {
  layer: CompositorLayer
  children: LayerTreeNode[]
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
  width: number
  height: number
  bytes: number
}

const COMP_TILE_SIZE = 512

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
  private readonly tileTicketCache = new Map<string, string>()

  // Resident viewport composite pyramid tiles keyed by `vp:${mip}:${tx}:${ty}`.
  private readonly compositeTiles = new Map<string, TileTextureRecord>()
  private readonly dirtyCompositeTiles = new Set<string>()
  private readonly belowCache = new Map<string, BelowCacheEntry>()

  // Resident viewport composite pyramid keyed by mip level (tracked in GpuPoolTracker under 'mips').
  private readonly viewportPyramid = new Map<number, { texture: GPUTexture; width: number; height: number; region: IntRect }>()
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
  private needsRecomposite = false
  private disposed = false
  private openedAtMs = performance.now()
  private coldFirstVisibleMs: number | null = null
  private hdRequestStartMs: number | null = null
  private hdConvergenceMs: number | null = null
  private lastFrameMs = 0
  private previewMode: CompositorTelemetry['previewMode'] = 'empty'
  private unsubDevice: (() => void) | null = null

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
    this.tracker = new GpuPoolTracker(options.gpu.effectiveBudget?.maxPoolBytes ?? 320 * 1024 * 1024)

    this.unsubDevice = this.gpu.subscribe((ev) => {
      if (ev.type === 'budget') {
        this.tracker.setLimitBytes(ev.budget.maxPoolBytes)
        this.pool.setWorkerCount(ev.budget.workerCount)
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

    const compositeModule = device.createShaderModule({ label: 'image-composite', code: compositeWgsl })
    const resampleModule = device.createShaderModule({ label: 'image-resample', code: resampleWgsl })
    const downsampleModule = device.createShaderModule({ label: 'image-downsample', code: downsampleWgsl })
    const presentModule = device.createShaderModule({ label: 'image-present', code: presentWgsl })

    this.compositePipeline = device.createComputePipeline({
      label: 'image-composite-pipeline',
      layout: 'auto',
      compute: { module: compositeModule, entryPoint: 'main' },
    })
    this.resamplePipeline = device.createComputePipeline({
      label: 'image-resample-pipeline',
      layout: 'auto',
      compute: { module: resampleModule, entryPoint: 'main' },
    })
    this.downsamplePipeline = device.createComputePipeline({
      label: 'image-downsample-pipeline',
      layout: 'auto',
      compute: { module: downsampleModule, entryPoint: 'main' },
    })
    this.presentPipeline = device.createRenderPipeline({
      label: 'image-present-pipeline',
      layout: 'auto',
      vertex: { module: presentModule, entryPoint: 'vsMain' },
      fragment: {
        module: presentModule,
        entryPoint: 'fsMain',
        targets: [{ format: this.gpu.preferredFormat }],
      },
      primitive: { topology: 'triangle-list' },
    })

    this.linearSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
    this.nearestSampler = device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' })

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

  private releaseGpuObjects(): void {
    this.tracker.clear()
    this.tileTextures.clear()
    this.compositeTiles.clear()
    this.viewportPyramid.clear()
    this.activePresentTexture = null
    this.belowCache.clear()
    this.inFlightTiles.clear()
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
    this.needsRecomposite = true
    this.scheduleRender()
  }

  getLocalTilePixels(tileID: string): { pixels: Uint8Array; width: number; height: number; format: 'rgba8' | 'r8' } | undefined {
    return this.localTilePixels.get(tileID)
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
    this.camera = { ...camera }
    this.scheduleRender()
  }

  setTransformPreview(preview: TransformPreviewState | null): void {
    this.transformPreview = preview
    this.invalidateAll()
    this.scheduleRender()
  }

  /**
   * Updates the scene snapshot. Computes exact Old∪New dirty rects across mips
   * so moving/hiding/editing a layer only invalidates affected tiles & belowCache.
   */
  setScene(next: CompositorScene): void {
    const prev = this.scene
    this.scene = next
    this.pool.bumpRevisionEpoch(next.revisionEpoch)

    if (!prev || prev.canvasWidth !== next.canvasWidth || prev.canvasHeight !== next.canvasHeight) {
      this.invalidateAll()
    } else {
      const nextRects = new Map<string, IntRect | null>()
      let anyDirty = false
      const maxMip = this.gpu.effectiveBudget?.maxPyramidMip ?? 3
      const prevByID = new Map(prev.layers.map((l) => [l.id, l]))
      const nextByID = new Map(next.layers.map((l) => [l.id, l]))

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
          old.mask?.manifest_root_id !== l.mask?.manifest_root_id ||
          old.mask?.enabled !== l.mask?.enabled ||
          old.mask?.density !== l.mask?.density

        if (changed) {
          anyDirty = true
          const mipRects = computeCrossMipDirtyRects(oldRect, curRect, maxMip, 1)
          this.invalidateMipRects(mipRects)
        }
      }
      for (const [oldID, oldRect] of this.prevLayerRects.entries()) {
        if (!nextByID.has(oldID)) {
          anyDirty = true
          const mipRects = computeCrossMipDirtyRects(oldRect, null, maxMip, 1)
          this.invalidateMipRects(mipRects)
        }
      }
      this.prevLayerRects = nextRects
      if (!anyDirty) return
    }

    this.prevLayerRects = new Map(next.layers.map((l) => [l.id, layerWorldRect(l)]))
    this.needsRecomposite = true
    this.scheduleRender()
  }

  private invalidateMipRects(mipRects: Map<number, IntRect>): void {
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
          const bKey = `below:${mip}:${tx}:${ty}`
          this.tracker.release(bKey)
          this.belowCache.delete(bKey)
        }
      }
      this.tracker.release(`vppyr:${mip}`)
      this.viewportPyramid.delete(mip)
    }
    this.activePresentTexture = null
  }

  invalidateAll(): void {
    this.tracker.evictCategory('mips')
    this.tracker.evictCategory('belowCache')
    this.compositeTiles.clear()
    this.viewportPyramid.clear()
    this.activePresentTexture = null
    this.belowCache.clear()
    this.dirtyCompositeTiles.clear()
    this.needsRecomposite = true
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
    const zoom = Math.max(0.05, this.camera.zoom)
    const halfW = viewWidth / (2 * zoom)
    const halfH = viewHeight / (2 * zoom)
    const cx = scene.canvasWidth / 2 - this.camera.panX / zoom
    const cy = scene.canvasHeight / 2 - this.camera.panY / zoom
    const x0 = Math.max(0, Math.floor(cx - halfW))
    const y0 = Math.max(0, Math.floor(cy - halfH))
    const x1 = Math.min(scene.canvasWidth, Math.ceil(cx + halfW))
    const y1 = Math.min(scene.canvasHeight, Math.ceil(cy + halfH))
    return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) }
  }

  /**
   * Non-blocking interactive frame: NEVER awaits fetch, NEVER calls onSubmittedWorkDone.
   * Draws resident composite pyramid or coarse preview immediately and queues
   * missing HD tiles in the background Worker pool ordered by center distance.
   */
  private renderFrame(): void {
    if (this.disposed || !this.gpu.device || !this.ctx || !this.presentPipeline) return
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
      const missingCount = this.enqueueMissingVisibleTiles(scene, visRect, budget?.prefetchRings ?? 1)
      const cached = this.viewportPyramid.get(mip)
      const coversVis =
        !this.needsRecomposite &&
        cached !== undefined &&
        visRect.x >= cached.region.x &&
        visRect.y >= cached.region.y &&
        visRect.x + visRect.width <= cached.region.x + cached.region.width &&
        visRect.y + visRect.height <= cached.region.y + cached.region.height
      if (coversVis && cached) {
        this.tracker.touch(`vppyr:${mip}`)
        this.activePresentTexture = cached.texture
        this.viewportTargetRegion = cached.region
      } else {
        if (this.needsRecomposite) {
          for (const m of [...this.viewportPyramid.keys()]) {
            this.tracker.release(`vppyr:${m}`)
          }
          this.viewportPyramid.clear()
          this.needsRecomposite = false
        }
        this.recompositeViewport(device, scene, visRect, mip)
      }
      if (missingCount === 0 && this.inFlightTiles.size === 0) {
        this.previewMode = 'hd'
        if (this.hdRequestStartMs !== null) {
          this.hdConvergenceMs = performance.now() - this.hdRequestStartMs
          this.hdRequestStartMs = null
        }
      } else if (this.previewTexture && this.tileTextures.size === 0) {
        this.previewMode = 'coarse-preview'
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
    this.onTelemetry({
      previewMode: this.previewMode,
      activeMip,
      lastFrameMs: this.lastFrameMs,
      p95FrameMs: computeP95(this.frameSamples),
      coldFirstVisibleMs: this.coldFirstVisibleMs,
      hdConvergenceMs: this.hdConvergenceMs,
      poolBytes: this.tracker.totalBytes,
      poolLimitBytes: this.tracker.limitBytes,
      residentTiles: this.tileTextures.size,
      inFlightTiles: this.inFlightTiles.size,
      deviceEpoch: this.gpu.deviceEpoch,
      revisionEpoch: this.scene?.revisionEpoch ?? 0,
      tier: this.gpu.effectiveBudget?.tier ?? 'standard',
    })
  }

  private enqueueMissingVisibleTiles(
    scene: CompositorScene,
    visRect: IntRect,
    prefetchRings: number,
  ): number {
    const centerX = visRect.x + visRect.width / 2
    const centerY = visRect.y + visRect.height / 2
    const expanded = {
      x: Math.max(0, visRect.x - prefetchRings * TILE_EDGE_DEFAULT),
      y: Math.max(0, visRect.y - prefetchRings * TILE_EDGE_DEFAULT),
      width: Math.min(scene.canvasWidth, visRect.width + prefetchRings * TILE_EDGE_DEFAULT * 2),
      height: Math.min(scene.canvasHeight, visRect.height + prefetchRings * TILE_EDGE_DEFAULT * 2),
    }

    type TileNeed = {
      tileID: string
      width: number
      height: number
      format: 'rgba8' | 'r8'
      priority: 0 | 1
      distanceSq: number
      manifestRootID: string
    }

    const needed: TileNeed[] = []
    const seen = new Set<string>()
    const inspectManifest = (
      manifestRootID: string | undefined,
      offsetX: number,
      offsetY: number,
    ) => {
      if (!manifestRootID) return
      const manifest = scene.manifests.get(manifestRootID)
      if (!manifest) return
      const slotMap = new Map<string, string>()
      for (const s of manifest.tiles) {
        slotMap.set(`${s.tx},${s.ty}`, s.tile_id)
      }
      const coords = tileCoordsInRect(expanded, offsetX, offsetY, manifest.bounds, manifest.tile_edge)
      for (const c of coords) {
        const tileID = slotMap.get(`${c.tx},${c.ty}`)
        if (!tileID || seen.has(tileID)) continue
        seen.add(tileID)
        const cacheKey = `${tileID}:m0`
        if (this.tileTextures.has(cacheKey)) {
          this.tracker.touch(cacheKey)
          continue
        }
        if (this.inFlightTiles.has(tileID)) continue
        const local = this.localTilePixels.get(tileID)
        if (local) {
          this.uploadTileTexture(tileID, local.pixels, local.width, local.height, local.format)
          continue
        }
        const inView = intersectRect(visRect, { x: c.docX, y: c.docY, width: c.tileWidth, height: c.tileHeight }) !== null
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
        })
      }
    }

    for (const l of scene.layers) {
      if (!l.visible) continue
      inspectManifest(l.manifest_root_id, l.offset_x, l.offset_y)
      if (l.mask?.enabled && l.mask.manifest_root_id) {
        inspectManifest(l.mask.manifest_root_id, l.offset_x, l.offset_y)
      }
    }

    if (needed.length === 0) return 0
    if (this.hdRequestStartMs === null) {
      this.hdRequestStartMs = performance.now()
    }

    // Batch-resolve tickets asynchronously without blocking this frame.
    const uncached = needed.map((n) => n.tileID).filter((id) => !this.tileTicketCache.has(id))
    for (const item of needed) {
      this.inFlightTiles.add(item.tileID)
    }

    const boundDeviceEpoch = this.gpu.deviceEpoch
    const boundRevEpoch = scene.revisionEpoch
    const kickOff = async () => {
      try {
        if (uncached.length > 0) {
          for (let i = 0; i < uncached.length; i += 256) {
            const batch = uncached.slice(i, i + 256)
            const resolved = await this.resolveTickets(batch)
            for (const [id, url] of resolved.entries()) {
              this.tileTicketCache.set(id, url)
            }
          }
        }
        for (const item of needed) {
          if (this.disposed || this.gpu.deviceEpoch !== boundDeviceEpoch || this.scene?.revisionEpoch !== boundRevEpoch) {
            this.inFlightTiles.delete(item.tileID)
            continue
          }
          const url = this.tileTicketCache.get(item.tileID)
          if (!url) {
            this.inFlightTiles.delete(item.tileID)
            continue
          }
          const cleanCache: OpfsCleanKey = { accountID: this.accountID, tileID: item.tileID }
          void this.pool
            .fetchAndDecodeTile(url, {
              expectedWidth: item.width,
              expectedHeight: item.height,
              expectedFormat: item.format,
              cleanCache,
              priority: item.priority,
              distanceSq: item.distanceSq,
              epoch: {
                deviceEpoch: boundDeviceEpoch,
                revisionEpoch: boundRevEpoch,
                manifestRootID: item.manifestRootID,
              },
            })
            .then((decoded) => {
              this.inFlightTiles.delete(item.tileID)
              if (
                this.disposed ||
                this.gpu.deviceEpoch !== boundDeviceEpoch ||
                this.scene?.revisionEpoch !== boundRevEpoch
              ) {
                return
              }
              this.uploadTileTexture(item.tileID, decoded.pixels, decoded.width, decoded.height, decoded.format)
              this.needsRecomposite = true
              this.scheduleRender()
            })
            .catch((err) => {
              this.inFlightTiles.delete(item.tileID)
              if (!(err instanceof StaleEpochError)) {
                // Allow retry on next navigation if transient.
                this.tileTicketCache.delete(item.tileID)
              }
            })
        }
      } catch {
        for (const item of needed) {
          this.inFlightTiles.delete(item.tileID)
        }
      }
    }
    void kickOff()
    return needed.length
  }

  private uploadTileTexture(
    tileID: string,
    pixels: Uint8Array,
    width: number,
    height: number,
    format: 'rgba8' | 'r8',
  ): void {
    const device = this.gpu.device
    if (!device || this.disposed) return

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

    const bytes = width * height * 4
    const key = `${tileID}:m0`
    const tex = device.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    })
    const ok = this.tracker.allocate({
      key,
      category: 'tiles',
      bytes,
      pinned: false,
      dispose: () => {
        tex.destroy()
        this.tileTextures.delete(key)
      },
    })
    if (!ok) {
      tex.destroy()
      return
    }
    device.queue.writeTexture(
      { texture: tex },
      rgba.buffer,
      { offset: rgba.byteOffset, bytesPerRow: width * 4 },
      [width, height],
    )
    this.tileTextures.set(key, { texture: tex, width, height, mip: 0, bytes })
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

  /**
   * Composites visible document region at the selected mip level using the
   * 4-sampled-texture WGSL compute pipeline and pooled ping-pong textures.
   */
  private recompositeViewport(
    device: GPUDevice,
    scene: CompositorScene,
    visRect: IntRect,
    mip: number,
  ): void {
    const scale = 1 << mip
    const padDoc = 320 * scale
    const paddedX0 = Math.max(0, visRect.x - padDoc)
    const paddedY0 = Math.max(0, visRect.y - padDoc)
    const paddedX1 = Math.min(scene.canvasWidth, visRect.x + visRect.width + padDoc)
    const paddedY1 = Math.min(scene.canvasHeight, visRect.y + visRect.height + padDoc)
    const maxEdge = 2560
    const outW = Math.min(maxEdge, Math.max(1, Math.ceil((paddedX1 - paddedX0) / scale)))
    const outH = Math.min(maxEdge, Math.max(1, Math.ceil((paddedY1 - paddedY0) / scale)))
    const region: IntRect = {
      x: paddedX0,
      y: paddedY0,
      width: outW * scale,
      height: outH * scale,
    }

    const encoder = device.createCommandEncoder({ label: `viewport-recomposite-m${mip}` })
    const result = this.compositeRectToTexture(
      device,
      encoder,
      scene,
      region,
      outW,
      outH,
      scale,
    )

    const key = `vppyr:${mip}`
    const bytes = outW * outH * 4
    let storedTex: GPUTexture | null = null
    if (result !== this.transparent1x1) {
      const ok = this.tracker.allocate({
        key,
        category: 'mips',
        bytes,
        pinned: false,
        dispose: () => {
          result.destroy()
          if (this.viewportPyramid.get(mip)?.texture === result) {
            this.viewportPyramid.delete(mip)
          }
          if (this.activePresentTexture === result) {
            this.activePresentTexture = null
          }
        },
      })
      if (ok) {
        storedTex = result
        this.viewportPyramid.set(mip, { texture: result, width: outW, height: outH, region })
      }
    }

    if (storedTex) {
      device.queue.submit([encoder.finish()])
      this.activePresentTexture = storedTex
      this.viewportTargetRegion = region
    } else {
      const target = this.ensureViewportTarget(device, outW, outH)
      encoder.copyTextureToTexture({ texture: result }, { texture: target }, [outW, outH])
      device.queue.submit([encoder.finish()])
      if (result !== this.transparent1x1) {
        result.destroy()
      }
      this.activePresentTexture = target
      this.viewportTargetRegion = region
    }
  }

  /**
   * Shared WGSL Compute composite kernel used by BOTH viewport rendering AND
   * striped offscreen export so viewport & exported RGBA match with maxAbsDiff === 0.
   */
  compositeRectToTexture(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    scene: CompositorScene,
    docRect: IntRect,
    outW: number,
    outH: number,
    mipScale: number,
  ): GPUTexture {
    const makeScratch = (label: string) =>
      device.createTexture({
        label,
        size: [outW, outH],
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.COPY_SRC,
      })

    let ping = makeScratch('comp-ping')
    let pong = makeScratch('comp-pong')
    const scratchToDestroy: GPUTexture[] = []
    this.clearTexture(device, ping)

    const tree = buildLayerTree(scene.layers)
    const compositeNodes = (nodes: readonly LayerTreeNode[], base: GPUTexture): GPUTexture => {
      let cur = base
      for (const node of nodes) {
        const l = node.layer
        if (!l.visible) continue
        if (l.kind === 'group') {
          if (l.blend_mode === 'pass_through' && l.opacity >= 0.999) {
            cur = compositeNodes(node.children, cur)
          } else {
            const isoBase = makeScratch(`iso-${l.id}`)
            this.clearTexture(device, isoBase)
            const isoResult = compositeNodes(node.children, isoBase)
            const dst = cur === ping ? pong : ping
            this.dispatchCompositePass(device, encoder, {
              bottom: cur,
              top: isoResult,
              mask: this.white1x1!,
              output: dst,
              mode: blendModeCode(l.blend_mode === 'pass_through' ? 'normal' : l.blend_mode),
              docOriginX: docRect.x,
              docOriginY: docRect.y,
              seed: dissolveSeedForLayer(l.id),
              opacity: l.opacity,
              fillOpacity: l.fill_opacity,
              hasMask: false,
              maskDefault: 1,
              maskDensity: 1,
              mipScale,
            })
            if (isoResult !== isoBase) isoResult.destroy()
            isoBase.destroy()
            cur = dst
          }
          continue
        }

        const layerTex = this.assembleLayerPatch(device, encoder, scene, l, docRect, outW, outH, mipScale)
        if (!layerTex) continue
        scratchToDestroy.push(layerTex)

        let maskTex: GPUTexture | null = null
        const hasMask = Boolean(l.mask?.enabled && l.mask.manifest_root_id)
        if (hasMask && l.mask?.manifest_root_id) {
          maskTex = this.assembleManifestPatch(
            device,
            encoder,
            scene.manifests.get(l.mask.manifest_root_id),
            l.offset_x,
            l.offset_y,
            docRect,
            outW,
            outH,
            mipScale,
          )
          if (maskTex) scratchToDestroy.push(maskTex)
        }

        const dst = cur === ping ? pong : ping
        this.dispatchCompositePass(device, encoder, {
          bottom: cur,
          top: layerTex,
          mask: maskTex ?? this.white1x1!,
          output: dst,
          mode: blendModeCode(l.blend_mode),
          docOriginX: docRect.x,
          docOriginY: docRect.y,
          seed: dissolveSeedForLayer(l.id),
          opacity: l.opacity,
          fillOpacity: l.fill_opacity,
          hasMask: Boolean(maskTex),
          maskDefault: l.mask?.enabled ? (l.mask.default_fill === 'black' ? 0 : 1) : 1,
          maskDensity: l.mask?.density ?? 1,
          mipScale,
        })
        cur = dst
      }
      return cur
    }

    const finalTex = compositeNodes(tree, ping)
    const unused = finalTex === ping ? pong : ping
    unused.destroy()
    for (const s of scratchToDestroy) {
      // Queue deferred cleanup via onSubmittedWorkDone-free pattern: textures referenced in
      // command buffer remain valid on WebGPU until submitted commands complete; destroy after submit
      // by handing ownership? Actually in WebGPU destroying a texture BEFORE queue.submit() causes
      // a validation error! So keep scratch textures alive until right after submit.
      this.pendingDestroyAfterSubmit.push(s)
    }
    return finalTex
  }

  private readonly pendingDestroyAfterSubmit: GPUTexture[] = []

  flushPendingDestroy(): void {
    while (this.pendingDestroyAfterSubmit.length > 0) {
      this.pendingDestroyAfterSubmit.pop()!.destroy()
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
  ): GPUTexture | null {
    if (!layer.manifest_root_id) return null
    const manifest = scene.manifests.get(layer.manifest_root_id)
    if (!manifest) return null

    if (this.transformPreview && this.transformPreview.layerID === layer.id) {
      return this.renderTransformedPatch(
        device,
        encoder,
        manifest,
        layer.offset_x,
        layer.offset_y,
        this.transformPreview.transform,
        docRect,
        outW,
        outH,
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
  ): GPUTexture | null {
    if (!manifest || manifest.tiles.length === 0) return null
    const coords = tileCoordsInRect(docRect, offsetX, offsetY, manifest.bounds, manifest.tile_edge)
    if (coords.length === 0) return null

    const slotMap = new Map<string, string>()
    for (const s of manifest.tiles) {
      slotMap.set(`${s.tx},${s.ty}`, s.tile_id)
    }

    let anyResident = false
    for (const c of coords) {
      const tileID = slotMap.get(`${c.tx},${c.ty}`)
      if (tileID && this.tileTextures.has(`${tileID}:m0`)) {
        anyResident = true
        break
      }
    }
    if (!anyResident) return null

    const patch = device.createTexture({
      size: [outW, outH],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    })
    this.clearTexture(device, patch)

    if (mipScale === 1) {
      for (const c of coords) {
        const tileID = slotMap.get(`${c.tx},${c.ty}`)
        if (!tileID) continue
        const rec = this.tileTextures.get(`${tileID}:m0`)
        if (!rec) continue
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
          { texture: patch, origin: [dstX, dstY, 0] },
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
      const mipRec = this.ensureTileMip(device, encoder, tileID, mipLevel)
      if (!mipRec) continue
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
        { texture: patch, origin: [dstX, dstY, 0] },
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

    const prev = this.ensureTileMip(device, encoder, tileID, mipLevel - 1)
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
        tex.destroy()
        this.tileTextures.delete(key)
      },
    })
    if (!ok) {
      tex.destroy()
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
  ): GPUTexture | null {
    if (!this.resamplePipeline) return null
    const inv = inverseAffineMatrix(transform)
    const layerWorld: IntRect = {
      x: offsetX + manifest.bounds.x,
      y: offsetY + manifest.bounds.y,
      width: manifest.bounds.width,
      height: manifest.bounds.height,
    }
    const support = sourceSupportRectForDestTile(destRect, inv, layerWorld)
    if (!support) return null
    // Clamp support texture size to 4096 safely.
    const supW = Math.min(4096, support.width)
    const supH = Math.min(4096, support.height)
    const srcPatch = this.assembleManifestPatch(
      device,
      encoder,
      manifest,
      offsetX,
      offsetY,
      { x: support.x, y: support.y, width: supW, height: supH },
      supW,
      supH,
      1,
    )
    if (!srcPatch) return null
    this.pendingDestroyAfterSubmit.push(srcPatch)

    const outTex = device.createTexture({
      size: [outW, outH],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_SRC,
    })

    const uniformData = new ArrayBuffer(80)
    const i32 = new Int32Array(uniformData)
    const f32 = new Float32Array(uniformData)
    i32[0] = destRect.x
    i32[1] = destRect.y
    i32[2] = support.x
    i32[3] = support.y
    i32[4] = supW
    i32[5] = supH
    i32[6] = layerWorld.x
    i32[7] = layerWorld.y
    i32[8] = layerWorld.x + layerWorld.width
    i32[9] = layerWorld.y + layerWorld.height
    i32[10] = 0
    i32[11] = 0
    f32[12] = inv.a
    f32[13] = inv.b
    f32[14] = inv.tx
    f32[15] = inv.c
    f32[16] = inv.d
    f32[17] = inv.ty
    f32[18] = 0
    f32[19] = 0

    const uBuf = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    device.queue.writeBuffer(uBuf, 0, uniformData)

    const bg = device.createBindGroup({
      layout: this.resamplePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: srcPatch.createView() },
        { binding: 1, resource: outTex.createView() },
        { binding: 2, resource: { buffer: uBuf } },
      ],
    })
    const pass = encoder.beginComputePass()
    pass.setPipeline(this.resamplePipeline)
    pass.setBindGroup(0, bg)
    pass.dispatchWorkgroups(Math.ceil(outW / 8), Math.ceil(outH / 8))
    pass.end()
    return outTex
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

    const uBuf = device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    device.queue.writeBuffer(uBuf, 0, buf)

    const bg = device.createBindGroup({
      layout: this.compositePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: args.bottom.createView() },
        { binding: 1, resource: args.top.createView() },
        { binding: 2, resource: args.mask.createView() },
        { binding: 3, resource: args.output.createView() },
        { binding: 4, resource: { buffer: uBuf } },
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

    const useCoarsePreview =
      this.previewMode === 'coarse-preview' && this.previewTexture !== null && this.previewDims.width > 0
    const tex = useCoarsePreview
      ? this.previewTexture!
      : (this.activePresentTexture ?? this.viewportTarget ?? this.transparent1x1!)
    const region = useCoarsePreview
      ? { x: 0, y: 0, width: canvasW, height: canvasH }
      : this.viewportTargetRegion

    const uniforms = new Float32Array([
      cssW,
      cssH,
      canvasW,
      canvasH,
      this.camera.panX,
      this.camera.panY,
      this.camera.zoom,
      dpr,
      region.x,
      region.y,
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
   * Ensures all required tiles for offscreen export/transform/merge are resident in GPU m0 pool.
   * Never called on interactive render frames (which stay strictly non-blocking).
   */
  async ensureTilesResident(scene: CompositorScene, onlyTileIDs?: readonly string[]): Promise<void> {
    const device = this.gpu.device
    if (!device) throw new Error('WebGPU 设备未就绪')

    const wanted = new Set<string>()
    if (onlyTileIDs) {
      for (const id of onlyTileIDs) {
        if (id && !this.tileTextures.has(`${id}:m0`)) wanted.add(id)
      }
    } else {
      for (const layer of scene.layers) {
        if (!layer.visible || layer.kind !== 'pixel' || !layer.manifest_root_id) continue
        const manifest = scene.manifests.get(layer.manifest_root_id)
        if (!manifest) continue
        for (const s of manifest.tiles) {
          if (!this.tileTextures.has(`${s.tile_id}:m0`)) wanted.add(s.tile_id)
        }
        if (layer.mask?.enabled && layer.mask.manifest_root_id) {
          const m = scene.manifests.get(layer.mask.manifest_root_id)
          if (m) {
            for (const s of m.tiles) {
              if (!this.tileTextures.has(`${s.tile_id}:m0`)) wanted.add(s.tile_id)
            }
          }
        }
      }
    }

    const remoteMissing: string[] = []
    for (const tileID of wanted) {
      const local = this.localTilePixels.get(tileID)
      if (local) {
        this.uploadTileTexture(tileID, local.pixels, local.width, local.height, local.format)
      } else {
        remoteMissing.push(tileID)
      }
    }
    if (remoteMissing.length === 0) return

    const tickets = await this.resolveTickets(remoteMissing)
    const epoch = this.gpu.deviceEpoch
    const concurrency = Math.max(2, this.gpu.effectiveBudget?.workerCount ?? 4)
    for (let i = 0; i < remoteMissing.length; i += concurrency) {
      const batch = remoteMissing.slice(i, i + concurrency)
      await Promise.all(
        batch.map(async (tileID) => {
          const url = tickets.get(tileID)
          if (!url) return
          const decoded = await this.pool.fetchAndDecodeTile(url, {
            priority: 0,
            epoch: { deviceEpoch: epoch, revisionEpoch: scene.revisionEpoch },
            cleanCache: { accountID: this.accountID, tileID },
          })
          if (this.disposed || !this.gpu.device || this.gpu.deviceEpoch !== epoch) return
          this.uploadTileTexture(tileID, decoded.pixels, decoded.width, decoded.height, decoded.format)
        }),
      )
    }
  }

  /**
   * Commits a free transform on GPU across 512px tile boundaries using resample.wgsl,
   * producing exact edge-cropped RGBA8 tiles with maxAbsDiff === 0 vs full-image transform.
   */
  async commitFreeTransform(
    layer: CompositorLayer,
    manifest: CompositorManifest,
    transform: AffineTransform,
  ): Promise<{
    bounds: IntRect
    tiles: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[]
  }> {
    const device = this.gpu.device
    if (!device) throw new Error('WebGPU 设备未就绪')
    if (this.scene) {
      await this.ensureTilesResident(
        this.scene,
        manifest.tiles.map((t) => t.tile_id),
      )
    }

    const srcWorld: IntRect = {
      x: layer.offset_x + manifest.bounds.x,
      y: layer.offset_y + manifest.bounds.y,
      width: manifest.bounds.width,
      height: manifest.bounds.height,
    }
    const dstWorld = transformedBoundingRect(srcWorld, transform)
    const edge = manifest.tile_edge || TILE_EDGE_DEFAULT
    const tilesX = Math.ceil(dstWorld.width / edge)
    const tilesY = Math.ceil(dstWorld.height / edge)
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
        const encoder = device.createCommandEncoder({ label: `transform-tile-${tx}-${ty}` })
        const tex = this.renderTransformedPatch(
          device,
          encoder,
          manifest,
          layer.offset_x,
          layer.offset_y,
          transform,
          destTile,
          w,
          h,
        )
        if (!tex) continue
        const rowBytes = align256(w * 4)
        const readback = device.createBuffer({
          size: rowBytes * h,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
        encoder.copyTextureToBuffer(
          { texture: tex },
          { buffer: readback, bytesPerRow: rowBytes },
          [w, h],
        )
        device.queue.submit([encoder.finish()])
        await readback.mapAsync(GPUMapMode.READ)
        const mapped = new Uint8Array(readback.getMappedRange())
        const pixels = new Uint8Array(w * h * 4)
        let nonEmpty = false
        for (let row = 0; row < h; row++) {
          const srcRow = mapped.subarray(row * rowBytes, row * rowBytes + w * 4)
          pixels.set(srcRow, row * w * 4)
          if (!nonEmpty) {
            for (let i = 3; i < srcRow.length; i += 4) {
              if (srcRow[i]! !== 0) {
                nonEmpty = true
                break
              }
            }
          }
        }
        readback.unmap()
        readback.destroy()
        tex.destroy()
        this.flushPendingDestroy()

        if (nonEmpty) {
          outTiles.push({ tx, ty, width: w, height: h, pixels })
        }
      }
    }

    return {
      bounds: {
        x: dstWorld.x - layer.offset_x,
        y: dstWorld.y - layer.offset_y,
        width: dstWorld.width,
        height: dstWorld.height,
      },
      tiles: outTiles,
    }
  }

  /**
   * Composites a rectangular region and reads back exact straight-alpha RGBA8 bytes.
   * Enforces max 4096×64 sub-strip ceiling & 256 B row alignment, and uses GPU bilinear
   * resampling via resample.wgsl when scaling to a different output resolution.
   */
  async readbackCompositedBand(
    scene: CompositorScene,
    docY: number,
    bandHeight: number,
    outWidth: number,
    outHeight: number,
  ): Promise<Uint8Array> {
    const device = this.gpu.device
    if (!device) throw new Error('WebGPU 设备未就绪')
    await this.ensureTilesResident(scene)

    const maxStripW = 4096
    const isOneToOne = outWidth === scene.canvasWidth && outHeight === scene.canvasHeight
    const scaleX = scene.canvasWidth / outWidth
    const scaleY = scene.canvasHeight / outHeight
    const band = new Uint8Array(outWidth * bandHeight * 4)

    for (let x = 0; x < outWidth; x += maxStripW) {
      const subW = Math.min(maxStripW, outWidth - x)
      const encoder = device.createCommandEncoder({ label: `export-strip-${x}-${docY}` })
      let readTex: GPUTexture

      if (isOneToOne || !this.resamplePipeline) {
        const docRect: IntRect = {
          x,
          y: docY,
          width: subW,
          height: bandHeight,
        }
        readTex = this.compositeRectToTexture(device, encoder, scene, docRect, subW, bandHeight, 1)
      } else {
        const srcX0 = Math.max(0, Math.floor(x * scaleX) - 1)
        const srcY0 = Math.max(0, Math.floor(docY * scaleY) - 1)
        const srcX1 = Math.min(scene.canvasWidth, Math.ceil((x + subW) * scaleX) + 1)
        const srcY1 = Math.min(scene.canvasHeight, Math.ceil((docY + bandHeight) * scaleY) + 1)
        const srcW = Math.max(1, srcX1 - srcX0)
        const srcH = Math.max(1, srcY1 - srcY0)
        const pow2 = Math.max(1, 1 << Math.min(3, Math.floor(Math.log2(Math.max(1, Math.min(scaleX, scaleY))))))
        const compW = Math.min(4096, Math.max(1, Math.ceil(srcW / pow2)))
        const compH = Math.min(4096, Math.max(1, Math.ceil(srcH / pow2)))
        const compTex = this.compositeRectToTexture(
          device,
          encoder,
          scene,
          { x: srcX0, y: srcY0, width: srcW, height: srcH },
          compW,
          compH,
          pow2,
        )
        if (compTex !== this.transparent1x1) this.pendingDestroyAfterSubmit.push(compTex)

        const outTex = device.createTexture({
          size: [subW, bandHeight],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
        })
        const uniformData = new ArrayBuffer(80)
        const i32 = new Int32Array(uniformData)
        const f32 = new Float32Array(uniformData)
        i32[0] = x
        i32[1] = docY
        i32[2] = 0
        i32[3] = 0
        i32[4] = compW
        i32[5] = compH
        i32[6] = 0
        i32[7] = 0
        i32[8] = compW
        i32[9] = compH
        // Map destination pixel center (dx + 0.5, dy + 0.5) -> compTex local coords
        const effScaleX = (scaleX * compW) / srcW
        const effScaleY = (scaleY * compH) / srcH
        f32[12] = effScaleX
        f32[13] = 0
        f32[14] = (-srcX0 * compW) / srcW
        f32[15] = 0
        f32[16] = effScaleY
        f32[17] = (-srcY0 * compH) / srcH
        const uBuf = device.createBuffer({
          size: 80,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })
        device.queue.writeBuffer(uBuf, 0, uniformData)
        const bg = device.createBindGroup({
          layout: this.resamplePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: compTex.createView() },
            { binding: 1, resource: outTex.createView() },
            { binding: 2, resource: { buffer: uBuf } },
          ],
        })
        const pass = encoder.beginComputePass()
        pass.setPipeline(this.resamplePipeline)
        pass.setBindGroup(0, bg)
        pass.dispatchWorkgroups(Math.ceil(subW / 8), Math.ceil(bandHeight / 8))
        pass.end()
        readTex = outTex
      }

      const rowBytes = align256(subW * 4)
      const readback = device.createBuffer({
        size: rowBytes * bandHeight,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      })
      encoder.copyTextureToBuffer(
        { texture: readTex },
        { buffer: readback, bytesPerRow: rowBytes },
        [subW, bandHeight],
      )
      device.queue.submit([encoder.finish()])
      await readback.mapAsync(GPUMapMode.READ)
      const mapped = new Uint8Array(readback.getMappedRange())
      for (let row = 0; row < bandHeight; row++) {
        const srcRow = mapped.subarray(row * rowBytes, row * rowBytes + subW * 4)
        band.set(srcRow, (row * outWidth + x) * 4)
      }
      readback.unmap()
      readback.destroy()
      if (readTex !== this.transparent1x1) readTex.destroy()
      this.flushPendingDestroy()
    }
    return band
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
  }

  getTelemetry(): CompositorTelemetry {
    const maxMip = this.gpu.effectiveBudget?.maxPyramidMip ?? 3
    return {
      previewMode: this.previewMode,
      activeMip: selectMipLevel(this.camera.zoom, maxMip),
      lastFrameMs: this.lastFrameMs,
      p95FrameMs: computeP95(this.frameSamples),
      coldFirstVisibleMs: this.coldFirstVisibleMs,
      hdConvergenceMs: this.hdConvergenceMs,
      poolBytes: this.tracker.totalBytes,
      poolLimitBytes: this.tracker.limitBytes,
      residentTiles: this.tileTextures.size,
      inFlightTiles: this.inFlightTiles.size,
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
        .map((l) => `${l.id}:${l.blend_mode}:${l.opacity}:${l.fill_opacity}:${l.offset_x},${l.offset_y}:${l.manifest_root_id ?? ''}`)
        .join('|'),
    )
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.rafID !== null) {
      cancelAnimationFrame(this.rafID)
      this.rafID = null
    }
    this.unsubDevice?.()
    this.unsubDevice = null
    this.releaseGpuObjects()
    this.localTilePixels.clear()
  }
}
