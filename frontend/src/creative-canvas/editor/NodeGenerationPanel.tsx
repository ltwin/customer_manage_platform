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
import {
  activeGenerationMode,
  applyGenerationMode,
  assertGenerationSnapshot,
  eligibleCanvasReferenceNodes,
  executionLabel,
  fitEmptyNodeSize,
  framesReferenceAnalysis,
  generationParameterKeys,
  generationReadSet,
  generationSummary,
  isPromptDraftDirty,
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
  cleanMentions,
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
  dragging: boolean
  assets: api.Asset[]
  refresh: () => Promise<void>
  onPromptSaved?: () => void
  onPickReferences: (options?: ReferenceLibraryOptions) => void
  onUploadReferences?: (options: { framesOnly: boolean; multiple: boolean }) => void
  onUploadReferenceFiles?: (
    files: File[],
    options: { framesOnly: boolean },
  ) => void
  onConnectNode?: (sourceNodeID: string) => void
  onDisconnect: (edgeID: string) => void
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
          <MediaFigure content={content} kind="image" title={title} />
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
  dragging,
  assets,
  refresh,
  onPromptSaved,
  onPickReferences,
  onUploadReferences,
  onUploadReferenceFiles,
  onConnectNode,
  onDisconnect,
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
  const local = queue.value.drafts[key]?.prompt
  const rawPrompt = local ?? promptFromNode(canvas, node)
  const references = promptReferences(canvas, node, rawPrompt, assets)
  const connected = connectedReferences(references)
  const allowed = new Set(
    connected.flatMap((r) => (r.sourceID ? [r.sourceID] : [])),
  )
  const prompt: Prompt = {
    ...rawPrompt,
    text: cleanMentions(rawPrompt.text, allowed),
    // 草稿文字的 CAS 不变；图关系采用当前快照，由生成准入再次复核。
    expected_topology_revision: canvas.topology_revision,
    read_set: graphReadSet(canvas),
  }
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
  const autoSaveFlight = useRef<Promise<string | null> | null>(null)
  const failedSignature = useRef<string | null>(null)
  const lastSaved = useRef<{ revision: string; signature: string } | null>(null)
  const path = `/canvases/${encodeURIComponent(canvas.id)}`
  const nodePath = `${path}/nodes/${encodeURIComponent(node.id)}`
  const executionID =
    node.status.active_execution_id ?? node.status.latest_execution_id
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
  // 模型目录是账号级的共享数据，不在这里读；作品版本跟着画布刷新。
  useEffect(() => {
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
  }, [nodePath, canvas.revision, reload])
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
          await latestRefresh.current()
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

  function edit(next: Prompt) {
    failedSignature.current = null
    void queue
      .update({
        ...queue.value,
        drafts: {
          ...queue.value.drafts,
          [key]: {
            kind: 'text',
            title: next.model_key,
            value: next.text,
            prompt: next,
          },
        },
      })
      .catch((e: unknown) => setError(errorMessage(e)))
  }
  const conflict =
    !!local &&
    local.expected_draft_revision !== (node.prompt?.draft_revision ?? null)
  // 后台自动保存期间不禁用输入框，避免打断输入与焦点；仅在外部只读/未确认队列/显式动作时锁定编辑。
  const editDisabled = disabled || busy || !!queue.value.job
  const locked = editDisabled || queue.busy
  const dirty = isPromptDraftDirty(node, prompt)
  const promptSignature = JSON.stringify([
    prompt.expected_draft_revision,
    prompt.text,
    prompt.model_key,
    prompt.parameters,
    prompt.references,
  ])
  const persistPrompt = async (
    snapshot: Prompt,
    { refreshAfter = true }: { refreshAfter?: boolean } = {},
  ): Promise<string> => {
    const sentRevision = snapshot.expected_draft_revision
    const signature = JSON.stringify([
      snapshot.expected_draft_revision,
      snapshot.text,
      snapshot.model_key,
      snapshot.parameters,
      snapshot.references,
    ])
    const result = await queue.enqueue(`${path}/commands`, snapshot, key)
    if (
      !result ||
      typeof result !== 'object' ||
      !('draft_revision' in result) ||
      typeof result.draft_revision !== 'string'
    )
      throw new Error('草稿保存结果待确认，请重新读取')
    const savedRevision = result.draft_revision
    lastSaved.current = { revision: savedRevision, signature }
    // 自动保存期间如果继续输入了新内容，队列会保留更新后的草稿；推进其保存基线避免误判冲突。
    const pending = queue.value.drafts[key]
    if (
      pending?.prompt &&
      pending.prompt.expected_draft_revision === sentRevision
    ) {
      await queue.update({
        ...queue.value,
        drafts: {
          ...queue.value.drafts,
          [key]: {
            ...pending,
            prompt: {
              ...pending.prompt,
              expected_draft_revision: savedRevision,
            },
          },
        },
      })
    }
    if (refreshAfter) await latestRefresh.current()
    latestOnPromptSaved.current?.()
    return savedRevision
  }
  const latestAutoSave = useRef({
    prompt,
    dirty,
    signature: promptSignature,
    blocked: editDisabled || conflict,
    persist: persistPrompt,
    canvasID: canvas.id,
  })
  latestAutoSave.current = {
    prompt,
    dirty,
    signature: promptSignature,
    blocked: editDisabled || conflict,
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
      .then((rev) => {
        if (mounted.current) setError('')
        return rev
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
      editDisabled ||
      conflict ||
      queue.busy ||
      failedSignature.current === promptSignature
    )
      return
    const timer = setTimeout(() => triggerAutoSaveRef.current(), 600)
    return () => clearTimeout(timer)
  }, [dirty, editDisabled, conflict, queue.busy, promptSignature])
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
  async function act(work: () => Promise<void>) {
    if (editDisabled || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      if (autoSaveFlight.current) await autoSaveFlight.current
      await work()
      if (mounted.current) {
        await latestRefresh.current()
        setReload((n) => n + 1)
      }
    } catch (e) {
      if (mounted.current) setError(errorMessage(e))
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }
  async function save() {
    if (autoSaveFlight.current) await autoSaveFlight.current
    const live = queue.value.drafts[key]?.prompt
    if (live) {
      return persistPrompt(
        {
          ...live,
          text: cleanMentions(live.text, allowed),
          expected_topology_revision: canvas.topology_revision,
          read_set: graphReadSet(canvas),
        },
        { refreshAfter: false },
      )
    }
    if (lastSaved.current?.signature === promptSignature)
      return lastSaved.current.revision
    if (node.prompt && !isPromptDraftDirty(node, prompt))
      return node.prompt.draft_revision
    return persistPrompt(prompt, { refreshAfter: false })
  }
  async function generate() {
    const savedRevision = await save()
    // 保存成功后再读权威版本；失联时停止，不猜测草稿revision或重建操作身份。
    const fresh = await api.read<api.Canvas>(path)
    if (!mounted.current) return
    const n = assertGenerationSnapshot(canvas, fresh, node.id, savedRevision)
    if (!n.prompt) throw new Error('提示词尚未保存')
    const value: components['schemas']['CreativeRequestExecutionPayload'] = {
      configuration_revision: model?.configuration_revision ?? '',
      node_id: n.id,
      action_key: 'gateway.generation',
      draft_revision: n.prompt.draft_revision,
      expected_data_revision: n.data_revision,
      read_set: generationReadSet(fresh, n.id),
    }
    await queue.enqueue(`${path}/executions`, value)
  }
  async function versionAction(
    type: 'select_version' | 'delete_version',
    id: string,
    followLatest = false,
  ) {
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
      expected_topology_revision: canvas.topology_revision,
      read_set: graphActionReadSet(canvas, actions),
      actions,
    }
    await queue.enqueue(`${path}/commands`, value)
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
    !editDisabled &&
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
      editDisabled ||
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
      visibleParameters(
        model?.parameters.filter((f) => !allGenerationFields.includes(f)) ?? [],
        prompt.parameters,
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
      const parameters = { ...prompt.parameters }
      const value = parameterValue(field, raw)
      if (value === undefined) delete parameters[field.key]
      else parameters[field.key] = value
      edit({ ...prompt, parameters })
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
    const menuWidth = 216
    const left = Math.max(
      8,
      Math.min(rect.left, window.innerWidth - menuWidth - 8),
    )
    const bottom = Math.max(8, window.innerHeight - rect.top + 8)
    setAddRefMenu({
      slot,
      view: 'actions',
      style: { left, bottom, width: menuWidth },
    })
  }
  // 空图片/视频节点随比例调整尺寸（V6-021 AC-03），并按服务端最小高度 100 等比兜底；已有作品不受草稿影响。
  async function fitEmptyNode(next: string) {
    if (
      node.content ||
      !['core.image', 'core.video'].includes(node.metadata.type_key)
    )
      return
    const nextSize = fitEmptyNodeSize(
      node.metadata.width,
      node.metadata.height,
      next,
    )
    if (!nextSize) return
    const actions: api.GraphAction[] = [
      {
        type: 'resize_node',
        node_id: node.id,
        width: nextSize.width,
        height: nextSize.height,
      },
    ]
    await queue.enqueue(`${path}/commands`, {
      type: 'batch',
      expected_topology_revision: canvas.topology_revision,
      read_set: graphActionReadSet(canvas, actions),
      actions,
    })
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
                      edit({
                        ...prompt,
                        references: prompt.references.filter(
                          (_, i) => i !== r.draftIndex,
                        ),
                      })
                  : r.edgeID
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
            onChange={(text) => edit({ ...prompt, text })}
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
                  edit({
                    ...prompt,
                    expected_draft_revision:
                      node.prompt?.draft_revision ?? null,
                    expected_topology_revision: canvas.topology_revision,
                    read_set: graphReadSet(canvas),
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
                edit({ ...prompt, model_key: key, parameters: {} })
                const nextModel = catalog?.models.find((m) => m.key === key)
                const nextDefault = nextModel
                  ? visibleParameters(nextModel.parameters, {}).find(
                      (f) => f.key === 'aspect_ratio',
                    )?.default
                  : undefined
                if (nextDefault)
                  void fitEmptyNode(nextDefault).catch((e: unknown) =>
                    setError(errorMessage(e)),
                  )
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
                          const nextParams = applyGenerationMode(
                            allGenerationFields,
                            prompt.parameters,
                            nextMode,
                          )
                          edit({ ...prompt, parameters: nextParams })
                          setAddRefMenu(null)
                          const nextRatioField = visibleParameters(
                            allGenerationFields,
                            nextParams,
                          ).find((f) => f.key === 'aspect_ratio')
                          if (nextRatioField) {
                            const nextRatio = selectedOption(
                              nextRatioField,
                              nextParams,
                            )
                            if (nextRatio)
                              void fitEmptyNode(nextRatio).catch(
                                (e: unknown) => setError(errorMessage(e)),
                              )
                          }
                        }}
                        onChange={(key, value) => {
                          edit({
                            ...prompt,
                            parameters: { ...prompt.parameters, [key]: value },
                          })
                          if (key === 'aspect_ratio')
                            void fitEmptyNode(String(value)).catch(
                              (e: unknown) => setError(errorMessage(e)),
                            )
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
                  disabled={locked || versions.selected_version_id === v.id}
                  onClick={() =>
                    void act(() => versionAction('select_version', v.id))
                  }
                >
                  用于节点
                </button>
                <button
                  disabled={locked || !!local || v.origin_kind !== 'generation'}
                  onClick={() =>
                    void act(async () => {
                      await queue.enqueue(`${path}/commands`, {
                        type: 'reuse_version_prompt',
                        node_id: node.id,
                        version_id: v.id,
                        expected_draft_revision:
                          node.prompt?.draft_revision ?? null,
                        expected_topology_revision: canvas.topology_revision,
                        read_set: graphReadSet(canvas, [v.id]),
                      })
                      setTab('prompt')
                    })
                  }
                >
                  复用参数
                </button>
                <button
                  disabled={locked || versions.selected_version_id === v.id}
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
