import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUp,
  Box,
  Brush,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Cpu,
  Eye,
  EyeOff,
  Layers,
  Lock,
  Maximize2,
  Plus,
  RotateCcw,
  Scan,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import {
  INTENT_OPTIONS,
  type Scene3DChannelAPayload,
  type VfxReferenceItem,
  type VfxStage,
} from './vfxTypes.ts'

export type Nb3EngineMode = 'nb3-live' | 'local-replay'

export type Nb3ModelOption = {
  id: string
  label: string
  endpoint?: string
  supportsNativeMask?: boolean
  note?: string
  description?: string
  available?: boolean
}

export type Nb3EngineStatus = {
  ready: boolean
  loading?: boolean
  models: readonly Nb3ModelOption[]
  selectedModelId: string
  endpointHint?: string
  error?: string | null
}

export type VfxGeneratingPhase = 'uploading' | 'running-1' | 'running-2' | 'finalizing'

export type VfxComposerDockProps = {
  sessionMode: 'free' | 'tutorial'
  stage: VfxStage
  collapsed: boolean
  hasSelection: boolean
  hasAiLayer: boolean
  has3DLayer: boolean
  busyCommit: boolean

  // 3D 空间构图联动（范式 1：3D 粗模/精模驱动 AI）
  structure3D: Scene3DChannelAPayload | null
  show3DContour: boolean
  onToggle3DStrictLock: () => void
  onClearStructure3D: () => void
  onToggle3DContour: () => void

  // 光影过渡与前景保护（默认智能开启，细节收进模型设置弹层）
  ringWidthPx: number
  protectSpear: boolean
  showMaskOverlay: boolean
  faceConflict: boolean
  onChangeRingWidthPx: (px: number) => void
  onToggleProtectSpear: () => void
  onToggleMaskOverlay: () => void

  // 参考图托盘（支持 + 上传、拖拽与 ⌘V 直接粘贴剪贴板图片）
  references: readonly VfxReferenceItem[]
  onUploadRef: (payload: { name: string; dataUrl: string; file?: File }) => void
  onRemoveRef: (id: string) => void
  onUpdateRef: (id: string, patch: Partial<VfxReferenceItem>) => void

  // AI 生成引擎、规格与提示词
  prompt: string
  engineMode: Nb3EngineMode
  nb3Status: Nb3EngineStatus
  batchCount: 1 | 2
  resolution: '1k' | '2k'
  onChangePrompt: (v: string) => void
  onChangeEngineMode: (mode: Nb3EngineMode) => void
  onSelectNb3Model: (modelId: string) => void
  onChangeBatchCount: (n: 1 | 2) => void
  onChangeResolution: (res: '1k' | '2k') => void

  // 生成进度与候选状态
  queueProgress: number
  genPhase?: VfxGeneratingPhase
  genElapsedSec?: number
  genStatusText?: string | null
  c1Ready: boolean
  c2Ready: boolean
  candidateLabels?: { c1?: string; c2?: string }
  onStartGenerate: () => void
  onStopRemaining: () => void
  onCancelGenerate: () => void

  // 预览对比、局部拼合与分层存入画布
  activeScheme: 'c1' | 'c2' | 'blend'
  compBrushActive: boolean
  compBrushTarget: 'c1' | 'c2'
  compareEnabled: boolean
  onSelectScheme: (s: 'c1' | 'c2' | 'blend') => void
  onToggleCompBrush: () => void
  onChangeCompBrushTarget: (t: 'c1' | 'c2') => void
  onToggleCompare: () => void
  onRecompose: () => void
  onCommitAiLayer: () => void

  // 快捷入口与演示辅助
  onToggleCollapse: () => void
  onQuickSelectRight: () => void
  onInspectLightbox?: () => void
  onReplacePhoto?: () => void
  onStartTutorial?: () => void
  onAutopilot: () => void
  onEnter3D: () => void
  onOpenExport: () => void
  onTriggerSafetyDemo: () => void
  onResetDemo: () => void
}

type PopoverAnchor = { left: number; top: number; right: number }
type LightboxTarget = { kind: '3d' } | { kind: 'ref'; id: string }

const MAX_REFERENCES = 6

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取参考图失败'))
    reader.readAsDataURL(file)
  })
}

function extractImageFiles(dt: DataTransfer | null): File[] {
  if (!dt) return []
  const out: File[] = []
  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile()
        if (f) out.push(f)
      }
    }
  }
  if (out.length === 0 && dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      if (f.type.startsWith('image/')) out.push(f)
    }
  }
  return out
}

function shortModelTag(modelId: string, label?: string): string {
  if (modelId === 'nano-banana-3') return 'NB3'
  if (modelId === 'nano-banana-pro') return 'NB Pro'
  if (modelId === 'nano-banana-2.1-official') return 'NB 2.1'
  if (modelId === 'gpt-image-2.6-sunburst') return 'GPT 2.6'
  return label ? label.slice(0, 8) : 'NB3'
}

function shortIntentTag(intent: VfxReferenceItem['intent'], egress: boolean): string {
  if (!egress) return '仅本地'
  if (intent === '提取道具主体') return '主体'
  if (intent === '按实拍质感重绘') return '质感'
  if (intent === '仅借几何轮廓') return '轮廓'
  return '材质'
}

