import type { Adjustment } from '../state/adjustment.ts'
import histogramWgsl from './shaders/histogram.wgsl?raw'
import { adjustmentKey, encodeAdjustment, type AdjustmentHistogram } from './adjustment.ts'
import { ThumbnailTiles, type ThumbnailReader } from '../state/layerThumbnail.ts'
import { downsampleR8ToMip, downsampleRgbaToMip } from '../workers/mip.ts'
import { readBlock, type LocalTile, type LocalRaster, type DeferredTransform } from '../state/localPixels.ts'
import compositeWgsl from './shaders/composite.wgsl?raw'
import clarityWgsl from './shaders/clarity.wgsl?raw'
import coverageWgsl from './shaders/coverage.wgsl?raw'
import fillWgsl from './shaders/fill.wgsl?raw'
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
  maskFeatherRadius,
  selectMipLevel,
  sourceSupportRectForDestTile,
  tileArrivalRect,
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
import { TILE_EDGE_DEFAULT } from '../workers/protocol.ts'

export type CompositorLayer = {
  id: string
  kind: 'pixel' | 'group' | 'adjustment'
  adjustment?: Adjustment
  /** Transient viewport diagnostic. Never part of the document adjustment. */
  previewSharpeningMask?: boolean
  parent_id: string | null
  order: number
  visible: boolean
  blend_mode: string
  opacity: number
  fill_opacity: number
  clipped?: boolean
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
  inspection?: 'light' | 'dark'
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

type FillPoint = { x: number; y: number }

export type TileColoring = {
  pixels: Uint8Array
  coverage: Uint8Array
  width: number
  height: number
  x: number
  y: number
  mask: boolean
  lockAlpha: boolean
  invert?: boolean
  color?: string
  opacity: number
  gradient?: {
    kind: 'linear' | 'radial'
    start: FillPoint
    end: FillPoint
    reverse: boolean
    dither: boolean
    colors: readonly { at: number; color: string }[]
    alphas: readonly { at: number; opacity: number }[]
  }
}

// Mirrors FillParams in fill.wgsl. Both stop lists are stored in one buffer,
// with a two-word record per stop, regardless of the tile's pixel format.
function fillParameters(args: TileColoring): Uint8Array {
  const gradient = args.gradient
  const colors = gradient?.colors ?? []
  const alphas = gradient?.alphas ?? []
  const bytes = new ArrayBuffer(4 * (14 + 2 * Math.max(1, colors.length + alphas.length)))
  const signed = new Int32Array(bytes)
  const words = new Uint32Array(bytes)
  const floats = new Float32Array(bytes)
  const color = (s: string) => {
    if (!/^#[a-f0-9]{6}$/i.test(s)) throw new Error('颜色格式无效')
    return Number.parseInt(s.slice(1), 16)
  }
  const fraction = (v: number) => {
    if (!Number.isFinite(v) || v < 0 || v > 1) throw new Error('色标或不透明度超出范围')
    return v
  }
  signed.set([args.x, args.y])
  floats[6] = fraction(args.opacity)
  words[7] = args.width
  words[8] = args.width * args.height
  words[9] = Number(args.mask) | (Number(args.lockAlpha) << 1)
  if (args.invert) {
    words[9] |= 32
  } else if (!gradient) {
    words[10] = color(args.color ?? '')
  } else {
    const { start, end } = gradient
    floats.set([start.x, start.y, end.x - start.x, end.y - start.y], 2)
    const length = Math.hypot(floats[4]!, floats[5]!)
    if (!Number.isFinite(start.x) || !Number.isFinite(start.y) || !Number.isFinite(length) || length < 1e-6 ||
        !colors.length || !alphas.length) throw new Error('渐变端点或色标无效')
    words[9] |= (gradient.kind === 'radial' ? 4 : 0) | (gradient.reverse ? 8 : 0) | (gradient.dither ? 16 : 0)
    words[11] = colors.length
    words[12] = alphas.length
    let i = 14
    for (const stop of [...colors].sort((a, b) => a.at - b.at)) {
      floats[i++] = fraction(stop.at)
      words[i++] = color(stop.color)
    }
    for (const stop of [...alphas].sort((a, b) => a.at - b.at)) {
      floats[i++] = fraction(stop.at)
      floats[i++] = fraction(stop.opacity)
    }
  }
  return new Uint8Array(bytes)
}

export type ViewportCamera = {
  zoom: number
  panX: number
  panY: number
}

export type TransformPreviewState = {
  layerID: string
  transform: AffineTransform
  /** Relative to the current display raster when reopening a sampled layer. */
  maskTransform?: AffineTransform
}

export type TileTicketResolver = (tileIDs: readonly string[], signal?: AbortSignal) => Promise<Map<string, string>>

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
  clipStack?: boolean
  pickClip?: boolean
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
        // A clipped candidate contributes alpha only where its actual base is
        // visible. Include that base, not any intervening clipped siblings.
        const children = node.clipStack && hit.branch.layer.clipped
          ? [node.children[0]!, { ...hit.branch, pickClip: true }]
          : [hit.branch]
        yield { id: hit.id, branch: { layer, children } }
      }
    } else if (layer.manifest_root_id) {
      const bounds = layerWorldRect(layer)
      if (bounds && intersectRect(bounds, point)) yield { id: layer.id, branch: node }
    }
  }
}

export type BrushPreviewTile = { x: number; y: number; texture: GPUTexture }
type BrushPreview = {
  layerID: string
  mask: boolean
  tiles: Map<string, BrushPreviewTile>
  dirty: IntRect | null
}

type TileTextureRecord = {
  texture: GPUTexture
  width: number
  height: number
  mip: number
  bytes: number
}

type BelowCacheEntry = {
  /** An exact, contiguous prefix of the flattened stack, independent of source residency. */
  prefix?: number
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
  return usesBackdrop(l) && l.opacity === 1 && l.fill_opacity === 1 && !l.mask?.enabled
}

function usesBackdrop(l: CompositorLayer) {
  return l.kind === 'group' && l.blend_mode === 'pass_through' && !l.clipped
}

// The coarse guide needs six cells of blur, one for interpolation and
// one for alignment. Stacked adjustments require the sum of their support.
function adjustmentHalo(scene: CompositorScene, step: number) {
  let pad = 0
  for (const l of scene.layers) {
    if (!l.visible || l.adjustment?.type !== 'clarity_dehaze') continue
    const { clarity, dehaze, sharpness } = l.adjustment.settings
    if (l.previewSharpeningMask) pad += Math.ceil(2 / step)
    else if (clarity) pad += Math.ceil(64 / step)
    else if (dehaze) pad += Math.max(1, Math.floor(4 / step))
    else if (sharpness) pad += Math.ceil(2 / step)
  }
  return pad
}

function maskHalo(layer: CompositorLayer, step: number) {
  return layer.mask?.enabled && layer.mask.density > 0 && layer.mask.manifest_root_id
    ? maskFeatherRadius(layer.mask.feather, step) : 0
}

function maskRegion(layer: CompositorLayer, rect: IntRect, step: number) {
  const pad = maskHalo(layer, step) * step
  return pad ? expandRect(rect, pad) : rect
}

type MaskScratch = {
  guide?: TrackedScratchTexture
  blur?: TrackedScratchTexture
  raw?: TrackedScratchTexture
  horizontal?: TrackedScratchTexture
  result?: TrackedScratchTexture
  capacity?: number
}

