import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { createPortal } from 'react-dom'
import { useStore, useViewport } from '@xyflow/react'
import type { components } from '../../api/schema'
import * as api from './api.ts'
import { graphActionReadSet, graphReadSet, worldPoint } from './graph.ts'
import { errorMessage, type SaveQueue } from './queue.ts'
import { localNodeIDs } from './outbox.ts'
import type { Draft } from './journal.ts'
import {
  revisionFromResult,
  type CanvasRefreshOptions,
  type CanvasRefreshResult,
} from './snapshotRefresh.ts'
import {
  activeGenerationMode,
  applyGenerationMode,
  assertGenerationSnapshot,
  defaultModelKeyForNode,
  eligibleCanvasReferenceNodes,
  effectiveNodePrompt,
  emptyNodePreviewSize,
  evaluatePromptDraft,
  executionLabel,
  framesReferenceAnalysis,
  generationParameterKeys,
  generationReadSet,
  generationSummary,
  parameterValue,
  selectedOption,
  promptFromNode,
  visibleParameters,
  type Execution,
  type Prompt,
  type Versions,
} from './generation.ts'
import { MediaFigure, useThumbnails } from './MediaView.tsx'
import { localMedia, useLocalMedia, useLocalMediaVersion } from './localMedia.ts'
import { characterOf } from '../assets/character.ts'
import {
  generationUnavailable,
  modelsForNode,
  refreshGenerationCatalog,
  useGenerationCatalog,
} from './generationCatalog.ts'
import {
  ArrowUp,
  AudioLines,
  ChevronDown,
  ChevronLeft,
  Clapperboard,
  Contact,
  FileText,
  History,
  Image as ImageIcon,
  LayoutGrid,
  LoaderCircle,
  MousePointerClick,
  Plus,
  SlidersHorizontal,
  Type,
  Upload,
  X,
} from 'lucide-react'
import Picker, { type PickerOption } from './Picker.tsx'
import GenerationParameters, { RatioGlyph } from './GenerationParameters.tsx'
import GenerationReference from './GenerationReference.tsx'
import CharacterProvenance from './CharacterProvenance.tsx'
import PromptEditor, { type PromptEditorHandle } from './PromptEditor.tsx'
import {
  connectedReferences,
  promptReferences,
} from './promptReferences.ts'
import { generationFailure, generationFailureText } from './labelMeta.ts'
import './generation.css'

export type ReferenceLibraryOptions = {
  mediaKind?: 'image' | 'video' | 'audio'
  maxSelect?: number
  allowCharacter?: boolean
  insertMention?: boolean
  slotLabel?: string
}

type Props = {
  leftInset: number
  canvas: api.Canvas
  node: api.CanvasNode
  queue: SaveQueue
  disabled: boolean
  actionDisabled?: boolean
  dragging: boolean
  assets: api.Asset[]
  refresh: (options?: CanvasRefreshOptions) => Promise<CanvasRefreshResult>
  onPromptSaved?: (canvasID: string) => void
  onPickReferences: (options?: ReferenceLibraryOptions) => void
  onUploadReferences?: (options: { framesOnly: boolean; multiple: boolean }) => void
  onUploadReferenceFiles?: (
    files: File[],
    options: { framesOnly: boolean },
  ) => void
  onConnectNode?: (sourceNodeID: string) => void
  onDisconnect: (edgeID: string) => void
  onResizeNode: (nodeID: string, width: number, height: number) => void
  referenceRequest: { seq: number; targetID: string; ids: string[] } | null
  onReferencesInserted: () => void
  /** 待处理的聚焦请求：面板解锁后才真正聚焦，随后由 onFocused 清掉。
   * generate 为真时是失败卡片上的重试，见下方重试 effect。 */
  focusRequest: { seq: number; nodeID: string; generate?: boolean } | null
  onFocused: () => void
}

const kindIcons = {
  text: Type,
  image: ImageIcon,
  video: Clapperboard,
  audio: AudioLines,
} as const

const canvasKindLabels: Record<string, string> = {
  'core.image': '图片',
  'core.video': '视频',
  'core.audio': '音频',
  'core.character': '角色卡',
  'core.text': '文本',
}

