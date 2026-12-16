import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  Crop,
  Download,
  Hand,
  History,
  ImagePlus,
  Layers,
  Lasso,
  PaintBucket,
  Brush,
  Eraser,
  Pipette,
  Sun,
  Moon,
  Blend,
  SquareDashed,
  CircleDashed,
  Move,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Settings,
  SquareDashedMousePointer,
  Undo2,
  X,
} from 'lucide-react'
import { brushBlockReason } from './state/fill.ts'
import { BrushEditing, sampleBrushColor } from './engine/brushEditing'
import { BrushOptions } from './ui/BrushOptions'
import { BrushCursor } from './ui/BrushCursor'
import { toolCursors } from './ui/toolCursors'
import { isBrushTool } from './state/brush'
import { useBrush } from './ui/useBrush'
import { recoverPointerCapture } from './ui/pointerCapture'
import { ApiError } from '../api/transport.ts'
import {
  DarkroomSelect,
  type SelectOption,
} from '../creative-canvas/components/DarkroomSelect.tsx'
import { hasOpenDarkroomSelect } from '../creative-canvas/components/darkroomSelectState.ts'
import { currentAccount, type CanvasNode } from '../creative-canvas/editor/api.ts'
import {
  mediaTicket,
  readMediaImage,
  uploadGenerated,
} from '../creative-canvas/editor/media.ts'
import {
  batchGetImageManifests,
  exportImageDocument,
  generateLayerID,
  issueImageTileTickets,
  readImageRevision,
  uploadTilesAndCreateManifest,
  type ImageCanvas,
  type ImageLayer,
  type ImageManifest,
  type ImageState,
  type PreparedUploadTile,
} from './api.ts'
import {
  blendModeCode,
  blendRgbCpu,
  neutralFillForBlendMode,
} from './engine/blendModes.ts'
import {
  ImageCompositor,
  cropPreviewExtent,
  type CompositorLayer,
  type CompositorManifest,
  type CompositorScene,
  type CompositorTelemetry,
  type ViewportCamera,
} from './engine/compositor.ts'
import {
  acquireSharedImageGpuDevice,
  probeWebGpuEnvironment,
  releaseSharedImageGpuDevice,
  type ImageGpuDevice,
} from './engine/device.ts'
import {
  ImageExportError,
  runStripedExport,
  type ExportPipelineOptions,
  type ExportPipelineResult,
} from './engine/export.ts'
import {
  intersectRect,
  unionRect,
  relativeTransform,
  type AffineTransform,
  type IntRect,
} from './engine/geometry.ts'
import {
  readPerformanceMode,
  writePerformanceMode,
  type PerformanceModePreference,
  type TierBudget,
} from './engine/profile.ts'
import { WebGL2ReadOnlyPreview } from './engine/webgl2Preview.ts'
import { bindTransformViewport, openImageDocument } from './session.ts'
import {
  MAX_IMAGE_LAYERS,
  type ImageOperation,
  type LayerPatch,
} from './state/apply.ts'
import {
  awaitingFirstImage, checkImageSize, droppedImage, fitZoom, placementOps,
  layerTransform, originalSize, placementRect, placementTransform, planTransform, sampledSource, samplingPlan, type Placement, type PlacementPreview,
} from './state/placement.ts'
import { importSourceFor, withImageTiles, type DecodedTileBatch, type DecodedTileSlice } from './state/imageDecode.ts'
import {
  isEditableEventTarget,
  mac,
  resolveImageShortcut,
  shortcutLabel,
  type ImageToolID,
} from './state/keymap.ts'
import {
  buildRecoveredOpfsCommitArgs,
  isCompleteOpfsOperation,
  resolveTabSessionID,
  type ImageSession,
  type ImageSessionSnapshot,
  UNDO_DEPTH,
  warmImageSnapshot,
} from './state/session.ts'
import {
  ExportDialog,
  type ExportDialogFailure,
  type ExportRequestParams,
} from './ui/ExportDialog.tsx'
import { EditFrame } from './ui/EditFrame.tsx'
import { ValueControl } from './ui/ValueControl'
import { TransformOptions } from './ui/GeometryOptions.tsx'
import { SelectionOptions, ToolGroup } from './ui/SelectionOptions.tsx'
import {
  planLayerMerge, clipToggleError, neighbor,
  type LayerDirection, type LayerDrop,
} from './state/layerStack.ts'
import { layerCommand, type LayerEdit } from './state/editPlan.ts'
import { LayerFocusHistory, reconcileFocus, singleLayer, type LayerFocus } from './state/layerFocus.ts'
import { isMarquee, useSelection } from './ui/useSelection.ts'
import { resolveToolShortcut } from './state/editOperations.ts'
import { useFill } from './ui/useFill.ts'
import { ColorSwatches, FillDialog, FillOptions } from './ui/FillOptions.tsx'
import { coverageAt, maskTiles, type SelectOp, type MaskSelectionTile } from './state/selection.ts'
import type { ImageMaskProperties } from './api.ts'
import { SelectionOverlay } from './ui/SelectionOverlay.tsx'
import { CropOptions, CropProperties } from './ui/CropOptions.tsx'
import { cropAspect, defaultCropPreview, freeCrop, nextGuide } from './state/crop.ts'
import {
  constrainedMove, cropSize, drawCrop, handles, resizeCrop, resizeTransform,
  rotateDraft, rotationCursor, scaleBy, snapCropEdges, type Handle, type Point,
} from './state/boxGestures.ts'
import { movableLayer, moveDelta, selectionOutlines, type LayerMove } from './state/layerPick.ts'
import { usePlacementMedia } from './ui/usePlacementMedia.ts'
import { HistoryDrawer } from './ui/HistoryDrawer.tsx'
import { adjustmentLabel, defaultAdjustment, sameAdjustment, type Adjustment, type AdjustmentType } from './state/adjustment'
import type { AdjustmentHistogram } from './engine/adjustment'
import { LayerDock, LayerValue, type LayerPreview } from './ui/LayerDock.tsx'
import {
  promoteImagePanel,
  readImageLayout,
  resolveImageLayout,
  writeImageLayout,
  type ImageCompetingPanel,
  type ImageDrawerKind,
  type ImageLayout,
} from './ui/layout.ts'
import { NewLayerDialog, type NewLayerSubmit } from './ui/NewLayerDialog.tsx'
import type { DraftCandidate } from './state/localPixels.ts'
import { PerformanceSettingsDialog } from './ui/PerformanceSettingsDialog.tsx'
import { PlaceImageDialog } from './ui/PlaceImageDialog.tsx'
import { prepareUploadTiles } from './workers/tileTasks.ts'
import type { TileWorkerPool } from './workers/pool.ts'
import { decodeAndVerifyPng, StreamingPngEncoder } from './workers/pngCodec.ts'
import { EXPORT_MAX_BYTES, TILE_EDGE_DEFAULT, type OpfsDirtyOpMeta } from './workers/protocol.ts'
import { RunDrawer } from './ui/RunDrawer.tsx'
import { comparisonImage, useImageRun } from './ui/useImageRun.ts'
import { RunComparison } from './ui/RunComparison.tsx'
import { runSummary } from './state/runChanges.ts'
import { ConflictReview } from './ui/ConflictReview.tsx'
import type { HistoryBlock } from './state/undo.ts'
import type { ImageRunPage, ImageResolutionStart } from './api.ts'
import type { ImageRunNotice } from '../creative-canvas/editor/AgentImage.tsx'
import './image.css'

export type ImageEditorProps = {
  documentID: string
  canvasID: string
  nodeID: string
  canvasNodes: readonly CanvasNode[]
  documentNode?: CanvasNode
  imageRun?: ImageRunNotice | null
  agentOpen?: boolean
  onToggleAgent?: (next?: boolean) => void
  onAgentParkedChange?: (parked: boolean) => void
  agentState?: 'run' | 'wait'
  onRenameNode?: (title: string) => void
  onPreviewPublished?: () => void
  onExported?: (nodeID: string) => void
  onFocusExportedNode?: (nodeID: string) => void
  onClose: () => void
}

const marquees=[{id:'rect',label:'矩形选框',icon:SquareDashed},{id:'ellipse',label:'椭圆选框',icon:CircleDashed}] as const

const toneTools = [
  { id: 'dodge', label: '减淡', icon: Sun },
  { id: 'burn', label: '加深', icon: Moon },
] as const
const paintTools = [
  {id:'bucket',label:'油漆桶',icon:PaintBucket},
  {id:'gradient',label:'渐变',icon:Blend},
] as const
const IMAGE_TOOLS: readonly {
  id: ImageToolID
  label: string
  shortcut: string
  icon: typeof Move
}[] = [
  { id: 'move', label: '移动图层', shortcut: 'V', icon: Move },
  {
    id: 'transform',
    label: '自由变换',
    shortcut: 'Ctrl+T / Shift+T',
    icon: SquareDashedMousePointer,
  },
  { id: 'rect', label: '矩形选框', shortcut: 'M', icon: SquareDashed },
  { id: 'lasso', label: '套索', shortcut: 'L', icon: Lasso },
  { id: 'crop', label: '裁切 / 画布尺寸', shortcut: 'C', icon: Crop },
  { id: 'eyedropper', label: '吸管', shortcut: 'I', icon: Pipette },
  { id: 'brush', label: '画笔', shortcut: 'B', icon: Brush },
  { id: 'eraser', label: '橡皮擦', shortcut: 'E', icon: Eraser },
  { id: 'bucket',label:'油漆桶',shortcut:'G',icon:PaintBucket },
  { id: 'dodge', label: '减淡', shortcut: 'O', icon: Sun },
  { id: 'hand', label: '抓手（空格临时平移）', shortcut: 'H / Space', icon: Hand },
  { id: 'zoom', label: '缩放视图', shortcut: 'Z', icon: Search },
]

const ZOOM_PRESET_OPTIONS: readonly SelectOption<string>[] = [
  { value: 'fit', label: '适应视口' },
  { value: '0.25', label: '25%' },
  { value: '0.5', label: '50%' },
  { value: '1', label: '100%' },
  { value: '2', label: '200%' },
  { value: '4', label: '400%' },
]

const ZERO = { x: 0, y: 0 }

const clampZoom = (z: number) => Math.max(0.001, Math.min(16, z))
const EMPTY_MANIFESTS: ReadonlyMap<string, ImageManifest> = new Map()

function transformChanged(layer: ImageLayer, draft: AffineTransform): boolean {
  const start = layerTransform(layer)
  return draft.tx !== 0 || draft.ty !== 0 || draft.pivotX !== start.pivotX || draft.pivotY !== start.pivotY ||
    draft.scaleX !== start.scaleX || draft.scaleY !== start.scaleY || draft.rotationRad !== start.rotationRad
}

function transformWorld(layer: ImageLayer): IntRect {
  const b = layer.transform_source?.pixel_bounds ?? layer.pixel_bounds
  return { ...b, x: layer.offset_x + b.x, y: layer.offset_y + b.y }
}

function maskDelta(layer: ImageLayer, draft: AffineTransform): AffineTransform {
  const start = layerTransform(layer)
  const src = transformWorld(layer)
  const prev = planTransform(src, start).transform
  const next = planTransform(src, draft).transform
  return relativeTransform(prev, next)
}

function previewAdjustment(scene: CompositorScene, id: string, patch: Partial<CompositorLayer>): CompositorScene {
  return { ...scene, layers: scene.layers.map(l => l.id === id ? { ...l, ...patch } : l) }
}

function toCompositorScene(
  state: ImageState,
  manifests: ReadonlyMap<string, ImageManifest>,
  revisionEpoch: number,
  movePreview: { layerID: string; dx: number; dy: number } | null,
): CompositorScene {
  // Snapshot the directory, preserving immutable manifest identities so the
  // compositor can reuse each tile-coordinate index throughout a gesture.
  const layers: CompositorLayer[] = state.layers.map((l) => {
    const dx = movePreview && movePreview.layerID === l.id ? movePreview.dx : 0
    const dy = movePreview && movePreview.layerID === l.id ? movePreview.dy : 0
    const recipe = l.transform_source?.sampling && samplingPlan(l.transform_source)
    const ox = l.offset_x + dx, oy = l.offset_y + dy
    // The source in a viewport scene is positioned at the layer offset.
    // Shift its pivot and its destination independently for placed or moved layers.
    const deferred = recipe && {
      root: JSON.stringify(recipe),
      transform: { ...recipe.transform,
        pivotX: recipe.transform.pivotX + ox - recipe.offset_x,
        pivotY: recipe.transform.pivotY + oy - recipe.offset_y,
        tx: recipe.transform.tx + l.pixel_bounds.x - recipe.output.x + recipe.offset_x,
        ty: recipe.transform.ty + l.pixel_bounds.y - recipe.output.y + recipe.offset_y },
    }
    return {
      recipe, deferred, clipped: l.clipped,
      adjustment: l.adjustment,
      id: l.id,
      kind: l.kind,
      parent_id: l.parent_id,
      order: l.order,
      visible: l.visible,
      blend_mode: l.blend_mode,
      opacity: l.opacity,
      fill_opacity: l.fill_opacity,
      offset_x: l.offset_x + dx,
      offset_y: l.offset_y + dy,
      pixel_bounds: l.pixel_bounds,
      manifest_root_id: l.manifest_root_id,
      mask: l.mask
        ? {
            manifest_root_id: l.mask.manifest_root_id,
            enabled: l.mask.enabled,
            density: l.mask.density,
            feather: l.mask.feather,
            default_fill: l.mask.default_fill,
          }
        : undefined,
    }
  })
  return {
    revisionEpoch,
    canvasWidth: state.canvas.width,
    canvasHeight: state.canvas.height,
    layers,
    manifests: new Map(manifests),
  }
}

async function readCompositeTiles(
  compositor: ImageCompositor, subScene: CompositorScene, rect: IntRect, guard: () => void,
) {
  // Stream directly into the final tile buffers. Keep one short strip
  // and one tile row in progress, even for a wide non-destructive crop.
  const { width, height } = rect
  const tiles: ReturnType<typeof sliceRgbaIntoTiles> = []
  const edge = TILE_EDGE_DEFAULT
  for (let top = 0; top < height; top += edge) {
    const h = Math.min(edge, height - top)
    const row = Array.from({ length: Math.ceil(width / edge) }, (_, tx) => {
      const w = Math.min(edge, width - tx * edge)
      return { tx, ty: top / edge, width: w, height: h, pixels: new Uint8Array(w * h * 4) }
    })
    for (let y = 0; y < h; y += 64) {
      guard()
      const rows = Math.min(64, h - y)
      const docY = rect.y + top + y
      const band = await compositor.readbackCompositedBand(
        subScene, docY, rows, subScene.canvasWidth, subScene.canvasHeight, undefined,
        { x: rect.x, y: docY, width, height: rows },
      )
      for (const tile of row) {
        for (let i = 0; i < rows; ++i) {
          const start = (i * width + tile.tx * edge) * 4
          tile.pixels.set(band.subarray(start, start + tile.width * 4), (i + y) * tile.width * 4)
        }
      }
    }
    for (const tile of row) {
      for (let i = 3; i < tile.pixels.length; i += 4) {
        if (tile.pixels[i]) {
          tiles.push(tile)
          break
        }
      }
    }
  }
  return tiles
}

function sliceRgbaIntoTiles(
  rgba: Uint8Array,
  width: number,
  height: number,
  tileEdge = TILE_EDGE_DEFAULT,
): { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] {
  const tilesX = Math.ceil(width / tileEdge)
  const tilesY = Math.ceil(height / tileEdge)
  const out: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] = []
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const w = Math.min(tileEdge, width - tx * tileEdge)
      const h = Math.min(tileEdge, height - ty * tileEdge)
      const pixels = new Uint8Array(w * h * 4)
      let nonEmpty = false
      for (let row = 0; row < h; row++) {
        const srcOff = ((ty * tileEdge + row) * width + tx * tileEdge) * 4
        const slice = rgba.subarray(srcOff, srcOff + w * 4)
        pixels.set(slice, row * w * 4)
        if (!nonEmpty) {
          for (let i = 3; i < slice.length; i += 4) {
            if (slice[i]! !== 0) {
              nonEmpty = true
              break
            }
          }
        }
      }
      if (nonEmpty) {
        out.push({ tx, ty, width: w, height: h, pixels })
      }
    }
  }
  return out
}

function solidFillTiles(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
  tileEdge = TILE_EDGE_DEFAULT,
): { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] {
  const tilesX = Math.ceil(width / tileEdge)
  const tilesY = Math.ceil(height / tileEdge)
  const cache = new Map<string, Uint8Array>()
  const makeSolid = (w: number, h: number) => {
    const k = `${w}x${h}`
    const hit = cache.get(k)
    if (hit) return hit
    const buf = new Uint8Array(w * h * 4)
    for (let i = 0; i < buf.length; i += 4) {
      buf[i] = rgba[0]
      buf[i + 1] = rgba[1]
      buf[i + 2] = rgba[2]
      buf[i + 3] = rgba[3]
    }
    cache.set(k, buf)
    return buf
  }
  const out: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] = []
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const w = Math.min(tileEdge, width - tx * tileEdge)
      const h = Math.min(tileEdge, height - ty * tileEdge)
      out.push({ tx, ty, width: w, height: h, pixels: makeSolid(w, h) })
    }
  }
  return out
}

async function collectLocalTiles(batches: AsyncIterable<DecodedTileBatch>): Promise<DecodedTileSlice[]> {
  const tiles: DecodedTileSlice[] = []
  for await (const batch of batches) tiles.push(...batch.tiles)
  return tiles
}

