import { useTheme } from '../../theme/ThemeProvider'
import { ThemeGlyph } from '../../theme/ThemeGlyph'
import AgentConnectionBadge from './AgentConnectionBadge.tsx'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  LayoutGrid,
  Library,
  ListTree,
  PencilLine,
  Plus,
  ChevronDown,
  MousePointer2,
  Hand,
  CircleHelp,
} from 'lucide-react'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { ReactFlowProvider } from '@xyflow/react'
import ConfirmDialog from '../../components/ConfirmDialog'
import { useOnline } from './useOnline.ts'
import { useJournal } from './useJournal.ts'
import { errorMessage, isWithdrawn } from './queue.ts'
import type { Draft } from './journal.ts'

import * as api from './api.ts'
import { acceptsCharacterReference, assetActions, assemblyPlacementNotice, hasAssemblyAsset, hasPoseAsset, isCanvasAsset, layeredAssetSource, posePlacementNotice } from './assetPlacement.ts'
import CharacterDialog from '../assets/CharacterDialog.tsx'
import { useCanvasSnapshot } from './useCanvasSnapshot.ts'
import {
  useAgentCatalog,
  useAgentRuns,
  type AgentQuickIntent,
} from './agentRuns.ts'
import { notifyCanvasInvalidate } from './canvasEvents.ts'
import { isActiveRun } from './agentState.ts'
import { useSceneHost, type SceneJobLauncher } from '../../creative-scene/host/launcher.ts'
import { useNodeContent } from './useNodeContent.ts'
import { matchesCanvas } from './snapshot.ts'
import {
  previewAliases,
  resolvePreviewID,
  remapActions,
} from './structuralPreview.ts'
import {
  defaultNodeSize,
  defaultNodeWidth,
  historyOf,
  isLayoutOnlyIntent,
  projectCanvas,
  unabsorbedRevision,
  type Intent,
} from './outbox.ts'
import {
  jobCanvasID,
  jobOrigin,
  saveStatus,
  saveStatusText,
} from './saveStatus.ts'
import {
  revisionFromResult,
  type CanvasRefreshOptions,
  type CanvasRefreshResult,
} from './snapshotRefresh.ts'
import { graphReadSet } from './graph.ts'
import type {
  EditOutcome,
  ImageEditApplyResult,
} from './imageEditModel.ts'
import DocumentView from './DocumentView.tsx'
import SaveModelDialog from './SaveModelDialog.tsx'
import type { SaveRequest } from '../../creative-scene/saveModel.ts'
import type { ImageEditorProps } from '../../creative-image/ImageEditor.tsx'

type SceneEditorProps = {
  ShotAction?: React.ComponentType<import('../../creative-scene/SceneEditor.tsx').ShotActionProps>
  ModelPicker?: React.ComponentType<import('../../creative-scene/SceneEditor.tsx').ModelPickerProps>
  initialMarkerID?: string
  returnLabel?: string
  documentID: string
  onClose: () => void
  host?: SceneJobLauncher
  canvasID?: string
  sceneNodeID?: string
  onSaveModel?: (request: SaveRequest) => void
  onPlaceScreenshot?: (file: File) => void
  onExported?: (nodeIDs: readonly string[]) => void
  onFocusExportedNodes?: (nodeIDs: readonly string[]) => void
  libraryTick?: number
  agentOpen?: boolean
  onToggleAgent?: (next?: boolean) => void
  onAgentParkedChange?: (parked: boolean) => void
  agentState?: 'run' | 'wait'
  hostHolding?: string | null
}
// three 和 R3F 只在打开场景时加载（AC-10）；加载失败给出关闭入口，不让画布卡住。
const SceneEditor = lazy(() =>
  import('../../creative-scene/SceneEditor.tsx').catch(() => ({
    default: function SceneEditorUnavailable({ onClose }: SceneEditorProps) {
      return (
        <section className="cc-maximized-document cc-surface" aria-label="3D 场景">
          <div className="cc-document-body" role="alert">
            <p>3D 编辑器加载失败，请检查网络后刷新页面</p>
            <button className="btn" onClick={onClose}>
              回到画布
            </button>
          </div>
        </section>
      )
    },
  })),
)
// 2D 分层图像引擎、Worker 与 WASM 仅在打开图像文档时按需加载，空闲画布 0 字节开销。
const LayeredImageEditor = lazy(() =>
  import('../../creative-image/ImageEditor.tsx').catch(() => ({
    default: function LayeredImageEditorUnavailable({ onClose }: ImageEditorProps) {
      return (
        <section className="cc-maximized-document cc-surface" aria-label="分层图像编辑器">
          <div className="cc-document-body" role="alert">
            <p>图像编辑器加载失败，请检查网络后刷新页面</p>
            <button className="btn" onClick={onClose}>
              回到画布
            </button>
          </div>
        </section>
      )
    },
  })),
)
import CanvasView from './CanvasView.tsx'
import NodeGenerationPanel from './NodeGenerationPanel.tsx'
import ContentForm from './ContentForm.tsx'
import StudioDialog from './StudioDialog.tsx'
import { contentText, payload } from './content.ts'
import '@xyflow/react/dist/style.css'
import './workspace.css'
import LibraryDrawer, {
  type LibraryTask,
  type PanelTab,
} from './LibraryDrawer.tsx'
import NodeOutline from './NodeOutline.tsx'
import { narrowLayout } from './viewport.ts'
import { CanvasCards, useDocumentExtension, type DocumentEntry } from './documentExtension.ts'
import AgentPanel from './AgentPanel.tsx'
import { imageComposer } from './imageComposer.ts'
import { emptyCatalog, groupOptions } from './libraryState.ts'
import Picker from './Picker.tsx'
import { useUploads, type UploadItem } from './uploads.ts'
import UploadTray from './UploadTray.tsx'
import MediaPreview from './MediaPreview.tsx'
import CharacterNodeViewer from './CharacterNodeViewer.tsx'
import { characterOf } from '../assets/character.ts'
import { ViewerImageCache } from '../viewer/imageCache.ts'
import { getAuthSnapshot, subscribeAuth } from '../../auth/session.ts'
import {
  effectiveNodePrompt,
  pendingNodeRatios,
  evaluatePromptDraft,
  promptFromNode,
  supportsPromptPanel,
  type Prompt,
} from './generation.ts'
import {
  connectedReferences,
  mentionToken,
  promptReferences,
} from './promptReferences.ts'
import { downloadMedia } from './MediaView.tsx'
import {
  isMediaKind,
  classifyFile,
  mediaFileAccept,
  type MediaKind,
} from './media.ts'
import { fileTitle, importPlan, importSlot } from './fileImport.ts'
import { localMedia, readMediaSize } from './localMedia.ts'
import {
  catalogRejections,
  useGenerationCatalog,
  keepGenerationCatalogFresh,
  refreshGenerationCatalog,
} from './generationCatalog.ts'

// 与后端新建节点的默认尺寸一致。
const NODE_WIDTH = defaultNodeWidth

function CanvasRoot({ covered, children }: { covered: boolean; children: ReactNode }) {
  return (
    <ReactFlowProvider>
      <CanvasCards.Provider value={covered ? 'covered' : 'shown'}>{children}</CanvasCards.Provider>
    </ReactFlowProvider>
  )
}