/** 首尾帧模式下的视觉槽位卡片（类似 TapNow 节点内首/尾帧缩略图卡）。 */
function FrameSlotCard({
  badge,
  sourceID,
  title,
  content,
  disabled,
  onMention,
  onRemove,
}: {
  badge: string
  sourceID?: string | null
  title: string
  content?: api.Content
  disabled: boolean
  onMention?: () => void
  onRemove?: () => void
}) {
  const local = useLocalMedia(sourceID ?? '')
  const card = characterOf(content)
  const isImage = content?.kind === 'image'
  return (
    <span className="cc-frame-card">
      <em className="cc-ref-frame-badge">{badge}</em>
      <button
        type="button"
        className="cc-frame-card-body"
        disabled={disabled && !!onMention}
        title={`${badge}：${title}`}
        aria-label={`${badge}：${title}`}
        onMouseDown={(e) => {
          if (onMention) e.preventDefault()
        }}
        onClick={onMention}
      >
        {isImage ? (
          <MediaFigure content={content} kind="image" title={title} interactiveRetry={false} />
        ) : !content && local?.kind === 'image' ? (
          <img src={local.url} alt={title} className="cc-frame-local-img" />
        ) : card ? (
          <Contact size={18} />
        ) : (
          <ImageIcon size={18} />
        )}
      </button>
      {onRemove && (
        <button
          type="button"
          className="cc-frame-card-remove"
          aria-label={`移除${badge}：${title}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <X size={10} />
        </button>
      )}
    </span>
  )
}

function CanvasPickerItem({
  candidate,
  onSelect,
}: {
  candidate: api.CanvasNode
  onSelect: () => void
}) {
  const local = useLocalMedia(candidate.id)
  const kind = candidate.metadata.type_key
  const title = candidate.metadata.title || canvasKindLabels[kind] || '节点'
  return (
    <button type="button" className="cc-ref-canvas-item" onClick={onSelect}>
      <span className="cc-ref-canvas-thumb">
        {candidate.content &&
        ['image', 'video'].includes(candidate.content.kind) ? (
          <MediaFigure
            interactiveRetry={false}
            content={candidate.content}
            kind={candidate.content.kind}
            title={title}
          />
        ) : !candidate.content && local?.kind === 'image' ? (
          <img src={local.url} alt={title} />
        ) : kind === 'core.character' ? (
          <Contact size={14} />
        ) : kind === 'core.audio' ? (
          <AudioLines size={14} />
        ) : kind === 'core.video' ? (
          <Clapperboard size={14} />
        ) : (
          <FileText size={14} />
        )}
      </span>
      <span className="cc-ref-canvas-title">{title}</span>
      <small>{canvasKindLabels[kind] ?? '节点'}</small>
    </button>
  )
}

// 本容器拥有读取与队列接线；展示表单只接收数据和回调。
// 版本从哪里来：人工放进节点的素材也是版本，生成不会让它从列表消失。
const versionOrigins: Record<string, string> = {
  generation: '生成',
  upload: '上传',
  asset: '资产库',
  copy: '复制',
}

export default function NodeGenerationPanel({
  leftInset,
  canvas,
  node,
  queue,
  disabled,
  actionDisabled = false,
  dragging,
  assets,
  refresh,
  onPromptSaved,
  onPickReferences,
  onUploadReferences,
  onUploadReferenceFiles,
  onConnectNode,
  onDisconnect,
  onResizeNode,
  referenceRequest,
  onReferencesInserted,
  focusRequest,
  onFocused,
}: Props) {
  const viewport = useViewport()
  const point = worldPoint(canvas.nodes, node.id)
  const renderedHeight = useStore(
    (state) =>
      state.nodes.find((n) => n.id === node.id)?.measured?.height ??
      node.metadata.height,
  )
  const key = `prompt:${canvas.id}:${node.id}`
  const confirmed = queue.getConfirmedPrompt(key)
  const effectiveSaved = effectiveNodePrompt(node, confirmed)
  const effectiveNode =
    effectiveSaved === node.prompt ? node : { ...node, prompt: effectiveSaved }
  const local = queue.value.drafts[key]?.prompt
  const rawPrompt = local ?? promptFromNode(canvas, effectiveNode)
  const references = promptReferences(canvas, node, rawPrompt, assets)
  const connected = connectedReferences(references)
  const allowed = new Set(
    connected.flatMap((r) => (r.sourceID ? [r.sourceID] : [])),
  )
  const inFlightPromptSave = queue.hasPendingPromptSave(key)
  const draftState = evaluatePromptDraft(node, local, allowed, {
    confirmed,
    inFlightSave: inFlightPromptSave,
  })
  const editor = useRef<PromptEditorHandle>(null)
  const insertedRequest = useRef(0)
  const mediaRefs = useMemo(
    () =>
      canvas.nodes.filter((n) =>
        canvas.edges.some(
          (e) => e.target_node_id === node.id && e.source_node_id === n.id,
        ),
      ),
    [canvas, node.id],
  )
  const thumbnails = useThumbnails(mediaRefs.map((n) => n.content))
  const { catalog, error: catalogError } = useGenerationCatalog()
  const defaultModelKey = defaultModelKeyForNode(effectiveNode, catalog)
  const prompt: Prompt = {
    ...rawPrompt,
    text: draftState.displayText,
    model_key: rawPrompt.model_key || defaultModelKey,
  }
  const [versions, setVersions] = useState<Versions | null>(null)
  const [execution, setExecution] = useState<Execution | null>(null)
  const [preview, setPreview] = useState<api.Content | null>(null)
  const [previewID, setPreviewID] = useState('')
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'prompt' | 'versions'>('prompt')
  const [reload, setReload] = useState(0)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const options = useRef<HTMLDivElement>(null)
  const optionsButton = useRef<HTMLButtonElement>(null)
  const [optionsPlace, setOptionsPlace] = useState<CSSProperties>()
  const [addRefMenu, setAddRefMenu] = useState<{
    slot: 'general' | 'first_frame' | 'last_frame'
    style: CSSProperties
    view: 'actions' | 'canvas'
  } | null>(null)
  const addRefMenuEl = useRef<HTMLDivElement>(null)
  const addRefAnchorEl = useRef<HTMLElement | null>(null)
  const [slotDragOver, setSlotDragOver] = useState<
    'first_frame' | 'last_frame' | null
  >(null)
  const localMediaVersion = useLocalMediaVersion()
  const mounted = useRef(true)
  const busyRef = useRef(false)
  const autoSaveFlight = useRef<
    Promise<{
      draftRevision: string
      canvasRevision: string | null
      syncedCanvas?: api.Canvas
    } | null> | null
  >(null)
  const failedSignature = useRef<string | null>(null)
  const lastSaved = useRef<{
    revision: string
    canvasRevision: string | null
    signature: string
    prompt: Prompt
    syncedCanvas?: api.Canvas
  } | null>(null)
  const path = `/canvases/${encodeURIComponent(canvas.id)}`
  const nodePath = `${path}/nodes/${encodeURIComponent(node.id)}`
  const executionID =
    node.status.active_execution_id ?? node.status.latest_execution_id
  const latestCanvasRef = useRef(canvas)
  latestCanvasRef.current = canvas
  const latestNodeRef = useRef(node)
  latestNodeRef.current = node
  const latestAssetsRef = useRef(assets)
  latestAssetsRef.current = assets
  const latestCatalogRef = useRef(catalog)
  latestCatalogRef.current = catalog
  const latestAllowedRef = useRef(allowed)
  latestAllowedRef.current = allowed
  const latestRefresh = useRef(refresh)
  latestRefresh.current = refresh
  const latestOnPromptSaved = useRef(onPromptSaved)
  latestOnPromptSaved.current = onPromptSaved
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const isPreviewNode = node.id.startsWith('pending:')
  // 新建节点的 add_node 尚未落库确认前，服务端还没有该节点记录；推迟 /versions 读取，
  // 待创建确认后自动拉取，避免瞬态 404「创意内容不存在」滞留在面板中。
  const isPendingCreation =
    isPreviewNode || localNodeIDs(queue.outbox).has(node.id)
  // 模型目录是账号级的共享数据，不在这里读；作品版本只在节点数据/版本/执行态变化时重读，
  // 避免纯提示词自动保存推进 canvas.revision 时重复打 /versions 请求。
  const versionsKey = `${node.data_revision}:${node.data.selected_version_id ?? ''}:${node.data.content_revision_id ?? ''}:${node.status.latest_execution_id ?? ''}:${node.status.apply_state ?? ''}`
  useEffect(() => {
    if (isPendingCreation) return
    const controller = new AbortController()
    void api
      .read<Versions>(`${nodePath}/versions`, controller.signal)
      .then((v) => {
        if (!controller.signal.aborted) {
          setVersions(v)
          setReadError('')
        }
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setReadError(errorMessage(e))
      })
    return () => controller.abort()
  }, [nodePath, versionsKey, reload, isPendingCreation])
  useEffect(() => {
    if (!executionID) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      try {
        const e = await api.read<Execution>(
          `${path}/executions/${encodeURIComponent(executionID)}`,
          controller.signal,
        )
        if (controller.signal.aborted) return
        setExecution(e)
        if (
          ['queued', 'running', 'reconciling'].includes(e.state) ||
          (e.state === 'succeeded' && e.apply_state === 'pending')
        ) {
          timer = setTimeout(
            () => {
              if (!document.hidden && navigator.onLine) void read()
              else timer = setTimeout(() => void read(), 10000)
            },
            e.state === 'reconciling' ? 15000 : 3000,
          )
        } else {
          await latestRefresh.current({ mode: 'background' })
        }
      } catch (e) {
        if (!controller.signal.aborted) setReadError(errorMessage(e))
      }
    }
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [executionID, path, reload])
  useEffect(() => {
    if (!previewID) return
    const controller = new AbortController()
    void api
      .read<api.Content>(
        `/content-revisions/${encodeURIComponent(previewID)}`,
        controller.signal,
      )
      .then((c) => {
        if (!controller.signal.aborted) setPreview(c)
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setReadError(errorMessage(e))
      })
    return () => controller.abort()
  }, [previewID, reload])

  useEffect(() => {
    if (!optionsOpen) return
    const close = (event: PointerEvent) => {
      // 参数里的下拉列表浮在工作区顶层，不在弹层的 DOM 里。
      if (
        event.target instanceof Element &&
        !options.current?.contains(event.target) &&
        !event.target.closest('.cc-picker-list')
      )
        setOptionsOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [optionsOpen])
  useEffect(() => {
    if (!addRefMenu) return
    const close = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !addRefMenuEl.current?.contains(event.target) &&
        !addRefAnchorEl.current?.contains(event.target)
      )
        setAddRefMenu(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [addRefMenu])
  useEffect(() => {
    setOptionsOpen(false)
    setAddRefMenu(null)
  }, [viewport.x, viewport.y, viewport.zoom])

  // 基于队列里最新的实时草稿或本机已确认基线做字段级更新，
  // 杜绝旧渲染闭包里的 prompt 覆盖刚刚被回执推进的 expected_draft_revision。
  function patchPrompt(mutator: (base: Prompt) => Prompt) {
    failedSignature.current = null
    const currentCanvas = latestCanvasRef.current
    const currentNode = latestNodeRef.current
    const currentEffective = effectiveNodePrompt(
      currentNode,
      queue.getConfirmedPrompt(key),
    )
    const base =
      queue.value.drafts[key]?.prompt ??
      promptFromNode(currentCanvas, {
        ...currentNode,
        prompt: currentEffective,
      })
    const fallbackModel = defaultModelKeyForNode(
      { metadata: currentNode.metadata, prompt: currentEffective },
      latestCatalogRef.current,
    )
    const seededBase =
      !base.model_key && fallbackModel
        ? { ...base, model_key: fallbackModel }
        : base
    const next = mutator(seededBase)
    const stored: Prompt = { ...next, read_set: [] }
    void queue
      .updateDraft(key, {
        kind: 'text',
        title: stored.model_key,
        value: stored.text,
        prompt: stored,
      })
      .catch((e: unknown) => {
        if (mounted.current) setError(errorMessage(e))
      })
    return stored
  }
  const { dirty, conflict, equivalentToSaved, needsCleanupOnGenerate } =
    draftState
  // 输入后撤回至有效已保存基线且无在途保存、未冲突时清理无差异草稿，
  // 防止误禁「复用参数」或点击生成多发空保存。
  const equivalentLocalSnapshot =
    local && equivalentToSaved && !conflict && !inFlightPromptSave
      ? JSON.stringify(local)
      : null
  useEffect(() => {
    if (!equivalentLocalSnapshot || queue.hasPendingPromptSave(key)) return
    const currentDraft = queue.value.drafts[key]
    if (!currentDraft?.prompt) return
    if (JSON.stringify(currentDraft.prompt) !== equivalentLocalSnapshot) return
    void queue
      .updateDraft(key, undefined)
      .catch((e: unknown) => {
        if (mounted.current) setError(errorMessage(e))
      })
  }, [equivalentLocalSnapshot, key, queue])

  const activeJob = queue.value.job
  const idleBlockedJob = !!activeJob && !queue.busy
  // 输入许可与发送许可解耦：本地编辑不依赖发送槽，仅在不可编辑、显式面板动作中、
  // 临时预览节点或存在需人工处理的阻塞任务时禁用输入，绝不在后台保存/落盘瞬间翻转 contentEditable。
  const editDisabled = disabled || busy || idleBlockedJob || isPreviewNode
  // 依赖权威状态的动作（生成、版本切换、删除、复用参数）与自动保存调度继续等待收敛。
  const authorityDisabled =
    editDisabled || actionDisabled || queue.busy || !!activeJob
  const hasUnconfirmedOutbox = queue.outbox.some(
    (i) => i.canvasID === canvas.id && i.state !== 'confirmed',
  )
  const promptSignature = JSON.stringify([
    prompt.expected_draft_revision,
    prompt.text,
    prompt.model_key,
    prompt.parameters,
    prompt.references,
  ])
  type SavedPromptResult = {
    draftRevision: string
    canvasRevision: string | null
    syncedCanvas?: api.Canvas
  }
  const persistPrompt = async (
    snapshot: Prompt,
    {
      refreshMode = 'background',
    }: { refreshMode?: 'none' | 'background' | 'explicit' } = {},
  ): Promise<SavedPromptResult> => {
    const originCanvasID = latestCanvasRef.current.id
    const currentCanvas = latestCanvasRef.current
    const sentRevision = snapshot.expected_draft_revision
    const signature = JSON.stringify([
      snapshot.expected_draft_revision,
      snapshot.text,
      snapshot.model_key,
      snapshot.parameters,
      snapshot.references,
    ])
    const wirePayload: Prompt = {
      ...snapshot,
      expected_topology_revision: currentCanvas.topology_revision,
      read_set: graphReadSet(currentCanvas),
    }
    const storedPrompt: Prompt = { ...snapshot, read_set: [] }
    const draftSnapshot: Draft = {
      kind: 'text',
      title: storedPrompt.model_key,
      value: storedPrompt.text,
      prompt: storedPrompt,
    }
    const result = await queue.enqueue(
      `${path}/commands`,
      wirePayload,
      key,
      undefined,
      draftSnapshot,
    )
    if (
      !result ||
      typeof result !== 'object' ||
      !('draft_revision' in result) ||
      typeof result.draft_revision !== 'string'
    )
      throw new Error('草稿保存结果待确认，请重新读取')
    const savedRevision = result.draft_revision
    const canvasRevision = revisionFromResult(result)
    const savedPromptCopy = structuredClone(storedPrompt)
    lastSaved.current = {
      revision: savedRevision,
      canvasRevision,
      signature,
      prompt: savedPromptCopy,
    }
    // SaveQueue.complete 已原子记录本机确认桥并推进继续编辑草稿的保存基线；仅在外部桩未推进时兜底。
    const pending = queue.value.drafts[key]
    if (
      pending?.prompt &&
      pending.prompt.expected_draft_revision === sentRevision
    ) {
      await queue.updateDraft(key, {
        ...pending,
        prompt: {
          ...pending.prompt,
          expected_draft_revision: savedRevision,
        },
      })
    }
    // 普通自动保存收到回执即更新保存状态并后台异步合并快照，不再把全图 GET 挡在打字与状态反馈路径上。
    latestOnPromptSaved.current?.(originCanvasID)
    let syncedCanvas: api.Canvas | undefined
    if (refreshMode === 'explicit') {
      const refreshed = await latestRefresh.current({
        mode: 'explicit',
        minRevision: canvasRevision,
      })
      if (refreshed.status === 'error') {
        throw refreshed.error instanceof Error
          ? refreshed.error
          : new Error(errorMessage(refreshed.error))
      }
      if (refreshed.status === 'synced' || refreshed.status === 'stale') {
        syncedCanvas = refreshed.canvas
        if (lastSaved.current?.revision === savedRevision) {
          lastSaved.current = { ...lastSaved.current, syncedCanvas }
        }
      }
    } else if (refreshMode === 'background') {
      void latestRefresh
        .current({
          mode: 'background',
          minRevision: canvasRevision,
        })
        .then((refreshed) => {
          if (
            (refreshed.status === 'synced' || refreshed.status === 'stale') &&
            lastSaved.current?.revision === savedRevision
          ) {
            lastSaved.current = {
              ...lastSaved.current,
              syncedCanvas: refreshed.canvas,
            }
          }
        })
    }
    return { draftRevision: savedRevision, canvasRevision, syncedCanvas }
  }
  const latestAutoSave = useRef({
    prompt,
    dirty,
    signature: promptSignature,
    blocked: authorityDisabled || conflict,
    persist: persistPrompt,
    canvasID: canvas.id,
  })
  latestAutoSave.current = {
    prompt,
    dirty,
    signature: promptSignature,
    blocked: authorityDisabled || conflict,
    persist: persistPrompt,
    canvasID: canvas.id,
  }
  const triggerAutoSave = () => {
    const current = latestAutoSave.current
    if (
      !current.dirty ||
      current.blocked ||
      busyRef.current ||
      autoSaveFlight.current ||
      queue.busy ||
      !!queue.value.job ||
      failedSignature.current === current.signature ||
      queue.outbox.some(
        (i) => i.canvasID === current.canvasID && i.state !== 'confirmed',
      )
    )
      return
    const run = current
      .persist(current.prompt)
      .then((saved) => {
        if (mounted.current) setError('')
        return saved
      })
      .catch((e: unknown) => {
        failedSignature.current = current.signature
        if (mounted.current) setError(errorMessage(e))
        return null
      })
      .finally(() => {
        if (autoSaveFlight.current === run) autoSaveFlight.current = null
      })
    autoSaveFlight.current = run
  }
  const triggerAutoSaveRef = useRef(triggerAutoSave)
  triggerAutoSaveRef.current = triggerAutoSave
  // 停止输入 600ms 后自动同步到服务端，无需手动点保存。
  useEffect(() => {
    if (
      !dirty ||
      authorityDisabled ||
      conflict ||
      hasUnconfirmedOutbox ||
      failedSignature.current === promptSignature
    )
      return
    const timer = setTimeout(() => triggerAutoSaveRef.current(), 600)
    return () => clearTimeout(timer)
  }, [dirty, authorityDisabled, conflict, hasUnconfirmedOutbox, promptSignature])
  // 切换选中节点或关闭面板时，把尚未落盘的草稿立即冲刷到服务端。
  useEffect(
    () => () => {
      triggerAutoSaveRef.current()
    },
    [],
  )
  // 新建节点在服务端确认前是锁定的；请求一直保留，解锁后再把焦点交给输入框。
  useEffect(() => {
    if (
      !focusRequest ||
      focusRequest.generate ||
      focusRequest.nodeID !== node.id ||
      editDisabled
    )
      return
    editor.current?.focus()
    onFocused()
  }, [focusRequest, node.id, editDisabled, onFocused])
  useEffect(() => {
    if (
      !referenceRequest ||
      referenceRequest.targetID !== node.id ||
      referenceRequest.seq === insertedRequest.current ||
      editDisabled ||
      !referenceRequest.ids.every((id) =>
        connected.some((r) => r.sourceID === id),
      )
    )
      return
    insertedRequest.current = referenceRequest.seq
    editor.current?.insertReferences(
      referenceRequest.ids.filter((id) => !prompt.text.includes(`@[${id}]`)),
    )
    onReferencesInserted()
  }, [
    referenceRequest,
    editDisabled,
    connected,
    prompt.text,
    node.id,
    onReferencesInserted,
  ])
  type ActResult = {
    minRevision?: string | null
    skipRefresh?: boolean
  }
  async function act(
    work: (autoSaved: SavedPromptResult | null) => Promise<ActResult | void>,
  ) {
    if (authorityDisabled || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const autoSaved = autoSaveFlight.current
        ? await autoSaveFlight.current
        : null
      const outcome = await work(autoSaved)
      if (mounted.current) {
        if (!outcome?.skipRefresh) {
          const refreshed = await latestRefresh.current({
            mode: 'explicit',
            minRevision: outcome?.minRevision ?? null,
          })
          if (refreshed.status === 'error' && mounted.current)
            setError(errorMessage(refreshed.error))
        }
        setReload((n) => n + 1)
      }
    } catch (e) {
      if (mounted.current) setError(errorMessage(e))
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }
  async function save(
    autoSaved: SavedPromptResult | null = null,
  ): Promise<SavedPromptResult> {
    // 等待自动保存结束后，必须基于最新已知画布与节点快照评估草稿，避免旧渲染闭包误报假冲突。
    let currentCanvas = latestCanvasRef.current
    for (const candidate of [autoSaved?.syncedCanvas, lastSaved.current?.syncedCanvas]) {
      if (
        candidate &&
        candidate.id === currentCanvas.id &&
        BigInt(candidate.revision) > BigInt(currentCanvas.revision)
      ) {
        currentCanvas = candidate
      }
    }
    const currentNode =
      currentCanvas.nodes.find((n) => n.id === node.id) ?? latestNodeRef.current
    const live = queue.value.drafts[key]?.prompt
    if (live) {
      const currentAllowed =
        currentCanvas === latestCanvasRef.current
          ? latestAllowedRef.current
          : new Set(
              connectedReferences(
                promptReferences(
                  currentCanvas,
                  currentNode,
                  live,
                  latestAssetsRef.current,
                ),
              ).flatMap((r) => (r.sourceID ? [r.sourceID] : [])),
            )
      const saved = lastSaved.current
      const liveConfirmed = queue.getConfirmedPrompt(key)
      const bridgedPrompt = effectiveNodePrompt(currentNode, liveConfirmed)
      // 优先以队列原子确认桥或刚完成的本机保存作为评估基线，避免快照滞后误报假冲突。
      const evalNode: Pick<api.CanvasNode, 'id' | 'prompt'> =
        bridgedPrompt &&
        (!saved || BigInt(bridgedPrompt.draft_revision) >= BigInt(saved.revision))
          ? { id: currentNode.id, prompt: bridgedPrompt }
          : saved &&
              live.expected_draft_revision === saved.revision &&
              (currentNode.prompt?.draft_revision ?? null) !== saved.revision
            ? {
                id: currentNode.id,
                prompt: {
                  draft_id: currentNode.prompt?.draft_id ?? '',
                  draft_revision: saved.revision,
                  action_key: saved.prompt.action_key,
                  model_key: saved.prompt.model_key,
                  text: saved.prompt.text,
                  parameters: saved.prompt.parameters,
                  references: saved.prompt.references.map((r, idx) => ({
                    id: `saved:${idx}`,
                    node_id: currentNode.id,
                    slot: r.slot,
                    ordinal: r.ordinal,
                    role: r.role,
                    source_node_id: r.source_node_id ?? null,
                    content_revision_id: r.content_revision_id ?? null,
                    revision: saved.revision,
                  })),
                },
              }
            : currentNode
      const liveEval = evaluatePromptDraft(evalNode, live, currentAllowed, {
        inFlightSave: queue.hasPendingPromptSave(key),
      })
      if (liveEval.conflict)
        throw new Error('提示词或参考关系已变化，请先核对本机草稿')
      if (liveEval.dirty || !evalNode.prompt) {
        const fallbackModel = defaultModelKeyForNode(
          { metadata: currentNode.metadata, prompt: evalNode.prompt },
          latestCatalogRef.current,
        )
        return persistPrompt(
          {
            ...live,
            model_key: live.model_key || fallbackModel,
            text: liveEval.displayText,
          },
          { refreshMode: 'none' },
        )
      }
      const currentDraft = queue.value.drafts[key]
      if (
        currentDraft?.prompt &&
        JSON.stringify(currentDraft.prompt) === JSON.stringify(live)
      ) {
        await queue.updateDraft(key, undefined)
      }
      return {
        draftRevision: evalNode.prompt.draft_revision,
        canvasRevision:
          liveConfirmed &&
          evalNode.prompt.draft_revision === liveConfirmed.draftRevision
            ? liveConfirmed.canvasRevision
            : saved && evalNode.prompt.draft_revision === saved.revision
              ? saved.canvasRevision
              : null,
      }
    }
    if (autoSaved) return autoSaved
    const liveConfirmed = queue.getConfirmedPrompt(key)
    if (liveConfirmed && !needsCleanupOnGenerate) {
      return {
        draftRevision: liveConfirmed.draftRevision,
        canvasRevision: liveConfirmed.canvasRevision,
      }
    }
    if (lastSaved.current?.signature === promptSignature)
      return {
        draftRevision: lastSaved.current.revision,
        canvasRevision: lastSaved.current.canvasRevision,
      }
    if (currentNode.prompt && !needsCleanupOnGenerate)
      return {
        draftRevision: currentNode.prompt.draft_revision,
        canvasRevision: null,
      }
    return persistPrompt(
      {
        ...prompt,
      },
      { refreshMode: 'none' },
    )
  }
  async function generate(
    autoSaved: SavedPromptResult | null = null,
  ): Promise<ActResult> {
    // 保留点击生成时的快照作为比较基线，防止生成前权威快照与所见版本漂移。
    const baseline = canvas
    const { draftRevision, canvasRevision } = await save(autoSaved)
    // 复用协调器返回并确认覆盖保存水位的权威快照，不再手写裸 api.read。
    const refreshed = await latestRefresh.current({
      mode: 'explicit',
      minRevision: canvasRevision,
    })
    if (!mounted.current || refreshed.status === 'aborted') {
      return { skipRefresh: true }
    }
    if (refreshed.status === 'deferred') {
      throw new Error('当前离线，无法获取最新画布状态，请联网后重试')
    }
    if (refreshed.status === 'error') {
      throw refreshed.error instanceof Error
        ? refreshed.error
        : new Error(errorMessage(refreshed.error))
    }
    if (refreshed.status === 'stale') {
      throw new Error('画布尚未同步到刚保存的版本，请稍后重试')
    }
    const fresh = refreshed.canvas
    const n = assertGenerationSnapshot(baseline, fresh, node.id, draftRevision)
    if (!n.prompt) throw new Error('提示词尚未保存')
    const value: components['schemas']['CreativeRequestExecutionPayload'] = {
      configuration_revision: model?.configuration_revision ?? '',
      node_id: n.id,
      action_key: 'gateway.generation',
      draft_revision: n.prompt.draft_revision,
      expected_data_revision: n.data_revision,
      read_set: generationReadSet(fresh, n.id),
    }
    const result = await queue.enqueue(`${path}/executions`, value)
    if (queue.value.job) return { skipRefresh: true }
    return { minRevision: revisionFromResult(result) }
  }
  async function versionAction(
    type: 'select_version' | 'delete_version',
    id: string,
    followLatest = false,
  ): Promise<ActResult> {
    const currentCanvas = latestCanvasRef.current
    const actions: api.GraphAction[] = [
      type === 'select_version'
        ? {
            type,
            node_id: node.id,
            version_id: id,
            follow_latest: followLatest,
          }
        : { type, node_id: node.id, version_id: id },
    ]
    const value: api.Command = {
      type: 'batch',
      expected_topology_revision: currentCanvas.topology_revision,
      read_set: graphActionReadSet(currentCanvas, actions),
      actions,
    }
    const result = await queue.enqueue(`${path}/commands`, value)
    if (queue.value.job) return { skipRefresh: true }
    return { minRevision: revisionFromResult(result) }
  }
  const models = modelsForNode(catalog, node)
  const model = models.find((m) => m.key === prompt.model_key)
  // 目录不再按节点清空，节点版本、归档等原因要显式挡住生成键。
  const unavailable = catalog ? generationUnavailable(catalog, canvas, node) : ''
  const unsupported = ![
    'core.text',
    'core.image',
    'core.video',
    'core.audio',
  ].includes(node.metadata.type_key)
  const state =
    execution?.execution_id === executionID
      ? execution.state
      : node.status.generation_state
  const failure = generationFailure(node.status)
  const canGenerate =
    !authorityDisabled &&
    !conflict &&
    !unsupported &&
    !unavailable &&
    !!model &&
    (!!prompt.text.trim() ||
      prompt.references.length > 0 ||
      canvas.edges.some((e) => e.target_node_id === node.id) ||
      canvas.node_inputs.some((r) => r.node_id === node.id))
  // 失败卡片上的重试：等面板解锁、模型目录到达后按当前提示词与连线再生成一次
  // （owner 2026-10-16）。生成不了（模型下架、提示词为空等）时只聚焦输入框，原因在面板里。
  useEffect(() => {
    if (
      !focusRequest?.generate ||
      focusRequest.nodeID !== node.id ||
      authorityDisabled ||
      (!catalog && !catalogError)
    )
      return
    onFocused()
    if (canGenerate && !node.status.active_execution_id) void act(generate)
    else editor.current?.focus()
  })
  const allGenerationFields = useMemo(
    () =>
      model?.parameters.filter(
        (f) =>
          (generationParameterKeys as readonly string[]).includes(f.key) &&
          f.options.length > 0,
      ) ?? [],
    [model],
  )
  const activeGenerationFields = useMemo(
    () => visibleParameters(allGenerationFields, prompt.parameters),
    [allGenerationFields, prompt.parameters],
  )
  const otherFields = useMemo(
    () =>
      visibleParameters(model?.parameters ?? [], prompt.parameters).filter(
        (f) => !allGenerationFields.includes(f),
      ),
    [model, allGenerationFields, prompt.parameters],
  )
  const activeMode = activeGenerationMode(
    allGenerationFields,
    prompt.parameters,
  )
  const isFramesMode = activeMode === 'frames'
  const modelOptions: PickerOption[] = [
    ...(prompt.model_key && !model
      ? [{ value: prompt.model_key, label: `${prompt.model_key}（不可用）`, disabled: true }]
      : []),
    ...models.map((m) => {
      const Icon = kindIcons[m.kind]
      return {
        value: m.key,
        label: m.label,
        description: m.description,
        icon: <Icon size={15} />,
      }
    }),
  ]
  function setParameter(field: (typeof otherFields)[number], raw: string) {
    try {
      const value = parameterValue(field, raw)
      patchPrompt((base) => {
        const parameters = { ...base.parameters }
        if (value === undefined) delete parameters[field.key]
        else parameters[field.key] = value
        return { ...base, parameters }
      })
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  const ratioField = activeGenerationFields.find((f) => f.key === 'aspect_ratio')
  const ratio = ratioField ? selectedOption(ratioField, prompt.parameters) : ''
  const parametersLabel =
    [
      generationSummary(allGenerationFields, prompt.parameters),
      ...otherFields.map((f) => {
        const value = prompt.parameters[f.key]
        return value === undefined ? '' : String(value)
      }),
    ]
      .filter(Boolean)
      .join(' · ') || '参数'
  // 首尾帧模式下，按画布既定参考顺序分析前两张类型确定的图片归属「首帧 / 尾帧」槽位。
  const frameState = useMemo(
    () =>
      framesReferenceAnalysis(isFramesMode, references, canvas.nodes, assets),
    [isFramesMode, references, canvas.nodes, assets],
  )
  const frameBadges = frameState.badges
  const uploadingNodeIDs = useMemo(() => {
    void localMediaVersion
    const ids = new Set<string>()
    for (const n of canvas.nodes) {
      if (localMedia.get(n.id)) ids.add(n.id)
    }
    return ids
  }, [canvas.nodes, localMediaVersion])
  const canvasRefCandidates = useMemo(() => {
    if (!addRefMenu) return []
    const framesOnly = addRefMenu.slot !== 'general'
    const remainingFrames = framesOnly
      ? Math.max(0, 2 - frameState.imageCount)
      : undefined
    return eligibleCanvasReferenceNodes(canvas, node, {
      framesOnly,
      remainingFrames,
      uploadingNodeIDs,
    })
  }, [addRefMenu, canvas, node, frameState.imageCount, uploadingNodeIDs])
  function openAddRefMenu(
    slot: 'general' | 'first_frame' | 'last_frame',
    anchor: HTMLElement,
  ) {
    if (addRefMenu?.slot === slot) {
      setAddRefMenu(null)
      return
    }
    addRefAnchorEl.current = anchor
    const rect = anchor.getBoundingClientRect()
    const menuWidth = Math.min(216, window.innerWidth - 16)
    const left = Math.max(
      8,
      Math.min(rect.left, window.innerWidth - menuWidth - 8),
    )
    // 为候选列表和返回键共同留出空间；靠近顶部时向下打开。
    const above = rect.top - 16
    const below = window.innerHeight - rect.bottom - 16
    const placement =
      above >= 270 || above >= below
        ? { bottom: window.innerHeight - rect.top + 8, maxHeight: above }
        : { top: rect.bottom + 8, maxHeight: below }
    setAddRefMenu({
      slot,
      view: 'actions',
      style: { left, ...placement, width: menuWidth },
    })
  }
  // 空图片/视频节点随比例调整预览高度，复用 outbox.nodeSizeLimits 钳位合法高度（>= 100），
  // 经 onResizeNode 走工作区 outbox 合并发送；模型参数保持原比例（如 4:1）。
  function fitEmptyNode(next: string) {
    const size = emptyNodePreviewSize(node, next)
    if (!size) return
    onResizeNode(node.id, size.width, size.height)
  }
  // 贴在节点下方 14px（PRD GN-01）。
  const panelTop = `clamp(64px, ${(point.y + renderedHeight) * viewport.zoom + viewport.y + 14}px, max(64px, 100% - ${tab === 'versions' ? 340 : 220}px))`
  return createPortal(
    <aside
      className={`cc-generation nodrag nopan nowheel ${node.status.active_execution_id ? 'is-running' : ''}`}
      aria-label="节点生成"
      hidden={dragging}
      style={{
        left: `clamp(min(${leftInset}px, max(8px, 100% - 468px)), ${(point.x + node.metadata.width / 2) * viewport.zoom + viewport.x - 230}px, max(8px, 100% - 468px))`,
        top: panelTop,
        maxHeight: `min(560px, calc(100% - ${panelTop} - 12px))`,
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          if (addRefMenu) {
            e.preventDefault()
            setAddRefMenu(null)
            addRefAnchorEl.current?.focus()
            return
          }
          if (optionsOpen) {
            e.preventDefault()
            setOptionsOpen(false)
            optionsButton.current?.focus()
          }
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <header>
        <span role="status">{executionLabel(state)}</span>
        <button
          type="button"
          className="cc-generation-history"
          aria-pressed={tab === 'versions'}
          onClick={() => {
            setTab(tab === 'versions' ? 'prompt' : 'versions')
            setOptionsOpen(false)
            setAddRefMenu(null)
          }}
        >
          <History size={13} />
          {tab === 'versions'
            ? '返回提示词'
            : `作品版本${versions?.items.length ? ` · ${versions.items.length}` : ''}`}
        </button>
      </header>
      {(error || readError || catalogError) && (
        <p role="alert">
          {error || readError || catalogError}{' '}
          <button
            onClick={() => {
              failedSignature.current = null
              if (catalogError) refreshGenerationCatalog()
              setReload((n) => n + 1)
            }}
          >
            重新读取
          </button>
        </p>
      )}
      {tab === 'prompt' ? (
        <>
          {unsupported && (
            <p>此类型暂未开放生成，当前可保存提示词。</p>
          )}
          <div
            className={`cc-generation-refs${isFramesMode ? ' is-frames-mode' : ''}`}
            role="group"
            aria-label="参考素材"
          >
            {!isFramesMode && (
              <button
                type="button"
                className={`cc-ref-add-trigger${addRefMenu?.slot === 'general' ? ' is-open' : ''}`}
                disabled={editDisabled}
                aria-label="添加参考"
                aria-expanded={addRefMenu?.slot === 'general'}
                aria-haspopup="menu"
                title="添加参考素材（画布 / 本机上传 / 资产库）"
                onClick={(e) => openAddRefMenu('general', e.currentTarget)}
              >
                {addRefMenu?.slot === 'general' ? (
                  <X size={14} />
                ) : (
                  <Plus size={14} />
                )}
              </button>
            )}
            {references.map((r) => {
              const badge = frameBadges.get(r.key)
              const mentionAction =
                (r.connected || r.draftIndex !== undefined) && r.sourceID
                  ? () => editor.current?.insertReferences([r.sourceID!])
                  : undefined
              const removeAction =
                r.draftIndex !== undefined
                  ? () =>
                      patchPrompt((base) => ({
                        ...base,
                        references: base.references.filter(
                          (_, i) => i !== r.draftIndex,
                        ),
                      }))
                  : r.edgeID && !r.edgeID.startsWith('pending:')
                    ? () => onDisconnect(r.edgeID!)
                    : undefined
              if (isFramesMode && badge) {
                return (
                  <FrameSlotCard
                    key={r.key}
                    badge={badge}
                    sourceID={r.sourceID}
                    title={r.title}
                    content={r.content}
                    disabled={editDisabled}
                    onMention={mentionAction}
                    onRemove={removeAction}
                  />
                )
              }
              return (
                <GenerationReference
                  key={r.key}
                  sourceID={r.sourceID}
                  title={r.title}
                  label={r.label}
                  content={r.content}
                  updated={
                    !!r.sourceID &&
                    !!versions?.items[0]?.generation_provenance
                      ?.reference_sources &&
                    typeof versions.items[0].generation_provenance
                      .reference_sources === 'object' &&
                    Object.entries(
                      versions.items[0].generation_provenance.reference_sources,
                    ).some(
                      ([source, revision]) =>
                        source === r.sourceID &&
                        typeof revision === 'string' &&
                        revision !== r.revisionID,
                    )
                  }
                  disabled={editDisabled}
                  onMention={mentionAction}
                  onRemove={removeAction}
                />
              )
            })}
            {isFramesMode &&
              !frameState.uncertain &&
              frameState.imageCount < 2 &&
              (() => {
                const slot =
                  frameState.imageCount === 0 ? 'first_frame' : 'last_frame'
                const slotLabel = slot === 'first_frame' ? '首帧' : '尾帧'
                return (
                  <button
                    type="button"
                    className={`cc-frame-add-slot${addRefMenu?.slot === slot ? ' is-open' : ''}${slotDragOver === slot ? ' is-drag-over' : ''}`}
                    disabled={editDisabled}
                    aria-label={`添加${slotLabel}`}
                    aria-expanded={addRefMenu?.slot === slot}
                    aria-haspopup="menu"
                    title={`点击选择或拖入${slotLabel}图片`}
                    onClick={(e) => openAddRefMenu(slot, e.currentTarget)}
                    onDragOver={(e) => {
                      if (editDisabled || !onUploadReferenceFiles) return
                      if (e.dataTransfer.types.includes('Files')) {
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'copy'
                        setSlotDragOver(slot)
                      }
                    }}
                    onDragLeave={() => setSlotDragOver(null)}
                    onDrop={(e) => {
                      e.preventDefault()
                      setSlotDragOver(null)
                      if (editDisabled || !onUploadReferenceFiles) return
                      const files = Array.from(e.dataTransfer.files ?? [])
                      if (files.length)
                        onUploadReferenceFiles(files, { framesOnly: true })
                    }}
                  >
                    <em className="cc-ref-frame-badge">{slotLabel}</em>
                    <Plus size={16} />
                  </button>
                )
              })()}
            <button
              type="button"
              className="cc-generation-ref-add"
              disabled={editDisabled}
              aria-label="引用参考"
              title="引用已连接的参考"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.current?.openPicker()}
            >
              @
            </button>
          </div>
          {isFramesMode &&
            (frameState.hasNonImageMedia || frameState.imageCount > 2) && (
              <p className="cc-generation-frame-warn" role="status">
                首尾帧模式仅支持 1–2 张图片，请移除多余或非图片参考
              </p>
            )}
          {addRefMenu &&
            createPortal(
              <div
                ref={addRefMenuEl}
                className="cc-ref-add-menu"
                style={addRefMenu.style}
                role={addRefMenu.view === 'actions' ? 'menu' : 'dialog'}
                aria-label={
                  addRefMenu.slot === 'first_frame'
                    ? '添加首帧图片'
                    : addRefMenu.slot === 'last_frame'
                      ? '添加尾帧图片'
                      : '添加参考素材'
                }
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setAddRefMenu(null)
                    addRefAnchorEl.current?.focus()
                  }
                }}
              >
                {addRefMenu.view === 'actions' ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        setAddRefMenu((prev) =>
                          prev ? { ...prev, view: 'canvas' } : null,
                        )
                      }
                    >
                      <MousePointerClick size={14} />
                      <span>从画布添加</span>
                      {canvasRefCandidates.length > 0 && (
                        <small>{canvasRefCandidates.length}</small>
                      )}
                    </button>
                    {onUploadReferences && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const framesOnly = addRefMenu.slot !== 'general'
                          setAddRefMenu(null)
                          onUploadReferences({
                            framesOnly,
                            multiple: !framesOnly,
                          })
                        }}
                      >
                        <Upload size={14} />
                        <span>从本机上传</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const slot = addRefMenu.slot
                        setAddRefMenu(null)
                        if (slot === 'general') {
                          onPickReferences()
                        } else {
                          onPickReferences({
                            mediaKind: 'image',
                            maxSelect: 1,
                            allowCharacter: false,
                            insertMention: false,
                            slotLabel: slot === 'first_frame' ? '首帧' : '尾帧',
                          })
                        }
                      }}
                    >
                      <LayoutGrid size={14} />
                      <span>从资产库选择</span>
                    </button>
                  </>
                ) : (
                  <div className="cc-ref-canvas-picker">
                    <div className="cc-ref-canvas-head">
                      <button
                        type="button"
                        onClick={() =>
                          setAddRefMenu((prev) =>
                            prev ? { ...prev, view: 'actions' } : null,
                          )
                        }
                      >
                        <ChevronLeft size={13} />
                        返回
                      </button>
                      <span>
                        {addRefMenu.slot === 'general'
                          ? '选择画布节点'
                          : '选择画布图片'}
                      </span>
                    </div>
                    <div className="cc-ref-canvas-list">
                      {canvasRefCandidates.length > 0 ? (
                        canvasRefCandidates.map((candidate) => (
                          <CanvasPickerItem
                            key={candidate.id}
                            candidate={candidate}
                            onSelect={() => {
                              setAddRefMenu(null)
                              onConnectNode?.(candidate.id)
                            }}
                          />
                        ))
                      ) : (
                        <p className="cc-ref-canvas-empty">
                          画布上暂无可添加的参考节点
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>,
              document.querySelector('.cc-workspace') ?? document.body,
            )}
          <PromptEditor
            ref={editor}
            text={prompt.text}
            references={connected}
            thumbnails={thumbnails}
            disabled={editDisabled}
            onChange={(text) => patchPrompt((base) => ({ ...base, text }))}
            onGenerate={() => {
              if (canGenerate && !node.status.active_execution_id)
                void act(generate)
            }}
            onLibrary={() => onPickReferences()}
          />
          {conflict && (
            <p role="alert">
              提示词或参考关系已变化。本机草稿已保留，请核对后处理。
              <button
                disabled={editDisabled}
                onClick={() =>
                  patchPrompt((base) => {
                    const liveSaved = effectiveNodePrompt(
                      latestNodeRef.current,
                      queue.getConfirmedPrompt(key),
                    )
                    return {
                      ...base,
                      expected_draft_revision:
                        liveSaved?.draft_revision ?? null,
                    }
                  })
                }
              >
                保留本机内容并更新保存基线
              </button>
            </p>
          )}
          <p className="cc-generation-note">
            {unavailable || (!catalog && !catalogError ? '正在读取模型目录…' : '')}
          </p>
          <footer>
            <Picker
              className="cc-generation-model"
              label="生成模型"
              placeholder="选择模型"
              value={prompt.model_key}
              options={modelOptions}
              minWidth={300}
              empty={catalog ? '暂无可用模型' : '正在读取模型目录…'}
              disabled={editDisabled || unsupported}
              onChange={(key) => {
                setAddRefMenu(null)
                patchPrompt((base) => ({ ...base, model_key: key, parameters: {} }))
                const nextModel = catalog?.models.find((m) => m.key === key)
                const nextDefault = nextModel
                  ? visibleParameters(nextModel.parameters, {}).find(
                      (f) => f.key === 'aspect_ratio',
                    )?.default
                  : undefined
                if (nextDefault) fitEmptyNode(nextDefault)
              }}
            />
            {!!model?.parameters.length && (
              <div className="cc-generation-options" ref={options}>
                <button
                  ref={optionsButton}
                  type="button"
                  className="cc-generation-chip"
                  aria-label="生成参数"
                  aria-expanded={optionsOpen}
                  aria-controls="cc-generation-parameters"
                  disabled={editDisabled}
                  onClick={() => {
                    setOptionsPlace(placeOptions(optionsButton.current))
                    setOptionsOpen(!optionsOpen)
                  }}
                >
                  {ratio ? (
                    <RatioGlyph ratio={ratio} size={14} />
                  ) : (
                    <SlidersHorizontal size={13} />
                  )}
                  <span>{parametersLabel}</span>
                  <ChevronDown size={12} />
                </button>
                {optionsOpen && (
                  <div
                    id="cc-generation-parameters"
                    className="cc-generation-popover"
                    style={optionsPlace}
                    role="group"
                    aria-label="生成参数设置"
                  >
                    <div className="cc-generation-popover-head">
                      <span>生成参数</span>
                      <button
                        type="button"
                        aria-label="关闭参数"
                        onClick={() => {
                          setOptionsOpen(false)
                          optionsButton.current?.focus()
                        }}
                      >
                        <X size={14} />
                      </button>
                    </div>
                    {allGenerationFields.length > 0 && (
                      <GenerationParameters
                        fields={allGenerationFields}
                        values={prompt.parameters}
                        disabled={editDisabled}
                        onError={setError}
                        onModeChange={(nextMode) => {
                          const next = patchPrompt((base) => ({
                            ...base,
                            parameters: applyGenerationMode(
                              model.parameters,
                              base.parameters,
                              nextMode,
                            ),
                          }))
                          setAddRefMenu(null)
                          const field = visibleParameters(
                            model.parameters,
                            next.parameters,
                          ).find((f) => f.key === 'aspect_ratio')
                          if (field) fitEmptyNode(selectedOption(field, next.parameters))
                        }}
                        onChange={(paramKey, value) => {
                          patchPrompt((base) => ({
                            ...base,
                            parameters: {
                              ...base.parameters,
                              [paramKey]: value,
                            },
                          }))
                          if (paramKey === 'aspect_ratio')
                            fitEmptyNode(String(value))
                        }}
                      />
                    )}
                    {otherFields.map((field) =>
                      field.options.length || field.type === 'boolean' ? (
                        <div className="cc-generation-field" key={field.key}>
                          <span>
                            {field.label}
                            {field.required && ' *'}
                          </span>
                          <Picker
                            className="cc-generation-select"
                            label={field.label}
                            disabled={editDisabled}
                            value={String(prompt.parameters[field.key] ?? '')}
                            options={[
                              { value: '', label: '使用模型默认值' },
                              ...(field.type === 'boolean'
                                ? ['true', 'false']
                                : field.options
                              ).map((v) => ({
                                value: v,
                                label:
                                  v === 'true'
                                    ? '开启'
                                    : v === 'false'
                                      ? '关闭'
                                      : v,
                              })),
                            ]}
                            onChange={(v) => setParameter(field, v)}
                          />
                        </div>
                      ) : (
                        <label key={field.key}>
                          {field.label}
                          {field.required && ' *'}
                          <input
                            aria-label={field.label}
                            disabled={editDisabled}
                            type={field.type === 'string' ? 'text' : 'number'}
                            step={field.type === 'integer' ? 1 : 'any'}
                            value={String(prompt.parameters[field.key] ?? '')}
                            placeholder="使用模型默认值"
                            onChange={(e) => setParameter(field, e.target.value)}
                          />
                        </label>
                      ),
                    )}
                  </div>
                )}
              </div>
            )}
            <span className="cc-generation-grow" />
            {node.status.active_execution_id ? (
              // 生成一经受理就会跑完并计费，不提供停止（owner 2026-10-09）。
              <button
                className="cc-generation-send"
                aria-label="生成中"
                title="生成中，完成后自动写入作品版本"
                disabled
              >
                <LoaderCircle size={16} className="cc-spin" />
              </button>
            ) : (
              <button
                className="cc-generation-send"
                aria-label="生成新版本"
                title="生成新版本 · Enter"
                disabled={!canGenerate}
                onClick={() => void act(generate)}
              >
                <ArrowUp size={18} />
              </button>
            )}
          </footer>
        </>
      ) : (
        <>
          {!versions && !readError && <p>正在读取作品版本…</p>}
          {versions?.items.length === 0 && (
            <p>尚无作品版本。生成失败不会创建空白版本。</p>
          )}
          {versions?.items.map((v) => (
            <div className="cc-generation-version" key={v.id}>
              <strong>
                版本 {v.version_no}
                {versionOrigins[v.origin_kind]
                  ? ` · ${versionOrigins[v.origin_kind]}`
                  : ''}
                {versions.selected_version_id === v.id ? ' · 当前采用' : ''}
              </strong>
              <small>{new Date(v.created_at).toLocaleString()}</small>
              {v.generation_provenance.characters?.map((card, i) => (
                <CharacterProvenance key={`${card.content_revision_id}:${i}`} card={card} />
              ))}
              <div>
                <button
                  onClick={() => {
                    if (previewID !== v.content_revision_id) setPreview(null)
                    setPreviewID(v.content_revision_id)
                  }}
                >
                  预览
                </button>
                <button
                  disabled={
                    authorityDisabled || versions.selected_version_id === v.id
                  }
                  onClick={() =>
                    void act(() => versionAction('select_version', v.id))
                  }
                >
                  用于节点
                </button>
                <button
                  disabled={
                    authorityDisabled ||
                    (!!local && !equivalentToSaved) ||
                    v.origin_kind !== 'generation'
                  }
                  onClick={() =>
                    void act(async (autoSaved) => {
                      const currentCanvas =
                        autoSaved?.syncedCanvas &&
                        autoSaved.syncedCanvas.id === latestCanvasRef.current.id &&
                        BigInt(autoSaved.syncedCanvas.revision) >
                          BigInt(latestCanvasRef.current.revision)
                          ? autoSaved.syncedCanvas
                          : latestCanvasRef.current
                      const currentNode =
                        currentCanvas.nodes.find((n) => n.id === node.id) ??
                        latestNodeRef.current
                      const currentSaved = effectiveNodePrompt(
                        currentNode,
                        queue.getConfirmedPrompt(key),
                      )
                      const result = await queue.enqueue(`${path}/commands`, {
                        type: 'reuse_version_prompt',
                        node_id: node.id,
                        version_id: v.id,
                        expected_draft_revision:
                          autoSaved?.draftRevision ??
                          currentSaved?.draft_revision ??
                          null,
                        expected_topology_revision:
                          currentCanvas.topology_revision,
                        read_set: graphReadSet(currentCanvas, [v.id]),
                      })
                      if (queue.value.job) return { skipRefresh: true }
                      setTab('prompt')
                      return { minRevision: revisionFromResult(result) }
                    })
                  }
                >
                  复用参数
                </button>
                <button
                  disabled={
                    authorityDisabled || versions.selected_version_id === v.id
                  }
                  onClick={() =>
                    void act(() => versionAction('delete_version', v.id))
                  }
                >
                  删除
                </button>
              </div>
            </div>
          ))}
          {previewID && (
            <section aria-label="版本预览">
              <p>仅预览，不改变节点当前内容</p>
              {preview?.id === previewID ? (
                preview.kind === 'text' ? (
                  <pre>
                    {'body' in preview.payload ? preview.payload.body : ''}
                  </pre>
                ) : (
                  <MediaFigure
                    content={preview}
                    kind={preview.kind}
                    title="作品版本"
                    controls
                  />
                )
              ) : (
                <p>正在读取预览…</p>
              )}
            </section>
          )}
        </>
      )}
      {execution?.execution_id === executionID &&
        (execution.error === 'partial_import' ? (
          <p role="status">部分结果未能入库，已成功的作品仍可查看。</p>
        ) : (
          failure && <p role="status">{generationFailureText(failure)}</p>
        ))}
      {execution?.execution_id === executionID &&
        execution?.apply_state === 'applied' &&
        node.data.config.main_version_mode === 'pinned' &&
        versions?.items.some((v) => v.execution_id_snapshot === executionID) &&
        !versions.items.some(
          (v) => v.id === node.data.selected_version_id && v.execution_id_snapshot === executionID,
        ) && <p role="status">新版本已保存，当前仍显示固定的主版本。</p>}
      {execution?.apply_state === 'conflicted' && (
        <p>生成期间这个节点被改过，结果已保留为未采用版本。</p>
      )}
    </aside>,
    document.querySelector('.cc-layout') ?? document.body,
  )
}

// 参数面板从参数 chip 处展开（优先朝上），左缘对齐 chip 并夹在视口内；
// fixed 定位，不被输入框自身的滚动区裁切。
const optionsWidth = 360
function placeOptions(chip: HTMLElement | null): CSSProperties | undefined {
  const r = chip?.getBoundingClientRect()
  if (!r) return undefined
  const above = r.top - 16
  const below = window.innerHeight - r.bottom - 16
  const width = Math.min(optionsWidth, window.innerWidth - 16)
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
  const up = above >= 320 || above >= below
  const base = {
    position: 'fixed',
    left,
    width,
    right: 'auto',
    // 动画从 chip 所在的那条边长出来。
    transformOrigin: `${r.left + r.width / 2 - left}px ${up ? '100%' : '0'}`,
  } as const
  return up
    ? {
        ...base,
        top: 'auto',
        bottom: window.innerHeight - r.top + 8,
        maxHeight: Math.min(560, above),
      }
    : {
        ...base,
        bottom: 'auto',
        top: r.bottom + 8,
        maxHeight: Math.min(560, below),
      }
}