// A sibling group consumes its result before the next sibling starts. Keep
// one pair per active depth, not one pair for every clip stack in the document.
type GroupScratch = {
  ping?: TrackedScratchTexture
  pong?: TrackedScratchTexture
  layer?: TrackedScratchTexture
  child?: GroupScratch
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
  coverage: GPUComputePipeline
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
  coverage: GPUComputePipeline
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
      coverage: device.createComputePipeline({
        label: 'image-coverage-pipeline',
        layout: 'auto',
        compute: { module: device.createShaderModule({ label: 'image-coverage', code: coverageWgsl }), entryPoint: 'main' },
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
    coverage: cached.coverage,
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
  let preview: LayerTreeNode | undefined
  for (const l of layers) {
    const node: LayerTreeNode = { layer: l, children: [] }
    if (l.previewSharpeningMask && l.adjustment?.type === 'clarity_dehaze') {
      node.layer = { ...l, visible: true, opacity: 1, fill_opacity: 1, blend_mode: 'normal', mask: undefined }
      preview = node
    }
    byID.set(l.id, node)
  }
  const roots: LayerTreeNode[] = []
  for (const node of byID.values()) {
    if (node.layer.parent_id && byID.has(node.layer.parent_id)) {
      byID.get(node.layer.parent_id)!.children.push(node)
    } else {
      roots.push(node)
    }
  }
  // Group siblings before hiding or flattening anything. The temporary group
  // composites the base and its clips in isolation, then applies the base's
  // mask, blend mode, fill and opacity exactly once over the previous backdrop.
  const arrange = (list: LayerTreeNode[]): LayerTreeNode[] => {
    list.sort((a, b) => a.layer.order - b.layer.order)
    for (const n of list) if (n.children.length) n.children = arrange(n.children)
    if (!list.some((n) => n.layer.clipped)) return list
    const result: LayerTreeNode[] = []
    for (let index = 0; index < list.length;) {
      const base = list[index++]!
      if (base.layer.clipped) continue // Never expose an orphan in a transient scene.
      const start = index
      while (index < list.length && list[index]!.layer.clipped) index++
      const clips = list.slice(start, index).filter((node) => node.layer.visible && node.layer.opacity > 0)
      if (clips.length === 0) {
        result.push(base)
        continue
      }
      const layer = base.layer
      const baseOnly: LayerTreeNode = {
        ...base,
        layer: { ...layer, mask: undefined, opacity: 1, fill_opacity: 1, blend_mode: 'normal' },
      }
      result.push({
        clipStack: true,
        layer: { ...layer, kind: 'group', manifest_root_id: undefined,
          blend_mode: layer.blend_mode === 'pass_through' ? 'normal' : layer.blend_mode },
        children: [baseOnly, ...clips],
      })
    }
    return result
  }
  const tree = arrange(roots)
  // Show the mask of the actual input, even for clipped adjustments.
  // Upper layers, group blending and the layer mask must not tint it.
  if (preview) return [...(adjustmentInput(tree,preview.layer.id) ?? []), preview]
  return tree
}

// Stop at the target in the real compositing tree. A pass-through group
// inherits the accumulated backdrop even if it applies a mask on exit.
// An isolated group (including the synthetic clip group) starts transparent.
function adjustmentInput(tree: LayerTreeNode[], target: string) {
  const result: LayerTreeNode[] = []
  const visit = (nodes: LayerTreeNode[]): boolean => {
    for (const node of nodes) {
      const l = node.layer
      if (l.id === target) return l.kind === 'adjustment'
      if (!nodeContainsLayer(node, target)) {
        if (l.visible) result.push(node)
        continue
      }
      if (!l.visible) {
        result.length = 0
        return true
      }
      if (!usesBackdrop(l)) result.length = 0
      return visit(node.children)
    }
    return false
  }
  return visit(tree) ? result : null
}

function histogramPrefix(scene: CompositorScene, target: string) {
  const layers = scene.layers.map(l => l.id === target ? { ...l, visible: true, opacity: 1 } : l)
  const result = adjustmentInput(buildLayerTree(layers), target)
  if (!result) return null
  const edge = Math.max(scene.canvasWidth, scene.canvasHeight)
  const scale = edge <= 1024 ? 1 : edge <= 2048 ? 2 : 4
  // Compositor instances belong to one document. Root identities are
  // immutable, so neither revision numbers nor UI-only state enter the key.
  const key = JSON.stringify([target, scene.canvasWidth, scene.canvasHeight, scale, result],
    (name, v) => name === 'adjustment' ? adjustmentKey(v) : v)
  return { key, nodes: result, scale }
}

// Stratify the full document, independent of camera position. For big photos
// take one 256px patch per stratum, aligned inside a 512px tile where possible.
// 8192² × 20 visits 9 × 20 ordinary source tiles rather than 256 × 20.
// Retain dense sampling for small documents and narrow panoramas' short side.
function* histogramRegions(scene: CompositorScene): Generator<IntRect> {
  const { canvasWidth, canvasHeight } = scene
  const dense = Math.max(canvasWidth, canvasHeight) <= 2048
  const spans = (size: number) => {
    if (dense) return size <= 1024 ? [[0, size]] : [[0, 1024], [1024, size - 1024]]
    const count = Math.min(3, Math.ceil(size / 512))
    const length = Math.min(size, 256)
    return Array.from({ length: count }, (_, i) => {
      const cell = Math.floor((i + 0.5) * Math.ceil(size / 512) / count)
      const start = Math.min(size - length, cell * 512 + 128)
      return [start, length]
    })
  }
  for (const [y, height] of spans(canvasHeight)) {
    for (const [x, width] of spans(canvasWidth)) yield { x, y, width, height }
  }
}

type HistogramRequest = {
  key: string
  controller: AbortController
  promise: Promise<AdjustmentHistogram | null>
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
  const include = ({ layer, children, clipStack }: LayerTreeNode) => {
    if (!layer.visible || !layer.opacity) return
    if (layer.mask?.enabled && !layer.mask.manifest_root_id &&
        layer.mask.density === 1 && layer.mask.default_fill === 'black') return
    if (layer.manifest_root_id) extent = unionRect(extent, layerWorldRect(layer))!
    // A clip cannot reveal anything beyond the rect of its own base.
    if (clipStack) include(children[0]!)
    else children.forEach(include)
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
  private clarityPipeline: GPUComputePipeline | null = null
  private coveragePipeline: GPUComputePipeline | null = null
  private fillPipeline: GPUComputePipeline | null = null
  private resamplePipeline: GPUComputePipeline | null = null
  private downsamplePipeline: GPUComputePipeline | null = null
  private presentPipeline: GPURenderPipeline | null = null
  private linearSampler: GPUSampler | null = null
  private nearestSampler: GPUSampler | null = null
  private transparent1x1: GPUTexture | null = null
  private white1x1: GPUTexture | null = null
  private readonly adjustmentTables = new Map<string, { operation: number; texture: GPUTexture }>()
  private identityLut: GPUTexture | null = null
  private presentUniformBuf: GPUBuffer | null = null

  private previewTexture: GPUTexture | null = null
  private previewDims = { width: 0, height: 0 }

  // Resident source tile textures keyed by `${tileID}:m${mip}` (also local dirty pixels in memory).
  private readonly tileTextures = new Map<string, TileTextureRecord>()
  private readonly localTilePixels = new Map<string, { pixels: Uint8Array; width: number; height: number; format: 'rgba8' | 'r8' }>()
  private readonly inFlightTiles = new Map<string, { docRect: IntRect }>()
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
  private brushFrame: number | null = null
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  private needsRecomposite = false
  private sceneDirtyOtherMips = false
  private fullRecompositeRequired = true
  private pendingDirtyDocRect: IntRect | null = null
  private pendingTileDirtyRect: IntRect | null = null
  private cameraMovedSinceLastFrame = false
  private readonly streamStats = { cleanHits: 0, downloads: 0, uploadCpuMs: 0 }

  viewportStreamStats() {
    return { ...this.streamStats }
  }
  private disposed = false
  private viewportDetached = false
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

  // Temporary faces never change the layer or manifest used for strict reads.
  private readonly brushPreviews = new Map<string, BrushPreview>()
  // Identity, not position. New cells with the same coordinates may hold
  // different pixels. Weak keys let history eviction reclaim the CPU blocks.
  private readonly brushPixels = new WeakMap<Uint8Array, string>()
  private readonly brushHandoffs = new Map<string, { epoch: number; release: (presented: boolean) => void }>()
  private brushBackdropAttempt = -1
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
    this.coveragePipeline = pipes.coverage
    this.resamplePipeline = pipes.resample
    this.downsamplePipeline = pipes.downsample
    this.presentPipeline = pipes.present
    this.linearSampler = pipes.linearSampler
    this.nearestSampler = pipes.nearestSampler

    this.transparent1x1 = this.createSolidTexture(device, new Uint8Array([0, 0, 0, 0]), 'rgba8unorm')
    this.white1x1 = this.createSolidTexture(device, new Uint8Array([255, 255, 255, 255]), 'rgba8unorm')

    // Default binding 5 for ordinary layers without an adjustment table.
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
    format: 'rgba8unorm' | 'rgba16float' = 'rgba8unorm',
  ): TrackedScratchTexture {
    const key = `scratch:${this.scratchSeq++}:${label}`
    const bytes = width * height * (format === 'rgba16float' ? 8 : 4)
    const tex = device.createTexture({
      label,
      size: [width, height],
      format,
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
    this.cancelAdjustmentHistogram()
    this.histogramPipeline = undefined
    this.inCommandEncoding = false
    this.flushPendingDestroy()
    for (const entry of this.brushHandoffs.values()) entry.release(false)
    this.brushHandoffs.clear()
    this.tracker.clear()
    this.brushPreviews.clear()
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
    this.coveragePipeline = null
    this.clarityPipeline = null
    this.fillPipeline = null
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
  private readonly thumbnailTiles = new ThumbnailTiles()
  private thumbnailQueue: Promise<void> = Promise.resolve()
  private postponeThumbnailUntil = 0
  private readonly thumbnailRequests = new Set<ReadonlySet<string>>()

  // Let the normal viewport pipeline populate the small cache first. At most
  // one missing tile per editor may occupy a worker for panel-only reads.
  readonly readThumbnail: ThumbnailReader = async (id, signal, wanted = new Set([id])) => {
    signal.throwIfAborted()
    const cached = this.thumbnailTiles.get(id)
    if (cached) return cached
    this.thumbnailRequests.add(wanted)
    try {
      return await this.loadThumbnail(id, signal)
    } finally {
      this.thumbnailRequests.delete(wanted)
    }
  }

  private async loadThumbnail(id: string, signal: AbortSignal) {
    // Wait outside the serial queue: a hidden layer must not block another
    // row that can already be drawn from the viewport's decoded tiles.
    const deadline = performance.now() + 1000
    while (this.loadingVisibleTiles() && !this.disposed && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 40))
      signal.throwIfAborted()
      const hit = this.thumbnailTiles.get(id)
      if (hit) return hit
    }
    const job = this.thumbnailQueue.then(async () => {
      // A small dock can expose previously hidden rows when switching to
      // Curves. A cache miss there must not start a full cold thumbnail scan
      // during a drag. Time-based expiry also handles lost capture / Escape.
      while (!signal.aborted && !this.disposed && !this.thumbnailTiles.get(id)) {
        const delay = this.postponeThumbnailUntil - performance.now()
        if (delay <= 0) break
        await new Promise(resolve => setTimeout(resolve, delay))
      }
      signal.throwIfAborted()
      if (this.disposed) throw new Error('图像会话已关闭')
      const hit = this.thumbnailTiles.get(id)
      if (hit) return hit
      const tile = await this.readTile(id, signal, true)
      return this.thumbnailTiles.capture(id, tile)
    })
    this.thumbnailQueue = job.then(() => {}, () => {})
    return job
  }

  releaseInactiveImports(live: ReadonlySet<string>, candidates: Iterable<string> = this.imported.keys()): void {
    for (const id of candidates) if (!live.has(id)) this.imported.delete(id)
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

  // Borrow only until the caller submits a copy in this turn. Acquiring
  // scratch memory can evict the tile, so look it up after reservation.
  brushSource(tileID: string) {
    if (this.imported.get(tileID)?.block.pixels || this.localTilePixels.has(tileID)) return
    const max = this.gpu.effectiveBudget?.maxPyramidMip ?? 3
    for (let mip = 0; mip <= max; mip++) {
      const key = tileID + ':m' + mip
      const tile = this.tileTextures.get(key)
      if (tile) {
        this.tracker.touch(key)
        return tile
      }
    }
  }

  // One speculative local read per pen. Never issue a ticket or download
  // for an untouched cell. Exact reads and final writes have priority.
  async warmBrushSource(tileID: string, signal: AbortSignal) {
    if (this.disposed || signal.aborted || this.imported.has(tileID) ||
        this.localTilePixels.has(tileID) || this.tileTextures.has(tileID + ':m0') ||
        tileID.startsWith('local-')) return
    return this.pool.fetchAndDecodeTile(null, {
      cleanCache: { accountID: this.accountID, tileID }, priority: 1, signal,
    }).catch(() => undefined)
  }

  /** Unblended, editable bytes. Never lend the caller a writable view of the undo cache. */
  readRawTile(tileID: string, signal?: AbortSignal) {
    return this.readTile(tileID, signal, false)
  }

  private async readTile(tileID: string, signal: AbortSignal | undefined, thumbnail: boolean): Promise<{
    pixels: Uint8Array; width: number; height: number; format: 'rgba8' | 'r8'
  }> {
    const check = () => {
      signal?.throwIfAborted()
      if (this.disposed) throw new Error('图像会话已关闭')
    }
    check()
    const imported = this.imported.get(tileID)
    if (imported) {
      const pixels = await readBlock(imported.block)
      check()
      return { pixels: thumbnail ? pixels : pixels.slice(), width: imported.width, height: imported.height, format: imported.format ?? 'rgba8' }
    }
    const local = this.localTilePixels.get(tileID)
    if (local) return thumbnail ? local : { ...local, pixels: local.pixels.slice() }
    if (tileID.startsWith('local-')) throw new Error('本地像素暂不可用')
    const read = (url: string | null) => this.pool.fetchAndDecodeTile(url, {
      cleanCache: { accountID: this.accountID, tileID },
      // A visible row gets a single slot behind direct edits (distance zero).
      // Prefetch and repeated viewport loads cannot indefinitely block it.
      priority: 0,
      distanceSq: thumbnail ? 1 : 0,
      downsampleMip: thumbnail ? 3 : undefined,
    })
    // The worker checks OPFS before the network. A hot edit should not need
    // a request for every tile just to find out that all its pixels are local.
    const offline = globalThis.navigator?.onLine === false
    const cached = this.tileTicketCache.get(tileID)
    const { pixels, width, height, format } = await read(offline ? null : cached ?? null).catch(async (err) => {
      check()
      if (offline || err instanceof StaleEpochError) throw err
      this.tileTicketCache.delete(tileID)
      // Full-canvas fills scan the manifest in order. Batch ticket issuance
      // on a cold miss, but never pre-fetch pixel bytes outside the edit.
      const ids = new Set([tileID])
      if (this.scene) {
        for (const manifest of this.scene.manifests.values()) {
          const start = manifest.tiles.findIndex((tile) => tile.tile_id === tileID)
          if (start < 0) continue
          for (const tile of manifest.tiles.slice(start + 1, start + 64)) {
            const id = tile.tile_id
            if (!id.startsWith('local-') && !this.imported.has(id) && !this.tileTicketCache.has(id)) ids.add(id)
          }
          break
        }
      }
      const tickets = await this.resolveTickets([...ids])
      check()
      for (const [id, url] of tickets) this.tileTicketCache.set(id, url)
      const url = tickets.get(tileID)
      if (!url) throw new Error(`无法获取分块读票据：${tileID}`)
      return read(url)
    })
    check()
    return { pixels, width, height, format }
  }

  /** Preview and commit both call this kernel. Inputs remain owned by the caller. */
  colorTile(args: TileColoring): Promise<Uint8Array> {
    return this.queueReadback(async () => {
      const device = this.gpu.device
      if (!device || this.disposed) throw new Error('WebGPU 填色管线未就绪')
      const { width, height, pixels, coverage, mask } = args
      if (![width, height, args.x, args.y].every(Number.isSafeInteger) || width < 1 || height < 1 ||
          width > TILE_EDGE_DEFAULT || height > TILE_EDGE_DEFAULT || coverage.length !== width * height ||
          pixels.length !== coverage.length * (mask ? 1 : 4)) throw new Error('填色分块尺寸无效')
      const params = fillParameters(args)
      if (!this.fillPipeline) {
        const pipeline = await device.createComputePipelineAsync({
          label: 'image-fill-pipeline',
          layout: 'auto',
          compute: { module: device.createShaderModule({ label: 'image-fill', code: fillWgsl }), entryPoint: 'main' },
        })
        if (this.disposed || device !== this.gpu.device) throw new Error('填色期间图形设备已重置')
        this.fillPipeline = pipeline
      }
      const keys: string[] = []
      const allocate = (label: string, size: number, usage: GPUBufferUsageFlags) => {
        const item = this.allocateTrackedBuffer(device, 'fill-' + label, size, usage)
        keys.push(item.key)
        return item.buffer
      }
      const upload = (label: string, bytes: Uint8Array) => {
        const length = (bytes.byteLength + 3) & ~3
        const input = allocate(label, length, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
        if (length === bytes.byteLength) {
          device.queue.writeBuffer(input, 0, bytes.buffer, bytes.byteOffset, length)
        } else {
          const padded = new Uint8Array(length)
          padded.set(bytes)
          device.queue.writeBuffer(input, 0, padded)
        }
        return input
      }
      // Invalid compute commands may otherwise map as all-zero pixels.
      // Pop synchronously before any other editor operation can use the device.
      device.pushErrorScope('validation')
      let scoped = true
      try {
        const size = (pixels.length + 3) & ~3
        const output = allocate('output', size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
        const staging = allocate('readback', size, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ)
        const buffers = [upload('pixels', pixels), upload('coverage', coverage), output, upload('params', params)]
        const bind = device.createBindGroup({
          layout: this.fillPipeline.getBindGroupLayout(0),
          entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
        })
        const encoder = device.createCommandEncoder({ label: 'color-tile' })
        const pass = encoder.beginComputePass()
        pass.setPipeline(this.fillPipeline)
        pass.setBindGroup(0, bind)
        pass.dispatchWorkgroups(Math.ceil(size / (4 * 128)))
        pass.end()
        encoder.copyBufferToBuffer(output, 0, staging, 0, size)
        device.queue.submit([encoder.finish()])
        const validation = device.popErrorScope()
        scoped = false
        const [error] = await Promise.all([validation, staging.mapAsync(GPUMapMode.READ)])
        if (error) throw new Error('填色计算失败：' + error.message)
        if (this.disposed || device !== this.gpu.device) throw new Error('填色期间图形设备已重置')
        const result = new Uint8Array(staging.getMappedRange(), 0, pixels.length).slice()
        staging.unmap()
        return result
      } finally {
        if (scoped) void device.popErrorScope()
        for (const key of keys) this.tracker.release(key)
      }
    })
  }

  getGpuDevice(): GPUDevice | null {
    return this.gpu.device
  }

  resetPeakPoolBytes(): void {
    this.tracker.resetPeak()
  }

  reserveBrushMemory(bytes: number): () => void {
    const key = `brush:${this.scratchSeq++}`
    // The stroke owns its textures. Charge their bytes until it releases them.
    if (this.disposed || bytes < 0 ||
        !this.tracker.allocate({ key, category: 'scratch', bytes, pinned: true, dispose: () => {} })) {
      throw new Error('笔迹缓存已满，请稍候或减小画笔直径')
    }
    return () => this.tracker.release(key)
  }

  private dirtyBrushArea(layerID: string, mask: boolean, dirty: IntRect) {
    const layer = this.scene?.layers.find(l => l.id === layerID)
    const maxMip = this.gpu.effectiveBudget?.maxPyramidMip ?? 3
    const padding = (mask ? Math.ceil(3 * (layer?.mask?.feather ?? 0)) : 0) + (1 << maxMip)
    this.invalidateMipRects(computeCrossMipDirtyRects(null, dirty, maxMip, padding), layerID !== this.activeLayerID)
    this.pendingDirtyDocRect = unionRect(this.pendingDirtyDocRect, expandRect(dirty, padding))
    this.sceneDirtyOtherMips = true
    this.needsRecomposite = true
    this.scheduleRender()
  }

  private expireBrushMips(id: string) {
    for (let m = 1; m <= (this.gpu.effectiveBudget?.maxPyramidMip ?? 3); m++) {
      this.tracker.release(`${id}:m${m}`)
    }
  }

  updateBrushPreview(
    key: string, layerID: string, mask: boolean, tiles: readonly BrushPreviewTile[], dirty: IntRect,
  ) {
    if (this.disposed) return
    const frame = this.brushPreviews.get(key) ?? { layerID, mask, tiles: new Map<string, BrushPreviewTile>(), dirty: null }
    if (!this.brushPreviews.has(key)) {
      this.brushPreviews.set(key, frame)
      this.brushBackdropAttempt = -1
    }
    for (const tile of tiles) {
      const { texture, x, y } = tile
      const id = `stroke/${key}/${x}/${y}`
      if (frame.tiles.has(id)) this.expireBrushMips(id)
      frame.tiles.set(id, tile)
      // Borrow the stroke's texture. Its owner accounts for the allocation.
      this.tileTextures.set(id + ':m0', { texture, width: texture.width, height: texture.height, mip: 0, bytes: 0 })
    }
    frame.dirty = unionRect(frame.dirty, dirty)
    this.dirtyBrushArea(layerID, mask, dirty)
  }

  rememberBrushPixels(key: string, x: number, y: number, pixels: Uint8Array) {
    const id = `stroke/${key}/${x}/${y}`
    if (this.brushPreviews.get(key)?.tiles.has(id)) this.brushPixels.set(pixels, id)
  }

  // The local queue can settle before React has bound the new manifest.
  // Keep the immutable preview alive through the first matching submission.
  handoffBrushPreview(key: string, epoch: number, release: (presented: boolean) => void) {
    if (this.disposed || !this.brushPreviews.has(key)) return release(false)
    this.brushHandoffs.set(key, { epoch, release })
    this.scheduleRender()
  }

  private retireBrushPreviews(epoch: number, presented: boolean) {
    for (const [key, job] of this.brushHandoffs) {
      if (job.epoch > epoch || (job.epoch === epoch && !presented)) continue
      this.brushHandoffs.delete(key)
      job.release(presented && job.epoch === epoch)
    }
  }

  clearBrushPreview(key: string) {
    const frame = this.brushPreviews.get(key)
    if (!frame) return
    this.brushPreviews.delete(key)
    for (const id of frame.tiles.keys()) {
      this.expireBrushMips(id)
      this.tileTextures.delete(id + ':m0')
    }
    if (frame.dirty) this.dirtyBrushArea(frame.layerID, frame.mask, frame.dirty)
  }

  private applyBrushPreview(
    device: GPUDevice, encoder: GPUCommandEncoder, layerID: string, mask: boolean, area: IntRect,
    scale: number, patch: TrackedScratchTexture | null, allocate: () => TrackedScratchTexture,
  ) {
    // Splice the straight, unblended face before feather, clip and blend passes.
    // An empty layer and an all-default mask have no underlying texture yet.
    // Arrival of the first tile is not necessarily in pen order.
    const ordered = this.brushPreviews.size <= 1 ? this.brushPreviews.values()
      : [...this.brushPreviews].sort(([a], [b]) => Number(a) - Number(b)).map(([, frame]) => frame)
    for (const frame of ordered) {
      if (frame.layerID !== layerID || frame.mask !== mask || !intersectRect(area, frame.dirty!)) continue
      for (const [id, tile] of frame.tiles) {
        const { texture, x, y } = tile
        const clip = intersectRect(area, { x, y, width: texture.width, height: texture.height })
        if (!clip) continue
        const src = this.ensureTileMip(device, encoder, id, Math.log2(scale))
        if (!src || src.mip !== Math.log2(scale)) continue
        if (!patch) {
          patch = allocate()
          this.clearTextureOnGpu(encoder, patch.texture)
        }
        const sx = Math.floor((clip.x - x) / scale), sy = Math.floor((clip.y - y) / scale)
        const dx = Math.floor((clip.x - area.x) / scale), dy = Math.floor((clip.y - area.y) / scale)
        const w = Math.min(Math.ceil(clip.width / scale), patch.texture.width - dx, src.width - sx)
        const h = Math.min(Math.ceil(clip.height / scale), patch.texture.height - dy, src.height - sy)
        if (w > 0 && h > 0) encoder.copyTextureToTexture(
          { texture: src.texture, origin: [sx, sy] },
          { texture: patch.texture, origin: [dx, dy] }, [w, h])
      }
    }
    return patch
  }

  setActiveLayer(layerID: string | null): void {
    if (this.activeLayerID === layerID) return
    this.activeLayerID = layerID
    // The compact backdrop may be the only resident copy of some layers.
    // Replenish the changed working set before the next pointerdown.
    if (this.belowCache.get('below:0')?.prefix) this.scheduleRender()
    this.tracker.evictCategory('belowCache')
    this.belowCache.clear()
  }

  onCameraChange?: () => void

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
    this.onCameraChange?.()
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

  loadingVisibleTiles(): boolean {
    return this.inFlightVisibleTiles.size !== 0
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
    // Undo or a newer edit can supersede an entire frame before it presents.
    this.retireBrushPreviews(next.revisionEpoch, false)
    let thumbnailCells = 0
    for (const layer of next.layers) {
      if (layer.manifest_root_id) thumbnailCells += next.manifests.get(layer.manifest_root_id)?.tiles.length ?? 0
      const mask = layer.mask?.manifest_root_id
      if (mask) thumbnailCells += (next.manifests.get(mask)?.tiles.length ?? 0) / 4
    }
    this.thumbnailTiles.sizeForScene(thumbnailCells)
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
          old.kind !== l.kind ||
          old.previewSharpeningMask !== l.previewSharpeningMask ||
          (old.adjustment !== l.adjustment && adjustmentKey(old.adjustment) !== adjustmentKey(l.adjustment)) ||
          old.visible !== l.visible ||
          old.clipped !== l.clipped ||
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
          old.mask?.feather !== l.mask?.feather ||
          old.mask?.default_fill !== l.mask?.default_fill

        if (changed) {
          anyDirty = true
          // A new base (or removal of one) can expose clipped pixels outside
          // the old bounds. Never splice a cached result through a clip stack.
          const regroup = old?.clipped !== l.clipped ||
            (l.clipped && (old?.visible !== l.visible || !!old?.opacity !== !!l.opacity)) ||
            ((!old || old.order !== l.order || old.parent_id !== l.parent_id) &&
              next.layers.some((layer) => layer.clipped))
          if (regroup) this.fullRecompositeRequired = true
          if (regroup || !old || old.order !== l.order || old.parent_id !== l.parent_id || belowIDs.has(l.id) || l.kind === 'group') {
            dirtyBelow = true
          }
          const pad = Math.max(old ? maskHalo(old, 1) : 0, maskHalo(l, 1))
          // A single pen changes a face, not the entire layer. If React
          // skipped a version or the layer geometry changed, stay conservative.
          let patch: IntRect | null = null
          if (old && !regroup && prev.revisionEpoch + 1 === next.revisionEpoch &&
              oldRect && curRect && rectsEqual(oldRect, curRect) && !old.deferred && !l.deferred &&
              old.mask?.feather === l.mask?.feather && old.mask?.density === l.mask?.density) {
            for (const [key, job] of this.brushHandoffs) {
              const face = this.brushPreviews.get(key)
              if (job.epoch === next.revisionEpoch && face?.layerID === l.id)
                patch = face.dirty
            }
          }
          const bounds = patch ?? unionRect(oldRect, curRect)
          const layerUnion = bounds && expandRect(bounds, pad + (patch ? 1 << maxMip : 0))
          if (layerUnion) {
            dirtyDocUnion = unionRect(dirtyDocUnion, layerUnion)
          } else {
            this.fullRecompositeRequired = true
          }
          const mipRects = computeCrossMipDirtyRects(patch ?? oldRect, patch ?? curRect, maxMip, pad + 1)
          this.invalidateMipRects(mipRects, dirtyBelow)
        }
      }
      for (const [oldID, oldRect] of this.prevLayerRects.entries()) {
        if (!nextByID.has(oldID)) {
          if (prev.layers.some((layer) => layer.clipped)) this.fullRecompositeRequired = true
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

  /** During a warm remount the device, session and canvas are all ready.
   * Submit before the next paint instead of waiting an extra animation frame.
   * No tile, queue or device completion is awaited here. */
  presentInitialScene(): void {
    if (!this.scene || this.coldFirstVisibleMs !== null || !this.canvas.clientWidth || !this.canvas.clientHeight) {
      this.scheduleRender()
      return
    }
    if (this.rafID !== null) cancelAnimationFrame(this.rafID)
    this.rafID = null
    this.beforePresent?.()
    this.renderFrame()
  }

  // Run queued stylus samples immediately before encoding the next viewport
  // pass. A second rAF would add an avoidable frame of input latency.
  beforePresent: (() => void) | null = null

  // A pointer sample often arrives at the start of a display opportunity.
  // Submit that first batch now. Waiting for another rAF adds an entire
  // display interval. Further samples share a single scheduled pass.
  scheduleBrushRender(): void {
    if (this.disposed) return
    if (this.scene && this.adjustmentActive(this.scene)) this.postponeThumbnailUntil = performance.now() + 120
    if (!this.beforePresent) return
    if (this.brushFrame !== null) return this.scheduleRender()
    this.brushFrame = requestAnimationFrame(() => { this.brushFrame = null })
    queueMicrotask(() => {
      if (this.disposed || !this.beforePresent) return
      this.beforePresent()
      if (!this.needsRecomposite) return
      if (this.rafID !== null) cancelAnimationFrame(this.rafID)
      this.rafID = null
      this.renderFrame()
    })
  }

  scheduleRender(): void {
    if (this.disposed || this.viewportDetached || this.rafID !== null) return
    this.rafID = requestAnimationFrame(() => {
      this.beforePresent?.()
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
    if (this.disposed || this.viewportDetached || this.closeAfterSampling || !this.gpu.device || !this.ctx || !this.presentPipeline) return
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
    const visible = this.visibleDocRect(cssW, cssH)
    // Include the filter footprint in cache coverage, streaming priority,
    // compact backdrops and HD readiness, even during pan or brush input.
    const support = scene ? adjustmentHalo(scene, 1 << mip) << mip : 0
    const visRect = scene && support
      ? intersectRect(expandRect(visible, support), viewportBounds(scene)) ?? visible : visible

    if (scene && scene.layers.length > 0) {
      const cameraMoving = this.cameraMovedSinceLastFrame
      this.cameraMovedSinceLastFrame = false
      const rectContains = (outer: IntRect, inner: IntRect) =>
        inner.x >= outer.x &&
        inner.y >= outer.y &&
        inner.x + inner.width <= outer.x + outer.width &&
        inner.y + inner.height <= outer.y + outer.height
      const rectCovers = (region: IntRect) => rectContains(region, visRect)
      if (!cameraMoving && this.pendingTileDirtyRect !== null) {
        for (const [key, entry] of this.belowCache) {
          // A streamed prefix is already complete. Later arrivals supply
          // the remaining layers. Actual edits invalidate it in setScene.
          if (!entry.prefix) this.tracker.release(key)
        }
        this.pendingDirtyDocRect = unionRect(this.pendingDirtyDocRect, this.pendingTileDirtyRect)
        this.pendingTileDirtyRect = null
        this.needsRecomposite = true
      }
      const compact = this.compactViewport(scene, visRect, mip)
      if (compact && !cameraMoving) this.advanceBackdrop(device, scene, visRect)
      // Building the prefix may have recycled the previous viewport texture.
      const cached = this.viewportPyramid.get(mip)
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
      // Recheck at the next display opportunity. A continuing gesture updates
      // the camera first and still skips intermediate mips. Once it stops,
      // start missing HD reads without a 32 ms debounce plus a further frame.
      if (deferredMotionStream && (!residentBeforeEnqueue || motionFallback)) this.scheduleRender()
      const missingCount = deferredMotionStream
        ? (residentBeforeEnqueue ? 0 : 1)
        : this.enqueueMissingVisibleTiles(scene, visRect, compact ? 0 : budget?.prefetchRings ?? 1, compact)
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
        this.settleTimer = null
      } else if (
        this.needsRecomposite &&
        !this.fullRecompositeRequired &&
        this.pendingDirtyDocRect !== null &&
        cached !== undefined &&
        (!compact || rectsEqual(cached.region, visRect)) &&
        rectCovers(cached.region)
      ) {
        // Local scissor / dirty sub-rect update into existing viewport pyramid texture!
        const updated = this.recompositeViewportDirtySubRect(
          device, scene, cached, mip, this.pendingDirtyDocRect, residentBeforeEnqueue,
        )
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
        if (this.rafID === null && this.inFlightVisibleTiles.size === 0 && this.settleTimer === null) {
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
    if (scene && this.brushHandoffs.size && this.previewMode !== 'coarse-preview')
      this.retireBrushPreviews(scene.revisionEpoch, true)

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

  private maskPreview(layer: CompositorLayer) {
    const preview = this.transformPreview
    // Saved masks are already aligned to the display, never apply the image's
    // deferred source sampling a second time.
    return preview?.layerID === layer.id ? preview.maskTransform ?? preview.transform : undefined
  }

  private previewWindow(layer: CompositorLayer, manifest: CompositorManifest, rect: IntRect, mask = false) {
    const t = mask ? this.maskPreview(layer) : this.layerPreview(layer)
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

  // First probe the worker's account-scoped cache. The first miss starts
  // one shared ticket request for the window, never one request per tile.
  private batchReader(ids: readonly string[], signal?: AbortSignal) {
    let pending: Promise<Map<string, string>> | undefined
    return async (tileID: string, options: Parameters<TileWorkerPool['fetchAndDecodeTile']>[1]) => {
      const offline = globalThis.navigator?.onLine === false
      const cached = offline ? null : this.tileTicketCache.get(tileID) ?? null
      const load = (url: string | null) => this.pool.fetchAndDecodeTile(url, {
        ...options, signal, cleanCache: { accountID: this.accountID, tileID },
      })
      try {
        return await load(cached)
      } catch (err) {
        signal?.throwIfAborted()
        if (offline || this.disposed || err instanceof StaleEpochError) throw err
        if (cached) {
          this.tileTicketCache.delete(tileID)
          if (!ids.includes(tileID)) throw err
        }
        pending ??= this.resolveTickets(ids, signal).then((tickets) => {
          for (const [id, url] of tickets) this.tileTicketCache.set(id, url)
          return tickets
        })
        const url = (await pending).get(tileID)
        signal?.throwIfAborted()
        if (this.disposed) throw new StaleEpochError()
        if (!url) throw new Error(`无法获取分块读票据：${tileID}`)
        return load(url)
      }
    }
  }

  private enqueueMissingVisibleTiles(
    scene: CompositorScene,
    visRect: IntRect,
    prefetchRings: number,
    compact: boolean,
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
      : targetMip >= 2 || this.adjustmentActive(scene) ? 0
        : Math.min(PAN_MARGIN << targetMip, prefetchRings * TILE_EDGE_DEFAULT)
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
    const queued = new Map<string, TileNeed>()
    let alreadyInFlightVisible = 0
    const inspectManifest = (
      manifestRootID: string | undefined,
      offsetX: number,
      offsetY: number,
      layer: CompositorLayer,
      mask = false,
    ) => {
      if (!manifestRootID) return
      const manifest = scene.manifests.get(manifestRootID)
      if (!manifest) return
      const slotMap = getManifestSlotMap(manifest)
      const support = mask ? maskRegion(layer, expanded, 1 << targetMip) : expanded
      const visible = mask ? maskRegion(layer, visRect, 1 << targetMip) : visRect
      const preview = this.previewWindow(layer, manifest, support, mask)
      if (preview && !preview.rect) return
      const uploadMip = preview?.mip ?? targetMip
      const coords = tileCoordsInRect(preview?.rect ?? support, offsetX, offsetY, manifest.bounds, manifest.tile_edge)
      for (const c of coords) {
        const tileID = slotMap.get(`${c.tx},${c.ty}`)
        if (!tileID) continue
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
        // A transformed tile is in source coordinates. Its entire projected
        // viewport is conservative. Other masks need just their filter halo.
        const tile = preview ? expanded : { x: c.docX, y: c.docY, width: c.tileWidth, height: c.tileHeight }
        const inView = !!preview || intersectRect(visible, tile) !== null
        const flightKey = mipKey
        const prior = queued.get(flightKey)
        const flight = prior ?? this.inFlightTiles.get(flightKey)
        const docRect = tileArrivalRect(tile, mask && !preview ? layer.mask!.feather : 0,
          1 << targetMip, flight?.docRect)
        if (flight) {
          // Scrolling may reveal another use of a block already in flight.
          flight.docRect = docRect
          if (inView) {
            if (prior) prior.priority = 0
            else {
              this.inFlightVisibleTiles.add(flightKey)
              alreadyInFlightVisible += 1
            }
          }
          continue
        }
        const imported = this.imported.get(tileID)
        if (!imported && this.missingOffline.has(tileID) && globalThis.navigator?.onLine === false) {
          if (inView) alreadyInFlightVisible++
          continue
        }
        if (imported?.block.pixels) {
          this.uploadTileTexture(tileID, imported.block.pixels, imported.width, imported.height, imported.format ?? 'rgba8', false, uploadMip)
          continue
        }
        const local = this.localTilePixels.get(tileID)
        if (local) {
          this.uploadTileTexture(tileID, local.pixels, local.width, local.height, local.format, false, uploadMip)
          continue
        }
        const dx = c.docX + c.tileWidth / 2 - centerX
        const dy = c.docY + c.tileHeight / 2 - centerY
        const request: TileNeed = {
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
          docRect,
        }
        queued.set(flightKey, request)
        needed.push(request)
      }
    }

    const visibleLayers = collectVisibleLayersFromNodes(this.viewportNodes(scene, visRect, targetMip))
    for (const l of visibleLayers) {
      if (l.kind === 'pixel') inspectManifest(l.manifest_root_id, l.offset_x, l.offset_y, l)
      if (l.mask?.enabled && l.mask.density > 0 && l.mask.manifest_root_id) {
        inspectManifest(l.mask.manifest_root_id, l.offset_x, l.offset_y, l, true)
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
    // On constrained devices, finish the lower layers first so their
    // individual tiles can be released before the top of the stack arrives.
    if (!compact) eligible.sort((a, b) => a.priority - b.priority || a.distanceSq - b.distanceSq)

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

    const uncached = toDispatch.map((n) => n.tileID)
      .filter((id) => !this.tileTicketCache.has(id) && !id.startsWith('local-') && !this.imported.has(id))
    for (const item of toDispatch) {
      const fk = `${item.tileID}:m${item.uploadMip}`
      this.inFlightTiles.set(fk, item)
      if (item.priority === 0) this.inFlightVisibleTiles.add(fk)
    }

    const boundDeviceEpoch = this.gpu.deviceEpoch
    const boundRevEpoch = scene.revisionEpoch
    const offline = globalThis.navigator?.onLine === false
    const read = this.batchReader(uncached)
    for (const item of toDispatch) {
      const fk = `${item.tileID}:m${item.uploadMip}`
      const imported = this.imported.get(item.tileID)
      if (!imported && item.tileID.startsWith('local-')) {
        this.inFlightTiles.delete(fk)
        this.inFlightVisibleTiles.delete(fk)
        continue
      }
      const loaded = imported
        ? readBlock(imported.block).then((pixels) => ({ pixels, width: imported.width,
          height: imported.height, format: imported.format ?? 'rgba8' as const }))
        : read(item.tileID, {
          expectedWidth: item.width,
          expectedHeight: item.height,
          expectedFormat: item.format,
          downsampleMip: item.uploadMip,
          priority: item.priority,
          distanceSq: item.distanceSq,
          epoch: {
            deviceEpoch: boundDeviceEpoch,
            revisionEpoch: boundRevEpoch,
            manifestRootID: item.manifestRootID,
          },
        })
      void loaded
        .then((decoded) => {
          if (this.inFlightTiles.get(fk) !== item) return
          this.inFlightTiles.delete(fk)
          const wasVisible = this.inFlightVisibleTiles.delete(fk)
          if (
            this.disposed ||
            this.gpu.deviceEpoch !== boundDeviceEpoch ||
            this.scene?.revisionEpoch !== boundRevEpoch
          ) {
            return
          }
          if ('fromCleanCache' in decoded) {
            if (decoded.fromCleanCache) this.streamStats.cleanHits++
            else this.streamStats.downloads++
          }
          const uploadStart = performance.now()
          this.uploadTileTexture(
            item.tileID,
            decoded.pixels,
            decoded.width,
            decoded.height,
            decoded.format,
            false,
            item.uploadMip,
            !imported && item.uploadMip > 0,
          )
          this.streamStats.uploadCpuMs += performance.now() - uploadStart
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
          if (this.inFlightTiles.get(fk) !== item) return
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
    return totalVisibleMissing
  }

  // Reuse a confirmed stroke's exact viewport level, then use its local
  // equivalent again on ACK. No synchronous CPU reduction of every new block.
  private copyBrushTexture(tileID: string, pixels: Uint8Array, width: number, height: number, mip: number) {
    const from = this.brushPixels.get(pixels)
    const device = this.gpu.device
    if (!from || from === tileID || !device || this.inCommandEncoding) return false
    const scale = 1 << mip
    if (!this.tileTextures.has(from + ':m0') && !this.tileTextures.has(from + ':m' + mip)) return false
    this.inCommandEncoding = true
    try {
      const encoder = device.createCommandEncoder({ label: 'brush-promote' })
      const src = this.ensureTileMip(device, encoder, from, mip)
      if (!src || src.mip !== mip || src.width !== Math.ceil(width / scale) || src.height !== Math.ceil(height / scale)) {
        device.queue.submit([encoder.finish()])
        return false
      }
      const tex = this.allocateTileTexture(device, tileID, src.width, src.height, mip, false)
      if (tex) encoder.copyTextureToTexture({ texture: src.texture }, { texture: tex }, [src.width, src.height])
      device.queue.submit([encoder.finish()])
      if (!tex) return false
      this.brushPixels.set(pixels, tileID)
      return true
    } finally {
      this.inCommandEncoding = false
      this.flushPendingDestroy()
    }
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

    // A single miss in the Layers panel must not sample every layer en
    // route to the GPU. Completed/cancelled previews leave no subscription.
    for (const wanted of this.thumbnailRequests) {
      if (!wanted.has(tileID)) continue
      this.thumbnailTiles.capture(tileID, { pixels, width, height, format })
      break
    }

    if (!alreadyDownsampled && !pinned && this.copyBrushTexture(tileID, pixels, width, height, targetMip)) return true

    // Worker results already have the requested dimensions. Local import
    // blocks are full-size. Keep R8 compact until the last possible moment.
    if (targetMip > 0 && !alreadyDownsampled) {
      const downsample = format === 'r8' ? downsampleR8ToMip : downsampleRgbaToMip
      const ds = downsample(pixels, width, height, targetMip)
      pixels = ds.pixels
      width = ds.width
      height = ds.height
      // Publication replaces provisional names with immutable server IDs.
      // Seed the same fitted view even when the server decoded the source
      // directly and no downloadable LTI1 tile passed through this browser.
      if (targetMip >= 2 && this.imported.has(tileID) && !tileID.startsWith('local-')) {
        this.pool.cacheViewportMip({ accountID: this.accountID, tileID, mip: targetMip },
          pixels, width, height, format)
      }
    }
    const tex = this.allocateTileTexture(device, tileID, width, height, targetMip, pinned)
    if (!tex) return false
    let rgba = pixels
    if (format === 'r8') {
      rgba = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) {
        const v = pixels[i]!
        rgba[i * 4] = v
        rgba[i * 4 + 1] = v
        rgba[i * 4 + 2] = v
        rgba[i * 4 + 3] = 255
      }
    }
    device.queue.writeTexture(
      { texture: tex },
      rgba.buffer,
      { offset: rgba.byteOffset, bytesPerRow: width * 4 },
      [width, height],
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
      if (l.mask?.enabled && l.mask.density > 0 && l.mask.manifest_root_id) {
        const m = scene.manifests.get(l.mask.manifest_root_id)
        if (!m) return false
        const slotMap = getManifestSlotMap(m)
        const support = maskRegion(l, docRect, 1 << mipLevel)
        const preview = this.previewWindow(l, m, support, true)
        if (preview && !preview.rect) continue
        const coords = tileCoordsInRect(preview?.rect ?? support, l.offset_x, l.offset_y, m.bounds, m.tile_edge)
        for (const c of coords) {
          const tileID = slotMap.get(`${c.tx},${c.ty}`)
          if (tileID && !hasTile(tileID, preview?.mip)) return false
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
          const ids = this.tileIDsForLayers(scene, layers, point, true)
          pins = await this.ensureTilesResidentPinned(ids, true, undefined, signal)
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
    return this.areNodesTilesResident(scene, this.viewportNodes(scene, docRect, mipLevel), docRect, mipLevel)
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

  // At 100%, even the visible 20-layer stack can fill a 192 MiB pool.
  // Estimate the worst aligned grid (including a mask), leaving headroom
  // for scratch textures. Large budgets retain the normal pan margin.
  private compactViewport(scene: CompositorScene, rect: IntRect, mip: number): boolean {
    if (mip || this.transformPreview || rect.width > 2560 || rect.height > 2560) return false
    const cols = Math.ceil(rect.width / TILE_EDGE_DEFAULT) + 1
    const rows = Math.ceil(rect.height / TILE_EDGE_DEFAULT) + 1
    const faces = scene.layers.reduce((n, l) => n + (l.visible ? 1 + Number(!!l.mask?.enabled) : 0), 0)
    return cols * rows * faces * TILE_EDGE_DEFAULT ** 2 * 4 > this.tracker.limitBytes * 0.8
  }

  private adjustmentActive(scene: CompositorScene): boolean {
    return !!this.activeLayerID && scene.layers.some(l => l.id === this.activeLayerID && l.kind === 'adjustment')
  }

  private viewportNodes(scene: CompositorScene, rect: IntRect, mip: number): LayerTreeNode[] {
    const entry = this.belowCache.get(`below:${mip}`)
    const matches = entry && entry.region.x === rect.x && entry.region.y === rect.y &&
      entry.width === Math.ceil(rect.width / (1 << mip)) && entry.height === Math.ceil(rect.height / (1 << mip))
    if (matches && ((entry.prefix && this.compactViewport(scene, rect, mip)) || this.adjustmentActive(scene))) {
      const split = this.splitNodesForBelowCache(scene, rect, mip)
      if (entry.depsHash === split.belowSig) {
        this.tracker.touch(`below:${mip}`)
        return split.aboveNodes
      }
    }
    return buildLayerTree(scene.layers)
  }

  // Fold only complete, consecutive nodes. This preserves clipping and group
  // boundaries, never substitutes a preview for missing pixels, and does not
  // change the scene used for sampling, export, or editing a source tile.
  private advanceBackdrop(device: GPUDevice, scene: CompositorScene, region: IntRect): void {
    const { belowNodes } = this.splitNodesForBelowCache(scene)
    if (!belowNodes.length) return
    const key = 'below:0'
    const cached = this.belowCache.get(key)
    const signature = (count: number) =>
      ImageCompositor.belowDepsSignature(collectVisibleLayersFromNodes(belowNodes.slice(0, count)))
    const base = cached?.prefix && cached.prefix <= belowNodes.length &&
      rectsEqual(cached.region, region) && cached.depsHash === signature(cached.prefix) ? cached : null
    const start = base?.prefix ?? 0
    // Bound each pass even when the whole stack was resident before a
    // layer switch. Leave room for the old backdrop and ping/pong textures.
    const { width, height } = region
    const limit = Math.max(1, Math.floor(this.tracker.limitBytes / (width * height * 4 * 6)))
    let end = start
    while (end < Math.min(belowNodes.length, start + limit) &&
           this.areNodesTilesResident(scene, [belowNodes[end]!], region)) end++
    if (end === start) return
    const batch = belowNodes.slice(start, end)

    const encoder = device.createCommandEncoder({ label: 'viewport-stream-below' })
    this.inCommandEncoding = true
    if (base) this.tracker.setPinned(key, true)
    try {
      const result = this.compositeNodeList(device, encoder, scene, batch, region, width, height, 1,
        false, base ? { texture: base.texture, srcOriginX: 0, srcOriginY: 0 } : undefined)
      this.pendingDestroyTrackedKeys.push(result.key)
      // Scratch allocations can evict an input before the encoder visits
      // it. Never promote an incomplete result into the exact prefix.
      if (!this.areNodesTilesResident(scene, batch, region)) return
      device.queue.submit([encoder.finish()])
      const texture = result.texture
      if (this.tracker.reclassify(result.key, key, 'belowCache', false, () => {
        this.destroyTextureSafe(texture)
        if (this.belowCache.get(key)?.texture === texture) this.belowCache.delete(key)
      })) {
        this.belowCache.set(key, { prefix: end, depsHash: signature(end), region, width, height,
          texture, bytes: width * height * 4 })
        this.belowCacheMisses++
        if (end < belowNodes.length && end === start + limit) this.scheduleRender()
      }
    } finally {
      this.tracker.setPinned(key, false)
      this.inCommandEncoding = false
      this.flushPendingDestroy()
    }
  }

  private splitNodesForBelowCache(scene: CompositorScene, region?: IntRect, mip = 0): {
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
    const cached = region && this.belowCache.get(`below:${mip}`)
    const count = cached?.prefix && region && rectsEqual(region, cached.region)
      ? Math.min(activeIdx, cached.prefix) : activeIdx
    const belowNodes = allNodes.slice(0, count)
    const aboveNodes = allNodes.slice(count)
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
    visibleResident: boolean,
  ): boolean {
    const scale = 1 << mip
    // A changed source pixel affects nearby output pixels. Their own
    // neighborhoods require a second margin that must not be written back.
    const radius = adjustmentHalo(scene, scale)
    const expanded = expandRect(dirtyDocRect, (2 + radius) * scale)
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

    const srcX = Math.max(0, pxX0 - radius), srcY = Math.max(0, pxY0 - radius)
    const srcW = Math.min(cached.width, pxX1 + radius) - srcX
    const srcH = Math.min(cached.height, pxY1 + radius) - srcY
    const subDocRect: IntRect = {
      x: cached.region.x + srcX * scale,
      y: cached.region.y + srcY * scale,
      width: srcW * scale,
      height: srcH * scale,
    }

    const { allNodes, belowNodes, aboveNodes, belowSig } = this.splitNodesForBelowCache(scene, cached.region, mip)
    const belowKey = `below:${mip}`
    const cachedBelow = this.belowCache.get(belowKey)
    const reuseBelow = belowNodes.length > 0 &&
      cachedBelow &&
      cachedBelow.depsHash === belowSig &&
      cachedBelow.width === cached.width &&
      cachedBelow.height === cached.height &&
      rectsEqual(cachedBelow.region, cached.region)
    // A layer switch or late tile can leave the viewport intact but drop its
    // backdrop. A scissor pass cannot rebuild that texture. Request one full
    // pass when ready, without retrying every sample under memory pressure.
    if (!reuseBelow && belowNodes.length && visibleResident && this.brushPreviews.size &&
        this.brushBackdropAttempt !== this.tilesUploadedCount) {
      this.brushBackdropAttempt = this.tilesUploadedCount
      return false
    }

    const encoder = device.createCommandEncoder({ label: `viewport-dirty-subrect-m${mip}` })
    this.inCommandEncoding = true
    try {
      let pinnedBelowKey: string | null = null
      let subRes: TrackedScratchTexture
      try {
        if (reuseBelow) {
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
            srcW,
            srcH,
            scale,
            false,
            { texture: cachedBelow.texture, srcOriginX: srcX, srcOriginY: srcY },
          )
        } else {
          subRes = this.compositeNodeList(
            device,
            encoder,
            scene,
            allNodes,
            subDocRect,
            srcW,
            srcH,
            scale,
            false,
          )
        }
        encoder.copyTextureToTexture(
          { texture: subRes.texture, origin: [pxX0 - srcX, pxY0 - srcY, 0] },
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
    // A brush backdrop needs only visible tiles. A partly loaded pan margin
    // must not prevent it from being cached for the rest of the stroke.
    // No prefetch ring at low tier or coarse mips. A speculative margin
    // would prevent a complete backdrop and cause source reloads on drag.
    const compact = this.brushPreviews.size > 0 || this.adjustmentActive(scene) || this.compactViewport(scene, visRect, mip)
    const padDoc = (this.transformPreview ? TRANSFORM_HALO : compact ? 0 : PAN_MARGIN) * scale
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
      const { allNodes, belowNodes, aboveNodes, belowSig } = this.splitNodesForBelowCache(scene, region, mip)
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
    maskScratch: MaskScratch = {},
    group: GroupScratch = {},
  ): TrackedScratchTexture {
    // Track EVERY scratch texture allocated in this recursive frame so any allocation failure
    // (e.g. deeply nested isolated groups exceeding Low-tier budget) releases 100% of held scratch.
    const localOwned = new Set<string>()
    try {
      if (group.ping && !initialBottom) this.clearTextureOnGpu(encoder, group.ping.texture)
      const ping = group.ping ??= this.allocateTrackedScratchTexture(device, 'comp-ping', outW, outH, strictTiles)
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
      const nextTarget = () => {
        if (cur !== ping) return ping
        const pong = group.pong ??= this.allocateTrackedScratchTexture(device, 'comp-pong', outW, outH, strictTiles)
        localOwned.add(pong.key)
        return pong
      }
      // Reuse one pixel patch across sibling draws. The mask scratch can
      // even span recursive groups because it is consumed before the next draw.
      const walkNodes = (list: readonly LayerTreeNode[]) => {
        for (const node of list) {
          const l = node.layer
          if (!l.visible) continue
          if (isPassThroughGroup(l)) {
            walkNodes(node.children)
            continue
          }
          const bottom = cur?.texture ?? initialBottom!.texture
          if (l.kind === 'adjustment') {
            // The adjustment reads the current backdrop, including previous clips.
            const dst = nextTarget()
            this.blendLayer(device, encoder, scene, l, docRect, mipScale, strictTiles, bottom, bottom,
              dst.texture, maskScratch)
            cur = dst
            continue
          }
          let patch: TrackedScratchTexture | null
          if (l.kind === 'group') {
            patch = this.compositeNodeList(device, encoder, scene, node.children, docRect,
              outW, outH, mipScale, strictTiles,
              usesBackdrop(l) ? { texture: bottom, srcOriginX: 0, srcOriginY: 0 } : undefined,
              maskScratch, group.child ??= {})
            localOwned.add(patch.key)
          } else {
            const transformed = !strictTiles && !!this.layerPreview(l)
            patch = this.assembleLayerPatch(device, encoder, scene, l, docRect,
              outW, outH, mipScale, strictTiles, transformed ? undefined : group.layer)
            if (!strictTiles && this.brushPreviews.size) {
              patch = this.applyBrushPreview(device, encoder, l.id, false, docRect, mipScale, patch,
                () => group.layer ?? this.allocateTrackedScratchTexture(device, 'brush-face', outW, outH))
            }
            if (!patch) {
              if (node.pickClip) {
                // An empty clipped candidate must not inherit its base's hit.
                cur = nextTarget()
                this.clearTextureOnGpu(encoder, cur.texture)
              }
              continue
            }
            localOwned.add(patch.key)
            if (!transformed) group.layer = patch
          }
          const dst = nextTarget()
          this.blendLayer(device, encoder, scene, l, docRect, mipScale, strictTiles, bottom, patch.texture,
            dst.texture, maskScratch, undefined, node.pickClip)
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
    reuse?: TrackedScratchTexture | (() => TrackedScratchTexture),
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
      patch = typeof reuse === 'function' ? reuse() : reuse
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

  // Share the same mask assembly/filter/blend operation for the viewport,
  // hit testing, isolated groups and both the batched and streamed export paths.
  private blendLayer(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    scene: CompositorScene,
    layer: CompositorLayer,
    docRect: IntRect,
    mipScale: number,
    strictTiles: boolean,
    bottom: GPUTexture,
    top: GPUTexture,
    output: GPUTexture,
    scratch: MaskScratch,
    preloaded?: TrackedScratchTexture | null,
    pickClip = false,
  ) {
    const mask = layer.mask?.enabled ? layer.mask : undefined
    const background = mask?.default_fill === 'black' ? 0 : 1
    let patch = preloaded
    const liveMask = !strictTiles && !!mask && this.brushPreviews.size > 0 &&
      [...this.brushPreviews.values()].some(frame => frame.mask && frame.layerID === layer.id)
    if (mask && (mask.manifest_root_id || liveMask) && mask.density > 0) {
      const radius = liveMask ? maskFeatherRadius(mask.feather, mipScale) : maskHalo(layer, mipScale)
      const width = output.width, height = output.height
      const halo = () => Math.max(radius, scratch.capacity ??= scene.layers.reduce((max, l) =>
        l.visible && l.mask?.manifest_root_id && l.mask.density > 0 ? Math.max(max, maskHalo(l, mipScale)) : max, radius))
      const reserve = (key: 'raw' | 'horizontal' | 'result', w: number, h: number) => {
        const value = scratch[key]
        if (value && value.texture.width >= w && value.texture.height >= h) return value
        const next = this.allocateTrackedScratchTexture(device, 'mask-' + key, w, h, strictTiles)
        this.pendingDestroyTrackedKeys.push(next.key)
        scratch[key] = next
        return next
      }

      if (patch === undefined) {
        const manifest = mask.manifest_root_id ? scene.manifests.get(mask.manifest_root_id) : undefined
        if (!manifest && strictTiles) throw new Error(`缺少分块清单：${mask.manifest_root_id}`)
        if (manifest && manifest.tiles.length) {
          const rect = radius ? expandRect(docRect, radius * mipScale) : docRect
          const w = width + 2 * radius, h = height + 2 * radius
          const transform = !strictTiles && this.maskPreview(layer)
          if (transform) {
            patch = this.renderTransformedPatch(device, encoder, manifest, layer.offset_x, layer.offset_y,
              transform, rect, w, h, false, mipScale)
            if (patch) this.pendingDestroyTrackedKeys.push(patch.key)
          } else {
            patch = this.assembleManifestPatch(device, encoder, manifest, layer.offset_x, layer.offset_y,
              rect, w, h, mipScale, strictTiles, () => reserve('raw', width + 2 * halo(), height + 2 * halo()))
          }
        }
      }
      if (liveMask) {
        const region = radius ? expandRect(docRect, radius * mipScale) : docRect
        patch = this.applyBrushPreview(device, encoder, layer.id, true, region, mipScale, patch ?? null,
          () => reserve('raw', width + 2 * halo(), height + 2 * halo()))
      }
      if (patch && radius > 0) {
        const temp = reserve('horizontal', width, height + 2 * halo())
        const result = reserve('result', width, height)
        this.filterMask(device, encoder, patch.texture, temp.texture, result.texture,
          radius, mask.feather / mipScale, background)
        patch = result
      }
    }
    if (layer.kind === 'adjustment' && !layer.adjustment) throw new Error('缺少调整图层参数')
    // Adjustment layers don't use a pixel face. Reuse its binding for
    // the guide without changing the pipeline's sampled texture budget.
    if (!layer.previewSharpeningMask && layer.adjustment?.type === 'clarity_dehaze' && layer.adjustment.settings.clarity) {
      top = this.clarityGuide(device, encoder, bottom, docRect, mipScale, scratch, strictTiles)
    }
    const table = layer.adjustment && this.adjustmentTable(device, layer.adjustment)
    this.dispatchCompositePass(device, encoder, {
      bottom, top, output, table: table?.texture,
      lookupStrength: layer.adjustment?.type === 'color_lookup' ? layer.adjustment.settings.strength / 100 : 0,
      mask: patch?.texture ?? this.white1x1!,
      mode: blendModeCode(layer.blend_mode === 'pass_through' ? 'normal' : layer.blend_mode),
      docOriginX: docRect.x,
      docOriginY: docRect.y,
      seed: dissolveSeedForLayer(layer.id),
      opacity: layer.opacity,
      fillOpacity: layer.fill_opacity,
      hasMask: Boolean(patch),
      maskDefault: background,
      maskDensity: mask?.density ?? 1,
      operation: layer.previewSharpeningMask ? 18 : table?.operation ?? (pickClip ? 2 : layer.clipped ? 1 : usesBackdrop(layer) ? 3 : 0),
      mipScale,
    })
  }

  private clarityGuide(
    device: GPUDevice, encoder: GPUCommandEncoder, source: GPUTexture, rect: IntRect,
    scale: number, scratch: MaskScratch, strict: boolean,
  ) {
    const pipeline = this.clarityPipeline ??= device.createComputePipeline({
      layout: 'auto', label: 'image-clarity',
      compute: { module: device.createShaderModule({ label: 'image-clarity', code: clarityWgsl }), entryPoint: 'main' },
    })
    const cell = Math.max(1, 8 / scale)
    const x = Math.floor((rect.x & 7) / scale), y = Math.floor((rect.y & 7) / scale)
    const w = Math.ceil((source.width + x) / cell), h = Math.ceil((source.height + y) / cell)
    const reserve = (key: 'guide' | 'blur') => {
      const prev = scratch[key]
      if (prev && prev.texture.width === w && prev.texture.height === h) return prev.texture
      const next = this.allocateTrackedScratchTexture(device, 'clarity-' + key, w, h, strict, 'rgba16float')
      this.pendingDestroyTrackedKeys.push(next.key)
      scratch[key] = next
      return next.texture
    }
    const guide = reserve('guide'), blur = reserve('blur')
    const pass = (src: GPUTexture, dst: GPUTexture, axis: number) => {
      const params = this.allocateTrackedBuffer(device, 'clarity-grid', 16,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, true)
      this.pendingDestroyTrackedKeys.push(params.key)
      device.queue.writeBuffer(params.buffer, 0, Int32Array.of(x,y,cell,axis))
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: src.createView() },
          { binding: 1, resource: dst.createView() },
          { binding: 2, resource: { buffer: params.buffer } },
        ],
      })
      const compute = encoder.beginComputePass()
      compute.setPipeline(pipeline)
      compute.setBindGroup(0,group)
      compute.dispatchWorkgroups(Math.ceil(w/8), Math.ceil(h/8))
      compute.end()
    }
    pass(source,guide,0)
    pass(guide,blur,1)
    pass(blur,guide,2)
    return guide
  }

  private filterMask(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    raw: GPUTexture,
    horizontal: GPUTexture,
    result: GPUTexture,
    radius: number,
    sigma: number,
    background: number,
  ) {
    const pipeline = this.coveragePipeline
    if (!pipeline) throw new Error('蒙版羽化管线未就绪')
    // Tail weights fall off at 3σ. Store one half of the symmetric kernel.
    const kernel = new Float32Array(radius + 4)
    const header = new Uint32Array(kernel.buffer)
    header[1] = radius
    kernel[2] = background
    kernel[3] = 1
    let sum = 1
    for (let i = 1; i <= radius; i++) {
      const weight = Math.exp(-0.5 * (i / sigma) ** 2)
      kernel[i + 3] = weight
      sum += 2 * weight
    }
    for (let i = 3; i < kernel.length; i++) kernel[i] = kernel[i]! / sum
    const run = (src: GPUTexture, dst: GPUTexture, vertical: boolean) => {
      header[0] = Number(vertical)
      const buffer = this.allocateTrackedBuffer(device, 'mask-kernel', kernel.byteLength,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
      this.pendingDestroyTrackedKeys.push(buffer.key)
      device.queue.writeBuffer(buffer.buffer, 0, kernel)
      const bind = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: src.createView() },
          { binding: 1, resource: dst.createView() },
          { binding: 2, resource: { buffer: buffer.buffer } },
        ],
      })
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bind)
      if (vertical) pass.dispatchWorkgroups(Math.ceil(result.height / 64), result.width)
      else pass.dispatchWorkgroups(Math.ceil(result.width / 64), result.height + 2 * radius)
      pass.end()
    }
    run(raw, horizontal, false)
    run(horizontal, result, true)
  }

  private adjustmentTable(device: GPUDevice, adjustment: Adjustment) {
    // Never overwrite an earlier layer's bindings before the encoder submits.
    // Keep a bounded working set for repeated strips and interactive edits.
    const key = 'adjustment:' + adjustmentKey(adjustment, true)
    const cached = this.adjustmentTables.get(key)
    if (cached) {
      this.tracker.touch(key)
      this.adjustmentTables.delete(key)
      this.adjustmentTables.set(key, cached)
      return cached
    }
    if (this.adjustmentTables.size >= 64) this.tracker.release(this.adjustmentTables.keys().next().value!)
    const { operation, data } = encodeAdjustment(adjustment)
    const width = data.length / 4
    const texture = device.createTexture({
      label: 'adjustment-table',
      size: [width, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    if (!this.tracker.allocate({
      key, category: 'tiles', bytes: data.byteLength, pinned: false,
      dispose: () => {
        this.adjustmentTables.delete(key)
        this.destroyTextureSafe(texture)
      },
    })) {
      texture.destroy()
      throw new Error('GPU 显存池预算不足，无法分配调整参数')
    }
    device.queue.writeTexture({ texture }, data, {}, [width, 1])
    const result = { operation, texture }
    this.adjustmentTables.set(key, result)
    return result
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
      operation: number
      table?: GPUTexture
      lookupStrength: number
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
    u32[10] = args.operation
    f32[11] = args.lookupStrength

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
        { binding: 5, resource: (args.table ?? this.identityLut).createView() },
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
      this.scene?.inspection === 'light' ? 1 : this.scene?.inspection === 'dark' ? -1 : 0,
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
    return this.tileIDsForLayers(scene, visibleLayers, docRect, usePreview)
  }

  private tileIDsForLayers(scene: CompositorScene, visibleLayers: readonly CompositorLayer[],
    docRect: IntRect, usePreview: boolean): string[] {
    const ids = new Set<string>()
    const inspect = (manifestID: string | undefined, layer: CompositorLayer, mask = false) => {
      if (!manifestID) return
      const m = scene.manifests.get(manifestID)
      if (!m) {
        throw new Error(`缺少分块清单：${manifestID}`)
      }
      const support = mask ? maskRegion(layer, docRect, 1) : docRect
      const preview = usePreview ? this.previewWindow(layer, m, support, mask) : null
      if (preview && !preview.rect) return
      const slotMap = getManifestSlotMap(m)
      const coords = tileCoordsInRect(preview?.rect ?? support, layer.offset_x, layer.offset_y, m.bounds, m.tile_edge)
      for (const c of coords) {
        const tileID = slotMap.get(`${c.tx},${c.ty}`)
        if (tileID) ids.add(tileID)
      }
    }
    for (const l of visibleLayers) {
      if (l.kind === 'pixel') inspect(l.manifest_root_id, l)
      if (l.mask?.enabled && l.mask.density > 0) inspect(l.mask.manifest_root_id, l, true)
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
    signal = this.bandSignal,
    sampleMip = 0,
  ): Promise<string[]> {
    signal?.throwIfAborted()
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
        const sampledKey = `${tileID}:m${sampleMip}`
        const key = this.tileTextures.has(sampledKey) ? sampledKey : `${tileID}:m0`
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
        signal?.throwIfAborted()
        const imported = sourceTiles?.get(tileID) ?? this.imported.get(tileID)
        const local = imported ? { pixels: await readBlock(imported.block), width: imported.width,
          height: imported.height, format: imported.format ?? 'rgba8' as const } : this.localTilePixels.get(tileID)
        if (local) {
          signal?.throwIfAborted()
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
        const read = this.batchReader(remoteMissing, signal)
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
              try {
                const decoded = await read(tileID, {
                  priority: this.bandSignal ? 1 : 0,
                  downsampleMip: sampleMip,
                  // Export/transform reads immutable content-addressed tiles for an explicit frozen
                  // scene snapshot; bind only deviceEpoch so concurrent revision bumps don't abort it.
                  epoch: { deviceEpoch: epoch },
                })
                signal?.throwIfAborted()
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
                  sampleMip,
                  sampleMip > 0,
                )
                if (!ok) {
                  if (strict) {
                    aborted = true
                    throw new Error(`导出所需分块超出显存池预算：${tileID}`)
                  }
                } else {
                  pinnedKeys.push(`${tileID}:m${sampleMip}`)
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
          if (!this.tileTextures.has(`${tileID}:m0`) && !this.tileTextures.has(`${tileID}:m${sampleMip}`)) {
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

  private pinPatchTiles(ids: readonly string[], strict: boolean, scale: number) {
    // Use exactly the level that assembleManifestPatch would select. Worker
    // mips round identically to downsample.wgsl. Never supply a coarser mip.
    const histogram = this.bandSignal && this.histogram?.controller.signal === this.bandSignal
    const mip = histogram || (this.previewBand && scale >= 4) ? Math.log2(scale) : 0
    return this.ensureTilesResidentPinned(ids, strict, undefined, this.bandSignal, mip)
  }

  private readonly exactScenes = new WeakMap<CompositorScene, ReturnType<typeof exactScene>>()
  // Bound only for the duration of a serialized strict read.
  private displayTiles?: ReadonlyMap<string, DisplayTile>
  private bandSignal?: AbortSignal
  private previewBand = false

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

  commitMaskTransform(
    layer: Pick<CompositorLayer, 'offset_x' | 'offset_y'>,
    manifest: CompositorManifest,
    transform: AffineTransform,
    defaultFill: 'white' | 'black',
    output?: IntRect,
    checkpoint?: () => void | Promise<void>,
  ) {
    if (manifest.pixel_format !== 'r8') throw new Error('蒙版必须使用单通道分块')
    const value = defaultFill === 'white' ? 255 : 0
    return this.queueReadback(() => this.transformTiles(layer, manifest, transform, output, undefined, value, checkpoint))
  }

  private async transformTiles(
    layer: Pick<CompositorLayer, 'offset_x' | 'offset_y'>,
    manifest: CompositorManifest,
    transform: AffineTransform,
    output?: IntRect,
    sourceTiles?: ReadonlyMap<string, LocalTile>,
    maskDefault?: number,
    checkpoint?: () => void | Promise<void>,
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
    if (maskDefault !== undefined && (dstWorld.width > 20000 || dstWorld.height > 20000 ||
        dstWorld.width * dstWorld.height > 10240 ** 2)) throw new Error('变换后的蒙版超出像素上限')
    const edge = manifest.tile_edge || TILE_EDGE_DEFAULT
    const tilesX = Math.ceil(dstWorld.width / edge)
    const tilesY = Math.ceil(dstWorld.height / edge)
    const slotMap = new Map<string, string>()
    for (const s of manifest.tiles) slotMap.set(`${s.tx},${s.ty}`, s.tile_id)
    const outTiles: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] = []

    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        if (checkpoint) await checkpoint()
        const w = Math.min(edge, dstWorld.width - tx * edge)
        const h = Math.min(edge, dstWorld.height - ty * edge)
        const destTile: IntRect = {
          x: dstWorld.x + tx * edge,
          y: dstWorld.y + ty * edge,
          width: w,
          height: h,
        }
        const pixels = new Uint8Array(w * h * (maskDefault === undefined ? 4 : 1))
        if (maskDefault) pixels.fill(maskDefault)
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
              const offset = (patch.y - destTile.y + row) * destTile.width + patch.x - destTile.x
              if (maskDefault !== undefined) {
                // The affine sampler carries missing support in alpha; restore
                // the mask's background and never bake in density or feather.
                for (let x = 0; x < w; x++) {
                  const value: number = maskDefault + Math.round((srcRow[x * 4]! - maskDefault) * srcRow[x * 4 + 3]! / 255)
                  pixels[offset + x] = value
                  if (value !== maskDefault) nonEmpty = true
                }
                continue
              }
              pixels.set(srcRow, offset * 4)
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
    mipScale: number,
  ): string[] {
    const ids = new Set<string>()
    if (layer.kind === 'pixel') {
      this.collectManifestTileIDsInRect(scene, layer.manifest_root_id, layer.offset_x, layer.offset_y, docRect, ids)
    }
    if (layer.mask?.enabled && layer.mask.density > 0) {
      this.collectManifestTileIDsInRect(scene, layer.mask.manifest_root_id, layer.offset_x, layer.offset_y, maskRegion(layer, docRect, mipScale), ids)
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
        const pinned = await this.pinPatchTiles([...chunkTileIDs], strictTiles, mipScale)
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
    initialBottom?: GPUTexture,
  ): Promise<TrackedScratchTexture> {
    const flat = flattenPassThroughNodes(nodes)
    const owned = new Set<string>()
    try {
      const ping = this.allocateTrackedScratchTexture(device, 'exp-comp-ping', outW, outH, strictTiles)
      owned.add(ping.key)
      const pong = this.allocateTrackedScratchTexture(device, 'exp-comp-pong', outW, outH, strictTiles)
      owned.add(pong.key)
      let cur = ping
      if (initialBottom) {
        const encoder = device.createCommandEncoder({ label: 'group-backdrop' })
        encoder.copyTextureToTexture({ texture: initialBottom }, { texture: ping.texture }, [outW, outH])
        device.queue.submit([encoder.finish()])
      }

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
        const pinnedKeys = await this.pinPatchTiles(batchTileIDs, strictTiles, mipScale)
        const batchOwned = new Set<string>()
        try {
          const encoder = device.createCommandEncoder({ label: `export-batch-${batchLayers.length}` })
          this.inCommandEncoding = true
          try {
            let layerScratch: TrackedScratchTexture | null = null
            const maskScratch: MaskScratch = {}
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

              const dst = cur === ping ? pong : ping
              this.blendLayer(device, encoder, scene, l, docRect, mipScale, strictTiles,
                cur.texture, layerPatch.texture, dst.texture, maskScratch)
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

      // A large mask is itself a streamed manifest. Its expanded support
      // includes the filter halo even if the output strip has no local tiles.
      const blendSingle = async (l: CompositorLayer, patch?: TrackedScratchTexture) => {
        let maskPatch: TrackedScratchTexture | null = null
        try {
          if (l.mask?.enabled && l.mask.manifest_root_id && l.mask.density > 0) {
            const manifest = scene.manifests.get(l.mask.manifest_root_id)
            if (!manifest && strictTiles) throw new Error(`缺少分块清单：${l.mask.manifest_root_id}`)
            const radius = maskHalo(l, mipScale)
            maskPatch = await this.assembleManifestPatchBudgeted(device, manifest, l.offset_x, l.offset_y,
              maskRegion(l, docRect, mipScale), outW + 2 * radius, outH + 2 * radius, mipScale, strictTiles,
              computeBatchMaxTiles)
          }
          const encoder = device.createCommandEncoder({ label: `export-isolated-${l.id}` })
          this.inCommandEncoding = true
          try {
            const dst = cur === ping ? pong : ping
            this.blendLayer(device, encoder, scene, l, docRect, mipScale, strictTiles,
              cur.texture, patch?.texture ?? cur.texture, dst.texture, {}, maskPatch)
            device.queue.submit([encoder.finish()])
            cur = dst
          } finally {
            this.inCommandEncoding = false
            this.flushPendingDestroy()
          }
        } finally {
          if (maskPatch) this.tracker.release(maskPatch.key)
          if (patch) this.tracker.release(patch.key)
        }
      }

      const flushSingleLayerBudgeted = async (l: CompositorLayer) => {
        if (!l.manifest_root_id) return
        const manifest = scene.manifests.get(l.manifest_root_id)
        if (!manifest && strictTiles) throw new Error(`图层 ${l.id} 缺少分块清单：${l.manifest_root_id}`)
        const patch = await this.assembleManifestPatchBudgeted(device, manifest, l.offset_x, l.offset_y,
          docRect, outW, outH, mipScale, strictTiles, computeBatchMaxTiles)
        if (patch) await blendSingle(l, patch)
      }

      let pendingBatch: CompositorLayer[] = []
      let pendingTiles = new Set<string>()
      let batchMaxTiles = computeBatchMaxTiles()

      for (const node of flat) {
        const l = node.layer
        if (!l.visible) continue
        if (l.kind !== 'pixel') {
          // Flush before descending into a group or adjusting the accumulated backdrop.
          if (pendingBatch.length > 0) {
            await flushPixelBatch(pendingBatch, [...pendingTiles])
            pendingBatch = []
            pendingTiles = new Set<string>()
          }
          if (l.kind === 'adjustment') {
            await blendSingle(l)
            batchMaxTiles = computeBatchMaxTiles()
            continue
          }
          const iso = await this.compositeNodeListBudgeted(device, scene, node.children, docRect, outW,
            outH, mipScale, strictTiles, usesBackdrop(l) ? cur.texture : undefined)
          await blendSingle(l, iso)
          batchMaxTiles = computeBatchMaxTiles()
          continue
        }

        const layerTiles = this.collectLayerTileIDsInRect(scene, l, docRect, mipScale)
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
  sampleArea(scene: CompositorScene, area: IntRect, signal: AbortSignal) {
    // An eyedropper sample inside the viewport must see the same edge
    // treatment as a full canvas render, even with retained crop pixels.
    const bounds = viewportBounds(scene)
    const within = area.x >= bounds.x && area.y >= bounds.y &&
      area.x + area.width <= bounds.x + bounds.width && area.y + area.height <= bounds.y + bounds.height
    const source = within && !scene.cropExtent && adjustmentHalo(scene, 1) ? { ...scene, cropExtent: bounds } : scene
    return this.readbackCompositedBand(source, area.y, area.height, scene.canvasWidth, scene.canvasHeight, signal, area)
  }

  readbackCompositedBand(scene: CompositorScene, docY: number, bandHeight: number, outWidth: number,
    outHeight: number, signal?: AbortSignal, area?: IntRect, source?: IntRect) {
    return this.queueBand(scene, docY, bandHeight, outWidth, outHeight, signal, false, area, source)
  }

  private queueBand(scene: CompositorScene, docY: number, bandHeight: number, outWidth: number,
    outHeight: number, signal: AbortSignal | undefined, preview: boolean, area?: IntRect, source?: IntRect) {
    return this.queueReadback(async () => {
      signal?.throwIfAborted()
      let exact = this.exactScenes.get(scene)
      if (!exact && scene.layers.some((layer) => layer.recipe)) {
        exact = exactScene(scene)
        this.exactScenes.set(scene, exact)
      }
      // Also interrupt nested tiles of a deferred transform. Only this
      // serialized band sees the signal, never another export or edit.
      this.bandSignal = signal
      this.previewBand = preview
      this.displayTiles = exact?.tiles
      try {
        return await this.readBand(exact?.scene ?? scene, docY, bandHeight, outWidth, outHeight, area, source)
      } finally {
        this.displayTiles = undefined
        this.previewBand = false
        this.bandSignal = undefined
      }
    })
  }

  private async readBand(
    scene: CompositorScene,
    docY: number,
    bandHeight: number,
    outWidth: number,
    outHeight: number,
    area?: IntRect,
    source?: IntRect,
  ): Promise<Uint8Array> {
    const device = this.gpu.device
    if (!device) throw new Error('WebGPU 设备未就绪')

    // A zoomed inspection uses a subrectangle as the source, but maintains
    // absolute coordinates for dissolve, grain, filter halos and affine grids.
    const sx = source?.x ?? 0, sy = source?.y ?? 0
    const scaleX = (source?.width ?? scene.canvasWidth) / outWidth
    const scaleY = (source?.height ?? scene.canvasHeight) / outHeight
    const isOneToOne = scaleX === 1 && scaleY === 1
    const pow2 =
      isOneToOne || !this.resamplePipeline
        ? 1
        : Math.max(1, 1 << Math.min(3, Math.floor(Math.log2(Math.max(1, Math.min(scaleX, scaleY))))))

    const isConstrainedPool = this.tracker.limitBytes <= 256 * 1024 * 1024
    // Reserve headroom for the expanded raw mask, the horizontal pass,
    // and nested clip stacks. The halo is sampled from adjacent tiles.
    const halo = adjustmentHalo(scene, pow2) * pow2
    const expanded = halo > 0 || scene.layers.some((l) => l.clipped || maskHalo(l, pow2) > 0)
    const maxSrcDocSpan = expanded ? (isConstrainedPool ? 1024 : 2048) : (isConstrainedPool ? 2048 : 4096)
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
      ? Math.min(maxSrcDocSpan, bandHeight)
      : Math.max(1, Math.min(bandHeight, Math.floor((maxSrcDocSpan - 2 * pow2) / Math.max(1, scaleY))))

    const tree = buildLayerTree(scene.layers)
    // A merge reads short bands of the full layer, including pixels outside
    // the canvas. Keep the same sampling domain for every band.
    const bounds = halo && area && !scene.cropExtent
      ? cropPreviewExtent({ width: scene.canvasWidth, height: scene.canvasHeight }, scene.layers)
      : viewportBounds(scene)
    const readWidth = area?.width ?? outWidth
    const band = new Uint8Array(readWidth * bandHeight * 4)

    for (let relY = 0; relY < bandHeight; relY += maxSubBandH) {
      const subH = Math.min(maxSubBandH, bandHeight - relY)
      const curOutY = docY + relY

      for (let x = 0; x < readWidth; x += maxStripW) {
        this.bandSignal?.throwIfAborted()
        const subW = Math.min(maxStripW, readWidth - x)
        const core: IntRect =
          isOneToOne || !this.resamplePipeline
            ? { x: (area?.x ?? sx) + x, y: sy + curOutY, width: subW, height: subH }
            : (() => {
                const rawX0 = Math.max(0, Math.floor(sx + x * scaleX) - pow2)
                const rawY0 = Math.max(0, Math.floor(sy + curOutY * scaleY) - pow2)
                const srcX0 = Math.floor(rawX0 / pow2) * pow2
                const srcY0 = Math.floor(rawY0 / pow2) * pow2
                const rawX1 = Math.min(scene.canvasWidth, Math.ceil(sx + (x + subW) * scaleX) + pow2)
                const rawY1 = Math.min(scene.canvasHeight, Math.ceil(sy + (curOutY + subH) * scaleY) + pow2)
                const srcX1 = Math.min(scene.canvasWidth, Math.ceil(rawX1 / pow2) * pow2)
                const srcY1 = Math.min(scene.canvasHeight, Math.ceil(rawY1 / pow2) * pow2)
                return {
                  x: srcX0,
                  y: srcY0,
                  width: Math.max(1, srcX1 - srcX0),
                  height: Math.max(1, srcY1 - srcY0),
                }
              })()

        // Render the overlap but return only the requested core. Preserve
        // negative coordinates for off-canvas layer merges and samples.
        const x0 = Math.min(core.x, bounds.x), y0 = Math.min(core.y, bounds.y)
        const x1 = Math.max(core.x + core.width, bounds.x + bounds.width)
        const y1 = Math.max(core.y + core.height, bounds.y + bounds.height)
        const srcDocRect = halo ? intersectRect(expandRect(core, halo),
          { x: x0, y: y0, width: x1-x0, height: y1-y0 }) ?? core : core
        const compW = Math.ceil(srcDocRect.width / pow2)
        const compH = Math.ceil(srcDocRect.height / pow2)
        if (compW > 4096 || compH > 4096) throw new Error('清晰度图层叠加过多，无法在显存限制内合成')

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
                inv: { a: scaleX, b: 0, tx: sx, c: 0, d: scaleY, ty: sy },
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
              { texture: readTex.texture, origin: readTex === compTex
                ? [core.x - srcDocRect.x, core.y - srcDocRect.y] : [0,0] },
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
            band.set(srcRow, ((relY + row) * readWidth + x) * 4)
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

  // At most one job reads tiles. While it drains, replace (don't enqueue)
  // the pending target. Repeated updates to the active layer share a promise.
  private histogramPipeline?: GPUComputePipeline
  private histogram?: HistogramRequest
  private histogramBusy = false
  private histogramNext?: () => void

  cancelAdjustmentHistogram() {
    this.histogram?.controller.abort()
    this.histogram = undefined
    this.histogramNext = undefined
  }

  readAdjustmentHistogram(layerID: string): Promise<AdjustmentHistogram | null> {
    const scene = this.scene
    if (!scene || !this.gpu.device || this.disposed) return Promise.resolve(null)
    const input = histogramPrefix(scene, layerID)
    if (!input) {
      this.cancelAdjustmentHistogram()
      return Promise.resolve(null)
    }
    if (this.histogram?.key === input.key) return this.histogram.promise
    this.histogram?.controller.abort()
    const controller = new AbortController()
    const { signal } = controller
    const promise = new Promise<AdjustmentHistogram | null>((resolve, reject) => {
      const cancel = () => resolve(null)
      signal.addEventListener('abort', cancel, { once: true })
      const start = async () => {
        this.histogramBusy = true
        try {
          const result = await this.sampleHistogram(scene, layerID, signal)
          const current = this.scene && histogramPrefix(this.scene, layerID)
          if (!signal.aborted && current?.key === input.key) resolve(result)
          else {
            if (this.histogram?.controller === controller) this.histogram = undefined
            resolve(null)
          }
        } catch (error) {
          if (this.histogram?.controller === controller) this.histogram = undefined
          if (!signal.aborted) reject(error)
        } finally {
          signal.removeEventListener('abort', cancel)
          this.histogramBusy = false
          const next = this.histogramNext
          this.histogramNext = undefined
          next?.()
        }
      }
      const run = () => { if (!signal.aborted) void start() }
      if (this.histogramBusy) this.histogramNext = run
      else run()
    })
    this.histogram = { key: input.key, controller, promise }
    return promise
  }

  private async sampleHistogram(original: CompositorScene, layerID: string, signal: AbortSignal) {
    const device = this.gpu.device!
    const exact = original.layers.some(layer => layer.recipe) ? exactScene(original) : null
    const scene = exact?.scene ?? original
    const { nodes, scale } = histogramPrefix(scene, layerID)!
    const pipeline = this.histogramPipeline ??= device.createComputePipeline({
      label: 'image-histogram', layout: 'auto',
      compute: { module: device.createShaderModule({ label: 'image-histogram', code: histogramWgsl }), entryPoint: 'main' },
    })
    const size = 3 * 256 * 4
    const counts = this.allocateTrackedBuffer(device, 'histogram-bins', size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
    try {
      // Release the serialized strict readback queue between regions.
      for (const rect of histogramRegions(scene)) {
        signal.throwIfAborted()
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        signal.throwIfAborted()
        await this.queueReadback(async () => {
          signal.throwIfAborted()
          const width = Math.ceil(rect.width / scale), height = Math.ceil(rect.height / scale)
          this.displayTiles = exact?.tiles
          this.bandSignal = signal
          let patch: TrackedScratchTexture | undefined
          try {
            patch = await this.compositeNodeListBudgeted(device, scene, nodes, rect, width, height, scale, true)
            signal.throwIfAborted()
            const encoder = device.createCommandEncoder({ label: 'histogram-sample' })
            const pass = encoder.beginComputePass()
            pass.setPipeline(pipeline)
            pass.setBindGroup(0, device.createBindGroup({
              layout: pipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: patch.texture.createView() },
                { binding: 1, resource: { buffer: counts.buffer } },
              ],
            }))
            pass.dispatchWorkgroups(Math.ceil(width / 16), Math.ceil(height / 16))
            pass.end()
            device.queue.submit([encoder.finish()])
          } finally {
            if (patch) this.tracker.release(patch.key)
            this.displayTiles = undefined
            this.bandSignal = undefined
          }
        })
      }
      signal.throwIfAborted()
      const rb = this.allocateTrackedBuffer(device, 'histogram-read', size, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ)
      try {
        const encoder = device.createCommandEncoder({ label: 'histogram-read' })
        encoder.copyBufferToBuffer(counts.buffer, 0, rb.buffer, 0, size)
        device.queue.submit([encoder.finish()])
        await rb.buffer.mapAsync(GPUMapMode.READ)
        signal.throwIfAborted()
        const data = new Uint32Array(rb.buffer.getMappedRange()).slice()
        rb.buffer.unmap()
        const red = data.subarray(0, 256), green = data.subarray(256, 512), blue = data.subarray(512)
        const rgb = red.map((v, i) => v + green[i] + blue[i])
        return { red, green, blue, rgb }
      } finally {
        this.tracker.release(rb.key)
      }
    } finally {
      this.tracker.release(counts.key)
    }
  }

  /** Renders a scaled preview RGBA8 image (max 1600px edge) via the same WGSL compositor. */
  async renderPreviewRGBA(
    scene: CompositorScene,
    maxEdge = 1600,
    signal?: AbortSignal,
    beforeBand?: () => Promise<void>,
  ): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    const scale = Math.min(1, maxEdge / Math.max(scene.canvasWidth, scene.canvasHeight))
    const width = Math.max(1, Math.round(scene.canvasWidth * scale))
    const height = Math.max(1, Math.round(scene.canvasHeight * scale))
    const rgba = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y += 64) {
      const rows = Math.min(64, height - y)
      signal?.throwIfAborted()
      if (beforeBand) await beforeBand()
      const band = await this.queueBand(scene, y, rows, width, height, signal, true)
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
            `${l.id}:${l.parent_id}:${l.order}:${l.kind}:${adjustmentKey(l.adjustment)}:${!!l.clipped}:${l.blend_mode}:${l.opacity}:${l.fill_opacity}:${l.offset_x},${l.offset_y}:${l.pixel_bounds.x},${l.pixel_bounds.y},${l.pixel_bounds.width},${l.pixel_bounds.height}:${l.deferred?.root ?? l.manifest_root_id ?? ''}:${l.mask?.enabled ? `${l.mask.manifest_root_id ?? ''}:${l.mask.density}:${l.mask.feather}:${l.mask.default_fill}` : ''}`,
        )
        .join('|'),
    )
  }

  // Stop presentation immediately. Readbacks may still own GPU resources.
  detachViewport(): void {
    if (this.viewportDetached) return
    this.viewportDetached = true
    this.cancelAdjustmentHistogram()
    window.removeEventListener('online', this.resumeSourceReads)
    this.beforePresent = null
    if (this.brushFrame !== null) cancelAnimationFrame(this.brushFrame)
    if (this.rafID !== null) cancelAnimationFrame(this.rafID)
    if (this.settleTimer !== null) clearTimeout(this.settleTimer)
    this.brushFrame = this.rafID = this.settleTimer = null
  }

  dispose(): void {
    this.detachViewport()
    if (this.activeSamples) {
      this.closeAfterSampling = true
      return
    }
    if (this.disposed) return
    this.disposed = true
    this.unsubDevice?.()
    this.unsubDevice = null
    this.releaseGpuObjects()
    this.localTilePixels.clear()
    this.imported.clear()
    this.thumbnailRequests.clear()
    this.thumbnailTiles.clear()
  }
}