export default function WorkspacePage() {
  const auth = useSyncExternalStore(subscribeAuth, getAuthSnapshot)
  const account = api.currentAccount()
  return account ? (
    <Workspace key={`${account}:${auth.sessionEpoch}`} account={account} />
  ) : (
    <main>请先登录</main>
  )
}
function Workspace({ account }: { account: string }) {
  const {theme, toggleTheme} = useTheme()
  const { queue, error: storageError, lockConflict } = useJournal(account)
  const online = useOnline()
  // 模型目录与画布无关：进工作区就预取，切换画布不重读。
  useEffect(() => keepGenerationCatalogFresh(), [])
  // 生成被服务端明确拒绝可能是目录过期（模型撤下、配置版本变化）：
  // 每个被拒操作只刷新一次目录，不改原请求，也不重新提交。
  const rejected = queue?.value.job
  const staleCatalog =
    rejected?.state === 'rejected' &&
    /^\/canvases\/[^/]+\/executions$/.test(rejected.path) &&
    !!rejected.code &&
    catalogRejections.includes(rejected.code)
      ? rejected.operation
      : ''
  useEffect(() => {
    if (staleCatalog) refreshGenerationCatalog()
  }, [staleCatalog])
  const [libraryWidth, setLibraryWidth] = useState(344)
  // v6：资产库默认收起，从工具轨打开。左侧面板有「画布」（节点树）与「资产」两个标签。
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [panelTab, setPanelTab] = useState<PanelTab>('assets')
  const [projectMenu, setProjectMenu] = useState(false)
  const extension = useDocumentExtension()
  const [canvasMarker, setCanvasMarker] = useState<string>()
  const [returnTo, setReturnTo] = useState<{ entry: DocumentEntry; marker?: string } | null>(null)
  const [maximized, setMaximized] = useState<{
    id: string
    typeKey: string
    libraryOpen: boolean
    /** The node it was opened from: a scene's exports go beside it. */
    nodeID: string
  } | null>(null)
  const [editing, setEditing] = useState(false)
  const [addRequest, setAddRequest] = useState<{
    seq: number
    kind?: 'text' | 'image' | 'video' | 'audio'
    anchor?: { x: number; y: number }
  }>({ seq: 0 })
  // 把焦点交给某个节点的生成输入框；面板解锁并聚焦后清掉（PRD CV-53/54）。
  // generate 为真时是失败卡片上的重试：面板解锁后直接按当前提示词生成。
  const [promptFocus, setPromptFocus] = useState<{
    seq: number
    nodeID: string
    generate?: boolean
  } | null>(null)
  const focusPrompt = useCallback(
    (nodeID: string, generate = false) =>
      setPromptFocus((v) => ({ seq: (v?.seq ?? 0) + 1, nodeID, generate })),
    [],
  )
  const clearPromptFocus = useCallback(() => setPromptFocus(null), [])
  // 新建的文本节点等它出现在投影里再进入编辑。
  const pendingTextEdit = useRef<string | null>(null)
  // 派生节点的预填提示词：节点出现在投影里后写进本机草稿（PRD CV-71/72）。
  const pendingPrefill = useRef<{ id: string; text: string } | null>(null)
  const [help, setHelp] = useState(false)
  const [panMode, setPanMode] = useState(false)
  const { canvasID = '' } = useParams<{ canvasID: string }>()
  const previewScope = useMemo(
    () => ({ canvasID, images: new ViewerImageCache() }),
    [canvasID],
  )
  useEffect(() => {
    const epoch = getAuthSnapshot().sessionEpoch
    const unsubscribe = subscribeAuth(() => {
      if (getAuthSnapshot().sessionEpoch !== epoch) previewScope.images.clear()
    })
    return () => {
      unsubscribe()
      previewScope.images.clear()
    }
  }, [previewScope])
  // 首页一句话开始进入画布时带着 openAgent，助手面板直接打开。
  const openAgent = (useLocation().state as { openAgent?: boolean } | null)?.openAgent === true
  const [agentOpen, setAgentOpen] = useState(openAgent)
  const [agentCanvasID, setAgentCanvasID] = useState(canvasID)
  if (agentCanvasID !== canvasID) {
    // Match the keyed conversation's initial open state when changing canvases.
    setAgentCanvasID(canvasID)
    setAgentOpen(openAgent)
  }
  const [agentParked, setAgentParked] = useState(false)
  const [agentState, setAgentState] = useState<'run' | 'wait' | undefined>(undefined)
  const editingScene = maximized?.typeKey === 'core.scene'
  const editingImage = maximized?.typeKey === 'core.layered_image'
  const [imageRun, setImageRun] = useState<import('./AgentImage.tsx').ImageRunNotice | null>(null)
  const imageDoc = editingImage ? maximized.id : null
  const imageNode = editingImage ? maximized.nodeID : null
  const imageRunControl = useMemo(() => imageDoc && imageNode ? {
    documentID: imageDoc, nodeID: imageNode, composer: imageComposer(),
    onRun: (runID: string, open: boolean) => setImageRun({ documentID: imageDoc, runID, open }),
  } : undefined, [imageDoc, imageNode])
  useEffect(() => {
    setImageRun(previous => previous?.documentID === imageDoc ? previous : null)
  }, [imageDoc])
  const editingFullscreen = editingScene || editingImage || (!!extension && maximized?.typeKey === extension.typeKey)
  const pendingOpenLayeredImage = useRef<string | null>(null)
  useEffect(() => {
    if (!editingFullscreen) setAgentParked(false)
  }, [editingFullscreen])
  // 资产库当前已载入的素材（结果网格与分组预览），供画布拖放与参考标题查找。
  const [assets, setAssets] = useState<api.Asset[]>([])
  const [referenceRequest, setReferenceRequest] = useState<{
    seq: number
    targetID: string
    ids: string[]
  } | null>(null)
  const referenceSeq = useRef(0)
  const [nodeDragging, setNodeDragging] = useState(false)
  const [characterViews, setCharacterViews] = useState<string[] | null>(null)
  const [editingCharacter, setEditingCharacter] = useState<api.Asset | null>(
    null,
  )
  const [quickIntent, setQuickIntent] = useState<AgentQuickIntent | null>(null)
  const {
    catalog: agentCatalog,
    characterSheetSkill,
    reload: reloadAgentCatalog,
  } = useAgentCatalog(account, canvasID, agentOpen)
  const [libraryTask, setLibraryTask] = useState<LibraryTask | null>(null)
  const viewCenter = useRef<(() => { x: number; y: number }) | null>(null)
  const revealNode = useRef<((id: string) => void) | null>(null)
  const focusNodes = useRef<((ids: readonly string[], fit?: boolean) => void) | null>(null)
  const pendingExportFocus = useRef<{
    canvasID: string
    ids: readonly string[]
    select: boolean
  } | null>(null)
  const [catalog, setCatalog] = useState(emptyCatalog)
  const [selected, setSelected] = useState<string | null>(null)
  const [selection, setSelection] = useState<string[]>([])
  const [inlineEditing, setInlineEditing] = useState<{
    id: string
    draft: Draft | null
    previousDraft?: Draft
  } | null>(null)
  const inlineRequest = useRef(0)
  const onSelection = useCallback((ids: string[]) => {
    setSelection((old) =>
      old.length === ids.length && old.every((v, i) => v === ids[i])
        ? old
        : ids,
    )
    setSelected((old) =>
      old && ids.includes(old) ? old : (ids.at(-1) ?? null),
    )
  }, [])
  const [tick, setTick] = useState(0)
  // Edits undone before they left this machine; redo replays them locally.
  const [redoStack, setRedoStack] = useState<Intent[]>([])
  const [actionError, setActionError] = useState('')
  const [copyNotice, setCopyNotice] = useState('')
  const [localError, setLocalError] = useState('')
  const [mediaError, setMediaError] = useState('')
  const [mutationLoading, setLoading] = useState(false)
  // The assistant's scene jobs run on this page, scene editor open or not.
  const sceneHost = useSceneHost(account, true)
  const { holding, resumed } = sceneHost.state
  const hostHolding = holding
    ? `${resumed === holding.id ? '已继续助手的任务' : holding.image ? '助手正在用这个页面处理图像' : holding.kind === 'render_view' ? '助手正在用这个页面截图' : '助手正在用这个页面生成模型'}，关闭页面会中断`
    : null
  const agentLive = useAgentRuns((store) =>
    Object.values(store.runs).some((view) => !!view && isActiveRun(view.run)),
  )
  const {
    canvas,
    syncError,
    loading: canvasLoading,
    refreshCanvas,
  } = useCanvasSnapshot(canvasID, tick, !!sceneHost.state.holding || agentLive)
  const loading = canvasLoading || mutationLoading
  const [discard, setDiscard] = useState<string | null>(null)
  const [preview, setPreview] = useState<{
    nodeID: string
    revision?: string
  } | null>(null)
  const [editorSaveRevision, setEditorSaveRevision] = useState<string>()
  const [savingNode, setSavingNode] = useState<api.CanvasNode | null>(null)
  const [savingModel, setSavingModel] = useState<SaveRequest | null>(null)
  // 存入资产库后通知对应编辑器刷新资产面板。
  const [imageLibraryTick, setImageLibraryTick] = useState(0)
  const [sceneLibraryTick, setSceneLibraryTick] = useState(0)
  // 多选「存入资产库…」：一次选分组，逐个入库（PRD CV-81）。
  const [savingMany, setSavingMany] = useState<string[] | null>(null)
  const nodeFileInput = useRef<HTMLInputElement>(null)
  const canvasFileInput = useRef<HTMLInputElement>(null)
  const refFileInput = useRef<HTMLInputElement>(null)
  const canvasFileTarget = useRef({ x: 0, y: 0 })
  const nodeUploadTarget = useRef<{
    id: string
    kind: MediaKind
    canvasID: string
  } | null>(null)
  const refUploadTarget = useRef<{ id: string; framesOnly: boolean; canvasID: string } | null>(
    null,
  )
  const [compare, setCompare] = useState<{
    content: api.ContentDraft
    node: api.CanvasNode
    inlineDraft?: Draft
  } | null>(null)
  const [rename, setRename] = useState<{
    id: string
    name: string
    revision: string
  } | null>(null)
  const outbox = useMemo(() => queue?.value.outbox ?? [], [queue?.value.outbox])
  // 本会话在哪张画布上拿到过服务端保存回执；之前不显示「已保存」。
  const [confirmedCanvas, setConfirmedCanvas] = useState<string | null>(null)
  useEffect(() => {
    if (
      canvasID &&
      outbox.some((i) => i.canvasID === canvasID && i.state === 'confirmed')
    )
      setConfirmedCanvas(canvasID)
  }, [outbox, canvasID])
  // The canvas the photographer sees: snapshot plus local edits on their way.
  const view = useMemo(
    () =>
      canvas && canvas.id === canvasID ? projectCanvas(canvas, outbox) : canvas,
    [canvas, canvasID, outbox],
  )
  const latestCanvasIDRef = useRef(canvasID)
  latestCanvasIDRef.current = canvasID
  const latestCanvasRef = useRef(canvas)
  latestCanvasRef.current = canvas
  const latestViewRef = useRef(view)
  latestViewRef.current = view
  const latestQueueRef = useRef(queue)
  latestQueueRef.current = queue
  const latestOnlineRef = useRef(online)
  latestOnlineRef.current = online
  // 切画布期间完成但归属源画布的暂存上传，切回原画布时再安全落位，不污染目标画布也不静默丢弃。
  const deferredUploadsRef = useRef<UploadItem[]>([])

  type PendingImageApply = {
    token: number
    canvasID: string
    inFlight: boolean
    minRevision?: string | null
    settledAfter?: number
  }
  const [pendingImageApply, setPendingImageApply] =
    useState<PendingImageApply | null>(null)
  const pendingImageApplyRef = useRef<PendingImageApply | null>(null)
  const imageApplyTokenRef = useRef(0)
  const [imageSyncNotice, setImageSyncNotice] = useState('')
  const updatePendingImageApply = useCallback(
    (next: PendingImageApply | null) => {
      pendingImageApplyRef.current = next
      setPendingImageApply(next)
    },
    [],
  )
  const unabsorbedOutboxRev = useMemo(
    () =>
      canvas && canvas.id === canvasID
        ? unabsorbedRevision(canvas, outbox)
        : null,
    [canvas, canvasID, outbox],
  )
  const hasPendingImageApply =
    !!pendingImageApply && pendingImageApply.canvasID === canvasID
  const hasUnabsorbedState =
    unabsorbedOutboxRev !== null || hasPendingImageApply
  // 只在本地投影里、服务端快照还没有的节点：节点树把它们排在最前。
  const pendingNodes = useMemo(() => {
    if (!view || !canvas || view === canvas) return new Set<string>()
    const confirmed = new Set(canvas.nodes.map((n) => n.id))
    return new Set(
      view.nodes.filter((n) => !confirmed.has(n.id)).map((n) => n.id),
    )
  }, [view, canvas])
  const { catalog: generationCatalog } = useGenerationCatalog()
  // 空媒体节点的比例标签跟随面板里尚未保存的选择（V6-021 AC-03）；
  // 值未变时复用旧引用，避免普通提示词打字每键唤醒 CanvasView 遍历全图节点。
  const prevDraftRatiosRef = useRef<Record<string, string>>({})
  const promptDrafts = queue?.value.drafts
  const draftRatios = useMemo(() => {
    const next = queue && view && promptDrafts
      ? pendingNodeRatios(
          view,
          promptDrafts,
          queue.confirmedPromptValues(),
          generationCatalog,
        )
      : {}
    const prev = prevDraftRatiosRef.current
    const prevKeys = Object.keys(prev)
    const nextKeys = Object.keys(next)
    if (
      prevKeys.length === nextKeys.length &&
      nextKeys.every((k) => prev[k] === next[k])
    ) {
      return prev
    }
    prevDraftRatiosRef.current = next
    return next
  }, [queue, promptDrafts, view, generationCatalog])
  useEffect(() => {
    if (!view) return
    const live = new Set(view.nodes.map((n) => n.id))
    const aliases = Object.assign({}, ...outbox.map(previewAliases)) as Record<
      string,
      string
    >
    const resolve = (id: string) => resolvePreviewID(id, aliases)
    setSelection((old) =>
      old.every((id) => live.has(id))
        ? old
        : old.map(resolve).filter((id) => live.has(id)),
    )
    setSelected((old) => (old && live.has(resolve(old)) ? resolve(old) : null))
    if (Object.keys(aliases).length)
      setRedoStack((old) =>
        old.map((i) =>
          i.actions ? { ...i, actions: remapActions(i.actions, aliases) } : i,
        ),
      )
  }, [view, outbox])
  // Nodes created by an effect the projection cannot paint
  // are selected once the snapshot that contains them has arrived.
  const deferredSelection = useRef<{
    canvasID: string
    ids: string[]
    revision: string
  } | null>(null)
  useEffect(() => {
    const deferred = deferredSelection.current
    if (!deferred) return
    if (deferred.canvasID !== canvasID) {
      deferredSelection.current = null
      return
    }
    if (
      !canvas ||
      canvas.id !== deferred.canvasID ||
      BigInt(canvas.revision) < BigInt(deferred.revision)
    )
      return
    deferredSelection.current = null
    const live = new Set(canvas.nodes.map((n) => n.id))
    onSelection(deferred.ids.filter((id) => live.has(id)))
  }, [canvas, canvasID, onSelection])
  useEffect(() => {
    const target = pendingExportFocus.current
    if (maximized || !target?.ids.length) return
    if (target.canvasID !== canvasID) {
      pendingExportFocus.current = null
      return
    }
    if (view?.id !== canvasID) return
    const live = new Set(view.nodes.map((n) => n.id))
    const found = target.ids.filter((id) => live.has(id))
    if (!found.length) return
    pendingExportFocus.current = null
    if (target.select) onSelection(found)
    window.requestAnimationFrame(() => {
      focusNodes.current?.(found)
    })
  }, [canvasID, view, maximized, onSelection])
  useEffect(() => {
    const targetNodeID = pendingOpenLayeredImage.current
    if (!targetNodeID || !view || view.id !== canvasID) return
    const target = view.nodes.find((n) => n.id === targetNodeID)
    if (!target || target.metadata.type_key !== 'core.layered_image' || !target.data.document_id) return
    pendingOpenLayeredImage.current = null
    setMaximized({
      id: target.data.document_id,
      typeKey: 'core.layered_image',
      libraryOpen,
      nodeID: target.id,
    })
    setLibraryOpen(false)
  }, [canvasID, view, libraryOpen])
  const node = view?.nodes.find((n) => n.id === selected)
  const { full, error: nodeError, retry: retryNode } = useNodeContent(node)
  const nodeKey = `node:${canvasID}:${selected ?? ''}`
  const draft = queue?.value.drafts[nodeKey] ?? full
  // Non-canvas requests (library, projects) still wait for the single slot;
  // canvas edits are queued locally and never block the editor.
  const blocked =
    !queue ||
    queue.busy ||
    !!queue.value.job ||
    !!storageError ||
    !!localError ||
    loading
  const canEditLocal = matchesCanvas(canvas, canvasID) && !canvas?.archived
  const canWrite =
    canEditLocal && !syncError && !!queue && !storageError && !localError
  // Local edits stay enabled while a rejected request awaits a decision only
  // if it is not a canvas command; a refused canvas edit must be resolved first.
  const editable =
    canWrite &&
    !(queue.value.job?.state === 'rejected' && queue.value.job.intent)
  const refresh = useCallback(() => {
    setTick((v) => v + 1)
  }, [])
  const refreshForCanvas = useCallback(
    (originCanvasID: string, options?: CanvasRefreshOptions) => {
      if (latestCanvasIDRef.current !== originCanvasID) {
        return Promise.resolve<CanvasRefreshResult>({ status: 'aborted' })
      }
      return refreshCanvas.current(options)
    },
    [refreshCanvas],
  )
  const refreshActivePanelCanvas = useCallback(
    (options?: CanvasRefreshOptions) => refreshForCanvas(canvasID, options),
    [canvasID, refreshForCanvas],
  )
  const handlePromptSaved = useCallback((originCanvasID: string) => {
    if (latestCanvasIDRef.current === originCanvasID) {
      setConfirmedCanvas(originCanvasID)
    }
  }, [])
  const handleRefreshCanvas = useCallback(async () => {
    const res = await refreshCanvas.current({ mode: 'explicit' })
    return res.status === 'synced' || res.status === 'stale' ? res.canvas : null
  }, [refreshCanvas])
  const handleBeforeImageApply = useCallback(
    async (
      targetCanvasID: string,
      signal: AbortSignal,
    ): Promise<boolean | api.Canvas> => {
      const sleepStep = (ms: number) =>
        new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve()
            return
          }
          const done = () => {
            window.clearTimeout(timer)
            signal.removeEventListener('abort', done)
            resolve()
          }
          const timer = window.setTimeout(done, ms)
          signal.addEventListener('abort', done, { once: true })
        })
      const q = latestQueueRef.current
      if (!q || signal.aborted || latestCanvasIDRef.current !== targetCanvasID)
        return false
      if (!latestOnlineRef.current) return false
      if (q.value.job && !q.busy) return false

      let curCanvas = latestCanvasRef.current
      if (!curCanvas || curCanvas.id !== targetCanvasID) return false

      const hasInFlightImageApply = () =>
        pendingImageApplyRef.current?.canvasID === targetCanvasID &&
        pendingImageApplyRef.current.inFlight
      const unabsorbedImageApplyRev = () => {
        const pending = pendingImageApplyRef.current
        if (
          !pending ||
          pending.inFlight ||
          pending.canvasID !== targetCanvasID ||
          !pending.minRevision
        )
          return null
        return BigInt(curCanvas!.revision) < BigInt(pending.minRevision)
          ? pending.minRevision
          : null
      }
      const hasPendingWork = () =>
        q.busy ||
        hasInFlightImageApply() ||
        unabsorbedImageApplyRev() !== null ||
        q.outbox.some(
          (i) => i.canvasID === targetCanvasID && i.state !== 'confirmed',
        ) ||
        unabsorbedRevision(curCanvas!, q.outbox) !== null

      if (!hasPendingWork()) return true

      let drained = false
      let waitTicks = 0
      for (let step = 0; step < 24; step++) {
        if (signal.aborted || latestCanvasIDRef.current !== targetCanvasID)
          return false
        if (!latestOnlineRef.current) return false
        let waitedImageApply = false
        while (q.busy || hasInFlightImageApply()) {
          if (signal.aborted || latestCanvasIDRef.current !== targetCanvasID)
            return false
          if (!latestOnlineRef.current) return false
          if (hasInFlightImageApply()) waitedImageApply = true
          if (++waitTicks > 200) return false
          await sleepStep(30)
        }
        if (waitedImageApply) drained = true
        if (q.value.job) return false
        const latestCanvas = latestCanvasRef.current
        if (!latestCanvas || latestCanvas.id !== targetCanvasID) return false
        if (BigInt(latestCanvas.revision) > BigInt(curCanvas.revision)) {
          curCanvas = latestCanvas
        }

        const pendingImageRev = unabsorbedImageApplyRev()
        if (pendingImageRev !== null) {
          drained = true
          const res = await refreshCanvas.current({
            mode: 'explicit',
            minRevision: pendingImageRev,
          })
          if (res.status !== 'synced') return false
          curCanvas = res.canvas
          if (pendingImageApplyRef.current?.canvasID === targetCanvasID) {
            updatePendingImageApply(null)
            setImageSyncNotice('')
          }
          continue
        }

        const unabsorbed = unabsorbedRevision(curCanvas, q.outbox)
        if (unabsorbed !== null) {
          drained = true
          const res = await refreshCanvas.current({
            mode: 'explicit',
            minRevision: unabsorbed,
          })
          if (res.status !== 'synced') return false
          curCanvas = res.canvas
          await q.pruneOutbox(res.canvas)
          continue
        }

        if (
          q.outbox.some(
            (i) => i.canvasID === targetCanvasID && i.state !== 'confirmed',
          )
        ) {
          drained = true
          await q.sendNextIntent(targetCanvasID, curCanvas)
          continue
        }
        break
      }

      const finalLatest = latestCanvasRef.current
      if (
        finalLatest &&
        finalLatest.id === targetCanvasID &&
        BigInt(finalLatest.revision) > BigInt(curCanvas.revision)
      ) {
        curCanvas = finalLatest
      }
      if (
        signal.aborted ||
        latestCanvasIDRef.current !== targetCanvasID ||
        !latestOnlineRef.current ||
        q.value.job ||
        hasPendingWork()
      )
        return false

      // 将画布上已确认但尚未体现在快照中的修订一并吸收，保证图片采用拿到最新 data_revision。
      let highestRev: bigint | null = null
      for (const intent of q.outbox) {
        if (intent.canvasID !== targetCanvasID || !intent.receipt) continue
        const rev = BigInt(intent.receipt.result_revision)
        if (highestRev === null || rev > highestRev) highestRev = rev
      }
      if (drained || highestRev !== null) {
        const res = await refreshCanvas.current({
          mode: 'explicit',
          minRevision: highestRev !== null ? highestRev.toString() : null,
        })
        if (res.status !== 'synced') return false
        curCanvas = res.canvas
        await q.pruneOutbox(res.canvas)
        if (
          signal.aborted ||
          latestCanvasIDRef.current !== targetCanvasID ||
          q.value.job ||
          hasPendingWork()
        )
          return false
        return res.canvas
      }
      return true
    },
    [refreshCanvas, updatePendingImageApply],
  )
  const handleImageApplyStarted = useCallback(
    (targetCanvasID: string) => {
      if (targetCanvasID !== latestCanvasIDRef.current) return
      const token = ++imageApplyTokenRef.current
      setImageSyncNotice('')
      updatePendingImageApply({
        token,
        canvasID: targetCanvasID,
        inFlight: true,
      })
    },
    [updatePendingImageApply],
  )
  const handleImageEditApplied = useCallback(
    async (targetCanvasID: string, result?: ImageEditApplyResult) => {
      const minRevision = revisionFromResult(result)
      if (targetCanvasID !== latestCanvasIDRef.current) {
        if (pendingImageApplyRef.current?.canvasID === targetCanvasID) {
          updatePendingImageApply(null)
        }
        setImageSyncNotice('已采用，视图待同步')
        return
      }
      setConfirmedCanvas(targetCanvasID)
      const token = ++imageApplyTokenRef.current
      updatePendingImageApply({
        token,
        canvasID: targetCanvasID,
        inFlight: false,
        minRevision,
        settledAfter: minRevision ? undefined : Date.now(),
      })
      const res = await refreshCanvas.current({
        mode: 'explicit',
        minRevision,
      })
      if (pendingImageApplyRef.current?.token !== token) return
      if (res.status === 'synced') {
        updatePendingImageApply(null)
        setImageSyncNotice('')
      } else {
        // 若已知目标水位却仅返回 stale/error，保留待吸收门禁直至快照追上，防止同节点后续写带旧 data_revision 撞 409。
        if (!minRevision) {
          updatePendingImageApply(null)
        }
        setImageSyncNotice('已采用，视图待同步')
      }
    },
    [refreshCanvas, updatePendingImageApply],
  )
  const handleImageApplyFinished = useCallback(
    (targetCanvasID: string, outcome: EditOutcome) => {
      if (outcome.kind === 'applied') return
      const current = pendingImageApplyRef.current
      if (current && current.canvasID === targetCanvasID && current.inFlight) {
        updatePendingImageApply(null)
      }
      if (
        outcome.kind === 'unconfirmed' &&
        targetCanvasID === latestCanvasIDRef.current
      ) {
        void refreshCanvas.current({ mode: 'background' })
      }
    },
    [refreshCanvas, updatePendingImageApply],
  )
  const canMove = editable
  const processStagedUploadDone = (item: UploadItem) => {
    const nodeID = item.nodeID
    if (item.canvasID && item.canvasID !== latestCanvasIDRef.current) {
      if (item.stage === 'failed') {
        if (nodeID) localMedia.patch(nodeID, { failed: true })
        return
      }
      if (item.stage === 'done') {
        deferredUploadsRef.current = [...deferredUploadsRef.current, item]
      }
      return
    }
    if (!nodeID) {
      if (item.upload?.binding?.status === 'needs_review')
        setCopyNotice('文件已上传，但目标已变化；请在待处理项中选择放入位置。')
      refresh()
      return
    }
    if (item.stage === 'failed') {
      localMedia.patch(nodeID, { failed: true })
      return
    }
    if (item.batch) pendingFills.current.delete(item.batch)
    const currentView = latestViewRef.current
    if (!currentView || (item.canvasID && currentView.id !== item.canvasID)) {
      deferredUploadsRef.current = [...deferredUploadsRef.current, item]
      return
    }
    // 上传期间节点被删掉或已经有了别的内容：不再放进去，放弃暂存。
    const target = currentView.nodes.find((n) => n.id === nodeID)
    if (!target || target.content) {
      localMedia.clear(nodeID)
      if (item.upload) uploads.discardStaged(item.upload)
      return
    }
    // 暂存就绪：放进节点也是一次创作者编辑，和建节点同组、按顺序发出。
    uploads.markPlaced(item.id)
    const g = item.batch ? importGroups.current.get(item.batch) : undefined
    if (g) g.fills++
    void stage({
      kind: 'actions',
      changeGroupID: item.batch,
      actions: [
        { type: 'fill_from_upload', node_id: nodeID, upload_id: item.upload!.id },
      ],
    })
  }
  const uploads = useUploads(
    (item) => processStagedUploadDone(item),
    (item, sent) => {
      if (item.nodeID)
        localMedia.patch(item.nodeID, { progress: item.size ? sent / item.size : 1 })
    },
  )
  // 切回原画布且视图就绪后，将离开期间完成的源画布暂存上传安全放回目标节点。
  const processStagedUploadDoneRef = useRef(processStagedUploadDone)
  processStagedUploadDoneRef.current = processStagedUploadDone
  useEffect(() => {
    if (!view || view.id !== canvasID || !editable) return
    if (!deferredUploadsRef.current.length) return
    const ready: UploadItem[] = []
    const kept: UploadItem[] = []
    for (const item of deferredUploadsRef.current) {
      if (item.canvasID === canvasID) ready.push(item)
      else kept.push(item)
    }
    if (!ready.length) return
    deferredUploadsRef.current = kept
    for (const item of ready) processStagedUploadDoneRef.current(item)
  }, [view, canvasID, editable])
  // 单节点填充还在上传时，⌘Z 先撤掉这次上传，不越过它去撤更早的编辑。
  // edits 记下开始上传时的编辑序号：之后有新编辑，就轮不到它。
  const pendingFills = useRef(
    new Map<string, { nodes: string[]; edits: number }>(),
  )
  const editCount = useRef(0)
  // 每个导入组建了哪些节点（created）或填了哪个已有节点，撤销时据此立刻画出结果。
  // edits/fills 用来判断这一批之后有没有插进别的编辑：插进了就只会撤掉其中一步，
  // 不能提前把整批画没。
  const importGroups = useRef(
    new Map<
      string,
      { nodes: string[]; created: boolean; edits: number; fills: number }
    >(),
  )
  const undoPaint = (group: string | undefined) => {
    const g = group ? importGroups.current.get(group) : undefined
    if (!g || editCount.current !== g.edits + g.fills) return {}
    return g.created ? { hides: g.nodes } : { empties: g.nodes }
  }
  // 撤掉一批导入时，本机预览随节点一起消失。
  const clearLocal = (group: string) => {
    for (const item of uploads.items)
      if (item.batch === group && item.nodeID) localMedia.clear(item.nodeID)
  }
  useEffect(() => {
    if (!queue || !canvas || canvas.id !== canvasID) return
    void queue
      .pruneOutbox(canvas)
      .catch((e: unknown) => setLocalError(errorMessage(e)))
  }, [queue, canvas, canvasID, outbox])
  // 若图片采用后的权威快照已由外部或 SSE 到达并覆盖目标水位，立刻结束待收敛等待。
  useEffect(() => {
    const pending = pendingImageApplyRef.current
    if (
      !pending ||
      pending.inFlight ||
      pending.canvasID !== canvasID ||
      !pending.minRevision ||
      !canvas ||
      canvas.id !== canvasID
    )
      return
    if (BigInt(canvas.revision) >= BigInt(pending.minRevision)) {
      updatePendingImageApply(null)
      setImageSyncNotice('')
    }
  }, [canvas, canvasID, pendingImageApply, updatePendingImageApply])
  // 工作区集中观察活跃画布的未吸收已确认非投影意图，主动补读并在收敛后推进裁剪与下一轮发送；
  // 遇到 stale / error 时按有界退避重试，避免偶发读滞后或抖动永久冻住队列。
  useEffect(() => {
    if (!canvasID || !online || unabsorbedOutboxRev === null) return
    let active = true
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const retryDelays = [1000, 2000, 4000]
    let attempt = 0
    const pull = () => {
      void refreshCanvas
        .current({ mode: 'explicit', minRevision: unabsorbedOutboxRev })
        .then((res) => {
          if (!active) return
          if (res.status === 'synced' && queue) {
            void queue
              .pruneOutbox(res.canvas)
              .catch((e: unknown) => setLocalError(errorMessage(e)))
            return
          }
          if (
            (res.status === 'stale' || res.status === 'error') &&
            attempt < retryDelays.length
          ) {
            const delay = retryDelays[attempt++]!
            retryTimer = setTimeout(() => {
              if (active) pull()
            }, delay)
          }
        })
    }
    pull()
    return () => {
      active = false
      if (retryTimer !== undefined) clearTimeout(retryTimer)
    }
  }, [canvasID, online, unabsorbedOutboxRev, queue, refreshCanvas, tick])
  // 启动或恢复在线时，仅对画布作用域的 unknown 任务执行单槽互斥只读自查（绝不误吞首页 /projects 回执）。
  const reconciledUnknownOp = useRef<string | null>(null)
  useEffect(() => {
    if (!online) reconciledUnknownOp.current = null
  }, [online])
  const unknownJobOp =
    queue && !queue.busy && queue.value.job?.state === 'unknown'
      ? queue.value.job.operation
      : null
  useEffect(() => {
    if (!queue || !online || !unknownJobOp) return
    if (reconciledUnknownOp.current === unknownJobOp) return
    reconciledUnknownOp.current = unknownJobOp
    void queue
      .reconcileUnknown((candidate) => jobCanvasID(candidate) !== null)
      .then((outcome) => {
        if (outcome.outcome === 'completed') {
          const targetCanvasID = jobCanvasID(outcome.job)
          if (targetCanvasID && targetCanvasID === latestCanvasIDRef.current) {
            setConfirmedCanvas(targetCanvasID)
            const minRevision = revisionFromResult(outcome.result)
            void refreshCanvas.current({ mode: 'explicit', minRevision })
          }
        }
      })
      .catch((e: unknown) => setLocalError(errorMessage(e)))
  }, [queue, online, unknownJobOp, refreshCanvas])
  // Queued canvas edits leave in order, after a short pause so a burst of
  // moves or a delete-then-undo settles locally before anything is sent.
  // 按队头意图 ID 与首次可发时间稳定调度：普通打字与无关快照绝不推迟已有队头，
  // 布局连点保留 250ms 合并窗并封顶 600ms，杜绝饥饿。
  const headPendingIntent = useMemo(
    () =>
      outbox.find((i) => i.canvasID === canvasID && i.state !== 'confirmed') ??
      null,
    [outbox, canvasID],
  )
  const headPendingID = headPendingIntent?.id ?? ''
  const headPendingLayoutSig =
    headPendingIntent && isLayoutOnlyIntent(headPendingIntent)
      ? JSON.stringify(headPendingIntent.actions ?? [])
      : ''
  const queueBusy = !!queue?.busy
  const hasQueueJob = !!queue?.value.job
  const headScheduleRef = useRef<{
    key: string
    firstEligibleAt: number
  } | null>(null)
  useEffect(() => {
    if (
      !queue ||
      !canvasID ||
      !headPendingID ||
      !canEditLocal ||
      !online ||
      storageError ||
      localError ||
      queueBusy ||
      hasQueueJob ||
      loading ||
      hasUnabsorbedState
    ) {
      if (!headPendingID) headScheduleRef.current = null
      return
    }
    const scheduleKey = `${canvasID}:${headPendingID}`
    const now = Date.now()
    if (headScheduleRef.current?.key !== scheduleKey) {
      headScheduleRef.current = { key: scheduleKey, firstEligibleAt: now }
    }
    const elapsed = now - headScheduleRef.current.firstEligibleAt
    const delay = Math.max(0, Math.min(250, 600 - elapsed))
    const timer = window.setTimeout(() => {
      const liveCanvas = latestCanvasRef.current
      if (!liveCanvas || liveCanvas.id !== canvasID) return
      void queue
        .sendNextIntent(canvasID, liveCanvas)
        .catch((e: unknown) => setLocalError(errorMessage(e)))
    }, delay)
    return () => window.clearTimeout(timer)
  }, [
    queue,
    canvasID,
    headPendingID,
    headPendingLayoutSig,
    canEditLocal,
    online,
    storageError,
    localError,
    queueBusy,
    hasQueueJob,
    loading,
    hasUnabsorbedState,
  ])
  useEffect(() => {
    setSelected(null)
    setActionError('')
    setSelection([])
    setInlineEditing(null)
    inlineRequest.current++
    setMaximized(null)
    setEditing(false)
    setCompare(null)
    setRename(null)
    setDiscard(null)
    setRedoStack([])
    setLibraryTask(null)
    setQuickIntent(null)
    setReferenceRequest(null)
    deferredSelection.current = null
    if (
      pendingImageApplyRef.current &&
      pendingImageApplyRef.current.canvasID !== canvasID
    ) {
      const wasApplied = !pendingImageApplyRef.current.inFlight
      updatePendingImageApply(null)
      setImageSyncNotice(wasApplied ? '已采用，视图待同步' : '')
    } else {
      setImageSyncNotice('')
    }
    // The card dialog writes to the library, not this canvas: switching
    // canvases keeps it, so a save in flight is never cut off.
  }, [canvasID, updatePendingImageApply])
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => {
      if (localError || queue?.busy || queue?.localPending) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', leave)
    return () => window.removeEventListener('beforeunload', leave)
  }, [localError, queue])

  function writeDraft(key: string, value: Draft) {
    if (!queue) return
    setLocalError('')
    void queue
      .updateDraft(key, value)
      .catch((e: unknown) => setLocalError(errorMessage(e)))
  }
  // stage queues one canvas edit: painted at once, sent in the background.
  // Resolves true when the server confirms it.
  function stage(
    intent: Omit<Intent, 'id' | 'canvasID' | 'state'>,
    options: { select?: string[]; draftKey?: string } = {},
  ): Promise<boolean> {
    if (!queue || !view || view.id !== canvasID || !editable)
      return Promise.resolve(false)
    const originCanvasID = canvasID
    setActionError('')
    editCount.current++
    const staged = queue.stageIntent(originCanvasID, {
      ...intent,
      draftKey: options.draftKey,
      draftValue: options.draftKey
        ? queue.value.drafts[options.draftKey]
        : undefined,
    })
    const existing = new Set(view.nodes.map((n) => n.id))
    const createdLocally = projectCanvas(canvas!, queue.outbox)
      .nodes.filter((n) => !existing.has(n.id))
      .map((n) => n.id)
    if (options.select?.length) onSelection(options.select)
    else if (createdLocally.length) onSelection(createdLocally)
    return staged.done.then(
      (receipt) => {
        if (latestCanvasIDRef.current !== originCanvasID) return true
        if (receipt.omitted_reference_ids.length)
          setCopyNotice(
            `已复制选中节点；${receipt.omitted_reference_ids.length} 条指向选区外的引用未复制。`,
          )
        const created = receipt.created_ids.filter((id) =>
          id.startsWith('cwnode_'),
        )
        if (created.length && !options.select?.length && !createdLocally.length)
          deferredSelection.current = {
            canvasID: originCanvasID,
            ids: created,
            revision: receipt.result_revision,
          }
        // Refresh the canvas without reloading the library or blocking edits.
        void refreshCanvas.current({
          mode: 'background',
          minRevision: receipt.result_revision,
        })
        return true
      },
      (e: unknown) => {
        // A rejection is surfaced by the recovery notice, a cancellation by
        // nothing at all; only unexpected failures become local errors.
        if (!isWithdrawn(e)) setLocalError(errorMessage(e))
        return false
      },
    )
  }
  async function perform(
    path: string,
    value: unknown,
    draftKey?: string,
    onResult?: (result: unknown) => void,
  ) {
    if (!queue || blocked || queue.busy || queue.value.job) return false
    if (path.startsWith('/canvases/')) return false
    setActionError('')
    setLoading(true)
    try {
      const result = await queue.enqueue(path, value, draftKey)
      onResult?.(result)
      if (
        result &&
        typeof result === 'object' &&
        'omitted_reference_ids' in result &&
        Array.isArray(result.omitted_reference_ids) &&
        result.omitted_reference_ids.length
      ) {
        setCopyNotice(
          `已复制选中节点；${result.omitted_reference_ids.length} 条指向选区外的引用未复制。`,
        )
      }
      if (
        result &&
        typeof result === 'object' &&
        'created_ids' in result &&
        Array.isArray(result.created_ids)
      ) {
        const ids = result.created_ids.filter(
          (v): v is string => typeof v === 'string' && v.startsWith('cwnode_'),
        )
        if (ids.length) onSelection(ids)
      } else if (
        result &&
        typeof result === 'object' &&
        'node_id' in result &&
        typeof result.node_id === 'string'
      ) {
        onSelection([result.node_id])
      }
      if (!queue.value.job) {
        if (draftKey?.startsWith('node:')) setEditing(false)
        setLoading(false)
        refresh()
        return true
      } else {
        setLoading(false)
      }
    } catch (e) {
      setLoading(false)
      setLocalError(errorMessage(e))
    }
    return false
  }
  async function retry() {
    if (!queue) return
    const targetJob = queue.value.job
    if (!targetJob) return
    const targetCanvasID = jobCanvasID(targetJob)
    setLocalError('')
    setLoading(true)
    try {
      const result = await queue.flush(true)
      if (!queue.value.job) {
        setLoading(false)
        if (targetCanvasID) {
          if (targetCanvasID === latestCanvasIDRef.current) {
            const minRevision = revisionFromResult(result)
            void refreshCanvas.current({ mode: 'explicit', minRevision })
          }
        } else {
          refresh()
        }
      } else {
        setLoading(false)
      }
    } catch (e) {
      setLoading(false)
      setLocalError(errorMessage(e))
    }
  }
  // 单节点填充还在上传时也可以撤销（撤销即取消这次上传）。
  const fillUploading = uploads.items.some(
    (i) =>
      !!i.batch &&
      pendingFills.current.has(i.batch) &&
      !['done', 'failed', 'rejected', 'cancelled'].includes(i.stage),
  )
  const history = view
    ? historyOf(view, outbox, redoStack)
    : {
        canUndo: false,
        canRedo: false,
        undo: undefined,
        undoStepGroup: undefined,
        redo: undefined,
      }
  function graphActions(actions: api.GraphAction[]) {
    if (!view || !editable) return
    setRedoStack([])
    void stage({ kind: 'actions', actions })
  }
  // Undo of an edit that has not left this machine cancels it outright and
  // keeps it for redo; anything already sent is reversed on the server.
  function reverseChange(redo = false) {
    if (!queue || !view || !editable) return
    if (!redo) {
      // 单节点填充还在上传、之后没有别的编辑：这次上传就是最近的一步。
      const fill = [...pendingFills.current].at(-1)
      if (fill && fill[1].edits === editCount.current) {
        pendingFills.current.delete(fill[0])
        uploads.cancelBatch(fill[0])
        fill[1].nodes.forEach((id) => localMedia.clear(id))
        return
      }
      // 一批导入（建节点与已入队的填充）是一步：本机还没发出的部分一起撤回，
      // 已经发出的按组交给服务器撤销。
      const tail = queue.outbox.filter((i) => i.canvasID === canvasID).at(-1)
      const group = tail?.kind === 'actions' ? tail.changeGroupID : undefined
      if (group) {
        const withdrawn = queue.cancelTailGroup(canvasID, group)
        uploads.cancelBatch(group)
        clearLocal(group)
        const created = withdrawn.filter((i) =>
          i.actions?.some((a) => a.type === 'add_node'),
        )
        if (created.length) setRedoStack((old) => [...old, ...created])
        else {
          setRedoStack([])
          void stage({ kind: 'undo', ...undoPaint(group) })
        }
        return
      }
      const cancelled = queue.cancelTail(canvasID)
      if (cancelled) {
        if (cancelled.changeGroupID) uploads.cancelBatch(cancelled.changeGroupID)
        if (
          cancelled.draftKey &&
          JSON.stringify(queue.value.drafts[cancelled.draftKey]) ===
            JSON.stringify(cancelled.draftValue)
        ) {
          const drafts = { ...queue.value.drafts }
          delete drafts[cancelled.draftKey]
          void queue
            .update({ ...queue.value, drafts })
            .catch((error: unknown) => setLocalError(errorMessage(error)))
        }
        setRedoStack((old) => [...old, cancelled])
        return
      }
      if (!history.canUndo) return
      setRedoStack([])
      // 撤销整批导入时，这一批还在上传的文件一并取消。
      if (history.undoStepGroup) {
        uploads.cancelBatch(history.undoStepGroup)
        clearLocal(history.undoStepGroup)
      }
      void stage({ kind: 'undo', ...undoPaint(history.undoStepGroup) })
      return
    }
    if (!history.canRedo) return
    const cancelled = queue.cancelTail(canvasID, 'undo')
    if (cancelled) return
    const local = redoStack.at(-1)
    if (local && local.canvasID === canvasID) {
      setRedoStack((old) => old.slice(0, -1))
      void stage({
        kind: 'actions',
        actions: local.actions,
        preview: local.preview,
        changeGroupID: local.changeGroupID,
      })
      return
    }
    if (!history.canRedo) return
    void stage({ kind: 'redo' })
  }
  // A drop is just another canvas edit: staged, painted, sent in order.
  function moveSelection(
    moves: { node: api.CanvasNode; x: number; y: number }[],
  ) {
    if (!queue || !view || view.id !== canvasID || !canMove) return
    const staged = queue.stageMoves(view, moves)
    if (!staged) return
    editCount.current++
    setRedoStack([])
    void staged.done.catch((e: unknown) => {
      if (!isWithdrawn(e)) setLocalError(errorMessage(e))
    })
  }
  // Drop files on the canvas. Each file shows at once from the local blob and
  // uploads into staging; the canvas only changes through the user's own
  // ordered edits — the node creation now, a fill_from_upload once the bytes
  // are ready — so an undo at any moment never races a server-side write.
  function dropFiles(files: File[], x: number, y: number) {
    if (!view || !editable || !uploads.capabilities) return
    const plan = importPlan(files, uploads.capabilities)
    uploads.reject(plan.rejected)
    if (!plan.accepted.length) return
    const ids = plan.accepted.map(() => `cwnode_${crypto.randomUUID()}`)
    const group = `import_${crypto.randomUUID()}`
    setRedoStack([])
    plan.accepted.forEach(({ file, kind }, i) => showLocal(ids[i]!, file, kind))
    void stage(
      {
        kind: 'actions',
        changeGroupID: group,
        actions: plan.accepted.map(({ file, kind }, i) => {
          const at = importSlot(i, { x, y }, `core.${kind}`)
          return {
            type: 'add_node' as const,
            node_id: ids[i]!,
            type_key: `core.${kind}` as const,
            title: fileTitle(file.name),
            x: at.x,
            y: at.y,
          }
        }),
      },
      { select: ids },
    )
    importGroups.current.set(group, {
      nodes: ids,
      created: true,
      edits: editCount.current,
      fills: 0,
    })
    uploads.start(
      plan.accepted.map((a) => a.file),
      () => ({ kind: 'staged' }),
      group,
      ids,
      canvasID,
    )
  }
  function placeScreenshot(file: File) {
    if (!view || view.id !== canvasID || !editable || !uploads.capabilities)
      throw new Error('画布暂不可编辑，请稍后重试；也可以先下载截图')
    const classified = classifyFile(file, uploads.capabilities, 'image')
    if ('error' in classified) throw new Error(classified.error)
    const source = view.nodes.find((n) => n.id === maximized?.nodeID)
    if (!source) throw new Error('原场景节点已不在画布中，请先下载截图')
    // Import makes a root node; a scene inside a group needs its world position.
    let x = source.metadata.x + source.metadata.width + 40
    let y = source.metadata.y
    let parent = source.parent_id
    const visited = new Set<string>([source.id])
    while (parent && !visited.has(parent)) {
      visited.add(parent)
      const node = view.nodes.find((n) => n.id === parent)
      if (!node) break
      x += node.metadata.x
      y += node.metadata.y
      parent = node.parent_id
    }
    const size = defaultNodeSize('core.image')
    dropFiles([file], x + size.width / 2, y + size.height / 2)
  }
  // Filling one empty node takes the same path: local preview now, a fill
  // edit once staged. It is its own undo group; undo cancels the upload.
  function uploadIntoNode(n: api.CanvasNode, file: File) {
    const kind = n.metadata.type_key.slice(5) as MediaKind
    const group = `import_${crypto.randomUUID()}`
    showLocal(n.id, file, kind)
    importGroups.current.set(group, {
      nodes: [n.id],
      created: false,
      edits: editCount.current,
      fills: 0,
    })
    pendingFills.current.set(group, { nodes: [n.id], edits: editCount.current })
    uploads.start([file], () => ({ kind: 'staged' }), group, [n.id], canvasID)
  }
  function showLocal(nodeID: string, file: File, kind: MediaKind) {
    const entry = localMedia.set(nodeID, file, kind)
    void readMediaSize(entry.url, kind).then((size) => {
      if (size) localMedia.patch(nodeID, size)
    })
  }
  function uploadToNode(id: string, kind: MediaKind) {
    if (!uploads.capabilities || uploads.capabilitiesError) {
      setMediaError(uploads.capabilitiesError || '媒体上传暂不可用')
      return
    }
    const input = nodeFileInput.current
    if (!input) return
    const accept = mediaFileAccept(uploads.capabilities, kind)
    if (!accept) {
      setMediaError('当前未启用此类媒体上传')
      return
    }
    nodeUploadTarget.current = { id, kind, canvasID }
    input.accept = accept
    input.click()
  }
  function nodeFileChosen(files: File[]) {
    const target = nodeUploadTarget.current
    nodeUploadTarget.current = null
    if (!target || target.canvasID !== latestCanvasIDRef.current) return
    const currentView = latestViewRef.current
    const n = currentView?.nodes.find((node) => node.id === target.id)
    if (!n || !currentView || !files.length || !uploads.capabilities) return
    const file = files[0]!
    const classified = classifyFile(file, uploads.capabilities, target.kind)
    if ('error' in classified) {
      setMediaError(classified.error)
      return
    }
    setMediaError('')
    uploadIntoNode(n, file)
  }
  function uploadFileToNode(id: string, file: File) {
    const n = view?.nodes.find((v) => v.id === id)
    if (!n || !view || !uploads.capabilities) return
    const kind = n.metadata.type_key.slice(5) as MediaKind
    const classified = classifyFile(file, uploads.capabilities, kind)
    if ('error' in classified) {
      setMediaError(classified.error)
      return
    }
    setMediaError('')
    uploadIntoNode(n, file)
  }
  async function downloadNode(id: string) {
    const n = view?.nodes.find((n) => n.id === id)
    if (!n?.content) return
    try {
      await downloadMedia(n.content, n.metadata.title || n.id)
    } catch (e) {
      setLocalError(errorMessage(e))
    }
  }
  // Several selected assets land in one batch so the queue sends one command:
  // a horizontal row centred on the drop point (or the visible centre).
  function addAssets(
    dropped: api.Asset[],
    x?: number,
    y?: number,
  ): Promise<boolean> {
    if (!view || !editable) return Promise.resolve(false)
    if (hasPoseAsset(dropped)) {
      setCopyNotice(posePlacementNotice)
      return Promise.resolve(false)
    }
    if (hasAssemblyAsset(dropped)) {
      setCopyNotice(assemblyPlacementNotice)
      return Promise.resolve(false)
    }
    const live = dropped.filter((a) => !a.unavailable)
    const usable = live.filter(isCanvasAsset)
    if (!usable.length) {
      if (live.length) setCopyNotice('模型只能放进 3D 场景')
      return Promise.resolve(false)
    }
    const at =
      x === undefined || y === undefined
        ? (viewCenter.current?.() ?? { x: 80, y: 80 })
        : { x, y }
    const gap = 40
    const x0 =
      at.x - ((usable.length - 1) * (NODE_WIDTH + gap)) / 2 - NODE_WIDTH / 2
    const ids = usable.map(() => `cwnode_${crypto.randomUUID()}`)
    const preview: Record<string, api.Content> = {}
    for (const [i, asset] of usable.entries())
      if (asset.content) preview[ids[i]!] = asset.content
    setRedoStack([])
    return stage(
      {
        kind: 'actions',
        preview,
        actions: assetActions(usable, ids, (i, asset) => ({
          x: x0 + i * (NODE_WIDTH + gap),
          y: at.y - defaultNodeSize(`core.${asset.kind}`).height / 2,
        })),
      },
      { select: ids },
    )
  }
  function addAsset(asset: api.Asset, x?: number, y?: number): Promise<boolean> {
    return addAssets([asset], x, y)
  }
  const assetRef = (a: api.Asset) => ({
    asset_id: a.id,
    expected_asset_revision: a.revision,
    content_revision_id: a.content_revision_id,
  })
  // 空节点直接用这份素材，不另建节点；节点没有名称时沿用素材名。
  function fillNode(id: string, asset: api.Asset) {
    if (asset.kind === 'pose') return setCopyNotice(posePlacementNotice)
    if (asset.kind === 'assembly') return setCopyNotice(assemblyPlacementNotice)
    const n = view?.nodes.find((v) => v.id === id)
    if (
      !n ||
      n.content ||
      asset.unavailable ||
      n.metadata.type_key !== `core.${asset.kind}`
    )
      return
    setRedoStack([])
    void stage(
      {
        kind: 'actions',
        preview: asset.content ? { [id]: asset.content } : undefined,
        titles: { [id]: asset.title },
        actions: [
          { type: 'fill_from_asset', node_id: id, asset: assetRef(asset) },
        ],
      },
      { select: [id] },
    )
  }
  // 参考节点统一竖排在目标节点左侧并自动向左避让已有节点。
  function referenceColumnOrigin(target: api.CanvasNode, heights: number[]) {
    const gap = 32
    const column =
      heights.reduce((sum, h) => sum + h, 0) +
      gap * Math.max(0, heights.length - 1)
    const top = target.metadata.y + target.metadata.height / 2 - column / 2
    const others = (view?.nodes ?? []).filter(
      (n) =>
        n.id !== target.id &&
        n.metadata.type_key !== 'core.group' &&
        !n.parent_id,
    )
    const hit = (x: number) =>
      others.some(
        (n) =>
          n.metadata.x < x + NODE_WIDTH + 24 &&
          n.metadata.x + n.metadata.width + 24 > x &&
          n.metadata.y < top + column + 24 &&
          n.metadata.y + n.metadata.height + 24 > top,
      )
    let x = target.metadata.x - NODE_WIDTH - 100
    for (let i = 0; i < 8 && hit(x); i++) x -= NODE_WIDTH + 60
    return { x, top, gap }
  }
  // 从节点内直接上传本机文件作为参考：立即创建媒体节点并连线到目标节点，同时保持目标节点选中。
  function uploadReferenceFiles(
    targetID: string,
    files: File[],
    framesOnly: boolean,
  ) {
    const target = view?.nodes.find((n) => n.id === targetID)
    if (!view || view.id !== canvasID || !target || panelBaseDisabled || !files.length) return
    if (!uploads.capabilities || uploads.capabilitiesError) {
      setMediaError(uploads.capabilitiesError || '媒体上传暂不可用')
      return
    }
    let accepted: { file: File; kind: MediaKind }[] = []
    if (framesOnly) {
      const file = files[0]!
      const classified = classifyFile(file, uploads.capabilities, 'image')
      if ('error' in classified) {
        setMediaError(classified.error)
        return
      }
      accepted = [{ file, kind: 'image' }]
    } else {
      const plan = importPlan(files, uploads.capabilities)
      uploads.reject(plan.rejected)
      if (!plan.accepted.length) return
      accepted = plan.accepted
    }
    setMediaError('')
    const heights = accepted.map(({ kind }) =>
      kind === 'image' || kind === 'video'
        ? NODE_WIDTH
        : defaultNodeSize(`core.${kind}`).height,
    )
    const { x, top, gap } = referenceColumnOrigin(target, heights)
    const ids = accepted.map(() => `cwnode_${crypto.randomUUID()}`)
    const group = `import_${crypto.randomUUID()}`
    setRedoStack([])
    accepted.forEach(({ file, kind }, i) => showLocal(ids[i]!, file, kind))
    let y = top
    const actions: api.GraphAction[] = []
    for (const [i, { file, kind }] of accepted.entries()) {
      actions.push({
        type: 'add_node',
        node_id: ids[i]!,
        type_key: `core.${kind}`,
        title: fileTitle(file.name),
        x,
        y,
      })
      y += heights[i]! + gap
    }
    for (const id of ids) {
      actions.push({
        type: 'connect_reference',
        source_node_id: id,
        target_node_id: targetID,
        source_port: 'output',
        target_port: 'reference',
        role: 'reference',
      })
    }
    void stage(
      { kind: 'actions', changeGroupID: group, actions },
      { select: [targetID] },
    )
    importGroups.current.set(group, {
      nodes: ids,
      created: true,
      edits: editCount.current,
      fills: 0,
    })
    uploads.start(
      accepted.map((a) => a.file),
      () => ({ kind: 'staged' }),
      group,
      ids,
      canvasID,
    )
    setCopyNotice(
      framesOnly
        ? '已添加首尾帧图片并连接到视频节点'
        : `已上传并连接 ${accepted.length} 个参考`,
    )
  }
  function openReferenceUpload(
    targetID: string,
    options: { framesOnly: boolean; multiple: boolean },
  ) {
    if (!uploads.capabilities || uploads.capabilitiesError) {
      setMediaError(uploads.capabilitiesError || '媒体上传暂不可用')
      return
    }
    const input = refFileInput.current
    if (!input) return
    const accept = options.framesOnly
      ? mediaFileAccept(uploads.capabilities, 'image')
      : (['image', 'video', 'audio'] as const)
          .map((kind) => mediaFileAccept(uploads.capabilities!, kind))
          .filter(Boolean)
          .join(',')
    if (!accept) {
      setMediaError('当前未启用此类媒体上传')
      return
    }
    refUploadTarget.current = { id: targetID, framesOnly: options.framesOnly, canvasID }
    input.accept = accept
    input.multiple = options.multiple
    input.click()
  }
  // 为节点选参考：素材竖排在目标左侧并连线；左边已有节点就继续往左让。
  function pickReferences(
    targetID: string,
    list: api.Asset[],
    options: { insertMention?: boolean } = {},
  ) {
    const target = view?.nodes.find((n) => n.id === targetID)
    if (!view || !target || !queue || !editable) return
    if (hasPoseAsset(list)) return setCopyNotice(posePlacementNotice)
    if (hasAssemblyAsset(list)) return setCopyNotice(assemblyPlacementNotice)
    const picked = list.filter(isCanvasAsset).filter(
      (asset) => asset.kind !== 'character' || acceptsCharacterReference(target.metadata.type_key),
    )
    if (!picked.length) return
    const heights = picked.map((a) => {
      const m = a.content?.media?.find((x) => x.role === 'original')
      return (a.kind === 'image' || a.kind === 'video') && m?.width && m.height
        ? (NODE_WIDTH * m.height) / m.width
        : a.kind === 'image' || a.kind === 'video'
          ? NODE_WIDTH
          : defaultNodeSize(`core.${a.kind}`).height
    })
    const { x, top, gap } = referenceColumnOrigin(target, heights)
    const ids = picked.map(() => `cwnode_${crypto.randomUUID()}`)
    const preview: Record<string, api.Content> = {}
    let y = top
    const actions: api.GraphAction[] = []
    for (const [i, a] of picked.entries()) {
      if (a.content) preview[ids[i]!] = a.content
      actions.push({
        type: 'add_node',
        node_id: ids[i]!,
        type_key: `core.${a.kind}`,
        title: a.title,
        x,
        y,
        asset: assetRef(a),
      })
      y += heights[i]! + gap
    }
    for (const id of ids)
      actions.push({
        type: 'connect_reference',
        source_node_id: id,
        target_node_id: targetID,
        source_port: 'output',
        target_port: 'reference',
        role: 'reference',
      })
    closeLibrary()
    setRedoStack([])
    const shouldMention = options.insertMention !== false
    const originCanvasID = view.id
    const originQueue = queue
    void stage({ kind: 'actions', preview, actions }, { select: [targetID] })
      .then(async (ok) => {
        if (!ok || !shouldMention || latestCanvasIDRef.current !== originCanvasID) return
        const currentView = latestViewRef.current
        if (!currentView || currentView.id !== originCanvasID) return
        const latestTarget = currentView.nodes.find((n) => n.id === targetID)
        if (!latestTarget) return
        // 即使选材期间关闭输入框或同画布切选他节点，引用仍按原目标最新草稿基线写入。
        const key = `prompt:${originCanvasID}:${targetID}`
        const latestSaved = effectiveNodePrompt(
          latestTarget,
          originQueue.getConfirmedPrompt(key),
        )
        const base =
          originQueue.value.drafts[key]?.prompt ??
          promptFromNode(currentView, { ...latestTarget, prompt: latestSaved })
        const missing = ids.filter(
          (id) => !base.text.includes(mentionToken(id)),
        )
        const next = {
          ...base,
          read_set: [],
          text: [base.text.trimEnd(), ...missing.map(mentionToken)]
            .filter(Boolean)
            .join(' '),
        }
        await originQueue.updateDraft(key, {
          kind: 'text',
          title: next.model_key,
          value: next.text,
          prompt: next,
        })
        if (latestCanvasIDRef.current === originCanvasID) {
          setReferenceRequest({ seq: ++referenceSeq.current, targetID, ids })
        }
      })
      .catch((e) => setLocalError(errorMessage(e)))
    setCopyNotice(`已连接 ${picked.length} 个参考`)
  }
  function openLibraryTask(task: LibraryTask) {
    setLibraryTask(task)
    setPanelTab('assets')
    setLibraryOpen(true)
  }
  // 工具轨的「节点树」「资产库」：没开就打开到该标签，开在该标签就收起，开在另一标签就切过去。
  function togglePanel(tab: PanelTab) {
    if (libraryOpen && (panelTab === tab || !canvasID)) {
      closeLibrary()
      return
    }
    // 节点树不能和资产库任务同时进行：切过去即取消任务。
    if (tab === 'canvas') setLibraryTask(null)
    setPanelTab(tab)
    setLibraryOpen(true)
  }
  function closeLibrary() {
    setLibraryTask(null)
    setLibraryOpen(false)
  }
  // 节点存回资产库：同一内容已在库里时只追加归类，不重复建资产。
  async function saveNodes(ids: string[], groupID: string | null) {
    if (!view) return
    const selectedNodes = ids.map(id => view.nodes.find(n => n.id === id))
    if (selectedNodes.some(n => n && layeredAssetSource(n)?.source_pending)) {
      setCopyNotice('所选图像中有底图尚未载入，请打开图像编辑器，等待底图保存后再存入资产库')
      return
    }
    const nodes = selectedNodes.filter(
      (n): n is api.CanvasNode =>
        !!n &&
        (!!n.content || (!!layeredAssetSource(n)?.revision && !n.document_trashed)) &&
        n.capabilities.actions.includes('save_to_library'),
    )
    if (!nodes.length) {
      setCopyNotice('这些节点还没有内容，无法存入资产库')
      return
    }
    let fresh = 0,
      filed = 0
    for (const n of nodes) {
      const ok = await perform(
        '/assets/from-canvas-node',
        {
          canvas_id: view.id,
          node_id: n.id,
          expected_data_revision: n.data_revision,
          expected_document_revision: layeredAssetSource(n)?.revision,
          target: {
            title:
              n.metadata.title ||
              (n.content?.kind === 'text' ? '文字素材' : '未命名素材'),
            group_ids: groupID ? [groupID] : [],
          },
        },
        undefined,
        (result) => {
          if (
            result &&
            typeof result === 'object' &&
            'reused' in result &&
            result.reused
          )
            filed++
          else fresh++
        },
      )
      if (!ok) return
    }
    const where = groupID
      ? `「${catalog.groups.find((g) => g.id === groupID)?.name ?? '分组'}」`
      : '资产库'
    setCopyNotice(
      fresh
        ? `已存入${where} ${fresh} 项${filed ? `，${filed} 项已在库中，已归入` : ''}`
        : `已归入${where}`,
    )
  }
  function editInline(n: api.CanvasNode) {
    const request = ++inlineRequest.current
    const key = `node:${canvasID}:${n.id}`
    const existing = queue?.value.drafts[key]
    const base: Draft = existing ?? {
      kind: n.metadata.type_key === 'core.link' ? 'link' : 'text',
      title: n.metadata.title,
      value: contentText(n.content?.payload),
      dataRevision: n.data_revision,
      contentRevision: n.data.content_revision_id,
    }
    setInlineEditing({
      id: n.id,
      draft: existing || !n.content?.truncated ? base : null,
      previousDraft: existing,
    })
    if (!existing && n.content?.truncated && n.data.content_revision_id)
      void api
        .read<api.Content>(
          `/content-revisions/${encodeURIComponent(n.data.content_revision_id)}`,
        )
        .then((content) => {
          if (inlineRequest.current === request)
            setInlineEditing({
              id: n.id,
              draft: { ...base, value: contentText(content.payload) },
            })
        })
        .catch((error: unknown) => {
          if (inlineRequest.current === request) {
            setInlineEditing(null)
            setActionError(errorMessage(error))
          }
        })
  }
  useEffect(() => {
    const p = pendingPrefill.current
    if (!p || !queue || !view || !canvasID) return
    const n = view.nodes.find((v) => v.id === p.id)
    if (!n) return
    pendingPrefill.current = null
    const key = `prompt:${canvasID}:${n.id}`
    if (queue.value.drafts[key]) return
    const latestSaved = effectiveNodePrompt(n, queue.getConfirmedPrompt(key))
    const prompt = {
      ...promptFromNode(view, { ...n, prompt: latestSaved }),
      text: p.text,
    }
    void queue
      .updateDraft(key, {
        kind: 'text',
        title: prompt.model_key,
        value: prompt.text,
        prompt,
      })
      .catch((e: unknown) => setLocalError(errorMessage(e)))
  })
  // 新建文本节点后直接进入卡片内编辑（PRD CV-53）。
  useEffect(() => {
    const id = pendingTextEdit.current
    if (!id || !editable) return
    const n = view?.nodes.find((v) => v.id === id)
    if (!n) return
    pendingTextEdit.current = null
    editInline(n)
  })
  function saveNode(
    content: api.ContentDraft,
    reapply?: api.CanvasNode,
    inlineDraft?: Draft,
    inlineID?: string,
  ) {
    const draft = inlineDraft ?? queue?.value.drafts[nodeKey] ?? full
    const node = view?.nodes.find((n) => n.id === (inlineID ?? selected))
    const saveKey = `node:${canvasID}:${node?.id ?? ''}`
    if (
      !editable ||
      !view ||
      !node ||
      !draft ||
      (reapply && reapply.id !== node.id)
    )
      return
    if (
      !reapply &&
      (node.data_revision !== draft.dataRevision ||
        node.data.content_revision_id !== draft.contentRevision)
    ) {
      setCompare({ content, node: structuredClone(node), inlineDraft })
      return
    }
    setRedoStack([])
    void stage(
      {
        kind: 'actions',
        actions: [
          ...(!inlineDraft && draft.title !== node.metadata.title
            ? [
                {
                  type: 'update_metadata' as const,
                  node_id: node.id,
                  title: draft.title,
                  intent: node.metadata.intent,
                },
              ]
            : []),
          {
            type: 'replace_content',
            node_id: node.id,
            payload: content.payload,
          },
        ],
      },
      { draftKey: saveKey },
    )
    setInlineEditing(null)
    setEditing(false)
  }
  const activeProject =
    canvas?.id === canvasID
      ? {
          id: canvas.project_id,
          name: canvas.project_name,
          revision: canvas.project_revision,
        }
      : undefined
  useEffect(() => {
    const previous = document.title
    document.title = `${canvas?.project_name ?? (canvasID ? '创作画布' : '个人资产库')} · 创意空间`
    return () => {
      document.title = previous
    }
  }, [canvas?.project_name, canvasID])
  // v6 单键快捷键：V 选择 / H 平移 / T I O 新建文字、图片、视频（落在视口中心）。
  // 画布编辑走本机 outbox，不被资产库/项目请求占用的单通道阻塞。
  const workspaceRef = useRef<HTMLElement>(null)
  const focusSceneEditor = useCallback(() => {
    workspaceRef.current
      ?.querySelector<HTMLElement>('.cc-scene-editor, .cc-image-editor')
      ?.focus({ preventScroll: true })
  }, [])
  const shortcutsLive = !!view && editable && !editingFullscreen
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (editingFullscreen) return
      const t = e.target
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        !(t instanceof HTMLElement) ||
        t.isContentEditable ||
        t.closest(
          'input,textarea,select,[role="textbox"],[role="dialog"],[role="menu"],[aria-modal="true"]',
        )
      )
        return
      const k = e.key.toLowerCase()
      if (k === 'v') setPanMode(false)
      else if (k === 'h') setPanMode(true)
      else if (
        shortcutsLive &&
        (k === 't' || k === 'i' || k === 'o' || k === 'a')
      ) {
        const kind =
          k === 't' ? 'text' : k === 'i' ? 'image' : k === 'o' ? 'video' : 'audio'
        setAddRequest((v) => ({ seq: v.seq + 1, kind }))
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [editingFullscreen, shortcutsLive])
  const job = queue?.value.job
  const blockedOrigin = job ? jobOrigin(job, canvasID) : null
  const hasDraft = !!queue?.value.drafts[nodeKey]
  const needsRecovery = !!job && !queue?.busy && !loading
  const activeCanvasOutbox = outbox.filter((i) => i.canvasID === canvasID)
  const pendingCanvasIntents = activeCanvasOutbox.filter(
    (i) => i.state !== 'confirmed',
  )
  const idleBlockedJob = !!job && !queue?.busy
  // 输入许可与发送槽解耦：在线可编辑时允许在后台保存、落盘与快照追赶期间继续输入，
  // 仅在只读、离线、错误、加载或存在待人工处理阻塞任务时锁定输入。
  const panelBaseDisabled =
    !editable ||
    !online ||
    !queue ||
    !!storageError ||
    !!localError ||
    loading ||
    idleBlockedJob
  const panelAuthorityDisabled =
    panelBaseDisabled ||
    pendingCanvasIntents.length > 0 ||
    hasUnabsorbedState ||
    !!queue?.busy ||
    !!job
  const activePanelNodeID =
    node &&
    queue &&
    !inlineEditing &&
    selection.length <= 1 &&
    supportsPromptPanel(node)
      ? node.id
      : null
  // 汇总当前画布所有提示词草稿状态：
  // 1) 让顶部状态栏准确感知未发草稿与冲突（不再误亮「已保存」）；
  // 2) 为已切走卸载面板的节点在队列空闲后自动续存，杜绝孤立草稿。
  const queueDrafts = queue?.value.drafts
  const promptDraftSummary = useMemo(() => {
    const empty = {
      hasPendingDrafts: false,
      hasDraftConflict: false,
      detachedToClean: [] as string[],
      detachedToFlush: [] as Array<{
        key: string
        prompt: Prompt
        signature: string
      }>,
    }
    if (!queue || !queueDrafts || !view || view.id !== canvasID) return empty
    const prefix = `prompt:${canvasID}:`
    const nodesByID = new Map(view.nodes.map((n) => [n.id, n]))
    let hasPendingDrafts = false
    let hasDraftConflict = false
    const detachedToClean: string[] = []
    const detachedToFlush: Array<{
      key: string
      prompt: Prompt
      signature: string
    }> = []
    for (const [draftKey, draft] of Object.entries(queueDrafts)) {
      if (!draftKey.startsWith(prefix) || !draft.prompt) continue
      const nodeID = draftKey.slice(prefix.length)
      const targetNode = nodesByID.get(nodeID)
      if (!targetNode) continue
      void queueBusy
      const inFlight = queue.hasPendingPromptSave(draftKey)
      const confirmed = queue.getConfirmedPrompt(draftKey)
      const refs = connectedReferences(
        promptReferences(view, targetNode, draft.prompt, assets),
      )
      const allowed = new Set(
        refs.flatMap((r) => (r.sourceID ? [r.sourceID] : [])),
      )
      const evaluation = evaluatePromptDraft(targetNode, draft.prompt, allowed, {
        confirmed,
        inFlightSave: inFlight,
      })
      if (evaluation.conflict) {
        hasDraftConflict = true
        continue
      }
      if (evaluation.dirty || inFlight) {
        hasPendingDrafts = true
      }
      if (nodeID !== activePanelNodeID && !inFlight) {
        if (evaluation.equivalentToSaved) {
          detachedToClean.push(draftKey)
        } else if (evaluation.dirty) {
          const toSend: Prompt = {
            ...draft.prompt,
            text: evaluation.displayText,
            read_set: [],
          }
          const signature = JSON.stringify([
            toSend.expected_draft_revision,
            toSend.text,
            toSend.model_key,
            toSend.parameters,
            toSend.references,
          ])
          detachedToFlush.push({ key: draftKey, prompt: toSend, signature })
        }
      }
    }
    return {
      hasPendingDrafts,
      hasDraftConflict,
      detachedToClean,
      detachedToFlush,
    }
  }, [queue, queueDrafts, queueBusy, view, canvasID, assets, activePanelNodeID])
  const failedDetachedPromptSigs = useRef(new Map<string, string>())
  const detachedFlushInFlight = useRef(false)
  const [detachedFlushTick, setDetachedFlushTick] = useState(0)
  useEffect(() => {
    failedDetachedPromptSigs.current.clear()
  }, [canvasID])
  useEffect(() => {
    if (!queue || !canvasID) return
    for (const key of promptDraftSummary.detachedToClean) {
      if (!queue.hasPendingPromptSave(key)) {
        void queue.updateDraft(key, undefined).catch(() => {})
      }
    }
  }, [queue, canvasID, promptDraftSummary.detachedToClean])
  useEffect(() => {
    if (
      !queue ||
      !canvas ||
      canvas.id !== canvasID ||
      !editable ||
      !online ||
      storageError ||
      localError ||
      loading ||
      queue.busy ||
      queue.value.job ||
      hasUnabsorbedState ||
      pendingCanvasIntents.length > 0 ||
      detachedFlushInFlight.current
    )
      return
    const next = promptDraftSummary.detachedToFlush.find(
      (item) => failedDetachedPromptSigs.current.get(item.key) !== item.signature,
    )
    if (!next) return
    detachedFlushInFlight.current = true
    const originCanvasID = canvasID
    const originCanvas = latestCanvasRef.current ?? canvas
    const wirePayload: Prompt = {
      ...next.prompt,
      expected_topology_revision: originCanvas.topology_revision,
      read_set: graphReadSet(originCanvas),
    }
    const draftSnapshot: Draft = {
      kind: 'text',
      title: next.prompt.model_key,
      value: next.prompt.text,
      prompt: next.prompt,
    }
    void queue
      .enqueue(
        `/canvases/${encodeURIComponent(originCanvasID)}/commands`,
        wirePayload,
        next.key,
        undefined,
        draftSnapshot,
      )
      .then((result) => {
        failedDetachedPromptSigs.current.delete(next.key)
        handlePromptSaved(originCanvasID)
        const minRevision = revisionFromResult(result)
        void refreshForCanvas(originCanvasID, {
          mode: 'background',
          minRevision,
        })
      })
      .catch(() => {
        failedDetachedPromptSigs.current.set(next.key, next.signature)
      })
      .finally(() => {
        detachedFlushInFlight.current = false
        setDetachedFlushTick((n) => n + 1)
      })
  }, [
    queue,
    canvas,
    canvasID,
    editable,
    online,
    storageError,
    localError,
    loading,
    queueBusy,
    hasQueueJob,
    hasUnabsorbedState,
    pendingCanvasIntents.length,
    promptDraftSummary.detachedToFlush,
    detachedFlushTick,
    handlePromptSaved,
    refreshForCanvas,
  ])
  const status = canvasID
    ? saveStatus({
        canvasID,
        outbox,
        job,
        busy: !!queue?.busy,
        online,
        comparing: !!compare,
        confirmedOnce: confirmedCanvas === canvasID,
        hasPendingDrafts: promptDraftSummary.hasPendingDrafts,
        hasDraftConflict: promptDraftSummary.hasDraftConflict,
      })
    : 'idle'
  const showNotice = !!(
    syncError ||
    nodeError ||
    actionError ||
    storageError ||
    localError ||
    imageSyncNotice ||
    lockConflict ||
    !online ||
    needsRecovery ||
    copyNotice
  )
  return (
    <main
      ref={workspaceRef}
      style={{ '--shelf-width': `${libraryWidth}px` } as CSSProperties}
      className={`cc-workspace ${!canvasID ? 'is-library' : ''} ${libraryOpen ? 'has-library' : ''}`}
    >
      {canvasID && (
        <AgentPanel
          key={canvasID}
          account={account}
          canvasID={canvasID}
          canvas={view}
          open={agentOpen}
          onOpenChange={setAgentOpen}
          parked={editingFullscreen && agentParked}
          onParkedBlur={focusSceneEditor}
          onStateChange={setAgentState}
          selection={maximized ? [] : selection}
          canvasFocus={maximized ? null : selection.length === 1 ? selection[0] : null}
          imageRunControl={imageRunControl}
          editingSceneID={maximized?.typeKey === 'core.scene' ? maximized.id : null}
          catalog={agentCatalog}
          onReloadCatalog={reloadAgentCatalog}
          quickIntent={quickIntent}
          onConsumeQuickIntent={(id) =>
            setQuickIntent((old) => (old?.id === id ? null : old))
          }
          onEditCharacter={setEditingCharacter}
          onPlaceCharacter={(asset) => addAsset(asset)}
        />
      )}
      <header className="cc-header">
        <Link
          className="cc-home"
          to="/creative"
          aria-label="返回创意空间"
          title="返回创意空间"
        >
          <ArrowLeft size={16} />
        </Link>
        {activeProject ? (
          <button
            className="cc-project-name"
            aria-label="项目菜单"
            aria-haspopup="menu"
            aria-expanded={projectMenu}
            onClick={() => setProjectMenu(!projectMenu)}
          >
            <h1>{activeProject.name}</h1>
            <ChevronDown size={14} />
          </button>
        ) : (
          <h1 className="cc-project-name">个人资产库</h1>
        )}
        {canvas?.archived && <span className="cc-header-note">已归档</span>}
        {status !== 'idle' && (
          <span
            className="cc-save-state"
            role="status"
            data-state={status}
          >
            {saveStatusText[status]}
          </span>
        )}
        {hostHolding && <span className="cc-scene-host" role="status">{hostHolding}</span>}
        {canvasID && <AgentConnectionBadge signal={canvas} />}
        <span className="cc-header-sep" aria-hidden="true" />
        <button
          className="cc-home cc-theme-toggle"
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? '切换浅色画布' : '切换深色画布'}
          title={theme === 'dark' ? '切换浅色画布' : '切换深色画布'}
        >
          <ThemeGlyph theme={theme} size={16} />
        </button>
      </header>
      {projectMenu && activeProject && (
        <>
          <button
            className="cc-menu-dismiss"
            aria-label="关闭项目菜单"
            onClick={() => setProjectMenu(false)}
          />
          <div
            className="cc-menu cc-project-menu"
            role="menu"
            aria-label="项目"
          >
            <button
              role="menuitem"
              disabled={blocked || !canWrite}
              onClick={() => {
                setProjectMenu(false)
                setRename(activeProject)
              }}
            >
              <PencilLine size={16} />
              <span>重命名</span>
            </button>
            <Link role="menuitem" to="/creative/projects" onClick={extension?.openProjects ? (e) => {
              e.preventDefault()
              setProjectMenu(false)
              extension.openProjects?.()
            } : undefined}>
              <LayoutGrid size={16} />
              <span>所有项目</span>
            </Link>
            <span className="cc-menu-sep" />
            <button
              role="menuitem"
              className={canvas?.archived ? '' : 'is-danger'}
              disabled={blocked}
              onClick={() => {
                setProjectMenu(false)
                void perform(
                  `/projects/${activeProject.id}/${canvas?.archived ? 'restore' : 'archive'}`,
                  { expected_revision: activeProject.revision },
                )
              }}
            >
              {canvas?.archived ? (
                <ArchiveRestore size={16} />
              ) : (
                <Archive size={16} />
              )}
              <span>{canvas?.archived ? '恢复项目' : '归档项目'}</span>
            </button>
          </div>
        </>
      )}
      <nav className="cc-tool-rail" aria-label="创作工具">
        <button
          className="cc-add-tool"
          aria-label="新建节点"
          title="新建节点"
          aria-haspopup="menu"
          disabled={!editable || !view}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setAddRequest((v) => ({
              seq: v.seq + 1,
              anchor: { x: r.right + 8, y: r.top },
            }))
          }}
        >
          <Plus size={18} />
        </button>
        <span className="cc-rail-line" />
        <button
          aria-label="选择工具"
          title="选择 · V"
          aria-pressed={!panMode}
          onClick={() => setPanMode(false)}
        >
          <MousePointer2 size={18} strokeWidth={1.6} />
        </button>
        <button
          aria-label="移动画布"
          title="平移 · H / 中键 / 空格"
          aria-pressed={panMode}
          onClick={() => setPanMode(true)}
        >
          <Hand size={18} strokeWidth={1.6} />
        </button>
        <span className="cc-rail-line" />
        {canvasID && (
          <button
            aria-label="节点树"
            aria-pressed={libraryOpen && panelTab === 'canvas'}
            aria-controls="creative-library"
            title="节点树"
            disabled={!view}
            onClick={() => togglePanel('canvas')}
          >
            <ListTree size={18} strokeWidth={1.6} />
          </button>
        )}
        <button
          aria-label="资产库"
          aria-pressed={libraryOpen && (panelTab === 'assets' || !canvasID)}
          aria-controls="creative-library"
          title="资产库"
          onClick={() => togglePanel('assets')}
        >
          <Library size={18} strokeWidth={1.6} />
        </button>
        <button
          aria-label="画布快捷键"
          title="快捷键"
          onClick={() => setHelp(true)}
        >
          <CircleHelp size={18} strokeWidth={1.6} />
        </button>
      </nav>
      {(showNotice || mediaError) && (
        <section className="cc-save-status" aria-live="polite">
          {mediaError && (
            <p role="alert">
              {mediaError}{' '}
              <button className="btn" onClick={() => setMediaError('')}>
                知道了
              </button>
            </p>
          )}
          {copyNotice && (
            <p>
              {copyNotice}{' '}
              <button className="btn" onClick={() => setCopyNotice('')}>
                知道了
              </button>
            </p>
          )}
          {imageSyncNotice && (
            <p role="status">
              {imageSyncNotice}{' '}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const pending = pendingImageApplyRef.current
                  if (pending?.canvasID === canvasID && pending.minRevision) {
                    void refreshForCanvas(canvasID, {
                      mode: 'explicit',
                      minRevision: pending.minRevision,
                    }).then((res) => {
                      if (res.status === 'synced') {
                        updatePendingImageApply(null)
                        setImageSyncNotice('')
                      }
                    })
                  } else {
                    setImageSyncNotice('')
                    refresh()
                  }
                }}
              >
                重新同步
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setImageSyncNotice('')}
              >
                知道了
              </button>
            </p>
          )}
          {lockConflict && (
            <div role="alert">
              <p>{lockConflict.message}</p>
              {!lockConflict.waiting && (
                <button
                  type="button"
                  className="btn"
                  onClick={lockConflict.continueWaiting}
                >
                  继续等待接管原草稿
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={lockConflict.openFreshSession}
              >
                以独立新标签页打开（保留原草稿）
              </button>
            </div>
          )}
          {!online && <span>当前离线 · 输入仍保留在本机</span>}
          {(syncError ||
            nodeError ||
            actionError ||
            storageError ||
            localError) && (
            <p role="alert">
              {syncError ||
                nodeError ||
                actionError ||
                storageError ||
                localError}{' '}
              <button
                className="btn"
                onClick={() => {
                  setActionError('')
                  retryNode()
                  refresh()
                  if (localError && queue)
                    void queue
                      .update(queue.value)
                      .then(() => setLocalError(''))
                      .catch((e: unknown) => setLocalError(errorMessage(e)))
                }}
              >
                重试
              </button>
            </p>
          )}
          {needsRecovery && job && (
            <div>
              <p>
                {blockedOrigin?.kind === 'other-canvas'
                  ? '【另一张画布】'
                  : blockedOrigin?.kind === 'projects' ||
                      blockedOrigin?.kind === 'workspace'
                    ? '【项目工作区】'
                    : '【当前画布】'}
                {job.state === 'rejected'
                  ? job.message || '保存被拒绝，请查看原因并关闭处理。'
                  : job.path === '/projects'
                    ? '首页新建项目请求尚未确认，请前往首页恢复以保留项目跳转。'
                    : '上次请求未能确认，请查询并恢复原请求后继续。'}
              </p>
              {blockedOrigin?.kind === 'other-canvas' && (
                <Link
                  className="btn"
                  to={`/creative/canvases/${encodeURIComponent(blockedOrigin.canvasID)}`}
                >
                  前往原画布
                </Link>
              )}
              {blockedOrigin?.kind === 'projects' && (
                <Link
                  className="btn"
                  to={job.path === '/projects' ? '/creative' : '/creative/projects'}
                >
                  {job.path === '/projects' ? '前往首页恢复' : '前往项目工作区'}
                </Link>
              )}
              {blockedOrigin?.kind === 'workspace' && (
                <Link
                  className="btn"
                  to={
                    job.path.startsWith('/asset')
                      ? '/creative/library'
                      : '/creative/projects'
                  }
                >
                  {job.path.startsWith('/asset') ? '前往资产库' : '前往项目工作区'}
                </Link>
              )}
              {job.state === 'rejected' ? (
                <button
                  className="btn"
                  disabled={queue?.busy}
                  onClick={() => {
                    const targetCanvasID = jobCanvasID(job)
                    void queue
                      ?.dismissRejected()
                      .then(() => {
                        if (
                          !targetCanvasID ||
                          targetCanvasID === latestCanvasIDRef.current
                        )
                          refresh()
                      })
                      .catch((e: unknown) => setLocalError(errorMessage(e)))
                  }}
                >
                  {job.draftKey
                    ? '关闭被拒绝的请求，保留草稿'
                    : '放弃被拒绝的请求'}
                </button>
              ) : (
                job.path !== '/projects' && (
                  <button
                    className="btn"
                    disabled={queue?.busy}
                    onClick={() => void retry()}
                  >
                    查询并恢复原请求
                  </button>
                )
              )}
            </div>
          )}
        </section>
      )}
      <div className="cc-layout">
        <LibraryDrawer
          hidden={!libraryOpen}
          tick={tick}
          task={libraryTask}
          canPlace={!!view && editable}
          onPlace={(list) => addAssets(list)}
          onFill={(asset) => {
            if (libraryTask?.kind !== 'fill') return
            const id = libraryTask.nodeID
            closeLibrary()
            fillNode(id, asset)
          }}
          onPick={(list) => {
            if (libraryTask?.kind === 'pick')
              pickReferences(libraryTask.nodeID, list, {
                insertMention: libraryTask.insertMention,
              })
          }}
          onClose={closeLibrary}
          tab={canvasID ? panelTab : 'assets'}
          onTab={setPanelTab}
          outline={
            canvasID && view ? (
              <NodeOutline
                key={canvasID}
                nodes={view.nodes}
                pending={pendingNodes}
                selection={selection}
                editable={editable}
                active={libraryOpen && panelTab === 'canvas'}
                onSelect={(ids, reveal) => {
                  onSelection(ids)
                  if (!reveal) return
                  // 窄屏的抽屉从底部盖住大半个画布：点一行就收起抽屉再定位，
                  // 搜索和筛选留着，再打开还在。
                  if (window.matchMedia(narrowLayout).matches) closeLibrary()
                  revealNode.current?.(reveal)
                }}
                onRename={(id, title) => {
                  const n = view.nodes.find((v) => v.id === id)
                  if (n)
                    graphActions([
                      {
                        type: 'update_metadata',
                        node_id: id,
                        title,
                        intent: n.metadata.intent,
                      },
                    ])
                }}
              />
            ) : undefined
          }
          onWidth={setLibraryWidth}
          onAssets={setAssets}
          onCatalog={setCatalog}
        />
        <section
          className="cc-stage"
          aria-label="创作画布"
          data-sync={
            outbox.some(
              (i) => i.canvasID === canvasID && i.state !== 'confirmed',
            ) || hasUnabsorbedState
              ? 'pending'
              : 'idle'
          }
        >
          {view && view.id === canvasID ? (
            <>
              <CanvasRoot key={view.id} covered={editingFullscreen}>
                <CanvasView
                  account={account}
                  canvas={view}
                  selected={selected}
                  selection={selection}
                  onSelection={onSelection}
                  onActions={graphActions}
                  onMoveSelection={moveSelection}
                  onUndo={() => reverseChange()}
                  onRedo={() => reverseChange(true)}
                  canUndo={history.canUndo || fillUploading}
                  canRedo={history.canRedo}
                  onNotice={setCopyNotice}
                  onSelect={(id) => {
                    setSelected(id)
                  }}
                  onCreated={(id, kind, prompt) => {
                    if (kind === 'text') pendingTextEdit.current = id
                    else {
                      if (prompt) pendingPrefill.current = { id, text: prompt }
                      focusPrompt(id)
                    }
                  }}
                  onFocusPrompt={focusPrompt}
                  draftRatios={draftRatios}
                  onEdit={(id) => {
                    setSelected(id)
                    const n = view.nodes.find((n) => n.id === id)
                    if (n?.metadata.type_key === 'core.scene' && n.data.document_id && extension?.inspectScene) {
                      extension.inspectScene(n)
                      return
                    }
                    if (
                      n &&
                      ['internal.document', 'core.scene', 'core.layered_image', extension?.typeKey].includes(
                        n.metadata.type_key,
                      ) &&
                      n.data.document_id
                    ) {
                      setMaximized({
                        id: n.data.document_id,
                        typeKey: n.metadata.type_key,
                        libraryOpen,
                        nodeID: n.id,
                      })
                      setLibraryOpen(false)
                      return
                    }
                    if (
                      n &&
                      ![
                        'core.text',
                        'core.link',
                        'core.image',
                        'core.video',
                        'core.audio',
                      ].includes(n.metadata.type_key)
                    )
                      return
                    // Empty media nodes upload through the explicit upload action.
                    if (
                      n &&
                      isMediaKind(n.metadata.type_key.slice(5)) &&
                      !n.content
                    )
                      return
                    if (
                      !n ||
                      !editable ||
                      !n.capabilities.actions.includes('edit') ||
                      n.status.content_state === 'unavailable'
                    )
                      return
                    if (
                      ['core.text', 'core.link'].includes(n.metadata.type_key)
                    ) {
                      onSelection([id])
                      editInline(n)
                    } else setEditing(true)
                  }}
                  inlineContent={
                    inlineEditing
                      ? {
                          nodeID: inlineEditing.id,
                          draft: inlineEditing.draft,
                          disabled: !editable,
                          onChange: (d) =>
                            writeDraft(
                              `node:${canvasID}:${inlineEditing.id}`,
                              d,
                            ),
                          onSave: (d) =>
                            saveNode(
                              {
                                kind: d.kind,
                                payload: payload(d.kind, d.value),
                              },
                              undefined,
                              d,
                              inlineEditing.id,
                            ),
                          onCancel: (original) => {
                            if (queue) {
                              const key = `node:${canvasID}:${inlineEditing.id}`
                              const drafts = { ...queue.value.drafts }
                              if (inlineEditing.previousDraft)
                                drafts[key] = original
                              else delete drafts[key]
                              void queue
                                .update({ ...queue.value, drafts })
                                .catch((error: unknown) =>
                                  setLocalError(errorMessage(error)),
                                )
                            }
                            inlineRequest.current++
                            setInlineEditing(null)
                          },
                        }
                      : undefined
                  }
                  onPickFiles={(x, y) => {
                    canvasFileTarget.current = { x, y }
                    canvasFileInput.current?.click()
                  }}
                  onOpenLibrary={() => {
                    setLibraryTask(null)
                    setPanelTab('assets')
                    setLibraryOpen(true)
                  }}
                  addRequest={addRequest}
                  panMode={panMode}
                  disabled={!editable || editingImage}
                  moveDisabled={!canMove || editingImage}
                  assets={assets}
                  onDropAsset={addAsset}
                  onDropAssets={addAssets}
                  onDropFiles={(files, x, y) => void dropFiles(files, x, y)}
                  onUploadToNode={uploadToNode}
                  onDownload={(id) => void downloadNode(id)}
                  onSaveToLibrary={(id) => {
                    setEditorSaveRevision(undefined)
                    setSavingNode(view.nodes.find((n) => n.id === id) ?? null)
                  }}
                  onSaveNodes={(ids, groupID) => void saveNodes(ids, groupID)}
                  onSaveNodesAsk={setSavingMany}
                  onCreateCharacter={setCharacterViews}
                  onGenerateCharacterSheet={
                    characterSheetSkill && canvas && !canvas.archived
                      ? (contentRevisionID, contentTitle) => {
                          setQuickIntent({
                            id: crypto.randomUUID(),
                            canvasID,
                            skillID: characterSheetSkill.skill_id,
                            skillVersionID: characterSheetSkill.skill_version_id,
                            skillDisplayName: characterSheetSkill.display_name,
                            skillVersionNumber:
                              characterSheetSkill.version_number,
                            contentRevisionID,
                            contentTitle,
                            text: '生成角色设定图',
                          })
                          setAgentOpen(true)
                        }
                      : undefined
                  }
                  onFillNode={fillNode}
                  onUploadFileToNode={uploadFileToNode}
                  onLibraryFill={(id, kind) => {
                    const n = view.nodes.find((v) => v.id === id)
                    if (!n || !isMediaKind(kind)) return
                    openLibraryTask({
                      kind: 'fill',
                      nodeID: id,
                      mediaKind: kind,
                      title: n.metadata.title || '节点',
                    })
                  }}
                  onPickReferences={(id) => {
                    const n = view.nodes.find((v) => v.id === id)
                    if (n)
                      openLibraryTask({
                        kind: 'pick',
                        allowCharacter: acceptsCharacterReference(n.metadata.type_key),
                        nodeID: id,
                        title: n.metadata.title || '节点',
                      })
                  }}
                  centerRef={viewCenter}
                  revealRef={revealNode}
                  focusNodesRef={focusNodes}
                  onDraggingChange={setNodeDragging}
                  onPreview={(nodeID, revision) =>
                    setPreview({ nodeID, revision })
                  }
                  onMove={(n, x, y) => moveSelection([{ node: n, x, y }])}
                  onBeforeImageApply={handleBeforeImageApply}
                  onImageApplyStarted={handleImageApplyStarted}
                  onImageEditApplied={handleImageEditApplied}
                  onImageApplyFinished={handleImageApplyFinished}
                  onRefreshCanvas={handleRefreshCanvas}
                  onRefineImage={(sourceNode) => {
                    if (!editable || !sourceNode.content?.id) return
                    const original = sourceNode.content.media?.find((m) => m.role === 'original')
                    const width =
                      original?.width && original.width >= 1 && original.width <= 20000
                        ? original.width
                        : 1920
                    const height =
                      original?.height && original.height >= 1 && original.height <= 20000
                        ? original.height
                        : 1080
                    const id = `cwnode_${crypto.randomUUID()}`
                    pendingOpenLayeredImage.current = id
                    graphActions([
                      {
                        type: 'add_node',
                        node_id: id,
                        type_key: 'core.layered_image',
                        title: sourceNode.metadata.title
                          ? `${sourceNode.metadata.title}（精修）`
                          : '图像文档',
                        x: sourceNode.metadata.x + sourceNode.metadata.width + 48,
                        y: sourceNode.metadata.y,
                        document_options: {
                          canvas: { width, height, ppi: 72, color_space: 'srgb8' },
                          source_origin: {
                            canvas_id: canvasID,
                            node_id: sourceNode.id,
                            initial_content_revision_id: sourceNode.content.id,
                          },
                        },
                      },
                    ])
                    onSelection([id])
                    setSelected(id)
                  }}
                />
                {/* 只在单选支持提示词的节点时出现：多选、文字编辑中、分组、角色卡、场景等不显示。 */}
                {node &&
                  queue &&
                  !inlineEditing &&
                  selection.length <= 1 &&
                  !extension?.hideGeneration &&
                  supportsPromptPanel(node) && (
                    <NodeGenerationPanel
                      key={`${canvasID}:${node.id}`}
                      canvas={view}
                      node={node}
                      queue={queue}
                      assets={assets}
                      dragging={nodeDragging}
                      leftInset={libraryOpen ? libraryWidth + 80 : 64}
                      disabled={panelBaseDisabled}
                      actionDisabled={panelAuthorityDisabled}
                      refresh={refreshActivePanelCanvas}
                      onPromptSaved={handlePromptSaved}
                      onPickReferences={(opts) =>
                        openLibraryTask({
                          kind: 'pick',
                          allowCharacter:
                            opts?.allowCharacter ??
                            acceptsCharacterReference(node.metadata.type_key),
                          mediaKind: opts?.mediaKind,
                          maxSelect: opts?.maxSelect,
                          insertMention: opts?.insertMention,
                          slotLabel: opts?.slotLabel,
                          nodeID: node.id,
                          title: node.metadata.title || '节点',
                        })
                      }
                      onUploadReferences={(opts) =>
                        openReferenceUpload(node.id, opts)
                      }
                      onUploadReferenceFiles={(files, opts) =>
                        uploadReferenceFiles(node.id, files, opts.framesOnly)
                      }
                      onConnectNode={(sourceNodeID) =>
                        graphActions([
                          {
                            type: 'connect_reference',
                            source_node_id: sourceNodeID,
                            target_node_id: node.id,
                            source_port: 'output',
                            target_port: 'reference',
                            role: 'reference',
                          },
                        ])
                      }
                      referenceRequest={referenceRequest}
                      onReferencesInserted={() => setReferenceRequest(null)}
                      focusRequest={promptFocus}
                      onFocused={clearPromptFocus}
                      onDisconnect={(edgeID) =>
                        graphActions([
                          { type: 'disconnect_reference', edge_id: edgeID },
                        ])
                      }
                      onResizeNode={(nodeID, width, height) =>
                        graphActions([
                          { type: 'resize_node', node_id: nodeID, width, height },
                        ])
                      }
                    />
                  )}
              </CanvasRoot>
            </>
          ) : (
            <div className="cc-canvas-empty">
              <h2>{syncError ? '画布暂时没有打开' : '正在打开画布…'}</h2>
            </div>
          )}
        </section>
        {editing && node && (
          <StudioDialog title="编辑节点" onClose={() => setEditing(false)}>
            {draft ? (
              <>
                <p className="cc-muted">
                  {hasDraft
                    ? '已恢复本机草稿，保存前会检查服务端版本。'
                    : '此处修改不会改变原资产或其他节点。'}
                </p>
                <ContentForm
                  key={node.id}
                  draft={draft}
                  disabled={
                    !!storageError ||
                    !!localError ||
                    !canEditLocal ||
                    node.status.content_state === 'unavailable'
                  }
                  submitDisabled={!editable}
                  onChange={(d) => writeDraft(nodeKey, d)}
                  label="保存到节点"
                  onSave={(content) => saveNode(content)}
                />
                {hasDraft && (
                  <button
                    className="btn"
                    disabled={blocked}
                    onClick={() => setDiscard(nodeKey)}
                  >
                    放弃本机修改
                  </button>
                )}
              </>
            ) : (
              <p>正在读取完整正文…</p>
            )}
          </StudioDialog>
        )}
      </div>
      {extension && view && (!maximized || maximized.typeKey === extension.typeKey) && (
        <extension.Panel
          key={`ext-${canvasID}`}
          canvas={view}
          active={maximized}
          selection={selection}
          focus={(ids, fit) => focusNodes.current?.(ids, fit)}
          refresh={(ids) => {
            if (ids?.length) pendingExportFocus.current = { canvasID, ids, select: false }
            void refreshCanvas.current()
          }}
          open={(node, marker) => {
            if (!node.data.document_id) return
            setCanvasMarker(maximized ? undefined : marker)
            setReturnTo(maximized ? { entry: maximized, marker } : null)
            setMaximized({
              id: node.data.document_id,
              nodeID: node.id,
              typeKey: node.metadata.type_key,
              libraryOpen: maximized?.libraryOpen ?? libraryOpen,
            })
            setLibraryOpen(false)
          }}
          close={() => {
            setLibraryOpen(maximized?.libraryOpen ?? libraryOpen)
            setMaximized(null)
            void refreshCanvas.current()
          }}
          agentOpen={agentOpen}
          setAgent={setAgentOpen}
          agentState={agentState}
        />
      )}
      {extension && maximized?.typeKey === extension.typeKey ? null : maximized?.typeKey === 'core.scene' ? (
        <Suspense
          fallback={
            <section className="cc-maximized-document cc-surface" aria-label="3D 场景">
              <div className="cc-document-body" role="status">
                <p>正在加载 3D 编辑器…</p>
              </div>
            </section>
          }
        >
          <SceneEditor
            ModelPicker={extension?.ModelPicker}
            ShotAction={extension?.ShotAction}
            initialMarkerID={returnTo?.marker ?? canvasMarker}
            returnLabel={returnTo ? '返回策划' : canvasMarker ? '返回画布' : undefined}
            documentID={maximized.id}
            canvasID={canvasID}
            sceneNodeID={maximized.nodeID}
            host={sceneHost.launcher}
            agentOpen={agentOpen}
            onToggleAgent={(next) => setAgentOpen((prev) => (typeof next === 'boolean' ? next : !prev))}
            onAgentParkedChange={setAgentParked}
            agentState={agentState}
            hostHolding={hostHolding}
            onSaveModel={setSavingModel}
            onPlaceScreenshot={placeScreenshot}
            onExported={(nodeIDs) => {
              if (nodeIDs.length) pendingExportFocus.current = { canvasID, ids: nodeIDs, select: false }
              void refreshCanvas.current()
            }}
            onFocusExportedNodes={(nodeIDs) => {
              pendingExportFocus.current = { canvasID, ids: nodeIDs, select: true }
              setSavingModel(null)
              setReturnTo(null)
              setCanvasMarker(undefined)
              setLibraryOpen(maximized.libraryOpen)
              setMaximized(null)
              void refreshCanvas.current()
            }}
            libraryTick={sceneLibraryTick}
            onClose={() => {
              setSavingModel(null)
              setCanvasMarker(undefined)
              if (returnTo) setAgentParked(false)
              setLibraryOpen(returnTo ? false : maximized.libraryOpen)
              setMaximized(returnTo?.entry ?? null)
              setReturnTo(null)
              if (extension) void refreshCanvas.current()
            }}
          />
        </Suspense>
      ) : maximized?.typeKey === 'core.layered_image' ? (
        <Suspense
          fallback={
            <section className="cc-maximized-document cc-surface" aria-label="分层图像编辑器">
              <div className="cc-document-body" role="status">
                <p>正在加载分层图像编辑器…</p>
              </div>
            </section>
          }
        >
          <LayeredImageEditor
            libraryTick={imageLibraryTick}
            onSaveToLibrary={(revision) => {
              setEditorSaveRevision(revision)
              setSavingNode(view?.nodes.find(n => n.id === maximized.nodeID) ?? null)
            }}
            jobHost={sceneHost.launcher}
            imageRun={imageRun}
            composer={imageRunControl?.composer}
            key={`${account}:${maximized.id}`}
            documentID={maximized.id}
            canvasID={canvasID}
            nodeID={maximized.nodeID}
            canvasNodes={view?.nodes ?? []}
            documentNode={view?.nodes.find((n) => n.id === maximized.nodeID)}
            agentOpen={agentOpen}
            onToggleAgent={(next) =>
              setAgentOpen((prev) => (typeof next === 'boolean' ? next : !prev))
            }
            onAgentParkedChange={setAgentParked}
            agentState={agentState}
            onRenameNode={(title) => {
              const target = view?.nodes.find((n) => n.id === maximized.nodeID)
              if (target) {
                graphActions([
                  {
                    type: 'update_metadata',
                    node_id: target.id,
                    title,
                    intent: target.metadata.intent,
                  },
                ])
              }
            }}
            onPreviewPublished={() => {
              void refreshCanvas.current()
            }}
            onExported={(exportedNodeID) => {
              pendingExportFocus.current = { canvasID, ids: [exportedNodeID], select: false }
              void refreshCanvas.current()
            }}
            onFocusExportedNode={(exportedNodeID) => {
              pendingExportFocus.current = { canvasID, ids: [exportedNodeID], select: true }
              setLibraryOpen(maximized.libraryOpen)
              setMaximized(null)
              void refreshCanvas.current()
            }}
            onClose={() => {
              setLibraryOpen(maximized.libraryOpen)
              setMaximized(null)
            }}
          />
        </Suspense>
      ) : (
        maximized && (
          <DocumentView
            id={maximized.id}
            onClose={() => {
              setLibraryOpen(maximized.libraryOpen)
              setMaximized(null)
            }}
          />
        )
      )}
      <input
        ref={nodeFileInput}
        type="file"
        hidden
        aria-label="选择节点媒体文件"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          nodeFileChosen(files)
        }}
      />
      <input
        ref={canvasFileInput}
        type="file"
        hidden
        multiple
        aria-label="选择要放入画布的文件"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          const { x, y } = canvasFileTarget.current
          if (files.length) void dropFiles(files, x, y)
        }}
      />
      <input
        ref={refFileInput}
        type="file"
        hidden
        aria-label="上传参考媒体文件"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          const target = refUploadTarget.current
          refUploadTarget.current = null
          if (target && target.canvasID === latestCanvasIDRef.current && files.length)
            uploadReferenceFiles(target.id, files, target.framesOnly)
        }}
      />
      <UploadTray
        items={uploads.items}
        onRetry={uploads.retry}
        onDismiss={uploads.dismiss}
      />
      {preview &&
        !editingCharacter &&
        (() => {
          const n = view?.nodes.find((n) => n.id === preview.nodeID)
          if (!n) return null
          if (
            n.metadata.type_key === 'core.character' &&
            n.status.content_state !== 'unavailable' &&
            characterOf(n.content)
          ) {
            return (
              <CharacterNodeViewer
                key={n.id}
                node={n}
                disabled={!editable || blocked || !online || hasUnabsorbedState}
                onUpdateVersion={(nodeID, revisionID) =>
                  graphActions([
                    {
                      type: 'update_character',
                      node_id: nodeID,
                      content_revision_id: revisionID,
                    },
                  ])
                }
                onEditCharacter={(asset) => {
                  setPreview(null)
                  setEditingCharacter(asset)
                }}
                onClose={() => setPreview(null)}
              />
            )
          }
          return n.content && isMediaKind(n.metadata.type_key.slice(5)) ? (
            <MediaPreview
              images={previewScope.images}
              initialRevision={preview.revision}
              content={n.content}
              kind={n.metadata.type_key.slice(5)}
              title={n.metadata.title || '媒体节点'}
              canvasID={canvasID}
              nodeID={n.id}
              dataRevision={`${n.data_revision}:${view?.revision}`}
              selectedVersion={n.data.selected_version_id}
              disabled={!editable || blocked || !online || hasUnabsorbedState}
              onSelectVersion={(id) =>
                graphActions([
                  { type: 'select_version', node_id: n.id, version_id: id },
                ])
              }
              onClose={() => setPreview(null)}
            />
          ) : null
        })()}
      {characterViews && (
        <CharacterDialog
          account={account}
          views={characterViews}
          catalog={catalog}
          onSaved={() => {
            setCharacterViews(null)
            refresh()
            notifyCanvasInvalidate()
            setCopyNotice('角色卡已存入资产库')
          }}
          onClose={() => setCharacterViews(null)}
        />
      )}
      {editingCharacter && (
        <CharacterDialog
          key={`${editingCharacter.id}:${editingCharacter.revision}`}
          account={account}
          asset={editingCharacter}
          catalog={catalog}
          onSaved={() => {
            setEditingCharacter(null)
            refresh()
            notifyCanvasInvalidate()
            setCopyNotice('角色卡已存为新版本')
          }}
          onClose={() => setEditingCharacter(null)}
        />
      )}
      {savingNode && view && (
        <StudioDialog
          title="存入个人资产库"
          onClose={() => setSavingNode(null)}
        >
          <form
            className="cc-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const data = new FormData(e.currentTarget)
              const title = String(data.get('title') ?? '').trim()
              if (!title) {
                setActionError('请填写资产名称')
                return
              }
              const groupID = String(data.get('group') ?? '')
              let reused = false
              void perform(
                '/assets/from-canvas-node',
                {
                  canvas_id: view.id,
                  node_id: savingNode.id,
                  expected_data_revision: savingNode.data_revision,
                  expected_document_revision: editorSaveRevision ?? layeredAssetSource(savingNode)?.revision,
                  target: { title, group_ids: groupID ? [groupID] : [] },
                },
                undefined,
                (result) => {
                  reused = !!(
                    result &&
                    typeof result === 'object' &&
                    'reused' in result &&
                    result.reused
                  )
                },
              ).then((ok) => {
                if (!ok) return
                setSavingNode(null)
                if (editorSaveRevision) setImageLibraryTick(n => n + 1)
                const where = groupID
                  ? `「${catalog.groups.find((g) => g.id === groupID)?.name ?? '分组'}」`
                  : '资产库'
                setCopyNotice(
                  reused
                    ? `这份内容已在资产库中，已归入${where}`
                    : `已存入${where}`,
                )
              })
            }}
          >
            <p className="cc-muted">
              {savingNode.data.document_id
                ? '保留当前版本的全部图层。放入其他项目后可独立编辑，同一版本重复保存只追加归类。'
                : '固定当前节点内容为个人库资产；后续修改节点不会影响它。同一内容已在库中时只追加归类。'}
            </p>
            <label>
              资产名称
              <input
                className="input"
                name="title"
                defaultValue={savingNode.metadata.title || (savingNode.data.document_id ? '分层图像' : '')}
                maxLength={200}
                autoFocus
              />
            </label>
            <label>
              归入分组
              <GroupField groups={catalog.groups} />
            </label>
            {actionError && <p role="alert">{actionError}</p>}
            <button className="btn btn-primary" disabled={blocked}>
              保存资产
            </button>
          </form>
        </StudioDialog>
      )}
      {savingModel && (
        <SaveModelDialog
          key={
            savingModel.kind === 'assembly'
              ? `assembly:${savingModel.target.objectIDs.join(',')}`
              : savingModel.kind === 'material'
                ? `${savingModel.target.objectID}:${savingModel.target.slotID}`
                : savingModel.target.objectID
          }
          request={savingModel}
          groupField={<GroupField groups={catalog.groups} />}
          groupName={(id) =>
            catalog.groups.find((g) => g.id === id)?.name ?? '分组'
          }
          onSaved={(notice) => {
            setCopyNotice(notice)
            setSceneLibraryTick((n) => n + 1)
          }}
          onClose={() => setSavingModel(null)}
        />
      )}
      {savingMany && view && (
        <StudioDialog
          title="存入个人资产库"
          onClose={() => setSavingMany(null)}
        >
          <form
            className="cc-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const groupID = String(
                new FormData(e.currentTarget).get('group') ?? '',
              )
              const ids = savingMany
              setSavingMany(null)
              void saveNodes(ids, groupID || null)
            }}
          >
            <p className="cc-muted">
              已选 {savingMany.length} 项，有内容的节点各存为一份资产，名称取节点标题。
            </p>
            <label>
              归入分组
              <GroupField groups={catalog.groups} />
            </label>
            <button className="btn btn-primary" disabled={blocked}>
              保存资产
            </button>
          </form>
        </StudioDialog>
      )}
      {help && (
        <StudioDialog title="画布快捷键" onClose={() => setHelp(false)}>
          <dl className="cc-shortcuts">
            <dt>平移画布</dt>
            <dd>滚轮 / 中键拖动 / 未选中时按住空格拖动</dd>
            <dt>缩放画布</dt>
            <dd>Ctrl / ⌘ + 滚轮；⌘+ / ⌘- 放大缩小，⌘0 回到 100%，⇧1 适应画布</dd>
            <dt>全屏查看</dt>
            <dd>选中一张有内容的图片或视频后按空格</dd>
            <dt>编辑节点</dt>
            <dd>双击标题改名，双击文字节点编辑正文；失焦保存，Esc 取消</dd>
            <dt>右键菜单</dt>
            <dd>右键画布添加节点，右键节点、分组或连线查看操作</dd>
            <dt>添加节点</dt>
            <dd>双击画布空白处，或按 T / I / O / A 直接新建文字、图片、视频、音频</dd>
            <dt>选择 / 平移工具</dt>
            <dd>V / H</dd>
            <dt>适应画布</dt>
            <dd>Shift + 1</dd>
            <dt>打组 / 解组</dt>
            <dd>⌘ / Ctrl + G，按住 Shift 解组</dd>
            <dt>复制 / 撤销 / 重做</dt>
            <dd>⌘ / Ctrl + D / Z / Shift + Z</dd>
            <dt>断开参考</dt>
            <dd>双击参考连线</dd>
            <dt>微调节点</dt>
            <dd>选中节点后按方向键，按住 Shift 每次 10px</dd>
          </dl>
        </StudioDialog>
      )}
      {discard && (
        <ConfirmDialog
          title="放弃本机草稿？"
          body="只删除这份尚未保存的本机修改，服务器内容保持不变。"
          danger
          confirmLabel="放弃草稿"
          onCancel={() => setDiscard(null)}
          onConfirm={() => {
            if (!queue) return
            const drafts = { ...queue.value.drafts }
            delete drafts[discard]
            setDiscard(null)
            void queue
              .update({ ...queue.value, drafts })
              .catch((e: unknown) => setLocalError(errorMessage(e)))
          }}
        />
      )}
      {compare && (
        <ConfirmDialog
          title="节点已有新的内容"
          body={[
            '你的草稿仍保留。确认后将基于当前版本保存草稿，其他节点不受影响。',
            `当前内容：${compare.node.content ? contentText(compare.node.content.payload) : '空节点'}`,
          ]}
          confirmLabel="将草稿应用到当前版本"
          onCancel={() => setCompare(null)}
          onConfirm={() => {
            const content = compare
            setCompare(null)
            saveNode(
              content.content,
              content.node,
              content.inlineDraft,
              content.node.id,
            )
          }}
        />
      )}
      {rename && (
        <ConfirmDialog
          title="修改项目名称"
          body={`当前名称：${rename.name}`}
          requiredInput={{ label: '新名称', maxLength: 200 }}
          confirmLabel="保存名称"
          onCancel={() => setRename(null)}
          onConfirm={(name) => {
            setRename(null)
            void perform(`/projects/${rename.id}/rename`, {
              name,
              expected_revision: rename.revision,
            })
          }}
        />
      )}
    </main>
  )
}

// 存入资产库时选分组：表单照常从 FormData 读 group。
function GroupField({ groups }: { groups: api.Group[] }) {
  const [group, setGroup] = useState('')
  return (
    <Picker
      variant="field"
      label="归入分组"
      name="group"
      value={group}
      options={[
        { value: '', label: '不归类，只存入' },
        ...groupOptions(groups),
      ]}
      onChange={setGroup}
    />
  )
}
