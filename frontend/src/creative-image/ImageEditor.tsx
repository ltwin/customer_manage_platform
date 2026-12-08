import {
  useCallback,
  useEffect,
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
  neutralFillForBlendMode,
} from './engine/blendModes.ts'
import {
  ImageCompositor,
  type CompositorLayer,
  type CompositorManifest,
  type CompositorScene,
  type CompositorTelemetry,
  type ViewportCamera,
} from './engine/compositor.ts'
import { ImageGpuDevice, probeWebGpuEnvironment } from './engine/device.ts'
import {
  ImageExportError,
  runStripedExport,
  type ExportPipelineOptions,
  type ExportPipelineResult,
} from './engine/export.ts'
import {
  intersectRect,
  transformedBoundingRect,
  unionRect,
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
import { openImageDocument } from './session.ts'
import {
  nextOrderInParent,
  type ImageOperation,
  type LayerPatch,
} from './state/apply.ts'
import { decodeBlobToTiles } from './state/imageDecode.ts'
import {
  isEditableEventTarget,
  resolveImageShortcut,
  type ImageToolID,
} from './state/keymap.ts'
import type { ImageSession, ImageSessionSnapshot } from './state/session.ts'
import {
  ExportDialog,
  type ExportDialogFailure,
  type ExportRequestParams,
} from './ui/ExportDialog.tsx'
import { HistoryDrawer } from './ui/HistoryDrawer.tsx'
import { LayerDock } from './ui/LayerDock.tsx'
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
import { PerformanceSettingsDialog } from './ui/PerformanceSettingsDialog.tsx'
import { PlaceImageDialog } from './ui/PlaceImageDialog.tsx'
import { TileWorkerPool } from './workers/pool.ts'
import { StreamingPngEncoder } from './workers/pngCodec.ts'
import { EXPORT_MAX_BYTES, TILE_EDGE_DEFAULT } from './workers/protocol.ts'
import './image.css'

export type ImageEditorProps = {
  documentID: string
  canvasID: string
  nodeID: string
  canvasNodes: readonly CanvasNode[]
  documentNode?: CanvasNode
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

const I1_TOOLS: readonly {
  id: ImageToolID
  label: string
  shortcut: string
  icon: typeof Move
}[] = [
  { id: 'move', label: '移动图层', shortcut: 'V', icon: Move },
  {
    id: 'transform',
    label: '自由变换',
    shortcut: '⌘T / Shift+T',
    icon: SquareDashedMousePointer,
  },
  { id: 'crop', label: '裁切 / 画布尺寸', shortcut: 'C', icon: Crop },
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

const clampZoom = (z: number) => Math.max(0.05, Math.min(16, z))
const EMPTY_MANIFESTS: ReadonlyMap<string, ImageManifest> = new Map()

function defaultTransformForLayer(layer: ImageLayer): AffineTransform {
  const cx = layer.offset_x + layer.pixel_bounds.x + layer.pixel_bounds.width / 2
  const cy = layer.offset_y + layer.pixel_bounds.y + layer.pixel_bounds.height / 2
  return {
    tx: 0,
    ty: 0,
    scaleX: 1,
    scaleY: 1,
    rotationRad: 0,
    pivotX: cx,
    pivotY: cy,
  }
}

function toCompositorScene(
  state: ImageState,
  manifests: ReadonlyMap<string, ImageManifest>,
  revisionEpoch: number,
  movePreview: { layerID: string; dx: number; dy: number } | null,
): CompositorScene {
  const compManifests = new Map<string, CompositorManifest>()
  for (const [id, m] of manifests.entries()) {
    compManifests.set(id, {
      tile_edge: m.tile_edge,
      pixel_format: m.pixel_format,
      bounds: m.bounds,
      tiles: m.tiles,
    })
  }
  const layers: CompositorLayer[] = state.layers.map((l) => {
    const dx = movePreview && movePreview.layerID === l.id ? movePreview.dx : 0
    const dy = movePreview && movePreview.layerID === l.id ? movePreview.dy : 0
    return {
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
    manifests: compManifests,
  }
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

async function encodeAndUploadTiles(args: {
  account: string
  documentID: string
  pool: TileWorkerPool
  compositor: ImageCompositor | null
  session: ImageSession
  bounds: { x: number; y: number; width: number; height: number }
  tiles: readonly { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[]
  saveOpfsDirty?: boolean
}): Promise<{
  manifestID: string
  manifest: ImageManifest
  opfsOperationID?: string
}> {
  const { account, documentID, pool, compositor, session, bounds, tiles, saveOpfsDirty } = args
  // Deduplicate encoding by identical buffer reference (massive speedup for solid neutral fill!).
  const encodedByRef = new Map<Uint8Array, { wire: Uint8Array; sha256: string }>()
  const prepared: PreparedUploadTile[] = []

  for (const t of tiles) {
    let enc = encodedByRef.get(t.pixels)
    if (!enc) {
      const copy = new Uint8Array(t.pixels.byteLength)
      copy.set(t.pixels)
      enc = await pool.encodeTile(copy, t.width, t.height, 'rgba8')
      encodedByRef.set(t.pixels, enc)
    }
    prepared.push({
      tx: t.tx,
      ty: t.ty,
      width: t.width,
      height: t.height,
      format: 'rgba8',
      sha256: enc.sha256,
      wire: enc.wire,
    })
  }

  let opfsOperationID: string | undefined
  if (saveOpfsDirty && prepared.length > 0) {
    opfsOperationID = crypto.randomUUID()
    await session.writeOpfsDirtyTiles(
      opfsOperationID,
      prepared.map((p) => ({ tileKey: `${p.tx},${p.ty}`, wire: p.wire })),
    )
  }

  const uploaded = await uploadTilesAndCreateManifest({
    account,
    documentID,
    bounds,
    format: 'rgba8',
    tiles: prepared,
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

export type ImageEditorDebugHandle = {
  getTelemetry(): CompositorTelemetry | null
  getLayout(): ImageLayout
  getGpuMode(): 'initializing' | 'webgpu' | 'unavailable'
  getDeviceLost(): boolean
  getSessionRevision(): string | null
  setCamera(camera: ViewportCamera): void
  setPreference(mode: PerformanceModePreference): void
  simulateDeviceLoss(): void
  reconnectGpu(): Promise<void>
  runExport(options: Omit<ExportPipelineOptions, 'scene'>): Promise<ExportPipelineResult>
  loadSyntheticScene(args: {
    canvasWidth: number
    canvasHeight: number
    layerCount: number
    tileEdge?: number
  }): Promise<{ loadMs: number; residentTiles: number; poolBytes: number }>
  benchmarkPanZoom(steps?: number): Promise<{ frames: number; p95Ms: number; avgFps: number; steadyP95Ms: number; steadyFps: number }>
  verifyCrossTileTransform(): Promise<{ maxAbsDiff: number }>
  verifyCrossMipInvalidation(): Promise<{ maxAbsDiff: number }>
  verifyOpfsDeviceLossRebuild(): Promise<{ maxAbsDiff: number; opfsRecovered: number; staleEpochRejected: boolean }>
  seedOpfsDirtyForReload(): Promise<{ opID: string; tileBytes: number }>
  listOpfsDirtyAfterReload(): Promise<{ count: number }>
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

  const [sessionSnap, setSessionSnap] = useState<ImageSessionSnapshot | null>(null)
  const [tool, setTool] = useState<ImageToolID>('move')
  const [spacePressed, setSpacePressed] = useState(false)
  const [selectedID, setSelectedID] = useState<string | null>(null)
  const [selectedIDs, setSelectedIDs] = useState<string[]>([])
  const [camera, setCamera] = useState<ViewportCamera>({ zoom: 0.5, panX: 0, panY: 0 })
  const [viewportSize, setViewportSize] = useState({ width: 800, height: 600 })
  const [pointerDoc, setPointerDoc] = useState<{ x: number; y: number } | null>(null)

  const [movePreview, setMovePreview] = useState<{ layerID: string; dx: number; dy: number } | null>(null)
  const [transformDraft, setTransformDraft] = useState<AffineTransform | null>(null)
  const [cropDraft, setCropDraft] = useState<IntRect | null>(null)
  const [deleteCroppedPixels, setDeleteCroppedPixels] = useState(false)

  const [newLayerOpen, setNewLayerOpen] = useState(false)
  const [placeOpen, setPlaceOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const [exportBusy, setExportBusy] = useState(false)
  const [exportProgress, setExportProgress] = useState<string | null>(null)
  const [exportFailure, setExportFailure] = useState<ExportDialogFailure | null>(null)
  const [trustedWriteback, setTrustedWriteback] = useState<{
    contentRevisionID: string
    dataRevision: string
  } | null>(null)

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
  const compositorRef = useRef<ImageCompositor | null>(null)
  const webgl2Ref = useRef<WebGL2ReadOnlyPreview | null>(null)
  const sessionRef = useRef<ImageSession | null>(null)
  const syntheticSceneRef = useRef<CompositorScene | null>(null)
  const initialFitDoneRef = useRef(false)
  const firstImportStartedRef = useRef<string | null>(null)
  const lastPreviewRevRef = useRef<string | null>(null)
  const dragRef = useRef<{
    kind: 'pan' | 'move' | 'transform-move' | 'transform-scale' | 'transform-rotate' | 'crop-move' | 'crop-handle'
    startClientX: number
    startClientY: number
    startCamera: ViewportCamera
    startLayerID?: string
    startTransform?: AffineTransform
    startCrop?: IntRect
    handle?: string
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
      setViewportSize({
        width: Math.max(1, el.clientWidth),
        height: Math.max(1, el.clientHeight),
      })
    }
    update()
    const obs = new ResizeObserver(update)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Active document state (either live projected or read-only history preview).
  const activeState = previewState ?? sessionSnap?.projected ?? null
  const activeManifests = previewManifests ?? sessionSnap?.manifests ?? EMPTY_MANIFESTS
  const activeCanvas: ImageCanvas = activeState?.canvas ?? {
    width: 1920,
    height: 1080,
    ppi: 72,
    color_space: 'srgb8',
  }
  const activeLayers = useMemo(() => activeState?.layers ?? [], [activeState])
  const isTrashed = Boolean(sessionSnap?.base?.trashed_at)
  const isReadOnly =
    isTrashed ||
    previewRevision !== null ||
    gpuMode !== 'webgpu' ||
    Boolean(deviceLostInfo) ||
    sessionSnap?.status.kind === 'loading'

  // Keep selected layer valid as layers change.
  useEffect(() => {
    if (activeLayers.length === 0) {
      setSelectedID(null)
      setSelectedIDs([])
      return
    }
    if (!selectedID || !activeLayers.some((l) => l.id === selectedID)) {
      const top = [...activeLayers].sort((a, b) => b.order - a.order)[0]!
      setSelectedID(top.id)
      setSelectedIDs([top.id])
    } else {
      setSelectedIDs((prev) => {
        const filtered = prev.filter((id) => activeLayers.some((l) => l.id === id))
        return filtered.length > 0 ? filtered : [selectedID]
      })
    }
  }, [activeLayers, selectedID])

  const fitViewport = useCallback(
    (w = activeCanvas.width, h = activeCanvas.height) => {
      const pad = 48
      const availW = Math.max(64, viewportSize.width - pad * 2)
      const availH = Math.max(64, viewportSize.height - pad * 2)
      const z = clampZoom(Math.min(availW / Math.max(1, w), availH / Math.max(1, h), 1))
      setCamera({ zoom: z, panX: 0, panY: 0 })
    },
    [activeCanvas.width, activeCanvas.height, viewportSize.width, viewportSize.height],
  )

  useEffect(() => {
    if (activeState && !initialFitDoneRef.current && viewportSize.width > 100) {
      initialFitDoneRef.current = true
      fitViewport(activeState.canvas.width, activeState.canvas.height)
    }
  }, [activeState, viewportSize.width, fitViewport])

  // Initialize GPU device, Worker pool, Compositor (or WebGL2 read-only preview), and Document session.
  useEffect(() => {
    let cancelled = false
    const pool = new TileWorkerPool(4)
    poolRef.current = pool
    const session = openImageDocument(documentID, pool)
    sessionRef.current = session
    session.attach()
    setSessionSnap(session.snapshot())
    const unsubSession = session.subscribe(() => {
      if (!cancelled) setSessionSnap(session.snapshot())
    })

    const gpu = new ImageGpuDevice()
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
      } else if (ev.type === 'budget') {
        pool.setWorkerCount(ev.budget.workerCount)
        setBudget(ev.budget)
      }
    })

    const resolveTickets = async (tileIDs: readonly string[]): Promise<Map<string, string>> => {
      const tickets = await issueImageTileTickets(tileIDs)
      const map = new Map<string, string>()
      for (const t of tickets) {
        map.set(t.tile_id, t.url)
      }
      return map
    }

    const setupGpu = async () => {
      const diag = await probeWebGpuEnvironment()
      if (cancelled) return
      if (!diag.available) {
        setGpuMode('unavailable')
        setGpuUnavailableReason(diag.message)
        return
      }
      try {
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
          const compositor = new ImageCompositor({
            canvas: canvasRef.current,
            gpu,
            pool,
            accountID: account,
            resolveTickets,
            onTelemetry: (t) => {
              if (!cancelled) setTelemetry(t)
            },
          })
          compositorRef.current = compositor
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
      unsubSession()
      unsubGpu()
      session.detach()
      compositorRef.current?.dispose()
      compositorRef.current = null
      webgl2Ref.current?.dispose()
      webgl2Ref.current = null
      gpu.dispose()
      gpuRef.current = null
      pool.dispose()
      poolRef.current = null
      syntheticSceneRef.current = null
    }
    // Intentionally keyed strictly by documentID & account (perfPreference changes via gpu.setPreference).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentID, account])

  // Load cold-open coarse preview bitmap if document summary already has one.
  const summaryPreviewRevID = (
    documentNode?.document_summary as
      | { image?: { preview_content_revision_id?: string } }
      | null
      | undefined
  )?.image?.preview_content_revision_id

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
          webgl2Ref.current.render({
            zoom: camera.zoom,
            panX: camera.panX,
            panY: camera.panY,
            canvasWidth: activeCanvas.width,
            canvasHeight: activeCanvas.height,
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

  // Sync scene & camera to WebGPU compositor (or WebGL2 read-only preview).
  useEffect(() => {
    const compositor = compositorRef.current
    if (compositor && activeState && !syntheticSceneRef.current) {
      const scene = toCompositorScene(
        activeState,
        activeManifests,
        sessionSnap?.revisionEpoch ?? 1,
        movePreview,
      )
      compositor.setScene(scene)
      compositor.setActiveLayer(selectedID)
      compositor.setCamera(camera)
      compositor.setTransformPreview(
        tool === 'transform' && selectedID && transformDraft
          ? { layerID: selectedID, transform: transformDraft }
          : null,
      )
      compositor.scheduleRender()
    } else if (compositor && syntheticSceneRef.current) {
      compositor.setCamera(camera)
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
  }, [
    activeState,
    activeManifests,
    sessionSnap?.revisionEpoch,
    movePreview,
    selectedID,
    camera,
    viewportSize,
    tool,
    transformDraft,
    activeCanvas.width,
    activeCanvas.height,
  ])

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
      preview.render({
        zoom: camera.zoom,
        panX: camera.panX,
        panY: camera.panY,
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
    try {
      const ticket = await mediaTicket(origin.initial_content_revision_id, 'original', 'display')
      const blob = await readMediaImage(ticket.url, controller.signal)
      const decoded = await decodeBlobToTiles(blob, gpuRef.current?.device ?? null)
      const { manifestID } = await encodeAndUploadTiles({
        account,
        documentID,
        pool,
        compositor: compositorRef.current,
        session,
        bounds: { x: 0, y: 0, width: decoded.width, height: decoded.height },
        tiles: decoded.tiles,
      })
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
        explicitExpected: { layers: '1', canvas: '1' },
        recordUndo: false,
      })
      session.setFirstImportState('idle')
    } catch (err) {
      session.setFirstImportState(
        'error',
        err instanceof Error ? err.message : '首次导入底图失败，请点击重试',
      )
    }
  }, [account, documentID])

  useEffect(() => {
    const base = sessionSnap?.base
    if (
      !base ||
      base.trashed_at ||
      base.revision !== '1' ||
      base.image.layers.length > 0 ||
      !base.image.source_origin ||
      gpuMode === 'initializing'
    ) {
      return
    }
    if (firstImportStartedRef.current === documentID) return
    firstImportStartedRef.current = documentID
    void runFirstImport()
  }, [sessionSnap?.base, documentID, gpuMode, runFirstImport])

  // Idle monotonic preview upload (debounced after settled non-empty edits).
  useEffect(() => {
    const base = sessionSnap?.base
    const compositor = compositorRef.current
    const session = sessionRef.current
    if (
      !base ||
      !compositor ||
      !session ||
      sessionSnap.status.kind !== 'idle' ||
      base.trashed_at ||
      base.image.layers.length === 0 ||
      previewRevision !== null ||
      gpuMode !== 'webgpu' ||
      deviceLostInfo
    ) {
      return
    }
    if (lastPreviewRevRef.current === base.revision) return
    const targetRev = base.revision
    const timer = window.setTimeout(async () => {
      try {
        const scene = toCompositorScene(
          base.image,
          session.snapshot().manifests,
          session.snapshot().revisionEpoch,
          null,
        )
        const rendered = await compositor.renderPreviewRGBA(scene, 1600)
        const enc = new StreamingPngEncoder(rendered.width, rendered.height, 48 * 1024 * 1024, 1)
        enc.pushStrip(rendered.rgba, rendered.height)
        const pngBytes = enc.finish()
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
        const result = await session.publishMonotonicPreview(uploaded.id, targetRev)
        if (result) {
          lastPreviewRevRef.current = result.current_rendered_revision
          onPreviewPublished?.()
        }
      } catch {
        // Monotonic preview is best-effort; never interrupt active editing.
      }
    }, 1800)
    return () => window.clearTimeout(timer)
  }, [
    sessionSnap?.base,
    sessionSnap?.status.kind,
    previewRevision,
    gpuMode,
    deviceLostInfo,
    documentID,
    onPreviewPublished,
  ])

  // Layer & canvas command helpers.
  const activeLayer = useMemo(
    () => activeLayers.find((l) => l.id === selectedID) ?? null,
    [activeLayers, selectedID],
  )

  const handleUpdateLayer = useCallback(
    (id: string, patch: Partial<ImageLayer>) => {
      const session = sessionRef.current
      if (!session || isReadOnly) return
      const clean: LayerPatch = { id }
      if (patch.name !== undefined) clean.name = patch.name
      if (patch.visible !== undefined) clean.visible = patch.visible
      if (patch.color_tag !== undefined) clean.color_tag = patch.color_tag
      if (patch.blend_mode !== undefined) clean.blend_mode = patch.blend_mode
      if (patch.opacity !== undefined) clean.opacity = patch.opacity
      if (patch.fill_opacity !== undefined) clean.fill_opacity = patch.fill_opacity
      if (patch.locked_position !== undefined) clean.locked_position = patch.locked_position
      if (patch.locked_all !== undefined) clean.locked_all = patch.locked_all
      if (patch.offset_x !== undefined) clean.offset_x = patch.offset_x
      if (patch.offset_y !== undefined) clean.offset_y = patch.offset_y
      void session.commitOps({
        label: '调整图层属性',
        ops: [{ op: 'update_layers', layers: [clean] }],
      }).catch((err: unknown) => setActionError(err instanceof Error ? err.message : '操作失败'))
    },
    [isReadOnly],
  )

  const handleQuickAddLayer = useCallback(() => {
    const session = sessionRef.current
    if (!session || !activeState || isReadOnly) return
    const id = generateLayerID()
    const layer: ImageLayer = {
      id,
      kind: 'pixel',
      name: `图层 ${activeState.layers.length + 1}`,
      parent_id: null,
      order: nextOrderInParent(activeState.layers, null),
      visible: true,
      blend_mode: 'normal',
      opacity: 1,
      fill_opacity: 1,
      color_tag: 'none',
      locked_position: false,
      locked_all: false,
      offset_x: 0,
      offset_y: 0,
      pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
    }
    setSelectedID(id)
    setSelectedIDs([id])
    void session
      .commitOps({ label: '新建空白图层', ops: [{ op: 'add_layers', layers: [layer] }] })
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : '新建图层失败'))
  }, [activeState, isReadOnly])

  const handleCreateLayerFromDialog = useCallback(
    async (values: NewLayerSubmit) => {
      const session = sessionRef.current
      const pool = poolRef.current
      if (!session || !pool || !activeState || isReadOnly) return
      setNewLayerOpen(false)
      setActionError(null)
      const id = generateLayerID()
      let manifestID: string | undefined
      let bounds = { x: 0, y: 0, width: 0, height: 0 }
      try {
        if (values.fillNeutral) {
          const neutral = neutralFillForBlendMode(values.blendMode)
          if (neutral) {
            setBusyAction(`正在填充${neutral.label}并上传去重分块…`)
            const tiles = solidFillTiles(
              activeState.canvas.width,
              activeState.canvas.height,
              neutral.rgba,
            )
            bounds = {
              x: 0,
              y: 0,
              width: activeState.canvas.width,
              height: activeState.canvas.height,
            }
            const up = await encodeAndUploadTiles({
              account,
              documentID,
              pool,
              compositor: compositorRef.current,
              session,
              bounds,
              tiles,
            })
            manifestID = up.manifestID
          }
        }
        const layer: ImageLayer = {
          id,
          kind: 'pixel',
          name: values.name,
          parent_id: null,
          order: nextOrderInParent(activeState.layers, null),
          visible: true,
          blend_mode: values.blendMode,
          opacity: values.opacity,
          fill_opacity: 1,
          color_tag: values.colorTag,
          locked_position: false,
          locked_all: false,
          offset_x: 0,
          offset_y: 0,
          pixel_bounds: bounds,
          manifest_root_id: manifestID,
        }
        setSelectedID(id)
        setSelectedIDs([id])
        await session.commitOps({
          label: values.fillNeutral ? `新建中性色图层（${values.name}）` : `新建图层（${values.name}）`,
          ops: [{ op: 'add_layers', layers: [layer] }],
        })
      } catch (err) {
        setActionError(err instanceof Error ? err.message : '创建图层失败')
      } finally {
        setBusyAction(null)
      }
    },
    [account, documentID, activeState, isReadOnly],
  )

  const handleAddGroup = useCallback(() => {
    const session = sessionRef.current
    if (!session || !activeState || isReadOnly) return
    const id = generateLayerID()
    const group: ImageLayer = {
      id,
      kind: 'group',
      name: `图层组 ${activeState.layers.filter((l) => l.kind === 'group').length + 1}`,
      parent_id: null,
      order: nextOrderInParent(activeState.layers, null),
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
    setSelectedID(id)
    setSelectedIDs([id])
    void session
      .commitOps({ label: '新建图层组', ops: [{ op: 'add_layers', layers: [group] }] })
      .catch((err: unknown) => setActionError(err instanceof Error ? err.message : '新建图层组失败'))
  }, [activeState, isReadOnly])

  const handlePlaceBlob = useCallback(
    async (blob: Blob, title: string) => {
      const session = sessionRef.current
      const pool = poolRef.current
      if (!session || !pool || !activeState || isReadOnly) {
        throw new Error('文档当前不可编辑')
      }
      setBusyAction('正在解码并切块置入图片…')
      try {
        const decoded = await decodeBlobToTiles(blob, gpuRef.current?.device ?? null)
        const bounds = { x: 0, y: 0, width: decoded.width, height: decoded.height }
        const uploaded = await encodeAndUploadTiles({
          account,
          documentID,
          pool,
          compositor: compositorRef.current,
          session,
          bounds,
          tiles: decoded.tiles,
        })
        const id = generateLayerID()
        const offsetX = Math.round((activeState.canvas.width - decoded.width) / 2)
        const offsetY = Math.round((activeState.canvas.height - decoded.height) / 2)
        const layer: ImageLayer = {
          id,
          kind: 'pixel',
          name: title.slice(0, 200) || '置入图片',
          parent_id: null,
          order: nextOrderInParent(activeState.layers, null),
          visible: true,
          blend_mode: 'normal',
          opacity: 1,
          fill_opacity: 1,
          color_tag: 'none',
          locked_position: false,
          locked_all: false,
          offset_x: offsetX,
          offset_y: offsetY,
          pixel_bounds: bounds,
          manifest_root_id: uploaded.manifestID,
        }
        setSelectedID(id)
        setSelectedIDs([id])
        await session.commitOps({
          label: `置入图片（${layer.name}）`,
          ops: [{ op: 'add_layers', layers: [layer] }],
        })
      } finally {
        setBusyAction(null)
      }
    },
    [account, documentID, activeState, isReadOnly],
  )

  const handleDuplicateLayer = useCallback(
    (sourceID: string) => {
      const session = sessionRef.current
      if (!session || !activeState || isReadOnly) return
      const src = activeState.layers.find((l) => l.id === sourceID)
      if (!src) return
      const id = generateLayerID()
      setSelectedID(id)
      setSelectedIDs([id])
      void session
        .commitOps({
          label: '复制图层',
          ops: [
            {
              op: 'duplicate_layers',
              layers: [
                {
                  source_id: sourceID,
                  id,
                  parent_id: src.parent_id,
                  order: nextOrderInParent(activeState.layers, src.parent_id),
                },
              ],
            },
          ],
        })
        .catch((err: unknown) => setActionError(err instanceof Error ? err.message : '复制图层失败'))
    },
    [activeState, isReadOnly],
  )

  const handleRemoveLayer = useCallback(
    (id: string) => {
      const session = sessionRef.current
      if (!session || !activeState || isReadOnly) return
      const target = activeState.layers.find((l) => l.id === id)
      if (!target || target.locked_all) return
      const ids = [id]
      if (target.kind === 'group') {
        for (const l of activeState.layers) {
          if (l.parent_id === id && !l.locked_all) ids.push(l.id)
        }
      }
      void session
        .commitOps({ label: '删除图层', ops: [{ op: 'remove_layers', ids }] })
        .catch((err: unknown) => setActionError(err instanceof Error ? err.message : '删除图层失败'))
    },
    [activeState, isReadOnly],
  )

  const handleReorderLayer = useCallback(
    (id: string, direction: 'up' | 'down') => {
      const session = sessionRef.current
      if (!session || !activeState || isReadOnly) return
      const target = activeState.layers.find((l) => l.id === id)
      if (!target || target.locked_all || target.locked_position) return
      const siblings = activeState.layers
        .filter((l) => l.parent_id === target.parent_id)
        .sort((a, b) => a.order - b.order)
      const idx = siblings.findIndex((l) => l.id === id)
      const swapIdx = direction === 'up' ? idx + 1 : idx - 1
      if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return
      const other = siblings[swapIdx]!
      if (other.locked_all || other.locked_position) return
      void session
        .commitOps({
          label: direction === 'up' ? '上移图层' : '下移图层',
          ops: [
            {
              op: 'reparent_layers',
              layers: [
                { id: target.id, parent_id: target.parent_id, order: other.order },
                { id: other.id, parent_id: other.parent_id, order: target.order },
              ],
            },
          ],
        })
        .catch((err: unknown) => setActionError(err instanceof Error ? err.message : '排序图层失败'))
    },
    [activeState, isReadOnly],
  )

  const handleMergeSelected = useCallback(async () => {
    const session = sessionRef.current
    const compositor = compositorRef.current
    const pool = poolRef.current
    if (!session || !compositor || !pool || !activeState || isReadOnly || selectedIDs.length < 2) return
    const picked = activeState.layers
      .filter((l) => selectedIDs.includes(l.id) && l.kind === 'pixel' && !l.locked_all)
      .sort((a, b) => a.order - b.order)
    if (picked.length < 2) return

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
    const topmost = picked[picked.length - 1]!
    const newID = generateLayerID()
    setBusyAction('正在合并图层…')
    try {
      let manifestID: string | undefined
      let offsetX = 0
      let offsetY = 0
      let bounds = { x: 0, y: 0, width: 0, height: 0 }
      if (mergedRect && mergedRect.width > 0 && mergedRect.height > 0) {
        const subScene = toCompositorScene(
          {
            ...activeState,
            canvas: { ...activeState.canvas, width: mergedRect.width, height: mergedRect.height },
            layers: picked.map((l) => ({
              ...l,
              parent_id: null,
              visible: true,
              offset_x: l.offset_x - mergedRect!.x,
              offset_y: l.offset_y - mergedRect!.y,
            })),
          },
          activeManifests,
          session.snapshot().revisionEpoch,
          null,
        )
        const rgba = new Uint8Array(mergedRect.width * mergedRect.height * 4)
        for (let y = 0; y < mergedRect.height; y += 64) {
          const rows = Math.min(64, mergedRect.height - y)
          const band = await compositor.readbackCompositedBand(
            subScene,
            y,
            rows,
            mergedRect.width,
            mergedRect.height,
          )
          rgba.set(band, y * mergedRect.width * 4)
        }
        const tiles = sliceRgbaIntoTiles(rgba, mergedRect.width, mergedRect.height)
        if (tiles.length > 0) {
          bounds = { x: 0, y: 0, width: mergedRect.width, height: mergedRect.height }
          const up = await encodeAndUploadTiles({
            account,
            documentID,
            pool,
            compositor,
            session,
            bounds,
            tiles,
          })
          manifestID = up.manifestID
          offsetX = mergedRect.x
          offsetY = mergedRect.y
        }
      }
      const mergedLayer: ImageLayer = {
        id: newID,
        kind: 'pixel',
        name: `${topmost.name}（合并）`.slice(0, 200),
        parent_id: topmost.parent_id,
        order: topmost.order,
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
      setSelectedID(newID)
      setSelectedIDs([newID])
      await session.commitOps({
        label: '合并图层',
        ops: [{ op: 'merge_layers', ids: picked.map((l) => l.id), layer: mergedLayer }],
      })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '合并图层失败')
    } finally {
      setBusyAction(null)
    }
  }, [account, documentID, activeState, activeManifests, isReadOnly, selectedIDs])

  // Enter / commit / cancel Free Transform.
  const enterTransform = useCallback(() => {
    if (isReadOnly || !activeLayer || activeLayer.kind !== 'pixel' || activeLayer.locked_all || activeLayer.locked_position) {
      return
    }
    setCropDraft(null)
    setTool('transform')
    setTransformDraft(defaultTransformForLayer(activeLayer))
  }, [isReadOnly, activeLayer])

  const commitTransform = useCallback(async () => {
    const session = sessionRef.current
    const compositor = compositorRef.current
    const pool = poolRef.current
    if (!session || !compositor || !pool || !activeLayer || !transformDraft || isReadOnly) return
    if (!activeLayer.manifest_root_id) {
      setTransformDraft(null)
      setTool('move')
      return
    }
    const manifest = activeManifests.get(activeLayer.manifest_root_id)
    if (!manifest) return

    setBusyAction('正在按文档绝对像素中心重采样自由变换…')
    try {
      const compLayer: CompositorLayer = {
        id: activeLayer.id,
        kind: activeLayer.kind,
        parent_id: activeLayer.parent_id,
        order: activeLayer.order,
        visible: activeLayer.visible,
        blend_mode: activeLayer.blend_mode,
        opacity: activeLayer.opacity,
        fill_opacity: activeLayer.fill_opacity,
        offset_x: activeLayer.offset_x,
        offset_y: activeLayer.offset_y,
        pixel_bounds: activeLayer.pixel_bounds,
        manifest_root_id: activeLayer.manifest_root_id,
      }
      const res = await compositor.commitFreeTransform(compLayer, manifest, transformDraft)
      const up = await encodeAndUploadTiles({
        account,
        documentID,
        pool,
        compositor,
        session,
        bounds: res.bounds,
        tiles: res.tiles,
        saveOpfsDirty: true,
      })
      compositor.setTransformPreview(null)
      setTransformDraft(null)
      setTool('move')
      await session.commitOps({
        label: '自由变换',
        ops: [
          {
            op: 'set_layer_pixels',
            id: activeLayer.id,
            manifest_root_id: up.manifestID,
            pixel_bounds: res.bounds,
          },
        ],
        opfsOperationID: up.opfsOperationID,
        pixelFallback: {
          sourceLayerName: activeLayer.name,
          manifestRootID: up.manifestID,
          bounds: res.bounds,
          offsetX: activeLayer.offset_x,
          offsetY: activeLayer.offset_y,
        },
      })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '自由变换提交失败')
    } finally {
      setBusyAction(null)
    }
  }, [account, documentID, activeLayer, activeManifests, transformDraft, isReadOnly])

  const cancelTransform = useCallback(() => {
    compositorRef.current?.setTransformPreview(null)
    setTransformDraft(null)
    setTool('move')
  }, [])

  // Enter / commit / cancel Crop / Canvas Resize.
  const enterCrop = useCallback(() => {
    if (isReadOnly || !activeState) return
    compositorRef.current?.setTransformPreview(null)
    setTransformDraft(null)
    setTool('crop')
    setCropDraft({ x: 0, y: 0, width: activeState.canvas.width, height: activeState.canvas.height })
  }, [isReadOnly, activeState])

  const commitCrop = useCallback(async () => {
    const session = sessionRef.current
    const compositor = compositorRef.current
    const pool = poolRef.current
    if (!session || !activeState || !cropDraft || isReadOnly) return
    const nextW = Math.max(1, Math.min(20000, Math.round(cropDraft.width)))
    const nextH = Math.max(1, Math.min(20000, Math.round(cropDraft.height)))
    if (nextW * nextH > 10240 * 10240) {
      setActionError('画布总像素超过 10240×10240（104MP）上限')
      return
    }
    const cropX = Math.round(cropDraft.x)
    const cropY = Math.round(cropDraft.y)

    const ops: ImageOperation[] = [
      { op: 'resize_canvas', canvas: { ...activeState.canvas, width: nextW, height: nextH } },
    ]

    setBusyAction(deleteCroppedPixels ? '正在裁剪并清理画布外像素…' : '正在应用无损裁切…')
    try {
      if (!deleteCroppedPixels) {
        if (cropX !== 0 || cropY !== 0) {
          const unlocked: LayerPatch[] = []
          const lockedPosUnlock: LayerPatch[] = []
          const lockedPosShift: LayerPatch[] = []
          for (const l of activeState.layers) {
            if (l.kind !== 'pixel' || l.locked_all) continue
            if (l.locked_position) {
              lockedPosUnlock.push({ id: l.id, locked_position: false })
              lockedPosShift.push({
                id: l.id,
                offset_x: l.offset_x - cropX,
                offset_y: l.offset_y - cropY,
                locked_position: true,
              })
            } else {
              unlocked.push({
                id: l.id,
                offset_x: l.offset_x - cropX,
                offset_y: l.offset_y - cropY,
              })
            }
          }
          if (unlocked.length > 0) ops.push({ op: 'update_layers', layers: unlocked })
          if (lockedPosUnlock.length > 0) {
            ops.push({ op: 'update_layers', layers: lockedPosUnlock })
            ops.push({ op: 'update_layers', layers: lockedPosShift })
          }
        }
      } else if (compositor && pool) {
        for (const l of activeState.layers) {
          if (l.kind !== 'pixel' || l.locked_all || !l.manifest_root_id) continue
          const worldRect: IntRect = {
            x: l.offset_x + l.pixel_bounds.x,
            y: l.offset_y + l.pixel_bounds.y,
            width: l.pixel_bounds.width,
            height: l.pixel_bounds.height,
          }
          const clipped = intersectRect(worldRect, { x: cropX, y: cropY, width: nextW, height: nextH })
          if (!clipped) {
            ops.push({
              op: 'set_layer_pixels',
              id: l.id,
              manifest_root_id: '',
              pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
            })
            continue
          }
          const singleScene = toCompositorScene(
            {
              ...activeState,
              canvas: { ...activeState.canvas, width: clipped.width, height: clipped.height },
              layers: [
                {
                  ...l,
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
            activeManifests,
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
          const tiles = sliceRgbaIntoTiles(rgba, clipped.width, clipped.height)
          const bounds = { x: 0, y: 0, width: clipped.width, height: clipped.height }
          const up = await encodeAndUploadTiles({
            account,
            documentID,
            pool,
            compositor,
            session,
            bounds,
            tiles,
          })
          const newOffX = clipped.x - cropX
          const newOffY = clipped.y - cropY
          if (l.locked_position) {
            ops.push({ op: 'update_layers', layers: [{ id: l.id, locked_position: false }] })
            ops.push({
              op: 'update_layers',
              layers: [{ id: l.id, offset_x: newOffX, offset_y: newOffY, locked_position: true }],
            })
          } else {
            ops.push({ op: 'update_layers', layers: [{ id: l.id, offset_x: newOffX, offset_y: newOffY }] })
          }
          ops.push({
            op: 'set_layer_pixels',
            id: l.id,
            manifest_root_id: up.manifestID,
            pixel_bounds: bounds,
          })
        }
      }

      setCropDraft(null)
      setTool('move')
      await session.commitOps({
        label: deleteCroppedPixels ? '裁切画布（删除裁外像素）' : '裁切画布（保留裁外像素）',
        ops,
      })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '裁切提交失败')
    } finally {
      setBusyAction(null)
    }
  }, [account, documentID, activeState, activeManifests, cropDraft, deleteCroppedPixels, isReadOnly])

  const cancelCrop = useCallback(() => {
    setCropDraft(null)
    setTool('move')
  }, [])

  // Select tool helper.
  const selectTool = useCallback(
    (next: ImageToolID) => {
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
    [enterTransform, enterCrop, transformDraft, cropDraft],
  )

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
      if (!session || !compositor || !base || base.image.layers.length === 0) return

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
      setPreviewRevision(null)
      setPreviewState(null)
      setPreviewManifests(null)
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : '恢复历史版本失败')
    } finally {
      setRestoring(false)
    }
  }, [])

  // Keyboard shortcuts (strictly isolated from canvas & paused during selects/dialogs/inputs).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isEditableEventTarget(e.target) && !hasOpenDarkroomSelect()) {
        e.preventDefault()
        e.stopPropagation()
        setSpacePressed(true)
        return
      }
      if (
        hasOpenDarkroomSelect() ||
        newLayerOpen ||
        placeOpen ||
        exportOpen ||
        settingsOpen ||
        editingTitle ||
        isEditableEventTarget(e.target)
      ) {
        return
      }
      const action = resolveImageShortcut(e, {
        hasActiveModalMode: Boolean(transformDraft || cropDraft),
      })
      if (!action) return
      e.preventDefault()
      e.stopPropagation()

      switch (action) {
        case 'tool:move':
          selectTool('move')
          break
        case 'tool:transform':
          selectTool('transform')
          break
        case 'tool:crop':
          selectTool('crop')
          break
        case 'tool:hand':
          selectTool('hand')
          break
        case 'tool:zoom':
          selectTool('zoom')
          break
        case 'edit:undo':
          void sessionRef.current?.undo()
          break
        case 'edit:redo':
          void sessionRef.current?.redo()
          break
        case 'layer:new-dialog':
          if (!isReadOnly) setNewLayerOpen(true)
          break
        case 'view:fit':
          fitViewport()
          break
        case 'view:actual':
          setCamera((c) => ({ ...c, zoom: 1 }))
          break
        case 'view:zoom-in':
          setCamera((c) => ({ ...c, zoom: clampZoom(c.zoom * 1.25) }))
          break
        case 'view:zoom-out':
          setCamera((c) => ({ ...c, zoom: clampZoom(c.zoom / 1.25) }))
          break
        case 'doc:close':
          onClose()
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
    }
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
  }, [
    newLayerOpen,
    placeOpen,
    exportOpen,
    settingsOpen,
    editingTitle,
    transformDraft,
    cropDraft,
    isReadOnly,
    selectTool,
    fitViewport,
    onClose,
    commitTransform,
    commitCrop,
    cancelTransform,
    cancelCrop,
  ])

  // Coordinate conversions between viewport CSS pixels and document pixels.
  const docToScreen = useCallback(
    (docX: number, docY: number) => ({
      x: viewportSize.width / 2 + camera.panX + (docX - activeCanvas.width / 2) * camera.zoom,
      y: viewportSize.height / 2 + camera.panY + (docY - activeCanvas.height / 2) * camera.zoom,
    }),
    [viewportSize.width, viewportSize.height, camera, activeCanvas.width, activeCanvas.height],
  )

  const screenToDoc = useCallback(
    (localX: number, localY: number) => ({
      x: (localX - viewportSize.width / 2 - camera.panX) / camera.zoom + activeCanvas.width / 2,
      y: (localY - viewportSize.height / 2 - camera.panY) / camera.zoom + activeCanvas.height / 2,
    }),
    [viewportSize.width, viewportSize.height, camera, activeCanvas.width, activeCanvas.height],
  )

  // Viewport pointer interactions (Pan, Zoom, Move Layer, Free Transform, Crop).
  const onViewportPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!rect) return
    const localX = e.clientX - rect.left
    const localY = e.clientY - rect.top

    if (spacePressed || tool === 'hand' || e.button === 1) {
      e.currentTarget.setPointerCapture(e.pointerId)
      dragRef.current = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCamera: { ...camera },
      }
      return
    }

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

    if (tool === 'move' && !isReadOnly && activeLayer && activeLayer.kind === 'pixel' && !activeLayer.locked_all && !activeLayer.locked_position) {
      e.currentTarget.setPointerCapture(e.pointerId)
      dragRef.current = {
        kind: 'move',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCamera: { ...camera },
        startLayerID: activeLayer.id,
      }
      setMovePreview({ layerID: activeLayer.id, dx: 0, dy: 0 })
      return
    }

    if (tool === 'transform' && transformDraft && !isReadOnly) {
      e.currentTarget.setPointerCapture(e.pointerId)
      dragRef.current = {
        kind: 'transform-move',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCamera: { ...camera },
        startTransform: { ...transformDraft },
      }
    }
  }

  const onViewportPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = viewportRef.current?.getBoundingClientRect()
    if (rect) {
      const pt = screenToDoc(e.clientX - rect.left, e.clientY - rect.top)
      setPointerDoc({ x: Math.round(pt.x), y: Math.round(pt.y) })
    }
    const drag = dragRef.current
    if (!drag) return
    const dxScreen = e.clientX - drag.startClientX
    const dyScreen = e.clientY - drag.startClientY
    const dxDoc = Math.round(dxScreen / drag.startCamera.zoom)
    const dyDoc = Math.round(dyScreen / drag.startCamera.zoom)

    if (drag.kind === 'pan') {
      setCamera({
        ...drag.startCamera,
        panX: drag.startCamera.panX + dxScreen,
        panY: drag.startCamera.panY + dyScreen,
      })
    } else if (drag.kind === 'move' && drag.startLayerID) {
      setMovePreview({ layerID: drag.startLayerID, dx: dxDoc, dy: dyDoc })
    } else if (drag.kind === 'transform-move' && drag.startTransform) {
      setTransformDraft({
        ...drag.startTransform,
        tx: drag.startTransform.tx + dxDoc,
        ty: drag.startTransform.ty + dyDoc,
      })
    } else if (drag.kind === 'transform-scale' && drag.startTransform) {
      const delta = (dxDoc + dyDoc) / 400
      const nextScale = Math.max(0.05, Math.min(20, drag.startTransform.scaleX + delta))
      setTransformDraft({
        ...drag.startTransform,
        scaleX: Number(nextScale.toFixed(3)),
        scaleY: Number(nextScale.toFixed(3)),
      })
    } else if (drag.kind === 'transform-rotate' && drag.startTransform) {
      setTransformDraft({
        ...drag.startTransform,
        rotationRad: drag.startTransform.rotationRad + (dxScreen * Math.PI) / 180,
      })
    } else if (drag.kind === 'crop-move' && drag.startCrop) {
      setCropDraft({
        ...drag.startCrop,
        x: drag.startCrop.x + dxDoc,
        y: drag.startCrop.y + dyDoc,
      })
    } else if (drag.kind === 'crop-handle' && drag.startCrop) {
      const c = drag.startCrop
      if (drag.handle === 'se') {
        setCropDraft({
          ...c,
          width: Math.max(1, c.width + dxDoc),
          height: Math.max(1, c.height + dyDoc),
        })
      } else if (drag.handle === 'nw') {
        const nextW = Math.max(1, c.width - dxDoc)
        const nextH = Math.max(1, c.height - dyDoc)
        setCropDraft({
          x: c.x + (c.width - nextW),
          y: c.y + (c.height - nextH),
          width: nextW,
          height: nextH,
        })
      }
    }
  }

  const onViewportPointerUp = () => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    if (drag.kind === 'move' && drag.startLayerID && movePreview) {
      const layer = activeLayers.find((l) => l.id === drag.startLayerID)
      const dx = movePreview.dx
      const dy = movePreview.dy
      setMovePreview(null)
      if (layer && (dx !== 0 || dy !== 0)) {
        handleUpdateLayer(layer.id, {
          offset_x: layer.offset_x + dx,
          offset_y: layer.offset_y + dy,
        })
      }
    }
  }

  // Non-passive wheel handler for smooth trackpad pan + pinch/Cmd+wheel zoom.
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect()
        const localX = e.clientX - rect.left
        const localY = e.clientY - rect.top
        setCamera((prev) => {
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
        setCamera((prev) => ({
          ...prev,
          panX: prev.panX - e.deltaX,
          panY: prev.panY - e.deltaY,
        }))
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [activeCanvas.width, activeCanvas.height])

  // Expose deterministic E2E debug handle while mounted.
  useEffect(() => {
    const handle: ImageEditorDebugHandle = {
      getTelemetry: () => compositorRef.current?.getTelemetry() ?? null,
      getLayout: () => layout,
      getGpuMode: () => gpuMode,
      getDeviceLost: () => Boolean(deviceLostInfo),
      getSessionRevision: () => sessionRef.current?.snapshot().base?.revision ?? null,
      setCamera: (next) => setCamera(next),
      setPreference: (mode) => {
        setPerfPreference(mode)
        writePerformanceMode(window.localStorage, mode)
        gpuRef.current?.setPreference(mode)
      },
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
        const scene =
          syntheticSceneRef.current ??
          (activeState
            ? toCompositorScene(
                activeState,
                activeManifests,
                sessionRef.current?.snapshot().revisionEpoch ?? 1,
                null,
              )
            : null)
        if (!scene) throw new Error('No active scene')
        return runStripedExport(compositor, { ...options, scene })
      },
      loadSyntheticScene: async ({ canvasWidth, canvasHeight, layerCount, tileEdge = 512 }) => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        const t0 = performance.now()
        const manifests = new Map<string, CompositorManifest>()
        const layers: CompositorLayer[] = []
        const tilesX = Math.ceil(canvasWidth / tileEdge)
        const tilesY = Math.ceil(canvasHeight / tileEdge)
        const blendCycle = ['normal', 'multiply', 'screen', 'overlay', 'soft_light']

        for (let l = 0; l < layerCount; l++) {
          const tileID = `syn_tile_${l}_${canvasWidth}x${canvasHeight}`
          const px = new Uint8Array(tileEdge * tileEdge * 4)
          for (let y = 0; y < tileEdge; y++) {
            for (let x = 0; x < tileEdge; x++) {
              const idx = (y * tileEdge + x) * 4
              px[idx] = (x + l * 29) & 255
              px[idx + 1] = (y + l * 47) & 255
              px[idx + 2] = ((x ^ y) + l * 19) & 255
              px[idx + 3] = l === 0 ? 255 : 180
            }
          }
          compositor.putLocalTilePixels(tileID, px, tileEdge, tileEdge, 'rgba8')
          const slots: { tx: number; ty: number; tile_id: string }[] = []
          for (let ty = 0; ty < tilesY; ty++) {
            for (let tx = 0; tx < tilesX; tx++) {
              slots.push({ tx, ty, tile_id: tileID })
            }
          }
          const rootID = `m2_${String(l).padStart(64, '0')}`
          manifests.set(rootID, {
            tile_edge: tileEdge,
            pixel_format: 'rgba8',
            bounds: { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
            tiles: slots,
          })
          layers.push({
            id: `lyr_${String(l).padStart(21, 'a')}`,
            kind: 'pixel',
            parent_id: null,
            order: (l + 1) * 100,
            visible: true,
            blend_mode: blendCycle[l % blendCycle.length]!,
            opacity: l === 0 ? 1 : 0.72,
            fill_opacity: 1,
            offset_x: 0,
            offset_y: 0,
            pixel_bounds: { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
            manifest_root_id: rootID,
          })
        }

        const scene: CompositorScene = {
          revisionEpoch: 900 + layerCount,
          canvasWidth,
          canvasHeight,
          layers,
          manifests,
        }
        syntheticSceneRef.current = scene
        compositor.setScene(scene)
        compositor.setCamera({ zoom: 0.25, panX: 0, panY: 0 })
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const tel = compositor.getTelemetry()
        return {
          loadMs: performance.now() - t0,
          residentTiles: tel.residentTiles,
          poolBytes: tel.poolBytes,
        }
      },
      benchmarkPanZoom: async (steps = 40) => {
        const compositor = compositorRef.current
        if (!compositor) throw new Error('Compositor not ready')
        // Warm mip pyramid levels (25%, 50%, 60%->mip0) before steady-state pan/zoom sweep.
        for (const z of [0.25, 0.5, 0.6]) {
          compositor.setCamera({ zoom: z, panX: 0, panY: 0 })
          await new Promise<void>((r) => requestAnimationFrame(() => r()))
        }
        compositor.resetFrameStats()
        const samples: number[] = []
        for (let i = 0; i < steps; i++) {
          const t = i / Math.max(1, steps - 1)
          const zoom = 0.25 + t * 1.75 // 25% .. 200%
          const panX = Math.sin(t * Math.PI * 2) * 160
          const panY = Math.cos(t * Math.PI * 2) * 110
          const s0 = performance.now()
          compositor.setCamera({ zoom, panX, panY })
          await new Promise<void>((r) => requestAnimationFrame(() => r()))
          samples.push(performance.now() - s0)
        }
        const sorted = [...samples].sort((a, b) => a - b)
        const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
        const avgMs = samples.reduce((a, b) => a + b, 0) / Math.max(1, samples.length)
        const steady = samples.slice(3)
        const sortedSteady = [...steady].sort((a, b) => a - b)
        const steadyP95Ms = sortedSteady[Math.min(sortedSteady.length - 1, Math.floor(sortedSteady.length * 0.95))] ?? p95Ms
        const steadyAvg = steady.reduce((a, b) => a + b, 0) / Math.max(1, steady.length)
        return {
          frames: samples.length,
          p95Ms,
          avgFps: avgMs > 0 ? 1000 / avgMs : 60,
          steadyP95Ms,
          steadyFps: steadyAvg > 0 ? 1000 / steadyAvg : 60,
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
        // Compare same GPU resample when assembled from a single 768px tile vs 512px tiled manifest!
        const singleID = 'xform_src_single'
        compositor.putLocalTilePixels(singleID, full, W, H, 'rgba8')
        const singleManifest: CompositorManifest = {
          tile_edge: 1024,
          pixel_format: 'rgba8',
          bounds: { x: 0, y: 0, width: W, height: H },
          tiles: [{ tx: 0, ty: 0, tile_id: singleID }],
        }
        const ref = await compositor.commitFreeTransform(layer, singleManifest, transform)
        // Reassemble both into flat buffers and diff every channel.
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
        // Render at mip 2 (zoom 0.25) first to populate mip cache.
        compositor.setScene(s1)
        compositor.setCamera({ zoom: 0.25, panX: 0, panY: 0 })
        await new Promise((r) => requestAnimationFrame(r))
        // Mutate layer offset + pixels and invalidate Old∪New across all mips.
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
        return { maxAbsDiff }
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
      seedOpfsDirtyForReload: async () => {
        const pool = poolRef.current
        const session = sessionRef.current
        if (!pool || !session) throw new Error('Editor not ready')
        const px = new Uint8Array(64 * 64 * 4).fill(180)
        const enc = await pool.encodeTile(px, 64, 64, 'rgba8')
        const opID = crypto.randomUUID()
        // Use a stable reload verification tab key via direct OPFS write so reload can inspect it.
        await pool.putOpfsDirty(
          {
            accountID: account,
            documentID,
            tabSessionID: 'reload-verify-tab',
            operationID: opID,
            tileKey: '0,0',
          },
          enc.wire,
        )
        return { opID, tileBytes: enc.wire.byteLength }
      },
      listOpfsDirtyAfterReload: async () => {
        const pool = poolRef.current
        if (!pool) throw new Error('Pool not ready')
        const entries = await pool.listOpfsDirty(account, documentID, 'reload-verify-tab')
        for (const e of entries) {
          await pool.deleteOpfsOperation(account, documentID, 'reload-verify-tab', e.operationID).catch(() => {})
        }
        return { count: entries.length }
      },
      forceWebGpuUnavailable: (reason = '模拟无 WebGPU 环境：已切换 WebGL2 只读预览') => {
        syntheticSceneRef.current = null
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
  }, [account, documentID, layout, gpuMode, deviceLostInfo, activeState, activeManifests, activeCanvas.width, activeCanvas.height])

  // Overlay geometry for canvas hairline, Free Transform box, and Crop box.
  const canvasTopLeft = docToScreen(0, 0)
  const canvasScreenW = activeCanvas.width * camera.zoom
  const canvasScreenH = activeCanvas.height * camera.zoom

  const transformBox = useMemo(() => {
    if (tool !== 'transform' || !transformDraft || !activeLayer) return null
    const srcWorld: IntRect = {
      x: activeLayer.offset_x + activeLayer.pixel_bounds.x,
      y: activeLayer.offset_y + activeLayer.pixel_bounds.y,
      width: Math.max(1, activeLayer.pixel_bounds.width),
      height: Math.max(1, activeLayer.pixel_bounds.height),
    }
    const r = transformedBoundingRect(srcWorld, transformDraft)
    const tl = docToScreen(r.x, r.y)
    return {
      left: tl.x,
      top: tl.y,
      width: r.width * camera.zoom,
      height: r.height * camera.zoom,
    }
  }, [tool, transformDraft, activeLayer, docToScreen, camera.zoom])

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
  const exportDisabled =
    activeLayers.length === 0 ||
    isTrashed ||
    saveStatus.kind === 'loading' ||
    gpuMode !== 'webgpu' ||
    Boolean(deviceLostInfo) ||
    previewRevision !== null

  const zoomPercent = Math.round(camera.zoom * 100)
  const cursorKind =
    dragRef.current?.kind === 'pan'
      ? 'grabbing'
      : spacePressed || tool === 'hand'
        ? 'grab'
        : tool === 'move'
          ? 'move'
          : tool === 'zoom'
            ? 'zoom-in'
            : tool === 'crop'
              ? 'crosshair'
              : 'default'

  return (
    <section
      ref={rootRef}
      className="cc-image-editor"
      aria-label="分层图像编辑器"
      tabIndex={-1}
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
              saveStatus.kind === 'saving'
                ? 'is-saving'
                : saveStatus.kind === 'error'
                  ? 'is-error'
                  : saveStatus.kind === 'idle'
                    ? 'is-ok'
                    : ''
            }`}
            role="status"
          >
            {saveStatus.kind === 'loading'
              ? '加载中…'
              : saveStatus.kind === 'saving'
                ? `保存中（${saveStatus.pending}）`
                : saveStatus.kind === 'error'
                  ? '同步异常'
                  : saveStatus.kind === 'trashed'
                    ? '回收站只读'
                    : `已保存 · v${saveStatus.revision}`}
          </span>

          <span className="cc-image-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn is-icon"
            aria-label="撤销本人操作"
            title="撤销本人操作（⌘Z）"
            disabled={!sessionSnap?.canUndo || isReadOnly}
            onClick={() => void sessionRef.current?.undo()}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="btn is-icon"
            aria-label="重做"
            title="重做（⇧⌘Z）"
            disabled={!sessionSnap?.canRedo || isReadOnly}
            onClick={() => void sessionRef.current?.redo()}
          >
            <Redo2 size={14} />
          </button>
        </div>

        {layout.tier !== 'narrow' && !layout.dockAutoCollapsed && (
          <div className="cc-image-topbar-center">
            <button
              type="button"
              className="cc-image-meta-btn"
              title="点击适应视口（⌘0 / Shift+1）"
              onClick={() => fitViewport()}
            >
              {activeCanvas.width} × {activeCanvas.height} · {zoomPercent}%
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
      <div className="cc-image-optionsbar" role="toolbar" aria-label="工具选项栏">
        <span className="cc-image-tool-chip">
          {I1_TOOLS.find((t) => t.id === tool)?.label ?? '移动图层'}
        </span>

        {tool === 'move' && (
          <>
            {activeLayer && activeLayer.kind === 'pixel' ? (
              <>
                <span className="cc-image-opt-field">
                  X
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    aria-label="偏移 X"
                    disabled={isReadOnly || activeLayer.locked_all || activeLayer.locked_position}
                    value={activeLayer.offset_x + (movePreview?.layerID === activeLayer.id ? movePreview.dx : 0)}
                    onChange={(e) =>
                      handleUpdateLayer(activeLayer.id, { offset_x: Math.round(Number(e.target.value) || 0) })
                    }
                  />
                </span>
                <span className="cc-image-opt-field">
                  Y
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    aria-label="偏移 Y"
                    disabled={isReadOnly || activeLayer.locked_all || activeLayer.locked_position}
                    value={activeLayer.offset_y + (movePreview?.layerID === activeLayer.id ? movePreview.dy : 0)}
                    onChange={(e) =>
                      handleUpdateLayer(activeLayer.id, { offset_y: Math.round(Number(e.target.value) || 0) })
                    }
                  />
                </span>
              </>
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
            <span className="cc-image-opt-field">
              缩放 %
              <input
                type="number"
                className="cc-image-input is-num"
                aria-label="缩放百分比"
                min={5}
                max={2000}
                value={Math.round(transformDraft.scaleX * 100)}
                onChange={(e) => {
                  const s = Math.max(0.05, Math.min(20, (Number(e.target.value) || 100) / 100))
                  setTransformDraft({ ...transformDraft, scaleX: s, scaleY: s })
                }}
              />
            </span>
            <span className="cc-image-opt-field">
              旋转 °
              <input
                type="number"
                className="cc-image-input is-num"
                aria-label="旋转角度"
                value={Math.round((transformDraft.rotationRad * 180) / Math.PI)}
                onChange={(e) =>
                  setTransformDraft({
                    ...transformDraft,
                    rotationRad: ((Number(e.target.value) || 0) * Math.PI) / 180,
                  })
                }
              />
            </span>
            <span className="cc-image-opt-grow" />
            <button type="button" className="btn is-compact" onClick={cancelTransform}>
              <X size={13} /> 取消 (Esc)
            </button>
            <button type="button" className="btn btn-primary is-compact" onClick={() => void commitTransform()}>
              <Check size={13} /> 确认变换 (Enter)
            </button>
          </>
        )}

        {tool === 'crop' && cropDraft && (
          <>
            <span className="cc-image-opt-field">
              宽
              <input
                type="number"
                className="cc-image-input is-num"
                aria-label="裁切宽度"
                min={1}
                max={20000}
                value={cropDraft.width}
                onChange={(e) =>
                  setCropDraft({ ...cropDraft, width: Math.max(1, Math.round(Number(e.target.value) || 1)) })
                }
              />
            </span>
            <span className="cc-image-opt-field">
              高
              <input
                type="number"
                className="cc-image-input is-num"
                aria-label="裁切高度"
                min={1}
                max={20000}
                value={cropDraft.height}
                onChange={(e) =>
                  setCropDraft({ ...cropDraft, height: Math.max(1, Math.round(Number(e.target.value) || 1)) })
                }
              />
            </span>
            <label className="cc-image-check">
              <input
                type="checkbox"
                checked={deleteCroppedPixels}
                onChange={(e) => setDeleteCroppedPixels(e.target.checked)}
              />
              <span>删除裁剪的像素</span>
            </label>
            <span className="cc-image-opt-grow" />
            <button type="button" className="btn is-compact" onClick={cancelCrop}>
              <X size={13} /> 取消 (Esc)
            </button>
            <button type="button" className="btn btn-primary is-compact" onClick={() => void commitCrop()}>
              <Check size={13} /> 应用裁切 (Enter)
            </button>
          </>
        )}

        {(tool === 'hand' || tool === 'zoom') && (
          <>
            <button type="button" className="btn is-compact" onClick={() => fitViewport()}>
              适应视口 (⌘0)
            </button>
            <button
              type="button"
              className="btn is-compact"
              onClick={() => setCamera((c) => ({ ...c, zoom: 1 }))}
            >
              100% (⌘1)
            </button>
            <button
              type="button"
              className="btn is-compact"
              onClick={() => setCamera((c) => ({ ...c, zoom: clampZoom(c.zoom * 1.25) }))}
            >
              放大 (+)
            </button>
            <button
              type="button"
              className="btn is-compact"
              onClick={() => setCamera((c) => ({ ...c, zoom: clampZoom(c.zoom / 1.25) }))}
            >
              缩小 (-)
            </button>
            <span className="cc-image-hint">滚轮平移 · ⌘+滚轮以光标为中心缩放 · 按住空格临时抓手</span>
          </>
        )}
      </div>

      {/* ── 主工作区 ────────────────────────────────────────────────────── */}
      <div className="cc-image-body">
        {/* 左侧工具轨（仅含 I1 真实工具；<1200px 仍保留 36px） */}
        {layout.toolRailWidth > 0 && (
          <nav
            className="cc-image-toolrail"
            aria-label="图像编辑工具轨"
            style={{ width: layout.toolRailWidth }}
          >
            {I1_TOOLS.map((t) => {
              const Icon = t.icon
              const active = tool === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`cc-image-tool-btn ${active ? 'is-active' : ''}`}
                  aria-label={t.label}
                  aria-pressed={active}
                  title={`${t.label}（${t.shortcut}）`}
                  onClick={() => selectTool(t.id)}
                >
                  <Icon size={16} />
                </button>
              )
            })}
          </nav>
        )}

        {/* 中央视口区 */}
        <div className="cc-image-stage">
          {deviceLostInfo && (
            <div className="cc-image-banner is-danger" role="alert">
              <div className="cc-image-banner-text">
                <AlertTriangle size={15} />
                <span>
                  WebGPU 渲染设备已重置（已自动降档至 {deviceLostInfo.nextTier}，未提交脏分块已由本地 OPFS 保留）：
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
                  disabled={restoring || isTrashed}
                  onClick={() => void handleRestoreRevision(previewRevision)}
                >
                  恢复到此版本
                </button>
              </div>
            </div>
          )}

          {sessionSnap?.firstImportState === 'importing' && (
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

          {(actionError || sessionSnap?.notice) && (
            <div className="cc-image-banner" role="status">
              <span>{actionError ?? sessionSnap?.notice}</span>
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

          {busyAction && (
            <div className="cc-image-banner" role="status">
              <span>{busyAction}</span>
            </div>
          )}

          <div
            ref={viewportRef}
            className="cc-image-viewport"
            data-cursor={cursorKind}
            onPointerDown={onViewportPointerDown}
            onPointerMove={onViewportPointerMove}
            onPointerUp={onViewportPointerUp}
            onPointerCancel={onViewportPointerUp}
          >
            <canvas
              key={gpuMode === 'unavailable' ? 'webgl2' : 'webgpu'}
              ref={canvasRef}
              className="cc-image-canvas"
            />

            {/* 画布外框与变换/裁切交互蒙层 */}
            {activeState && saveStatus.kind !== 'loading' && (
              <div className="cc-image-overlay-layer">
                <div
                  className="cc-image-canvas-frame"
                  style={{
                    left: canvasTopLeft.x,
                    top: canvasTopLeft.y,
                    width: canvasScreenW,
                    height: canvasScreenH,
                  }}
                />
                {transformBox && transformDraft && (
                  <div
                    className="cc-image-transform-box"
                    style={{
                      left: transformBox.left,
                      top: transformBox.top,
                      width: transformBox.width,
                      height: transformBox.height,
                    }}
                  >
                    <button
                      type="button"
                      className="cc-image-handle"
                      aria-label="缩放控制点"
                      style={{ left: '100%', top: '100%' }}
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        viewportRef.current?.setPointerCapture(e.pointerId)
                        dragRef.current = {
                          kind: 'transform-scale',
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          startCamera: { ...camera },
                          startTransform: { ...transformDraft },
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="cc-image-handle is-rotate"
                      aria-label="旋转控制点"
                      style={{ left: '50%', top: -18 }}
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        viewportRef.current?.setPointerCapture(e.pointerId)
                        dragRef.current = {
                          kind: 'transform-rotate',
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          startCamera: { ...camera },
                          startTransform: { ...transformDraft },
                        }
                      }}
                    />
                  </div>
                )}
                {cropBox && cropDraft && (
                  <div
                    className="cc-image-crop-box"
                    style={{
                      left: cropBox.left,
                      top: cropBox.top,
                      width: cropBox.width,
                      height: cropBox.height,
                    }}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      viewportRef.current?.setPointerCapture(e.pointerId)
                      dragRef.current = {
                        kind: 'crop-move',
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        startCamera: { ...camera },
                        startCrop: { ...cropDraft },
                      }
                    }}
                  >
                    <div className="cc-image-crop-grid" />
                    <button
                      type="button"
                      className="cc-image-handle"
                      aria-label="左上裁切手柄"
                      style={{ left: 0, top: 0 }}
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        viewportRef.current?.setPointerCapture(e.pointerId)
                        dragRef.current = {
                          kind: 'crop-handle',
                          handle: 'nw',
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          startCamera: { ...camera },
                          startCrop: { ...cropDraft },
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="cc-image-handle"
                      aria-label="右下裁切手柄"
                      style={{ left: '100%', top: '100%' }}
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        viewportRef.current?.setPointerCapture(e.pointerId)
                        dragRef.current = {
                          kind: 'crop-handle',
                          handle: 'se',
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          startCamera: { ...camera },
                          startCrop: { ...cropDraft },
                        }
                      }}
                    />
                  </div>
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

            {/* State A：空文档 0 图层引导态（仅含 I1 真实入口：置入图片 + 新建空白图层） */}
            {saveStatus.kind !== 'loading' &&
              gpuMode === 'webgpu' &&
              activeLayers.length === 0 &&
              sessionSnap?.firstImportState !== 'importing' && (
                <div className="cc-image-center-card">
                  <div className="cc-image-empty-card" role="region" aria-label="空白图像文档引导">
                    <h3>空白图像文档</h3>
                    <p>
                      当前画布为 {activeCanvas.width} × {activeCanvas.height} px（8 位 sRGB），尚无图层。
                      置入图片或新建空白图层后即可开始分层合成与导出。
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

          {/* 28px 视口底部状态条 */}
          <footer className="cc-image-vp-bar">
            <div className="cc-image-vp-bar-group">
              <DarkroomSelect
                ariaLabel="视图缩放比例"
                size="sm"
                className="cc-image-zoom-select"
                value={ZOOM_PRESET_OPTIONS.some((o) => o.value === String(camera.zoom)) ? String(camera.zoom) : 'custom'}
                placeholder={`${zoomPercent}%`}
                options={ZOOM_PRESET_OPTIONS}
                onChange={(val) => {
                  if (val === 'fit') fitViewport()
                  else setCamera((c) => ({ ...c, zoom: clampZoom(Number(val) || 1) }))
                }}
              />
              <span>
                {pointerDoc ? `X ${pointerDoc.x}  Y ${pointerDoc.y}` : 'X —  Y —'}
              </span>
            </div>
            <div className="cc-image-vp-bar-group">
              <span>
                {activeCanvas.width} × {activeCanvas.height} · 8 位 sRGB
              </span>
              {telemetry && gpuMode === 'webgpu' && (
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

        {/* 右侧属性 + 图层坞 */}
        {layout.dockWidth > 0 && (
          <LayerDock
            width={layout.dockWidth}
            propsRatio={propsRatio}
            canvas={activeCanvas}
            layers={activeLayers}
            selectedID={selectedID}
            selectedIDs={selectedIDs}
            tool={tool}
            transformDraft={transformDraft}
            cropDraft={cropDraft}
            deleteCroppedPixels={deleteCroppedPixels}
            readOnly={isReadOnly}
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
            onSelectLayer={(id, multi) => {
              setSelectedID(id)
              setSelectedIDs((prev) => {
                if (!multi) return [id]
                return prev.includes(id)
                  ? prev.length > 1
                    ? prev.filter((x) => x !== id)
                    : prev
                  : [...prev, id]
              })
            }}
            onUpdateLayer={handleUpdateLayer}
            onQuickAddLayer={handleQuickAddLayer}
            onOpenNewLayerDialog={() => setNewLayerOpen(true)}
            onAddGroup={handleAddGroup}
            onOpenPlaceImage={() => setPlaceOpen(true)}
            onDuplicateLayer={handleDuplicateLayer}
            onMergeSelected={() => void handleMergeSelected()}
            onRemoveLayer={handleRemoveLayer}
            onReorderLayer={handleReorderLayer}
            onChangeTransform={(next) => setTransformDraft(next)}
            onCommitTransform={() => void commitTransform()}
            onCancelTransform={cancelTransform}
            onChangeCrop={(next) => setCropDraft(next)}
            onToggleDeleteCropped={setDeleteCroppedPixels}
            onCommitCrop={() => void commitCrop()}
            onCancelCrop={cancelCrop}
          />
        )}
      </div>

      {/* 弹窗集合 */}
      {newLayerOpen && (
        <NewLayerDialog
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

      {settingsOpen && (
        <PerformanceSettingsDialog
          preference={perfPreference}
          budget={budget}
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