async function encodeAndUploadTiles(args: {
  account: string
  documentID: string
  pool: TileWorkerPool
  compositor: ImageCompositor | null
  session: ImageSession
  bounds: { x: number; y: number; width: number; height: number }
  tileEdge?: 256 | 512
  operationID?: string
  tiles: readonly { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[]
  onStatus?: (message: string) => void
  saveOpfsDirty?: boolean
  opfsMeta?: OpfsDirtyOpMeta
}): Promise<{
  manifestID: string
  manifest: ImageManifest
  opfsOperationID?: string
}> {
  const {
    account,
    documentID,
    pool,
    compositor,
    session,
    bounds,
    tileEdge,
    operationID,
    tiles,
    saveOpfsDirty,
    opfsMeta,
  } = args
  const resolvedTileEdge: 256 | 512 =
    tileEdge === 256 || opfsMeta?.tileEdge === 256 ? 256 : 512
  const prepared = await prepareUploadTiles(pool, tiles, (done, total) => {
    args.onStatus?.(done === total ? '正在检查已有分块…' : `正在编码图片 · ${done} / ${total}`)
  })

  let opfsOperationID: string | undefined
  if (saveOpfsDirty && prepared.length > 0) {
    opfsOperationID = operationID ?? opfsMeta?.commandID ?? crypto.randomUUID()
    const tilePayloads = prepared.map((p) => ({ tileKey: `${p.tx},${p.ty}`, wire: p.wire }))
    const metaWithCompleteness: OpfsDirtyOpMeta | undefined = opfsMeta
      ? {
          ...opfsMeta,
          tileEdge: resolvedTileEdge,
          commandID: opfsMeta.commandID ?? opfsOperationID,
          clientCreatedAt: opfsMeta.clientCreatedAt ?? new Date().toISOString(),
          expectedTileKeys:
            opfsMeta.expectedTileKeys && opfsMeta.expectedTileKeys.length > 0
              ? opfsMeta.expectedTileKeys
              : tilePayloads.map((p) => p.tileKey),
          complete: true,
        }
      : undefined
    await session.writeOpfsDirtyTiles(opfsOperationID, tilePayloads, metaWithCompleteness)
  }

  const uploaded = await uploadTilesAndCreateManifest({
    account,
    documentID,
    bounds,
    format: 'rgba8',
    tileEdge: resolvedTileEdge,
    tiles: prepared,
    onProgress: (done, total) => {
      args.onStatus?.(done === total ? '正在校验并保存图片…' : `正在上传图片 · ${done} / ${total}`)
    },
  })

  session.registerManifest(uploaded.manifestID, uploaded.manifest)
  if (compositor) {
    for (const t of tiles) {
      const id = uploaded.tileIDByCoord.get(`${t.tx},${t.ty}`)
      if (id) {
        compositor.putLocalTilePixels(id, t.pixels, t.width, t.height, 'rgba8')
      }
    }
  }

  return {
    manifestID: uploaded.manifestID,
    manifest: uploaded.manifest,
    opfsOperationID,
  }
}

function cpuCompositeOver(
  bottom: readonly [number, number, number, number],
  top: readonly [number, number, number, number],
  mode: number,
  opacity: number,
  fillOpacity = 1,
): [number, number, number, number] {
  const br = bottom[0] / 255
  const bg = bottom[1] / 255
  const bb = bottom[2] / 255
  const ba = bottom[3] / 255
  const sr = top[0] / 255
  const sg = top[1] / 255
  const sb = top[2] / 255
  const sa = top[3] / 255
  const specialFill = mode === 4 || mode === 5 || mode === 9 || mode === 10 || mode === 15 || mode === 16 || mode === 18 || mode === 19
  const a = sa * opacity * (specialFill ? 1 : fillOpacity)
  const blended = blendRgbCpu([br, bg, bb], [sr, sg, sb], mode)
  const outA = a + ba * (1 - a)
  if (outA <= 1e-6) {
    return [bottom[0], bottom[1], bottom[2], 0]
  }
  const ch = (b: number, s: number, m: number) =>
    Math.round(Math.max(0, Math.min(1, (a * (1 - ba) * s + a * ba * m + (1 - a) * ba * b) / outA)) * 255)
  return [
    ch(br, sr, blended[0]),
    ch(bg, sg, blended[1]),
    ch(bb, sb, blended[2]),
    Math.round(Math.max(0, Math.min(1, outA)) * 255),
  ]
}

export type ImageEditorDebugHandle = {
  getTelemetry(): CompositorTelemetry | null
  getLayout(): ImageLayout
  getGpuMode(): 'initializing' | 'webgpu' | 'unavailable'
  getDeviceLost(): boolean
  getSessionRevision(): string | null
  getTabSessionID(): string | null
  resolveTabSessionIDDirect(): string
  getLastPreviewError(): string | null
  verifyR24LowTierMultiLayerScaledPreview(): Promise<{
    poolLimitBytes: number
    peakPoolBytes: number
    firstStripMaxAbsDiff: number
    previewWidth: number
    previewHeight: number
    previewNonTransparentPixels: number
    wide32x8Width: number
    wide32x8Height: number
    wide32x8NonTransparentPixels: number
    wide32x8MaxAbsDiff: number
    wide2x1NonTransparentPixels: number
    wide2x1MaxAbsDiff: number
  }>
  verifyR25FailureRecoveryZeroLeak(): Promise<{
    parallelFailureRejected: boolean
    pinnedBytesAfterParallelFailure: number
    nestedGroupsRejected: boolean
    scratchBytesAfterFailure: number
    bufferBytesAfterFailure: number
    retryRedPixel: number[]
    validationErrors: string[]
  }>
  verifyR26TileEdge256Transform(): Promise<{
    tileEdge: number
    tileCount: number
    maxTileEdge: number
    uploadedTileEdge: number
  }>
  verifyR27MotionFallbackNoPrematureHd(): Promise<{
    previewModeOnMotionFrame: string
    previewModeAfterSettle: string
    hdTilesUploaded: number
  }>
  getStrokeTrace(): ReturnType<ImageSession['strokeTrace']>
  getSessionSummary(): {
    pendingStrokes: number
    revision: string | null
    statusKind: string
    renderedTransforms: number
    draftDurable: boolean
    notice: string | null
    conflictNotice: string | null
    recoveredOpfsCount: number
    pixelUsage: ImageSessionSnapshot['pixelUsage']
    layerCount: number
    canvasWidth: number
    canvasHeight: number
  } | null
  setCamera(camera: ViewportCamera): void
  setPreference(mode: PerformanceModePreference): void
  evictGpuTiles(): void
  simulateDeviceLoss(): void
  reconnectGpu(): Promise<void>
  runExport(options: Omit<ExportPipelineOptions, 'scene'>): Promise<ExportPipelineResult>
  benchmarkPanZoom(steps?: number, includeDistantSwap?: boolean): Promise<{
    frames: number
    rafP95Ms: number
    rafAvgFps: number
    steadyRafP95Ms: number
    steadyRafFps: number
    gpuSubmitP95Ms: number
    hdConvergenceMs: number | null
    hdConvergenceP95Ms: number
    hdConvergenceSamples: readonly number[]
    hdTilesDecoded: number
    rafIntervalsMs: number[]
  }>
  verifyGpuValidationAndPixels(): Promise<{
    validationErrors: string[]
    redPixelViewport: number[]
    redPixelExport: number[]
    twoLayerMaxAbsDiffViewport: number
    twoLayerMaxAbsDiffExport: number
    isolatedGroupMaxAbsDiffViewport: number
    isolatedGroupMaxAbsDiffExport: number
  }>
  verifyLowTierStripExportAndStrictAbort(): Promise<{
    totalUniqueTileBytes: number
    poolLimitBytes: number
    peakPoolBytes: number
    firstStripMaxAbsDiff: number
    middleBoundaryStripMaxAbsDiff: number
    lastStripMaxAbsDiff: number
    missingTileAborted: boolean
    missingTileError: string
  }>
  verifyBelowCacheAndScissor(): Promise<{
    hitsAfterTopEdit: number
    partialUpdatesAfterTopEdit: number
    topEditMaxAbsDiff: number
    missesAfterBottomEdit: number
    bottomEditMaxAbsDiff: number
    peakPoolBytes: number
    poolBreakdown: CompositorTelemetry['poolBreakdown']
  }>
  verifyRealCompositorLosslessExport(): Promise<{
    png1Bytes: number
    png2Bytes: number
    decodedPairMaxAbsDiff: number
    decodedVsGpuMaxAbsDiff: number
    transparentRgbPreserved: boolean
  }>
  stageUncommittedOpfsEdit(layerID: string, rgba: [number, number, number, number]): Promise<{
    operationID: string
    tabSessionID: string
    dirtyCount: number
  }>
  listOpfsDirtyForCurrentTab(): Promise<{ tabSessionID: string; count: number; operationIDs: string[] }>
  verifyCrossTileTransform(): Promise<{ maxAbsDiff: number }>
  verifyCrossMipInvalidation(): Promise<{ maxAbsDiff: number; scaledBoundary: number[] }>
  verifyOpfsDeviceLossRebuild(): Promise<{ maxAbsDiff: number; opfsRecovered: number; staleEpochRejected: boolean }>
  forceWebGpuUnavailable(reason?: string): void
}

declare global {
  interface Window {
    __imageEditorDebug?: ImageEditorDebugHandle
  }
}

export default function ImageEditor({
  documentID,
  canvasID,
  nodeID,
  canvasNodes,
  documentNode,
  imageRun,
  agentOpen = false,
  onToggleAgent,
  onAgentParkedChange,
  agentState,
  onRenameNode,
  onPreviewPublished,
  onExported,
  onFocusExportedNode,
  onClose,
}: ImageEditorProps) {
  const account = currentAccount() ?? ''
  const rootRef = useRef<HTMLElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)

  const [windowWidth, setWindowWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  )
  const savedLayout = useMemo(
    () => readImageLayout(typeof window !== 'undefined' ? window.localStorage : undefined),
    [],
  )
  const [dockWant, setDockWant] = useState(true)
  const [dockWidthWant, setDockWidthWant] = useState(savedLayout.dockWidth)
  const [propsRatio, setPropsRatio] = useState(savedLayout.propsRatio)
  const [drawerKind, setDrawerKind] = useState<ImageDrawerKind>(null)
  const [panelOrder, setPanelOrder] = useState<ImageCompetingPanel[]>(['dock', 'agent', 'drawer'])

  const [perfPreference, setPerfPreference] = useState<PerformanceModePreference>(() =>
    readPerformanceMode(typeof window !== 'undefined' ? window.localStorage : undefined),
  )
  const [gpuMode, setGpuMode] = useState<'initializing' | 'webgpu' | 'unavailable'>('initializing')
  const [gpuUnavailableReason, setGpuUnavailableReason] = useState<string | null>(null)
  const [adapterSummary, setAdapterSummary] = useState('')
  const [budget, setBudget] = useState<TierBudget | null>(null)
  const [telemetry, setTelemetry] = useState<CompositorTelemetry | null>(null)
  const [deviceLostInfo, setDeviceLostInfo] = useState<{
    message: string
    nextTier: string
  } | null>(null)

  const [sessionSnap, setSessionSnap] = useState<ImageSessionSnapshot | null>(() =>
    warmImageSnapshot(account, documentID),
  )
  const [tool, setTool] = useState<ImageToolID>('move')
  const [spacePressed, setSpacePressed] = useState(false)
  const [histogram, setHistogram] = useState<{ id: string; bins: AdjustmentHistogram | null } | null>(null)
  const [layerPreview, setLayerPreview] = useState<LayerPreview | null>(null)
  const [maskPreview,setMaskPreview]=useState<{layer:ImageLayer;patch:ImageMaskProperties}|null>(null)
  const [focus, setFocus] = useState(() => reconcileFocus(singleLayer(null), sessionSnap?.projected?.layers ?? [], []))
  const { id: selectedID, ids: selectedIDs } = focus
  const focusRef = useRef(focus)
  const focusLayers = useCallback((next: LayerFocus) => {
    focusRef.current = next
    setFocus(next)
  }, [])
  const [manualCamera, setCamera] = useState<ViewportCamera | null>(null)
  const beforeCropCamera = useRef<ViewportCamera | null>(null)
  const [viewportSize, setViewportSize] = useState({ width: 800, height: 600 })
  const [pointerLocal, setPointerLocal] = useState<Point | null>(null)

  const [autoSelect, setAutoSelect] = useState(true)
  const pendingPick = useRef<AbortController | null>(null)
  const cancelPick = useCallback(() => {
    pendingPick.current?.abort()
    pendingPick.current = null
  }, [])
  const [movePreview, setMovePreview] = useState<{ layerID: string; dx: number; dy: number } | null>(null)
  const [transformDraft, setTransformDraft] = useState<AffineTransform | null>(null)
  const [cropDraft, setCropDraft] = useState<IntRect | null>(null)
  const [linked, setLinked] = useState(true)
  const [cropConstraint, setCropConstraint] = useState(freeCrop)
  const [cropPreview, setCropPreview] = useState(defaultCropPreview)
  const [cropPpi, setCropPpi] = useState(72)
  const [cropPan, setCropPan] = useState(ZERO)
  const [deleteCroppedPixels, setDeleteCroppedPixels] = useState(false)

  const [newLayerOpen, setNewLayerOpen] = useState(false)
  const [sourcePreview, setSourcePreview] = useState<string | null>(null)
  const [placementDraft, setPlacement] = useState<Placement | null>(null)
  const remoteMedia = usePlacementMedia(placementDraft?.remote)
  const placement = useMemo(() => {
    const full = remoteMedia.original
    if (!placementDraft || !full || (placementDraft.width === full.width && placementDraft.height === full.height)) {
      return placementDraft
    }
    // Older media metadata can predate orientation correction. Retain the chosen
    // centre, scale and angle, but always commit the actual decoded pixel extent.
    const size = { width: full.width, height: full.height }
    return { ...placementDraft, ...size, canvas: placementDraft.first ? size : placementDraft.canvas }
  }, [placementDraft, remoteMedia.original])
  const placementBlob = placement?.blob ?? remoteMedia.original?.blob
  const placementURL = placement?.url ?? remoteMedia.original?.url ?? remoteMedia.previewURL
  const waitingForOriginal = Boolean(placement?.remote && !placementBlob)
  const placingRef = useRef(false)
  const [draggingFile, setDraggingFile] = useState(false)
  const [placeOpen, setPlaceOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [busyNotice, setBusyNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!busyAction) return
    const timer = window.setTimeout(() => setBusyNotice(busyAction), 400)
    return () => {
      window.clearTimeout(timer)
      setBusyNotice(null)
    }
  }, [busyAction])
  const [actionError, setActionError] = useState<string | null>(null)

  const [exportBusy, setExportBusy] = useState(false)
  const [exportProgress, setExportProgress] = useState<string | null>(null)
  const [exportFailure, setExportFailure] = useState<ExportDialogFailure | null>(null)
  const [trustedWriteback, setTrustedWriteback] = useState<{
    contentRevisionID: string
    dataRevision: string
  } | null>(null)

  const [viewRun, setViewRun] = useState<string | null>(null)
  const [tracking, setTracking] = useState<string | null>(null)
  const [review, setReview] = useState<{ start: ImageResolutionStart; blocked?: HistoryBlock }>()
  const [comparison, setComparison] = useState<{
    scene: CompositorScene; label: string; original: ViewportCamera; plan: string
  } | null>(null)
  const comparing = useRef<AbortController | null>(null)
  const runID = drawerKind === 'run' ? viewRun : tracking
  const run = useImageRun(documentID, runID, drawerKind === 'run' ? sessionSnap?.base?.revision : undefined)
  useEffect(() => {
    if (tracking && run.plan?.run_id === tracking && !run.plan.pending_count && !agentState) setTracking(null)
  }, [tracking, run.plan, agentState])
  const runningLayers = useMemo(() => run.plan && runSummary(run.plan).active, [run.plan])
  const openRun = useCallback((id: string) => {
    setViewRun(id)
    setDrawerKind('run')
    setPanelOrder(order => promoteImagePanel(order, 'drawer'))
  }, [])
  useEffect(() => {
    if (imageRun?.documentID !== documentID) return
    if (imageRun.open) openRun(imageRun.runID)
    else setTracking(imageRun.runID)
  }, [imageRun, documentID, openRun])
  useEffect(() => () => comparing.current?.abort(), [runID, drawerKind, documentID])

  const [previewRevision, setPreviewRevision] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<ImageState | null>(null)
  const [previewManifests, setPreviewManifests] = useState<ReadonlyMap<string, ImageManifest> | null>(null)
  const [loadingRevision, setLoadingRevision] = useState<string | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)

  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(documentNode?.metadata.title || '图像文档')

  const gpuRef = useRef<ImageGpuDevice | null>(null)
  const poolRef = useRef<TileWorkerPool | null>(null)
  const [unsavedAdjustment, setUnsavedAdjustment] = useState<Adjustment | null>(null)
  const adjustmentStart = useRef<{ id: string; rev?: string; source: Adjustment } | null>(null)
  const adjustmentView = useRef<{ id: string; patch: Partial<CompositorLayer> } | null>(null)
  const viewportScene = useRef<CompositorScene | null>(null)
  const compositorRef = useRef<ImageCompositor | null>(null)
  const brushRef = useRef<BrushEditing | null>(null)
  const confirmedBake = useRef<string | null>(null)
  const webgl2Ref = useRef<WebGL2ReadOnlyPreview | null>(null)
  const sessionRef = useRef<ImageSession | null>(null)
  const replayingOpfsIDsRef = useRef<Set<string>>(new Set())
  const firstImportStartedRef = useRef<string | null>(null)
  const idlePreview = useRef<AbortController | null>(null)
  const lastPreviewErrorRef = useRef<string | null>(null)
  const [gesture, setGesture] = useState<{ kind: string; cursor?: string } & Point | null>(null)
  const dragRef = useRef<{
    pointerId: number
    kind: 'pan' | 'move' | 'transform-move' | 'transform-scale' | 'transform-rotate' | 'crop-move' | 'crop-handle' | 'crop-draw'
    startClientX: number
    startClientY: number
    startCamera: ViewportCamera
    move?: LayerMove
    startTransform?: AffineTransform
    startCrop?: IntRect
    handle?: Handle
    origin?: Point
    last?: Point
    cursor?: string
    cropPan?: Point
  } | null>(null)

  // Responsive Locked Layout 01 resolution.
  const layout = useMemo(
    () =>
      resolveImageLayout({
        windowWidth,
        dockWant,
        dockWidthWant,
        agentWant: agentOpen,
        drawerKind,
        panelOrder,
      }),
    [windowWidth, dockWant, dockWidthWant, agentOpen, drawerKind, panelOrder],
  )

  useEffect(() => {
    onAgentParkedChange?.(layout.agentParked)
  }, [layout.agentParked, onAgentParkedChange])

  useEffect(() => {
    if (agentOpen) {
      setPanelOrder((prev) => promoteImagePanel(prev, 'agent'))
    }
  }, [agentOpen])

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Track viewport element size for accurate screen <-> doc math.
  useEffect(() => {
    const el = viewportRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const width = Math.max(1, el.clientWidth)
      const height = Math.max(1, el.clientHeight)
      setViewportSize(prev => prev.width === width && prev.height === height ? prev : { width, height })
    }
    update()
    const obs = new ResizeObserver(update)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Active document state (either live projected or read-only history preview).
  const activeState = previewState ?? sessionSnap?.projected ?? null
  const activeManifests = previewManifests ?? sessionSnap?.manifests ?? EMPTY_MANIFESTS
  const awaitingImage = awaitingFirstImage(sessionSnap?.base ?? null, activeState)
  const importingSource = Boolean(activeState?.source_origin && sessionSnap?.base?.revision === '1' &&
    !activeState.layers.length)
  const pendingDraft = Boolean(sessionSnap?.draftCandidates.length)
  const interactionLocked = Boolean(placement || busyAction || importingSource || pendingDraft || conflictOpen)
  const localSave = sessionSnap?.localSave
  const pendingSave = Boolean(sessionSnap?.pendingCount || sessionSnap?.pendingStrokes)
  const unsafeToLeave = Boolean(sessionSnap?.pendingStrokes || (localSave && !localSave.durable))
  const pendingSize = !activeState || (awaitingImage && !placement)
  const activeCanvas: ImageCanvas = placement?.first && activeState
    ? { ...activeState.canvas, width: placement.width, height: placement.height }
    : activeState?.canvas ?? { width: 1, height: 1, ppi: 72, color_space: 'srgb8' }
  const cropExtent = useMemo(() => tool === 'crop' && activeState
    ? cropPreviewExtent(activeState.canvas, activeState.layers) : undefined, [tool, activeState])
  const hasOverflow = Boolean(cropExtent &&
    (cropExtent.width > activeCanvas.width || cropExtent.height > activeCanvas.height))
  const revealable = hasOverflow && cropExtent && cropExtent.width <= 20000 && cropExtent.height <= 20000 &&
    cropExtent.width * cropExtent.height <= 10240 ** 2 ? cropExtent : null
  const camera = useMemo<ViewportCamera>(() => {
    if (manualCamera) return manualCamera
    const width = activeCanvas.width
    const height = activeCanvas.height
    // A far-away layer must not shrink the actual canvas to a speck.
    if (!cropExtent || cropExtent.width > 20000 || cropExtent.height > 20000) {
      return { zoom: fitZoom({ width, height }, viewportSize), panX: 0, panY: 0 }
    }
    const zoom = fitZoom(cropExtent, viewportSize)
    return {
      zoom,
      panX: ((width - cropExtent.width) / 2 - cropExtent.x) * zoom,
      panY: ((height - cropExtent.height) / 2 - cropExtent.y) * zoom,
    }
  }, [manualCamera, activeCanvas.width, activeCanvas.height, cropExtent, viewportSize])
  const ratio = cropAspect(cropConstraint)
  const nextPpi = cropConstraint.preset === 'pixels' ? cropPpi : activeCanvas.ppi
  const drawOnCanvas = Boolean(cropDraft && !hasOverflow && !ratio && !cropDraft.x && !cropDraft.y &&
    cropDraft.width === activeCanvas.width && cropDraft.height === activeCanvas.height)
  // Reframe the image under a stationary crop border. Keep this temporary pan
  // separate from view navigation so cancel restores the exact prior camera.
  const displayCamera = useMemo(() => !cropDraft || cropPan === ZERO ? camera : {
    ...camera, panX: camera.panX + cropPan.x * camera.zoom, panY: camera.panY + cropPan.y * camera.zoom,
  }, [camera, cropDraft, cropPan])
  const cameraRef = useRef<ViewportCamera>(camera)
  cameraRef.current = camera
  const activeCanvasRef = useRef<ImageCanvas>(activeCanvas)
  activeCanvasRef.current = activeCanvas
  const activeLayers = useMemo(() => activeState?.layers ?? [], [activeState])
  const isTrashed = Boolean(sessionSnap?.base?.trashed_at)
  const isReadOnly =
    pendingDraft || conflictOpen || isTrashed ||
    previewRevision !== null ||
    gpuMode !== 'webgpu' ||
    Boolean(deviceLostInfo) ||
    sessionSnap?.status.kind === 'loading' || sessionSnap?.status.kind === 'unavailable'

  const sel = useSelection(documentID, activeCanvas, tool, poolRef, sessionRef, setActionError)
  const { cancel: cancelSelection, reset: resetSelection, pair: pairSelection, value: selection } = sel
  useEffect(() => {
    if (isReadOnly) cancelSelection()
  }, [isReadOnly, cancelSelection])

  const activeLayer = useMemo(
    () => activeLayers.find((l) => l.id === selectedID) ?? null,
    [activeLayers, selectedID],
  )

  const editingMask = !!activeLayer?.mask && focus.mask

  const showHistogram = !deviceLostInfo && !editingMask && !cropDraft && !transformDraft && gpuMode === 'webgpu' &&
    (activeLayer?.adjustment?.type === 'curves' || activeLayer?.adjustment?.type === 'levels')
  const parameterTarget = activeLayer?.kind === 'adjustment' && !editingMask
  const canvasRevision = sessionSnap?.base?.unit_revs.canvas
  const previousCanvas = useRef(canvasRevision)
  useEffect(() => {
    const prev = previousCanvas.current
    previousCanvas.current = canvasRevision
    if (
      prev &&
      canvasRevision &&
      prev !== canvasRevision &&
      !sessionRef.current?.ownRevisions.has(Number(canvasRevision))
    ) {
      if (selection || sel.pending || sel.active.current) {
        sessionRef.current?.setNotice('画布已在别处更改，当前选区已清除')
      }
      resetSelection()
      setTransformDraft(null)
      setCropDraft(null)
      if (tool === 'transform' || tool === 'crop') setTool('move')
    }
  }, [canvasRevision, resetSelection, selection, sel.pending, sel.active, tool])
  const paint = useFill({
    tool,
    state: activeState,
    layer: activeLayer,
    mask: editingMask,
    selection,
    sessionRef,
    poolRef,
    compositorRef,
    blocked: isReadOnly || interactionLocked || pendingSize || sel.pending,
    setBusy: setBusyAction,
    error: setActionError,
  })
  const changePaint = (next: typeof paint.settings, changed?: 'foreground' | 'background') => {
    for (const channel of ['foreground', 'background'] as const) {
      if (channel === changed || next[channel] !== paint.settings[channel]) sessionRef.current?.clearSamples(channel)
    }
    paint.change(next)
  }
  const resetPaint = () => {
    sessionRef.current?.clearSamples()
    paint.reset()
  }
  const swapPaint = () => {
    sessionRef.current?.swapSamples()
    paint.swap()
  }
  const isPainting = tool === 'bucket' || tool === 'gradient'
  const paintPreview = paint.preview
  // The GPU read may finish after pointer-up. A different document, selected
  // tool, edit or newer pointer gesture supersedes that outstanding request.
  useEffect(() => cancelPick, [cancelPick, documentID, tool, autoSelect, activeLayers, isReadOnly, interactionLocked])

  // Remote refreshes and read-only revision previews carry no local gesture.
  const previousLayers = useRef(activeLayers)
  useLayoutEffect(() => {
    const next = reconcileFocus(focus, activeLayers, previousLayers.current)
    previousLayers.current = activeLayers
    if (next !== focus) focusLayers(next)
  }, [activeLayers, focus, focusLayers])

  const fitViewport = useCallback(() => setCamera(null), [])
  useEffect(() => {
    if (!placement && !unsafeToLeave) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
    }
  }, [placement, unsafeToLeave])
  useEffect(() => {
    const url = placement?.url
    if (url) return () => URL.revokeObjectURL(url)
  }, [placement])

  // Bind a warm session before the first paint. A cold GPU probe remains async.
  useLayoutEffect(() => {
    let cancelled = false
    let unbindViewport: (() => void) | undefined
    const { session, pool } = openImageDocument(documentID)
    poolRef.current = pool
    sessionRef.current = session
    session.attach()
    const flush = () => session.flushPending()
    window.addEventListener('pagehide', flush)
    setUnsavedAdjustment(null)
    setReview(undefined)
    setSessionSnap(session.snapshot())
    const bookmarks = new LayerFocusHistory(UNDO_DEPTH)
    const unsubSession = session.subscribe((next, change) => {
      if (cancelled) return
      if (change && next.projected) {
        cancelPick()
        focusLayers(bookmarks.project(focusRef.current, next.projected.layers, change))
      }
      // Preserve an in-progress candidate before a remote deletion or lock
      // unmounts the control and cancels pointer capture.
      const view = adjustmentView.current
      const start = adjustmentStart.current
      if (view?.patch.adjustment && start?.id === view.id && !sameAdjustment(start.source, view.patch.adjustment)) {
        const target = next.projected?.layers.find(l => l.id === view.id)
        if (!target || target.locked_all) {
          setUnsavedAdjustment(view.patch.adjustment)
          adjustmentStart.current = null
        }
      }
      setSessionSnap(next)
    })

    const gpu = acquireSharedImageGpuDevice()
    gpuRef.current = gpu
    const unsubGpu = gpu.subscribe((ev) => {
      if (cancelled) return
      if (ev.type === 'lost') {
        pool.bumpDeviceEpoch(ev.epoch)
        setDeviceLostInfo({ message: ev.message, nextTier: ev.nextTier })
      } else if (ev.type === 'restored') {
        pool.bumpDeviceEpoch(ev.epoch)
        pool.setWorkerCount(ev.budget.workerCount)
        setBudget(ev.budget)
        setDeviceLostInfo(null)
        if (session.pendingStrokes) session.retryLocal()
        void session.refreshRecoveredOpfsOps()
      } else if (ev.type === 'budget') {
        pool.setWorkerCount(ev.budget.workerCount)
        setBudget(ev.budget)
      }
    })

    const resolveTickets = async (tileIDs: readonly string[], signal?: AbortSignal): Promise<Map<string, string>> => {
      const tickets = await issueImageTileTickets(tileIDs, signal)
      const map = new Map<string, string>()
      for (const t of tickets) {
        map.set(t.tile_id, t.url)
      }
      return map
    }

    const setupGpu = async () => {
      try {
        if (!gpu.device) {
          const diag = await probeWebGpuEnvironment()
          if (cancelled) return
          if (!diag.available) {
            setGpuMode('unavailable')
            setGpuUnavailableReason(diag.message)
            return
          }
        }
        const init = await gpu.initialize(perfPreference)
        if (cancelled) return
        pool.bumpDeviceEpoch(init.epoch)
        pool.setWorkerCount(init.budget.workerCount)
        setBudget(init.budget)
        setAdapterSummary(
          init.probe.description ||
            `${init.probe.vendor || 'WebGPU'} · max2D ${init.probe.maxTextureDimension2D}`,
        )
        if (canvasRef.current) {
          let lastTelemetryPushMs = 0
          let lastTelemetryMode: CompositorTelemetry['previewMode'] | null = null
          let lastTelemetryTier: CompositorTelemetry['tier'] | null = null
          const compositor = new ImageCompositor({
            canvas: canvasRef.current,
            gpu,
            pool,
            accountID: account,
            resolveTickets,
            onTelemetry: (t) => {
              if (cancelled) return
              const now = performance.now()
              const stateChanged =
                t.previewMode !== lastTelemetryMode || t.tier !== lastTelemetryTier
              if (stateChanged || now - lastTelemetryPushMs >= 150) {
                lastTelemetryPushMs = now
                lastTelemetryMode = t.previewMode
                lastTelemetryTier = t.tier
                setTelemetry(t)
              }
            },
          })
          compositorRef.current = compositor
          compositor.onCameraChange = () => idlePreview.current?.abort()
          brushRef.current = new BrushEditing(session, compositor, gpu, error => {
            if (!cancelled) setActionError(error)
          })
          unbindViewport = bindTransformViewport(pool, compositor)
          const existingSnap = session.snapshot()
          if (existingSnap.projected) {
            compositor.setScene(
              toCompositorScene(
                existingSnap.projected,
                existingSnap.manifests,
                existingSnap.revisionEpoch || 1,
                null,
              ),
            )
            // The initial React camera still describes the 1 × 1 loading
            // placeholder. Avoid starting a full-resolution stream for it.
            const canvas = canvasRef.current
            compositor.setCamera({
              zoom: fitZoom(existingSnap.projected.canvas, {
                width: canvas.clientWidth,
                height: canvas.clientHeight,
              }),
              panX: 0,
              panY: 0,
            })
            session.seedLocalPixels((id, tile) => compositor.adoptImportedTile(id, tile))
            compositor.presentInitialScene()
          }
          setTelemetry(compositor.getTelemetry())
        }
        setGpuMode('webgpu')
      } catch (err) {
        if (cancelled) return
        setGpuMode('unavailable')
        setGpuUnavailableReason(err instanceof Error ? err.message : 'WebGPU 渲染设备初始化失败')
      }
    }

    void setupGpu()

    return () => {
      cancelled = true
      window.removeEventListener('pagehide', flush)
      unsubSession()
      unsubGpu()
      // Pool lifetime is owned by session.onDispose so StrictMode unmount+remount
      // never terminates workers while OPFS flushes or commands are still in flight.
      sessionRef.current = null
      session.detach()
      unbindViewport?.()
      const retired = compositorRef.current
      const release = () => {
        retired?.dispose()
        releaseSharedImageGpuDevice(gpu)
      }
      if (brushRef.current) brushRef.current.detach(release)
      else release()
      brushRef.current = null
      confirmedBake.current = null
      pendingLayer.current = null
      pendingTool.current = null
      viewportScene.current = null
      adjustmentView.current = null
      compositorRef.current = null
      webgl2Ref.current?.dispose()
      webgl2Ref.current = null
      gpuRef.current = null
      poolRef.current = null
    }
    // Intentionally keyed strictly by documentID & account (perfPreference changes via gpu.setPreference).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentID, account, cancelPick, focusLayers])

  // Load cold-open coarse preview bitmap if document summary already has one.
  const summaryImage = (
    documentNode?.document_summary as
      | { image?: { preview_content_revision_id?: string; preview_revision?: string } }
      | null
      | undefined
  )?.image
  const summaryPreviewRevID = summaryImage?.preview_content_revision_id
  const savedPreviewRevision = summaryPreviewRevID ? summaryImage?.preview_revision : undefined

  useEffect(() => {
    if (!summaryPreviewRevID) return
    const controller = new AbortController()
    let active = true
    ;(async () => {
      try {
        const ticket = await mediaTicket(summaryPreviewRevID, 'display', 'display').catch(() =>
          mediaTicket(summaryPreviewRevID, 'original', 'display'),
        )
        const blob = await readMediaImage(ticket.url, controller.signal)
        const bmp = await createImageBitmap(blob)
        if (!active) {
          bmp.close()
          return
        }
        if (compositorRef.current) {
          compositorRef.current.setCoarsePreviewBitmap(bmp)
        } else if (webgl2Ref.current) {
          webgl2Ref.current.setImageSource(bmp)
          const cam = cameraRef.current
          const canvasDims = activeCanvasRef.current
          webgl2Ref.current.render({
            zoom: cam.zoom,
            panX: cam.panX,
            panY: cam.panY,
            canvasWidth: canvasDims.width,
            canvasHeight: canvasDims.height,
          })
          bmp.close()
        } else {
          bmp.close()
        }
      } catch {
        // Coarse preview is opportunistic; ignore abort or transient fetch failures.
      }
    })()
    return () => {
      active = false
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryPreviewRevID, gpuMode])

  // Automatically recover & replay tab-scoped uncommitted OPFS dirty tiles on reload or GPU reconnect.
  useEffect(() => {
    const session = sessionRef.current
    const pool = poolRef.current
    const base = sessionSnap?.base
    const pendingOps = sessionSnap?.recoveredOpfsOps ?? []
    if (!session || !pool || !base || base.trashed_at || pendingOps.length === 0 || gpuMode === 'initializing') {
      return
    }
    for (const rec of pendingOps) {
      if (!isCompleteOpfsOperation(rec) || !rec.meta) continue
      if (replayingOpfsIDsRef.current.has(rec.operationID)) continue
      const targetLayer = base.image.layers.find((l) => l.id === rec.meta!.layerID)
      if (targetLayer && (targetLayer.kind !== 'pixel' || targetLayer.locked_all)) {
        continue
      }
      replayingOpfsIDsRef.current.add(rec.operationID)
      void (async () => {
        try {
          const meta = rec.meta!
          const decodedTiles: PreparedUploadTile[] = []
          const localSeeds: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] = []
          for (const tile of rec.tiles) {
            const parts = tile.tileKey.split(/[,_]/)
            const tx = Number(parts[0] ?? 0)
            const ty = Number(parts[1] ?? 0)
            const dec = await pool.decodeTile(tile.wire, { priority: 1 })
            decodedTiles.push({
              tx: Number.isFinite(tx) ? tx : 0,
              ty: Number.isFinite(ty) ? ty : 0,
              width: dec.width,
              height: dec.height,
              format: dec.format,
              sha256: dec.sha256,
              wire: tile.wire,
            })
            localSeeds.push({
              tx: Number.isFinite(tx) ? tx : 0,
              ty: Number.isFinite(ty) ? ty : 0,
              width: dec.width,
              height: dec.height,
              pixels: dec.pixels,
            })
          }
          if (decodedTiles.length < (meta.expectedTileKeys?.length ?? 1)) return
          const uploaded = await uploadTilesAndCreateManifest({
            account,
            documentID,
            bounds: meta.bounds,
            format: meta.format,
            tileEdge: meta.tileEdge === 256 ? 256 : 512,
            tiles: decodedTiles,
          })
          session.registerManifest(uploaded.manifestID, uploaded.manifest)
          const comp = compositorRef.current
          if (comp) {
            for (const s of localSeeds) {
              const id = uploaded.tileIDByCoord.get(`${s.tx},${s.ty}`)
              if (id) comp.putLocalTilePixels(id, s.pixels, s.width, s.height, meta.format)
            }
          }
          await session.commitOps(buildRecoveredOpfsCommitArgs(rec, uploaded.manifestID))
          if (!session.snapshot().conflictNotice) {
            session.setNotice(`已从本地 OPFS 恢复未提交的像素改动（${meta.label}）`)
          }
        } catch {
          // Keep OPFS entry intact on transient failure so next reload can retry cleanly.
          replayingOpfsIDsRef.current.delete(rec.operationID)
        }
      })()
    }
  }, [account, documentID, sessionSnap?.base, sessionSnap?.recoveredOpfsOps, gpuMode])

  useEffect(() => {
    if (budget) sessionRef.current?.setPixelBudget(budget.maxPoolBytes)
  }, [budget, documentID, account])

  // Rebind only on a change of pixels, never on every pan or pointer movement.
  useEffect(() => {
    const compositor = compositorRef.current
    if (!compositor) return
    const live = new Set<string>()
    sessionRef.current?.seedLocalPixels((id, tile) => {
      live.add(id)
      compositor.adoptImportedTile(id, tile)
    })
    compositor.releaseInactiveImports(live)
  }, [activeState, activeManifests, gpuMode, sessionSnap?.pixelUsage.resident])

  // A camera gesture must not rebuild the scene or invalidate the composite pyramid.
  useEffect(() => {
    const compositor = compositorRef.current
    if (compositor && activeState) {
      const state = paintPreview?.state ?? activeState
      const scene = toCompositorScene(
        layerPreview && layerPreview.layer.id === selectedID
          ? { ...state, layers: state.layers.map(l => l.id === layerPreview.layer.id ? { ...l, ...layerPreview.patch } : l) }
          : state,
        paintPreview?.manifests ?? activeManifests,
        sessionSnap?.revisionEpoch ?? 1,
        movePreview,
      )
      scene.cropExtent = cropExtent
      if(maskPreview && maskPreview.layer.id === selectedID){
        const layer=scene.layers.find(l=>l.id===maskPreview.layer.id)
        if(layer?.mask)layer.mask={...layer.mask,...maskPreview.patch}
      }
      const selected = activeState.layers.find((l) => l.id === selectedID)
      for (const layer of scene.layers) {
        const root = layer.manifest_root_id
        const recipe = root && sessionRef.current?.deferredTransform(root)
        if (!root || !recipe) continue
        const { pivotX, pivotY } = recipe.transform
        layer.manifest_root_id = recipe.sourceRoot
        layer.deferred = { root, transform: { ...recipe.transform,
          pivotX: pivotX + layer.offset_x - recipe.offset_x,
          pivotY: pivotY + layer.offset_y - recipe.offset_y } }
      }
      let preview = null
      if (!placement && tool === 'transform' && selected?.manifest_root_id && transformDraft) {
        if (transformChanged(selected, transformDraft)) {
          const layer = scene.layers.find((l) => l.id === selected.id)!
          const source = selected.transform_source
          if (source) {
            layer.manifest_root_id = source.manifest_root_id
            layer.pixel_bounds = source.pixel_bounds
          }
          preview = { layerID: selected.id, maskTransform: maskDelta(selected,transformDraft), transform: planTransform(transformWorld(selected), transformDraft).transform }
        }
      }
      viewportScene.current = scene
      const view = adjustmentView.current
      compositor.setScene(view && view.id === selectedID ? previewAdjustment(scene, view.id, view.patch) : scene)
      compositor.setActiveLayer(selectedID)
      compositor.setTransformPreview(preview)
      compositor.scheduleRender()
    }
  }, [activeState, activeManifests, gpuMode, sessionSnap?.revisionEpoch, movePreview,
    selectedID, placement, tool, transformDraft, cropExtent,maskPreview,paintPreview,layerPreview])

  // Only accepted changes can change the input. Keep a preview gesture off
  // this path. The compositor caches by the preceding layers, excluding the target.
  useEffect(() => {
    const gpu = compositorRef.current
    if (!gpu || !showHistogram || !selectedID) {
      gpu?.cancelAdjustmentHistogram()
      setHistogram(null)
      return
    }
    let live = true
    void gpu.readAdjustmentHistogram(selectedID).then(bins => {
      if (live) setHistogram({ id: selectedID, bins })
    }, () => {
      if (live) setHistogram({ id: selectedID, bins: null })
    })
    return () => { live = false }
  }, [selectedID, showHistogram, activeState, activeManifests, documentID, gpuMode])

  useEffect(() => {
    // The comparison view keeps both compositors on the same temporary camera.
    if (comparison) return
    const compositor = compositorRef.current
    if (compositor) {
      compositor.setCamera(displayCamera)
      // Resizing the viewport can leave a manually set camera unchanged.
      compositor.scheduleRender()
    } else if (webgl2Ref.current) {
      webgl2Ref.current.render({
        zoom: camera.zoom,
        panX: camera.panX,
        panY: camera.panY,
        canvasWidth: activeCanvas.width,
        canvasHeight: activeCanvas.height,
      })
    }
  }, [comparison, camera, displayCamera, viewportSize, gpuMode, activeCanvas.width, activeCanvas.height])

  // Mount a fresh WebGL2ReadOnlyPreview whenever gpuMode enters 'unavailable' (fresh <canvas> key).
  useEffect(() => {
    if (gpuMode !== 'unavailable') return
    const el = canvasRef.current
    if (!el) return
    let preview: WebGL2ReadOnlyPreview | null = null
    try {
      preview = new WebGL2ReadOnlyPreview(el)
      webgl2Ref.current = preview
      // Seed clean darkroom 16:9 checkerboard surface until/unless coarse preview image arrives.
      const w = 320
      const h = Math.max(1, Math.round((w * activeCanvas.height) / Math.max(1, activeCanvas.width)))
      const rgba = new Uint8Array(w * h * 4)
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4
          const light = (((x >> 3) + (y >> 3)) & 1) === 0
          const v = light ? 36 : 24
          rgba[i] = v
          rgba[i + 1] = v
          rgba[i + 2] = v + 2
          rgba[i + 3] = 255
        }
      }
      preview.setImageSource({ rgba, width: w, height: h })
      const cam = cameraRef.current
      preview.render({
        zoom: cam.zoom,
        panX: cam.panX,
        panY: cam.panY,
        canvasWidth: activeCanvas.width,
        canvasHeight: activeCanvas.height,
      })
    } catch {
      webgl2Ref.current = null
    }
    return () => {
      preview?.dispose()
      if (webgl2Ref.current === preview) webgl2Ref.current = null
    }
    // Re-initialize only when entering unavailable mode or canvas aspect changes drastically.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gpuMode, activeCanvas.width, activeCanvas.height])

  // Idempotent first-import from frozen source_origin.initial_content_revision_id.
  const runFirstImport = useCallback(async () => {
    const session = sessionRef.current
    const pool = poolRef.current
    const base = session?.snapshot().base
    const origin = base?.image.source_origin
    if (!session || !pool || !base || !origin || base.revision !== '1' || base.image.layers.length > 0) {
      return
    }
    session.setFirstImportState('importing')
    const controller = new AbortController()
    let previewUrl: string | undefined
    try {
      const ticket = await mediaTicket(origin.initial_content_revision_id, 'original', 'display')
      const blob = await readMediaImage(ticket.url, controller.signal)
      if (sessionRef.current !== session) return
      previewUrl = URL.createObjectURL(blob)
      setSourcePreview(previewUrl)
      const device = gpuRef.current?.device ?? null
      const { decoded, tiles } = await withImageTiles(blob, device, undefined,
        async (size, batches) => ({ decoded: size, tiles: await collectLocalTiles(batches) }))
      const source = await importSourceFor(blob, device, origin.initial_content_revision_id)
      if (sessionRef.current !== session || currentAccount() !== account) return
      const manifestID = await session.stagePixels({ x: 0, y: 0, ...decoded }, tiles, 512, source)
      const ops: ImageOperation[] = []
      if (
        decoded.width !== base.image.canvas.width ||
        decoded.height !== base.image.canvas.height
      ) {
        ops.push({
          op: 'resize_canvas',
          canvas: { ...base.image.canvas, width: decoded.width, height: decoded.height },
        })
      }
      const baseLayer: ImageLayer = {
        id: generateLayerID(),
        kind: 'pixel',
        name: '底图',
        parent_id: null,
        order: 1000,
        visible: true,
        blend_mode: 'normal',
        opacity: 1,
        fill_opacity: 1,
        color_tag: 'none',
        locked_position: true,
        locked_all: false,
        offset_x: 0,
        offset_y: 0,
        pixel_bounds: { x: 0, y: 0, width: decoded.width, height: decoded.height },
        manifest_root_id: manifestID,
      }
      ops.push({ op: 'add_layers', layers: [baseLayer] })
      await session.commitOps({
        label: '导入底图',
        ops,
        recordUndo: false,
      })
      setCamera(null)
      session.setFirstImportState('idle')
    } catch (err) {
      session.setFirstImportState(
        'error',
        err instanceof Error ? err.message : '首次导入底图失败，请点击重试',
      )
    } finally {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
      if (sessionRef.current === session) {
        setSourcePreview(null)
        setBusyAction(null)
      }
    }
  }, [account])

  useEffect(() => {
    const base = sessionSnap?.base
    if (
      !base ||
      base.trashed_at ||
      base.revision !== '1' ||
      base.image.layers.length > 0 ||
      sessionSnap?.projected?.layers.length ||
      pendingDraft || sessionSnap?.status.kind === 'loading' || !base.image.source_origin ||
      gpuMode === 'initializing'
    ) {
      return
    }
    if (firstImportStartedRef.current === documentID) return
    firstImportStartedRef.current = documentID
    void runFirstImport()
  }, [sessionSnap?.base, sessionSnap?.projected, documentID, gpuMode, runFirstImport, pendingDraft, sessionSnap?.status.kind])

  // Idle monotonic preview upload (debounced after settled non-empty edits).
  useEffect(() => {
    const base = sessionSnap?.base
    const compositor = compositorRef.current
    const session = sessionRef.current
    if (
      !base ||
      !compositor ||
      !session ||
      sessionSnap.status.kind !== 'idle' || sessionSnap.pendingStrokes ||
      base.trashed_at ||
      base.image.layers.length === 0 ||
      previewRevision !== null ||
      transformDraft !== null || movePreview !== null ||
      gpuMode !== 'webgpu' ||
      deviceLostInfo
    ) {
      return
    }
    // The canvas summary survives a reload. The live receipt also covers a
    // quick remount before the parent has refreshed that summary.
    const targetRev = base.revision
    if (savedPreviewRevision === targetRev || sessionSnap.lastPreviewRevision === targetRev) return
    let cancelled = false
    let timer = 0
    const runIdlePreview = async () => {
      if (cancelled) return
      // The full-document preview reads original tiles. Let the viewport and
      // layer thumbnails reuse the zoomed-out tiles before starting that work.
      if (session.pendingStrokes || adjustmentView.current || dragRef.current || pendingPick.current || sel.active.current || paint.drag.current ||
          compositor.isCameraRecentlyActive(600) || compositor.loadingVisibleTiles()) {
        timer = window.setTimeout(() => void runIdlePreview(), 1000)
        return
      }
      const job = new AbortController()
      idlePreview.current = job
      try {
        const scene = toCompositorScene(
          base.image,
          session.snapshot().manifests,
          session.snapshot().revisionEpoch,
          null,
        )
        const rendered = await compositor.renderPreviewRGBA(scene, 1600, job.signal)
        job.signal.throwIfAborted()
        idlePreview.current = null
        if (cancelled) return
        const enc = new StreamingPngEncoder(rendered.width, rendered.height, 48 * 1024 * 1024, 1)
        enc.pushStrip(rendered.rgba, rendered.height)
        const pngBytes = enc.finish()
        if (cancelled) return
        const file = new File([pngBytes.buffer as ArrayBuffer], `preview-r${targetRev}.png`, {
          type: 'image/png',
        })
        const uploaded = await uploadGenerated(
          file,
          { kind: 'image', mime: 'image/png' },
          {
            kind: 'staged',
            image_preview: {
              document_id: documentID,
              rendered_revision: targetRev,
            },
          },
        )
        if (cancelled) return
        const result = await session.publishMonotonicPreview(uploaded.id, targetRev)
        if (result) {
          lastPreviewErrorRef.current = null
          onPreviewPublished?.()
        }
      } catch (err) {
        if (cancelled) return
        if (job.signal.aborted) {
          // A click may not change the revision. Retry once the gesture is idle.
          timer = window.setTimeout(() => void runIdlePreview(), 1800)
          return
        }
        const msg = err instanceof Error ? err.message : '空闲预览生成或上传失败'
        lastPreviewErrorRef.current = msg
        session.setNotice(`预览图更新失败：${msg}`)
      } finally {
        if (idlePreview.current === job) idlePreview.current = null
      }
    }
    timer = window.setTimeout(() => void runIdlePreview(), 1800)
    return () => {
      cancelled = true
      idlePreview.current?.abort()
      window.clearTimeout(timer)
    }
  }, [
    savedPreviewRevision,
    sessionSnap?.lastPreviewRevision,
    sessionSnap?.pendingStrokes,
    sel.active,
    paint.drag,
    sessionSnap?.base,
    sessionSnap?.status.kind,
    previewRevision,
    transformDraft,
    movePreview,
    gpuMode,
    deviceLostInfo,
    documentID,
    onPreviewPublished,
  ])

  // Layer & canvas command helpers.
  useEffect(() => {
    setMaskPreview(null)
  }, [editingMask, selectedID, documentID])
  const getThumbnailCache = useCallback(() => {
    const session = sessionRef.current
    return session?.accountID === account && session.documentID === documentID ? session.thumbnails : undefined
  }, [account, documentID])
  const readThumbnail = useCallback(async (id: string, signal: AbortSignal, wanted?: ReadonlySet<string>) => {
    const comp = compositorRef.current
    if (!comp) throw new Error('合成器尚未准备好')
    return comp.readThumbnail(id, signal, wanted)
  }, [])

  const editMask = async (remove: boolean, invert = false) => {
    const session = sessionRef.current
    if (!session || !activeLayer || activeLayer.locked_all || isReadOnly || interactionLocked || sel.pending)
      return
    if (remove !== Boolean(activeLayer.mask) || (!remove && selection?.max === 0)) return
    const id = activeLayer.id
    const ops: ImageOperation[] = []
    setBusyAction(remove ? '正在移除图层蒙版…' : '正在创建图层蒙版…')
    setActionError(null)
    try {
      if (session.pendingStrokes) await session.flushStrokes()
      if (sessionRef.current !== session) return
      const state = session.snapshot().projected
      const source = state?.layers.find(l => l.id === id)
      if (!state || !source) throw new Error('图层已更新，请重新操作')
      const black = selection ? !invert : invert
      const op = layerCommand(state.layers, {
        op: 'mask', id,
        mask: remove ? null : { enabled: true, density: 1, feather: 0, default_fill: black ? 'black' : 'white' },
      }, generateLayerID)
      ops.push(op)
      const guard = session.guardRender([id], 'mask')
      const pixels = selection && !remove ? maskTiles(selection, invert) : []
      const root =
        selection && pixels.length
          ? await session.stageMask(
              {
                x: -source.offset_x,
                y: -source.offset_y,
                width: selection.width,
                height: selection.height,
              },
              pixels,
            )
          : undefined
      if (root && op.op === 'set_layer_mask' && op.mask) op.mask.manifest_root_id = root
      const now = session.snapshot().projected
      const layer = now?.layers.find((item) => item.id === id)
      if (
        !layer ||
        layer.offset_x !== source.offset_x ||
        layer.offset_y !== source.offset_y ||
        layer.locked_all ||
        !!layer.mask !== remove ||
        session !== sessionRef.current
      )
        throw new Error('图层已更新，请重新操作')
      guard()
      await session.commitOps({ ops, label: remove ? '移除图层蒙版' : '添加图层蒙版', localEdit: true })
      if (!remove && selection) pairSelection(selection, null)
    } catch (error) {
      session.discardStaged(ops)
      setActionError(error instanceof Error ? error.message : '蒙版操作失败')
    } finally {
      setBusyAction(null)
    }
  }
  const loadMaskSelection = (id: string, op: SelectOp) => {
    const session = sessionRef.current
    const gpu = compositorRef.current
    if (!session || !gpu || isReadOnly || interactionLocked || sel.pending || sel.active.current) return
    let guard: (() => void) | undefined
    void sel.execute(async signal => {
      if (session.pendingStrokes) await session.flushStrokes()
      signal.throwIfAborted()
      const layer = session.snapshot().projected?.layers.find(l => l.id === id)
      if (!layer?.mask || session !== sessionRef.current) throw new Error('蒙版已变化，请重新操作')
      guard = session.guardRender([id], 'mask')
      const root = layer.mask.manifest_root_id
      const tiles: MaskSelectionTile[] = []
      if (root) {
        const source = await session.pixelsForRead([layer], (key, tile) => gpu.adoptImportedTile(key, tile))
        const manifest = source.get(root)
        if (!manifest) throw new Error('蒙版清单未就绪')
        const { bounds, tile_edge: edge } = manifest
        for (const slot of manifest.tiles) {
          signal.throwIfAborted()
          const x = layer.offset_x + bounds.x + slot.tx * edge
          const y = layer.offset_y + bounds.y + slot.ty * edge
          if (x + edge <= 0 || y + edge <= 0 || x >= activeCanvas.width || y >= activeCanvas.height) continue
          const tile = await gpu.readRawTile(slot.tile_id, signal)
          if (tile.format !== 'r8') throw new Error('无效的蒙版分块')
          tiles.push({ x, y, width: tile.width, height: tile.height, pixels: tile.pixels })
        }
      }
      return { type: 'mask', op, background: layer.mask.default_fill === 'white' ? 255 : 0, tiles }
    }, () => guard?.())
  }

  const applyLayerMask = async () => {
    const session = sessionRef.current
    const gpu = compositorRef.current
    if (!session || !gpu || !activeLayer || isReadOnly || interactionLocked || sel.pending) return
    const id = activeLayer.id
    const ops: ImageOperation[] = []
    setBusyAction('正在应用图层蒙版…')
    try {
      if (session.pendingStrokes) await session.flushStrokes()
      const state = session.snapshot().projected
      const layer = state?.layers.find(l => l.id === id)
      if (session !== sessionRef.current || !state || !layer?.mask?.enabled || layer.kind !== 'pixel' ||
          layer.locked_all || layer.locked_pixels || layer.locked_transparency) throw new Error('图层已更新，请确认蒙版和锁定状态')
      const guard = session.guardRender([id])
      // Bake just the mask, including its density and feather. Preserve the
      // layer's blend, clipping, opacity, offset and off-canvas pixels.
      const bounds = layer.pixel_bounds
      const mask = layer.mask
      if (layer.manifest_root_id && mask.density && (mask.manifest_root_id || mask.default_fill === 'black')) {
        if (layer.transform_source && !window.confirm('应用蒙版将固定当前图层的变换。可通过撤销恢复。继续应用？')) return
        const manifests = await session.pixelsForRead([layer], (key, tile) => gpu.adoptImportedTile(key, tile))
        const scene = toCompositorScene({ ...state, layers: [{ ...layer, visible: true, parent_id: null,
          clipped: false, blend_mode: 'normal', opacity: 1, fill_opacity: 1 }] }, manifests, session.snapshot().revisionEpoch, null)
        const tiles = await readCompositeTiles(gpu, scene, {
          ...bounds, x: layer.offset_x + bounds.x, y: layer.offset_y + bounds.y,
        }, guard)
        const root = tiles.length ? await session.stagePixels(bounds, tiles) : ''
        ops.push({ op: 'set_layer_pixels', id, manifest_root_id: root,
          pixel_bounds: root ? bounds : { x: 0, y: 0, width: 0, height: 0 } })
      }
      ops.push({ op: 'set_layer_mask', id, mask: null })
      guard()
      if (session !== sessionRef.current) throw new Error('文档已切换')
      await session.commitOps({ label: '应用图层蒙版', ops, localEdit: true })
    } catch (error) {
      session.discardStaged(ops)
      setActionError(error instanceof Error ? error.message : '应用蒙版失败')
    } finally {
      setBusyAction(null)
    }
  }

  const adjustMask = (layer: ImageLayer, patch: ImageMaskProperties, preview: boolean) => {
    if (!layer.mask || layer.locked_all || isReadOnly) return
    setMaskPreview(preview && Object.keys(patch).length ? { layer, patch } : null)
    if (
      preview ||
      Object.entries(patch).every(([key, v]) => layer.mask?.[key as keyof ImageMaskProperties] === v)
    )
      return
    handleUpdateLayer(layer.id, { mask_properties: patch })
  }

  const transformUnavailable = !activeLayer?.manifest_root_id || activeLayer.kind !== 'pixel' ||
    activeLayer.locked_all || activeLayer.locked_pixels || activeLayer.locked_position
  const transformSize = placement ?? activeLayer?.transform_source?.pixel_bounds ?? activeLayer?.pixel_bounds

  const changeTransform = (next: AffineTransform) => {
    if (linked && transformDraft) {
      if (next.scaleX !== transformDraft.scaleX) {
        setTransformDraft(scaleBy(transformDraft, next.scaleX / transformDraft.scaleX))
        return
      }
      if (next.scaleY !== transformDraft.scaleY) {
        setTransformDraft(scaleBy(transformDraft, next.scaleY / transformDraft.scaleY))
        return
      }
    }
    setTransformDraft(next)
  }

  const changeCrop = (next: IntRect) => {
    if (cropDraft && ratio && (next.width !== cropDraft.width || next.height !== cropDraft.height)) {
      const axis = next.width !== cropDraft.width ? 'width' : 'height'
      setCropDraft({ ...next, ...cropSize(next.width, next.height, ratio, axis) })
    } else setCropDraft(next)
  }

  const handleUpdateLayer = useCallback(
    (id: string, patch: Omit<LayerPatch, 'id'>) => {
      const session = sessionRef.current
      const state = session?.snapshot().projected
      if (!session || !state || isReadOnly) return
      const label = patch.mask_properties ? '调整图层蒙版'
        : patch.clipped === undefined ? '调整图层属性' : patch.clipped ? '创建剪贴蒙版' : '释放剪贴蒙版'
      const fail = (err: unknown) => setActionError(err instanceof Error ? err.message : '操作失败')
      try {
        const op = layerCommand(state.layers, { op: 'update_layers', layers: [{ ...patch, id }] }, generateLayerID)
        void session.commitOps({ label, ops: [op] }).catch(fail)
      } catch (err) {
        fail(err)
      }
    },
    [isReadOnly],
  )

  const commitMove = (move: LayerMove) => {
    const { layer, delta } = move
    setMovePreview(null)
    if (!layer || (!delta.x && !delta.y)) return
    const current = activeLayers.find((l) => l.id === layer.id)
    if (!current || !movableLayer(current, activeLayers)) return
    handleUpdateLayer(current.id, { offset_x: current.offset_x + delta.x, offset_y: current.offset_y + delta.y })
  }

  const pendingLayer = useRef<{ id: string; multi: boolean; mask: boolean } | null>(null)
  const pendingTool = useRef<ImageToolID | null>(null)
  const selectLayer = (id: string, multi = false, mask = false) => {
    // A sealed pen already owns its target. Switching now lets the next
    // pointer-down capture the newly selected layer, even during readback.
    const session = sessionRef.current
    if (session?.drawing || (session?.pendingStrokes && !activeLayers.some(l => l.id === id))) {
      // A new layer may itself be queued behind the preceding pen.
      pendingLayer.current = { id, multi, mask }
      return
    }
    pendingLayer.current = null
    if (transformDraft || cropDraft || paint.line) return
    cancelPick()
    const ids = !multi
      ? [id]
      : selectedIDs.includes(id)
        ? selectedIDs.length > 1
          ? selectedIDs.filter((x) => x !== id)
          : [id]
        : [...selectedIDs, id]
    focusLayers({ id: ids.includes(id) ? id : ids.at(-1)!, ids, mask })
  }

  const toggleClip = (layer: ImageLayer) => {
    if (isReadOnly || interactionLocked || layer.locked_all || transformDraft || cropDraft || paint.line)
      return
    const reason = clipToggleError(activeLayers, layer)
    if (reason) {
      setActionError(reason)
      return
    }
    setActionError(null)
    handleUpdateLayer(layer.id, { clipped: !layer.clipped })
  }

  const editStack = (label: string, edit: LayerEdit, movedID?: string) => {
    const session = sessionRef.current
    if (!session || isReadOnly || interactionLocked || transformDraft || cropDraft || paint.line) return
    const fail = (e: unknown) => setActionError(e instanceof Error ? e.message : label + '失败')
    try {
      const op = layerCommand(activeLayers, edit, generateLayerID)
      if (!op) return
      setActionError(null)
      void session.commitOps({ label, ops: [op] }).catch(fail)
      if (movedID) selectLayer(movedID)
    } catch (e) {
      fail(e)
    }
  }

  const createAdjustment = async (type: AdjustmentType, recovered?: Adjustment) => {
    const session = sessionRef.current
    if (!session || isReadOnly || interactionLocked || sel.pending || sel.active.current ||
        paint.line || transformDraft || cropDraft) return
    const id = generateLayerID()
    const name = adjustmentLabel(type)
    const ops: ImageOperation[] = []
    const canvas = session.snapshot().base?.unit_revs.canvas
    setActionError(null)
    try {
      if (session.pendingStrokes || selection) setBusyAction('正在创建调整图层…')
      if (session.pendingStrokes) await session.flushStrokes()
      if (sessionRef.current !== session) return
      const snapshot = session.snapshot()
      const state = snapshot.projected
      const anchor = state?.layers.find(layer => layer.id === selectedID)
      if (!state || (selectedID && !anchor) || (canvas !== snapshot.base?.unit_revs.canvas &&
          !session.ownRevisions.has(Number(snapshot.base?.unit_revs.canvas)))) {
        throw new Error('画布或图层已变化，请重新选择')
      }
      if (state.layers.length >= MAX_IMAGE_LAYERS) throw new Error('图层已达 512 层上限，请先合并或删除部分图层')
      const guard = session.guardRender(anchor ? [anchor.id] : [])
      const layer: ImageLayer = {
        id, name, kind: 'adjustment', adjustment: recovered ?? defaultAdjustment(type),
        parent_id: null, order: 0, visible: true, blend_mode: 'normal', color_tag: 'none',
        opacity: 1, fill_opacity: 1, locked_all: false, locked_position: false,
        offset_x: 0, offset_y: 0, pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
        mask: { enabled: true, density: 1, feather: 0, default_fill: selection ? 'black' : 'white' },
      }
      const op = layerCommand(state.layers, { op: 'add_layers', anchor: anchor?.id ?? null, layer }, generateLayerID)
      if (op.op !== 'add_layers') return
      ops.push(op)
      if (selection) {
        const tiles = maskTiles(selection, false)
        if (tiles.length) {
          op.layers[0]!.mask!.manifest_root_id = await session.stageMask(
            { x: 0, y: 0, width: selection.width, height: selection.height }, tiles)
        }
      }
      guard()
      if (sessionRef.current !== session) throw new Error('当前文档已切换')
      await session.commitOps({ label: '新建' + name + '调整图层', ops, localEdit: true })
      if (sessionRef.current !== session) return
      if (selection) pairSelection(selection, null)
      if (recovered) setUnsavedAdjustment(null)
    } catch (err) {
      session.discardStaged(ops)
      setActionError(err instanceof Error ? err.message : '创建调整图层失败')
    } finally {
      if (sessionRef.current === session) setBusyAction(null)
    }
  }

  // Mask strokes can finish during a gesture. Only the attribute version
  // belongs to a parameter edit. An unrelated mask receipt must not cancel it.
  const beginAdjustment = () => {
    const snapshot = sessionRef.current?.snapshot()
    const layer = snapshot?.projected?.layers.find(l => l.id === selectedID)
    if (!layer?.adjustment || layer.locked_all) return
    idlePreview.current?.abort()
    adjustmentStart.current = {
      id: layer.id, rev: snapshot?.base?.unit_revs['layer:' + layer.id], source: layer.adjustment,
    }
  }
  const commitAdjustment = async (adjustment: Adjustment) => {
    const session = sessionRef.current
    const start = adjustmentStart.current
    if (!session || !start || start.id !== selectedID || isReadOnly || editingMask) return
    if (sameAdjustment(adjustment, start.source)) return
    try {
      if (session.pendingStrokes) await session.flushStrokes()
      if (sessionRef.current !== session) return
      const snapshot = session.snapshot()
      const rev = snapshot.base?.unit_revs['layer:' + start.id]
      const current = snapshot.projected?.layers.find(l => l.id === start.id)
      if (!current?.adjustment || current.locked_all || !sameAdjustment(current.adjustment, start.source) ||
          (rev !== start.rev && !session.ownRevisions.has(Number(rev)))) {
        throw new Error('调整图层已变化，请确认后重试')
      }
      const op = layerCommand(snapshot.projected!.layers, {
        op: 'update_layers', layers: [{ id: start.id, adjustment }],
      }, generateLayerID)
      await session.commitOps({ label: '调整' + adjustmentLabel(adjustment.type), localEdit: true, ops: [op] })
      setActionError(null)
    } catch (err) {
      setUnsavedAdjustment(adjustment)
      setActionError(err instanceof Error ? err.message : '调整图层失败')
    }
  }

  const handleCreateLayerFromDialog = async (values?: NewLayerSubmit) => {
    const session = sessionRef.current
    if (
      !session ||
      !activeState ||
      isReadOnly ||
      interactionLocked ||
      paint.line ||
      transformDraft ||
      cropDraft
    )
      return
    setNewLayerOpen(false)
    setActionError(null)
    const id = generateLayerID()
    const neutral = values?.fillNeutral && neutralFillForBlendMode(values.blendMode)
    const layer: ImageLayer = {
      id,
      kind: 'pixel',
      name: values?.name || `图层 ${activeLayers.length + 1}`,
      parent_id: null,
      order: 0,
      visible: true,
      blend_mode: values?.blendMode ?? 'normal',
      opacity: values?.opacity ?? 1,
      fill_opacity: 1,
      color_tag: values?.colorTag ?? 'none',
      locked_position: false,
      locked_all: false,
      offset_x: 0,
      offset_y: 0,
      pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
      ...(values?.clipped ? { clipped: true } : {}),
    }
    let op: ImageOperation | undefined
    try {
      op = layerCommand(activeLayers, { op: 'add_layers', anchor: activeLayer?.id ?? null, layer }, generateLayerID)
      if (neutral && op.op === 'add_layers') {
        setBusyAction(`正在填充${neutral.label}…`)
        if (session.pendingStrokes) await session.flushStrokes()
        if (sessionRef.current !== session) return
        const guard = session.guardRender(activeLayer ? [activeLayer.id] : [])
        const { width, height } = activeState.canvas
        const bounds = { x: 0, y: 0, width, height }
        op.layers[0]!.pixel_bounds = bounds
        op.layers[0]!.manifest_root_id = await session.stagePixels(
          bounds,
          solidFillTiles(width, height, neutral.rgba),
        )
        guard()
      }
      await session.commitOps({
        label: neutral
          ? `新建中性色图层（${layer.name}）`
          : values
            ? `新建图层（${layer.name}）`
            : '新建空白图层',
        ops: [op],
      })
    } catch (err) {
      if (op) session.discardStaged([op])
      setActionError(err instanceof Error ? err.message : '创建图层失败')
    } finally {
      if (neutral) setBusyAction(null)
    }
  }
  const handleQuickAddLayer = () => void handleCreateLayerFromDialog()

  const handleAddGroup = (wrap = false) => {
    const id = generateLayerID()
    const group: ImageLayer = {
      id,
      kind: 'group',
      name: `图层组 ${activeLayers.filter((l) => l.kind === 'group').length + 1}`,
      parent_id: null,
      order: 0,
      visible: true,
      blend_mode: 'pass_through',
      opacity: 1,
      fill_opacity: 1,
      color_tag: 'none',
      locked_position: false,
      locked_all: false,
      offset_x: 0,
      offset_y: 0,
      pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
    }
    editStack('新建图层组', wrap && selectedIDs.length
      ? { op: 'group', ids: selectedIDs, group }
      : { op: 'add_layers', anchor: activeLayer?.id ?? null, layer: group })
  }

  const savePlacement = useCallback(async (draft: Placement, transform: AffineTransform, blob = draft.blob) => {
    const session = sessionRef.current
    const pool = poolRef.current
    const compositor = compositorRef.current
    if (!session || !pool || !compositor || !blob || placingRef.current) return
    const currentState = () => {
      const { base, projected } = session.snapshot()
      if (sessionRef.current !== session || currentAccount() !== account || !base || !projected || base.trashed_at ||
          (base.unit_revs.canvas !== draft.canvasRev && !session.ownRevisions.has(Number(base.unit_revs.canvas))) ||
          (base.unit_revs.layers !== draft.layersRev && !session.ownRevisions.has(Number(base.unit_revs.layers)))) {
        throw new Error('画布或图层已变化，请取消后重新置入图片')
      }
      return projected
    }
    placingRef.current = true
    setActionError(null)
    setBusyAction('正在处理图片…')
    const staged: string[] = []
    try {
      currentState()
      const bounds = { x: 0, y: 0, width: draft.width, height: draft.height }
      const plan = planTransform(bounds, transform)
      checkImageSize(plan.output)
      const device = gpuRef.current?.device ?? null
      const tiles = await withImageTiles(blob, device, undefined,
        async (size, batches) => {
          if (size.width !== draft.width || size.height !== draft.height) {
            throw new Error('图片解码尺寸与预览不一致，请重新置入')
          }
          return collectLocalTiles(batches)
        })
      const source = await importSourceFor(blob, device, draft.revision)
      currentState()
      const original = await session.stagePixels(bounds, tiles, 512, source)
      staged.push(original)
      const ops = placementOps(currentState(), draft, plan.output, original,
        plan.identity ? undefined : sampledSource(original, bounds, transform, 0, 0))
      await session.commitOps({ label: `置入图片（${draft.title}）`, ops })
      if (sessionRef.current !== session) return
      setPlacement(null)
      setTransformDraft(null)
      setTool('move')
    } catch (err) {
      session.discardStagedRoots(staged)
      if (sessionRef.current === session) {
        setActionError(err instanceof Error ? err.message : '置入失败，请重试')
      }
    } finally {
      placingRef.current = false
      if (sessionRef.current === session) setBusyAction(null)
    }
  }, [account])

  // Capture the document and base revisions at selection, before asynchronous reads.
  const preparePlacement = () => {
    const session = sessionRef.current
    const base = session?.snapshot().base
    if (!session || !base || !activeState || isReadOnly || placingRef.current || placement ||
        busyAction || cropDraft || transformDraft || importingSource) {
      throw new Error('请先完成当前操作再置入图片')
    }
    return { id: generateLayerID(), first: awaitingImage, canvas: activeState.canvas,
      layersRev: base.unit_revs.layers!, canvasRev: base.unit_revs.canvas! }
  }

  const showPlacement = (draft: Placement) => {
    setActionError(null)
    setPlaceOpen(false)
    setDrawerKind(null)
    setPlacement(draft)
    const initial = placementTransform(draft, draft.canvas)
    if (draft.first) {
      setTool('move')
      fitViewport()
    } else {
      setTool('transform')
      setTransformDraft(initial)
    }
    return initial
  }

  const handlePlacePreview = (remote: PlacementPreview, title: string) => {
    const base = preparePlacement()
    showPlacement({ ...base, width: remote.width, height: remote.height, title, revision: remote.revision,
      remote, canvas: base.first ? remote : base.canvas })
  }

  useEffect(() => {
    if (placement?.first && remoteMedia.original && !isReadOnly) {
      void savePlacement(placement, placementTransform(placement, placement.canvas), remoteMedia.original.blob)
    }
  }, [placement, remoteMedia.original, isReadOnly, savePlacement])

  const handlePlaceBlob = async (blob: Blob, title: string, revision?: string) => {
    const base = preparePlacement()
    const session = sessionRef.current
    placingRef.current = true
    setBusyAction('正在读取图片…')
    setActionError(null)
    const url = URL.createObjectURL(blob)
    let draft: Placement
    try {
      const preview = new Image()
      preview.src = url
      await preview.decode()
      if (sessionRef.current !== session) throw new Error('文档已关闭')
      const size = { width: preview.naturalWidth, height: preview.naturalHeight }
      checkImageSize(size)
      draft = { ...base, ...size, title, blob, revision, url, canvas: base.first ? size : base.canvas }
    } catch (err) {
      URL.revokeObjectURL(url)
      throw err instanceof DOMException ? new Error('无法读取图片，请检查文件是否完好') : err
    } finally {
      placingRef.current = false
      if (sessionRef.current === session) setBusyAction(null)
    }
    const initial = showPlacement(draft)
    if (draft.first) await savePlacement(draft, initial)
  }

  const canDrop = Boolean(activeState && !isReadOnly && !interactionLocked &&
    !cropDraft && !transformDraft && !newLayerOpen && !exportOpen && !settingsOpen && !placeOpen)

  const dropFile = (files: FileList) => {
    try {
      const file = droppedImage(files)
      void handlePlaceBlob(file, file.name.replace(/\.[^.]+$/, '')).catch((err: unknown) => {
        setActionError(err instanceof Error ? err.message : '无法置入图片')
      })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '无法置入图片')
    }
  }

  const handleDuplicateLayer = (id: string) => editStack('复制图层', { op: 'duplicate_layers', id })

  const handleRemoveLayer = (ids: readonly string[]) => {
    if (ids.length) editStack('删除图层', { op: 'remove_layers', ids })
  }

  const handleReorderLayer = (id: string, destination: LayerDirection | LayerDrop) => {
    const ids = selectedIDs.includes(id) ? selectedIDs : [id]
    editStack('移动图层', { op: 'reparent_layers', ids, destination }, ids.length === 1 ? id : undefined)
  }

  const mergeLayers = useCallback(async (visible = false) => {
    const session = sessionRef.current
    const compositor = compositorRef.current
    const pool = poolRef.current
    if (!session || !compositor || !pool || isReadOnly || interactionLocked) return
    if (session.pendingStrokes) {
      setBusyAction('正在合并图层…')
      try {
        await session.flushStrokes()
      } catch (err) {
        setActionError(err instanceof Error ? err.message : '笔迹尚未就绪')
        return
      } finally {
        setBusyAction(null)
      }
    }
    if (sessionRef.current !== session) return
    const state = session.snapshot().projected
    if (!state) return
    const plan = planLayerMerge(state.layers, visible ? null : selectedIDs)
    if (plan.error !== null) {
      setActionError(plan.error)
      return
    }
    const { render: picked, ids, top: topmost } = plan
    const guard = session.guardRender(picked.map(l => l.id))
    const staged:ImageOperation[]=[]
    let mergedRect: IntRect | null = null
    for (const l of picked) {
      if (l.pixel_bounds.width > 0 && l.pixel_bounds.height > 0) {
        mergedRect = unionRect(mergedRect, {
          x: l.offset_x + l.pixel_bounds.x,
          y: l.offset_y + l.pixel_bounds.y,
          width: l.pixel_bounds.width,
          height: l.pixel_bounds.height,
        })
      }
    }
    const newID = generateLayerID()
    setBusyAction('正在合并图层…')
    try {
      let manifestID: string | undefined
      let offsetX = 0
      let offsetY = 0
      let bounds = { x: 0, y: 0, width: 0, height: 0 }
      if (mergedRect && mergedRect.width > 0 && mergedRect.height > 0) {
        checkImageSize(mergedRect)
        const manifests = await session.pixelsForRead(picked, (id, tile) => compositor.adoptImportedTile(id, tile))
        const subScene = toCompositorScene(
          {
            ...state,
            // Keep document coordinates, including negative cropped offsets.
            // Dissolve seeds depend on absolute position, even in a short strip.
            layers: picked.map(l => l.parent_id === plan.parent ? { ...l, parent_id: null } : l),
          },
          manifests,
          session.snapshot().revisionEpoch,
          null,
        )
        // Use one sampling boundary for the entire merge, including bands
        // starting exactly on the crop edge. Eyedropper reads stay on canvas.
        subScene.cropExtent = unionRect(mergedRect, {
          x: 0, y: 0, width: subScene.canvasWidth, height: subScene.canvasHeight,
        })!
        const tiles = await readCompositeTiles(compositor, subScene, mergedRect, guard)
        if (tiles.length > 0) {
          bounds = { x: 0, y: 0, width: mergedRect.width, height: mergedRect.height }
          manifestID = await session.stagePixels(bounds, tiles)
          offsetX = mergedRect.x
          offsetY = mergedRect.y
        }
      }
      const mergedLayer: ImageLayer = {
        id: newID,
        kind: 'pixel',
        name: `${topmost.name}（合并）`.slice(0, 200),
        parent_id: plan.parent,
        order: plan.order,
        visible: true,
        blend_mode: 'normal',
        opacity: 1,
        fill_opacity: 1,
        color_tag: topmost.color_tag,
        locked_position: false,
        locked_all: false,
        offset_x: offsetX,
        offset_y: offsetY,
        pixel_bounds: bounds,
        manifest_root_id: manifestID,
      }
      staged.push({ op: 'merge_layers', ids, layer: mergedLayer })
      guard()
      await session.commitOps({ label: visible ? '合并可见图层' : '合并图层', ops: staged })
    } catch (err) {
      session.discardStaged(staged)
      setActionError(err instanceof Error ? err.message : '合并图层失败')
    } finally {
      setBusyAction(null)
    }
  }, [isReadOnly, interactionLocked, selectedIDs])

  const ungroup = () => {
    if (activeLayer) editStack('取消编组', { op: 'ungroup', id: activeLayer.id })
  }
  const copyLayer = () => {
    if (selection && !editingMask && activeLayer?.kind === 'pixel') {
      paint.copy(() => pairSelection(selection, null))
    } else if (activeLayer) handleDuplicateLayer(activeLayer.id)
  }


  // Enter / commit / cancel Free Transform.
  const enterTransform = useCallback(() => {
    if (isReadOnly || transformUnavailable || !activeLayer) return
    setCropDraft(null)
    setTool('transform')
    setTransformDraft(layerTransform(activeLayer))
  }, [isReadOnly, transformUnavailable, activeLayer])

  const commitTransform = useCallback(async () => {
    if (dragRef.current || waitingForOriginal) return
    setActionError(null)
    const session = sessionRef.current
    const compositor = compositorRef.current
    const pool = poolRef.current
    if (placement && transformDraft && !isReadOnly) {
      await savePlacement(placement, transformDraft, placementBlob)
      return
    }
    if (!session || !compositor || !pool || !activeLayer || !transformDraft || isReadOnly) return
    if (!activeLayer.manifest_root_id) {
      setTransformDraft(null)
      setTool('move')
      return
    }
    if (activeLayer.locked_pixels || busyAction) return
    const guard=session.guardRender([activeLayer.id])
    const source = activeLayer.transform_source
    const original = source?.manifest_root_id ?? activeLayer.manifest_root_id
    const manifest = activeManifests.get(original)
    if (!manifest) {
      setActionError('原始像素清单未就绪，请重新打开文档')
      return
    }

    const ops: ImageOperation[] = []
    try {
      const id = activeLayer.id
      const plan = planTransform(transformWorld(activeLayer), transformDraft)
      checkImageSize(plan.output)
      const start = layerTransform(activeLayer)
      const sameShape = start.scaleX === transformDraft.scaleX && start.scaleY === transformDraft.scaleY &&
        start.rotationRad === plan.transform.rotationRad
      if (sameShape || plan.identity) {
        // Original size and pure translations need no rendering or upload.
        const bounds = sameShape ? activeLayer.pixel_bounds : manifest.bounds
        const offset_x = sameShape
          ? activeLayer.offset_x + Math.floor(transformDraft.pivotX) - Math.floor(start.pivotX) + Math.round(transformDraft.tx)
          : plan.output.x - bounds.x
        const offset_y = sameShape
          ? activeLayer.offset_y + Math.floor(transformDraft.pivotY) - Math.floor(start.pivotY) + Math.round(transformDraft.ty)
          : plan.output.y - bounds.y
        if (activeLayer.offset_x !== offset_x || activeLayer.offset_y !== offset_y) {
          ops.push({ op: 'update_layers', layers: [{ id, offset_x, offset_y }] })
        }
        if (!sameShape && source) {
          ops.push({ op: 'set_layer_pixels', id, manifest_root_id: original, pixel_bounds: bounds })
        }
      } else {
        const { offset_x, offset_y } = activeLayer
        const bounds = { ...plan.output, x: plan.output.x - offset_x, y: plan.output.y - offset_y }
        ops.push({ op: 'set_layer_pixels', id, manifest_root_id: original, pixel_bounds: bounds,
          transform_source: sampledSource(original, manifest.bounds, transformDraft, offset_x, offset_y) })
      }
      if (!sameShape && activeLayer.mask?.manifest_root_id) {
        setBusyAction('正在变换图层蒙版…')
        const manifests = await session.pixelsForRead([activeLayer], (key, tile) =>
          compositor.adoptImportedTile(key, tile),
        )
        const face = manifests.get(activeLayer.mask.manifest_root_id)
        if (!face) throw new Error('蒙版分块尚未加载')
        const next = await compositor.commitMaskTransform(
          activeLayer,
          face,
          maskDelta(activeLayer, transformDraft),
          activeLayer.mask.default_fill,
        )
        const move = ops.find((op) => op.op === 'update_layers')?.layers[0]
        const bounds = {
          ...next.bounds,
          x: next.bounds.x + activeLayer.offset_x - (move?.offset_x ?? activeLayer.offset_x),
          y: next.bounds.y + activeLayer.offset_y - (move?.offset_y ?? activeLayer.offset_y),
        }
        const root = next.tiles.length ? await session.stageMask(bounds, next.tiles, next.tileEdge) : ''
        ops.push({ op: 'set_mask_pixels', id, manifest_root_id: root })
      }
      if (ops.length) {
        guard()
        await session.commitOps({ label: '自由变换', ops, localEdit: true })
      }
      compositor.setTransformPreview(null)
      setTransformDraft(null)
      setTool('move')
    } catch (err) {
      session.discardStaged(ops)
      setActionError(err instanceof Error ? err.message : '自由变换提交失败')
    } finally { setBusyAction(null) }
  }, [busyAction, activeLayer, activeManifests, transformDraft, isReadOnly, placement, placementBlob, savePlacement, waitingForOriginal])

  const cancelTransform = useCallback(() => {
    if (placingRef.current) return
    setPlacement(null)
    setActionError(null)
    dragRef.current = null
    setGesture(null)
    compositorRef.current?.setTransformPreview(null)
    setTransformDraft(null)
    setTool('move')
  }, [])

  // Enter / commit / cancel Crop / Canvas Resize.
  const resetCrop = useCallback(() => {
    if (!activeState) return
    setActionError(null)
    setCropPan(ZERO)
    setCropConstraint(freeCrop)
    setCropPpi(activeState.canvas.ppi)
    setCropPreview(defaultCropPreview)
    setDeleteCroppedPixels(false)
    setCropDraft({ x: 0, y: 0, width: activeState.canvas.width, height: activeState.canvas.height })
  }, [activeState])

  const enterCrop = useCallback(() => {
    if (isReadOnly || !activeState || pendingSize) return
    compositorRef.current?.setTransformPreview(null)
    setTransformDraft(null)
    beforeCropCamera.current = manualCamera
    setCamera(null)
    setTool('crop')
    resetCrop()
  }, [isReadOnly, activeState, pendingSize, resetCrop, manualCamera])

  const commitCrop = useCallback(async () => {
    const session = sessionRef.current
    const compositor = compositorRef.current
    const pool = poolRef.current
    if (!session || !activeState || !cropDraft || isReadOnly || dragRef.current || sel.pending || busyAction) return
    setActionError(null)
    const nextW = Math.max(1, Math.min(20000, Math.round(cropDraft.width)))
    const nextH = Math.max(1, Math.min(20000, Math.round(cropDraft.height)))
    if (nextW * nextH > 10240 * 10240) {
      setActionError('画布总像素超过 10240×10240（104MP）上限')
      return
    }
    const cropX = Math.round(cropDraft.x)
    const cropY = Math.round(cropDraft.y)
    const shiftX = -cropX
    const shiftY = -cropY

    const resizeOp: Extract<ImageOperation, { op: 'resize_canvas' }> = {
      op: 'resize_canvas',
      canvas: { ...activeState.canvas, width: nextW, height: nextH, ppi: nextPpi },
      ...(shiftX !== 0 ? { shift_x: shiftX } : {}),
      ...(shiftY !== 0 ? { shift_y: shiftY } : {}),
    }

    const canvasUnchanged =
      nextW === activeState.canvas.width &&
      nextH === activeState.canvas.height && nextPpi === activeState.canvas.ppi &&
      shiftX === 0 &&
      shiftY === 0

    if (!deleteCroppedPixels && canvasUnchanged) {
      setCamera(beforeCropCamera.current)
      setCropDraft(null)
      setTool('move')
      return
    }

    const guard=session.guardRender(activeState.layers.map(l=>l.id))
    const ops: ImageOperation[] = canvasUnchanged ? [] : [resizeOp]

    setBusyAction(deleteCroppedPixels ? '正在裁剪并清理画布外像素…' : '正在应用无损裁切…')
    try {
      if (deleteCroppedPixels && compositor && pool) {
        // resize_canvas(shift_x, shift_y) atomically shifts all pixel layers (including
        // locked_position and locked_all) while preserving lock flags; set_layer_pixels
        // only touches layer:<id>:pixels on unlocked pixel layers.
        for (const l of activeState.layers) {
          const crop = { x: cropX, y: cropY, width: nextW, height: nextH }
          if (l.mask?.manifest_root_id) {
            const manifest = (
              await session.pixelsForRead([l], (id, t) => compositor.adoptImportedTile(id, t))
            ).get(l.mask.manifest_root_id)
            if (!manifest) throw new Error('蒙版分块尚未加载')
            const b = manifest.bounds
            const world = { ...b, x: l.offset_x + b.x, y: l.offset_y + b.y }
            const kept = intersectRect(crop, world)
            if (!kept || kept.width !== b.width || kept.height !== b.height) {
              if (l.locked_all) throw new Error('请先解除图层锁定，再删除裁外蒙版')
              let root = ''
              if (kept) {
                const next = await compositor.commitMaskTransform(
                  l,
                  manifest,
                  { pivotX: 0, pivotY: 0, tx: 0, ty: 0, scaleX: 1, scaleY: 1, rotationRad: 0 },
                  l.mask.default_fill,
                  kept,
                )
                if (next.tiles.length) root = await session.stageMask(next.bounds, next.tiles, next.tileEdge)
              }
              ops.push({ op: 'set_mask_pixels', id: l.id, manifest_root_id: root })
            }
          }
          if (l.kind !== 'pixel' || !l.manifest_root_id) continue
          const worldRect: IntRect = {
            x: l.offset_x + l.pixel_bounds.x,
            y: l.offset_y + l.pixel_bounds.y,
            width: l.pixel_bounds.width,
            height: l.pixel_bounds.height,
          }
          const clipped = intersectRect(worldRect, { x: cropX, y: cropY, width: nextW, height: nextH })
          if((l.locked_all||l.locked_pixels)&&(!clipped||clipped.width!==worldRect.width||clipped.height!==worldRect.height))
            throw new Error('请先解除图像像素锁定，再删除裁外像素')
          if (!clipped) {
            ops.push({
              op: 'set_layer_pixels',
              id: l.id,
              manifest_root_id: '',
              pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
            })
            continue
          }
          const unchangedBounds =
            clipped.x === worldRect.x &&
            clipped.y === worldRect.y &&
            clipped.width === worldRect.width &&
            clipped.height === worldRect.height
          if (unchangedBounds) continue

          const manifests = await session.pixelsForRead([l], (id, tile) => compositor.adoptImportedTile(id, tile))
          const singleScene = toCompositorScene(
            {
              ...activeState,
              canvas: { ...activeState.canvas, width: clipped.width, height: clipped.height },
              layers: [
                {
                  ...l,
                  mask: undefined, clipped: false,
                  parent_id: null,
                  visible: true,
                  blend_mode: 'normal',
                  opacity: 1,
                  fill_opacity: 1,
                  offset_x: l.offset_x - clipped.x,
                  offset_y: l.offset_y - clipped.y,
                },
              ],
            },
            manifests,
            session.snapshot().revisionEpoch,
            null,
          )
          const rgba = new Uint8Array(clipped.width * clipped.height * 4)
          for (let y = 0; y < clipped.height; y += 64) {
            const rows = Math.min(64, clipped.height - y)
            const band = await compositor.readbackCompositedBand(
              singleScene,
              y,
              rows,
              clipped.width,
              clipped.height,
            )
            rgba.set(band, y * clipped.width * 4)
          }
          const sourceManifest = manifests.get(l.manifest_root_id)
          const layerEdge: 256 | 512 = sourceManifest?.tile_edge === 256 ? 256 : 512
          const tiles = sliceRgbaIntoTiles(rgba, clipped.width, clipped.height, layerEdge)
          if (tiles.length === 0) {
            ops.push({
              op: 'set_layer_pixels',
              id: l.id,
              manifest_root_id: '',
              pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
            })
            continue
          }
          // After resize_canvas(shift_x: -cropX, shift_y: -cropY), layer offset becomes
          // (l.offset_x - cropX, l.offset_y - cropY). Setting bounds.x = clipped.x - l.offset_x
          // yields world position (l.offset_x - cropX) + (clipped.x - l.offset_x) = clipped.x - cropX.
          const bounds = {
            x: clipped.x - l.offset_x,
            y: clipped.y - l.offset_y,
            width: clipped.width,
            height: clipped.height,
          }
          const root = await session.stagePixels(bounds, tiles, layerEdge)
          ops.push({
            op: 'set_layer_pixels',
            id: l.id,
            manifest_root_id: root,
            pixel_bounds: bounds,
          })
        }
      }

      const shifted = selection && pool && !canvasUnchanged ? await pool.select(selection, resizeOp.canvas,
        { type: 'move', dx: shiftX, dy: shiftY }) : selection
      guard()
      if (ops.length) await session.commitOps({
        label: deleteCroppedPixels ? '裁切画布（删除裁外像素）' : '裁切画布（保留裁外像素）',
        ops,
      })
      if (selection) pairSelection(selection, shifted)
      setCamera(null)
      setCropDraft(null)
      setTool('move')
    } catch (err) {
      session.discardStaged(ops)
      setActionError(err instanceof Error ? err.message : '裁切提交失败')
    } finally {
      setBusyAction(null)
    }
  }, [activeState, cropDraft, deleteCroppedPixels, isReadOnly, nextPpi, pairSelection, selection, sel.pending, busyAction])

  const cancelCrop = useCallback(() => {
    setCamera(beforeCropCamera.current)
    dragRef.current = null
    setGesture(null)
    setActionError(null)
    setCropDraft(null)
    setTool('move')
  }, [])

  const hasTransformEdit = Boolean(transformDraft && activeLayer && transformChanged(activeLayer, transformDraft))
  const cropChanged = Boolean(cropDraft && (deleteCroppedPixels || nextPpi !== activeCanvas.ppi || cropDraft.x || cropDraft.y ||
    cropDraft.width !== activeCanvas.width || cropDraft.height !== activeCanvas.height))
  const hasDraftChanges = hasTransformEdit || cropChanged || !!paint.line
  // Do not discard an in-progress gesture on an accidental tool shortcut.
  const selectTool = useCallback(
    (next: ImageToolID) => {
      if (sessionRef.current?.pendingStrokes && (sessionRef.current.drawing ||
        (!isBrushTool(next) && next !== 'eyedropper' && !isMarquee(next)))) {
        pendingTool.current = next
        return
      }
      pendingTool.current = null
      if (hasDraftChanges || (transformDraft && next === 'transform') || (cropDraft && next === 'crop')) return
      if (cropDraft) setCamera(beforeCropCamera.current)
      if (next === 'transform') {
        enterTransform()
        return
      }
      if (next === 'crop') {
        enterCrop()
        return
      }
      if (transformDraft) {
        compositorRef.current?.setTransformPreview(null)
        setTransformDraft(null)
      }
      if (cropDraft) setCropDraft(null)
      setTool(next)
    },
    [enterTransform, enterCrop, transformDraft, cropDraft, hasDraftChanges],
  )

  const finishSwitch = useEffectEvent(() => {
    const target = pendingLayer.current
    const next = pendingTool.current
    pendingLayer.current = null
    pendingTool.current = null
    if (target && activeLayers.some(layer => layer.id === target.id)) selectLayer(target.id, target.multi, target.mask)
    if (next) selectTool(next)
  })
  useEffect(() => {
    if (!sessionSnap?.pendingStrokes) finishSwitch()
  }, [sessionSnap?.pendingStrokes])

  // Writeback trust computation for ExportDialog.
  const sourceOrigin = sessionSnap?.base?.image.source_origin ?? null
  const sourceCanvasNode = useMemo(() => {
    if (!sourceOrigin || sourceOrigin.canvas_id !== canvasID) return null
    return canvasNodes.find((n) => n.id === sourceOrigin.node_id) ?? null
  }, [sourceOrigin, canvasID, canvasNodes])

  const writebackStatus = useMemo<{ trusted: true } | { trusted: false; reason: string }>(() => {
    if (!sourceOrigin) {
      return { trusted: false, reason: '当前文档非从已有图片节点精修打开，仅支持落为新图片节点' }
    }
    if (!sourceCanvasNode) {
      return { trusted: false, reason: '来源图片节点已被删除或不在当前画布，无法写回' }
    }
    if (sourceCanvasNode.status.active_execution_id) {
      return { trusted: false, reason: '来源图片节点正在生成中，暂不可写回' }
    }
    const currentRev = sourceCanvasNode.content?.id ?? null
    if (!currentRev) {
      return { trusted: false, reason: '来源图片节点内容已清空，无法写回' }
    }
    const priorBasedOn = sourceCanvasNode.data.config?.based_on as
      | { source_type?: string; document_id?: string; content_revision_id?: string }
      | undefined
    const matchesInitial = currentRev === sourceOrigin.initial_content_revision_id
    const matchesTracked = trustedWriteback?.contentRevisionID === currentRev
    const matchesPriorSelfWriteback =
      priorBasedOn?.source_type === 'layered_image' &&
      priorBasedOn?.document_id === documentID &&
      priorBasedOn?.content_revision_id === currentRev
    if (!matchesInitial && !matchesTracked && !matchesPriorSelfWriteback) {
      return { trusted: false, reason: '来源图片节点已被外部替换，已禁用覆盖写回；可导出为画布新节点' }
    }
    return { trusted: true }
  }, [sourceOrigin, sourceCanvasNode, trustedWriteback, documentID])

  // Export handler.
  const handleExportSubmit = useCallback(
    async (params: ExportRequestParams) => {
      const session = sessionRef.current
      const compositor = compositorRef.current
      const base = session?.snapshot().base
      if (!session || !compositor || !base || session.pendingStrokes || session.snapshot().pendingCount || base.image.layers.length === 0) return

      setExportBusy(true)
      setExportFailure(null)
      setExportProgress(params.reuseUploadID ? '正在复用暂存文件落入画布…' : '正在条带合成与编码…')

      let uploadID = params.reuseUploadID
      try {
        if (!uploadID) {
          const scene = toCompositorScene(
            base.image,
            session.snapshot().manifests,
            session.snapshot().revisionEpoch,
            null,
          )
          const encoded = await runStripedExport(compositor, {
            scene,
            outputWidth: params.outputWidth,
            outputHeight: params.outputHeight,
            format: params.format,
            quality: params.quality,
            matteColor: params.format === 'jpeg' ? params.matteColor : undefined,
            maxBytes: EXPORT_MAX_BYTES,
            onProgress: (frac, stage) => {
              setExportProgress(
                stage === 'render'
                  ? `正在条带合成并写入编码器（${Math.round(frac * 100)}%）…`
                  : '正在完成编码并核验魔数…',
              )
            },
          })
          setExportProgress('正在上传导出文件至暂存区…')
          const file = new File(
            [encoded.bytes.buffer as ArrayBuffer],
            `${params.title || 'export'}.${encoded.extension}`,
            { type: encoded.mime },
          )
          const uploaded = await uploadGenerated(
            file,
            { kind: 'image', mime: encoded.mime },
            {
              kind: 'staged',
              image_export: {
                document_id: documentID,
                rendered_revision: base.revision,
                canvas_id: canvasID,
                document_node_id: nodeID,
                output_width: params.outputWidth,
                output_height: params.outputHeight,
                expected_mime: encoded.mime,
              },
            },
          )
          uploadID = uploaded.id
        }

        setExportProgress('正在提交导出并落入画布…')
        const expectedContent =
          params.mode === 'writeback_source'
            ? (trustedWriteback?.contentRevisionID ?? sourceCanvasNode?.content?.id)
            : undefined
        const expectedData =
          params.mode === 'writeback_source'
            ? (trustedWriteback?.dataRevision ?? sourceCanvasNode?.data_revision)
            : undefined

        const res = await exportImageDocument(
          account,
          documentID,
          crypto.randomUUID(),
          new Date().toISOString(),
          {
            canvas_id: canvasID,
            document_node_id: nodeID,
            document_revision: base.revision,
            upload_id: uploadID,
            mode: params.mode,
            output_width: params.outputWidth,
            output_height: params.outputHeight,
            format: params.format,
            quality: params.format === 'png' ? undefined : params.quality,
            matte_color: params.format === 'jpeg' ? params.matteColor : undefined,
            title: params.mode === 'new_node' ? params.title : undefined,
            source_node_id: params.mode === 'writeback_source' ? sourceOrigin?.node_id : undefined,
            expected_source_content_revision_id: expectedContent,
            expected_data_revision: expectedData,
          },
        )
        if (params.mode === 'writeback_source') {
          setTrustedWriteback({
            contentRevisionID: res.content_revision_id,
            dataRevision: res.data_revision,
          })
        }
        setExportOpen(false)
        setExportProgress(null)
        onExported?.(res.node_id)
        if (params.mode === 'new_node') {
          onFocusExportedNode?.(res.node_id)
        }
      } catch (err) {
        if (err instanceof ImageExportError) {
          setExportFailure({
            code:
              err.code === 'size_limit'
                ? 'size_limit'
                : err.code === 'oom'
                  ? 'oom'
                  : err.code === 'magic_mismatch'
                    ? 'magic_mismatch'
                    : 'encode_failed',
            message: err.message,
          })
        } else if (err instanceof ApiError && err.status === 409 && params.mode === 'writeback_source' && uploadID) {
          setExportFailure({
            code: 'writeback_conflict',
            message: '来源图片节点已被外部更新，已保留当前暂存候选，可直接改存为画布新节点',
            reusableUploadID: uploadID,
          })
        } else {
          setExportFailure({
            code: 'encode_failed',
            message: err instanceof Error ? err.message : '导出失败，请重试',
          })
        }
      } finally {
        setExportBusy(false)
        setExportProgress(null)
      }
    },
    [
      account,
      documentID,
      canvasID,
      nodeID,
      sourceOrigin,
      sourceCanvasNode,
      trustedWriteback,
      onExported,
      onFocusExportedNode,
    ],
  )

  // History preview & whole restore.
  const handlePreviewRevision = useCallback(
    async (rev: string) => {
      const base = sessionRef.current?.snapshot().base
      if (base && rev === base.revision) {
        setPreviewRevision(null)
        setPreviewState(null)
        setPreviewManifests(null)
        return
      }
      setLoadingRevision(rev)
      setHistoryError(null)
      try {
        const revView = await readImageRevision(documentID, rev)
        const state = (revView.view as { image?: ImageState }).image
        if (!state) throw new Error('修订快照缺少图像文档内容')
        const roots = new Set<string>()
        for (const l of state.layers) {
          if (l.manifest_root_id) roots.add(l.manifest_root_id)
          if (l.mask?.manifest_root_id) roots.add(l.mask.manifest_root_id)
        }
        const merged = new Map(sessionRef.current?.snapshot().manifests ?? [])
        const missing = [...roots].filter((id) => !merged.has(id))
        if (missing.length > 0) {
          const fetched = await batchGetImageManifests(missing)
          for (const [k, v] of Object.entries(fetched)) merged.set(k, v)
        }
        setPreviewRevision(rev)
        setPreviewState(state)
        setPreviewManifests(merged)
      } catch (err) {
        setHistoryError(err instanceof Error ? err.message : '无法读取该历史版本')
      } finally {
        setLoadingRevision(null)
      }
    },
    [documentID],
  )

  const handleRestoreRevision = useCallback(async (rev: string) => {
    const session = sessionRef.current
    if (!session) return
    setRestoring(true)
    setHistoryError(null)
    try {
      await session.restoreWhole(rev)
      resetSelection()
      setPreviewRevision(null)
      setPreviewState(null)
      setPreviewManifests(null)
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : '恢复历史版本失败')
    } finally {
      setRestoring(false)
    }
  }, [resetSelection])

  const opacityDigit = useRef<{ layer: string; at: number; value: number } | null>(null)

  const screenToDoc = useCallback(
    (localX: number, localY: number) => ({
      x: (localX - viewportSize.width / 2 - displayCamera.panX) / displayCamera.zoom + activeCanvas.width / 2,
      y: (localY - viewportSize.height / 2 - displayCamera.panY) / displayCamera.zoom + activeCanvas.height / 2,
    }),
    [viewportSize.width, viewportSize.height, displayCamera, activeCanvas.width, activeCanvas.height],
  )

  const brush = useBrush({
    tool, zoom: displayCamera.zoom, spacePressed, screenToDoc, selectTool,
    targetKey: JSON.stringify([account, documentID, selectedID, editingMask, activeCanvas.width, activeCanvas.height]),
    blocked: isReadOnly || interactionLocked || pendingSize || sel.pending || !!deviceLostInfo || gpuMode !== 'webgpu',
    colors: paint.settings,
    setColor: (target, color, revision) => {
      brushRef.current?.session.recordSample(target, color, revision)
      paint.change({ ...paint.settings, [target]: color })
    },
    error: setActionError,
    begin(mode, settings, point) {
      const controller = brushRef.current
      const state = controller?.session.snapshot().projected
      if (!controller || !state) return false
      const layer = state.layers.find(l => l.id === selectedID) ?? null
      const reason = parameterTarget ? '请选中蒙版缩略图或像素图层再绘制'
        : brushBlockReason(state, layer, editingMask, selection, mode)
      if (!layer || reason) {
        setActionError(reason ?? '请先选择图层')
        return false
      }
      if (settings.opacity === 0 || settings.flow === 0 ||
          ((mode === 'burn' || mode === 'dodge') && settings.exposure === 0)) return false
      if (!editingMask && layer.transform_source) {
        const key = JSON.stringify([documentID, layer.id, layer.transform_source])
        if (confirmedBake.current !== key) {
          if (window.confirm('继续绘制将固定图层的当前变换，撤销首笔可恢复原变换。确认后请重新落笔。')) {
            confirmedBake.current = key
          }
          return false
        }
      } else confirmedBake.current = null
      setActionError(null)
      return controller.begin({
        tool: mode, settings, layer, mask: editingMask, canvas: state.canvas, selection,
        color: mode === 'eraser' ? paint.settings.background : paint.settings.foreground,
      }, point)
    },
    append: (points, predicted) => brushRef.current?.append(points, predicted),
    end: reason => brushRef.current?.end(reason),
    validAnchor: ({ x, y }) => x >= 0 && y >= 0 && x < activeCanvas.width && y < activeCanvas.height &&
      (!selection || coverageAt(selection, Math.floor(x), Math.floor(y)) > 0),
    lostCapture: () => brushRef.current?.lostCapture(),
    cancel: () => brushRef.current?.cancel(),
    sample: (point, scope, size, signal) => {
      if (parameterTarget && scope === 'current') {
        setActionError('调整参数没有像素，请选择全部图层取样或选中蒙版')
        return Promise.resolve(null)
      }
      const editing = brushRef.current
      if (!editing) return Promise.resolve(null)
      return sampleBrushColor(editing.session, editing.gpu, toCompositorScene, selectedID ?? undefined,
        editingMask, point, scope, size, signal)
    },
  })
  const stepHistory = (redo: boolean) => {
    brush.clearAnchor()
    confirmedBake.current = null
    const session = sessionRef.current
    void sel.step(redo).catch((error: unknown) => {
      if (sessionRef.current === session) setActionError(error instanceof Error ? error.message : '撤销失败')
    })
  }

  const syncNow = () => {
    const session = sessionRef.current
    if (!session || session.drawing) return
    void session.flushStrokes().then(() => {
      if (session === sessionRef.current) session.flushPending()
    }).catch((err: unknown) => {
      if (session === sessionRef.current) setActionError(err instanceof Error ? err.message : '笔迹尚未保存')
    })
  }

  // Keyboard shortcuts (strictly isolated from canvas & paused during selects/dialogs/inputs).
  const dispatchShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (comparison || review) return
    // Sliders keep focus after pointer-up. Route only history commands
    // back to the document, preserving native keys in an active text edit.
    const adjustmentHistory = e.target instanceof HTMLInputElement &&
      !!e.target.closest('.cc-adjustment') && (e.target.type === 'range' ||
        (e.target.type === 'number' && !e.target.hasAttribute('data-editing-value'))) &&
      (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z'
    if (
      e.defaultPrevented ||
      e.isComposing ||
      (!adjustmentHistory && e.target instanceof HTMLInputElement && e.target.type === 'range' && e.target.closest('.cc-value-control')) ||
      (e.target instanceof Element && e.target.closest('[data-adjustment-keys]') && !e.ctrlKey && !e.metaKey &&
        (e.key === '[' || e.key === ']' || /^(Arrow|Delete|Backspace|Escape|Enter|Home|End| )/.test(e.key))) ||
      e.keyCode === 229 ||
      pendingDraft ||
      conflictOpen ||
      paint.dialog ||
      newLayerOpen ||
      placeOpen ||
      exportOpen ||
      settingsOpen ||
      editingTitle ||
      hasOpenDarkroomSelect() ||
      document.querySelector(
        '[data-value-adjusting], [data-adjustment-drag], [data-adjustment-menu], .cc-value-popup, [data-fill-modal], [data-layer-menu], [aria-modal="true"][role="dialog"], .cc-image-group-popup, .cc-image-layer-list[data-dragging]',
      )
    )
      return
    if (brush.intercept(e)) return
    if (e.key === 'Escape' && paint.painting.current && !isEditableEventTarget(e.target)) {
      e.preventDefault()
      e.stopPropagation()
      paint.cancel()
      return
    }
    if (paint.line && !isEditableEventTarget(e.target) && !e.isComposing) {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') paint.cancel()
        else if (!e.repeat) paint.confirm()
      }
      if (e.code !== 'Space') return
    }
    if (e.key === 'Escape' && (sel.active.current || sel.pending)) {
      e.preventDefault()
      e.stopPropagation()
      sel.cancel()
      return
    }
    if (e.key === 'Escape' && (pendingPick.current || dragRef.current?.move)) {
      e.preventDefault()
      e.stopPropagation()
      cancelPick()
      dragRef.current = null
      setMovePreview(null)
      return
    }
    if (e.code === 'Space' && (e.target instanceof HTMLInputElement || e.altKey || e.metaKey || e.ctrlKey))
      return
    if (e.code === 'Space' && !isEditableEventTarget(e.target) && !hasOpenDarkroomSelect()) {
      e.preventDefault()
      e.stopPropagation()
      setSpacePressed(true)
      return
    }
    if (
      !adjustmentHistory && isEditableEventTarget(e.target) &&
      !(
        (transformDraft || cropDraft) &&
        e.target instanceof HTMLInputElement &&
        e.target.closest('.cc-image-optionsbar, .cc-image-props-body') &&
        (e.key === 'Enter' || e.key === 'Escape')
      )
    ) {
      return
    }
    if (
      (transformDraft || cropDraft) &&
      !busyAction &&
      !isReadOnly &&
      !e.isComposing &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !dragRef.current
    ) {
      if (cropDraft && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) setCropPreview((prev) => ({ ...prev, guide: nextGuide(prev.guide) }))
        return
      }
      const step = e.shiftKey ? 10 : 1
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
      if (dx || dy) {
        e.preventDefault()
        e.stopPropagation()
        if (transformDraft) {
          setTransformDraft({ ...transformDraft, tx: transformDraft.tx + dx, ty: transformDraft.ty + dy })
        } else if (cropDraft) {
          setCropDraft({ ...cropDraft, x: cropDraft.x - dx, y: cropDraft.y - dy })
          setCropPan((p) => ({ x: p.x + dx, y: p.y + dy }))
        }
        return
      }
    }
    const action = resolveImageShortcut(e, {
      hasActiveModalMode: Boolean(placement || transformDraft || cropDraft), tool,
    })
    if (action !== 'layer:opacity') opacityDigit.current = null
    if (!action) return
    if (action === 'layer:nudge' || action === 'layer:opacity') {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
      if (tool !== 'move' && !(action === 'layer:nudge' && isMarquee(tool) && selection)) return
    }
    const writing =
      action.startsWith('layer:') ||
      action.startsWith('paint:') ||
      action.startsWith('edit:') ||
      action.startsWith('selection:')
    if (writing && isReadOnly) return
    e.preventDefault()
    e.stopPropagation()
    if (
      (writing && e.repeat && action !== 'layer:nudge') ||
      (dragRef.current && action !== 'mode:cancel') ||
      (e.repeat && action.startsWith('mode:'))
    )
      return
    if (placement?.first && !busyAction && action === 'mode:cancel') {
      cancelTransform()
      return
    }
    if (
      interactionLocked &&
      !action.startsWith('view:') &&
      !(placement && !busyAction && action.startsWith('mode:'))
    )
      return
    if ((cropDraft || transformDraft) && writing) return
    if (adjustmentHistory && e.target instanceof HTMLInputElement && e.target.type === 'number') e.target.blur()
    if (
      sel.active.current ||
      (sel.pending && !action.startsWith('view:') && action !== 'selection:none' &&
        !(action.startsWith('tool:') && action !== 'tool:crop' && action !== 'tool:transform')) ||
      (isReadOnly && action.startsWith('selection:'))
    )
      return
    if (!isReadOnly && brush.shortcut(action, e)) return
    const nextTool = resolveToolShortcut(action, {
      marquee: sel.marquee, paint: paint.lastTool, tone: brush.lastTone,
    })
    if (nextTool) {
      if (isReadOnly && (isBrushTool(nextTool) || nextTool === 'eyedropper')) return
      if (action !== 'tool:next-tone' || !e.repeat) selectTool(nextTool)
      return
    }
    switch (action) {
      case 'paint:fill':
        paint.open()
        break
      case 'paint:reset':
        resetPaint()
        break
      case 'paint:swap':
        swapPaint()
        break
      case 'selection:all':
        void sel.execute({ type: 'all' })
        break
      case 'selection:none':
        void sel.execute(null)
        break
      case 'selection:invert':
        if (selection) void sel.execute({ type: 'invert' })
        break
      case 'edit:undo':
        stepHistory(false)
        break
      case 'edit:redo':
        stepHistory(true)
        break
      case 'paint:invert':
        paint.invert()
        break
      case 'paint:foreground':
      case 'paint:background':
        paint.fill(action === 'paint:foreground' ? paint.settings.foreground : paint.settings.background, 1)
        break
      case 'layer:nudge': {
        const step = e.shiftKey ? 10 : 1
        const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0
        const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0
        if (isMarquee(tool) && selection) void sel.execute({ type: 'move', dx, dy })
        else if (activeLayer && movableLayer(activeLayer, activeLayers)) {
          handleUpdateLayer(activeLayer.id, {
            offset_x: activeLayer.offset_x + dx,
            offset_y: activeLayer.offset_y + dy,
          })
        }
        break
      }
      case 'layer:opacity': {
        if (!activeLayer || activeLayer.locked_all) break
        const previous = opacityDigit.current
        const digit = Number(e.key)
        const paired = previous?.layer === activeLayer.id && e.timeStamp - previous.at <= 700
        const opacity = (paired ? previous.value * 10 + digit : digit * 10 || 100) / 100
        opacityDigit.current = paired ? null : { layer: activeLayer.id, at: e.timeStamp, value: digit }
        if (opacity !== activeLayer.opacity) handleUpdateLayer(activeLayer.id, { opacity })
        break
      }
      case 'layer:new':
        handleQuickAddLayer()
        break
      case 'layer:new-dialog':
        setNewLayerOpen(true)
        break
      case 'layer:clip':
        if (activeLayer) toggleClip(activeLayer)
        break
      case 'layer:duplicate':
        copyLayer()
        break
      case 'layer:group':
        handleAddGroup(true)
        break
      case 'layer:ungroup':
        ungroup()
        break
      case 'layer:merge':
      case 'layer:merge-visible':
        void mergeLayers(action === 'layer:merge-visible')
        break
      case 'layer:next':
      case 'layer:previous': {
        const other = activeLayer && neighbor(activeLayers, activeLayer, action === 'layer:next')
        if (other) selectLayer(other.id)
        break
      }
      case 'layer:image':
      case 'layer:mask':
        if (activeLayer && (action === 'layer:image' || activeLayer.mask))
          selectLayer(activeLayer.id, false, action === 'layer:mask')
        break
      case 'layer:up':
      case 'layer:down':
      case 'layer:bottom':
      case 'layer:top':
        if (activeLayer)
          handleReorderLayer(
            activeLayer.id,
            (
              {
                'layer:up': 'up',
                'layer:down': 'down',
                'layer:bottom': 'bottom',
                'layer:top': 'top',
              } as const
            )[action],
          )
        break
      case 'view:fit':
        fitViewport()
        break
      case 'view:actual':
        setCamera({ ...cameraRef.current, zoom: 1 })
        break
      case 'view:zoom-in':
        setCamera({ ...cameraRef.current, zoom: clampZoom(cameraRef.current.zoom * 1.25) })
        break
      case 'view:zoom-out':
        setCamera({ ...cameraRef.current, zoom: clampZoom(cameraRef.current.zoom / 1.25) })
        break
      case 'doc:save':
        if (!e.repeat && !isReadOnly) syncNow()
        break
      case 'doc:close':
        if (!transformDraft && !cropDraft) onClose()
        break
      case 'mode:commit':
        if (transformDraft) void commitTransform()
        else if (cropDraft) void commitCrop()
        break
      case 'mode:cancel':
        if (transformDraft) cancelTransform()
        else if (cropDraft) cancelCrop()
        break
    }
  })
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => dispatchShortcut(e)
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false)
    }
    const onBlur = () => setSpacePressed(false)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // Coordinate conversions between viewport CSS pixels and document pixels.
  const docToScreen = useCallback(
    (docX: number, docY: number) => ({
      x: viewportSize.width / 2 + displayCamera.panX + (docX - activeCanvas.width / 2) * displayCamera.zoom,
      y: viewportSize.height / 2 + displayCamera.panY + (docY - activeCanvas.height / 2) * displayCamera.zoom,
    }),
    [viewportSize.width, viewportSize.height, displayCamera, activeCanvas.width, activeCanvas.height],
  )

  // Viewport pointer interactions (Pan, Zoom, Move Layer, Free Transform, Crop).
  const onViewportPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current || sel.active.current || paint.drag.current) return
    idlePreview.current?.abort()
    cancelPick()
    if (brush.down(e) || (e.button !== 0 && e.button !== 1)) return
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!rect) return
    const localX = e.clientX - rect.left
    const localY = e.clientY - rect.top
    setPointerLocal({ x: localX, y: localY })

    const start = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCamera: camera,
    }
    if (spacePressed || tool === 'hand' || e.button === 1) {
      e.currentTarget.setPointerCapture(e.pointerId)
      dragRef.current = { ...start, kind: 'pan' }
      setGesture({ kind: 'pan', x: localX, y: localY })
      return
    }

    if (busyAction || importingSource || pendingSize || sel.pending) return
    if (tool === 'zoom') {
      const factor = e.altKey ? 0.8 : 1.25
      const docPt = screenToDoc(localX, localY)
      const nextZoom = clampZoom(camera.zoom * factor)
      setCamera({
        zoom: nextZoom,
        panX: localX - viewportSize.width / 2 - (docPt.x - activeCanvas.width / 2) * nextZoom,
        panY: localY - viewportSize.height / 2 - (docPt.y - activeCanvas.height / 2) * nextZoom,
      })
      return
    }

    if (isPainting && !isReadOnly && !interactionLocked && !sel.pending) {
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      paint.begin(e.pointerId, screenToDoc(localX, localY), camera.zoom)
      if (paint.drag.current) e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    if (isMarquee(tool) && !isReadOnly && !interactionLocked) {
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      if (sel.begin(e.pointerId, screenToDoc(localX, localY), e, camera.zoom)) {
        try { e.currentTarget.setPointerCapture(e.pointerId) } catch {
          sel.cancel()
          setActionError('未能跟踪指针，请重新按下')
        }
      }
      return
    }
    if (tool === 'move' && !isReadOnly && !interactionLocked) {
      const compositor = compositorRef.current
      if (!compositor) return
      const pt = screenToDoc(localX, localY)
      if (autoSelect && (pt.x < 0 || pt.y < 0 || pt.x >= activeCanvas.width || pt.y >= activeCanvas.height)) return
      e.currentTarget.focus({ preventScroll: true })
      e.currentTarget.setPointerCapture(e.pointerId)
      const move: LayerMove = { delta: ZERO, released: false }
      dragRef.current = { ...start, kind: 'move', move }
      if (!autoSelect) {
        if (activeLayer && movableLayer(activeLayer, activeLayers)) move.layer = activeLayer
        return
      }

      const request = new AbortController()
      pendingPick.current = request
      void compositor.pickLayerAt(pt.x, pt.y, request.signal).then((id) => {
        if (request.signal.aborted || !id) return
        const layer = activeLayers.find((l) => l.id === id)
        if (!layer) return
        focusLayers(singleLayer(id))
        if (!movableLayer(layer, activeLayers)) return
        move.layer = layer
        if (move.released) commitMove(move)
        else if (move.delta.x || move.delta.y) {
          setMovePreview({ layerID: id, dx: move.delta.x, dy: move.delta.y })
        }
      }).catch((err: unknown) => {
        if (!request.signal.aborted) setActionError(err instanceof Error ? err.message : '读取图层像素失败')
      }).finally(() => {
        if (pendingPick.current === request) pendingPick.current = null
      })
      return
    }

    if (isReadOnly || !(e.target instanceof Element) || (!transformDraft && !cropDraft)) return
    const target = e.target
    const control = target.closest<HTMLElement>('[data-handle]')
    const handle = handles.find((h) => h === control?.dataset.handle)
    const inside = target.closest('[data-frame]')
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    if (transformDraft && transformSize) {
      const frame = placementRect(transformSize, transformDraft)
      const center = docToScreen(frame.x + frame.width / 2, frame.y + frame.height / 2)
      dragRef.current = {
        ...start, handle, startTransform: transformDraft, cursor: control?.style.cursor,
        kind: handle ? 'transform-scale' : inside ? 'transform-move' : 'transform-rotate',
        origin: { x: localX - center.x, y: localY - center.y },
      }
    } else if (cropDraft) {
      const pt = screenToDoc(localX, localY)
      dragRef.current = {
        ...start, handle, startCrop: cropDraft, cropPan, cursor: control?.style.cursor,
        kind: handle ? 'crop-handle' : inside && !drawOnCanvas ? 'crop-move' : 'crop-draw',
        origin: { x: Math.round(pt.x), y: Math.round(pt.y) },
      }
    }
  }

  const updateDrag = useCallback((
    clientX: number, clientY: number, { shiftKey, altKey }: Pick<MouseEvent, 'shiftKey' | 'altKey'>,
  ) => {
    const drag = dragRef.current
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!drag || !rect) return
    drag.last = { x: clientX, y: clientY }
    const dxScreen = clientX - drag.startClientX
    const dyScreen = clientY - drag.startClientY
    const dxDoc = dxScreen / drag.startCamera.zoom
    const dyDoc = dyScreen / drag.startCamera.zoom
    if (drag.move) {
      const { layer } = drag.move
      drag.move.delta = moveDelta(dxScreen, dyScreen, drag.startCamera.zoom)
      if (layer) {
        const { x: dx, y: dy } = drag.move.delta
        setMovePreview(dx || dy ? { layerID: layer.id, dx, dy } : null)
      }
      return
    }
    const delta = constrainedMove(dxDoc, dyDoc, shiftKey)
    if (drag.kind !== 'move' && drag.kind !== 'pan') {
      if (drag.kind === 'crop-draw' && Math.hypot(dxScreen, dyScreen) < 3) {
        if (drag.startCrop) setCropDraft(drag.startCrop)
        return
      }
      setGesture({ kind: drag.kind, cursor: drag.cursor, x: clientX - rect.left, y: clientY - rect.top })
    }

    if (drag.kind === 'pan') {
      setCamera({
        ...drag.startCamera,
        panX: drag.startCamera.panX + dxScreen,
        panY: drag.startCamera.panY + dyScreen,
      })
    } else if (drag.kind === 'transform-move' && drag.startTransform) {
      const t = drag.startTransform
      setTransformDraft({ ...t, tx: t.tx + delta.x, ty: t.ty + delta.y })
    } else if (drag.kind === 'transform-scale' && drag.startTransform && drag.handle && transformSize) {
      setTransformDraft(resizeTransform(drag.startTransform, transformSize, drag.handle,
        dxDoc, dyDoc, linked !== shiftKey, altKey))
    } else if (drag.kind === 'transform-rotate' && drag.startTransform && drag.origin) {
      const from = drag.origin
      setTransformDraft(rotateDraft(drag.startTransform, from,
        { x: from.x + dxScreen, y: from.y + dyScreen }, shiftKey))
    } else if (drag.kind === 'crop-move' && drag.startCrop && drag.cropPan) {
      const c = drag.startCrop
      setCropDraft({ ...c, x: c.x - delta.x, y: c.y - delta.y })
      setCropPan({ x: drag.cropPan.x + delta.x, y: drag.cropPan.y + delta.y })
    } else if (drag.kind === 'crop-handle' && drag.startCrop && drag.handle) {
      const c = drag.startCrop
      const constraint = ratio ?? (shiftKey ? c.width / c.height : null)
      const next = resizeCrop(c, drag.handle, dxDoc, dyDoc, constraint, altKey)
      setCropDraft(cropExtent && hasOverflow && !constraint && !altKey
        ? snapCropEdges(next, drag.handle, cropExtent, 6 / drag.startCamera.zoom)
        : next)
    } else if (drag.kind === 'crop-draw' && drag.origin) {
      setCropDraft(drawCrop(drag.origin, dxDoc, dyDoc, ratio ?? (shiftKey ? 1 : null), altKey))
    }
  }, [linked, ratio, transformSize, cropExtent, hasOverflow])

  // Recompute from the same pointer-down snapshot when the modifier changes
  // mid-gesture, even if the mouse hasn't moved since the last frame.
  useEffect(() => {
    const onModifier = (e: KeyboardEvent) => {
      const drag = dragRef.current
      if (!drag?.last || e.repeat || (e.key !== 'Shift' && e.key !== 'Alt')) return
      updateDrag(drag.last.x, drag.last.y, e)
    }
    window.addEventListener('keydown', onModifier)
    window.addEventListener('keyup', onModifier)
    return () => {
      window.removeEventListener('keydown', onModifier)
      window.removeEventListener('keyup', onModifier)
    }
  }, [updateDrag])

  const onViewportPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (brush.move(e)) {
      const drag = brush.active.current
      if (drag?.kind === 'sample' && drag.id === e.pointerId) {
        setPointerLocal({ x: e.clientX - drag.rect.left, y: e.clientY - drag.rect.top })
      }
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    setPointerLocal({ x: e.clientX - rect.left, y: e.clientY - rect.top })
    if(paint.drag.current?.pointer===e.pointerId){
      paint.move(screenToDoc(e.clientX-rect.left,e.clientY-rect.top),e.shiftKey,false)
      return
    }
    if (sel.active.current) {
      if (!(e.buttons & 1)) return
      sel.drag(e.pointerId,screenToDoc(e.clientX-rect.left,e.clientY-rect.top),e,spacePressed,false)
      return
    }
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    updateDrag(e.clientX, e.clientY, e)
  }

  const onViewportPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (brush.up(e)) return
    if (paint.drag.current?.pointer === e.pointerId) {
      const rect = e.currentTarget.getBoundingClientRect()
      if (e.type !== 'pointerup') paint.cancel()
      else paint.move(screenToDoc(e.clientX - rect.left, e.clientY - rect.top), e.shiftKey, true)
      return
    }
    const selectionDrag = sel.active.current
    if (selectionDrag?.id === e.pointerId) {
      const viewport = e.currentTarget
      const track = (event?: PointerEvent) => {
        if (sel.active.current !== selectionDrag) return
        if (!event || event.type === 'pointercancel') return sel.cancel()
        const rect = viewport.getBoundingClientRect()
        sel.drag(event.pointerId, screenToDoc(event.clientX - rect.left, event.clientY - rect.top),
          event, spacePressed, event.type === 'pointerup')
      }
      if (e.type === 'lostpointercapture') {
        selectionDrag.stopRecovery ??= recoverPointerCapture(viewport, e.nativeEvent, track, track)
      } else {
        selectionDrag.stopRecovery?.()
        track(e.nativeEvent)
      }
      return
    }
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    setGesture(null)
    if (e.type !== 'pointerup') {
      if (drag.startTransform) setTransformDraft(drag.startTransform)
      if (drag.startCrop) setCropDraft(drag.startCrop)
      if (drag.cropPan) setCropPan(drag.cropPan)
      if (drag.move) {
        cancelPick()
        setMovePreview(null)
      }
      return
    }
    if (drag.move) {
      drag.move.released = true
      drag.move.delta = moveDelta(e.clientX - drag.startClientX, e.clientY - drag.startClientY, drag.startCamera.zoom)
      if (drag.move.layer) commitMove(drag.move)
    }
  }

  const brushActive = brush.active
  // Non-passive wheel handler for smooth trackpad pan + pinch/Cmd+wheel zoom.
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      idlePreview.current?.abort()
      if (dragRef.current || brushActive.current) return
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect()
        const localX = e.clientX - rect.left
        const localY = e.clientY - rect.top
        setCamera((manual) => {
          const prev = manual ?? cameraRef.current
          const factor = Math.exp(-e.deltaY * 0.004)
          const nextZoom = clampZoom(prev.zoom * factor)
          const docX = (localX - el.clientWidth / 2 - prev.panX) / prev.zoom + activeCanvas.width / 2
          const docY = (localY - el.clientHeight / 2 - prev.panY) / prev.zoom + activeCanvas.height / 2
          return {
            zoom: nextZoom,
            panX: localX - el.clientWidth / 2 - (docX - activeCanvas.width / 2) * nextZoom,
            panY: localY - el.clientHeight / 2 - (docY - activeCanvas.height / 2) * nextZoom,
          }
        })
      } else {
        setCamera((manual) => {
          const prev = manual ?? cameraRef.current
          return { ...prev, panX: prev.panX - e.deltaX, panY: prev.panY - e.deltaY }
        })
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [activeCanvas.width, activeCanvas.height, brushActive])

  // Expose deterministic E2E debug handle while mounted.
  useEffect(() => {
    const handle: ImageEditorDebugHandle = {
      getTelemetry: () => compositorRef.current?.getTelemetry() ?? null,
      getLayout: () => layout,
      getGpuMode: () => gpuMode,
      getDeviceLost: () => Boolean(deviceLostInfo),
      getSessionRevision: () => sessionRef.current?.snapshot().base?.revision ?? null,
      getTabSessionID: () => sessionRef.current?.tabSessionID ?? null,
      resolveTabSessionIDDirect: () => resolveTabSessionID(),
      getLastPreviewError: () => lastPreviewErrorRef.current,
      verifyR24LowTierMultiLayerScaledPreview: async () => {
        const compositor = compositorRef.current
        const gpu = gpuRef.current
        if (!compositor || !gpu) throw new Error('Compositor not ready')
        const prevPref = perfPreference
        gpu.setPreference('low')
        compositor.invalidateAll()
        compositor.resetPeakPoolBytes()
        try {
          const W = 8192
          const H = 8192
          const edge = 512
          const tilesX = W / edge
          const tilesY = H / edge
          const layers: CompositorLayer[] = []
          const manifests = new Map<string, CompositorManifest>()
          for (let l = 0; l < 20; l++) {
            const rootID = `m2_r24_l${l}`
            const slots: { tx: number; ty: number; tile_id: string }[] = []
            for (let ty = 0; ty < tilesY; ty++) {
              for (let tx = 0; tx < tilesX; tx++) {
                slots.push({ tx, ty, tile_id: `r24_l${l}_${tx}_${ty}` })
              }
            }
            manifests.set(rootID, {
              tile_edge: edge,
              pixel_format: 'rgba8',
              bounds: { x: 0, y: 0, width: W, height: H },
              tiles: slots,
            })
            layers.push({
              id: `lyr_r24_${String(l).padStart(16, '0')}`,
              kind: 'pixel',
              parent_id: null,
              order: (l + 1) * 100,
              visible: true,
              blend_mode: 'normal',
              opacity: l === 0 ? 1 : 0.2,
              fill_opacity: 1,
              offset_x: 0,
              offset_y: 0,
              pixel_bounds: { x: 0, y: 0, width: W, height: H },
              manifest_root_id: rootID,
            })
          }
          const scene: CompositorScene = {
            revisionEpoch: 7024,
            canvasWidth: W,
            canvasHeight: H,
            layers,
            manifests,
          }
          // 1) Scaled 1600x1600 first strip (previously required 320 MiB > 192 MiB Low cap!)
          const firstStrip = await compositor.readbackCompositedBand(scene, 0, 64, 1600, 1600)
          // Compute exact expected RGBA for constant-per-layer solid colors blended in normal mode:
          let expR = 0
          let expG = 0
          let expB = 0
          let expA = 0
          for (let l = 0; l < 20; l++) {
            const sr = (40 + l * 9) / 255
            const sg = (80 + l * 6) / 255
            const sb = (140 + l * 4) / 255
            const sa = l === 0 ? 1 : 0.2
            const outA = sa + expA * (1 - sa)
            expR = (sr * sa + expR * expA * (1 - sa)) / outA
            expG = (sg * sa + expG * expA * (1 - sa)) / outA
            expB = (sb * sa + expB * expA * (1 - sa)) / outA
            expA = outA
          }
          const expRGBA = [
            Math.round(expR * 255),
            Math.round(expG * 255),
            Math.round(expB * 255),
            Math.round(expA * 255),
          ]
          let firstStripMaxAbsDiff = 0
          for (const pxIdx of [0, 399, 400, 799, 800, 1200, 1599]) {
            const baseOff = (32 * 1600 + pxIdx) * 4
            for (let c = 0; c < 4; c++) {
              const d = Math.abs(firstStrip[baseOff + c]! - expRGBA[c]!)
              if (d > firstStripMaxAbsDiff) firstStripMaxAbsDiff = d
            }
          }
          // 2) Full 1600x1600 idle preview path (`renderPreviewRGBA(scene, 1600)`) under Low tier!
          const preview = await compositor.renderPreviewRGBA(scene, 1600)
          let previewNonTransparentPixels = 0
          for (let i = 3; i < preview.rgba.length; i += 64) {
            if (preview.rgba[i]! > 0) previewNonTransparentPixels += 1
          }

          // 3) Extreme-wide valid 20000x5000 single layer (40x10 = 400 unique 512px tiles = 400 MiB > 192 MiB Low cap)
          //    scaled proportionally to 32x8 AND extreme 2x1 (single output pixel spans 200 unique tiles -> exercises intra-layer chunking!).
          const wideW = 20000
          const wideH = 5000
          const wideTilesX = Math.ceil(wideW / edge) // 40
          const wideTilesY = Math.ceil(wideH / edge) // 10
          const wideSlots: { tx: number; ty: number; tile_id: string }[] = []
          for (let ty = 0; ty < wideTilesY; ty++) {
            for (let tx = 0; tx < wideTilesX; tx++) {
              const tw = Math.min(edge, wideW - tx * edge)
              const th = Math.min(edge, wideH - ty * edge)
              wideSlots.push({ tx, ty, tile_id: `r24_wide_${tx}_${ty}_${tw}x${th}` })
            }
          }
          const wideScene: CompositorScene = {
            revisionEpoch: 7025,
            canvasWidth: wideW,
            canvasHeight: wideH,
            layers: [
              {
                id: 'lyr_r24_wide_00000000000',
                kind: 'pixel',
                parent_id: null,
                order: 100,
                visible: true,
                blend_mode: 'normal',
                opacity: 1,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: wideW, height: wideH },
                manifest_root_id: 'm2_r24_wide',
              },
            ],
            manifests: new Map([
              [
                'm2_r24_wide',
                {
                  tile_edge: edge,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: wideW, height: wideH },
                  tiles: wideSlots,
                },
              ],
            ]),
          }
          const wide32x8 = await compositor.readbackCompositedBand(wideScene, 0, 8, 32, 8)
          let wide32x8NonTransparentPixels = 0
          let wide32x8MaxAbsDiff = 0
          for (let y = 0; y < 8; y++) {
            for (let x = 0; x < 32; x++) {
              const off = (y * 32 + x) * 4
              if (wide32x8[off + 3]! > 0) wide32x8NonTransparentPixels += 1
              // Each tile uses constant [48, 160, 210, 255] with subtle unique LSB tag per (tx,ty) in B (+0..3)
              wide32x8MaxAbsDiff = Math.max(
                wide32x8MaxAbsDiff,
                Math.abs(wide32x8[off]! - 48),
                Math.abs(wide32x8[off + 1]! - 160),
                Math.abs(wide32x8[off + 3]! - 255),
              )
            }
          }
          // Extreme 2x1: each 1x1 strip covers 10008x5000 = 200 unique tiles (>192 MiB!) in one compositeNodeListBudgeted call!
          const wide2x1 = await compositor.readbackCompositedBand(wideScene, 0, 1, 2, 1)
          let wide2x1NonTransparentPixels = 0
          let wide2x1MaxAbsDiff = 0
          for (let x = 0; x < 2; x++) {
            const off = x * 4
            if (wide2x1[off + 3]! > 0) wide2x1NonTransparentPixels += 1
            wide2x1MaxAbsDiff = Math.max(
              wide2x1MaxAbsDiff,
              Math.abs(wide2x1[off]! - 48),
              Math.abs(wide2x1[off + 1]! - 160),
              Math.abs(wide2x1[off + 3]! - 255),
            )
          }

          const tel = compositor.getTelemetry()
          return {
            poolLimitBytes: tel.poolLimitBytes,
            peakPoolBytes: tel.peakPoolBytes,
            firstStripMaxAbsDiff,
            previewWidth: preview.width,
            previewHeight: preview.height,
            previewNonTransparentPixels,
            wide32x8Width: 32,
            wide32x8Height: 8,
            wide32x8NonTransparentPixels,
            wide32x8MaxAbsDiff,
            wide2x1NonTransparentPixels,
            wide2x1MaxAbsDiff,
          }
        } finally {
          gpu.setPreference(prevPref)
          compositor.invalidateAll()
          await poolRef.current?.clearAccountCleanCache(account).catch(() => {})
        }
      },
      verifyR25FailureRecoveryZeroLeak: async () => {
        const compositor = compositorRef.current
        const gpu = gpuRef.current
        const device = compositor?.getGpuDevice()
        if (!compositor || !gpu || !device) throw new Error('Compositor not ready')
        const prevPref = perfPreference
        gpu.setPreference('low')
        compositor.invalidateAll()
        const validationErrors: string[] = []
        device.pushErrorScope('validation')
        try {
          // Part A: 1 failing tile + 1 delayed 50ms succeeding tile -> MUST leave 0 pinned tiles!
          let parallelFailureRejected = false
          try {
            await compositor.ensureTilesResidentPinned(['missing_tile_must_abort', 'r25_delayed_50ms_tile'], true)
          } catch {
            parallelFailureRejected = true
          }
          await new Promise((r) => setTimeout(r, 120))
          const pinnedBytesAfterParallelFailure = (
            compositor as unknown as { tracker: { pinnedBytes: number } }
          ).tracker.pinnedBytes

          // Part B: 2048x2048 with 12 nested isolated groups under Low tier (192 MiB) -> allocation fails cleanly with scratch===0!
          const redTile = new Uint8Array(64 * 64 * 4)
          for (let i = 0; i < redTile.length; i += 4) {
            redTile[i] = 255
            redTile[i + 1] = 0
            redTile[i + 2] = 0
            redTile[i + 3] = 255
          }
          compositor.putLocalTilePixels('r25_red_tile', redTile, 64, 64, 'rgba8')
          const nestedLayers: CompositorLayer[] = []
          let parentID: string | null = null
          for (let g = 0; g < 12; g++) {
            const gid = `lyr_r25_grp_${String(g).padStart(12, '0')}`
            nestedLayers.push({
              id: gid,
              kind: 'group',
              parent_id: parentID,
              order: 100,
              visible: true,
              blend_mode: 'normal', // isolated group!
              opacity: 1,
              fill_opacity: 1,
              offset_x: 0,
              offset_y: 0,
              pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
            })
            parentID = gid
          }
          nestedLayers.push({
            id: 'lyr_r25_leaf_00000000000',
            kind: 'pixel',
            parent_id: parentID,
            order: 100,
            visible: true,
            blend_mode: 'normal',
            opacity: 1,
            fill_opacity: 1,
            offset_x: 0,
            offset_y: 0,
            pixel_bounds: { x: 0, y: 0, width: 64, height: 64 },
            manifest_root_id: 'm2_r25_red',
          })
          const nestedScene: CompositorScene = {
            revisionEpoch: 7025,
            canvasWidth: 2048,
            canvasHeight: 2048,
            layers: nestedLayers,
            manifests: new Map([
              [
                'm2_r25_red',
                {
                  tile_edge: 512,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: 64, height: 64 },
                  tiles: [{ tx: 0, ty: 0, tile_id: 'r25_red_tile' }],
                },
              ],
            ]),
          }
          let nestedGroupsRejected = false
          const enc = device.createCommandEncoder({ label: 'r25-nested-test' })
          try {
            compositor.compositeRectToTexture(
              device,
              enc,
              nestedScene,
              { x: 0, y: 0, width: 2048, height: 2048 },
              2048,
              2048,
              1,
              true,
            )
          } catch {
            nestedGroupsRejected = true
          }
          compositor.flushPendingDestroy()
          const telAfterFail = compositor.getTelemetry()

          // Verify same device retries a normal frame cleanly after allocation failure!
          const normalScene: CompositorScene = {
            revisionEpoch: 7026,
            canvasWidth: 64,
            canvasHeight: 64,
            layers: [
              {
                id: 'lyr_r25_retry_0000000000',
                kind: 'pixel',
                parent_id: null,
                order: 100,
                visible: true,
                blend_mode: 'normal',
                opacity: 1,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: 64, height: 64 },
                manifest_root_id: 'm2_r25_red',
              },
            ],
            manifests: nestedScene.manifests,
          }
          const retryBand = await compositor.readbackCompositedBand(normalScene, 0, 64, 64, 64)
          const valErr = await device.popErrorScope()
          if (valErr) validationErrors.push(valErr.message)
          return {
            parallelFailureRejected,
            pinnedBytesAfterParallelFailure,
            nestedGroupsRejected,
            scratchBytesAfterFailure: telAfterFail.poolBreakdown.scratch,
            bufferBytesAfterFailure: telAfterFail.poolBreakdown.buffers,
            retryRedPixel: [retryBand[0]!, retryBand[1]!, retryBand[2]!, retryBand[3]!],
            validationErrors,
          }
        } catch (err) {
          const valErr = await device.popErrorScope()
          if (valErr) validationErrors.push(valErr.message)
          throw err
        } finally {
          gpu.setPreference(prevPref)
          compositor.invalidateAll()
          await poolRef.current?.clearAccountCleanCache(account).catch(() => {})
        }
      },
      verifyR26TileEdge256Transform: async () => {
        const compositor = compositorRef.current
        const pool = poolRef.current
        const session = sessionRef.current
        if (!compositor || !pool || !session) throw new Error('Editor not ready')
        const W = 512
        const H = 512
        const full = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            full[i] = (x * 5) & 255
            full[i + 1] = (y * 3) & 255
            full[i + 2] = ((x ^ y) * 7) & 255
            full[i + 3] = 255
          }
        }
        const srcTiles = sliceRgbaIntoTiles(full, W, H, 256)
        const slots: { tx: number; ty: number; tile_id: string }[] = []
        for (const t of srcTiles) {
          const id = `r26_256_${t.tx}_${t.ty}`
          compositor.putLocalTilePixels(id, t.pixels, t.width, t.height, 'rgba8')
          slots.push({ tx: t.tx, ty: t.ty, tile_id: id })
        }
        const manifest: CompositorManifest = {
          tile_edge: 256,
          pixel_format: 'rgba8',
          bounds: { x: 0, y: 0, width: W, height: H },
          tiles: slots,
        }
        const layer: CompositorLayer = {
          id: 'lyr_r26_256_000000000000',
          kind: 'pixel',
          parent_id: null,
          order: 100,
          visible: true,
          blend_mode: 'normal',
          opacity: 1,
          fill_opacity: 1,
          offset_x: 0,
          offset_y: 0,
          pixel_bounds: { x: 0, y: 0, width: W, height: H },
          manifest_root_id: 'm2_r26_src',
        }
        const res = await compositor.commitFreeTransform(layer, manifest, {
          tx: 1,
          ty: 0,
          scaleX: 1,
          scaleY: 1,
          rotationRad: 0,
          pivotX: 256,
          pivotY: 256,
        })
        const up = await encodeAndUploadTiles({
          account,
          documentID,
          pool,
          compositor,
          session,
          bounds: res.bounds,
          tileEdge: res.tileEdge,
          tiles: res.tiles,
        })
        const maxTileEdge = res.tiles.reduce((m, t) => Math.max(m, t.width, t.height), 0)
        return {
          tileEdge: res.tileEdge,
          tileCount: res.tiles.length,
          maxTileEdge,
          uploadedTileEdge: up.manifest.tile_edge,
        }
      },
      verifyR27MotionFallbackNoPrematureHd: async () => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        // 1) Settle zoomed-out 25% view (mip 2 covers entire canvas in viewportPyramid)
        compositor.evictGpuTiles()
        compositor.setCamera({ zoom: 0.25, panX: 0, panY: 0 })
        await new Promise<void>((r) => requestAnimationFrame(() => r()))
        const warmDeadline = performance.now() + 8000
        while (
          (compositor.getTelemetry().inFlightVisibleTiles > 0 || compositor.getTelemetry().previewMode !== 'hd') &&
          performance.now() < warmDeadline
        ) {
          await new Promise<void>((r) => setTimeout(r, 4))
        }
        const uploadedBefore = compositor.getTelemetry().tilesUploadedCount
        // 2) Jump straight to 100% zoom (mip 0 NOT resident yet, while mip 2 covers visRect -> motionFallback!)
        compositor.setCamera({ zoom: 1.0, panX: 0, panY: 0 })
        await new Promise<void>((r) => requestAnimationFrame(() => r()))
        const previewModeOnMotionFrame = compositor.getTelemetry().previewMode
        // 3) Wait for settle + real mip 0 HD tile decode & composite!
        const settleDeadline = performance.now() + 8000
        while (
          (compositor.getTelemetry().inFlightVisibleTiles > 0 || compositor.getTelemetry().previewMode !== 'hd') &&
          performance.now() < settleDeadline
        ) {
          await new Promise<void>((r) => setTimeout(r, 4))
        }
        const telAfter = compositor.getTelemetry()
        return {
          previewModeOnMotionFrame,
          previewModeAfterSettle: telAfter.previewMode,
          hdTilesUploaded: telAfter.tilesUploadedCount - uploadedBefore,
        }
      },
      getStrokeTrace: () => sessionRef.current?.strokeTrace() ?? [],
      getSessionSummary: () => {
        const snap = sessionRef.current?.snapshot()
        if (!snap) return null
        return {
          pendingStrokes: snap.pendingStrokes,
          renderedTransforms: sessionRef.current!.renderedTransformCount,
          revision: snap.base?.revision ?? null,
          statusKind: snap.status.kind,
          draftDurable: !!snap.localSave?.durable,
          notice: snap.notice,
          conflictNotice: snap.conflictNotice,
          recoveredOpfsCount: snap.recoveredOpfsOps.length,
          pixelUsage: snap.pixelUsage,
          layerCount: snap.projected?.layers.length ?? 0,
          canvasWidth: snap.projected?.canvas.width ?? 0,
          canvasHeight: snap.projected?.canvas.height ?? 0,
        }
      },
      setCamera: (next) => setCamera(next),
      setPreference: (mode) => {
        setPerfPreference(mode)
        writePerformanceMode(window.localStorage, mode)
        gpuRef.current?.setPreference(mode)
      },
      evictGpuTiles: () => compositorRef.current?.evictGpuTiles(),
      simulateDeviceLoss: () => {
        gpuRef.current?.simulateDeviceLossForTest()
      },
      reconnectGpu: async () => {
        const gpu = gpuRef.current
        if (!gpu) return
        await gpu.reconnect()
        compositorRef.current?.scheduleRender()
      },
      runExport: async (options) => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        const scene = activeState
          ? toCompositorScene(
              activeState,
              previewState ? activeManifests : await sessionRef.current!.pixelsForRead(activeState.layers,
                (id, tile) => compositor.adoptImportedTile(id, tile)),
              sessionRef.current?.snapshot().revisionEpoch ?? 1,
              null,
            )
          : null
        if (!scene) throw new Error('No active scene')
        return runStripedExport(compositor, { ...options, scene })
      },
      benchmarkPanZoom: async (steps = 40, includeDistantSwap = false) => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        // 1. Measure multi-Worker HD convergence across pan/zoom moves (100% / 200% detail swaps)
        // on real unique HTTP/OPFS-cached tiles.
        compositor.resetFrameStats()
        const hdConvergenceSamples: number[] = []
        const hdMoves: ViewportCamera[] = [
          { zoom: 1.0, panX: 520, panY: 0 },
          { zoom: 1.0, panX: 520, panY: 520 },
          { zoom: 2.0, panX: -1200, panY: 0 },
          { zoom: 2.0, panX: -1200, panY: -1200 },
          { zoom: 1.5, panX: 1100, panY: -700 },
          { zoom: 2.0, panX: 1400, panY: 1400 },
        ]
        // In the masked fixture, scheduling a slower composite can allow the
        // entire normal route to be prefetched while settling the centre.
        if (includeDistantSwap) hdMoves.push({ zoom: 2, panX: -3400, panY: 0 })
        // Warm local/OPFS cache on first pass, then evict 100% of GPU tile textures and measure
        // genuine multi-Worker OPFS hot-cache decode -> GPU upload convergence across distinct
        // un-resident pan/zoom regions (starting from settled center view).
        for (const cam of [{ zoom: 1.0, panX: 0, panY: 0 }, ...hdMoves]) {
          compositor.setCamera(cam)
          await new Promise<void>((r) => requestAnimationFrame(() => r()))
          const deadline = performance.now() + 8000
          while (
            (compositor.getTelemetry().inFlightVisibleTiles > 0 || compositor.getTelemetry().previewMode !== 'hd') &&
            performance.now() < deadline
          ) {
            await new Promise<void>((r) => setTimeout(r, 4))
          }
        }
        // Allow async OPFS clean-cache writes & any idle prefetch to finish before evicting GPU residency.
        const idleDeadline = performance.now() + 3000
        while (compositor.getTelemetry().inFlightTiles > 0 && performance.now() < idleDeadline) {
          await new Promise<void>((r) => setTimeout(r, 4))
        }
        await new Promise<void>((r) => setTimeout(r, 350))
        compositor.evictGpuTiles()
        // Re-settle center 100% view before measuring incremental pan/zoom HD swaps across fresh tile regions.
        compositor.setCamera({ zoom: 1.0, panX: 0, panY: 0 })
        await new Promise<void>((r) => requestAnimationFrame(() => r()))
        const centerDeadline = performance.now() + 5000
        while (
          (compositor.getTelemetry().inFlightVisibleTiles > 0 || compositor.getTelemetry().previewMode !== 'hd') &&
          performance.now() < centerDeadline
        ) {
          await new Promise<void>((r) => setTimeout(r, 4))
        }
        compositor.resetFrameStats()
        const uploadedBeforeHd = compositor.getTelemetry().tilesUploadedCount
        const hdWork = []
        for (const cam of hdMoves) {
          const before = compositor.viewportStreamStats()
          const tSwap0 = performance.now()
          compositor.setCamera(cam)
          await new Promise<void>((r) => requestAnimationFrame(() => r()))
          const deadline = performance.now() + 5000
          while (
            (compositor.getTelemetry().inFlightVisibleTiles > 0 || compositor.getTelemetry().previewMode !== 'hd') &&
            performance.now() < deadline
          ) {
            await new Promise<void>((r) => setTimeout(r, 2))
          }
          const tSwapMs = performance.now() - tSwap0
          hdConvergenceSamples.push(tSwapMs)
          const after = compositor.viewportStreamStats()
          hdWork.push({
            cleanHits: after.cleanHits - before.cleanHits,
            downloads: after.downloads - before.downloads,
            uploadCpuMs: after.uploadCpuMs - before.uploadCpuMs,
          })
        }
        const hdTilesDecoded = compositor.getTelemetry().tilesUploadedCount - uploadedBeforeHd

        // Warm mip pyramid levels (25%, 50%, 100%) before steady-state 25%-200% pan/zoom sweep.
        for (const z of [0.25, 0.5, 1.0]) {
          compositor.setCamera({ zoom: z, panX: 0, panY: 0 })
          await new Promise<void>((r) => requestAnimationFrame(() => r()))
          const deadline = performance.now() + 8000
          while (
            (compositor.getTelemetry().inFlightVisibleTiles > 0 || compositor.getTelemetry().previewMode !== 'hd') &&
            performance.now() < deadline
          ) {
            await new Promise<void>((r) => setTimeout(r, 4))
          }
          await new Promise<void>((r) => requestAnimationFrame(() => r()))
        }
        compositor.resetFrameStats()

        // 2. Measure true presented rAF frame intervals (t[i] - t[i-1]) across 25%-200% pan/zoom.
        const rafTimestamps: number[] = []
        await new Promise<void>((resolve) => {
          let i = 0
          const tick = (now: number) => {
            rafTimestamps.push(now)
            if (i >= steps) {
              resolve()
              return
            }
            const t = i / Math.max(1, steps - 1)
            const zoom = 0.25 + t * 1.75
            const panX = Math.sin(t * Math.PI * 2) * 160
            const panY = Math.cos(t * Math.PI * 2) * 110
            compositor.setCamera({ zoom, panX, panY })
            i += 1
            requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        })

        const rafIntervalsMs: number[] = []
        for (let k = 1; k < rafTimestamps.length; k++) {
          rafIntervalsMs.push(rafTimestamps[k]! - rafTimestamps[k - 1]!)
        }
        const sorted = [...rafIntervalsMs].sort((a, b) => a - b)
        const rafP95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
        const avgMs = rafIntervalsMs.reduce((a, b) => a + b, 0) / Math.max(1, rafIntervalsMs.length)
        const steady = rafIntervalsMs.slice(3)
        const sortedSteady = [...steady].sort((a, b) => a - b)
        const steadyRafP95Ms =
          sortedSteady[Math.min(sortedSteady.length - 1, Math.floor(sortedSteady.length * 0.95))] ?? rafP95Ms
        const steadyAvg = steady.reduce((a, b) => a + b, 0) / Math.max(1, steady.length)
        const tel = compositor.getTelemetry()
        const sortedHd = [...hdConvergenceSamples].sort((a, b) => a - b)
        const hdP95 = sortedHd[Math.min(sortedHd.length - 1, Math.floor(sortedHd.length * 0.95))] ?? 0
        return {
          frames: rafIntervalsMs.length,
          rafP95Ms,
          rafAvgFps: avgMs > 0 ? 1000 / avgMs : 60,
          steadyRafP95Ms,
          steadyRafFps: steadyAvg > 0 ? 1000 / steadyAvg : 60,
          gpuSubmitP95Ms: tel.p95FrameMs,
          hdConvergenceMs: hdConvergenceSamples.at(-1) ?? null,
          hdConvergenceP95Ms: hdP95,
          hdConvergenceSamples,
          hdWork,
          hdTilesDecoded,
          rafIntervalsMs,
        }
      },
      verifyGpuValidationAndPixels: async () => {
        const compositor = compositorRef.current
        const device = compositor?.getGpuDevice()
        if (!compositor || !device) throw new Error('WebGPU compositor not ready')

        const validationErrors: string[] = []
        const makeSolidTile = (w: number, h: number, rgba: readonly [number, number, number, number]) => {
          const out = new Uint8Array(w * h * 4)
          for (let i = 0; i < out.length; i += 4) {
            out[i] = rgba[0]
            out[i + 1] = rgba[1]
            out[i + 2] = rgba[2]
            out[i + 3] = rgba[3]
          }
          return out
        }

        device.pushErrorScope('validation')
        try {
          const W = 128
          const H = 128
          // 1. Single opaque red pixel layer [255, 0, 0, 255]
          const redPx = makeSolidTile(W, H, [255, 0, 0, 255])
          compositor.putLocalTilePixels('b2_red_tile', redPx, W, H, 'rgba8')
          const redScene: CompositorScene = {
            revisionEpoch: 5001,
            canvasWidth: W,
            canvasHeight: H,
            layers: [
              {
                id: 'lyr_b2_red_00000000000000',
                kind: 'pixel',
                parent_id: null,
                order: 100,
                visible: true,
                blend_mode: 'normal',
                opacity: 1,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: W, height: H },
                manifest_root_id: 'm2_b2_red',
              },
            ],
            manifests: new Map([
              [
                'm2_b2_red',
                {
                  tile_edge: 512,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: W, height: H },
                  tiles: [{ tx: 0, ty: 0, tile_id: 'b2_red_tile' }],
                },
              ],
            ]),
          }
          compositor.invalidateAll()
          compositor.setActiveLayer(null)
          compositor.setScene(redScene)
          compositor.setCamera({ zoom: 1, panX: 0, panY: 0 })
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          const vpRed = await compositor.readbackViewportPyramidRgba(0)
          const expRed = await compositor.readbackCompositedBand(redScene, 0, H, W, H)
          const redPixelViewport = vpRed ? [vpRed.rgba[0]!, vpRed.rgba[1]!, vpRed.rgba[2]!, vpRed.rgba[3]!] : [0, 0, 0, 0]
          const redPixelExport = [expRed[0]!, expRed[1]!, expRed[2]!, expRed[3]!]

          // 2. 2-layer blend (bottom [200, 120, 60, 255] + top [80, 180, 220, 255] multiply @ 0.75)
          const botColor: [number, number, number, number] = [200, 120, 60, 255]
          const topColor: [number, number, number, number] = [80, 180, 220, 255]
          compositor.putLocalTilePixels('b2_bot_tile', makeSolidTile(W, H, botColor), W, H, 'rgba8')
          compositor.putLocalTilePixels('b2_top_tile', makeSolidTile(W, H, topColor), W, H, 'rgba8')
          const twoLayerScene: CompositorScene = {
            revisionEpoch: 5002,
            canvasWidth: W,
            canvasHeight: H,
            layers: [
              {
                id: 'lyr_b2_bot_00000000000000',
                kind: 'pixel',
                parent_id: null,
                order: 100,
                visible: true,
                blend_mode: 'normal',
                opacity: 1,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: W, height: H },
                manifest_root_id: 'm2_b2_bot',
              },
              {
                id: 'lyr_b2_top_00000000000000',
                kind: 'pixel',
                parent_id: null,
                order: 200,
                visible: true,
                blend_mode: 'multiply',
                opacity: 0.75,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: W, height: H },
                manifest_root_id: 'm2_b2_top',
              },
            ],
            manifests: new Map([
              [
                'm2_b2_bot',
                {
                  tile_edge: 512,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: W, height: H },
                  tiles: [{ tx: 0, ty: 0, tile_id: 'b2_bot_tile' }],
                },
              ],
              [
                'm2_b2_top',
                {
                  tile_edge: 512,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: W, height: H },
                  tiles: [{ tx: 0, ty: 0, tile_id: 'b2_top_tile' }],
                },
              ],
            ]),
          }
          const expectedTwo = cpuCompositeOver(
            cpuCompositeOver([0, 0, 0, 0], botColor, blendModeCode('normal'), 1),
            topColor,
            blendModeCode('multiply'),
            0.75,
          )
          compositor.invalidateAll()
          compositor.setScene(twoLayerScene)
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          const vpTwo = await compositor.readbackViewportPyramidRgba(0)
          const expTwo = await compositor.readbackCompositedBand(twoLayerScene, 0, H, W, H)
          let twoLayerMaxAbsDiffViewport = vpTwo ? 0 : 255
          if (vpTwo) {
            for (let c = 0; c < 4; c++) {
              twoLayerMaxAbsDiffViewport = Math.max(twoLayerMaxAbsDiffViewport, Math.abs(vpTwo.rgba[c]! - expectedTwo[c]!))
            }
          }
          let twoLayerMaxAbsDiffExport = 0
          for (let i = 0; i < expTwo.length; i += 4) {
            for (let c = 0; c < 4; c++) {
              twoLayerMaxAbsDiffExport = Math.max(twoLayerMaxAbsDiffExport, Math.abs(expTwo[i + c]! - expectedTwo[c]!))
            }
          }

          // 3. Nested isolated group (multiply @ 0.6) inside a pass_through group over opaque background!
          const child1Color: [number, number, number, number] = [240, 100, 160, 255]
          const child2Color: [number, number, number, number] = [60, 210, 190, 180]
          compositor.putLocalTilePixels('b2_c1_tile', makeSolidTile(W, H, child1Color), W, H, 'rgba8')
          compositor.putLocalTilePixels('b2_c2_tile', makeSolidTile(W, H, child2Color), W, H, 'rgba8')
          const isoScene: CompositorScene = {
            revisionEpoch: 5003,
            canvasWidth: W,
            canvasHeight: H,
            layers: [
              {
                id: 'lyr_b2_bg_000000000000000',
                kind: 'pixel',
                parent_id: null,
                order: 100,
                visible: true,
                blend_mode: 'normal',
                opacity: 1,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: W, height: H },
                manifest_root_id: 'm2_b2_bot',
              },
              {
                id: 'lyr_b2_pt_grp_00000000000',
                kind: 'group',
                parent_id: null,
                order: 200,
                visible: true,
                blend_mode: 'pass_through',
                opacity: 1,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
              },
              {
                id: 'lyr_b2_iso_grp_0000000000',
                kind: 'group',
                parent_id: 'lyr_b2_pt_grp_00000000000',
                order: 100,
                visible: true,
                blend_mode: 'screen',
                opacity: 0.6,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
              },
              {
                id: 'lyr_b2_c1_000000000000000',
                kind: 'pixel',
                parent_id: 'lyr_b2_iso_grp_0000000000',
                order: 100,
                visible: true,
                blend_mode: 'normal',
                opacity: 1,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: W, height: H },
                manifest_root_id: 'm2_b2_c1',
              },
              {
                id: 'lyr_b2_c2_000000000000000',
                kind: 'pixel',
                parent_id: 'lyr_b2_iso_grp_0000000000',
                order: 200,
                visible: true,
                blend_mode: 'soft_light',
                opacity: 0.8,
                fill_opacity: 1,
                offset_x: 0,
                offset_y: 0,
                pixel_bounds: { x: 0, y: 0, width: W, height: H },
                manifest_root_id: 'm2_b2_c2',
              },
            ],
            manifests: new Map([
              [
                'm2_b2_bot',
                {
                  tile_edge: 512,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: W, height: H },
                  tiles: [{ tx: 0, ty: 0, tile_id: 'b2_bot_tile' }],
                },
              ],
              [
                'm2_b2_c1',
                {
                  tile_edge: 512,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: W, height: H },
                  tiles: [{ tx: 0, ty: 0, tile_id: 'b2_c1_tile' }],
                },
              ],
              [
                'm2_b2_c2',
                {
                  tile_edge: 512,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: W, height: H },
                  tiles: [{ tx: 0, ty: 0, tile_id: 'b2_c2_tile' }],
                },
              ],
            ]),
          }
          // Independent CPU isolated group evaluation:
          const isoStep1 = cpuCompositeOver([0, 0, 0, 0], child1Color, blendModeCode('normal'), 1)
          const isoGroupOut = cpuCompositeOver(isoStep1, child2Color, blendModeCode('soft_light'), 0.8)
          const bgOut = cpuCompositeOver([0, 0, 0, 0], botColor, blendModeCode('normal'), 1)
          const expectedIso = cpuCompositeOver(bgOut, isoGroupOut, blendModeCode('screen'), 0.6)

          compositor.invalidateAll()
          compositor.setScene(isoScene)
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          const vpIso = await compositor.readbackViewportPyramidRgba(0)
          const expIso = await compositor.readbackCompositedBand(isoScene, 0, H, W, H)
          let isolatedGroupMaxAbsDiffViewport = vpIso ? 0 : 255
          if (vpIso) {
            for (let c = 0; c < 4; c++) {
              isolatedGroupMaxAbsDiffViewport = Math.max(
                isolatedGroupMaxAbsDiffViewport,
                Math.abs(vpIso.rgba[c]! - expectedIso[c]!),
              )
            }
          }
          let isolatedGroupMaxAbsDiffExport = 0
          for (let i = 0; i < expIso.length; i += 4) {
            for (let c = 0; c < 4; c++) {
              isolatedGroupMaxAbsDiffExport = Math.max(
                isolatedGroupMaxAbsDiffExport,
                Math.abs(expIso[i + c]! - expectedIso[c]!),
              )
            }
          }

          const valErr = await device.popErrorScope()
          if (valErr) validationErrors.push(valErr.message)
          return {
            validationErrors,
            redPixelViewport,
            redPixelExport,
            twoLayerMaxAbsDiffViewport,
            twoLayerMaxAbsDiffExport,
            isolatedGroupMaxAbsDiffViewport,
            isolatedGroupMaxAbsDiffExport,
          }
        } catch (err) {
          const valErr = await device.popErrorScope().catch(() => null)
          if (valErr) validationErrors.push(valErr.message)
          throw err
        }
      },
      verifyLowTierStripExportAndStrictAbort: async () => {
        const compositor = compositorRef.current
        const gpu = gpuRef.current
        if (!compositor || !gpu) throw new Error('Compositor not ready')

        const prevPref = perfPreference
        gpu.setPreference('low')
        compositor.invalidateAll()
        compositor.resetPeakPoolBytes()

        // 8192x8192 image with 256 UNIQUE 512x512 RGBA8 tiles (256 MiB > 192 MiB Low-tier cap!).
        const W = 8192
        const H = 8192
        const edge = 512
        const tilesX = W / edge // 16
        const tilesY = H / edge // 16
        const slots: { tx: number; ty: number; tile_id: string }[] = []
        for (let ty = 0; ty < tilesY; ty++) {
          for (let tx = 0; tx < tilesX; tx++) {
            slots.push({ tx, ty, tile_id: `lowtier_u_${tx}_${ty}` })
          }
        }
        const totalUniqueTileBytes = tilesX * tilesY * edge * edge * 4 // 256 MiB
        const scene: CompositorScene = {
          revisionEpoch: 6001,
          canvasWidth: W,
          canvasHeight: H,
          layers: [
            {
              id: 'lyr_b5_8k_000000000000000',
              kind: 'pixel',
              parent_id: null,
              order: 100,
              visible: true,
              blend_mode: 'normal',
              opacity: 1,
              fill_opacity: 1,
              offset_x: 0,
              offset_y: 0,
              pixel_bounds: { x: 0, y: 0, width: W, height: H },
              manifest_root_id: 'm2_b5_8k',
            },
          ],
          manifests: new Map([
            [
              'm2_b5_8k',
              {
                tile_edge: edge,
                pixel_format: 'rgba8',
                bounds: { x: 0, y: 0, width: W, height: H },
                tiles: slots,
              },
            ],
          ]),
        }

        const expectedRgba = (docX: number, docY: number): [number, number, number, number] => {
          const tx = Math.floor(docX / edge)
          const ty = Math.floor(docY / edge)
          const lx = docX - tx * edge
          const ly = docY - ty * edge
          return [
            (tx * 13 + lx) & 255,
            (ty * 17 + ly) & 255,
            ((tx ^ ty) * 23 + ((lx ^ ly) & 63)) & 255,
            255,
          ]
        }

        const diffStrip = (band: Uint8Array, startY: number, rows: number) => {
          let maxDiff = 0
          for (let r = 0; r < rows; r++) {
            const docY = startY + r
            for (let x = 0; x < W; x += 17) {
              const idx = (r * W + x) * 4
              const exp = expectedRgba(x, docY)
              for (let c = 0; c < 4; c++) {
                const d = Math.abs(band[idx + c]! - exp[c]!)
                if (d > maxDiff) maxDiff = d
              }
            }
            // Also check exact tile-boundary columns (511, 512, 4095, 4096, 8191)
            for (const bx of [0, 511, 512, 2047, 2048, 4095, 4096, 7679, 7680, 8191]) {
              const idx = (r * W + bx) * 4
              const exp = expectedRgba(bx, docY)
              for (let c = 0; c < 4; c++) {
                const d = Math.abs(band[idx + c]! - exp[c]!)
                if (d > maxDiff) maxDiff = d
              }
            }
          }
          return maxDiff
        }

        try {
          // Walk through ALL 16 tile rows (256 unique tiles = 256 MiB > 192 MiB cap!) reading
          // representative strips from every tile row so eviction is genuinely forced!
          let firstStripMaxAbsDiff = 0
          let middleBoundaryStripMaxAbsDiff = 0
          let lastStripMaxAbsDiff = 0
          for (let ty = 0; ty < tilesY; ty++) {
            const y = ty === 0 ? 0 : ty === 8 ? 4064 : ty === 15 ? 8128 : ty * edge
            const rows = 64
            const band = await compositor.readbackCompositedBand(scene, y, rows, W, H)
            const diff = diffStrip(band, y, rows)
            if (ty === 0) firstStripMaxAbsDiff = diff
            if (ty === 8) middleBoundaryStripMaxAbsDiff = diff
            if (ty === 15) lastStripMaxAbsDiff = diff
            if (diff > 0 && ty !== 0 && ty !== 8 && ty !== 15) {
              middleBoundaryStripMaxAbsDiff = Math.max(middleBoundaryStripMaxAbsDiff, diff)
            }
          }
          const tel = compositor.getTelemetry()

          // Verify missing tile aborts export with explicit error (NEVER silently skips!).
          const brokenScene: CompositorScene = {
            ...scene,
            revisionEpoch: 6002,
            manifests: new Map([
              [
                'm2_b5_8k',
                {
                  tile_edge: edge,
                  pixel_format: 'rgba8',
                  bounds: { x: 0, y: 0, width: W, height: H },
                  tiles: [{ tx: 0, ty: 0, tile_id: 'missing_tile_must_abort' }],
                },
              ],
            ]),
          }
          let missingTileAborted = false
          let missingTileError = ''
          try {
            await compositor.readbackCompositedBand(brokenScene, 0, 64, 512, 512)
          } catch (err) {
            missingTileAborted = true
            missingTileError = err instanceof Error ? err.message : String(err)
          }

          return {
            totalUniqueTileBytes,
            poolLimitBytes: tel.poolLimitBytes,
            peakPoolBytes: tel.peakPoolBytes,
            firstStripMaxAbsDiff,
            middleBoundaryStripMaxAbsDiff,
            lastStripMaxAbsDiff,
            missingTileAborted,
            missingTileError,
          }
        } finally {
          gpu.setPreference(prevPref)
        }
      },
      verifyBelowCacheAndScissor: async () => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        const W = 512
        const H = 512
        const mkSolid = (w: number, h: number, r: number, g: number, b: number, a: number) => {
          const buf = new Uint8Array(w * h * 4)
          for (let i = 0; i < buf.length; i += 4) {
            buf[i] = r
            buf[i + 1] = g
            buf[i + 2] = b
            buf[i + 3] = a
          }
          return buf
        }
        compositor.putLocalTilePixels('b7_bot', mkSolid(W, H, 40, 80, 140, 255), W, H, 'rgba8')
        compositor.putLocalTilePixels('b7_mid', mkSolid(W, H, 200, 100, 50, 128), W, H, 'rgba8')
        compositor.putLocalTilePixels('b7_top', mkSolid(128, 128, 30, 220, 120, 200), 128, 128, 'rgba8')
        const manifests = new Map<string, CompositorManifest>([
          ['m2_b7_bot', { tile_edge: 512, pixel_format: 'rgba8', bounds: { x: 0, y: 0, width: W, height: H }, tiles: [{ tx: 0, ty: 0, tile_id: 'b7_bot' }] }],
          ['m2_b7_mid', { tile_edge: 512, pixel_format: 'rgba8', bounds: { x: 0, y: 0, width: W, height: H }, tiles: [{ tx: 0, ty: 0, tile_id: 'b7_mid' }] }],
          ['m2_b7_top', { tile_edge: 512, pixel_format: 'rgba8', bounds: { x: 0, y: 0, width: 128, height: 128 }, tiles: [{ tx: 0, ty: 0, tile_id: 'b7_top' }] }],
        ])
        const baseLayers: CompositorLayer[] = [
          { id: 'lyr_b7_bot_00000000000000', kind: 'pixel', parent_id: null, order: 100, visible: true, blend_mode: 'normal', opacity: 1, fill_opacity: 1, offset_x: 0, offset_y: 0, pixel_bounds: { x: 0, y: 0, width: W, height: H }, manifest_root_id: 'm2_b7_bot' },
          { id: 'lyr_b7_mid_00000000000000', kind: 'pixel', parent_id: null, order: 200, visible: true, blend_mode: 'normal', opacity: 1, fill_opacity: 1, offset_x: 0, offset_y: 0, pixel_bounds: { x: 0, y: 0, width: W, height: H }, manifest_root_id: 'm2_b7_mid' },
          { id: 'lyr_b7_top_00000000000000', kind: 'pixel', parent_id: null, order: 300, visible: true, blend_mode: 'normal', opacity: 1, fill_opacity: 1, offset_x: 32, offset_y: 32, pixel_bounds: { x: 0, y: 0, width: 128, height: 128 }, manifest_root_id: 'm2_b7_top' },
        ]
        const s1: CompositorScene = { revisionEpoch: 7001, canvasWidth: W, canvasHeight: H, layers: baseLayers, manifests }
        compositor.invalidateAll()
        compositor.resetPeakPoolBytes()
        compositor.setActiveLayer('lyr_b7_top_00000000000000')
        compositor.setScene(s1)
        compositor.setCamera({ zoom: 1, panX: 0, panY: 0 })
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const beforeTop = compositor.getTelemetry()

        // Move ONLY the active top layer -> MUST hit belowCache + partial scissor update!
        const s2: CompositorScene = {
          ...s1,
          revisionEpoch: 7002,
          layers: [
            baseLayers[0]!,
            baseLayers[1]!,
            { ...baseLayers[2]!, offset_x: 160, offset_y: 120 },
          ],
        }
        compositor.setScene(s2)
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const afterTop = compositor.getTelemetry()
        const vpTop = await compositor.readbackViewportPyramidRgba(0)
        const refTop = await compositor.readbackCompositedBand(s2, 0, H, W, H)
        let topEditMaxAbsDiff = vpTop ? 0 : 255
        if (vpTop) {
          for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
              const vpI = ((y - vpTop.region.y) * vpTop.width + (x - vpTop.region.x)) * 4
              const refI = (y * W + x) * 4
              for (let c = 0; c < 4; c++) {
                topEditMaxAbsDiff = Math.max(topEditMaxAbsDiff, Math.abs(vpTop.rgba[vpI + c]! - refTop[refI + c]!))
              }
            }
          }
        }

        // Move bottom layer -> MUST invalidate belowCache & match full recomposite with maxAbsDiff === 0!
        const s3: CompositorScene = {
          ...s2,
          revisionEpoch: 7003,
          layers: [
            { ...baseLayers[0]!, offset_x: 64 },
            baseLayers[1]!,
            s2.layers[2]!,
          ],
        }
        compositor.setScene(s3)
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const afterBot = compositor.getTelemetry()
        const vpBot = await compositor.readbackViewportPyramidRgba(0)
        const refBot = await compositor.readbackCompositedBand(s3, 0, H, W, H)
        let bottomEditMaxAbsDiff = vpBot ? 0 : 255
        if (vpBot) {
          for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
              const vpI = ((y - vpBot.region.y) * vpBot.width + (x - vpBot.region.x)) * 4
              const refI = (y * W + x) * 4
              for (let c = 0; c < 4; c++) {
                bottomEditMaxAbsDiff = Math.max(bottomEditMaxAbsDiff, Math.abs(vpBot.rgba[vpI + c]! - refBot[refI + c]!))
              }
            }
          }
        }

        return {
          hitsAfterTopEdit: afterTop.belowCacheHits - beforeTop.belowCacheHits,
          partialUpdatesAfterTopEdit: afterTop.partialScissorUpdates - beforeTop.partialScissorUpdates,
          topEditMaxAbsDiff,
          missesAfterBottomEdit: afterBot.belowCacheMisses - afterTop.belowCacheMisses,
          bottomEditMaxAbsDiff,
          peakPoolBytes: afterBot.peakPoolBytes,
          poolBreakdown: afterBot.poolBreakdown,
        }
      },
      verifyRealCompositorLosslessExport: async () => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        const W = 256
        const H = 256
        const bot = new Uint8Array(W * H * 4)
        const top = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const transparent = x < 32 && y < 32
            bot[i] = transparent ? 21 : (x * 5) & 255
            bot[i + 1] = transparent ? 2 : (y * 3) & 255
            bot[i + 2] = transparent ? 8 : ((x ^ y) * 7) & 255
            bot[i + 3] = transparent ? 0 : 255

            top[i] = 180
            top[i + 1] = 60
            top[i + 2] = 220
            top[i + 3] = transparent ? 0 : 140
          }
        }
        compositor.putLocalTilePixels('b9_exp_bot', bot, W, H, 'rgba8')
        compositor.putLocalTilePixels('b9_exp_top', top, W, H, 'rgba8')
        const scene: CompositorScene = {
          revisionEpoch: 9001,
          canvasWidth: W,
          canvasHeight: H,
          layers: [
            { id: 'lyr_b9_bot_00000000000000', kind: 'pixel', parent_id: null, order: 100, visible: true, blend_mode: 'normal', opacity: 1, fill_opacity: 1, offset_x: 0, offset_y: 0, pixel_bounds: { x: 0, y: 0, width: W, height: H }, manifest_root_id: 'm2_b9_bot' },
            { id: 'lyr_b9_top_00000000000000', kind: 'pixel', parent_id: null, order: 200, visible: true, blend_mode: 'soft_light', opacity: 0.75, fill_opacity: 1, offset_x: 0, offset_y: 0, pixel_bounds: { x: 0, y: 0, width: W, height: H }, manifest_root_id: 'm2_b9_top' },
          ],
          manifests: new Map([
            ['m2_b9_bot', { tile_edge: 512, pixel_format: 'rgba8', bounds: { x: 0, y: 0, width: W, height: H }, tiles: [{ tx: 0, ty: 0, tile_id: 'b9_exp_bot' }] }],
            ['m2_b9_top', { tile_edge: 512, pixel_format: 'rgba8', bounds: { x: 0, y: 0, width: W, height: H }, tiles: [{ tx: 0, ty: 0, tile_id: 'b9_exp_top' }] }],
          ]),
        }
        // Two FULL exports through the REAL WebGPU ImageCompositor (NO synthetic readBand!).
        const png1 = await runStripedExport(compositor, {
          scene,
          outputWidth: W,
          outputHeight: H,
          format: 'png',
          quality: 100,
        })
        const png2 = await runStripedExport(compositor, {
          scene,
          outputWidth: W,
          outputHeight: H,
          format: 'png',
          quality: 100,
        })
        const dec1 = decodeAndVerifyPng(png1.bytes)
        const dec2 = decodeAndVerifyPng(png2.bytes)
        const gpuRef = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y += 64) {
          const rows = Math.min(64, H - y)
          gpuRef.set(await compositor.readbackCompositedBand(scene, y, rows, W, H), y * W * 4)
        }
        let decodedPairMaxAbsDiff = 0
        let decodedVsGpuMaxAbsDiff = 0
        for (let i = 0; i < dec1.rgba.length; i++) {
          decodedPairMaxAbsDiff = Math.max(decodedPairMaxAbsDiff, Math.abs(dec1.rgba[i]! - dec2.rgba[i]!))
          decodedVsGpuMaxAbsDiff = Math.max(decodedVsGpuMaxAbsDiff, Math.abs(dec1.rgba[i]! - gpuRef[i]!))
        }
        const transparentRgbPreserved =
          dec1.rgba[0] === 21 && dec1.rgba[1] === 2 && dec1.rgba[2] === 8 && dec1.rgba[3] === 0
        return {
          png1Bytes: png1.bytes.byteLength,
          png2Bytes: png2.bytes.byteLength,
          decodedPairMaxAbsDiff,
          decodedVsGpuMaxAbsDiff,
          transparentRgbPreserved,
        }
      },
      stageUncommittedOpfsEdit: async (layerID, rgba) => {
        const pool = poolRef.current
        const session = sessionRef.current
        const base = session?.snapshot().base
        if (!pool || !session || !base) throw new Error('Editor not ready')
        const layer = base.image.layers.find((l) => l.id === layerID)
        if (!layer) throw new Error(`Layer not found: ${layerID}`)
        const w = 64
        const h = 64
        const px = new Uint8Array(w * h * 4)
        for (let i = 0; i < px.length; i += 4) {
          px[i] = rgba[0]
          px[i + 1] = rgba[1]
          px[i + 2] = rgba[2]
          px[i + 3] = rgba[3]
        }
        const enc = await pool.encodeTile(px, w, h, 'rgba8')
        const opID = crypto.randomUUID()
        const pixelUnitKey = `layer:${layer.id}:pixels`
        const frozenExpected: Record<string, string> = {
          canvas: base.unit_revs.canvas ?? base.revision,
          [`layer:${layer.id}`]: base.unit_revs[`layer:${layer.id}`] ?? base.revision,
          [pixelUnitKey]: base.unit_revs[pixelUnitKey] ?? base.revision,
        }
        await session.writeOpfsDirtyTiles(
          opID,
          [{ tileKey: '0,0', wire: enc.wire }],
          {
            layerID: layer.id,
            layerName: layer.name,
            label: '未提交自由变换',
            bounds: { x: 0, y: 0, width: w, height: h },
            offsetX: layer.offset_x,
            offsetY: layer.offset_y,
            format: 'rgba8',
            tileEdge: 512,
            commandID: opID,
            clientCreatedAt: new Date().toISOString(),
            expected: frozenExpected,
            expectedTileKeys: ['0,0'],
            complete: true,
          },
        )
        const list = await session.recoverOpfsDirtyTiles()
        return {
          operationID: opID,
          tabSessionID: session.tabSessionID,
          dirtyCount: list.length,
        }
      },
      listOpfsDirtyForCurrentTab: async () => {
        const session = sessionRef.current
        if (!session) throw new Error('Session not ready')
        const entries = await session.recoverOpfsDirtyTiles()
        return {
          tabSessionID: session.tabSessionID,
          count: entries.length,
          operationIDs: [...new Set(entries.map((e) => e.operationID))],
        }
      },
      verifyCrossTileTransform: async () => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        // 768x768 image crossing 512px tile boundary in both X and Y.
        const W = 768
        const H = 768
        const full = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            full[i] = (x * 3) & 255
            full[i + 1] = (y * 5) & 255
            full[i + 2] = ((x + y) * 2) & 255
            full[i + 3] = 255
          }
        }
        const tiles = sliceRgbaIntoTiles(full, W, H, 512)
        const slots: { tx: number; ty: number; tile_id: string }[] = []
        for (const t of tiles) {
          const id = `xform_src_${t.tx}_${t.ty}`
          compositor.putLocalTilePixels(id, t.pixels, t.width, t.height, 'rgba8')
          slots.push({ tx: t.tx, ty: t.ty, tile_id: id })
        }
        const manifest: CompositorManifest = {
          tile_edge: 512,
          pixel_format: 'rgba8',
          bounds: { x: 0, y: 0, width: W, height: H },
          tiles: slots,
        }
        const layer: CompositorLayer = {
          id: 'lyr_xform_test_000000000',
          kind: 'pixel',
          parent_id: null,
          order: 100,
          visible: true,
          blend_mode: 'normal',
          opacity: 1,
          fill_opacity: 1,
          offset_x: 0,
          offset_y: 0,
          pixel_bounds: manifest.bounds,
          manifest_root_id: 'm2_xform',
        }
        const transform: AffineTransform = {
          tx: 24,
          ty: -16,
          scaleX: 1.15,
          scaleY: 0.92,
          rotationRad: 0.25,
          pivotX: W / 2,
          pivotY: H / 2,
        }
        const res = await compositor.commitFreeTransform(layer, manifest, transform)
        const singleID = 'xform_src_single'
        compositor.putLocalTilePixels(singleID, full, W, H, 'rgba8')
        const singleManifest: CompositorManifest = {
          tile_edge: 1024,
          pixel_format: 'rgba8',
          bounds: { x: 0, y: 0, width: W, height: H },
          tiles: [{ tx: 0, ty: 0, tile_id: singleID }],
        }
        const ref = await compositor.commitFreeTransform(layer, singleManifest, transform)
        const flatA = new Uint8Array(res.bounds.width * res.bounds.height * 4)
        for (const t of res.tiles) {
          for (let r = 0; r < t.height; r++) {
            const dst = ((t.ty * 512 + r) * res.bounds.width + t.tx * 512) * 4
            flatA.set(t.pixels.subarray(r * t.width * 4, (r + 1) * t.width * 4), dst)
          }
        }
        const flatB = new Uint8Array(ref.bounds.width * ref.bounds.height * 4)
        for (const t of ref.tiles) {
          for (let r = 0; r < t.height; r++) {
            const dst = ((t.ty * 1024 + r) * ref.bounds.width + t.tx * 1024) * 4
            flatB.set(t.pixels.subarray(r * t.width * 4, (r + 1) * t.width * 4), dst)
          }
        }
        let maxAbsDiff = 0
        for (let i = 0; i < flatA.length; i++) {
          const d = Math.abs(flatA[i]! - flatB[i]!)
          if (d > maxAbsDiff) maxAbsDiff = d
        }
        // A sampled layer must enter the existing mask/group/blend pipeline
        // with the same pixels as a baked layer, at native and reduced sizes.
        const bakedSlots = res.tiles.map((tile) => {
          const tile_id = 'xform_baked_' + tile.tx + '_' + tile.ty
          compositor.putLocalTilePixels(tile_id, tile.pixels, tile.width, tile.height, 'rgba8')
          return { tx: tile.tx, ty: tile.ty, tile_id }
        })
        const mask = new Uint8Array(512 * 512)
        for (let i = 0; i < mask.length; i++) mask[i] = (i % 512) >> 1
        compositor.putLocalTilePixels('xform_mask', mask, 512, 512, 'r8')
        const manifests = new Map<string, CompositorManifest>([
          ['src', manifest], ['baked', { ...manifest, bounds: res.bounds, tiles: bakedSlots }],
          ['mask', { ...manifest, pixel_format: 'r8', bounds: { x: 0, y: 0, width: 512, height: 512 },
            tiles: [{ tx: 0, ty: 0, tile_id: 'xform_mask' }] }],
        ])
        const base = { ...layer, id: 'base', order: 0, manifest_root_id: 'src' }
        const group: CompositorLayer = { ...layer, kind: 'group', id: 'group', opacity: 0.8, manifest_root_id: undefined }
        const top: CompositorLayer = { ...layer, id: 'top', parent_id: group.id, offset_x: -13, offset_y: 17,
          pixel_bounds: res.bounds, manifest_root_id: 'baked', opacity: 0.75, blend_mode: 'soft_light',
          mask: { manifest_root_id: 'mask', default_fill: 'white', enabled: true, feather: 0, density: 0.6 } }
        const scene: CompositorScene = { revisionEpoch: 1, canvasWidth: W, canvasHeight: H,
          layers: [base, group, top], manifests }
        const sampled = { ...scene, layers: [base, group, { ...top, manifest_root_id: 'src',
          recipe: { sourceRoot: 'src', offset_x: 0, offset_y: 0, output: res.bounds, transform } }] }
        for (const size of [W, W / 2]) {
          for (let y = 0; y < size; y += 64) {
            const rows = Math.min(size - y, 64)
            const a = await compositor.readbackCompositedBand(scene, y, rows, size, size)
            const b = await compositor.readbackCompositedBand(sampled, y, rows, size, size)
            for (let i = 0; i < a.length; i++) maxAbsDiff = Math.max(maxAbsDiff, Math.abs(a[i]! - b[i]!))
          }
        }
        return { maxAbsDiff }
      },
      verifyCrossMipInvalidation: async () => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        const W = 512
        const H = 512
        const pxA = new Uint8Array(W * H * 4)
        pxA.fill(200)
        const pxB = new Uint8Array(W * H * 4)
        for (let i = 0; i < pxB.length; i += 4) {
          pxB[i] = 40
          pxB[i + 1] = 190
          pxB[i + 2] = 90
          pxB[i + 3] = 255
        }
        compositor.putLocalTilePixels('mip_t1', pxA, W, H, 'rgba8')
        const m1: CompositorManifest = {
          tile_edge: 512,
          pixel_format: 'rgba8',
          bounds: { x: 0, y: 0, width: W, height: H },
          tiles: [{ tx: 0, ty: 0, tile_id: 'mip_t1' }],
        }
        const s1: CompositorScene = {
          revisionEpoch: 1001,
          canvasWidth: W,
          canvasHeight: H,
          layers: [
            {
              id: 'lyr_mip_00000000000000000',
              kind: 'pixel',
              parent_id: null,
              order: 100,
              visible: true,
              blend_mode: 'normal',
              opacity: 1,
              fill_opacity: 1,
              offset_x: 0,
              offset_y: 0,
              pixel_bounds: { x: 0, y: 0, width: W, height: H },
              manifest_root_id: 'm2_mip1',
            },
          ],
          manifests: new Map([['m2_mip1', m1]]),
        }
        compositor.setScene(s1)
        compositor.setCamera({ zoom: 0.25, panX: 0, panY: 0 })
        await new Promise((r) => requestAnimationFrame(r))
        compositor.putLocalTilePixels('mip_t2', pxB, W, H, 'rgba8')
        const m2: CompositorManifest = {
          tile_edge: 512,
          pixel_format: 'rgba8',
          bounds: { x: 0, y: 0, width: W, height: H },
          tiles: [{ tx: 0, ty: 0, tile_id: 'mip_t2' }],
        }
        const s2: CompositorScene = {
          revisionEpoch: 1002,
          canvasWidth: W,
          canvasHeight: H,
          layers: [{ ...s1.layers[0]!, offset_x: 64, manifest_root_id: 'm2_mip2' }],
          manifests: new Map([['m2_mip2', m2]]),
        }
        compositor.setScene(s2)
        const actual = await compositor.readbackCompositedBand(s2, 0, 128, 256, 256)
        compositor.invalidateAll()
        const fresh = await compositor.readbackCompositedBand(s2, 0, 128, 256, 256)
        let maxAbsDiff = 0
        for (let i = 0; i < actual.length; i++) {
          const d = Math.abs(actual[i]! - fresh[i]!)
          if (d > maxAbsDiff) maxAbsDiff = d
        }
        // A broken resampler could produce two identical transparent images.
        // At half size the 64px offset puts the first opaque pixel at x=32.
        const band = await compositor.readbackCompositedBand(s2, 37, 2, 256, 256)
        return { maxAbsDiff, scaledBoundary: Array.from(band.subarray(31 * 4, 33 * 4)) }
      },
      verifyOpfsDeviceLossRebuild: async () => {
        const compositor = compositorRef.current
        const session = sessionRef.current
        const pool = poolRef.current
        const gpu = gpuRef.current
        if (!compositor || !session || !pool || !gpu) throw new Error('Editor not ready')
        const W = 256
        const H = 256
        const pixels = new Uint8Array(W * H * 4)
        for (let i = 0; i < pixels.length; i += 4) {
          pixels[i] = (i >> 2) & 255
          pixels[i + 1] = 140
          pixels[i + 2] = 77
          pixels[i + 3] = 255
        }
        const enc = await pool.encodeTile(new Uint8Array(pixels), W, H, 'rgba8')
        const opID = crypto.randomUUID()
        await session.writeOpfsDirtyTiles(opID, [{ tileKey: '0,0', wire: enc.wire }])
        const tileID = 'opfs_dirty_rebuild_tile'
        compositor.putLocalTilePixels(tileID, pixels, W, H, 'rgba8')
        const scene: CompositorScene = {
          revisionEpoch: 2001,
          canvasWidth: W,
          canvasHeight: H,
          layers: [
            {
              id: 'lyr_opfs_0000000000000000',
              kind: 'pixel',
              parent_id: null,
              order: 100,
              visible: true,
              blend_mode: 'normal',
              opacity: 1,
              fill_opacity: 1,
              offset_x: 0,
              offset_y: 0,
              pixel_bounds: { x: 0, y: 0, width: W, height: H },
              manifest_root_id: 'm2_opfs',
            },
          ],
          manifests: new Map([
            [
              'm2_opfs',
              {
                tile_edge: 512,
                pixel_format: 'rgba8',
                bounds: { x: 0, y: 0, width: W, height: H },
                tiles: [{ tx: 0, ty: 0, tile_id: tileID }],
              },
            ],
          ]),
        }
        const before = await compositor.readbackCompositedBand(scene, 0, H, W, H)
        gpu.simulateDeviceLossForTest()
        await new Promise((r) => setTimeout(r, 80))
        await gpu.reconnect()
        const recovered = await session.recoverOpfsDirtyTiles()
        let staleEpochRejected = false
        try {
          await pool.decodeTile(recovered[0]!.wire, {
            priority: 0,
            epoch: { deviceEpoch: gpu.deviceEpoch - 1, revisionEpoch: pool.currentRevisionEpoch },
          })
        } catch (err) {
          staleEpochRejected = Boolean(err && typeof err === 'object' && 'stale' in err)
        }
        const dec = await pool.decodeTile(recovered[0]!.wire, {
          priority: 0,
          epoch: { deviceEpoch: gpu.deviceEpoch, revisionEpoch: pool.currentRevisionEpoch },
        })
        compositor.putLocalTilePixels(tileID, dec.pixels, dec.width, dec.height, 'rgba8')
        const after = await compositor.readbackCompositedBand(scene, 0, H, W, H)
        await pool.deleteOpfsOperation(account, documentID, session.tabSessionID, opID).catch(() => {})
        let maxAbsDiff = 0
        for (let i = 0; i < before.length; i++) {
          const d = Math.abs(before[i]! - after[i]!)
          if (d > maxAbsDiff) maxAbsDiff = d
        }
        return { maxAbsDiff, opfsRecovered: recovered.length, staleEpochRejected }
      },
      forceWebGpuUnavailable: (reason = '模拟无 WebGPU 环境：已切换 WebGL2 只读预览') => {
        compositorRef.current?.dispose()
        compositorRef.current = null
        setGpuMode('unavailable')
        setGpuUnavailableReason(reason)
      },
    }
    window.__imageEditorDebug = handle
    return () => {
      if (window.__imageEditorDebug === handle) {
        delete window.__imageEditorDebug
      }
    }
  }, [account, documentID, layout, gpuMode, deviceLostInfo, perfPreference, activeState, previewState, activeManifests, activeCanvas.width, activeCanvas.height])

  // Overlay geometry for canvas hairline, Free Transform box, and Crop box.
  const canvasTopLeft = docToScreen(0, 0)
  const canvasScreenW = activeCanvas.width * camera.zoom
  const canvasScreenH = activeCanvas.height * camera.zoom

  const outlines = useMemo(() => tool === 'move' && !isReadOnly && !pendingSize && !placement
    ? selectionOutlines(activeLayers, selectedIDs, { width: activeCanvas.width, height: activeCanvas.height }, movePreview)
    : [], [tool, isReadOnly, pendingSize, placement, activeLayers, selectedIDs, activeCanvas.width, activeCanvas.height, movePreview])

  const transformBox = useMemo(() => {
    if (tool !== 'transform' || !transformDraft || !transformSize) return null
    const rect = placementRect(transformSize, transformDraft)
    const tl = docToScreen(rect.x, rect.y)
    return { left: tl.x, top: tl.y, width: rect.width * camera.zoom, height: rect.height * camera.zoom }
  }, [tool, transformDraft, transformSize, docToScreen, camera.zoom])

  const cropBox = useMemo(() => {
    if (tool !== 'crop' || !cropDraft) return null
    const tl = docToScreen(cropDraft.x, cropDraft.y)
    return {
      left: tl.x,
      top: tl.y,
      width: Math.max(1, cropDraft.width * camera.zoom),
      height: Math.max(1, cropDraft.height * camera.zoom),
    }
  }, [tool, cropDraft, docToScreen, camera.zoom])

  const saveStatus = sessionSnap?.status ?? { kind: 'loading' as const }
  const docTitle = documentNode?.metadata.title || sessionSnap?.base?.title || '未命名图像文档'
  const localStatus = localSave
    ? localSave.sizeRejected ? '保存超限' : localSave.conflict ? '版本冲突' : localSave.error ? '保存失败' : localSave.diskFailed ? '仅在内存中 · 待同步'
      : localSave.drawing ? '绘制中' : localSave.offline ? '离线编辑'
        : !localSave.durable ? '保存中…' : localSave.syncing ? '同步中…' : '已存本机'
    : null
  const placementStatus = placement || importingSource
    ? waitingForOriginal
      ? (remoteMedia.error ? '原图加载失败' : '正在加载原图…')
      : busyAction || sessionSnap?.firstImportState === 'importing'
        ? '正在置入…'
        : placement?.first || importingSource ? '尚未置入' : '等待确认置入'
    : null
  const editing = Boolean(transformDraft || cropDraft || paint.line)
  const gradientLine=paint.line&&[paint.line.start,paint.line.end].map(p=>docToScreen(p.x,p.y))
  const exportDisabled =
    interactionLocked || editing || pendingSave ||
    activeLayers.length === 0 ||
    isTrashed ||
    saveStatus.kind === 'loading' ||
    gpuMode !== 'webgpu' ||
    Boolean(deviceLostInfo) ||
    previewRevision !== null

  const reviewReady = !isReadOnly && !interactionLocked && !editing && !pendingSave && !localSave && !previewRevision &&
    !loadingRevision && !unsavedAdjustment && !movePreview && !layerPreview && !maskPreview &&
    !gesture && !sel.pending && saveStatus.kind === 'idle' && gpuMode === 'webgpu'
  const runReady = reviewReady && !!run.plan && run.plan.current_revision === sessionSnap?.base?.revision
  useEffect(() => {
    if (comparison && (!runReady || comparison.plan !== run.plan?.plan_id || run.error)) {
      setComparison(null)
      setActionError('文档或本轮改动已变化，已退出对比')
    }
  }, [comparison, runReady, run.plan, run.error])

  const startComparison = async (plan: ImageRunPage, key: string, label: string) => {
    const session = sessionRef.current
    if (!session || !runReady || session.drawing || adjustmentView.current) return
    comparing.current?.abort()
    const controller = new AbortController()
    comparing.current = controller
    setActionError(null)
    try {
      const { image, manifests } = await comparisonImage(plan, key, session.snapshot().manifests, controller.signal)
      if (controller.signal.aborted || session !== sessionRef.current) return
      const snap = session.snapshot()
      if (snap.pendingCount || snap.pendingStrokes || session.drawing || adjustmentView.current ||
        snap.base?.revision !== plan.current_revision) throw new Error('画面已变化，请重新对比')
      setComparison({ scene: toCompositorScene(image, manifests, snap.revisionEpoch, null),
        original: cameraRef.current, label, plan: plan.plan_id })
    } catch (e) {
      if (controller.signal.aborted) return
      setActionError(e instanceof Error ? e.message : '无法单独预演这些改动')
      run.refresh()
    }
  }

  const placedRect = placement && placementRect(placement, transformDraft ?? placementTransform(placement, placement.canvas))
  const zoomPercent = Number((camera.zoom * 100).toFixed(camera.zoom < 0.05 ? 1 : 0))
  const cursorKind =
    gesture?.kind === 'pan' ? 'grabbing'
      : gesture?.kind.endsWith('-move') ? 'move'
      : spacePressed || tool === 'hand' ? 'grab'
      : tool === 'move' ? 'move'
      : tool === 'zoom' ? 'zoom-in'
      : isPainting || isMarquee(tool) || tool === 'crop' ? 'crosshair'
      : tool === 'transform' ? 'rotate' : 'default'

  const selectionNotice = !previewRevision && (
    sel.showProgress ? '正在计算选区…'
      : selection && selection.max < 128
        ? selection.max ? '选区很淡，边界不可见' : '选区为空，取消选区后可编辑整个画布'
        : null
  )
  const pointerDoc = pointerLocal && screenToDoc(pointerLocal.x, pointerLocal.y)
  // The box rotates about its centre. Its screen-space bearing already accounts
  // for layer rotation, translation and view navigation.
  const toolCursor = !spacePressed && !gesture && !isReadOnly && !interactionLocked
    ? brush.showCursor && brush.dropper ? toolCursors.eyedropper : isPainting ? toolCursors[tool] : undefined
    : undefined
  const cursor = gesture?.cursor ?? toolCursor ?? (isMarquee(tool) && !spacePressed ? sel.cursor(pointerDoc) : undefined) ?? (cursorKind === 'rotate' && transformBox && pointerLocal
    ? rotationCursor(
        pointerLocal.x - transformBox.left - transformBox.width / 2,
        pointerLocal.y - transformBox.top - transformBox.height / 2,
      )
    : undefined)
  const draftRect = transformDraft && transformSize ? placementRect(transformSize, transformDraft) : cropDraft
  const readout = gesture && draftRect && gesture.kind !== 'pan' && (
    gesture.kind === 'transform-rotate' && transformDraft
      ? (transformDraft.rotationRad * 180 / Math.PI).toFixed(1) + '°'
      : gesture.kind.endsWith('-move')
        ? `X ${draftRect.x}   Y ${draftRect.y}`
        : `${draftRect.width} × ${draftRect.height} px`
  )

  return (
    <section
      ref={rootRef}
      className="cc-image-editor"
      aria-label="分层图像编辑器"
      tabIndex={-1}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none'
        setDraggingFile(canDrop)
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setDraggingFile(false)
        }
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        setDraggingFile(false)
        if (canDrop) dropFile(event.dataTransfer.files)
      }}
      data-tier={layout.tier}
      data-gpu-mode={gpuMode}
      style={{ '--image-agent-width': `${layout.agentWidth}px` } as CSSProperties}
    >
      {/* ── 40px 顶栏 ──────────────────────────────────────────────────── */}
      <header className="cc-image-topbar">
        <div className="cc-image-topbar-left">
          <button
            type="button"
            className="btn is-ghost"
            title="返回画布（Shift+W）"
            disabled={Boolean(placement || busyAction || editing)}
            onClick={onClose}
          >
            <ArrowLeft size={14} />
            {!layout.compactHeader && <span>返回画布</span>}
          </button>
          <span className="cc-image-sep" aria-hidden="true" />
          <Layers size={14} aria-hidden="true" />
          {editingTitle ? (
            <input
              type="text"
              className="cc-image-doc-title-input"
              aria-label="文档标题"
              value={titleDraft}
              autoFocus
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                setEditingTitle(false)
                const trimmed = titleDraft.trim()
                if (trimmed && trimmed !== docTitle) onRenameNode?.(trimmed)
              }}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') {
                  setEditingTitle(false)
                  const trimmed = titleDraft.trim()
                  if (trimmed && trimmed !== docTitle) onRenameNode?.(trimmed)
                } else if (e.key === 'Escape') {
                  setEditingTitle(false)
                  setTitleDraft(docTitle)
                }
              }}
            />
          ) : (
            <h2
              className="cc-image-doc-title"
              title={docTitle}
              onDoubleClick={() => {
                if (onRenameNode && !isTrashed) {
                  setTitleDraft(docTitle)
                  setEditingTitle(true)
                }
              }}
            >
              {docTitle}
            </h2>
          )}

          <span
            className={`cc-image-save-pill ${
              localSave?.error ? 'is-error' : placement || importingSource || saveStatus.kind === 'saving'
                ? 'is-saving'
                : saveStatus.kind === 'error'
                  ? 'is-error'
                  : saveStatus.kind === 'idle'
                    ? 'is-ok'
                    : ''
            }`}
            role="status"
            title={localSave?.progress || (localSave?.durable ? '已存本机' : undefined)}
          >
            {localStatus === '已存本机' && !placementStatus ? (
              <button type="button" className="cc-image-sync-now" onClick={syncNow}
                title={mac ? '立即同步 (⌘S)' : '立即同步 (Ctrl+S)'} aria-label="已存本机，立即同步">已存本机</button>
            ) : placementStatus ?? localStatus ?? (saveStatus.kind === 'loading'
              ? '加载中…'
              : saveStatus.kind === 'unavailable' ? '未能打开'
              : saveStatus.kind === 'saving'
                ? '保存中…'
                : saveStatus.kind === 'error'
                  ? '保存失败'
                  : saveStatus.kind === 'trashed'
                    ? '回收站只读'
                    : '已保存')}
          </span>

          <span className="cc-image-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn is-icon"
            aria-label="撤销本人操作"
            title={shortcutLabel('撤销本人操作（Ctrl+Z）')}
            disabled={(!sessionSnap?.canUndo && !sel.canUndo) || sel.pending || isReadOnly || interactionLocked || editing}
            onClick={() => stepHistory(false)}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="btn is-icon"
            aria-label="重做"
            title={shortcutLabel('重做（Ctrl+Shift+Z）')}
            disabled={(!sessionSnap?.canRedo && !sel.canRedo) || sel.pending || isReadOnly || interactionLocked || editing}
            onClick={() => stepHistory(true)}
          >
            <Redo2 size={14} />
          </button>
        </div>

        {layout.tier !== 'narrow' && !layout.dockAutoCollapsed && (
          <div className="cc-image-topbar-center">
            <button
              type="button"
              className="cc-image-meta-btn"
              title={shortcutLabel('点击适应视口（Ctrl+0 / Shift+1）')}
              onClick={() => fitViewport()}
            >
              {pendingSize ? '等待首张图片' : `${activeCanvas.width} × ${activeCanvas.height} · ${zoomPercent}%`}
            </button>
          </div>
        )}

        <div className="cc-image-topbar-right">
          {layout.dockAutoCollapsed && (
            <button
              type="button"
              className="cc-image-collapsed-capsule"
              aria-label="展开已收纳的图层与属性面板"
              onClick={() => {
                setDockWant(true)
                setPanelOrder((prev) => promoteImagePanel(prev, 'dock'))
              }}
            >
              <span>图层与属性 · 已收纳</span>
              <ChevronDown size={13} />
            </button>
          )}
          {!dockWant && (
            <button
              type="button"
              className="btn is-ghost"
              onClick={() => {
                setDockWant(true)
                setPanelOrder((prev) => promoteImagePanel(prev, 'dock'))
              }}
            >
              图层坞
            </button>
          )}
          <button
            type="button"
            className={`btn is-ghost ${drawerKind === 'history' && layout.drawerWidth > 0 ? 'is-active' : ''}`}
            disabled={interactionLocked || editing || pendingSave}
            aria-label="历史版本"
            title="历史版本"
            onClick={() => {
              setDrawerKind((prev) => {
                const next = prev === 'history' ? null : 'history'
                if (next) setPanelOrder((ord) => promoteImagePanel(ord, 'drawer'))
                return next
              })
            }}
          >
            <History size={14} />
            {!layout.compactHeader && <span>历史</span>}
          </button>
          <button
            type="button"
            className="btn is-icon"
            aria-label="性能与快捷键设置"
            title="性能与快捷键设置"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={14} />
          </button>
          {onToggleAgent && (
            <button
              type="button"
              className={`btn is-ghost ${agentOpen && !layout.agentParked ? 'is-active' : ''}`}
              aria-label="切换助手面板"
              title="切换助手面板"
              onClick={() => {
                if (agentOpen && layout.agentParked) {
                  setPanelOrder((ord) => promoteImagePanel(ord, 'agent'))
                } else {
                  onToggleAgent()
                }
              }}
            >
              <Bot size={14} />
              {!layout.compactHeader && <span>助手</span>}
              {agentState === 'run' && <span className="cc-image-agent-dot" aria-hidden="true" />}
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={exportDisabled}
            title={activeLayers.length === 0 ? '文档尚无图层，请先置入图片或新建图层' : '导出图像文档'}
            onClick={() => {
              setExportFailure(null)
              setExportOpen(true)
            }}
          >
            <Download size={13} />
            <span>导出</span>
          </button>
        </div>
      </header>

      {/* ── 36px 动态工具选项栏 ─────────────────────────────────────────── */}
      <div className="cc-image-optionsbar" inert={Boolean(busyAction || importingSource)} role="toolbar" aria-label="工具选项栏">
        {brush.enabled && <BrushOptions brush={brush} parameterTarget={parameterTarget} />}
        {tool !== 'crop' && !brush.enabled && (
          <span className="cc-image-tool-chip">
            {tool==='gradient'?'渐变':tool==='ellipse'?'椭圆选框':IMAGE_TOOLS.find((t) => t.id === tool)?.label ?? '移动图层'}
          </span>
        )}

        {isMarquee(tool) && <>
          <SelectionOptions s={sel} />
          <button type="button" className="btn is-compact" disabled={sel.pending || !activeLayer || parameterTarget} onClick={paint.open}>填充…</button>
        </>}
        {isPainting&&<FillOptions tool={tool} settings={paint.settings} onChange={changePaint} target={paint.target}
            onFill={paint.open} editing={!!paint.line} confirm={paint.confirm} cancel={paint.cancel}/>}
        {tool === 'move' && (
          <>
            <label className="cc-image-check" title="点击可见像素选中图层，关闭后拖动当前选中的图层">
              <input type="checkbox" checked={autoSelect} onChange={(e) => setAutoSelect(e.target.checked)} />
              自动选择图层
            </label>
            <span className="cc-image-sep" />
            {activeLayer && activeLayer.kind === 'pixel' ? (
              (['offset_x','offset_y'] as const).map(field =>
                <LayerValue key={field} toolbar layer={activeLayer} field={field}
                  delta={movePreview?.layerID === activeLayer.id ? field === 'offset_x' ? movePreview.dx : movePreview.dy : 0}
                  disabled={isReadOnly || activeLayer.locked_all || activeLayer.locked_position}
                  preview={setLayerPreview} update={handleUpdateLayer} />)
            ) : (
              <span className="cc-image-hint">选中像素图层后可在视口拖动或输入坐标微调</span>
            )}
            <span className="cc-image-opt-grow" />
            <button
              type="button"
              className="btn is-compact"
              disabled={isReadOnly}
              onClick={() => setPlaceOpen(true)}
            >
              <ImagePlus size={13} /> 置入图片
            </button>
          </>
        )}

        {tool === 'transform' && transformDraft && (
          <>
            <TransformOptions draft={transformDraft} linked={linked} onLink={() => setLinked(!linked)}
              onChange={changeTransform} onReset={() => {
                if (placement) setTransformDraft(placementTransform(placement, placement.canvas))
                else if (activeLayer) setTransformDraft(layerTransform(activeLayer))
              }} />
            {transformSize && transformSize.width > 0 && (
              <>
                <button type="button" className="btn is-compact"
                  onClick={() => setTransformDraft(placementTransform(transformSize, activeCanvas))}>
                  适应画布
                </button>
                <button type="button" className="btn is-compact"
                  onClick={() => setTransformDraft(originalSize(transformDraft))}>
                  原始大小
                </button>
              </>
            )}
          </>
        )}

        {tool === 'crop' && cropDraft && (
          <CropOptions draft={cropDraft} canvas={activeCanvas} constraint={cropConstraint} ppi={nextPpi}
            remove={deleteCroppedPixels} preview={cropPreview} onPreview={setCropPreview}
            onRemove={setDeleteCroppedPixels} onPpi={setCropPpi} onChange={setCropDraft}
            onConstraint={(next) => {
              if (next.preset !== 'pixels') setCropPpi(activeCanvas.ppi)
              setCropConstraint(next)
            }}
            onReset={resetCrop}
            onReveal={revealable ? () => {
              setCropConstraint(freeCrop)
              setCropPpi(activeCanvas.ppi)
              setCropPan(ZERO)
              setCamera(null)
              setCropDraft(revealable)
            } : undefined} />
        )}

        {editing && !paint.line && (
          <div className="cc-image-edit-actions">
            <button type="button" className="btn is-compact" aria-label="取消 (Esc)"
              onClick={transformDraft ? cancelTransform : cancelCrop}>
              <X size={13} /> 取消 <span>(Esc)</span>
            </button>
            <button type="button" className="btn btn-primary is-compact" disabled={waitingForOriginal || isReadOnly}
              onClick={() => void (transformDraft ? commitTransform() : commitCrop())}>
              <Check size={13} /> {transformDraft ? '确认变换' : '应用裁切'} <span>(Enter)</span>
            </button>
          </div>
        )}

        {(tool === 'hand' || tool === 'zoom') && (
          <>
            <button type="button" className="btn is-compact" onClick={() => fitViewport()}>
              {shortcutLabel('适应视口 (Ctrl+0)')}
            </button>
            <button
              type="button"
              className="btn is-compact"
              onClick={() => setCamera({ ...cameraRef.current, zoom: 1 })}
            >
              {shortcutLabel('100% (Ctrl+1)')}
            </button>
            <button
              type="button"
              className="btn is-compact"
              onClick={() => setCamera({ ...cameraRef.current, zoom: clampZoom(cameraRef.current.zoom * 1.25) })}
            >
              放大 (+)
            </button>
            <button
              type="button"
              className="btn is-compact"
              onClick={() => setCamera({ ...cameraRef.current, zoom: clampZoom(cameraRef.current.zoom / 1.25) })}
            >
              缩小 (-)
            </button>
            <span className="cc-image-hint">{shortcutLabel('滚轮平移 · Ctrl+滚轮以光标为中心缩放 · 按住空格临时抓手')}</span>
          </>
        )}
      </div>

      {/* ── 主工作区 ────────────────────────────────────────────────────── */}
      <div className="cc-image-body">
        {/* 左侧工具轨（仅含可用工具；<1200px 仍保留 36px） */}
        {layout.toolRailWidth > 0 && (
          <nav
            className="cc-image-toolrail"
            aria-label="图像编辑工具轨"
            style={{ width: layout.toolRailWidth }}
          >
            {IMAGE_TOOLS.map((t) => {
              if (t.id === 'dodge')
                return <ToolGroup key={t.id} items={toneTools} current={brush.lastTone}
                  active={tool === 'dodge' || tool === 'burn'}
                  disabled={isReadOnly || hasDraftChanges || interactionLocked} choose={selectTool} />
              if (t.id === 'bucket')
                return (
                  <ToolGroup
                    key={t.id}
                    active={isPainting}
                    items={paintTools}
                    current={paint.lastTool}
                    disabled={isReadOnly || hasDraftChanges || interactionLocked}
                    choose={selectTool}
                  />
                )
              if (t.id === 'rect')
                return (
                  <ToolGroup
                    key={t.id}
                    active={tool === 'rect' || tool === 'ellipse'}
                    items={marquees}
                    current={sel.marquee}
                    disabled={interactionLocked || hasDraftChanges || isReadOnly}
                    choose={selectTool}
                  />
                )
              const Icon = t.icon
              const active = tool === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`cc-image-tool-btn ${active ? 'is-active' : ''}`}
                  aria-label={t.label}
                  aria-pressed={active}
                  disabled={interactionLocked || (hasDraftChanges && !active) ||
                    (isReadOnly && (isBrushTool(t.id) || t.id === 'eyedropper')) ||
                    (t.id === 'crop' && (pendingSize || isReadOnly)) ||
                    (t.id === 'transform' && (transformUnavailable || isReadOnly))}
                  title={hasDraftChanges && !active ? '请先确认或取消当前操作'
                    : t.id === 'transform' && transformUnavailable ? '请选择有内容且未锁定的像素图层'
                      : `${t.label}（${shortcutLabel(t.shortcut)}）`}
                  onClick={() => selectTool(t.id)}
                >
                  <Icon size={16} />
                </button>
              )
            })}
            <ColorSwatches settings={paint.settings} onChange={changePaint} swap={swapPaint} reset={resetPaint}/>
          </nav>
        )}

        {/* 中央视口区 */}
        <div className="cc-image-stage">
          {deviceLostInfo && (
            <div className="cc-image-banner is-danger" role="alert">
              <div className="cc-image-banner-text">
                <AlertTriangle size={15} />
                <span>
                  WebGPU 渲染设备已重置（已自动降档至 {deviceLostInfo.nextTier}）。{sessionSnap?.pendingStrokes ? '已抬笔的笔迹仍在当前会话，请重新连接并等待保存后再关闭。' : '重新连接后将恢复已落盘的改动。'}
                  {deviceLostInfo.message}
                </span>
              </div>
              <div className="cc-image-banner-actions">
                <button
                  type="button"
                  className="btn btn-primary is-compact"
                  onClick={() => void gpuRef.current?.reconnect()}
                >
                  <RotateCcw size={12} /> 重新连接渲染管线
                </button>
              </div>
            </div>
          )}

          {previewRevision && (
            <div className="cc-image-banner" role="status">
              <div className="cc-image-banner-text">
                <span>正在只读预览第 {previewRevision} 版</span>
              </div>
              <div className="cc-image-banner-actions">
                <button
                  type="button"
                  className="btn is-compact"
                  onClick={() => {
                    setPreviewRevision(null)
                    setPreviewState(null)
                    setPreviewManifests(null)
                  }}
                >
                  返回当前版本
                </button>
                <button
                  type="button"
                  className="btn btn-primary is-compact"
                  disabled={restoring || isTrashed || pendingSave}
                  onClick={() => void handleRestoreRevision(previewRevision)}
                >
                  恢复到此版本
                </button>
              </div>
            </div>
          )}

          {sessionSnap?.firstImportState === 'importing' && !busyAction && (
            <div className="cc-image-banner" role="status">
              <span>正在从来源图片切块导入底图（8 位 sRGB · 512 网格无损分块）…</span>
            </div>
          )}

          {sessionSnap?.firstImportState === 'error' && (
            <div className="cc-image-banner is-danger" role="alert">
              <span>首次导入底图失败：{sessionSnap.firstImportError}</span>
              <button
                type="button"
                className="btn btn-primary is-compact"
                onClick={() => void runFirstImport()}
              >
                重试导入底图
              </button>
            </div>
          )}

          {localSave && sessionSnap?.pixelUsage.lowSpace && !localSave.diskFailed && (
            <div className="cc-image-banner" role="status">本机可用空间不足，请释放空间或等待同步完成后再关闭页面</div>
          )}

          {localSave && localSave.retryIn > 0 && !localSave.diskFailed && (
            <div className="cc-image-banner" role="status">
              <span>同步中断，{localSave.retryIn} 秒后自动重试。可以继续编辑。</span>
              <button type="button" className="btn is-compact"
                onClick={() => sessionRef.current?.retryLocal()}>立即重试</button>
            </div>
          )}

          {localSave?.conflict && (
            <div className="cc-image-banner is-danger" role="alert">
              <span>{localSave.error}。{localSave.durable ? '已存本机。' : '尚未存到本机，请勿关闭页面。'}</span>
              <div className="cc-image-banner-actions">
                {localSave.diskFailed && <button className="btn is-compact" type="button"
                  onClick={() => sessionRef.current?.retryLocal()}>重试写入本机</button>}
                <button className="btn btn-primary is-compact" type="button"
                  disabled={interactionLocked || !!transformDraft || !!cropDraft || !!previewRevision}
                  onClick={() => setConflictOpen(true)}>{localSave.sizeRejected ? '处理超限' : '处理冲突'}</button>
              </div>
            </div>
          )}

          {localSave && !localSave.conflict && (localSave.error || localSave.diskFailed) && (
            <div className="cc-image-banner is-danger" role="alert">
              <span>{localSave.error ?? '无法写入本机，请等待同步完成再关闭页面'}
                {localSave.error && !localSave.durable ? ' · 尚未存到本机，请勿关闭页面' : ''}</span>
              <button type="button" className="btn is-compact"
                onClick={() => sessionRef.current?.retryLocal()}>重试保存</button>
            </div>
          )}

          {waitingForOriginal && (placement?.first || remoteMedia.error) && (
            <div className={`cc-image-banner${remoteMedia.error ? ' is-danger' : ''}`} role={remoteMedia.error ? 'alert' : 'status'}>
              <span>{remoteMedia.error ?? '正在加载原图…'}</span>
              <button type="button" className="btn is-compact" onClick={cancelTransform}>取消置入</button>
              {remoteMedia.error && (
                <button type="button" className="btn is-compact" onClick={remoteMedia.retry}>重新读取原图</button>
              )}
            </div>
          )}

          {placement?.first && !waitingForOriginal && !busyAction && actionError && (
            <div className="cc-image-banner is-danger" role="alert">
              <span>{actionError}</span>
              <button type="button" className="btn is-compact" onClick={cancelTransform}>取消置入</button>
              <button type="button" className="btn btn-primary is-compact" disabled={isReadOnly}
                onClick={() => void savePlacement(placement, placementTransform(placement, placement.canvas), placementBlob)}>
                重试保存
              </button>
            </div>
          )}

          {unsavedAdjustment && !isReadOnly && (
            <div className="cc-image-banner" role="status">
              <span>{adjustmentLabel(unsavedAdjustment.type)}参数未写入，已保留本次设置</span>
              <button type="button" className="btn is-compact" disabled={interactionLocked || sel.pending}
                title="在当前位置用保留的参数新建调整层，当前选区将成为蒙版"
                onClick={() => void createAdjustment(unsavedAdjustment.type, unsavedAdjustment)}>另建调整层</button>
              <button type="button" className="btn is-compact" onClick={() => setUnsavedAdjustment(null)}>放弃设置</button>
            </div>
          )}
          {!unsavedAdjustment && !placement?.first && (actionError || sessionSnap?.notice) && (
            <div className="cc-image-banner" role="status">
              <span className="cc-image-banner-text">{actionError ?? sessionSnap?.notice}</span>
              {!actionError && sessionSnap?.blockedHistory?.sourceRevision && sessionSnap.base && (
                <button type="button" className="btn is-compact" disabled={!reviewReady}
                  onClick={() => {
                    const blocked = sessionSnap.blockedHistory!
                    setReview({ blocked, start: { direction: blocked.direction, source_revision: blocked.sourceRevision,
                      at_revision: sessionSnap.base!.revision } })
                  }}>处理冲突</button>
              )}
              {!actionError && sessionSnap?.blockedHistory && (
                <button type="button" className="btn is-compact"
                  disabled={!!sessionSnap.pendingStrokes || isReadOnly}
                  title="保留当前画面，将这一步移出本次撤销或重做队列"
                  onClick={() => {
                    const step = sessionSnap.blockedHistory!
                    sessionRef.current?.keepHistoryStep(step.direction, step.id)
                  }}>保留现状</button>
              )}
              <button
                type="button"
                className="btn is-icon"
                aria-label="关闭提示"
                onClick={() => {
                  setActionError(null)
                  sessionRef.current?.clearNotice()
                }}
              >
                <X size={13} />
              </button>
            </div>
          )}

          <div
            ref={viewportRef}
            className="cc-image-viewport"
            aria-busy={sel.pending}
            data-cursor={cursorKind}
            style={{ cursor }}
            onPointerDown={onViewportPointerDown}
            onPointerMove={onViewportPointerMove}
            onPointerLeave={() => { brush.leave(); setPointerLocal(null) }}
            onContextMenu={brush.contextMenu}
            onPointerUp={onViewportPointerUp}
            onPointerCancel={onViewportPointerUp}
            onLostPointerCapture={onViewportPointerUp}
            tabIndex={-1}
            onDoubleClick={(e) => {
              if (isReadOnly || busyAction || spacePressed || !editing || paint.line) return
              const hit = document.elementFromPoint(e.clientX, e.clientY)
              if (!hit?.closest('[data-frame]') || hit.closest('[data-handle]')) return
              e.stopPropagation()
              if (transformDraft) void commitTransform()
              else if (cropDraft) void commitCrop()
            }}
          >
            <BrushCursor brush={brush} fallback={pointerLocal && { ...pointerLocal, ...viewportSize, pressure: 1 }} />
            <canvas
              key={gpuMode === 'unavailable' ? 'webgl2' : 'webgpu'}
              ref={canvasRef}
              className="cc-image-canvas"
              style={{ visibility: pendingSize || (placement?.first && !activeLayers.length) ? 'hidden' : undefined }}
            />

            {/* 画布外框与变换/裁切交互蒙层 */}
            {activeState && !pendingSize && saveStatus.kind !== 'loading' && (
              <div className="cc-image-overlay-layer">
                {sourcePreview && !activeLayers.length && (
                  <img className="cc-image-source-preview" src={sourcePreview} alt="" draggable={false}
                    style={{ left: canvasTopLeft.x, top: canvasTopLeft.y, width: canvasScreenW, height: canvasScreenH }} />
                )}
                {placement && placementURL && placedRect && !activeLayers.some((layer) => layer.id === placement.id) && (
                  <div className="cc-image-placement" style={{
                    left: canvasTopLeft.x, top: canvasTopLeft.y, width: canvasScreenW, height: canvasScreenH,
                  }}>
                    <img src={placementURL} alt="" draggable={false} style={{
                      left: placedRect.x * camera.zoom, top: placedRect.y * camera.zoom,
                      width: placedRect.width * camera.zoom, height: placedRect.height * camera.zoom,
                      transform: `rotate(${transformDraft?.rotationRad ?? 0}rad)`,
                    }} />
                  </div>
                )}
                <div
                  className="cc-image-canvas-frame"
                  style={{
                    borderColor: cropDraft ? 'transparent' : undefined,
                    left: canvasTopLeft.x,
                    top: canvasTopLeft.y,
                    width: canvasScreenW,
                    height: canvasScreenH,
                  }}
                />
                {!previewRevision && !placement && !cropDraft && (
                  <SelectionOverlay origin={canvasTopLeft} zoom={displayCamera.zoom} value={selection} preview={sel.preview} />
                )}
                {gradientLine&&<svg className="cc-image-gradient-line" data-preview={!!paintPreview}>
                  <line x1={gradientLine[0]!.x} y1={gradientLine[0]!.y} x2={gradientLine[1]!.x} y2={gradientLine[1]!.y}/>
                  {gradientLine.map(({x,y},i)=><circle key={i} cx={x} cy={y} r={5} fill={i?'white':'black'}/>)}
                </svg>}
                {outlines.length > 0 && (
                  <svg className="cc-image-selection" aria-hidden="true">
                    {outlines.map(({ id, points }) => (
                      <polygon key={id} data-selected-layer={id} points={points.map(({ x, y }) => {
                        const pt = docToScreen(x, y)
                        return `${pt.x},${pt.y}`
                      }).join(' ')} />
                    ))}
                  </svg>
                )}
                {transformBox && transformDraft && !busyAction && (
                  <EditFrame box={transformBox} angle={transformDraft.rotationRad} />
                )}
                {cropBox && !busyAction && <EditFrame box={cropBox} crop={cropPreview} draw={drawOnCanvas} />}
                {gesture && readout && (
                  <span className="cc-image-edit-readout" style={{
                    left: Math.max(4, Math.min(gesture.x + 18, viewportSize.width - 154)),
                    top: gesture.y > 42 ? gesture.y - 34 : gesture.y + 18,
                  }}>{readout}</span>
                )}
              </div>
            )}

            {/* State B：扁平深色加载骨架（无旋转动画） */}
            {saveStatus.kind === 'loading' && (
              <div className="cc-image-skeleton" role="status" aria-label="正在加载图像文档">
                <div className="cc-image-skeleton-frame">
                  <div className="cc-image-skeleton-bar" />
                  <div className="cc-image-skeleton-bar is-short" />
                </div>
              </div>
            )}

            {draggingFile && canDrop && (
              <div className="cc-image-file-hover" role="status">
                <span><ImagePlus size={18} />{awaitingImage ? '松开以原图尺寸创建画布' : '松开以置入并自由变换'}</span>
              </div>
            )}

            {/* State A：空文档 0 图层引导态（仅含 I1 真实入口：置入图片 + 新建空白图层） */}
            {saveStatus.kind === 'unavailable' && (
              <div className="cc-image-center-card">
                <div className="cc-image-empty-card" role="alert">
                  <h3>暂时无法打开图像文档</h3>
                  <p>{saveStatus.message}</p>
                  <button type="button" className="btn btn-primary" onClick={() => sessionRef.current?.open()}>
                    重新加载</button>
                </div>
              </div>
            )}
            {saveStatus.kind !== 'loading' && saveStatus.kind !== 'unavailable' &&
              gpuMode === 'webgpu' &&
              activeLayers.length === 0 &&
              !placement && !importingSource && (
                <div className="cc-image-center-card">
                  <div className="cc-image-empty-card" role="region" aria-label="空白图像文档引导">
                    <h3>空白图像文档</h3>
                    <p>
                      {pendingSize
                        ? '拖入图片，或点击「置入图片」。画布将采用首张图片的原始尺寸。'
                        : `将图片拖入 ${activeCanvas.width} × ${activeCanvas.height} 的画布后，可调整大小和位置。`}
                    </p>
                    <div className="cc-image-empty-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={isReadOnly}
                        onClick={() => setPlaceOpen(true)}
                      >
                        <ImagePlus size={14} /> 置入图片
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={isReadOnly}
                        onClick={handleQuickAddLayer}
                      >
                        <Plus size={14} /> 新建空白图层
                      </button>
                    </div>
                  </div>
                </div>
              )}

            {/* State D：无 WebGPU 诊断页（同时保留 WebGL2 只读预览底层） */}
            {gpuMode === 'unavailable' && (
              <div className="cc-image-diag-card is-corner" role="alert">
                <h3>当前浏览器未启用 WebGPU 编辑能力</h3>
                <p>
                  {gpuUnavailableReason ??
                    '8K 非阻塞分层编辑需要浏览器支持 WebGPU；已自动切换至 WebGL2 只读预览，画布预览与历史导出不受影响。'}
                </p>
                <p className="cc-image-hint">
                  建议使用 Chrome / Edge（硬件加速开启）或 Safari 18+ 打开以获得完整编辑体验。
                </p>
                <div className="cc-image-empty-actions">
                  <button type="button" className="btn btn-primary" onClick={onClose}>
                    返回画布
                  </button>
                </div>
              </div>
            )}
          </div>

          {review && sessionSnap && sessionRef.current && gpuRef.current && poolRef.current && (
            <ConflictReview {...review} account={account} doc={documentID} canvasID={canvasID} nodeID={nodeID}
              pool={poolRef.current} gpu={gpuRef.current} session={sessionRef.current}
              build={toCompositorScene} original={cameraRef.current} epoch={sessionSnap.revisionEpoch}
              ready={reviewReady && sessionSnap.base?.revision === review.start.at_revision}
              onClose={() => {
                setReview(undefined)
                run.refresh()
                sessionRef.current?.invalidate()
                requestAnimationFrame(() => viewportRef.current?.focus({ preventScroll: true }))
              }} />
          )}
          {comparison && runReady && comparison.plan === run.plan?.plan_id && viewportRef.current &&
            compositorRef.current && poolRef.current && gpuRef.current && (
              <RunComparison {...comparison} account={account} viewport={viewportRef.current}
                live={compositorRef.current} pool={poolRef.current} gpu={gpuRef.current}
                onClose={() => setComparison(null)} />
            )}
          {/* 28px 视口底部状态条 */}
          <footer className="cc-image-vp-bar">
            <div className="cc-image-vp-bar-group">
              {!pendingSize && (
                <ValueControl label="缩放" sliderLabel="缩放滑条" className="cc-image-zoom-control"
                  layout="range" min={0.1} max={1600} step="any" value={camera.zoom * 100}
                  onChange={n => setCamera({ ...cameraRef.current, zoom: clampZoom(n / 100) })}>
                  <DarkroomSelect
                    ariaLabel="视图缩放比例"
                    size="sm"
                    className="cc-image-zoom-select"
                    value={ZOOM_PRESET_OPTIONS.some((o) => o.value === String(camera.zoom)) ? String(camera.zoom) : 'custom'}
                    placeholder={`${zoomPercent}%`}
                    options={ZOOM_PRESET_OPTIONS}
                    onChange={(val) => {
                      if (val === 'fit') fitViewport()
                      else setCamera({ ...camera, zoom: clampZoom(Number(val) || 1) })
                    }}
                  />
                </ValueControl>
              )}
              <span>
                {!pendingSize && pointerDoc ? `X ${Math.round(pointerDoc.x)}  Y ${Math.round(pointerDoc.y)}` : 'X —  Y —'}
              </span>
            </div>
            <div className="cc-image-vp-bar-group">
              {((!selectionNotice && !busyNotice) || viewportSize.width > 720) && (
                <span>
                  {pendingSize ? '画布尺寸待定' : `${activeCanvas.width} × ${activeCanvas.height}`} · 8 位 sRGB
                </span>
              )}
              {busyNotice && <span role="status">{busyNotice}</span>}
              {!busyNotice && selectionNotice && (
                <>
                  <span role="status">{selectionNotice}</span>
                  <button
                    type="button"
                    className="btn is-compact"
                    onClick={sel.showProgress ? sel.cancel : () => void sel.execute(null)}
                  >
                    {sel.showProgress ? '停止计算' : '取消选区'}
                  </button>
                </>
              )}
              {!busyNotice && !selectionNotice && editing && viewportSize.width > 720 && (
                <span className="cc-image-gesture-hint">{paint.line?'拖动端点 · Shift 约束角度 · Enter 确认 · Esc 取消':transformDraft
                  ? shortcutLabel('框外旋转 · Shift 切换比例 / 15° · Alt 中心缩放')
                  : drawOnCanvas ? shortcutLabel('拖动绘制裁切框 · Shift 正方形 · Alt 从中心绘制')
                    : '框内拖图 · 框外重画 · O 切换参考线'}</span>
              )}
              {!busyNotice && !selectionNotice && !editing && viewportSize.width > 650 && telemetry && gpuMode === 'webgpu' && (
                <span>
                  mip {telemetry.activeMip} · {telemetry.lastFrameMs.toFixed(1)} ms ·{' '}
                  {(telemetry.poolBytes / (1024 * 1024)).toFixed(0)}/
                  {(telemetry.poolLimitBytes / (1024 * 1024)).toFixed(0)} MiB
                </span>
              )}
              {gpuMode === 'unavailable' && <span>WebGL2 只读预览</span>}
            </div>
          </footer>
        </div>

        {/* 历史版本抽屉 */}
        {drawerKind === 'history' && layout.drawerWidth > 0 && sessionSnap?.base && (
          <HistoryDrawer
            onOpenRun={openRun}
            kept={sessionSnap.keptHistory}
            documentID={documentID}
            currentRevision={sessionSnap.base.revision}
            previewRevision={previewRevision}
            loadingRevision={loadingRevision}
            restoring={restoring}
            error={historyError}
            width={layout.drawerWidth}
            onPreviewRevision={(rev) => void handlePreviewRevision(rev)}
            onRestoreRevision={(rev) => void handleRestoreRevision(rev)}
            onClose={() => setDrawerKind(null)}
          />
        )}

        {drawerKind === 'run' && layout.drawerWidth > 0 && (
          <RunDrawer key={viewRun} {...run} width={layout.drawerWidth} account={account} ready={runReady}
            layers={new Set(activeLayers.map(l => l.id))}
            onLocate={(id, mask) => {
              if (editing || interactionLocked || sessionRef.current?.drawing) return
              selectLayer(id, false, mask && !!activeLayers.find(l => l.id === id)?.mask)
              setDockWant(true)
              setPanelOrder(order => promoteImagePanel(order, 'dock'))
            }}
            onReview={(plan, entry) => setReview({ start: {
              direction: entry.status === 'reverted' ? 'redo' : 'undo', run_id: plan.run_id,
              plan_id: plan.plan_id, at_revision: plan.current_revision, key: entry.key,
            } })}
            onCompare={(plan, key, label) => void startComparison(plan, key, label)}
            onSync={() => sessionRef.current?.invalidate()}
            onClose={() => setDrawerKind(null)} />
        )}

        {/* 右侧属性 + 图层坞 */}
        {layout.dockWidth > 0 && (
          <LayerDock
            runningLayers={runningLayers}
            width={layout.dockWidth}
            propsRatio={propsRatio}
            canvas={activeCanvas}
            pendingSize={pendingSize}
            placing={Boolean(placement)}
            waitingForOriginal={waitingForOriginal}
            busy={Boolean(busyAction || importingSource)}
            layers={activeLayers}
            selectedID={selectedID}
            selectedIDs={selectedIDs}
            tool={tool}
            transformDraft={transformDraft}
            cropDraft={cropDraft}
            cropProperties={cropDraft && (
              <CropProperties draft={cropDraft} extent={hasOverflow ? cropExtent : undefined}
                preview={cropPreview} remove={deleteCroppedPixels}
                onPreview={setCropPreview} onChange={changeCrop} />
            )}
            readOnly={isReadOnly || !!paint.line || sel.pending}
            onResizeDock={(w) => setDockWidthWant(w)}
            onCommitDockWidth={(w) => {
              setDockWidthWant(w)
              writeImageLayout(window.localStorage, { dockWidth: w, propsRatio })
            }}
            onResizePropsRatio={(r) => setPropsRatio(r)}
            onCommitPropsRatio={(r) => {
              setPropsRatio(r)
              writeImageLayout(window.localStorage, { dockWidth: dockWidthWant, propsRatio: r })
            }}
            manifests={activeManifests}
            getThumbnailCache={getThumbnailCache}
            readThumbnail={gpuMode === 'webgpu' ? readThumbnail : null}
            maskControls={{
              hasSelection: !!selection && selection.max > 0,
              load: loadMaskSelection, apply: () => void applyLayerMask(),
              editing:editingMask,allowCreate:!sel.pending&&selection?.max!==0,
              select: id => selectLayer(id, false, true),
              create:invert=>void editMask(false,invert),remove:()=>void editMask(true),patch:adjustMask,
            }}
            onSelectLayer={selectLayer}
            onToggleClip={toggleClip}
            onUpdateLayer={handleUpdateLayer}
            onPreviewLayer={setLayerPreview}
            onCreateAdjustment={createAdjustment}
            adjustmentControls={{
              settling: Boolean(sessionSnap?.pendingStrokes),
              histogram: histogram?.id === selectedID ? histogram.bins : undefined,
              start: beginAdjustment, commit: commitAdjustment,
              preview: patch => {
                const gpu = compositorRef.current
                const scene = viewportScene.current
                if (!activeLayer || !scene || !gpu || (!patch && adjustmentView.current?.id !== activeLayer.id)) return
                const id = activeLayer.id
                if (patch && !adjustmentView.current) idlePreview.current?.abort()
                adjustmentView.current = patch && { id, patch }
                // Preview uses the viewport only. Keep the accepted scene intact for
                // sampling, export and history. Avoid a React round trip per drag.
                if (patch) {
                  gpu.setScene(previewAdjustment(scene, id, patch))
                  gpu.scheduleBrushRender()
                  return
                }
                // ValueControl ends the preview immediately before onChange.
                // Read the accepted local value after both callbacks so an old
                // scene cannot flash between pointer-up and React's next commit.
                queueMicrotask(() => {
                  if (adjustmentView.current || viewportScene.current !== scene || gpu !== compositorRef.current) return
                  const accepted = sessionRef.current?.snapshot().projected?.layers.find(l => l.id === id)
                  gpu.setScene(accepted?.adjustment && !isReadOnly
                    ? previewAdjustment(scene, id, { adjustment: accepted.adjustment }) : scene)
                  gpu.scheduleRender()
                })
              },
            }}
            onQuickAddLayer={handleQuickAddLayer}
            onOpenNewLayerDialog={() => setNewLayerOpen(true)}
            onAddGroup={handleAddGroup}
            onUngroup={ungroup}
            onInvert={paint.invert}
            hasSelection={!!selection && selection.max > 0 && !editingMask && activeLayer?.kind === 'pixel'}
            emptySelection={selection?.max === 0 && !editingMask && activeLayer?.kind === 'pixel'}
            onOpenPlaceImage={() => {
              if (transformDraft || cropDraft) setActionError('请先确认或取消当前操作')
              else setPlaceOpen(true)
            }}
            onDuplicateLayer={copyLayer}
            onMergeSelected={() => void mergeLayers()}
            onMergeVisible={() => void mergeLayers(true)}
            onRemoveLayer={handleRemoveLayer}
            onReorderLayer={handleReorderLayer}
            onChangeTransform={changeTransform}
            onCommitTransform={() => void commitTransform()}
            onCancelTransform={cancelTransform}
          />
        )}
      </div>

      {/* 弹窗集合 */}
      {paint.dialog&&<FillDialog settings={paint.settings} onClose={paint.close} onFill={paint.fill}/>}
      {newLayerOpen && (
        <NewLayerDialog
          canClip={!!activeLayer}
          defaultName={`图层 ${activeLayers.length + 1}`}
          onSubmit={(vals) => void handleCreateLayerFromDialog(vals)}
          onClose={() => setNewLayerOpen(false)}
        />
      )}

      {placeOpen && (
        <PlaceImageDialog
          canvasNodes={canvasNodes}
          busy={Boolean(busyAction)}
          onPlaceBlob={handlePlaceBlob}
          onPlacePreview={handlePlacePreview}
          onClose={() => setPlaceOpen(false)}
        />
      )}

      {exportOpen && sessionSnap?.base && (
        <ExportDialog
          documentTitle={docTitle}
          canvasWidth={activeCanvas.width}
          canvasHeight={activeCanvas.height}
          revision={sessionSnap.base.revision}
          writebackStatus={writebackStatus}
          busy={exportBusy}
          progress={exportProgress}
          failure={exportFailure}
          onSubmit={(params) => void handleExportSubmit(params)}
          onClearFailure={() => setExportFailure(null)}
          onClose={() => setExportOpen(false)}
        />
      )}

      {conflictOpen && localSave?.conflict && (
        <ConflictDialog sizeRejected={localSave.sizeRejected} count={sessionSnap?.pendingCount ?? 0} layers={activeLayers.length}
          close={() => setConflictOpen(false)}
          resolve={(action) => sessionRef.current!.resolveLocalConflict(action)} />
      )}

      {pendingDraft && sessionSnap && (
        <DraftRecovery key={documentID} drafts={sessionSnap.draftCandidates}
          decide={(action, candidate) => sessionRef.current!.decideDraft(action, candidate)} />
      )}

      {settingsOpen && (
        <PerformanceSettingsDialog
          preference={perfPreference}
          budget={budget}
          usage={sessionSnap?.pixelUsage}
          onRelease={() => sessionRef.current?.releasePixelCache()}
          telemetry={telemetry}
          adapterSummary={adapterSummary}
          onChangePreference={(next) => {
            setPerfPreference(next)
            writePerformanceMode(window.localStorage, next)
            gpuRef.current?.setPreference(next)
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </section>
  )
}

function ConflictDialog({ count, layers, close, resolve, sizeRejected }: {
  sizeRejected?: string
  count: number
  layers: number
  close: () => void
  resolve: (action: 'copy' | 'discard' | 'undo-size') => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [discarding, setDiscarding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const run = async (action: 'copy' | 'discard' | 'undo-size') => {
    setBusy(true)
    setError('')
    try {
      await resolve(action)
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理失败，本机编辑仍保留')
      setBusy(false)
    }
  }
  return (
    <dialog className={'cc-image-modal cc-image-conflict' + (sizeRejected ? ' cc-image-modal-wide' : '')}
      ref={dialog} aria-labelledby="image-conflict-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) close() }}>
      <header className="cc-image-modal-head">
        <h3 id="image-conflict-title">{discarding ? '放弃本机未同步的编辑？' : sizeRejected ? '处理保存超限' : '处理版本冲突'}</h3>
      </header>
      <div className="cc-image-modal-body">
        {discarding ? <span>将删除本机待同步的 {count} 项编辑并载入云端版本。此操作无法撤销。</span> : <>
          {sizeRejected ? <span>「{sizeRejected}」超过保存上限。撤回后会继续同步独立的后续编辑。若涉及撤销或重做，撤销历史会重置。无法安全撤回时将保留完整草稿。</span>
            : <span>另一处已保存了新版本。本机还有 {count} 项编辑未同步。</span>}
          {layers ? <span>另存会沿用云端画幅和图层，将本机当前的全部 {layers} 个图层和组放入隐藏的「未合并的改动」组。可在图层面板中打开比较，超出画幅的部分仍会保留。</span>
            : <span>本机没有可另存的图层。可以返回编辑，或放弃本机改动。</span>}
        </>}
        {error && <span role="alert">{error}</span>}
      </div>
      <footer className="cc-image-modal-foot">
        {discarding ? <>
          <button className="btn" disabled={busy} onClick={() => setDiscarding(false)}>取消</button>
          <button className="btn" disabled={busy} onClick={() => void run('discard')}>确认放弃</button>
        </> : <>
          <button className="btn" disabled={busy} onClick={close}>返回编辑</button>
          <button className="btn" disabled={busy} onClick={() => setDiscarding(true)}>放弃本机改动</button>
          <button className={sizeRejected ? 'btn' : 'btn btn-primary'} disabled={busy || !layers}
            onClick={() => void run('copy')}>另存为图层组</button>
          {sizeRejected && <button className="btn btn-primary" disabled={busy}
            onClick={() => void run('undo-size')}>撤回超限操作</button>}
        </>}
      </footer>
    </dialog>
  )
}

function DraftRecovery({ drafts, decide }: {
  drafts: readonly DraftCandidate[]
  decide: (action: 'restore' | 'discard' | 'keep', draft?: DraftCandidate) => Promise<void>
}) {
  const [selected, select] = useState(drafts[0]!)
  const draft = drafts.includes(selected) ? selected : drafts[0]!
  const [discarding, setDiscarding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: 'restore' | 'discard' | 'keep') => {
    setBusy(true)
    setError('')
    try {
      await decide(action, draft)
      setDiscarding(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法读取草稿，已保留原文件')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cc-image-modal-backdrop">
      <div className="cc-image-modal" role="dialog" aria-modal="true" aria-label="恢复本机草稿">
        <header className="cc-image-modal-head"><h3>{discarding ? '永久删除这份本机草稿？' : '发现尚未同步的编辑'}</h3></header>
        <div className="cc-image-modal-body">
          {drafts.map((item) => (
            <label className="cc-image-draft" key={item.tab}>
              {drafts.length > 1 && <input type="radio" disabled={busy || discarding} checked={item === draft}
                onChange={() => select(item)} name="draft" />}
              {item.preview?.startsWith('data:image/png;base64,') && <img src={item.preview} alt="草稿图层缩略图" />}
              <span>{new Date(item.updated).toLocaleString()} · {item.count} 项编辑
                <br />{item.label} · {(item.bytes / 1024 ** 2).toFixed(1)} MiB</span>
            </label>
          ))}
          <span className="cc-image-hint">{discarding ? '删除后无法找回未同步的编辑。云端文档不受影响。'
            : '恢复后将继续同步。保留本机副本可先打开云端版本，下次打开时再处理草稿。'}</span>
          {error && <span role="alert">{error}</span>}
        </div>
        <footer className="cc-image-modal-foot">
          {discarding ? <>
            <button className="btn" disabled={busy} onClick={() => setDiscarding(false)}>取消</button>
            <button className="btn" disabled={busy} onClick={() => void run('discard')}>确认删除</button>
          </> : <>
            <button className="btn" disabled={busy} onClick={() => setDiscarding(true)}>放弃草稿</button>
            <button className="btn" disabled={busy} onClick={() => void run('keep')}>保留本机副本</button>
            <button className="btn btn-primary" autoFocus disabled={busy} onClick={() => void run('restore')}>
              {busy ? '正在处理…' : '恢复草稿'}</button>
          </>}
        </footer>
      </div>
    </div>
  )
}
