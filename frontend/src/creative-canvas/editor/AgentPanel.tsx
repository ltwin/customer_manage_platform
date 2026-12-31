import { brushName, withBrushColor } from './brushHints.ts'
import { TargetReply, type ReplyTarget } from './replyTarget.ts'
import { useDocumentExtension } from './documentExtension.ts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useStore } from 'zustand'
import { noImage, type ConflictDraft } from './imageComposer.ts'
import { imageDropTarget } from './imageTransfer.ts'
import { releaseRunSelection, trackSelection } from './selectionSnapshots.ts'
import { useShallow } from 'zustand/react/shallow'
import {
  ArrowRight,
  ArrowUp,
  AtSign,
  ClipboardList,
  History,
  Library,
  MessageCircle,
  Minimize2,
  Minus,
  MoreHorizontal,
  Paperclip,
  Plus,
  ScanSearch,
  Square,
  SquarePen,
  Wand2,
  Sparkles,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { components } from '../../api/schema'
import * as api from './api.ts'
import { ApiError } from '../../api/transport.ts'
import {
  agentPendingKey,
  agentReloadDraftKey,
  agentStep,
  conversationSlot,
  conversationStep,
  isActiveRun,
  messageSteps,
  ownsPendingChain,
  performAgentChain,
  recalledModel,
  recalledReasoningEffort,
  replacePendingChain,
  resolveReasoningEffort,
  stepBody,
  untitledConversation as untitled,
  type AgentDraft,
  type AgentRun,
  type ChainOutcome,
  type PendingAgentChain,
} from './agentState.ts'
import {
  agentQueueKey,
  emptyQueue,
  enqueue,
  markSending,
  nextQueueAction,
  putBack,
  readQueue,
  recoverQueue,
  removeQueued,
  returnImageDraft,
  resumeQueue,
  steerBlocked,
  steerSegments,
  writeQueue,
  type ConversationQueue,
  type QueuedMessage,
  type SteerSegment,
} from './agentQueue.ts'
import { AgentQueue } from './AgentQueue.tsx'
import PromptEditor, { type PromptEditorHandle } from './PromptEditor.tsx'
import Picker, { type PickerOption } from './Picker.tsx'
import {
  agentReferences,
  draftMaterials,
  mentionKey,
  isAgentMaterialKind,
  maxSceneRefObjects,
  maxSceneRefs,
  referencedMaterials,
  revisionText,
  sceneCount,
  sceneRefKey,
  sceneReferences,
  usedSceneRefs,
  type SceneRefDraft,
  uploadReferences,
  type AgentMaterial,
} from './agentReferences.ts'
import LibraryPicker from '../assets/LibraryPicker.tsx'
import { useThumbnails } from './MediaView.tsx'
import { EgressSettings, useEgressConsent } from './EgressNotice.tsx'
import { forgetConsent, isConsentRefusal } from './egressConsent.ts'
import {
  agentEffortOptions,
  agentModelOptions,
  defaultAgentModel,
} from './agentOptions.tsx'
import { SkillPanel, SkillTag, SlashMenu } from './AgentSkills.tsx'
import { useSlashMenu } from './useSlashMenu.ts'
import { RunTurn, TurnLoading, UserMessage } from './AgentBlocks.tsx'
import { AgentMarkdown } from './AgentMarkdown.tsx'
import { onCanvasInvalidate } from './canvasEvents.ts'
import { useAgentScroll } from './useAgentScroll.ts'
import {
  joinLatest,
  openWindow,
  prependTurns,
  readSince,
  readTurns,
  type PageReader,
  type ThreadWindow,
} from './agentThread.ts'
import { blockTask, currentStep, imageTrials, selectedTrialTargets, trialChoice, imageWriteBlock, inputMessageIDs, isFinished } from './agentBlocks.ts'
import {
  AgentTurnContext,
  agentQuickIntentPendingKey,
  clearQuickIntentPending,
  decideQuickIntentAction,
  followRun,
  forgetRuns,
  freezeComposerSubmission,
  freezeQuickIntentSubmission,
  freezeStopping,
  planSelectionAttachments,
  recoverPendingOnMount,
  releaseStopping,
  runningPaintChecks,
  refreshTaskRuns,
  refreshListedRuns,
  selectionSignature,
  shownRun,
  useAgentRuns,
  writeQuickIntentPending,
  type AgentQuickIntent,
  type FrozenSubmission,
  type TurnContext,
} from './agentRuns.ts'
import { attachmentCap, useChatAttachments } from '../home/chatAttachments.ts'
import {
  builtinSkills,
  commandSegment,
  completeCommand,
  latestUsage,
  parseCommand,
  ringView,
  slashSuggestions,
  typedSkill,
  type ContextUsage,
  type SlashItem,
} from './agentContext.ts'
import { AgentContextRing } from './AgentContextRing.tsx'
import {
  acceptOutgoing,
  isRunInput,
  messageParts,
  outgoingIn,
  outgoingParts,
  refreshAfterSend,
  type MessagePart,
  type Outgoing,
} from './agentOutgoing.ts'
import { studioFor } from '../../creative-scene/agentBridge.ts'
import { sceneContext } from '../../creative-scene/context.ts'
import './generation.css'
import './agent.css'

type Catalog = components['schemas']['CreativeAgentCatalog']
type Conversation = components['schemas']['CreativeAgentConversation']
type MessagePage = components['schemas']['CreativeAgentMessagePage']
type Message = MessagePage['items'][number]
type Reply = AgentRun | Conversation
// One empty list, so an empty thread is the same value from render to render.
const noMessages: Message[] = []
// 一次发送的结局；skipped 是链没落盘、请求没有发出。
type SendOutcome = (ChainOutcome & { waitForAutomatic?: boolean }) | { kind: 'skipped' }

const unavailableSceneMessage = '引用的场景已不可用，请重新选择'

function sceneReferenceGone(outcome: SendOutcome): boolean {
  return outcome.kind === 'rejected' &&
    outcome.error.code === 'not_found' &&
    Object.keys(outcome.chain.draft?.scenes ?? {}).length > 0
}

// 队列只是这个标签页的便利：存储不可用时只留在内存里。
function queueStorage(): Storage | null {
  try {
    return sessionStorage
  } catch {
    return null
  }
}

// 自动命名在回答结束后异步完成，期间按这个间隔重读几次会话列表。
const namingPolls = 4
const namingInterval = 2500

// 空会话的起点：点一下填进输入框，摄影师改完再发。
const starters: { icon: LucideIcon; label: string; text?: string }[] = [
  {
    icon: ScanSearch,
    label: '读一读画布，理清下一步',
    text: '读一下当前画布，帮我梳理已有的内容，并建议下一步可以做什么。',
  },
  {
    icon: ClipboardList,
    label: '为这次拍摄写一份方案',
    text: '根据画布上的内容，帮我写一份拍摄方案：主题、场景、光线、服装道具和镜头安排。',
  },
  {
    icon: Wand2,
    label: '优化画布里的提示词',
    text: '帮我检查画布上图片节点的提示词，把画面描述改得更具体、更好出图。',
  },
  { icon: Paperclip, label: '引用素材开始讨论' },
]

// onUsage hears the context usage the newest page carries; older pages have none.
function messageReader(
  conversation: string,
  signal: AbortSignal,
  onUsage?: (usage: ContextUsage | null) => void,
): PageReader {
  return (before, limit) => {
    const query = new URLSearchParams({ limit: String(limit) })
    if (before) query.set('before_ordinal', before)
    return api
      .read<MessagePage>(`/conversations/${conversation}/messages?${query}`, signal)
      .then((page) => {
        if (!before) onUsage?.(page.context_usage ?? null)
        return page
      })
  }
}

// 只有一步的待确认链：补充、取消、结束核实、重试。
function single(
  path: string,
  payload: Record<string, unknown>,
  draft?: AgentDraft,
): PendingAgentChain {
  return { steps: [agentStep(path, payload)], ...(draft ? { draft } : {}) }
}

export default function AgentPanel({
  account,
  canvasID,
  canvas,
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  parked,
  onParkedBlur,
  onStateChange,
  canvasFocus = null,
  selection,
  editingSceneID = null,
  imageRunControl,
  catalog,
  onReloadCatalog,
  quickIntent = null,
  onConsumeQuickIntent,
  onEditCharacter,
  onPlaceCharacter,
}: {
  account: string
  canvasID: string
  canvas?: api.Canvas | null
  // 从首页一句话开始进来时，面板直接打开。
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Yield space in the scene editor while keeping the conversation mounted. */
  parked?: boolean
  onParkedBlur?: () => void
  onStateChange?: (state: 'run' | 'wait' | undefined) => void
  // 画布上唯一选中的节点；没有或多选时为 null。
  canvasFocus?: string | null
  // 画布完整选区（3D 场景最大化编辑时为空）。
  selection?: string[]
  // 3D 编辑器开着：选中目标改看编辑器里的物件。
  editingSceneID?: string | null
  imageRunControl?: import('./AgentImage.tsx').ImageRunControl
  // 由 WorkspacePage 提升加载的助手目录；未传时由面板自行读取。
  catalog?: Catalog | null
  onReloadCatalog?: () => void
  // 图片节点右键发起的一次性冻结意图（如「生成角色设定图」）。
  quickIntent?: AgentQuickIntent | null
  onConsumeQuickIntent?: (id: string) => void
  onEditCharacter?: (asset: api.Asset) => void
  onPlaceCharacter?: (asset: api.Asset) => Promise<boolean>
}) {
  const [localOpen, setLocalOpen] = useState(defaultOpen)
  const isControlled = openProp !== undefined
  const isOpen = isControlled ? openProp : localOpen
  // In the studio, folding the dock is a layout change. Preserve the native
  // composer (including unresolved uploads) for this scene only.
  const share = useDocumentExtension()?.shareWorkingFrame
  const [kept, keep] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (!share || !editingSceneID) keep(null)
    else if (isOpen) keep(editingSceneID)
    else keep((id) => id === editingSceneID ? id : null)
  }, [share, editingSceneID, isOpen])
  const folded = !!share && !!editingSceneID && kept === editingSceneID && !isOpen
  const setOpen = useCallback((next: boolean) => {
    if (!isControlled) setLocalOpen(next)
    onOpenChange?.(next)
  }, [isControlled, onOpenChange])
  const effectiveSelection = useMemo(
    () => selection ?? (canvasFocus ? [canvasFocus] : []),
    [selection, canvasFocus],
  )
  const effectiveFocus =
    effectiveSelection.length === 1 ? effectiveSelection[0]! : null
  // Runs are followed for as long as this canvas is open, panel or no panel.
  useEffect(() => forgetRuns, [account, canvasID])
  // A parked or closed conversation still has an authoritative run store.
  // Publish only the active run identity, never a stream of token updates.
  const activeImageRun = useAgentRuns(store => {
    if (!imageRunControl) return
    return Object.keys(store.runs).find(id => {
      const view = shownRun(store, id)
      return view?.blocks.some(b => imageWriteBlock(b, imageRunControl) &&
        (b.state === 'running' || blockTask(b)?.state === 'running'))
    })
  })
  useEffect(() => {
    if (activeImageRun) imageRunControl?.onRun(activeImageRun, false)
  }, [activeImageRun, imageRunControl])
  const state = useAgentRuns((store) => {
    const runs = Object.keys(store.runs).map((id) => shownRun(store, id))
    if (runs.some((view) => view && isActiveRun(view.run))) return 'run'
    return runs.some((view) => view?.run.state === 'waiting_input')
      ? 'wait'
      : undefined
  })
  useEffect(() => {
    onStateChange?.(state)
    return () => onStateChange?.(undefined)
  }, [state, onStateChange])
  return (
    <>
      <button
        className="cc-agent-launch"
        onClick={() => setOpen(true)}
        aria-label="打开创作助手"
        data-state={state}
      >
        <MessageCircle size={18} /> 创作助手
      </button>
      {(isOpen || folded) && (
        <AgentConversation
          key={`${account}:${canvasID}`}
          account={account}
          canvasID={canvasID}
          canvas={canvas}
          canvasFocus={effectiveFocus}
          selection={effectiveSelection}
          imageRunControl={imageRunControl}
          editingSceneID={editingSceneID}
          catalogProp={catalog}
          onReloadCatalog={onReloadCatalog}
          quickIntent={quickIntent}
          onConsumeQuickIntent={onConsumeQuickIntent}
          onEditCharacter={onEditCharacter}
          onPlaceCharacter={onPlaceCharacter}
          parked={!!parked || folded}
          onParkedBlur={onParkedBlur}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
function AgentConversation({
  account,
  canvasID,
  canvas,
  canvasFocus,
  selection,
  editingSceneID,
  imageRunControl,
  catalogProp,
  onReloadCatalog,
  quickIntent,
  onConsumeQuickIntent,
  onEditCharacter,
  onPlaceCharacter,
  parked,
  onParkedBlur,
  onClose,
}: {
  account: string
  canvasID: string
  canvas?: api.Canvas | null
  canvasFocus: string | null
  selection: string[]
  editingSceneID: string | null
  imageRunControl?: import('./AgentImage.tsx').ImageRunControl
  catalogProp?: Catalog | null
  onReloadCatalog?: () => void
  quickIntent: AgentQuickIntent | null
  onConsumeQuickIntent?: (id: string) => void
  onEditCharacter?: (asset: api.Asset) => void
  onPlaceCharacter?: (asset: api.Asset) => Promise<boolean>
  parked: boolean
  onParkedBlur?: () => void
  onClose: () => void
}) {
  const storageKey = agentPendingKey(account, canvasID)
  const reloadKey = agentReloadDraftKey(account, canvasID)
  const quickIntentKey = agentQuickIntentPendingKey(account, canvasID)
  const notice = useEgressConsent(account)
  const [egressOpen, setEgressOpen] = useState(false)
  const editor = useRef<PromptEditorHandle>(null)
  const panelRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const active = document.activeElement
    if (!parked || !(active instanceof HTMLElement) || !panelRef.current?.contains(active)) return
    active.blur()
    if (onParkedBlur) onParkedBlur()
    else if (editingSceneID) document.querySelector<HTMLElement>('.cc-scene-editor')?.focus({ preventScroll: true })
  }, [editingSceneID, onParkedBlur, parked])
  const loaded = useRef(false)
  const recalled = useRef('')
  const [recalledConversation, setRecalledConversation] = useState('')
  const [localCatalog, setLocalCatalog] = useState<Catalog | null>(null)
  const catalogLifted = catalogProp !== undefined
  const catalog = catalogLifted ? catalogProp : localCatalog
  const [conversations, setConversations] = useState<Conversation[]>([])
  // 读回来之前不画空状态：先闪一下「新对话」再跳出历史，像是丢了东西。
  const [listRead, setListRead] = useState<'loading' | 'ready' | 'failed'>(
    'loading',
  )
  const [threadRead, setThreadRead] = useState<{
    id: string
    failed: boolean
  } | null>(null)
  // 已归档的对话单独一份列表；查看时整个面板只读，恢复后才能继续。
  const [archivedView, setArchivedView] = useState(false)
  const [archived, setArchived] = useState<Conversation[] | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const cancelRename = useRef(false)
  const [conversation, setConversation] = useState('')
  // 从最新一轮往前读到哪里，往上滚时再接上更早的。
  const [threadWindow, setThreadWindow] = useState<ThreadWindow | null>(null)
  const windowRef = useRef<ThreadWindow | null>(null)
  windowRef.current = threadWindow
  const [older, setOlder] = useState<'idle' | 'loading' | 'failed'>('idle')
  const olderAbort = useRef<AbortController | null>(null)
  const [runs, setRuns] = useState<AgentRun[]>([])
  // 会话最新一页带回的上下文用量；运行中的每次请求另由事件更新。
  const [pageUsage, setPageUsage] = useState<{
    conversation: string
    usage: ContextUsage | null
  } | null>(null)
  const [model, setModel] = useState('')
  const [reasoningEffort, setReasoningEffort] = useState('')
  const [skill, setSkill] = useState('')
  const skippedSkill = useRef(false)
  const [draft, setDraft] = useState('')
  const [subject, target] = useState<(ReplyTarget & { conversation:string })>()
  const replyTarget = subject?.conversation === conversation ? subject : undefined
  const notesByTarget = useRef(new Map<string,string>())
  const [materials, setMaterials] = useState<AgentMaterial[]>([])
  const attachments = useChatAttachments(attachmentCap(catalog?.limits))
  const uploadInput = useRef<HTMLInputElement>(null)
  const [pickingMaterial, setPickingMaterial] = useState(false)
  const materialRefs = agentReferences(canvas, materials)
  // 正文里的文档引用，按本机键记着。一次编辑里只增不改：剪切再粘贴、撤销、重做
  // 恢复出来的键都还认得；改引用换一个新键。发送后清空。
  const [sceneRefs, setSceneRefs] = useState<Record<string, SceneRefDraft>>({})
  // 粘贴、上传的图片和资产库、画布引用一样，以 chip 落在输入框的光标处。
  const references = [
    ...materialRefs,
    ...uploadReferences(attachments.items),
    ...sceneReferences(sceneRefs),
  ]
  function addSceneRef(ref: SceneRefDraft): string {
    const key = sceneRefKey()
    setSceneRefs((old) => ({ ...old, [key]: ref }))
    return key
  }
  const thumbnails = useThumbnails(
    references
      .filter((item) => draft.includes(`@[${item.sourceID}]`))
      .map((item) => item.content),
  )
  // 新加的图片和素材等这一轮渲染进引用列表后，再插到光标处。
  const [inserting, setInserting] = useState<string[] | null>(null)
  useEffect(() => {
    if (!inserting) return
    setInserting(null)
    editor.current?.insertReferences(inserting)
  }, [inserting])
  // Drag, drawer shortcut and the existing library picker all insert an
  // ordinary versioned mention. No upload, send, or directory write here.
  const insertMaterials = useCallback((picked: AgentMaterial[]) => {
    if (!picked.length) return
    const known = new Map(materials.map(item => [mentionKey(item), item]))
    const keys = picked.map(item => {
      // Keep aliases out of the ID space used by canvas auto-selection.
      const match = materials.find(prev => prev.id === item.id && prev.title === item.title)
      const ref = item.kind === 'image' ? { ...item, alias: match?.alias ?? 'mref_' + crypto.randomUUID() } : item
      known.set(mentionKey(ref), ref)
      return mentionKey(ref)
    })
    setMaterials([...known.values()])
    setInserting(keys)
  }, [materials])
  // 输入框里删掉了图片的 chip，就撤掉这张图，上传中的一并中止。
  const placed = useRef(new Set<string>())
  useEffect(() => {
    const present = new Set(
      [...draft.matchAll(/@\[([\w-]+)\]/g)].map((match) => match[1]),
    )
    for (const item of attachments.items) {
      if (present.has(item.key)) placed.current.add(item.key)
      else if (placed.current.delete(item.key)) attachments.remove(item.key)
    }
  })
  const mentioned = referencedMaterials(draft, references)
  const uploaded: AgentMaterial[] = attachments.items.flatMap((item) =>
    item.state === 'ready' && item.revisionID ? [{id:item.revisionID, title:item.title, kind:'image' as const}] : [],
  )
  const referenced = [...new Map([...mentioned, ...uploaded].map((item) => [item.id,item])).values()]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [storageBroken, setStorageBroken] = useState(false)
  const [pending, setPending] = useState<PendingAgentChain | null>(null)
  const [refresh, setRefresh] = useState(0)
  // 只重读当前会话的消息和运行：往已有会话里发一条，用不着连目录和列表一起读。
  const [threadRefresh, setThreadRefresh] = useState(0)
  // 刚发出的一条：点发送就画出来，不等两次请求和重读走完。
  const [outgoing, setOutgoing] = useState<Outgoing | null>(null)
  const [naming, setNaming] = useState(0)
  const pendingRef = useRef<PendingAgentChain | null>(null)
  const pendingIsQuickIntentRef = useRef(false)
  const mounted = useRef(false)
  const performing = useRef(false)
  // The stop on its way, if any; true once the run has ended.
  const stopRequest = useRef<Promise<boolean> | null>(null)
  // 发出去、运行还没建好时点了停止：建好就取消它。界面上已经显示停止。
  const stopOnStart = useRef(false)
  const [startStopped, setStartStopped] = useState(false)
  // 运行中写下的消息排在这里，每个对话一份，只存在这个标签页。
  const queueRef = useRef<{ key: string; queue: ConversationQueue }>({
    key: '',
    queue: emptyQueue,
  })
  const [queueState, setQueueState] = useState(queueRef.current)
  // 插进运行的一条：出现在运行的块里之前先画出来。seq 是受理回执的事件序号。
  const [steering, setSteering] = useState<{
    run: string
    parts: MessagePart[]
    seq?: string
  } | null>(null)
  // 发出过的引用标题：输入框清空以后，消息里的引用仍叫原来的名字。
  const knownTitles = useRef(new Map<string, string>())
  const thread =
    threadWindow?.conversation === conversation ? threadWindow.items : noMessages
  const {
    history,
    content: historyContent,
    onScroll: onHistoryScroll,
    follow: followLatest,
    hold: holdPosition,
    nearTop,
  } = useAgentScroll(conversation, thread[0]?.id ?? '')
  // The list is read once; what a run is doing now comes from its stream.
  // A stop on its way shows the run as stopped already (see shownRun).
  const followed = useAgentRuns(
    useShallow((store) => runs.map((run) => shownRun(store, run.id)?.run)),
  )
  const runUsages = useAgentRuns(
    useShallow((store) => runs.map((run) => store.runs[run.id]?.usage)),
  )
  const live = runs.map((run, index) => followed[index] ?? run)
    .filter((run) => run.conversation_id === conversation)
  useEffect(() => {
    for (const [index, original] of runs.entries()) {
      const run = followed[index] ?? original
      if (!isActiveRun(run) && run.state !== 'waiting_input') releaseRunSelection(run.id)
    }
  }, [runs, followed])
  const active = live.find(isActiveRun)
  const waiting = live.find((run) => run.state === 'waiting_input')
  const latest = active ?? waiting
  const chosenModel = catalog?.models.find((item) => item.model_key === model)
  // 插队和补充用的是这次运行的模型，不是输入框里选的。
  const runImageInput = !!catalog?.models.find(
    (item) => item.model_key === latest?.model_key,
  )?.capability.image_input
  const usage = conversation
    ? latestUsage([
        pageUsage?.conversation === conversation ? pageUsage.usage : null,
        ...runUsages,
      ])
    : null
  const compactPercent = catalog?.limits.auto_compact_percent ?? 0
  const ring = ringView(usage, chosenModel, compactPercent)
  const command = waiting ? null : parseCommand(draft)
  const scene = useStore(sceneContext, (value) => value?.documentID === editingSceneID ? value : null)
  const [capturing, setCapturing] = useState(false)
  const composer = imageRunControl?.composer ?? noImage
  const imageLabel = useStore(composer, s => s.editor?.label)
  // Edits can publish snapshots every frame. Subscribe only to selection
  // changes and read the current names when a reference is inserted.
  const imageSelection = useStore(composer, s => s.editor?.selectionKey)
  const pixelKey = useStore(composer, s => s.editor?.pixelKey)
  const materialKey = useStore(composer, s => s.editor?.materialKey)
  const materialCount = useStore(composer, s => s.editor?.materialCount)
  const [skipPixels, setSkipPixels] = useState<string>()
  const [skipMaterials, setSkipMaterials] = useState<string>()
  const shareBrush = useStore(composer, s => s.shareBrush)
  const liveBrush = useStore(composer, s => s.editor?.hint)
  const [borrowed, setBorrowed] = useState<AgentDraft['brush']>()
  const [followBrush, setFollowBrush] = useState(false)
  const [withColor, setWithColor] = useState(false)
  const attached = borrowed && borrowed.document === imageRunControl?.documentID
    ? followBrush && liveBrush ? { ...borrowed, hint: withBrushColor(liveBrush, withColor ? liveBrush.color : undefined) } : borrowed
    : undefined
  const prefill = useStore(composer, s => s.prefill)
  const omitPixels = skipPixels === '*' || !!pixelKey && pixelKey === skipPixels
  const omitMaterials = skipMaterials === '*' || !!materialKey && materialKey === skipMaterials
  const insertImages = useStore(composer, s => s.insertImages)
  const [conflict, setConflict] = useState<ConflictDraft>()
  const [needsResolution, setNeedsResolution] = useState(false)
  const [needsSelection, setNeedsSelection] = useState(false)
  const [preparing, setPreparing] = useState<AbortController | null>(null)
  const imageWait = useRef<AbortController | null>(null)
  const locked = busy || !!pending || storageBroken || !!preparing
  const attachBrush = useCallback(() => {
    if (!imageRunControl || !liveBrush) return
    setBorrowed({ document: imageRunControl.documentID, hint: withBrushColor(liveBrush) })
    setWithColor(false)
    setFollowBrush(true)
  }, [imageRunControl, liveBrush])
  // When the artist switches to another tool (e.g. to frame a selection),
  // retain the last visible pen, including the explicit color choice.
  useEffect(() => {
    if (!followBrush || !liveBrush) return
    setBorrowed(old => old && old.document === imageRunControl?.documentID
      ? { ...old, hint: withBrushColor(liveBrush, withColor ? liveBrush.color : undefined) } : old)
  }, [liveBrush, followBrush, withColor, imageRunControl?.documentID])
  useEffect(() => {
    if (!shareBrush || parked || listRead === 'loading') return
    composer.setState({ shareBrush: undefined })
    if (waiting || locked || archivedView || conflict || needsResolution || !liveBrush) {
      setError('请在图像文档就绪后，向新一轮消息附上画笔')
      return
    }
    attachBrush()
    requestAnimationFrame(() => editor.current?.focus())
  }, [shareBrush, parked, listRead, composer, waiting, locked, archivedView, conflict, needsResolution, liveBrush, attachBrush])
  const extension = useDocumentExtension()
  useEffect(() => () => imageWait.current?.abort(), [composer])
  useEffect(() => {
    if (!insertImages || parked || listRead === 'loading' || composer.getState().insertImages !== insertImages) return
    composer.setState({ insertImages: undefined })
    if (archivedView || locked) {
      setError(archivedView ? '请先切换到可编辑的对话，再引用图片' : '消息正在处理，暂时无法引用图片')
      return
    }
    insertMaterials(insertImages)
  }, [insertImages, composer, archivedView, locked, listRead, parked, insertMaterials])
  useEffect(() => {
    if (!prefill || locked || listRead === 'loading') return
    composer.setState({ prefill: false })
    if (waiting || archivedView) {
      setError('请先切换到可以发新消息的对话')
      return
    }
    if (typeof prefill === 'object') {
      if (draft.trim() || needsSelection || conflict || needsResolution) {
        setError('请先处理未发送的草稿，再从对比窗口询问助手')
        return
      }
      setBorrowed(undefined)
      setConflict(prefill)
      setDraft(prefill.canDelegate
        ? '请解释这次冲突，提出局部合并方案，等我确认范围后再处理。'
        : '请解释这次冲突，并说明保留当前或采用候选分别会有什么影响。')
    } else {
      setDraft(old => old.trim() ? old : '请在当前图像文档中起草一张分层、可编辑的底图。画面内容是')
    }
    requestAnimationFrame(() => editor.current?.focus())
  }, [prefill, locked, composer, listRead, waiting, archivedView, draft, needsSelection, conflict, needsResolution])
  function removeConflict() {
    setConflict(undefined)
    setNeedsResolution(false)
  }
  function removeSelection() {
    setNeedsSelection(false)
  }
  const [dismissedSelectionSig, setDismissedSelectionSig] = useState<
    string | null
  >(null)
  const selSig = useMemo(
    () => selectionSignature(canvas, selection),
    [canvas, selection],
  )
  useEffect(() => {
    setDismissedSelectionSig(null)
  }, [selSig, conversation, archivedView])
  // 自动续接只发送委托中明确指定的素材。整理画布时的临时选区仍留给手动消息。
  const [submitAfterCommit, setSubmitAfterCommit] = useState<'manual' | 'extension' | null>(null)
  const selectionPlan = planSelectionAttachments({
    canvas,
    selection,
    existingReferenced: referenced,
    dismissed:
      dismissedSelectionSig !== null && dismissedSelectionSig === selSig,
    suppressed:
      submitAfterCommit === 'extension' ||
      !!editingSceneID || !!imageRunControl ||
      archivedView ||
      !!canvas?.archived ||
      !!waiting ||
      !!command,
    imageCap: catalog?.limits.image_preview_count ?? 8,
    totalCap: catalog?.limits.attachments ?? 10,
  })
  const selectionThumbnails = useThumbnails(
    selectionPlan.attached.map((item) => item.content),
  )
  const effectiveReferencedCount =
    referenced.length + selectionPlan.attached.length
  const effectiveImageCount =
    referenced.filter((item) => item.kind === 'image').length +
    selectionPlan.attached.length
  const hasImage = effectiveImageCount > 0
  const scenesUsed = usedSceneRefs(draft, sceneRefs)
  const usedImages = new Set(Object.values(scenesUsed).filter(ref => ref.image).map(ref => ref.documentID))
  const imageRefLimit = usedImages.size > maxSceneRefs
  const sceneLimit = sceneCount(draft, sceneRefs) > maxSceneRefs
  // 第一层按画布文档列出。场景、图像文档各自计算数量上限。
  const usedDocs = new Set(Object.values(scenesUsed).filter(ref => !ref.image).map((ref) => ref.documentID))
  const sceneMenu = (canvas?.nodes ?? []).flatMap(node => {
    const image = node.metadata.type_key === 'core.layered_image'
    const documentID = node.data.document_id
    if ((!image && node.metadata.type_key !== 'core.scene') || !documentID || node.document_trashed) return []
    const used = image ? usedImages : usedDocs
    return [{
      documentID,
      title: node.metadata.title,
      ...(image && { image: true as const }),
      current: documentID === imageRunControl?.documentID ? composer.getState().editor?.current : undefined,
      disabled: used.size >= maxSceneRefs && !used.has(documentID),
    }]
  })
  const sceneTitle = (documentID: string) =>
    canvas?.nodes.find((node) => node.data.document_id === documentID)
      ?.metadata.title ?? ''
  // 画布上选中的节点在 @ 菜单里排前。
  const focusNode = canvas?.nodes.find((node) => node.id === canvasFocus)
  const highlighted = new Set(
    focusNode
      ? [
          focusNode.metadata.type_key === 'core.scene'
            ? `scene:${focusNode.data.document_id ?? ''}`
            : (focusNode.data.content_revision_id ?? ''),
        ]
      : [],
  )

  if (focusNode?.metadata.type_key === 'core.layered_image') highlighted.add('image:' + focusNode.data.document_id)
  if (imageRunControl) highlighted.add('image:' + imageRunControl.documentID)

  function selectedLayerRef() {
    const selectedImage = composer.getState().editor?.selected
    if (!selectedImage?.objectIDs.length || selectedImage.objectIDs.length > maxSceneRefObjects ||
        (!usedImages.has(selectedImage.documentID) && usedImages.size >= maxSceneRefs)) return null
    return selectedImage
  }

  // 选中进入待选引用：只在选中目标变化时产生（未选 → 选中、A → B）。点进输入框再切出、
  // 选中没变，不会再产生；在画布和 3D 编辑器之间切换只换基线，不产生。
  // undefined means the open scene has not reported its initial selection.
  const editingDoc = imageRunControl?.documentID ?? (scene?.shot
    ? [scene.documentID, scene.shot.shot_id, scene.shot.generation].join('/')
    : editingSceneID)
  const selectionTarget = imageRunControl
    ? imageSelection
    : editingSceneID
    ? scene && scene.selected.length
      ? JSON.stringify([...new Set(scene.selected)].sort())
      : scene ? null : undefined
    : canvasFocus
  const baseline = useRef(selectionTarget)
  const baselineView = useRef(editingDoc)
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const [pendingRequest, setPendingRequest] = useState<string | null>(null)
  function clearPending() {
    editor.current?.setPending(null)
    setPendingKey(null)
    setPendingRequest(null)
  }
  // 选中目标能引用时，返回它在输入框里的键；场景先登记成新的场景引用。
  function pendingTarget(): string | null {
    if (imageRunControl) {
      const selected = selectedLayerRef()
      return selected && !conflict && !needsResolution && !needsSelection ? addSceneRef(selected) : null
    }
    if (editingSceneID) {
      if (!scene?.selected.length || scene.selected.length > maxSceneRefObjects)
        return null
      if (!usedDocs.has(scene.documentID) && usedDocs.size >= maxSceneRefs)
        return null
      return addSceneRef({
        documentID: scene.documentID,
        shot: scene.shot,
        title: scene.shot && scene.targetName ? scene.targetName : sceneTitle(scene.documentID),
        objectIDs: scene.selected,
        names: scene.selected.map((id) => scene.names?.[id] ?? ''),
      })
    }
    if (!focusNode) return null
    if (focusNode.metadata.type_key === 'core.layered_image') {
      const item = sceneMenu.find(item => item.documentID === focusNode.data.document_id && item.image)
      if (!item || item.disabled) return null
      return addSceneRef({ image: true, documentID: item.documentID, title: item.title, objectIDs: [], names: [] })
    }
    if (focusNode.metadata.type_key === 'core.scene') {
      const documentID = focusNode.data.document_id
      if (!documentID || focusNode.document_trashed) return null
      if (!usedDocs.has(documentID) && usedDocs.size >= maxSceneRefs) return null
      return addSceneRef({
        documentID,
        title: focusNode.metadata.title,
        objectIDs: [],
        names: [],
      })
    }
    const revision = focusNode.data.content_revision_id
    return revision && materialRefs.some((ref) => ref.sourceID === revision)
      ? revision
      : null
  }
  useEffect(() => {
    if (baselineView.current !== editingDoc || selectionTarget === undefined ||
        baseline.current === undefined || waiting) {
      baselineView.current = editingDoc
      baseline.current = selectionTarget
      clearPending()
      return
    }
    if (selectionTarget === baseline.current) return
    baseline.current = selectionTarget
    // 补充内容的输入框只收纯文字，没有待选引用。
    const key = waiting || locked ? null : pendingTarget()
    if (key) setPendingRequest(key)
    else clearPending()
    // Only a change of what is selected places a reference.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionTarget, editingDoc, waiting])
  // 登记好的引用渲染进 references 之后，再放进输入框。
  const pendingReady =
    !!pendingRequest && references.some((ref) => ref.sourceID === pendingRequest)
  useEffect(() => {
    if (!pendingRequest || !pendingReady) return
    const placed = editor.current?.setPending(pendingRequest) ?? false
    setPendingKey(placed ? pendingRequest : null)
    setPendingRequest(null)
  }, [pendingRequest, pendingReady])
  // 点发送时先把待选引用转正，等这一轮渲染出新正文后再发，
  // 引用数量、图片能力这些检查都按转正后的正文算。
  function submit() {
    if (capturing) return
    if (pendingKey && !waiting) {
      editor.current?.commitPending()
      setPendingKey(null)
      setSubmitAfterCommit('manual')
      return
    }
    sendDraft()
  }
  useEffect(() => {
    if (!submitAfterCommit) return
    setSubmitAfterCommit(null)
    sendDraft()
    // sendDraft reads the draft after the pending reference was committed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitAfterCommit])
  useEffect(() => {
    const request = extension?.request
    if (!request || !catalog || listRead === 'loading' || parked) return
    // Option cards return to the skill on the original message. A plain
    // conversation stays plain, even when the demo suggests a default skill.
    const selected = catalog.skills.find((s) =>
      s.skill_id === request.skill || (s.slug === request.skill && s.origin === 'platform'))
    const plain = request.skill === ''
    extension.consume()
    if (request.conversation && request.conversation !== conversation) {
      setError('对话已切换，图片已留在画布。请回原对话发送。')
      return
    }
    if ((!plain && !selected) || waiting || archivedView || locked || active) {
      setError(!plain && !selected ? '请检查演示技能是否可用' : '当前对话忙碌或只读，请稍后重新委托')
      return
    }
    if (draft.trim()) {
      setError('已保留输入中的消息，请先发送或清空，再从策划发起委托')
      return
    }
    target(undefined)
    setSkill(selected?.skill_version_id ?? '')
    const refs: AgentMaterial[] = (request.images ?? []).flatMap(node =>
      node.content?.kind === 'image' && node.data.content_revision_id
        ? [{ id: node.data.content_revision_id, alias: 'mref_' + crypto.randomUUID(), kind: 'image' as const, title: node.metadata.title || '图片', content: node.content }]
        : [])
    if (refs.length !== (request.images?.length ?? 0)) {
      setError('图片引用尚未就绪，请从画布重新选择')
      return
    }
    if (refs.length) setMaterials(refs)
    const prefix = request.scene ? '@[' + addSceneRef(request.scene) + '] ' : ''
    setDraft(prefix + refs.map(ref => '@[' + mentionKey(ref) + '] ').join('') + request.text)
    if (request.submit && !attachments.items.length && chosenModel?.available) {
      clearPending()
      setSubmitAfterCommit('extension')
    } else if (request.submit) {
      setError('原委托已恢复。请核对引用和模型后发送。')
    }
    requestAnimationFrame(() => editor.current?.focus())
  }, [extension, catalog, listRead, parked, waiting, archivedView, locked, active, draft, attachments.items.length, chosenModel?.available, conversation])
  const unsupportedImage =
    hasImage &&
    !(waiting ? runImageInput : chosenModel?.capability.image_input)
  const referenceLimit =
    sceneLimit || imageRefLimit ||
    effectiveReferencedCount > (catalog?.limits.attachments ?? 10) ||
    effectiveImageCount > (catalog?.limits.image_preview_count ?? 8)

  const restoreDraft = useCallback((value?: AgentDraft) => {
    if (!value) return
    const source = composer.getState().editor
    setFollowBrush(false)
    setBorrowed(value.resolutionRequired ? undefined : value.brush)
    setSkipPixels(value.omitPixels ? source?.pixelKey ?? '*' : undefined)
    setSkipMaterials(value.omitMaterials ? source?.materialKey ?? '*' : undefined)
    if (value.resolutionRequired) setNeedsResolution(true)
    if (value.selectionRequired) setNeedsSelection(true)
    if (value.conversation) recalled.current = value.conversation
    setConversation(value.conversation)
    setModel(value.model)
    setReasoningEffort(value.reasoningEffort ?? '')
    setSkill(value.skill)
    setMaterials(value.materials ?? [])
    setSceneRefs((old) => ({ ...old, ...value.scenes }))
    // 整段换掉正文时待选引用随之消失。
    setPendingKey(null)
    target(undefined)
    setDraft(value.text)
  }, [composer])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    try {
      const recovered = recoverPendingOnMount(sessionStorage, {
        pendingKey: storageKey,
        reloadKey,
        quickIntentKey,
      })
      pendingRef.current = recovered.pending
      setPending(recovered.pending)
      pendingIsQuickIntentRef.current = recovered.isQuickIntent
      if (recovered.draftToRestore) restoreDraft(recovered.draftToRestore)
    } catch (e) {
      setStorageBroken(true)
      setError(e instanceof Error ? e.message : '待确认操作暂不可读')
    }
  }, [storageKey, reloadKey, quickIntentKey, restoreDraft])
  const queueKey = conversation ? agentQueueKey(account, conversation) : ''
  const queue = queueState.key === queueKey ? queueState.queue : emptyQueue
  // 待确认链拿着的那条由链显示（气泡、重新发送）；它仍留在队列里，被拒时放回队首。
  const shownQueue = queue.items.filter(
    (item) => item.id !== pending?.draft?.queueItem,
  )
  // 换到一个对话就读它的队列；刷新前正在交接的那条，按待确认链认领（见 recoverQueue）。
  useEffect(() => {
    const value = queueKey
      ? recoverQueue(readQueue(queueStorage(), queueKey), pendingRef.current)
      : emptyQueue
    queueRef.current = { key: queueKey, queue: value }
    setQueueState(queueRef.current)
    if (queueKey) writeQueue(queueStorage(), queueKey, value)
  }, [queueKey])
  function updateQueue(
    key: string,
    change: (queue: ConversationQueue) => ConversationQueue,
  ) {
    if (!key) return
    const own = queueRef.current.key === key
    const next = change(
      own ? queueRef.current.queue : readQueue(queueStorage(), key),
    )
    writeQueue(queueStorage(), key, next)
    if (own && mounted.current) {
      queueRef.current = { key, queue: next }
      setQueueState(queueRef.current)
    }
  }
  useEffect(() => {
    if (catalog) {
      const preferred = catalog.models.find(m => m.available && m.model_key === extension?.preferredModel)
      setModel((old) => old || preferred?.model_key || defaultAgentModel(catalog))
    }
  }, [catalog, extension?.preferredModel])
  const preferredConversation = extension?.preferredConversation
  useEffect(() => {
    const abort = new AbortController()
    const initial = (list: Conversation[]) =>
      list.find((c) => c.id === preferredConversation)?.id || list[0]?.id || ''
    if (catalogLifted) {
      if (refresh > 0) onReloadCatalog?.()
      void api
        .read<components['schemas']['CreativeAgentConversationPage']>(
          `/canvases/${encodeURIComponent(canvasID)}/conversations`,
          abort.signal,
        )
        .then((page) => {
          if (abort.signal.aborted) return
          setConversations(page.items)
          setListRead('ready')
          // 只在第一次打开时落到最近的会话；之后空会话是摄影师自己选的「新对话」。
          if (!loaded.current) {
            loaded.current = true
            setConversation((old) => old || initial(page.items))
          }
        })
        .catch((e: unknown) => {
          if (abort.signal.aborted) return
          setError(e instanceof Error ? e.message : '暂时无法加载对话')
          setListRead((old) => (old === 'ready' ? old : 'failed'))
        })
      return () => abort.abort()
    }
    void Promise.all([
      api.read<Catalog>('/agent/catalog', abort.signal),
      api.read<components['schemas']['CreativeAgentConversationPage']>(
        `/canvases/${encodeURIComponent(canvasID)}/conversations`,
        abort.signal,
      ),
    ])
      .then(([directory, page]) => {
        if (abort.signal.aborted) return
        setLocalCatalog(directory)
        setConversations(page.items)
        setListRead('ready')
        setModel((old) => old || defaultAgentModel(directory))
        // 只在第一次打开时落到最近的会话；之后空会话是摄影师自己选的「新对话」。
        if (!loaded.current) {
          loaded.current = true
          setConversation((old) => old || initial(page.items))
        }
      })
      .catch((e: unknown) => {
        if (abort.signal.aborted) return
        setError(e instanceof Error ? e.message : '暂时无法加载对话')
        setListRead((old) => (old === 'ready' ? old : 'failed'))
      })
    return () => abort.abort()
  }, [canvasID, refresh, catalogLifted, onReloadCatalog, preferredConversation])
  useEffect(() => {
    if (!archivedView) return
    const abort = new AbortController()
    void api
      .read<components['schemas']['CreativeAgentConversationPage']>(
        `/canvases/${encodeURIComponent(canvasID)}/conversations?archived=true`,
        abort.signal,
      )
      .then((page) => {
        if (abort.signal.aborted) return
        setArchived(page.items)
        // 进来时落到最近归档的那个，免得面板空着。
        setConversation((old) => old || page.items[0]?.id || '')
      })
      .catch((e: unknown) => {
        if (!abort.signal.aborted)
          setError(e instanceof Error ? e.message : '暂时无法读取已归档的对话')
      })
    return () => abort.abort()
  }, [archivedView, canvasID, refresh])
  useEffect(() => {
    if (!conversation) return
    const abort = new AbortController()
    const read = messageReader(conversation, abort.signal, (value) => {
      if (!abort.signal.aborted) setPageUsage({ conversation, usage: value })
    })
    // 已经读过这个会话就只补新的一段，往前翻出来的历史留着；否则从最新一轮读起。
    const known = windowRef.current
    const update: Promise<(old: ThreadWindow | null) => ThreadWindow | null> =
      known?.conversation === conversation && known.newest
        ? readSince(read, known.newest).then(
            (fresh) => (old) =>
              old?.conversation === conversation ? joinLatest(old, fresh) : old,
          )
        : readTurns(read).then(
            (turns) => () => openWindow(conversation, turns),
          )
    void Promise.all([
      api.read<components['schemas']['CreativeAgentRunPage']>(
        `/conversations/${conversation}/runs`,
        abort.signal,
      ),
      update,
    ])
      .then(([page, apply]) => {
        if (abort.signal.aborted) return
        setRuns(page.items)
        refreshListedRuns(page.items, abort.signal)
        setThreadWindow(apply)
        setThreadRead({ id: conversation, failed: false })
      })
      .catch((e: unknown) => {
        if (abort.signal.aborted) return
        setError(e instanceof Error ? e.message : '对话暂时无法更新')
        // 已经读出来的内容留着，只有一次都没读到才算读取失败。
        setThreadRead((old) =>
          old?.id === conversation ? old : { id: conversation, failed: true },
        )
      })
    return () => abort.abort()
  }, [conversation, refresh, threadRefresh])
  useEffect(() => {
    for (const run of runs) followRun(run.id)
  }, [runs])
  useEffect(() => {
    // Runs outside the latest list can still have cards in the visible history.
    for (const message of thread)
      if (message.role === 'user' && message.run_id) followRun(message.run_id)
  }, [thread])
  useEffect(() => {
    if (!conversation) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let reading = false
    let requested = false
    const refresh = () => {
      if (reading || timer) {
        requested = true
        return
      }
      timer = setTimeout(() => {
        timer = undefined
        requested = false
        reading = true
        setThreadRefresh((value) => value + 1)
        void refreshTaskRuns(conversation, abort.signal).then(() => {
          reading = false
          if (requested && !abort.signal.aborted) refresh()
        })
      }, 100)
    }
    const off = onCanvasInvalidate(refresh)
    void refreshTaskRuns(conversation, abort.signal)
    return () => {
      clearTimeout(timer)
      abort.abort()
      off()
    }
  }, [conversation])
  // 每进入一个会话沿用一次它上次的模型；之后在本会话里改选的不再被刷新覆盖。
  // 待确认的草稿记着摄影师当时选的模型，以草稿为准。
  useEffect(() => {
    if (!catalog || recalled.current === conversation) return
    if (!runs.some((run) => run.conversation_id === conversation)) return
    recalled.current = conversation
    setRecalledConversation(conversation)
    if (pendingRef.current?.draft?.conversation === conversation) return
    const key = recalledModel(runs, conversation, catalog.models)
    if (key) {
      setModel(key)
      const target = catalog.models.find((item) => item.model_key === key)
      setReasoningEffort(recalledReasoningEffort(runs, conversation, target))
    }
  }, [catalog, conversation, runs])
  // A run that moved on (finished, started waiting) changes what the lists hold.
  const moved = runs.some(
    (run, index) => followed[index] && followed[index].state !== run.state,
  )
  useEffect(() => {
    if (!moved) return
    setRefresh((value) => value + 1)
    setNaming(namingPolls)
  }, [moved])
  const listed = archivedView ? (archived ?? []) : conversations
  const current = listed.find((item) => item.id === conversation)
  const waitingForName = naming > 0 && current?.title_source === 'default'
  // 服务端在第一次回答之后才起名，这里短暂地多读几次列表把新名字接回来。
  useEffect(() => {
    if (!waitingForName) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      void api
        .read<components['schemas']['CreativeAgentConversationPage']>(
          `/canvases/${encodeURIComponent(canvasID)}/conversations`,
          abort.signal,
        )
        .then((page) => {
          if (!abort.signal.aborted) setConversations(page.items)
        })
        .catch(() => undefined)
        .finally(() => {
          if (!abort.signal.aborted) setNaming((value) => value - 1)
        })
    }, namingInterval)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [waitingForName, naming, canvasID])
  function savePending(
    expected: PendingAgentChain | null,
    value: PendingAgentChain | null,
  ): boolean {
    if (
      !mounted.current ||
      !replacePendingChain(sessionStorage, storageKey, expected, value)
    )
      return false
    pendingRef.current = value
    setPending(value)
    if (!value) {
      pendingIsQuickIntentRef.current = false
      clearQuickIntentPending(sessionStorage, quickIntentKey)
    }
    return true
  }
  function owns(chain: PendingAgentChain): boolean {
    return (
      mounted.current && ownsPendingChain(sessionStorage, storageKey, chain)
    )
  }
  // keepDraft leaves the composer alone: compacting from the ring is not
  // sending what the creator is still writing.
  // 来自队列的一条（draft.queueItem）不碰输入框：送达才移出队列，结果未知时留在
  // 队列里显示发送中，被拒由调用方放回队首。
  // 说明更新、要刷新页面时先存下草稿，刷新后找回（队列里的那条本来就存着）。
  function keepForReload(value?: AgentDraft) {
    if (!value || value.queueItem) return
    try {
      sessionStorage.setItem(reloadKey, JSON.stringify(value))
    } catch {
      // 存不下只是刷新后找不回，草稿此刻仍在输入框里。
    }
  }
  // 新消息、插队、补充、重试、队列发出和重新发送都走这里。同意在别处撤回或说明
  // 更新时，清掉本机记的状态，重新弹出说明；同意后用同一份草稿再发一次。被拒
  // 的那次什么都没留下，再发换新的操作号。
  async function perform(
    command: PendingAgentChain,
    keepDraft = false,
    reloadDraftOverride?: () => AgentDraft | undefined,
  ): Promise<SendOutcome> {
    const outcome = await performOnce(command, keepDraft, reloadDraftOverride)
    if (outcome.kind === 'rejected' && !isConsentRefusal(outcome.error) && !command.draft?.queueItem)
      trackSelection(command.steps.at(-1)?.payload.image_context)
    if (
      outcome.kind !== 'rejected' ||
      !isConsentRefusal(outcome.error) ||
      !mounted.current
    )
      return outcome
    const { chain } = outcome
    const draftToKeep = keepDraft
      ? (reloadDraftOverride ?? (() => composerDraftRef.current))
      : () => chain.draft
    if (!(await notice.confirm(() => keepForReload(draftToKeep()))))
      return outcome
    if (!mounted.current) return outcome
    return performOnce(
      {
        ...chain,
        steps: chain.steps.map((step) => agentStep(step.path, step.payload)),
      },
      keepDraft,
      reloadDraftOverride,
    )
  }
  async function performOnce(
    command: PendingAgentChain,
    keepDraft = false,
    reloadDraftOverride?: () => AgentDraft | undefined,
  ): Promise<SendOutcome> {
    if (performing.current || !mounted.current) return { kind: 'skipped' }
    const queued = command.draft?.queueItem
    // 插队和补充不是一条新消息：刚发出的那条消息与它无关。
    const input = isRunInput(command)
    performing.current = true
    setBusy(true)
    setError('')
    try {
      // 上一个运行的停止还没落定时先等它：会话要等停止提交后才空出来。等待时
      // 输入框随 busy 锁着，后面的消息不会被吞掉；这时又点了停止，就不发了。
      const ready = await afterStop()
      if (!ready || stopOnStart.current) {
        if (mounted.current && !input) setOutgoing(null)
        if (mounted.current && !queued && !keepDraft) restoreDraft(command.draft)
        return { kind: 'skipped' }
      }
      if (!savePending(pendingRef.current, command)) {
        if (mounted.current && !input) setOutgoing(null)
        if (mounted.current && !pendingRef.current && !queued && !keepDraft)
          restoreDraft(command.draft)
        return { kind: 'skipped' }
      }
      if (keepDraft) {
        pendingIsQuickIntentRef.current = true
        writeQuickIntentPending(
          sessionStorage,
          quickIntentKey,
          command,
          reloadDraftOverride?.() ?? composerDraftRef.current,
        )
      }
      const outcome = await performAgentChain(
        command,
        { owns, save: savePending },
        (path, body, operation) =>
          api.send<Reply>(account, path, body, operation),
      )
      let waitForAutomatic = false
      if (queued && !input && outcome.kind === 'rejected' &&
        outcome.error instanceof ApiError && outcome.error.code === 'creative_agent_busy') {
        const details = outcome.error.details
        const id = details && 'active_run_id' in details ? details.active_run_id : undefined
        if (typeof id === 'string') {
          const holder = await api.read<AgentRun>(
            `/agent-runs/${encodeURIComponent(id)}`,
            AbortSignal.timeout(3000),
          ).catch(() => undefined)
          waitForAutomatic = holder?.trigger_kind === 'background_tool' &&
            holder.conversation_id === command.draft?.conversation
        }
      }
      if (queued && command.draft && (outcome.kind === 'done' || outcome.kind === 'lost'))
        updateQueue(agentQueueKey(account, command.draft.conversation), (q) =>
          removeQueued(q, queued),
        )
      if (outcome.kind === 'lost') {
        if (mounted.current && !input) setOutgoing(null)
        return outcome
      }
      if (outcome.kind === 'done') {
        const reply = outcome.reply as Reply
        if ('trigger_message_id' in reply) {
          trackSelection(command.steps.at(-1)?.payload.image_context, reply.id)
          if (!input) setOutgoing((old) => old && acceptOutgoing(old, reply))
          setConversation(reply.conversation_id)
          if (!keepDraft && !queued) {
            if (command.draft?.resolutionRequired) removeConflict()
            if (command.draft?.selectionRequired) removeSelection()
            if (replyTarget) notesByTarget.current.delete(conversation + '/' + replyTarget.key)
            target(undefined)
            setDraft('')
            setMaterials([])
            attachments.clear()
            setDismissedSelectionSig(null)
          }
          setRuns((old) => [reply, ...old.filter((run) => run.id !== reply.id)])
          followLatest()
          if (stopOnStart.current || command.stopped) stop(reply)
        }
      } else if (outcome.kind === 'rejected' && isConsentRefusal(outcome.error)) {
        // 同意在别处撤回或说明更新了：本机记的状态作废，草稿照常放回；perform
        // 接着重新弹出说明，取消时留下这句提示。
        forgetConsent(account)
        setError('发送前说明需要重新确认，这条消息没有发出')
      } else if (
        !(outcome.kind === 'rejected' && (stopOnStart.current || command.stopped ||
          waitForAutomatic))
      ) {
        // 已经停了的那条被拒：没有运行要停，草稿照常放回，不再报错。
        setError(
          sceneReferenceGone(outcome)
            ? Object.values(outcome.chain.draft?.scenes ?? {}).some(ref => ref.image)
              ? '引用的文档、图层或蒙版已不可用，请重新选择' : unavailableSceneMessage
            : outcome.error instanceof Error
              ? outcome.error.message
              : '提交结果暂不确定，请确认原操作',
        )
      }
      // 结果未知时链还留着，重新发送重放的是同一操作：停止要跟着链走。
      if (
        outcome.kind === 'unknown' &&
        stopOnStart.current &&
        !outcome.chain.stopped
      )
        savePending(outcome.chain, { ...outcome.chain, stopped: true })
      if (outcome.kind === 'rejected' || outcome.kind === 'unknown') {
        // 原文回到输入框：明确被拒时链已清掉，可以改了再发；结果未知时链还在，
        // 输入框随链锁着，等确认送达或重新发送。建好的对话照样留着。
        if (!input) setOutgoing(null)
        if (!queued && !keepDraft) restoreDraft(outcome.chain.draft)
      }
      const reread =
        outcome.kind === 'done' ? refreshAfterSend(command, outcome.reply) : 'all'
      if (reread === 'thread') setThreadRefresh((value) => value + 1)
      else if (reread === 'all') setRefresh((value) => value + 1)
      return waitForAutomatic ? { ...outcome, waitForAutomatic } : outcome
    } catch (e) {
      if (mounted.current) {
        if (!input) setOutgoing(null)
        if (!queued && !keepDraft) restoreDraft(command.draft)
        setError(e instanceof Error ? e.message : '提交结果暂不确定，请确认原操作')
      }
      return { kind: 'skipped' }
    } finally {
      performing.current = false
      stopOnStart.current = false
      if (mounted.current) setBusy(false)
    }
  }
  // 运行还没建好就点了停止：先显示停止，建好后由 perform 接着取消。
  function stopStarting() {
    stopOnStart.current = true
    setStartStopped(true)
    setError('')
  }
  // 点停止立刻显示已停止，请求在后台发出；失败时恢复成运行中并提示。
  // 队列随显示的停止当帧暂停，停止失败时一起复原，这一轮结束后照常发出队首。
  function stop(run: AgentRun) {
    const key = agentQueueKey(account, run.conversation_id)
    const before =
      queueRef.current.key === key ? queueRef.current.queue : readQueue(queueStorage(), key)
    const checkPaint = runningPaintChecks(account, run.id)
    freezeStopping(run)
    setError('')
    const request = cancelUntilFinished(run.id).then(
      (reply) => {
        if (reply.state === 'cancelled') checkPaint()
        setRuns((old) =>
          old.map((item) => (item.id === reply.id ? reply : item)),
        )
        return true
      },
      () => {
        releaseStopping(run.id)
        updateQueue(key, (q) =>
          q.settledRun === run.id
            ? { ...q, paused: before.paused, settledRun: before.settledRun }
            : q,
        )
        if (mounted.current) setError('停止没有成功，请重试')
        return false
      },
    )
    stopRequest.current = request
    void request.finally(() => {
      if (stopRequest.current === request) stopRequest.current = null
    })
  }
  // 更早版本记下的回执会原样回放出未结束的状态；换一个新的操作号再停一次。
  async function cancelUntilFinished(id: string): Promise<AgentRun> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const step = agentStep(`/agent-runs/${id}/cancel`, {})
      const reply = await api.send<AgentRun>(
        account,
        step.path,
        stepBody(step),
        step.operation,
      )
      if (isFinished(reply)) return reply
    }
    throw new Error('run still active after cancel')
  }
  // 停止还没落定时，新消息等它（见 perform）。
  function afterStop(): Promise<boolean> {
    return stopRequest.current ?? Promise.resolve(true)
  }
  // /compact: the whole submission is the command, with its focus if any.
  function sendCommand(
    value: NonNullable<ReturnType<typeof parseCommand>>,
    keepDraft = false,
  ) {
    if (locked || active || waiting) return
    if (!conversation) {
      setError('新对话还没有可以整理的内容')
      return
    }
    if (!chosenModel?.available) return
    const effectiveEffort = resolveReasoningEffort(chosenModel, reasoningEffort)
    const chain: PendingAgentChain = {
      steps: messageSteps(conversation, {
        model,
        ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
        segments: [commandSegment(value)],
      }),
      ...(keepDraft
        ? {}
        : {
            draft: {
              conversation,
              model,
              ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
              skill,
              text: draft,
              materials: [],
            },
          }),
    }
    void notice.confirm(() => keepForReload(chain.draft)).then((ok) => {
      if (!ok) return
      showOutgoing(outgoingParts([commandSegment(value)], titleOf), !keepDraft)
      void perform(chain, keepDraft)
    })
  }
  // 补全命令后光标立刻落到末尾：编辑器应用新文本时会把光标放回原处，
  // 留到下一帧再移，紧跟着敲的字会插进命令中间。
  function completeDraft(text: string) {
    flushSync(() => setDraft(text))
    editor.current?.focus()
  }
  const activeRef = useRef(active)
  activeRef.current = active
  const queueKeyRef = useRef(queueKey)
  queueKeyRef.current = queueKey
  const consumedIntents = useRef(new Set<string>())
  const [blockedQuickIntent, setBlockedQuickIntent] = useState<{
    intent: AgentQuickIntent
    message: string
  } | null>(null)
  function trialWait(runID: string, segments: SteerSegment[]) {
    const source = composer.getState().editor
    if (!source?.waitForTrial || !source.selected.documentID) return
    const trials = imageTrials(shownRun(useAgentRuns.getState(), runID)?.blocks ?? [], runID)
    const targets = selectedTrialTargets(trials, source.selected.documentID, segments)
    if (!targets) return
    const controller = new AbortController()
    imageWait.current = controller
    setPreparing(controller)
    return source.waitForTrial(targets, controller.signal)
      .then(() => mounted.current && !controller.signal.aborted)
      .catch((err: unknown) => {
        if (mounted.current && !controller.signal.aborted) setError(err instanceof Error ? err.message : '原稿尚未同步')
        return false
      }).finally(() => {
        if (imageWait.current !== controller) return
        imageWait.current = null
        if (mounted.current) setPreparing(null)
      })
  }

  function sendDraft() {
    if (imageWait.current || capturing) return
    if ((conflict || needsResolution) && (!conflict || waiting || command || !imageRunControl || needsSelection)) {
      setError('请从对比窗口重新询问助手，或移除冲突引用后再发送')
      return
    }
    if (needsSelection) {
      setError('旧草稿的选区限制已失效，请核对后移除限制再发送')
      return
    }
    // 只敲了命令的开头时，回车补全命令，不当文字发出去。
    const completed = waiting ? null : completeCommand(draft)
    if (completed) {
      completeDraft(completed)
      return
    }
    if (command) {
      sendCommand(command)
      return
    }
    if (
      (!draft.trim() && !uploaded.length) ||
      locked ||
      attachments.uploading ||
      attachments.failed
    )
      return
    const selected = waiting
      ? undefined
      : catalog?.skills.find((item) => item.skill_version_id === skill)
    const editing = sceneContext.getState()
    const openScene = editing?.documentID === editingSceneID ? editing : null
    const effectiveEffort = resolveReasoningEffort(chosenModel, reasoningEffort)
    // 在能力检查、首次外发同意和排队之前统一冻结一份提交快照：
    // 同意弹窗取消不丢失草稿，弹窗或排队期间切换画布选区不影响已冻结内容。
    let frozen: FrozenSubmission
    try {
      const topic = !waiting && !active && !imageRunControl && !sceneCount(draft,sceneRefs) ? replyTarget : undefined
      if (topic && !canvas?.nodes.some(node=>node.data.document_id===topic.scene.documentID)) throw Error('原来的讨论对象已经移除。请移除引用或重新选择。')
      const more = topic ? { [sceneRefKey()]: topic.scene } : {}
      frozen = freezeComposerSubmission({
        draft: topic ? '@['+Object.keys(more)[0]+'] '+topic.context+'\n'+draft : draft,
        references: topic ? [...references,...sceneReferences(more)] : references,
        mentioned,
        uploaded,
        selectionAttached: selectionPlan.attached,
        scenesUsed: topic ? {...scenesUsed,...more}:scenesUsed,
        sceneRefs: topic ? {...sceneRefs,...more}:sceneRefs,
        conversation,
        model,
        reasoningEffort: effectiveEffort,
        skill,
        selectedSkill: selected,
        openScene,
        titleOf,
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : '引用不可用')
      return
    }
    const frozenUnsupportedImage =
      frozen.hasImage &&
      !(waiting ? runImageInput : chosenModel?.capability.image_input)
    if (frozenUnsupportedImage || referenceLimit) return
    for (const item of frozen.referenced)
      knownTitles.current.set(item.id, item.title)
    // 补充和插队一样带片段：文字、引用、附件都可以。
    if (waiting) {
      const supplement = steerSegments(frozen.send.segments)
      if (!supplement) {
        setError('文档引用只能在新消息中发送')
        return
      }
      const send = () => perform(
        single(
          `/agent-runs/${waiting.id}/supplements`,
          {
            expected_revision: waiting.revision,
            waiting_token: waiting.waiting_token,
            instruction_segments: supplement,
          },
          frozen.saved,
        ),
      )
      const ready = trialWait(waiting.id, supplement)
      if (!ready) void send()
      else void ready.then(ok => { if (ok) void send() })
      return
    }
    if (!chosenModel?.available) return
    // 新消息才会带出新内容，先过首次外发说明；取消时草稿原样留在输入框，
    // 要刷新看新版说明时先存下。
    const source = composer.getState().editor
    if (imageRunControl && !source) {
      setError('请等待图像文档就绪，并完成当前编辑后再发送')
      return
    }
    if (conflict) frozen.saved.resolutionRequired = true
    if (source && attached && !conflict) frozen.saved.brush = structuredClone(attached)
    if (source && omitPixels) frozen.saved.omitPixels = true
    if (source && omitMaterials) frozen.saved.omitMaterials = true
    const controller = new AbortController()
    if (source) {
      imageWait.current = controller
      setPreparing(controller)
    }
    void notice.confirm(() => keepForReload(frozen.saved)).then(async (ok) => {
      if (!ok || !mounted.current || controller.signal.aborted) return
      if (source) {
        frozen.send.image = await source.prepare(controller.signal, conflict, Object.values(scenesUsed), {
          pixels: omitPixels, materials: omitMaterials,
        }, frozen.saved.brush?.hint)
        if (!mounted.current || controller.signal.aborted) return
        frozen.steer = null
        imageWait.current = null
        setPreparing(null)
      }
      // 点击「加入排队」后，即使发送检查或图像同步期间本轮结束，也让原对话
      // 的队列处理终态。停止或部分完成时，不能把这条消息变成一次直接发送。
      if (queueKey && (active || (activeRef.current && queueKeyRef.current === queueKey))) {
        updateQueue(queueKey, (q) =>
          enqueue(q, {
            id: crypto.randomUUID(),
            parts: frozen.parts,
            draft: frozen.saved,
            send: frozen.send,
            steer: frozen.steer,
            hasImage: frozen.hasImage,
          }),
        )
        if (queueKeyRef.current === queueKey) {
          removeSelection()
          removeConflict()
          clearComposer()
        }
        return
      }
      showOutgoing(frozen.parts)
      await sendMessage(frozen.send, frozen.saved)
    }).catch((error: unknown) => {
      if (mounted.current && !controller.signal.aborted)
        setError(error instanceof Error ? error.message : '图像尚未同步，指令未发送')
    }).finally(() => {
      if (imageWait.current !== controller) return
      imageWait.current = null
      if (mounted.current) setPreparing(null)
    })
  }
  // 输入框和队列共用这一段：队列发出的请求与当时直接发送的完全一致。第一条
  // 消息顺带建对话，几步一起记进待确认链：建对话的结果不确定时，重放的也是
  // 同一个操作，不会多出空对话。
  function sendMessage(
    send: QueuedMessage['send'],
    saved: AgentDraft,
    keepDraft = false,
    reloadDraftOverride?: () => AgentDraft | undefined,
  ) {
    return perform(
      {
        steps: [
          ...(saved.conversation ? [] : [conversationStep(canvasID)]),
          ...messageSteps(saved.conversation || conversationSlot, send),
        ],
        ...(keepDraft ? {} : { draft: saved }),
      },
      keepDraft,
      reloadDraftOverride,
    )
  }
  function currentComposerDraftForReload(): AgentDraft | undefined {
    if (!draft.trim() && !skill && !referenced.length) return undefined
    const effectiveEffort = resolveReasoningEffort(chosenModel, reasoningEffort)
    return {
      conversation,
      model,
      ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
      skill,
      text: revisionText(draft, references),
      materials: draftMaterials([...mentioned, ...uploaded]),
      ...(attached && !conflict && !needsResolution && { brush: attached }),
      ...(omitPixels && { omitPixels: true as const }),
      ...(omitMaterials && { omitMaterials: true as const }),
      ...(Object.keys(scenesUsed).length ? { scenes: scenesUsed } : {}),
      ...((conflict || needsResolution) ? { resolutionRequired: true as const } : {}),
      ...(needsSelection ? { selectionRequired: true as const } : {}),
    }
  }
  const composerDraftRef = useRef<AgentDraft | undefined>(undefined)
  composerDraftRef.current = currentComposerDraftForReload()
  function switchToFreshChatKeepDraft() {
    setArchivedView(false)
    setSteering(null)
    setConversation('')
    setThreadWindow(null)
    setRuns([])
    setRenaming(null)
    setDismissedSelectionSig(null)
  }
  function dispatchQuickIntent(
    intent: AgentQuickIntent,
    options: {
      targetConversation: string
      modelKey: string
      enqueueActive: boolean
    },
  ) {
    const targetModel = catalog?.models.find(
      (item) => item.model_key === options.modelKey,
    )
    const effectiveEffort = resolveReasoningEffort(targetModel, reasoningEffort)
    const frozen = freezeQuickIntentSubmission(
      intent,
      options.targetConversation,
      options.modelKey,
      null,
      effectiveEffort,
    )
    knownTitles.current.set(intent.contentRevisionID, intent.contentTitle)
    const keepComposerDraft = () => {
      const currentDraft = composerDraftRef.current
      if (!currentDraft) return undefined
      return options.targetConversation === ''
        ? { ...currentDraft, conversation: '' }
        : currentDraft
    }
    void notice
      .confirm(() => keepForReload(keepComposerDraft()))
      .then((ok) => {
        if (!ok || !mounted.current) return
        const targetKey = options.targetConversation
          ? agentQueueKey(account, options.targetConversation)
          : ''
        if (
          targetKey &&
          (options.enqueueActive ||
            (!!activeRef.current && queueKeyRef.current === targetKey))
        ) {
          updateQueue(targetKey, (q) =>
            enqueue(q, {
              id: crypto.randomUUID(),
              parts: frozen.parts,
              draft: frozen.saved,
              send: frozen.send,
              steer: null,
              hasImage: true,
            }),
          )
          return
        }
        showOutgoing(frozen.parts, false, options.targetConversation)
        void sendMessage(frozen.send, frozen.saved, true, keepComposerDraft)
      })
  }
  // 冷开面板时等模型、会话列表、活动运行与上次模型恢复全部就绪后，只消费一次冻结意图。
  const recallSettled =
    !conversation ||
    !runs.some((run) => run.conversation_id === conversation) ||
    recalledConversation === conversation
  const panelReadyForIntent =
    !!catalog &&
    !!model &&
    listRead === 'ready' &&
    !busy &&
    !pending &&
    !storageBroken &&
    (archivedView ||
      !conversation ||
      (threadRead?.id === conversation && !threadRead.failed && recallSettled))
  useEffect(() => {
    if (!quickIntent || quickIntent.canvasID !== canvasID) return
    if (consumedIntents.current.has(quickIntent.id)) return
    const decision = decideQuickIntentAction({
      canvasArchived: !!canvas?.archived,
      panelReady: panelReadyForIntent,
      archivedView,
      conversationArchived: !!current?.archived,
      hasWaitingRun: !!waiting,
      hasActiveRun: !!active,
      chosenModel,
    })
    if (decision.action === 'wait') return
    consumedIntents.current.add(quickIntent.id)
    onConsumeQuickIntent?.(quickIntent.id)
    setBlockedQuickIntent(null)
    if (decision.action === 'canvas_archived' || decision.action === 'waiting_input') {
      setError(decision.message)
      return
    }
    if (
      decision.action === 'unsupported_image' ||
      decision.action === 'model_unavailable'
    ) {
      if (decision.switchToFreshChat) switchToFreshChatKeepDraft()
      setBlockedQuickIntent({ intent: quickIntent, message: decision.message })
      return
    }
    if (decision.action === 'enqueue') {
      dispatchQuickIntent(quickIntent, {
        targetConversation: conversation,
        modelKey: model,
        enqueueActive: true,
      })
      return
    }
    if (decision.switchToFreshChat) {
      switchToFreshChatKeepDraft()
      dispatchQuickIntent(quickIntent, {
        targetConversation: '',
        modelKey: model,
        enqueueActive: false,
      })
      return
    }
    dispatchQuickIntent(quickIntent, {
      targetConversation: conversation,
      modelKey: model,
      enqueueActive: false,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- consumes one-shot intent once ready
  }, [
    quickIntent,
    canvasID,
    canvas?.archived,
    panelReadyForIntent,
    archivedView,
    current?.archived,
    waiting,
    active,
    chosenModel,
    conversation,
    model,
    onConsumeQuickIntent,
  ])
  // 切换为支持识图的模型后自动发出因非视觉模型暂缓的设定图意图。
  useEffect(() => {
    if (
      !blockedQuickIntent ||
      !chosenModel?.available ||
      !chosenModel.capability.image_input ||
      waiting ||
      locked ||
      archivedView ||
      canvas?.archived
    )
      return
    const next = blockedQuickIntent.intent
    setBlockedQuickIntent(null)
    dispatchQuickIntent(next, {
      targetConversation: conversation,
      modelKey: model,
      enqueueActive: !!active,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- resumes blocked intent when vision model is picked
  }, [
    blockedQuickIntent,
    chosenModel,
    waiting,
    locked,
    archivedView,
    canvas?.archived,
    conversation,
    model,
    active,
  ])
  // 队首发出：抢不到会话槽时放回队首等占槽运行结束；场景失效时移回输入框更换引用；其他拒绝暂停。
  function returnToQueue(
    queue: ConversationQueue,
    item: QueuedMessage,
    outcome: SendOutcome,
    pause = true,
  ) {
    if (item.send.image && outcome.kind === 'rejected' && outcome.error instanceof ApiError &&
        outcome.error.code !== 'creative_agent_busy' && [400, 403, 404, 409, 410, 422].includes(outcome.error.status))
      return returnImageDraft(queue, item)
    const gone = sceneReferenceGone(outcome)
    return putBack(queue, gone ? { ...item, sceneUnavailable: true } : item, gone || pause)
  }

  const draftOccupied = !!attached || !!conflict || needsSelection || needsResolution || !!draft.trim() || !!skill || attachments.items.length > 0
  function restoreQueuedDraft(item: QueuedMessage) {
    if (locked || draftOccupied || !(item.sceneUnavailable || item.imageUnavailable) || item.sending) return
    if (item.imageUnavailable && item.send.image?.document_id !== imageRunControl?.documentID) {
      setError('请打开这条消息原来的图像文档，再移回输入框')
      return
    }
    clearPending()
    restoreDraft(item.draft)
    updateQueue(queueKey, (q) => removeQueued(q, item.id))
    setError(item.imageUnavailable || item.send.segments.some(segment => segment.type === 'image_ref')
      ? '消息已移回输入框，请确认图层和操作范围后再发送' : unavailableSceneMessage)
  }

  async function sendQueued(item: QueuedMessage) {
    let send = item.send
    if (send.image) {
      const controller = new AbortController()
      const key = agentQueueKey(account, item.draft.conversation)
      const editor = composer.getState().editor
      imageWait.current = controller
      setPreparing(controller)
      try {
        if (!editor) throw new Error('请打开原图像文档并等候同步，再继续发送')
        const image = await editor.refresh(send.image, controller.signal)
        controller.signal.throwIfAborted()
        if (!mounted.current || queueKeyRef.current !== key) throw new Error('已暂停发送')
        send = { ...send, image }
      } catch (error) {
        if (mounted.current && !controller.signal.aborted)
          setError(error instanceof Error ? error.message : '请重新确认图像')
        updateQueue(key, q => controller.signal.aborted || !editor
          ? putBack(q, item, true) : returnImageDraft(q, item))
        return
      } finally {
        if (imageWait.current === controller) {
          imageWait.current = null
          if (mounted.current) setPreparing(null)
        }
      }
    }
    showOutgoing(item.parts, false)
    const outcome = await sendMessage(send, {
      ...item.draft,
      queueItem: item.id,
    })
    if (outcome.kind === 'rejected' || outcome.kind === 'skipped')
      updateQueue(agentQueueKey(account, item.draft.conversation), (q) =>
        returnToQueue(
          q,
          item,
          outcome,
          outcome.kind !== 'rejected' || !outcome.waitForAutomatic,
        ),
      )
  }
  // 插队：运行进行中走 steers，等补充时走 supplements。气泡同帧出现，
  // 受理后等运行的块里有了它再撤掉；被拒放回队首，本轮结束后照常发出。
  async function steerQueued(item: QueuedMessage) {
    const run = latest
    if (!run || !item.steer || locked) return
    const key = queueKey
    const supplementing = run.state === 'waiting_input'
    const ready = supplementing && trialWait(run.id, item.steer)
    if (ready && !await ready) return
    updateQueue(key, (q) => markSending(q, item.id))
    setSteering({ run: run.id, parts: item.parts })
    followLatest()
    const draft = { ...item.draft, queueItem: item.id }
    const outcome = await perform(
      supplementing
        ? single(
            `/agent-runs/${run.id}/supplements`,
            {
              expected_revision: run.revision,
              waiting_token: run.waiting_token,
              instruction_segments: item.steer,
            },
            draft,
          )
        : single(
            `/agent-runs/${run.id}/steers`,
            { instruction_segments: item.steer },
            draft,
          ),
    )
    if (!mounted.current) return
    if (outcome.kind === 'done') {
      const seq = (outcome.reply as AgentRun).last_event_seq
      setSteering((old) => old && { ...old, seq })
    } else if (outcome.kind !== 'unknown') setSteering(null)
    if (outcome.kind !== 'rejected' && outcome.kind !== 'skipped') return
    updateQueue(key, (q) => putBack(q, item))
    steerRefused(outcome, supplementing)
  }
  function steerRefused(outcome: SendOutcome, supplementing: boolean) {
    if (
      outcome.kind === 'rejected' &&
      outcome.error instanceof ApiError &&
      [409, 413].includes(outcome.error.status)
    )
      setError(
        supplementing
          ? '这一轮不能再补充，停止本轮后点「继续发送」'
          : '这一轮不能再插入，会在本轮结束后发送',
      )
  }
  // 重放待确认链。来自队列的那条结果未知时还在队列里（发送中）：被拒就放回
  // 队首，和第一次被拒一样，输入框里正在写的不动。
  async function resend() {
    const saved = pendingRef.current
    if (!saved) return
    stopOnStart.current = false
    setStartStopped(false)
    const keepDraft = pendingIsQuickIntentRef.current || !saved.draft
    const outcome = await perform(
      saved,
      keepDraft,
      keepDraft ? () => composerDraftRef.current : undefined,
    )
    if (!mounted.current) return
    const input = isRunInput(saved)
    const queued = saved.draft?.queueItem
    if (queued && saved.draft && outcome.kind === 'rejected') {
      updateQueue(agentQueueKey(account, saved.draft.conversation), (q) => {
        const item = q.items.find((other) => other.id === queued)
        if (!item) return q
        return input
          ? putBack(q, item)
          : returnToQueue(q, item, outcome, !outcome.waitForAutomatic)
      })
      if (input)
        steerRefused(outcome, saved.steps[0]?.path.endsWith('/supplements') ?? false)
    }
    if (!input) return
    if (outcome.kind === 'done') {
      const seq = (outcome.reply as AgentRun).last_event_seq
      setSteering((old) => old && { ...old, seq })
    } else if (outcome.kind !== 'unknown') setSteering(null)
  }
  // 「继续发送」：运行还在进行就只解除暂停，等它结束；否则立刻发出队首。
  function resumeSending() {
    if (locked || queue.items[0]?.imageUnavailable || queue.items[0]?.sceneUnavailable) return
    if (latest) {
      updateQueue(queueKey, (q) => ({ ...q, paused: false }))
      return
    }
    let next: QueuedMessage | undefined
    updateQueue(queueKey, (q) => {
      const resumed = resumeQueue(q, newest?.id)
      next = resumed.send
      return resumed.queue
    })
    if (next) void sendQueued(next)
  }
  // 最新一轮成功结束就发出队首；停止、失败、中途出错则暂停（见 nextQueueAction）。
  // 只看正在看的这个对话。
  const newest = live.at(0)
  const recoveryHint = newest?.error_code === 'creative_observation_stalled'
    ? '说说要处理的细节，或框选区域后描述目标…'
    : newest?.error_code?.startsWith('creative_checkpoint_')
      ? '可以先让助手核对已完成的步骤，再决定从哪里接手…'
      : undefined
  const queueReady = !locked && !archivedView
  useEffect(() => {
    if (!queueKey || queueRef.current.key !== queueKey) return
    const { queue: next, send } = nextQueueAction(
      queueRef.current.queue,
      newest,
      queueReady,
    )
    if (next !== queueRef.current.queue) updateQueue(queueKey, () => next)
    if (send) void sendQueued(send)
    // 按最新一轮的状态和队列本身求值；函数只读 ref 和当前对话。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueKey, newest?.id, newest?.state, queueReady, queue.items.length, queue.paused])
  // 插进去的那条已经出现在运行的块里：乐观气泡让位。
  const steeredSeq = useAgentRuns((store) =>
    steering ? shownRun(store, steering.run)?.seq : undefined,
  )
  useEffect(() => {
    if (
      steering?.seq &&
      steeredSeq &&
      BigInt(steeredSeq) >= BigInt(steering.seq)
    )
      setSteering(null)
  }, [steering, steeredSeq])
  function clearComposer() {
    setFollowBrush(false)
    setBorrowed(undefined)
    skippedSkill.current = false
    setSkipPixels(undefined)
    setSkipMaterials(undefined)
    setDraft('')
    setSkill('')
    setMaterials([])
    setSceneRefs({})
    setDismissedSelectionSig(null)
    clearPending()
    attachments.clear()
  }
  // 点发送就把这条画进对话、清空输入框；草稿已记在待确认链里，没送达会放回来。
  function showOutgoing(
    parts: MessagePart[],
    clear = true,
    targetConversation = conversation,
  ) {
    stopOnStart.current = false
    setStartStopped(false)
    setOutgoing({ conversation: targetConversation, parts })
    if (clear) clearComposer()
    followLatest()
  }
  // 引用的标题：画布或素材库里选的，或者刚上传的附件。
  function titleOf(revisionID: string) {
    return (
      references.find((item) => item.revisionID === revisionID)?.title ??
      uploaded.find((item) => item.id === revisionID)?.title ??
      selectionPlan.attached.find((item) => item.id === revisionID)?.title ??
      knownTitles.current.get(revisionID)
    )
  }
  const titleRef = useRef(titleOf)
  titleRef.current = titleOf
  const editCharacterRef = useRef(onEditCharacter)
  editCharacterRef.current = onEditCharacter
  const placeCharacterRef = useRef(onPlaceCharacter)
  placeCharacterRef.current = onPlaceCharacter
  const hasEditCharacter = !!onEditCharacter
  const hasPlaceCharacter = !!onPlaceCharacter
  const turn = useMemo<TurnContext>(
    () => ({
      canvas,
      account,
      taskReadOnly: archivedView || !!canvas?.archived,
      stopRun: latest && !locked && !archivedView && !canvas?.archived
        ? { id: latest.id, stop: () => stop(latest) } : undefined,
      chooseTrial: locked || archivedView ? undefined : (id, ordinal, trial) => {
        const view = shownRun(useAgentRuns.getState(), id)
        if (view?.run.state !== 'waiting_input') return
        setDraft(old => {
          const keep = old.replace(/(?:^|\n)请采用试画 \d+（trial_[a-f0-9-]{36}）。$/u, '').trimEnd()
          return [keep, trialChoice(ordinal, trial)].filter(Boolean).join('\n')
        })
        editor.current?.focus()
      },
      titleOf: (revisionID) => titleRef.current(revisionID),
      onEditCharacter: hasEditCharacter
        ? (asset) => editCharacterRef.current?.(asset)
        : undefined,
      onPlaceCharacter: hasPlaceCharacter
        ? (asset) =>
            placeCharacterRef.current?.(asset) ?? Promise.resolve(false)
        : undefined,
      retry:
        locked || archivedView
          ? undefined
          : (runID, stepID) => {
              const run = runs.find((item) => item.id === runID)
              if (run)
                void perform(
                  single(`/agent-runs/${runID}/retry`, {
                    step_ids: [stepID],
                  }),
                )
            },
    }),
    // perform only reads refs and setters; it is stable in what it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      canvas,
      account,
      locked,
      archivedView,
      latest,
      runs,
      hasEditCharacter,
      hasPlaceCharacter,
    ],
  )
  const knownRuns = useAgentRuns(useShallow((store) =>
    Object.values(store.runs).flatMap((view) => view?.run.conversation_id === conversation ? [view.run] : []),
  ))
  const triggers = new Map(knownRuns.map((run) => [run.trigger_message_id, run.id]))
  for (const run of live) {
    if (!triggers.has(run.trigger_message_id))
      triggers.set(run.trigger_message_id, run.id)
  }
  const followedRuns = new Set(triggers.values())
  // 插队和补充的消息由运行里的 input 块画出，对话里不再单独画一遍。
  const inputMessages = useAgentRuns(
    useShallow((store) =>
      runs.flatMap((run) => inputMessageIDs(shownRun(store, run.id)?.blocks ?? [])),
    ),
  )
  const shownInRun = new Set(inputMessages)
  // 往前接上整轮。同时只读一次；读的过程中换了会话或刷新换掉了窗口，结果作废。
  function loadOlder() {
    const from = windowRef.current
    if (
      !from ||
      from.conversation !== conversation ||
      !from.before ||
      olderAbort.current
    )
      return
    const abort = new AbortController()
    olderAbort.current = abort
    setOlder('loading')
    readTurns(messageReader(from.conversation, abort.signal), from)
      .then((turns) => {
        if (abort.signal.aborted) return
        holdPosition()
        setThreadWindow((old) =>
          old?.conversation === from.conversation && old.before === from.before
            ? prependTurns(old, turns)
            : old,
        )
        setOlder('idle')
      })
      .catch(() => {
        if (!abort.signal.aborted) setOlder('failed')
      })
      .finally(() => {
        if (olderAbort.current === abort) olderAbort.current = null
      })
  }
  // 换会话时丢掉还在读的更早内容。
  useEffect(() => {
    setOlder('idle')
    return () => {
      olderAbort.current?.abort()
      olderAbort.current = null
    }
  }, [conversation])
  // 内容还没铺满或停在顶部附近时，接着往前读，不用摄影师再滚一下。
  useEffect(() => {
    if (older === 'idle' && threadWindow?.before && nearTop()) loadOlder()
    // loadOlder 只读 ref 和当前会话；按窗口变化判断即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadWindow, older])
  function onThreadScroll() {
    onHistoryScroll()
    if (older === 'idle' && nearTop()) loadOlder()
  }
  // 刚发出的运行已经在列表里，它的消息还在路上：同样算在读。
  const reading: 'loading' | 'failed' | null =
    listRead !== 'ready'
      ? listRead
      : conversation && threadRead?.id !== conversation
        ? 'loading'
        : threadRead?.failed
          ? 'failed'
          : !thread.length && runs.length
            ? 'loading'
            : null
  const sending = outgoingIn(outgoing, conversation, thread)
  const lastQuestion = extension?.Replies
    ? thread.findLast((m) => m.role === 'user' && triggers.has(m.id))
    : undefined
  const replyRun = (lastQuestion && triggers.get(lastQuestion.id)) || live[0]?.id || ''
  function setSubject(next: ReplyTarget) {
    if (locked || waiting || active || archivedView || sending) {
      setError('当前对话尚未结束，请稍后选择。')
      return
    }
    if (replyTarget?.key !== next.key) {
      if (sceneCount(draft, sceneRefs) || (replyTarget && (draft.includes('@[') || attachments.items.length))) {
        setError('草稿有引用或附件，请先处理后再换讨论对象。')
        return
      }
      if (replyTarget) notesByTarget.current.set(conversation + '/' + replyTarget.key, draft)
      const prior = notesByTarget.current.get(conversation + '/' + next.key)
      const text = replyTarget || !draft.trim() ? (prior ?? '') : draft
      setDraft(next.note?.trim() && !text.includes(next.note) ? [text, next.note].filter(Boolean).join('\n') : text)
    } else if (next.note?.trim() && !draft.includes(next.note)) {
      setDraft((old) => [old, next.note].filter(Boolean).join('\n'))
    }
    suggestHostSkill()
    target({ ...next, conversation })
    requestAnimationFrame(() => editor.current?.focus())
  }
  // 读回了真消息，刚发出的那条就功成身退。
  useEffect(() => {
    if (outgoing?.trigger && !outgoingIn(outgoing, outgoing.conversation, thread))
      setOutgoing(null)
  }, [outgoing, thread])
  function reread() {
    setError('')
    if (listRead === 'failed') setListRead('loading')
    setThreadRead(null)
    setRefresh((value) => value + 1)
  }
  const modelOptions = agentModelOptions(catalog)
  const effortOptions = agentEffortOptions(chosenModel)
  const effectiveEffort = resolveReasoningEffort(chosenModel, reasoningEffort)
  function chooseModel(next: string) {
    if (conversation) recalled.current = conversation
    setModel(next)
    const target = catalog?.models.find((item) => item.model_key === next)
    setReasoningEffort((old) => resolveReasoningEffort(target, old))
  }
  function chooseReasoningEffort(next: string) {
    if (conversation) recalled.current = conversation
    setReasoningEffort(next)
  }
  const visionModels = (catalog?.models ?? []).filter(
    (item) => item.available && item.capability.image_input,
  )
  const skills = builtinSkills(catalog?.skills ?? [])
  const selectedSkill = catalog?.skills.find(
    (item) => item.skill_version_id === skill,
  )
  const conversationOptions: PickerOption[] = listed.map((item) => ({
    value: item.id,
    label: item.title,
    meta: shortTime(item.updated_at),
  }))
  function show(id: string) {
    setBorrowed(undefined)
    skippedSkill.current = false
    target(undefined)
    attachments.clear()
    setSteering(null)
    setConversation(id)
    setThreadWindow(null)
    setRuns([])
    setRenaming(null)
  }
  // A shared review may change the selected conversation without changing
  // the canvas. A refresh alone must never undo a manual conversation change.
  const lastReview = useRef(preferredConversation)
  useEffect(() => {
    if (!preferredConversation) {
      lastReview.current = undefined
      return
    }
    if (lastReview.current === preferredConversation || listRead !== 'ready' ||
        !conversations.some((item) => item.id === preferredConversation)) return
    lastReview.current = preferredConversation
    if (conversation === preferredConversation) return
    if (locked || active || waiting || draftOccupied || replyTarget || archivedView || sending) {
      setError('已保留当前对话和草稿。请在新标签页打开这份回看。')
      return
    }
    setSteering(null)
    setConversation(preferredConversation)
    setThreadWindow(null)
    setRuns([])
    setRenaming(null)
    skippedSkill.current = false
    target(undefined)
  }, [preferredConversation, conversations, conversation, listRead, locked, active, waiting,
    archivedView, draftOccupied, replyTarget, sending])
  function startNew() {
    setArchivedView(false)
    setDismissedSelectionSig(null)
    show('')
    setError('')
    editor.current?.focus()
  }
  // 改名、归档、恢复只是整理列表，不涉及外发，按操作标识重放即可，
  // 不进待确认的那套存储。
  async function manage(
    path: string,
    payload: Record<string, string>,
    apply: (reply: Conversation) => void,
  ): Promise<boolean> {
    if (locked) return false
    setBusy(true)
    setError('')
    try {
      const step = agentStep(path, payload)
      const reply = await api.send<Conversation>(
        account,
        step.path,
        stepBody(step),
        step.operation,
      )
      if (mounted.current) apply(reply)
      return true
    } catch (e) {
      if (mounted.current)
        setError(e instanceof Error ? e.message : '操作没有完成，请重试')
      return false
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  const replace = (reply: Conversation) => (old: Conversation[]) =>
    old.map((item) => (item.id === reply.id ? reply : item))
  function commitRename(value: string) {
    setRenaming(null)
    const title = value.trim()
    const target = current
    if (!target || !title || title === target.title) return
    // 先显示新名字；没改成就换回原来的。
    setConversations(replace({ ...target, title }))
    void manage(`/conversations/${target.id}/rename`, { title }, (reply) =>
      setConversations(replace(reply)),
    ).then((done) => {
      if (!done && mounted.current) setConversations(replace(target))
    })
  }
  function archiveCurrent() {
    const target = current
    if (!target) return
    void manage(`/conversations/${target.id}/archive`, {}, (reply) => {
      const rest = conversations.filter((item) => item.id !== reply.id)
      setConversations(rest)
      setArchived((old) => old && [reply, ...old])
      show(rest[0]?.id ?? '')
    })
  }
  function restoreCurrent() {
    const target = current
    if (!target) return
    void manage(`/conversations/${target.id}/restore`, {}, (reply) => {
      setArchived((old) => old && old.filter((item) => item.id !== reply.id))
      setConversations((old) =>
        [reply, ...old.filter((item) => item.id !== reply.id)].sort(
          (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
        ),
      )
      setArchivedView(false)
    })
  }
  // 还有没结束的运行时不能归档：服务端同样会拒绝。
  const unfinished = live.some(
    (run) => run.conversation_id === conversation && !run.finished_at,
  )
  const manageOptions: PickerOption[] = archivedView
    ? [{ value: 'leave', label: '返回对话列表' }]
    : [
        ...(current
          ? [
              { value: 'rename', label: '重命名' },
              {
                value: 'archive',
                label: '归档',
                description: unfinished ? '这次运行结束后才能归档' : undefined,
                disabled: unfinished,
              },
            ]
          : []),
        { value: 'archived', label: '查看已归档' },
        { value: 'egress', label: '外发说明' },
      ]
  function onManage(value: string) {
    if (value === 'rename' && current) setRenaming(current.title)
    else if (value === 'archive') archiveCurrent()
    else if (value === 'archived') {
      setArchivedView(true)
      setArchived(null)
      show('')
    } else if (value === 'leave') {
      setArchivedView(false)
      show(conversations[0]?.id ?? '')
    } else if (value === 'egress') setEgressOpen(true)
  }
  function applyStarter(starter: (typeof starters)[number]) {
    if (!starter.text) {
      setPickingMaterial(true)
      return
    }
    setDraft(starter.text)
    requestAnimationFrame(() => editor.current?.focus())
  }
  // Skill 跟着这一条消息走：选好后标签留在输入框，发出即清空。
  function suggestHostSkill() {
    const preferred = scene?.studio && extension?.shareWorkingFrame
      ? 'photo-studio'
      : editingSceneID ? undefined : extension?.preferredSkill
    if (!preferred || skippedSkill.current || skill || waiting || active ||
        imageRunControl || archivedView || locked) return
    const suggested = catalog?.skills.find(
      (s) => s.origin === 'platform' && s.slug === preferred,
    )
    if (suggested) setSkill(suggested.skill_version_id)
  }
  function chooseSkill(value: string) {
    skippedSkill.current = !value
    setSkill(value)
    editor.current?.focus()
  }
  function chooseSlash(item: SlashItem) {
    if (item.kind === 'command') completeDraft(`/${item.name} `)
    else {
      setSkill(item.skill.skill_version_id)
      completeDraft('')
    }
  }
  const slash = useSlashMenu(
    draft,
    waiting || locked ? [] : slashSuggestions(draft, skills),
    chooseSlash,
  )
  const compactBlocked = !conversation
    ? '新对话还没有可以整理的内容'
    : active
      ? '这次运行结束后才能压缩'
      : waiting
        ? '补充完成后才能压缩'
        : locked
          ? '请稍候'
          : !chosenModel?.available
            ? '当前模型不可用'
            : undefined
  // 输入框的「+」：把素材带进来的几种方式，加上平时藏在斜杠后面的命令。
  const addOptions: PickerOption[] = [
    {
      value: 'upload',
      label: '上传图片',
      description: '也可以粘贴或拖进来，不存入资产库',
      icon: <Paperclip size={15} />,
      group: '添加',
    },
    {
      value: 'library',
      label: '从资产库选',
      description: '文本或图片，引用固定版本',
      icon: <Library size={15} />,
      group: '添加',
    },
    {
      value: 'canvas',
      label: '引用画布节点',
      description: '同输入 @',
      icon: <AtSign size={15} />,
      group: '添加',
    },
    {
      value: 'compact',
      label: '压缩上下文',
      description: compactBlocked ?? '把较早的对话整理成摘要',
      icon: <Minimize2 size={15} />,
      meta: '/compact',
      group: '命令',
      disabled: !!compactBlocked,
    },
  ]
  const failedUploads = attachments.items.filter(
    (item) => item.state === 'failed',
  )
  function addFiles(files: File[]) {
    if (locked) return
    void attachments.addFiles(files).then((keys) => {
      if (keys.length) setInserting(keys)
    })
  }
  const selectedStudioName = scene?.names?.[scene.studio?.selected_id ?? '']
  const studioFocus = [scene?.targetName, selectedStudioName].filter(Boolean).join(' · ')
  async function attachStudioFrame() {
    if (!scene?.studio || capturing || locked) return
    const source = studioFor(scene.documentID)
    if (!source) {
      setError('现场正在准备，请稍后再试。')
      return
    }
    setCapturing(true)
    try {
      const image = await source.image()
      // Rendering may outlive the selected scene or conversation.
      if (!mounted.current || queueKeyRef.current !== queueKey) return
      if (sceneContext.getState()?.studio !== scene.studio) throw Error('取景已变化，请重新附图。')
      addFiles([image])
    } catch (e) {
      if (mounted.current && queueKeyRef.current === queueKey)
        setError(e instanceof Error ? e.message : '取景失败')
    } finally {
      if (mounted.current) setCapturing(false)
    }
  }
  function dropUpload(key: string) {
    setDraft((old) => old.replace(`@[${key}]`, ''))
    attachments.remove(key)
  }
  function add(value: string) {
    if (value === 'upload') uploadInput.current?.click()
    else if (value === 'library') setPickingMaterial(true)
    else if (value === 'canvas') editor.current?.openPicker()
    else if (value === 'compact')
      sendCommand({ name: 'compact', args: '' }, true)
  }
  // 运行中或等补充时，输入框空着发送键就是停止键；有内容时是排队或补充。
  const hasDraft = !!draft.trim() || uploaded.length > 0 || (!!pendingKey && !waiting)
  const stoppable = hasDraft ? undefined : latest
  // 压缩是对整个对话的操作，不进队列。
  const commandBlocked = !!command && !!active
  // 刚发出、运行还没建好：前端先当它在跑，不等请求返回。
  const starting = !!sending && !sending.run && !startStopped && !stoppable
  const sendable =
    !locked && !capturing &&
    hasDraft &&
    !attachments.uploading && !attachments.failed &&
    !unsupportedImage &&
    !referenceLimit &&
    !commandBlocked &&
    (!!waiting || !!chosenModel?.available)
  const sendLabel = waiting ? '补充并继续' : active ? '加入排队' : '发送'
  // 插队按钮为什么不能用；没有可以插进去的运行时不出现。
  function steerReason(item: QueuedMessage): string | null {
    if (!latest) return null
    if (locked) return '请稍候'
    if (latest.kind === 'compact') return '正在压缩上下文，结束后发送'
    return steerBlocked(item, runImageInput)
  }
  return (
    <aside ref={panelRef} className="cc-agent-panel" aria-label="创作助手" hidden={parked || undefined} aria-hidden={parked || undefined}
      data-can-reference={!locked && !archivedView || undefined}
      {...imageDropTarget<HTMLElement>(!locked && !archivedView ? insertMaterials : undefined)}>
      <header>
        {renaming !== null ? (
          <input
            className="cc-agent-title-input"
            aria-label="对话名称"
            value={renaming}
            maxLength={120}
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setRenaming(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Escape') cancelRename.current = true
              if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault()
                event.currentTarget.blur()
              }
            }}
            onBlur={(event) => {
              if (cancelRename.current) {
                cancelRename.current = false
                setRenaming(null)
              } else commitRename(event.currentTarget.value)
            }}
          />
        ) : (
          <h2 className="cc-agent-title" title={current?.title ?? untitled}>
            {listRead === 'loading' ? (
              <>
                <span className="sr-only">正在读取</span>
                <span
                  className="cc-agent-bone cc-agent-title-bone"
                  aria-hidden="true"
                />
              </>
            ) : (
              (current?.title ?? (archivedView ? '已归档的对话' : untitled))
            )}
          </h2>
        )}
        <Picker
          className="cc-agent-tool"
          label="对话操作"
          align="end"
          minWidth={180}
          value=""
          options={manageOptions}
          disabled={locked}
          onChange={onManage}
        >
          <MoreHorizontal size={16} />
        </Picker>
        <button
          className="cc-agent-tool"
          disabled={locked || !conversation}
          onClick={startNew}
          aria-label="新对话"
          title="新对话"
        >
          <SquarePen size={16} />
        </button>
        <Picker
          className="cc-agent-tool"
          label="历史对话"
          align="end"
          minWidth={280}
          value={conversation}
          options={conversationOptions}
          disabled={locked}
          empty={archivedView ? '没有已归档的对话' : '还没有历史对话'}
          onChange={show}
        >
          <History size={16} />
        </Picker>
        <button
          className="cc-agent-tool"
          onClick={onClose}
          aria-label="收起创作助手"
          title="收起"
        >
          <Minus size={18} />
        </button>
      </header>
      {error && (
        <div className="cc-agent-error" role="alert">
          {error}
        </div>
      )}
      {pending && !busy && (
        <div className="cc-agent-notice" role="status">
          <span>上一条还没有确认送达。</span>
          <button onClick={() => void resend()}>
            重新发送
          </button>
        </div>
      )}
      <div
        className="cc-agent-history"
        aria-label="对话消息"
        role="log"
        ref={history}
        aria-busy={reading === 'loading'}
        onScroll={onThreadScroll}
      >
        <div ref={historyContent} className="cc-agent-history-content">
          {!reading && threadWindow?.before && (
            <div className="cc-agent-older" role="status">
              {older === 'failed' ? (
                <>
                  <span>更早的对话没有读出来。</span>
                  <button type="button" onClick={loadOlder}>
                    重新读取
                  </button>
                </>
              ) : (
                <span>正在读取更早的对话…</span>
              )}
            </div>
          )}
          {reading === 'loading' && !sending && <ThreadLoading />}
          {reading === 'failed' && (
            <div className="cc-agent-read-failed" role="status">
              <span>对话没有读出来。</span>
              <button type="button" onClick={reread}>
                重新读取
              </button>
            </div>
          )}
          {!reading && !thread.length && !archivedView && !sending && (
            <div className="cc-agent-empty">
              <span className="cc-agent-empty-mark" aria-hidden="true">
                <Sparkles size={22} />
              </span>
              {scene?.studio ? (
                <>
                  <h3>一起调整这一镜</h3>
                  <p>选中人物、灯具或道具，直接描述想改的地方。<br />需要助手看画面时，可附上当前取景。</p>
                </>
              ) : (
                <>
                  <h3>让创作助手陪你把想法落到画布上</h3>
                  <p>助手会读画布，输入 @ 引用画布里的文本或图片</p>
                  {!waiting && extension?.Starters && canvas && !archivedView ? (
                    <extension.Starters canvas={canvas} />
                  ) : !waiting && (
                    <ul className="cc-agent-starters" aria-label="从这里开始">
                      {starters.map((starter) => (
                        <li key={starter.label}>
                          <button
                            type="button"
                            disabled={locked}
                            onClick={() => applyStarter(starter)}
                          >
                            <starter.icon size={16} />
                            <span>{starter.label}</span>
                            <ArrowRight size={15} className="cc-agent-starter-go" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}
          <TargetReply.Provider value={extension?.Replies?setSubject:undefined}>
          <AgentTurnContext.Provider value={turn}>
            {thread.map((message) => {
              const runID = triggers.get(message.id)
              if (message.role === 'user' && shownInRun.has(message.id))
                return null
              if (message.role === 'user')
                return (
                  <div className="cc-agent-exchange" key={message.id}>
                    <UserMessage parts={messageParts(message.body.blocks, titleOf)} />
                    {runID && <RunTurn studio={!!scene?.studio} imageRunControl={imageRunControl} runID={runID} request={message.body.blocks} latest={replyRun === runID} />}
                    {runID && steering?.run === runID && (
                      <UserMessage parts={steering.parts} sending />
                    )}
                  </div>
                )
              if (message.role === 'system' && message.background_task)
                return (
                  <div className="cc-agent-exchange" key={message.id}>
                    <p className="cc-agent-task-notice">
                      <span aria-hidden="true" />
                      {message.body.blocks.map((block) => block.text ?? '').join('')}
                    </p>
                    {runID && <RunTurn studio={!!scene?.studio} imageRunControl={imageRunControl} runID={runID} />}
                  </div>
                )
              // Runs from before blocks existed have only their messages.
              return message.role === 'assistant' ? (
                <LegacyAnswer
                  key={message.id}
                  message={message}
                  followed={followedRuns.has(message.run_id ?? '')}
                />
              ) : null
            })}
            {sending && (
              <div className="cc-agent-exchange is-sending">
                <UserMessage parts={sending.parts} sending />
                {sending.run ? (
                  <RunTurn studio={!!scene?.studio} imageRunControl={imageRunControl} runID={sending.run} />
                ) : startStopped ? (
                  <p className="cc-agent-note">已停止</p>
                ) : (
                  <TurnLoading />
                )}
                {sending.run && steering?.run === sending.run && (
                  <UserMessage parts={steering.parts} sending />
                )}
              </div>
            )}
          </AgentTurnContext.Provider>
          </TargetReply.Provider>
        </div>
      </div>
      {archivedView ? (
        <div className="cc-agent-archived" role="status">
          {current ? (
            <>
              <span>这个对话已归档，恢复后可以继续。</span>
              <button type="button" disabled={locked} onClick={restoreCurrent}>
                恢复
              </button>
            </>
          ) : (
            <span>
              {archived ? '没有已归档的对话' : '正在读取已归档的对话…'}
            </span>
          )}
        </div>
      ) : (
        <form
          className="cc-agent-compose"
          onDragOver={(event) => { if (!locked && event.dataTransfer.types.includes('Files')) event.preventDefault() }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return
            event.preventDefault()
            addFiles(Array.from(event.dataTransfer.files))
          }}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          {scene?.targetName && !scene.studio && !waiting && (
            <div className="ph-context"><strong title={scene.targetName}>{scene.targetName}</strong>
              <small>{scene.targetWarning || '当前编辑对象'}</small>
            </div>
          )}
          {scene?.studio && !waiting && (
            <div className="ph-context">
              <strong title={studioFocus}>
                {studioFocus || (scene.studio.marker_id ? '当前分镜' : '现场试拍')}
              </strong>
              <small>
                {scene.studio.draft ? '手调中 · ' : ''}{+scene.studio.focal_mm.toFixed(1)} mm · {scene.studio.aspect}
              </small>
              <button
                type="button"
                disabled={locked || capturing || !chosenModel?.capability.image_input}
                title={chosenModel?.capability.image_input ? '把当前取景附到草稿，预览中的候选不随消息发送' : '请选择支持看图的模型'}
                onClick={attachStudioFrame}
              >
                {capturing ? '取景中…' : '附上取景'}
              </button>
            </div>
          )}
          {!scene?.studio && extension?.Replies && !locked && !latest && !sending && !imageRunControl && (
            <extension.Replies
              run={replyRun}
              conversation={conversation}
              draft={draft}
              target={replyTarget}
              clear={() => target(undefined)}
              fill={(text) => {
                suggestHostSkill()
                setDraft(text)
                requestAnimationFrame(() => editor.current?.focus())
              }}
            />
          )}
          {shownQueue.length > 0 && (
            <AgentQueue
              items={shownQueue}
              paused={queue.paused}
              locked={locked}
              draftOccupied={draftOccupied}
              steerReason={steerReason}
              onSteer={(item) => void steerQueued(item)}
              onRemove={(id) => updateQueue(queueKey, (q) => removeQueued(q, id))}
              onResume={resumeSending}
              onRestore={restoreQueuedDraft}
            />
          )}
          {(latest || starting) && <RunStatus run={latest} />}
          {blockedQuickIntent && (
            <div className="cc-agent-intent-blocked" role="status">
              <span>{blockedQuickIntent.message}</span>
              <div className="cc-agent-intent-actions">
                {visionModels[0] && (
                  <button
                    type="button"
                    className="cc-agent-link"
                    disabled={locked}
                    onClick={() => chooseModel(visionModels[0]!.model_key)}
                  >
                    切换为 {visionModels[0].display_name} 并发送
                  </button>
                )}
                <button
                  type="button"
                  className="cc-agent-link"
                  onClick={() => setBlockedQuickIntent(null)}
                >
                  取消
                </button>
              </div>
            </div>
          )}
          <div className="cc-agent-box">
            {preparing && !busy && (
              <div className="cc-agent-sel-bar" role="status">
                <span>正在等待图像同步，您可以继续编辑</span>
                <button type="button" className="cc-agent-link" onClick={() => preparing.abort()}>取消发送</button>
              </div>
            )}
            {(conflict || needsResolution) && (
              <div className="cc-agent-sel-bar" role="status">
                <span className="cc-agent-image-label" title={conflict?.label}>
                  {conflict ? '冲突 · ' + conflict.label + ' · 尚未授权修改' : '请重新引用冲突'}
                </span>
                <button type="button" className="cc-agent-link" disabled={locked} onClick={removeConflict}>移除引用</button>
              </div>
            )}
            {!waiting && imageRunControl && !preparing && !conflict && !needsResolution && (
              <div className="cc-agent-sel-bar">
                <span className="cc-agent-image-label" title={imageLabel}>{imageLabel ?? '等待图像编辑就绪'}</span>
                {selectedLayerRef() && !pendingKey && (
                  <button type="button" className="cc-agent-link" disabled={locked}
                    onClick={() => {
                      const ref = selectedLayerRef()
                      if (ref) setInserting([addSceneRef(ref)])
                    }}>
                    引用所选图层
                  </button>
                )}
              </div>
            )}
            {imageRunControl && !waiting && !conflict && !needsResolution && !pendingKey && (
              <div className="cc-agent-image-chips">
                {liveBrush && (!attached || !followBrush) &&
                  <button type="button" disabled={locked} onClick={attachBrush}
                    title="使用点击发送时的画笔设置">{attached ? '换为当前笔' : '＋ 当前笔刷'}</button>}
                {attached && <>
                  <button type="button" disabled={locked} aria-label="本条消息不带画笔"
                    title="只带笔刷设置，不共享笔迹。点击移除" onClick={() => { setFollowBrush(false); setBorrowed(undefined) }}>
                    {brushName(attached.hint)} <span>×</span>
                  </button>
                  {followBrush && liveBrush?.color && <button type="button" disabled={locked}
                    aria-pressed={withColor} onClick={() => setWithColor(!withColor)}>{withColor ? '✓ 带色' : '＋ 带色'}</button>}
                  {(!followBrush || !liveBrush) && attached.hint.color && <button type="button" disabled={locked}
                    onClick={() => { setWithColor(false); setBorrowed({ ...attached, hint: withBrushColor(attached.hint) }) }}>移除颜色</button>}
                </>}
                {pixelKey && !omitPixels && <button type="button" disabled={locked || !!preparing}
                  aria-label="本条消息不带选区" title="提供发送时的选区，按指令决定用途。点击移除"
                  onClick={() => setSkipPixels(pixelKey)}>当前选区 <span>×</span></button>}
                {materialKey && !omitMaterials && !!materialCount && <button type="button" disabled={locked || !!preparing}
                  aria-label="本条消息不带素材" title="按勾选顺序提供素材身份，不自动附图。点击移除"
                  onClick={() => setSkipMaterials(materialKey)}>已选 {materialCount} 张素材 <span>×</span></button>}
              </div>
            )}
            {needsSelection && (
              <div className="cc-agent-sel-bar" role="status">
                <span>旧草稿的选区限制已失效</span>
                <button type="button" className="cc-agent-link" disabled={locked} onClick={removeSelection}>移除限制</button>
              </div>
            )}
            <SlashMenu
              items={slash.items}
              active={slash.active}
              onHover={slash.hover}
              onChoose={chooseSlash}
            />
            {selectionPlan.mode === 'attached' && (
              <div className="cc-agent-sel-bar" role="status">
                <div className="cc-agent-sel-thumbs" aria-hidden="true">
                  {selectionPlan.attached.map((item) => {
                    const thumb = selectionThumbnails[item.id]
                    return (
                      <span key={item.id} className="cc-agent-sel-thumb">
                        {thumb ? <img src={thumb} alt="" /> : null}
                      </span>
                    )
                  })}
                </div>
                <span className="cc-agent-sel-label">
                  附上选中的 {selectionPlan.attached.length} 张图
                </span>
                <button
                  type="button"
                  className="cc-agent-sel-dismiss"
                  aria-label="不附带选中的图片"
                  disabled={locked}
                  onClick={() => setDismissedSelectionSig(selSig)}
                >
                  <X size={13} />
                </button>
              </div>
            )}
            {(selectionPlan.mode === 'already_referenced' ||
              selectionPlan.mode === 'over_selection_limit' ||
              selectionPlan.mode === 'over_merged_limit') && (
              <p className="cc-agent-sel-note" role="status">
                {selectionPlan.message}
              </p>
            )}
            {!waiting && selectedSkill && (
              <div className="cc-agent-skill">
                <SkillTag
                  skill={selectedSkill}
                  disabled={locked}
                  onRemove={() => chooseSkill('')}
                />
              </div>
            )}
            <label className="sr-only" htmlFor="creative-agent-draft">
              {waiting ? '补充内容' : '创作问题'}
            </label>
            <PromptEditor
              ref={editor}
              text={draft}
              references={references}
              thumbnails={thumbnails}
              disabled={locked}
              label={waiting ? '补充内容' : '创作问题'}
              referenceTitle="可引用的画布素材"
              placeholder={
                waiting
                  ? '补充原任务所需的信息…'
                  : active
                    ? '写下一条，会在这一轮结束后发送…'
                    : recoveryHint ?? (scene?.studio ? '描述想调整的动作、灯光或机位…' : '想讨论什么创作方向？输入 @ 引用画布素材…')
              }
              onChange={(text) => {
                // Retain the local names for native undo. Only mentions
                // actually present in the text enter the draft or submission.
                const used = referencedMaterials(text, materialRefs).filter(item => !item.alias)
                setMaterials(old => [...old.filter(item => item.alias), ...used])
                const typed = waiting ? null : typedSkill(text, skills)
                if (typed) {
                  setSkill(typed.skill.skill_version_id)
                  completeDraft(typed.text)
                } else {
                  // Suggest the host's starting Skill as a visible, removable chip.
                  if (!draft.trim() && text.trim() && !/^\s*[/@]/.test(text)) suggestHostSkill()
                  setDraft(text)
                }
              }}
              onKey={slash.onKey}
              onGenerate={submit}
              scenes={waiting ? undefined : sceneMenu}
              onSceneRef={waiting ? undefined : addSceneRef}
              highlighted={highlighted}
              onPendingCommit={() => setPendingKey(null)}
              onLibrary={() => setPickingMaterial(true)}
              onFiles={addFiles}
            />
            {failedUploads.length > 0 && (
              <ul className="cc-agent-uploads" aria-label="上传失败的图片">
                {failedUploads.map((item) => <li key={item.key}>
                  <span>「{item.title}」上传失败{item.error ? `：${item.error}` : ''}</span>
                  <button type="button" disabled={locked} onClick={() => attachments.retry(item.key)}>重试</button>
                  <button type="button" disabled={locked} onClick={() => dropUpload(item.key)}>移除</button>
                </li>)}
              </ul>
            )}
            {attachments.message && <p role="status">{attachments.message}</p>}
            {command && (
              <p className="cc-agent-hint" role="status">
                {commandBlocked
                  ? '这次运行结束后才能压缩。'
                  : '发送后会把较早的对话整理成交接摘要，最近两轮保持原样；可以接着写要特别保留的内容。'}
              </p>
            )}
            {unsupportedImage && (
              <p className="cc-agent-hint" role="status">
                {waiting
                  ? '这次运行的模型不支持图片理解，请移除图片引用。'
                  : '当前模型不支持图片理解，请切换视觉模型或移除图片引用。'}
                {!waiting && visionModels[0] && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="cc-agent-link"
                      disabled={locked}
                      onClick={() => chooseModel(visionModels[0]!.model_key)}
                    >
                      切换为 {visionModels[0].display_name}
                    </button>
                  </>
                )}
              </p>
            )}
            {!waiting &&
              editingSceneID &&
              (scene?.selected.length ?? 0) > maxSceneRefObjects && (
                <p className="cc-agent-hint" role="status">
                  一次最多引用 {maxSceneRefObjects} 个物件
                </p>
              )}
            {!waiting && imageRunControl && (composer.getState().editor?.selected.objectIDs.length ?? 0) > maxSceneRefObjects && (
              <p className="cc-agent-hint" role="status">一次最多引用 {maxSceneRefObjects} 个图层</p>
            )}
            {referenceLimit && (
              <p className="cc-agent-hint" role="status">
                {sceneLimit
                  ? `一条消息最多引用 ${maxSceneRefs} 个场景。`
                  : imageRefLimit ? `一条消息最多引用 ${maxSceneRefs} 份图像文档。`
                  : '引用数量超过本轮上限，请减少素材。'}
              </p>
            )}
            <div className="cc-agent-composer-foot">
              <div className="cc-agent-options">
                <Picker
                  className="cc-agent-add"
                  label="添加"
                  value=""
                  options={addOptions}
                  minWidth={300}
                  disabled={locked}
                  action
                  onChange={add}
                >
                  <Plus size={15} />
                </Picker>
                <input ref={uploadInput} type="file" accept="image/*" multiple hidden onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ''; addFiles(files) }} />
                {/* 补充沿用这次运行的 Skill 和模型。 */}
                {!waiting && (
                  <>
                    <SkillPanel
                      skills={skills}
                      loading={!catalog}
                      value={skill}
                      disabled={locked}
                      onChange={chooseSkill}
                    />
                    <Picker
                      className="cc-agent-model"
                      label="模型"
                      align="end"
                      value={model}
                      options={modelOptions}
                      minWidth={240}
                      disabled={locked}
                      onChange={chooseModel}
                    />
                    {effortOptions.length > 0 && (
                      <Picker
                        className="cc-agent-effort"
                        label="思考强度"
                        align="end"
                        value={effectiveEffort}
                        options={effortOptions}
                        minWidth={210}
                        disabled={locked}
                        onChange={chooseReasoningEffort}
                      />
                    )}
                  </>
                )}
              </div>
              {!waiting && (
                <AgentContextRing
                  view={ring}
                  compactPercent={compactPercent}
                  compactDisabled={compactBlocked}
                  onCompact={() => sendCommand({ name: 'compact', args: '' }, true)}
                />
              )}
              {starting || stoppable ? (
                <button
                  className="cc-agent-send is-stop"
                  aria-label="停止"
                  title="停止"
                  type="button"
                  disabled={!starting && locked}
                  onClick={() => (stoppable ? stop(stoppable) : stopStarting())}
                >
                  <Square size={12} fill="currentColor" />
                </button>
              ) : (
                <button
                  className="cc-agent-send"
                  aria-label={sendLabel}
                  title={`${sendLabel} · Enter`}
                  type="submit"
                  disabled={!sendable}
                >
                  <ArrowUp size={17} />
                </button>
              )}
            </div>
          </div>
        </form>
      )}
      {pickingMaterial && (
        <LibraryPicker
          title="引用资产库素材"
          note="引用会固定内容版本。图片和角色卡参考图需要支持识图的模型"
          accept={(asset) => isAgentMaterialKind(asset.content?.kind)}
          onClose={() => setPickingMaterial(false)}
          onPick={(assets) => {
            const picked = assets.flatMap((asset): AgentMaterial[] => {
              const kind = asset.content?.kind
              return isAgentMaterialKind(kind)
                ? [
                    {
                      id: asset.content_revision_id,
                      title: asset.title,
                      kind,
                      content: asset.content,
                    },
                  ]
                : []
            })
            setPickingMaterial(false)
            insertMaterials(picked)
          }}
        />
      )}
      {egressOpen && (
        <EgressSettings account={account} onClose={() => setEgressOpen(false)} />
      )}
      {notice.dialog}
    </aside>
  )
}

function shortTime(value: string): string {
  const date = new Date(value)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

// A followed run is still being read until its snapshot arrives; showing the
// plain answer meanwhile would swap it for the blocks a moment later.
function LegacyAnswer({
  message,
  followed,
}: {
  message: Message
  followed: boolean
}) {
  const view = useAgentRuns((store) => store.runs[message.run_id ?? ''])
  const words = message.body.blocks
    .map((block) => (block.type === 'text' ? (block.text ?? '') : ''))
    .join('')
  if ((followed && !view) || view?.blocks.length || !words) return null
  return <AgentMarkdown source={words} />
}

// 读取中的对话：一问一答的轮廓，位置和真内容一致，读到后原地替换。
function ThreadLoading() {
  return (
    <div className="cc-agent-loading" role="status">
      <span className="sr-only">正在读取对话</span>
      {[0, 1].map((index) => (
        <div className="cc-agent-loading-turn" key={index} aria-hidden="true">
          <span className="cc-agent-bone cc-agent-bone-ask" />
          <TurnLoading />
        </div>
      ))}
    </div>
  )
}

// The row above the input while a run is going: what it is doing. Stopping is
// the send button's job.
// Without a run yet the message is still on its way; it shows as working.
function RunStatus({ run }: { run?: AgentRun }) {
  const step = useAgentRuns((store) => {
    const view = run && store.runs[run.id]
    return view ? currentStep(view) : ''
  })
  const waiting = run?.state === 'waiting_input'
  return (
    <div className="cc-agent-status" role="status" aria-label="运行状态">
      <span className={waiting ? 'cc-agent-dot is-wait' : 'cc-agent-dot'} />
      <span
        className={`cc-agent-status-label${waiting ? '' : ' cc-agent-shimmer'}`}
      >
        {waiting ? '等你补充后继续' : step || '正在处理'}
      </span>
    </div>
  )
}