export function VfxComposerDock(props: VfxComposerDockProps) {
  const [tuneAnchor, setTuneAnchor] = useState<PopoverAnchor | null>(null)
  const [lightbox, setLightbox] = useState<LightboxTarget | null>(null)
  const [structPreviewMode, setStructPreviewMode] = useState<'clay' | 'depth'>('clay')
  const [dragging, setDragging] = useState(false)
  const [pasteFeedback, setPasteFeedback] = useState<string | null>(null)
  const [localElapsed, setLocalElapsed] = useState(0)

  const dockRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const feedbackTimerRef = useRef<number | null>(null)

  const isPromptStage = props.stage === 'idle' || props.stage === 'compose'

  const showFeedback = useCallback((msg: string) => {
    setPasteFeedback(msg)
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = window.setTimeout(() => {
      setPasteFeedback(null)
      feedbackTimerRef.current = null
    }, 2400)
  }, [])

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current)
    }
  }, [])

  // 自动调整多行提示词高度（单行起跳、最多约 4 行，保持整体优雅纤薄）
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = '0px'
    const next = Math.max(36, Math.min(108, el.scrollHeight))
    el.style.height = `${next}px`
  }, [props.prompt, props.stage, props.collapsed])

  useEffect(() => {
    if (props.stage !== 'generating') {
      setLocalElapsed(0)
      return
    }
    const start = performance.now()
    const id = window.setInterval(() => {
      setLocalElapsed((performance.now() - start) / 1000)
    }, 100)
    return () => window.clearInterval(id)
  }, [props.stage])

  // 若灯箱指向的资源已被移除，自动关闭灯箱
  useEffect(() => {
    if (!lightbox) return
    if (lightbox.kind === '3d' && !props.structure3D) setLightbox(null)
    if (lightbox.kind === 'ref' && !props.references.some((r) => r.id === lightbox.id)) {
      setLightbox(null)
    }
  }, [lightbox, props.structure3D, props.references])

  // 统一导入参考图文件（支持 + 上传、拖拽与 ⌘V 粘贴）
  const ingestImageFiles = useCallback(
    async (files: File[], source: 'paste' | 'drop' | 'upload') => {
      if (files.length === 0) return
      const slotsLeft = Math.max(0, MAX_REFERENCES - props.references.length)
      if (slotsLeft === 0) {
        showFeedback(`最多添加 ${MAX_REFERENCES} 张参考图，可先点缩略图右上角移除`)
        return
      }
      const picked = files.slice(0, slotsLeft)
      let added = 0
      const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false })
      for (let i = 0; i < picked.length; i++) {
        const file = picked[i]!
        try {
          const dataUrl = await readFileAsDataUrl(file)
          const fallbackName =
            source === 'paste'
              ? `剪贴板图片 ${stamp}${picked.length > 1 ? ` #${i + 1}` : ''}`
              : `参考图 ${stamp}`
          props.onUploadRef({
            name: file.name && file.name !== 'image.png' ? file.name : fallbackName,
            dataUrl,
            file,
          })
          added++
        } catch {
          // 跳过不可读取的图片
        }
      }
      if (added > 0) {
        const actionWord = source === 'paste' ? '已粘贴' : source === 'drop' ? '已拖入' : '已添加'
        showFeedback(`${actionWord} ${added} 张参考图`)
      }
    },
    [props.references.length, props.onUploadRef, showFeedback],
  )

  // 点击外部关闭设置弹层
  useEffect(() => {
    const close = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.vfx-popover') || target?.closest('[data-tune-trigger]')) {
        return
      }
      setTuneAnchor(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [])

  // 键盘导航：Esc 关闭灯箱/弹层；灯箱打开时 ←/→ 切换查看全部附件大图
  const galleryItems: LightboxTarget[] = [
    ...(props.structure3D ? ([{ kind: '3d' }] as const) : []),
    ...props.references.map((r) => ({ kind: 'ref' as const, id: r.id })),
  ]

  const activeGalleryIndex = lightbox
    ? galleryItems.findIndex((item) =>
        item.kind === '3d'
          ? lightbox.kind === '3d'
          : lightbox.kind === 'ref' && item.id === lightbox.id,
      )
    : -1

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lightbox) {
          e.preventDefault()
          setLightbox(null)
          return
        }
        setTuneAnchor(null)
        return
      }
      if (lightbox && galleryItems.length > 1) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          const prev = (activeGalleryIndex - 1 + galleryItems.length) % galleryItems.length
          setLightbox(galleryItems[prev] ?? null)
        } else if (e.key === 'ArrowRight') {
          e.preventDefault()
          const next = (activeGalleryIndex + 1) % galleryItems.length
          setLightbox(galleryItems[next] ?? null)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox, galleryItems, activeGalleryIndex])

  // 全局 ⌘V 粘贴图片监听：无论焦点在输入框还是画布上，只要剪贴板有图片就无缝贴入参考图；纯文本绝不拦截
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (props.collapsed || !isPromptStage || e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      // 若焦点在右侧 AI 助手等其他独立输入区，不抢它的粘贴
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) &&
        !dockRef.current?.contains(target)
      ) {
        return
      }
      const images = extractImageFiles(e.clipboardData)
      if (images.length === 0) return
      e.preventDefault()
      void ingestImageFiles(images, 'paste')
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [props.collapsed, isPromptStage, ingestImageFiles])

  if (props.collapsed) {
    return (
      <div className="vfx-dock-anchor">
        <button type="button" className="vfx-dock-pill" onClick={props.onToggleCollapse}>
          <Sparkles size={14} className="vfx-icon-amber" />
          <span>展开 AI 创作输入框</span>
          {props.stage === 'generating' && <span className="vfx-dot-run" />}
        </button>
      </div>
    )
  }

  const selectedModel =
    props.nb3Status.models.find((m) => m.id === props.nb3Status.selectedModelId) ??
    props.nb3Status.models[0] ??
    null

  const isLiveMode = props.engineMode === 'nb3-live'
  const isTutorial = props.sessionMode === 'tutorial'
  const elapsedSec = props.genElapsedSec ?? localElapsed
  const canSubmit = Boolean(props.prompt.trim()) && (!isLiveMode || props.nb3Status.ready)
  const hasAttachments = Boolean(props.structure3D) || props.references.length > 0

  const openLightbox = (target: LightboxTarget) => {
    setLightbox(target)
    props.onInspectLightbox?.()
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    await ingestImageFiles(files, 'upload')
  }

  const toggleTunePopover = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    setTuneAnchor((prev) => (prev ? null : { left: r.left, top: r.top, right: r.right }))
  }

  const c1Label = props.candidateLabels?.c1 ?? '第 1 版'
  const c2Label = props.candidateLabels?.c2 ?? '第 2 版'

  const phaseText = (() => {
    if (props.genStatusText) return props.genStatusText
    const phase = props.genPhase ?? (props.c1Ready ? 'running-2' : 'running-1')
    if (phase === 'uploading') {
      return isLiveMode
        ? '正在把画面、选区与参考图发往云端…'
        : '正在准备画面选区与参考素材…'
    }
    if (phase === 'running-2' || props.c1Ready) {
      return '第 1 张已画好并显示在画面上 · 第 2 张正在生成…'
    }
    if (phase === 'finalizing') {
      return '正在对齐边缘并锁定未改动区域…'
    }
    return isLiveMode
      ? `正在生成第 1 / ${props.batchCount} 张（人物与未圈选区自动保持原样）…`
      : `正在快速生成第 1 / ${props.batchCount} 版…`
  })()

  const popoverBottom = (anchor: PopoverAnchor) =>
    Math.max(12, window.innerHeight - anchor.top + 8)

  const modelPillText = isLiveMode
    ? `${shortModelTag(selectedModel?.id ?? props.nb3Status.selectedModelId, selectedModel?.label)} · ${props.resolution.toUpperCase()}${props.batchCount === 2 ? ' · 2张' : ''}`
    : `本地回放${props.batchCount === 2 ? ' · 2张' : ''}`

  const activeLightboxRef =
    lightbox?.kind === 'ref' ? props.references.find((r) => r.id === lightbox.id) ?? null : null

  return (
    <div className="vfx-dock-anchor" ref={dockRef}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => void handleFileChange(e)}
      />

      <div
        className={`vfx-composer ${dragging ? 'is-dragging' : ''}`}
        role="region"
        aria-label="AI 创作对话框"
        onDragOver={(e) => {
          if (!isPromptStage || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragging(false)
          }
        }}
        onDrop={(e) => {
          if (!isPromptStage) return
          e.preventDefault()
          setDragging(false)
          const images = extractImageFiles(e.dataTransfer)
          if (images.length > 0) void ingestImageFiles(images, 'drop')
        }}
      >
        {props.stage === 'generating' && (
          <div
            className="vfx-dock-progress"
            style={{ width: `${Math.max(6, Math.min(100, props.queueProgress))}%` }}
          />
        )}

        {/* 五官自动保护提醒（仅选区碰到人脸时才显现） */}
        {props.faceConflict && (
          <div className="vfx-face-guard" role="alert">
            <span className="vfx-face-guard-icon">
              <ShieldAlert size={14} />
            </span>
            <span className="vfx-face-guard-text">
              已自动避开人物面部区域，生成时不会改动五官
            </span>
            <span className="vfx-face-guard-badge">人脸已保护</span>
          </div>
        )}

        {/* 实机错误直出条 */}
        {isPromptStage && isLiveMode && props.nb3Status.error && (
          <div className="vfx-dock-alert" role="alert">
            <span>{props.nb3Status.error}</span>
            <button
              type="button"
              className="btn is-compact"
              onClick={() => props.onChangeEngineMode('local-replay')}
            >
              先用本地回放
            </button>
          </div>
        )}

        {/* 落层完成后的安静微提示条（不打断继续发下一条指令） */}
        {props.stage === 'idle' && props.hasAiLayer && (
          <div className="vfx-composer-done-bar">
            <span className="vfx-composer-done-text">
              <span className="vfx-dot-ok" />
              <span>
                已分层存入画布
                {props.has3DLayer
                  ? ' · 右侧图层可单独调道具、影子与 3D 景深'
                  : ' · 右侧图层可单独调道具和影子，或去 3D 加虚化前景'}
              </span>
            </span>
            <div className="vfx-composer-done-actions">
              {!props.has3DLayer && (
                <button type="button" className="vfx-ghost-link" onClick={props.onEnter3D}>
                  去 3D 加前景
                </button>
              )}
              <button type="button" className="vfx-ghost-link is-strong" onClick={props.onOpenExport}>
                导出成片
              </button>
            </div>
          </div>
        )}

        {/* 1. 现代多模态 Agent / Google Flow 对话框（idle 与 compose 统一为同一张沉静卡片） */}
        {isPromptStage && (
          <form
            className="vfx-composer-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (canSubmit) props.onStartGenerate()
            }}
            onPaste={(e) => {
              const images = extractImageFiles(e.clipboardData)
              if (images.length === 0) return
              e.preventDefault()
              void ingestImageFiles(images, 'paste')
            }}
          >
            {/* 顶部视觉素材区：纯粹的圆角缩略图卡片，点击即弹出高清大图灯箱 */}
            {hasAttachments && (
              <div className="vfx-media-strip" role="list" aria-label="已引用素材">
                {props.structure3D && (
                  <div className="vfx-media-item" role="listitem">
                    <button
                      type="button"
                      className="vfx-media-tile is-3d"
                      title={`3D 空间构图（${props.structure3D.strictLock ? '精模严保轮廓' : '粗模自由发挥'}）· 点击查看大图与设置`}
                      onClick={() => openLightbox({ kind: '3d' })}
                    >
                      <img
                        src={
                          structPreviewMode === 'clay'
                            ? props.structure3D.clayDataUrl
                            : props.structure3D.depthDataUrl
                        }
                        alt="3D 空间构图"
                      />
                      <span className="vfx-media-zoom" aria-hidden="true">
                        <Maximize2 size={13} />
                      </span>
                      <span className="vfx-media-badge is-3d">
                        {props.structure3D.strictLock ? '3D严保' : '3D'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="vfx-media-remove"
                      aria-label="断开 3D 构图"
                      title="移除 3D 构图"
                      onClick={props.onClearStructure3D}
                    >
                      <X size={11} />
                    </button>
                  </div>
                )}

                {props.references.map((r) => (
                  <div key={r.id} className="vfx-media-item" role="listitem">
                    <button
                      type="button"
                      className={`vfx-media-tile ${!r.egress ? 'is-local-only' : ''}`}
                      title={`${r.name} · ${r.intent}（点击查看大图与修改参考方式）`}
                      onClick={() => openLightbox({ kind: 'ref', id: r.id })}
                    >
                      <img src={r.thumb} alt={r.name} />
                      <span className="vfx-media-zoom" aria-hidden="true">
                        <Maximize2 size={13} />
                      </span>
                      <span className={`vfx-media-badge ${!r.egress ? 'is-local' : ''}`}>
                        {shortIntentTag(r.intent, r.egress)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="vfx-media-remove"
                      aria-label={`移除 ${r.name}`}
                      title={`移除 ${r.name}`}
                      onClick={() => props.onRemoveRef(r.id)}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}

                {pasteFeedback && (
                  <span className="vfx-paste-toast" role="status">
                    {pasteFeedback}
                  </span>
                )}
              </div>
            )}

            {/* 中间核心区：无边框、宽敞、自动增高的自然语言输入框 */}
            <textarea
              ref={textareaRef}
              rows={1}
              className="vfx-prompt-input"
              aria-label="描述想生成的画面内容"
              value={props.prompt}
              placeholder={
                props.hasSelection
                  ? '描述想在选中区域加入或修改什么… 支持 ⌘V 粘贴或拖入参考图'
                  : isTutorial
                    ? '描述想在画面里加入或修改什么… 可直接 ⌘V 粘贴或拖入参考图'
                    : '输入想法直接整图精修，或先点左下「框选局部」圈出区域… 支持 ⌘V 粘贴/拖入参考图'
              }
              onChange={(e) => props.onChangePrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (canSubmit) props.onStartGenerate()
                }
              }}
            />

            {/* 底部极简操作行（对齐 Google Flow 与仓库 HomeComposer 气质：零堆砌方框） */}
            <div className="vfx-composer-foot">
              <button
                type="button"
                className="vfx-foot-icon"
                aria-label="添加参考图"
                title="上传本地参考图（也可直接 ⌘V 粘贴或拖入图片）"
                onClick={() => fileInputRef.current?.click()}
              >
                <Plus size={16} />
              </button>

              <button
                type="button"
                className={`vfx-foot-pill ${props.structure3D ? 'is-linked' : ''}`}
                title={
                  props.structure3D
                    ? '已连接 3D 构图，点击可回到 3D 空间继续调整位置或视角'
                    : '去 3D 空间摆粗模定透视，或直接渲染物理虚化前景'
                }
                onClick={props.onEnter3D}
              >
                <Box size={14} />
                <span>{props.structure3D ? '3D 已连' : '3D 构图'}</span>
              </button>

              {!props.hasSelection ? (
                <button
                  type="button"
                  className="vfx-foot-pill"
                  title={
                    isTutorial
                      ? '自动圈出右侧空地（也可以直接用左侧套索或选框工具手动画）'
                      : '切到套索工具（L）在照片上圈出局部区域；不圈选时直接发送则作用于整图'
                  }
                  onClick={props.onQuickSelectRight}
                >
                  <Scan size={13.5} />
                  <span>{isTutorial ? '框选区域' : '框选局部'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={`vfx-foot-icon ${props.showMaskOverlay ? 'is-active' : ''}`}
                  aria-pressed={props.showMaskOverlay}
                  aria-label={props.showMaskOverlay ? '隐藏选区示意色' : '显示选区示意色'}
                  title={
                    props.showMaskOverlay
                      ? '隐藏画布上的选区示意色（蓝=生成区 / 黄=光影过渡 / 红=保护区）'
                      : '显示画布上的选区示意色'
                  }
                  onClick={props.onToggleMaskOverlay}
                >
                  {props.showMaskOverlay ? <Eye size={14.5} /> : <EyeOff size={14.5} />}
                </button>
              )}

              {!hasAttachments && pasteFeedback && (
                <span className="vfx-paste-toast" role="status">
                  {pasteFeedback}
                </span>
              )}

              <span className="vfx-foot-grow" />

              <button
                type="button"
                className={`vfx-model-pill ${tuneAnchor ? 'is-open' : ''}`}
                data-tune-trigger="1"
                aria-haspopup="dialog"
                aria-expanded={Boolean(tuneAnchor)}
                title="切换模型、清晰度、出图张数，或微调光影过渡与前景保护"
                onClick={(e) => toggleTunePopover(e.currentTarget)}
              >
                <span
                  className={`vfx-engine-dot ${
                    isLiveMode
                      ? props.nb3Status.ready
                        ? 'is-live'
                        : 'is-warn'
                      : 'is-replay'
                  }`}
                />
                <span>{modelPillText}</span>
                <ChevronDown size={13} className="vfx-model-caret" />
              </button>

              <button
                type="button"
                className="vfx-foot-icon is-subtle"
                aria-label="收起输入框"
                title="收起输入框，专注看全图"
                onClick={props.onToggleCollapse}
              >
                <ChevronDown size={14.5} />
              </button>

              <button
                type="submit"
                className="vfx-send-btn"
                aria-label={props.batchCount === 2 ? '生成 2 张' : '开始生成'}
                title={
                  isLiveMode && !props.nb3Status.ready
                    ? '云端引擎未就绪，可点左侧模型菜单切至本地回放'
                    : props.batchCount === 2
                      ? '开始生成 2 张（Enter）'
                      : '开始生成（Enter）'
                }
                disabled={!canSubmit}
              >
                <ArrowUp size={16} strokeWidth={2.2} />
              </button>
            </div>
          </form>
        )}

        {/* 2. 生成进行中 */}
        {props.stage === 'generating' && (
          <div className="vfx-composer-status">
            <div className="vfx-gen-main">
              <div className="vfx-dock-hint">
                <span className="vfx-dot-run" />
                <span>{phaseText}</span>
              </div>
              <div className="vfx-gen-meta">
                <span className="vfx-gen-elapsed vfx-mono">{elapsedSec.toFixed(1)}s</span>
                <span className="vfx-gen-endpoint">
                  <Cpu size={11.5} />
                  {isLiveMode ? selectedModel?.label ?? 'Nano Banana 3' : '本地零消耗回放'}
                  {' · '}
                  {props.resolution.toUpperCase()}
                  {' · 光影过渡 '}
                  {props.ringWidthPx}px
                </span>
              </div>
            </div>

            <div className="vfx-3d-group">
              {props.c1Ready && props.batchCount === 2 ? (
                <button type="button" className="btn is-compact" onClick={props.onStopRemaining}>
                  先用第 1 张
                </button>
              ) : (
                <button type="button" className="vfx-foot-pill" onClick={props.onCancelGenerate}>
                  取消
                </button>
              )}
            </div>
          </div>
        )}

        {/* 3. 出图审阅与分层存入画布 */}
        {props.stage === 'review' && (
          <div className="vfx-composer-review">
            <div className="vfx-dock-row">
              <div className="vfx-3d-group">
                {props.c2Ready ? (
                  <>
                    <button
                      type="button"
                      className="vfx-cand-btn"
                      aria-pressed={props.activeScheme === 'c1'}
                      onClick={() => props.onSelectScheme('c1')}
                    >
                      <span className="vfx-dot-ok" /> {c1Label}
                    </button>
                    <button
                      type="button"
                      className="vfx-cand-btn"
                      aria-pressed={props.activeScheme === 'c2'}
                      onClick={() => props.onSelectScheme('c2')}
                    >
                      <span className="vfx-dot-ok" /> {c2Label}
                    </button>
                    <button
                      type="button"
                      className="vfx-cand-btn"
                      aria-pressed={props.activeScheme === 'blend'}
                      onClick={() => props.onSelectScheme('blend')}
                    >
                      局部拼合
                    </button>
                  </>
                ) : (
                  <span className="vfx-dock-hint">
                    <span className="vfx-dot-ok" />
                    <strong>已生成预览</strong>
                    <span>
                      {isTutorial || props.hasSelection
                        ? ' · 自动拆成道具主体 + 独立地面影子两层'
                        : ' · 作为独立图层叠在原片上方，随时可开关或加蒙版'}
                    </span>
                  </span>
                )}
              </div>

              <div className="vfx-3d-group">
                {props.structure3D && (
                  <button
                    type="button"
                    className={`vfx-foot-pill ${props.show3DContour ? 'is-linked' : ''}`}
                    aria-pressed={props.show3DContour}
                    title="叠加 3D 轮廓线，检查生成物位置和透视是否对齐"
                    onClick={props.onToggle3DContour}
                  >
                    <Scan size={13} /> <span>3D 轮廓</span>
                  </button>
                )}

                <button
                  type="button"
                  className={`vfx-foot-pill ${props.compareEnabled ? 'is-active' : ''}`}
                  aria-pressed={props.compareEnabled}
                  onClick={props.onToggleCompare}
                >
                  <Columns2 size={13} /> <span>对比原片</span>
                </button>

                {props.c2Ready && (
                  <button
                    type="button"
                    className={`vfx-foot-pill ${props.compBrushActive ? 'is-active' : ''}`}
                    aria-pressed={props.compBrushActive}
                    title="直接在画布上涂抹，把两版各自满意的部分拼在一起"
                    onClick={props.onToggleCompBrush}
                  >
                    <Brush size={13} /> <span>拼合画笔</span>
                  </button>
                )}

                <button type="button" className="vfx-foot-pill" onClick={props.onRecompose}>
                  调整再画
                </button>

                <button
                  type="button"
                  className="btn btn-primary vfx-commit-pill"
                  disabled={props.busyCommit}
                  title={
                    isTutorial || props.hasSelection
                      ? '自动拆分为「道具主体」与「独立地面影子」两层，方便后续挪位置、调明暗'
                      : '作为非破坏独立合成图层存入画布，原底图完好保留'
                  }
                  onClick={props.onCommitAiLayer}
                >
                  <Layers size={13.5} />
                  <span>
                    {props.busyCommit
                      ? '正在存入…'
                      : isTutorial || props.hasSelection
                        ? '分层存入画布'
                        : '存入新图层'}
                  </span>
                </button>
              </div>
            </div>

            {props.compBrushActive && props.c2Ready && (
              <div className="vfx-subrow">
                <span className="vfx-dock-hint">在画布区域直接涂抹，把两版结果无缝拼到一起：</span>
                <div className="vfx-seg">
                  <button
                    type="button"
                    className={props.compBrushTarget === 'c1' ? 'is-active' : ''}
                    onClick={() => props.onChangeCompBrushTarget('c1')}
                  >
                    刷入第 1 版
                  </button>
                  <button
                    type="button"
                    className={props.compBrushTarget === 'c2' ? 'is-active' : ''}
                    onClick={() => props.onChangeCompBrushTarget('c2')}
                  >
                    刷入第 2 版
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 4. 审核误杀 0 扣费兜底 */}
        {props.stage === 'safety' && (
          <div className="vfx-composer-review">
            <div className="vfx-safety-head">
              <span className="vfx-safety-title">
                <AlertTriangle size={14} />
                <span>整张原片触发了云端审核，已自动拦截退回</span>
              </span>
              <span className="vfx-zero-pill">已确认 0 扣费</span>
            </div>
            <div className="vfx-dock-row">
              <span className="vfx-dock-hint">
                可以只截取避开人物的右侧空地重新生成，生成完自动无缝拼回原片。
              </span>
              <div className="vfx-3d-group">
                <button type="button" className="vfx-foot-pill" onClick={props.onRecompose}>
                  返回修改
                </button>
                <button type="button" className="vfx-foot-pill" onClick={props.onEnter3D}>
                  <Box size={13} /> <span>去 3D 直接渲染</span>
                </button>
                <button type="button" className="btn btn-primary vfx-commit-pill" onClick={props.onStartGenerate}>
                  仅截取空地重试
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 拖拽放图蒙层（对齐 HomeComposer .hc-drop） */}
        <div className="vfx-composer-drop" aria-hidden="true">
          <span>松手添加为参考图</span>
        </div>
      </div>

      {/* 暗房设置弹层：模型选择、清晰度/张数、防穿帮精调与演示重置 */}
      {tuneAnchor && (
        <div
          className="vfx-popover vfx-tune-popover"
          role="dialog"
          aria-label="模型与专业精调设置"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 360, tuneAnchor.right - 348)),
            bottom: popoverBottom(tuneAnchor),
            width: 348,
          }}
        >
          {/* 分组 1：AI 引擎与输出规格（最常用放顶部） */}
          <div className="vfx-tune-section">
            <div className="vfx-popover-head">
              <span>AI 引擎与规格</span>
              <span className={`vfx-popover-status ${props.nb3Status.ready ? 'is-ready' : 'is-warn'}`}>
                {props.nb3Status.loading ? '检测中…' : props.nb3Status.ready ? '云端在线' : '离线'}
              </span>
            </div>

            <div className="vfx-tune-grid">
              <div className="vfx-tune-cell">
                <span className="vfx-tune-cell-label">出图张数</span>
                <div className="vfx-seg">
                  <button
                    type="button"
                    className={props.batchCount === 1 ? 'is-active' : ''}
                    onClick={() => props.onChangeBatchCount(1)}
                  >
                    1 张
                  </button>
                  <button
                    type="button"
                    className={props.batchCount === 2 ? 'is-active' : ''}
                    title="同时出 2 张，可用拼合画笔各取所长"
                    onClick={() => props.onChangeBatchCount(2)}
                  >
                    2 张
                  </button>
                </div>
              </div>

              <div className="vfx-tune-cell">
                <span className="vfx-tune-cell-label">清晰度</span>
                <div className="vfx-seg">
                  <button
                    type="button"
                    className={props.resolution === '1k' ? 'is-active' : ''}
                    onClick={() => props.onChangeResolution('1k')}
                  >
                    1K 快
                  </button>
                  <button
                    type="button"
                    className={props.resolution === '2k' ? 'is-active' : ''}
                    onClick={() => props.onChangeResolution('2k')}
                  >
                    2K 细
                  </button>
                </div>
              </div>
            </div>

            {props.nb3Status.models.map((m) => {
              const selected = isLiveMode && props.nb3Status.selectedModelId === m.id
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={m.available === false}
                  title={m.note ?? m.description}
                  className={`vfx-popover-item is-compact-row ${selected ? 'is-active' : ''}`}
                  onClick={() => {
                    props.onChangeEngineMode('nb3-live')
                    props.onSelectNb3Model(m.id)
                  }}
                >
                  <div className="vfx-popover-title-row">
                    <span>{m.label}</span>
                    {m.supportsNativeMask && (
                      <span className="vfx-popover-tag is-native">精准蒙版</span>
                    )}
                  </div>
                  {selected && <Check size={13.5} />}
                </button>
              )
            })}

            {(isTutorial || !props.nb3Status.ready) && (
              <button
                type="button"
                title="不花云端额度，秒看完整生成与分层流程"
                className={`vfx-popover-item is-compact-row ${!isLiveMode ? 'is-active' : ''}`}
                onClick={() => props.onChangeEngineMode('local-replay')}
              >
                <div className="vfx-popover-title-row">
                  <span>本地即时回放</span>
                  <span className="vfx-popover-tag">0 消耗</span>
                </div>
                {!isLiveMode && <Check size={13.5} />}
              </button>
            )}
          </div>

          <div className="vfx-popover-sep" />

          {/* 分组 2：边缘光影与保护设置 */}
          <div className="vfx-tune-section">
            <div className="vfx-popover-head">
              <span>{isTutorial ? '边缘光影与前景保护' : '局部蒙版融合设置'}</span>
              <span className="vfx-tune-pill-note">默认已配好</span>
            </div>

            <div className="vfx-tune-block">
              <div className="vfx-tune-row">
                <span>边缘光影过渡</span>
                <span className="vfx-mono">{props.ringWidthPx}px</span>
              </div>
              <input
                type="range"
                className="vfx-range-input is-wide"
                min={0}
                max={160}
                step={4}
                value={props.ringWidthPx}
                onChange={(e) => props.onChangeRingWidthPx(Number(e.target.value))}
              />
              <div className="vfx-tune-help">
                圈选局部时，在选区外多留一圈柔和过渡带，让新物体的地面反光和接触影自然融进原片
              </div>
            </div>

            {isTutorial && (
              <button
                type="button"
                className="vfx-popover-item"
                onClick={props.onToggleProtectSpear}
              >
                <div className="vfx-popover-item-body">
                  <div>保护前景人物与长枪</div>
                  <div className="vfx-popover-item-sub">自动锁住前面的人物和长枪，新道具只长在后方</div>
                </div>
                <span className={`vfx-tune-state ${props.protectSpear ? 'is-on' : ''}`}>
                  {props.protectSpear ? '已开启' : '已关闭'}
                </span>
              </button>
            )}

            <button
              type="button"
              className="vfx-popover-item"
              onClick={props.onToggleMaskOverlay}
            >
              <div className="vfx-popover-item-body">
                <div>画布选区示意色</div>
                <div className="vfx-mask-legend">
                  <span><i className="vfx-swatch vfx-swatch-core" />生成区</span>
                  <span><i className="vfx-swatch vfx-swatch-ring" />光影过渡</span>
                  {isTutorial && <span><i className="vfx-swatch vfx-swatch-holdout" />保护区</span>}
                </div>
              </div>
              <span className={`vfx-tune-state ${props.showMaskOverlay ? 'is-on' : ''}`}>
                {props.showMaskOverlay ? '显示' : '隐藏'}
              </span>
            </button>
          </div>

          <div className="vfx-popover-sep" />

          {/* 分组 3：底部快捷切换 */}
          <div className="vfx-tune-footer">
            {isTutorial ? (
              <>
                <button
                  type="button"
                  className="btn is-ghost is-compact"
                  title="模拟整图触发云端审核时 0 扣费自动退回并局部重试"
                  onClick={() => {
                    setTuneAnchor(null)
                    props.onTriggerSafetyDemo()
                  }}
                >
                  <AlertTriangle size={12} /> 审核兜底演练
                </button>
                <button
                  type="button"
                  className="btn is-ghost is-compact"
                  onClick={() => {
                    setTuneAnchor(null)
                    props.onResetDemo()
                  }}
                >
                  <RotateCcw size={12} /> 重置教程画布
                </button>
              </>
            ) : (
              <>
                {props.onReplacePhoto && (
                  <button
                    type="button"
                    className="btn is-ghost is-compact"
                    onClick={() => {
                      setTuneAnchor(null)
                      props.onReplacePhoto?.()
                    }}
                  >
                    <RotateCcw size={12} /> 换一张照片
                  </button>
                )}
                {props.onStartTutorial && (
                  <button
                    type="button"
                    className="btn is-ghost is-compact"
                    onClick={() => {
                      setTuneAnchor(null)
                      props.onStartTutorial?.()
                    }}
                  >
                    <Sparkles size={12} className="vfx-icon-amber" /> 进入分步教程
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* 暗房大图预览灯箱（点击任意参考图或 3D 构图缩略图弹出，查看高清原图 + 配置参考方式） */}
      {lightbox && (lightbox.kind === '3d' ? Boolean(props.structure3D) : Boolean(activeLightboxRef)) && (
        <div
          className="vfx-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.kind === '3d' ? '3D 空间构图预览' : `参考图预览：${activeLightboxRef?.name ?? ''}`}
          onClick={() => setLightbox(null)}
        >
          <div className="vfx-lightbox-shell" onClick={(e) => e.stopPropagation()}>
            {/* 顶栏：名称、序数与关闭按钮 */}
            <header className="vfx-lightbox-head">
              <div className="vfx-lightbox-title">
                {lightbox.kind === '3d' ? (
                  <>
                    <Box size={15} className="vfx-lightbox-cyan" />
                    <span>3D 空间构图参考</span>
                  </>
                ) : (
                  <span>{activeLightboxRef?.name}</span>
                )}
                {galleryItems.length > 1 && activeGalleryIndex >= 0 && (
                  <span className="vfx-lightbox-count vfx-mono">
                    {activeGalleryIndex + 1} / {galleryItems.length}
                  </span>
                )}
              </div>

              <button
                type="button"
                className="vfx-lightbox-close"
                aria-label="关闭大图预览"
                onClick={() => setLightbox(null)}
              >
                <X size={16} />
              </button>
            </header>

            {/* 中央纯暗房高清大图舞台 */}
            <div className="vfx-lightbox-stage">
              {galleryItems.length > 1 && (
                <button
                  type="button"
                  className="vfx-lightbox-nav is-prev"
                  aria-label="上一张"
                  onClick={() => {
                    const prev = (activeGalleryIndex - 1 + galleryItems.length) % galleryItems.length
                    setLightbox(galleryItems[prev] ?? null)
                  }}
                >
                  <ChevronLeft size={18} />
                </button>
              )}

              {lightbox.kind === '3d' && props.structure3D ? (
                <img
                  src={
                    structPreviewMode === 'clay'
                      ? props.structure3D.clayDataUrl
                      : props.structure3D.depthDataUrl
                  }
                  alt={structPreviewMode === 'clay' ? '3D 白模草图' : '3D 远近深度图'}
                  className="vfx-lightbox-img"
                />
              ) : activeLightboxRef ? (
                <img
                  src={activeLightboxRef.thumb}
                  alt={activeLightboxRef.name}
                  className="vfx-lightbox-img"
                />
              ) : null}

              {galleryItems.length > 1 && (
                <button
                  type="button"
                  className="vfx-lightbox-nav is-next"
                  aria-label="下一张"
                  onClick={() => {
                    const next = (activeGalleryIndex + 1) % galleryItems.length
                    setLightbox(galleryItems[next] ?? null)
                  }}
                >
                  <ChevronRight size={18} />
                </button>
              )}
            </div>

            {/* 底部配置条：在看清大图的同时直接决定 AI 怎么用这张图 */}
            {lightbox.kind === '3d' && props.structure3D ? (
              <footer className="vfx-lightbox-foot">
                <div className="vfx-lightbox-controls">
                  <div className="vfx-seg" role="group" aria-label="切换查看通道">
                    <button
                      type="button"
                      className={structPreviewMode === 'clay' ? 'is-active' : ''}
                      onClick={() => setStructPreviewMode('clay')}
                    >
                      白模草图
                    </button>
                    <button
                      type="button"
                      className={structPreviewMode === 'depth' ? 'is-active' : ''}
                      onClick={() => setStructPreviewMode('depth')}
                    >
                      远近深度图
                    </button>
                  </div>

                  <div className="vfx-seg" role="group" aria-label="3D 贴合模式">
                    <button
                      type="button"
                      className={!props.structure3D.strictLock ? 'is-active' : ''}
                      onClick={() => {
                        if (props.structure3D?.strictLock) props.onToggle3DStrictLock()
                      }}
                    >
                      粗模自由发挥
                    </button>
                    <button
                      type="button"
                      className={props.structure3D.strictLock ? 'is-active' : ''}
                      onClick={() => {
                        if (!props.structure3D?.strictLock) props.onToggle3DStrictLock()
                      }}
                    >
                      <Lock size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} />
                      精模严保轮廓
                    </button>
                  </div>
                </div>

                <div className="vfx-lightbox-actions">
                  <button
                    type="button"
                    className="btn is-compact"
                    onClick={() => {
                      setLightbox(null)
                      props.onEnter3D()
                    }}
                  >
                    <Box size={13} /> 回 3D 空间调整
                  </button>
                  <button
                    type="button"
                    className="btn is-ghost is-compact"
                    onClick={() => {
                      props.onClearStructure3D()
                      setLightbox(null)
                    }}
                  >
                    <Trash2 size={13} /> 断开
                  </button>
                </div>
              </footer>
            ) : activeLightboxRef ? (
              <footer className="vfx-lightbox-foot">
                <div className="vfx-lightbox-intent-col">
                  <div className="vfx-seg" role="group" aria-label="参考用途">
                    {INTENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={activeLightboxRef.intent === opt.value ? 'is-active' : ''}
                        onClick={() => props.onUpdateRef(activeLightboxRef.id, { intent: opt.value })}
                      >
                        {opt.value}
                      </button>
                    ))}
                  </div>
                  <div className="vfx-lightbox-desc">
                    {INTENT_OPTIONS.find((o) => o.value === activeLightboxRef.intent)?.desc}
                  </div>
                </div>

                <div className="vfx-lightbox-actions">
                  <button
                    type="button"
                    className={`btn is-compact ${activeLightboxRef.egress ? '' : 'is-ghost'}`}
                    title="控制生成时是否把这张参考图发送给云端模型"
                    onClick={() =>
                      props.onUpdateRef(activeLightboxRef.id, { egress: !activeLightboxRef.egress })
                    }
                  >
                    <span
                      className={`vfx-engine-dot ${activeLightboxRef.egress ? 'is-live' : 'is-warn'}`}
                    />
                    <span>{activeLightboxRef.egress ? '发往云端参考' : '仅本地留存'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn is-ghost is-compact"
                    onClick={() => {
                      props.onRemoveRef(activeLightboxRef.id)
                      setLightbox(null)
                    }}
                  >
                    <Trash2 size={13} /> 移除
                  </button>
                </div>
              </footer>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}
