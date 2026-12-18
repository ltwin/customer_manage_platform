import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Box,
  Brush,
  Check,
  ChevronDown,
  Columns2,
  Cpu,
  Eye,
  EyeOff,
  ImagePlus,
  Layers,
  Lock,
  RotateCcw,
  Scan,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Upload,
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

  // 光影过渡与前景保护（默认智能开启，细节收进「精调」）
  ringWidthPx: number
  protectSpear: boolean
  showMaskOverlay: boolean
  faceConflict: boolean
  onChangeRingWidthPx: (px: number) => void
  onToggleProtectSpear: () => void
  onToggleMaskOverlay: () => void

  // 参考图托盘（支持本地上传与 ⌘V 直接贴图）
  references: readonly VfxReferenceItem[]
  onAddSampleRef: () => void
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
  onAutopilot: () => void
  onEnter3D: () => void
  onOpenExport: () => void
  onTriggerSafetyDemo: () => void
  onResetDemo: () => void
}

type PopoverAnchor = { left: number; top: number; right: number }

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取参考图失败'))
    reader.readAsDataURL(file)
  })
}

function shortModelTag(modelId: string, label?: string): string {
  if (modelId === 'nano-banana-3') return 'NB3'
  if (modelId === 'nano-banana-pro') return 'NB Pro'
  if (modelId === 'nano-banana-2.1-official') return 'NB 2.1'
  if (modelId === 'gpt-image-2.6-sunburst') return 'GPT 2.6'
  return label ? label.slice(0, 8) : 'NB3'
}

export function VfxComposerDock(props: VfxComposerDockProps) {
  const [openRefId, setOpenRefId] = useState<string | null>(null)
  const [refAnchor, setRefAnchor] = useState<PopoverAnchor | null>(null)
  const [tuneAnchor, setTuneAnchor] = useState<PopoverAnchor | null>(null)
  const [structPreviewMode, setStructPreviewMode] = useState<'clay' | 'depth'>('clay')
  const [localElapsed, setLocalElapsed] = useState(0)

  const dockRef = useRef<HTMLDivElement>(null)
  const promptInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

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

  // 点击弹层外部关闭
  useEffect(() => {
    const close = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target?.closest('.vfx-popover') ||
        target?.closest('.vfx-ref-chip') ||
        target?.closest('[data-tune-trigger]')
      ) {
        return
      }
      setOpenRefId(null)
      setTuneAnchor(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [])

  // Esc 关闭弹层
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenRefId(null)
        setTuneAnchor(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ⌘V 粘贴参考图：优先读剪贴板真实图片，否则贴入示例参考图
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (props.collapsed || props.stage !== 'compose') return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      const items = Array.from(e.clipboardData?.items ?? [])
      const imgItem = items.find((it) => it.type.startsWith('image/'))
      if (imgItem) {
        const file = imgItem.getAsFile()
        if (file) {
          e.preventDefault()
          void readFileAsDataUrl(file).then((dataUrl) => {
            props.onUploadRef({
              name: file.name || `剪贴板参考_${new Date().toLocaleTimeString('zh-CN', { hour12: false })}.png`,
              dataUrl,
              file,
            })
          })
          return
        }
      }
      e.preventDefault()
      props.onAddSampleRef()
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [props.collapsed, props.stage, props.onUploadRef, props.onAddSampleRef])

  if (props.collapsed) {
    return (
      <div className="vfx-dock-anchor">
        <button type="button" className="vfx-dock-pill" onClick={props.onToggleCollapse}>
          <Sparkles size={14} className="vfx-icon-amber" />
          <span>展开 AI 局部生成栏</span>
          {props.stage === 'generating' && <span className="vfx-dot-run" />}
        </button>
      </div>
    )
  }

  const activeRef = openRefId ? props.references.find((r) => r.id === openRefId) : null
  const selectedModel =
    props.nb3Status.models.find((m) => m.id === props.nb3Status.selectedModelId) ??
    props.nb3Status.models[0] ??
    null

  const isLiveMode = props.engineMode === 'nb3-live'
  const elapsedSec = props.genElapsedSec ?? localElapsed

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const dataUrl = await readFileAsDataUrl(file)
      props.onUploadRef({ name: file.name, dataUrl, file })
    } catch {
      // 忽略无效文件读取
    }
  }

  const toggleTunePopover = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    setOpenRefId(null)
    setTuneAnchor((prev) => (prev ? null : { left: r.left, top: r.top, right: r.right }))
  }

  const c1Label = props.candidateLabels?.c1 ?? '第 1 版'
  const c2Label = props.candidateLabels?.c2 ?? '第 2 版'

  const phaseText = (() => {
    if (props.genStatusText) return props.genStatusText
    const phase = props.genPhase ?? (props.c1Ready ? 'running-2' : 'running-1')
    if (phase === 'uploading') {
      return isLiveMode
        ? '正在把画面、保护范围与参考图发往云端…'
        : '正在准备画面范围与参考素材…'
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

  const tuneBadgeText = isLiveMode
    ? `${shortModelTag(selectedModel?.id ?? props.nb3Status.selectedModelId, selectedModel?.label)} · ${props.resolution.toUpperCase()}${props.batchCount === 2 ? ' · 2张' : ''}`
    : `本地回放${props.batchCount === 2 ? ' · 2张' : ''}`

  return (
    <div className="vfx-dock-anchor" ref={dockRef}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => void handleFileChange(e)}
      />

      <div className="vfx-dock-card" role="region" aria-label="AI 局部生成与 3D 联动栏">
        {props.stage === 'generating' && (
          <div className="vfx-dock-progress" style={{ width: `${Math.max(6, Math.min(100, props.queueProgress))}%` }} />
        )}

        {/* 五官自动保护提醒（仅在选区碰到人脸时才出现） */}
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

        {/* 实机错误直出条（绝不藏在折叠菜单里） */}
        {props.stage === 'compose' && isLiveMode && props.nb3Status.error && (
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

        <div className="vfx-dock-body">
          {/* 1. 初始 / 完成态：清爽单行入口，一眼知道能干嘛 */}
          {props.stage === 'idle' && (
            <div className="vfx-dock-row">
              <div className="vfx-dock-hint">
                {props.hasAiLayer ? (
                  <>
                    <span className="vfx-dot-ok" />
                    <span>
                      <strong>已分层存入画布</strong>
                      {props.has3DLayer
                        ? ' · 右侧图层栏可单独调道具和影子，点 3D 可随时回 3D 重调'
                        : ' · 右侧可单独调道具和影子，或去 3D 空间补个虚化前景'}
                    </span>
                  </>
                ) : (
                  <>
                    <Sparkles size={14} className="vfx-icon-amber" />
                    <span>
                      圈选画面直接让 AI 生成，或先去 <strong>3D 空间</strong> 摆好位置和透视
                    </span>
                  </>
                )}
              </div>

              <div className="vfx-3d-group">
                {!props.hasAiLayer ? (
                  <>
                    <button
                      type="button"
                      className="btn is-ghost is-compact"
                      title="让 AI 助手自动演示一遍从局部生成到分层落图的完整效果"
                      onClick={props.onAutopilot}
                    >
                      <Sparkles size={13} className="vfx-icon-amber" /> 看一遍演示
                    </button>
                    <button
                      type="button"
                      className="btn is-compact"
                      title="进入真实 3D 空间摆粗模定透视，或直接渲染虚化前景"
                      onClick={props.onEnter3D}
                    >
                      <Box size={13} /> 去 3D 摆位置
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary is-compact"
                      onClick={props.onQuickSelectRight}
                    >
                      框选区域开始生成
                    </button>
                  </>
                ) : (
                  <>
                    {!props.has3DLayer && (
                      <button type="button" className="btn is-compact" onClick={props.onEnter3D}>
                        <Box size={13} /> 去 3D 加虚化前景
                      </button>
                    )}
                    <button type="button" className="btn is-compact" onClick={props.onQuickSelectRight}>
                      继续局部生成
                    </button>
                    <button type="button" className="btn btn-primary is-compact" onClick={props.onOpenExport}>
                      导出成片
                    </button>
                  </>
                )}

                <button
                  type="button"
                  className={`btn is-icon ${tuneAnchor ? 'is-active' : ''}`}
                  data-tune-trigger="1"
                  aria-label="精调与演示工具"
                  title="精调参数、切换引擎或重置原片"
                  onClick={(e) => toggleTunePopover(e.currentTarget)}
                >
                  <SlidersHorizontal size={14} />
                </button>
                <button
                  type="button"
                  className="btn is-icon"
                  title="收起底部栏"
                  aria-label="收起底部栏"
                  onClick={props.onToggleCollapse}
                >
                  <ChevronDown size={14} />
                </button>
              </div>
            </div>
          )}

          {/* 2. 极简生成配置态：仅保留 2 行（参考素材行 + 一句话输入与主按钮） */}
          {props.stage === 'compose' && (
            <>
              {/* 行 1：3D 构图卡 / 参考图 + 画面范围显隐 */}
              <div className="vfx-compose-top">
                <div className="vfx-ref-strip">
                  {props.structure3D ? (
                    <div className="vfx-ref-chip is-3d-anchor">
                      <button
                        type="button"
                        className="vfx-ref-thumb-wrap"
                        title="点击切换查看 3D 白模草图 / 远近深度图"
                        onClick={() => setStructPreviewMode((m) => (m === 'clay' ? 'depth' : 'clay'))}
                      >
                        <img
                          src={
                            structPreviewMode === 'clay'
                              ? props.structure3D.clayDataUrl
                              : props.structure3D.depthDataUrl
                          }
                          alt={structPreviewMode === 'clay' ? '3D 白模草图' : '3D 深度图'}
                        />
                        <span className="vfx-ref-thumb-tag">
                          {structPreviewMode === 'clay' ? '白模' : '深度'}
                        </span>
                      </button>

                      <div className="vfx-ref-meta">
                        <span className="vfx-ref-name">已连 3D 构图</span>
                        <span className="vfx-ref-intent">
                          {props.structure3D.strictLock ? '精模严保轮廓' : '粗模自由发挥'}
                        </span>
                      </div>

                      <button
                        type="button"
                        className={`vfx-ref-lock-btn ${props.structure3D.strictLock ? 'is-strict' : ''}`}
                        title="切换 3D 贴合方式：粗模自由发挥（按参考图画真）vs 精模严保（紧锁模型造型只融光影）"
                        onClick={props.onToggle3DStrictLock}
                      >
                        {props.structure3D.strictLock && <Lock size={10.5} />}
                        {props.structure3D.strictLock ? '精模严保' : '粗模参考'}
                      </button>

                      <button
                        type="button"
                        className="vfx-ref-del"
                        aria-label="断开 3D 构图"
                        title="不再按 3D 构图约束"
                        onClick={props.onClearStructure3D}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="vfx-ref-entry-btn"
                      title="去 3D 空间像摆积木一样定好位置和透视，再带回来让 AI 画真"
                      onClick={props.onEnter3D}
                    >
                      <Box size={13} />
                      <span>去 3D 摆位置</span>
                    </button>
                  )}

                  {props.references.map((r) => (
                    <div
                      key={r.id}
                      className={`vfx-ref-chip ${!r.egress ? 'is-local-only' : ''}`}
                      title="点击选择让 AI 怎么参考这张图"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('.vfx-ref-del')) return
                        const rect = e.currentTarget.getBoundingClientRect()
                        setTuneAnchor(null)
                        setOpenRefId(openRefId === r.id ? null : r.id)
                        setRefAnchor({ left: rect.left, top: rect.top, right: rect.right })
                      }}
                    >
                      <img src={r.thumb} alt={r.name} />
                      <div className="vfx-ref-meta">
                        <span className="vfx-ref-name">{r.name}</span>
                        <span className="vfx-ref-intent">
                          {r.intent}{!r.egress ? ' · 仅本地' : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="vfx-ref-del"
                        aria-label={`移除 ${r.name}`}
                        onClick={() => props.onRemoveRef(r.id)}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}

                  <button
                    type="button"
                    className="btn is-ghost is-compact"
                    title="从电脑选择参考图"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={12.5} /> 加参考图
                  </button>

                  <button
                    type="button"
                    className="btn is-ghost is-compact"
                    title="按 ⌘V 直接粘贴截图，或点此贴入示例参考图"
                    onClick={props.onAddSampleRef}
                  >
                    <ImagePlus size={12.5} /> 贴图 ⌘V
                  </button>
                </div>

                <div className="vfx-compose-tools">
                  <button
                    type="button"
                    className={`btn is-ghost is-compact ${props.showMaskOverlay ? 'is-active' : ''}`}
                    aria-pressed={props.showMaskOverlay}
                    title="在画面上显示/隐藏生成区（蓝）、光影过渡（黄）与保护区（红）"
                    onClick={props.onToggleMaskOverlay}
                  >
                    {props.showMaskOverlay ? <Eye size={13} /> : <EyeOff size={13} />}
                    <span>范围示意</span>
                  </button>
                  <button
                    type="button"
                    className="btn is-icon"
                    title="收起底部栏，专注手绘与图层"
                    aria-label="收起底部栏"
                    onClick={props.onToggleCollapse}
                  >
                    <ChevronDown size={14} />
                  </button>
                </div>
              </div>

              {/* 行 2：宽敞人话输入框 + 精调抽屉按钮 + 主生成按钮 */}
              <div className="vfx-compose-main">
                <input
                  ref={promptInputRef}
                  type="text"
                  className="vfx-input"
                  value={props.prompt}
                  placeholder="用人话描述想在这里加入或修改什么，例如：加一座蓝白街灯路牌和机械邦布…"
                  onChange={(e) => props.onChangePrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') props.onStartGenerate()
                  }}
                />

                <button
                  type="button"
                  className={`vfx-tune-trigger ${tuneAnchor ? 'is-open' : ''}`}
                  data-tune-trigger="1"
                  aria-haspopup="dialog"
                  aria-expanded={Boolean(tuneAnchor)}
                  title="展开高级精调：光影过渡范围、前景人物保护、AI 引擎与清晰度"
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
                  <SlidersHorizontal size={12.5} />
                  <span>精调</span>
                  <span className="vfx-tune-summary">{tuneBadgeText}</span>
                </button>

                <button
                  type="button"
                  className="btn btn-primary vfx-run-btn"
                  disabled={isLiveMode && !props.nb3Status.ready}
                  title={
                    isLiveMode && !props.nb3Status.ready
                      ? '云端引擎未就绪，可在「精调」里切至本地回放'
                      : '按选定范围与参考图开始生成'
                  }
                  onClick={props.onStartGenerate}
                >
                  <Sparkles size={13.5} />
                  <span>{props.batchCount === 2 ? '生成 2 张' : '开始生成'}</span>
                </button>
              </div>
            </>
          )}

          {/* 3. 生成进行中 */}
          {props.stage === 'generating' && (
            <div className="vfx-gen-row">
              <div className="vfx-gen-main">
                <div className="vfx-dock-hint">
                  <span className="vfx-dot-run" />
                  <span>{phaseText}</span>
                </div>
                <div className="vfx-gen-meta">
                  <span className="vfx-gen-elapsed vfx-mono">{elapsedSec.toFixed(1)}s</span>
                  <span className="vfx-gen-endpoint">
                    <Cpu size={11.5} />
                    {isLiveMode
                      ? selectedModel?.label ?? 'Nano Banana 3'
                      : '本地零消耗回放'}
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
                  <button type="button" className="btn is-ghost is-compact" onClick={props.onCancelGenerate}>
                    取消
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 4. 出图审阅与分层存入画布 */}
          {props.stage === 'review' && (
            <>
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
                      <span>· 满意即可拆成独立图层存入画布</span>
                    </span>
                  )}
                </div>

                <div className="vfx-3d-group">
                  {props.structure3D && (
                    <button
                      type="button"
                      className={`btn is-compact ${props.show3DContour ? 'is-active' : 'is-ghost'}`}
                      aria-pressed={props.show3DContour}
                      title="叠加 3D 轮廓线，检查生成物位置和透视是否对齐"
                      onClick={props.onToggle3DContour}
                    >
                      <Scan size={12.5} /> 校对 3D 轮廓
                    </button>
                  )}

                  <button
                    type="button"
                    className={`btn is-compact ${props.compareEnabled ? 'is-active' : 'is-ghost'}`}
                    aria-pressed={props.compareEnabled}
                    onClick={props.onToggleCompare}
                  >
                    <Columns2 size={12.5} /> 对比原片
                  </button>

                  {props.c2Ready && (
                    <button
                      type="button"
                      className={`btn is-compact ${props.compBrushActive ? 'is-active' : ''}`}
                      aria-pressed={props.compBrushActive}
                      title="直接在画布上涂抹，把两版各自满意的部分拼在一起"
                      onClick={props.onToggleCompBrush}
                    >
                      <Brush size={12.5} /> 拼合画笔
                    </button>
                  )}

                  <button type="button" className="btn is-ghost is-compact" onClick={props.onRecompose}>
                    调整再画
                  </button>

                  <button
                    type="button"
                    className="btn btn-primary is-compact"
                    disabled={props.busyCommit}
                    title="自动拆分为「道具主体」与「独立地面影子」两层，方便后续挪位置、调明暗"
                    onClick={props.onCommitAiLayer}
                  >
                    <Layers size={13} />
                    <span>{props.busyCommit ? '正在分层存入…' : '分层存入画布'}</span>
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

              <div className="vfx-whitebox-note">
                <Check size={12} />
                <span>
                  存入时会自动拆成「道具主体」和「独立地面影子」两层，后续可随时挪动位置、开关影子或调透明度
                </span>
              </div>
            </>
          )}

          {/* 5. 审核误杀 0 扣费兜底 */}
          {props.stage === 'safety' && (
            <>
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
                  <button type="button" className="btn is-ghost is-compact" onClick={props.onRecompose}>
                    返回修改
                  </button>
                  <button type="button" className="btn is-compact" onClick={props.onEnter3D}>
                    <Box size={12.5} /> 去 3D 直接渲染
                  </button>
                  <button type="button" className="btn btn-primary is-compact" onClick={props.onStartGenerate}>
                    仅截取空地重试
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 暗房弹层 1：参考图用途配置 */}
      {activeRef && refAnchor && (
        <div
          className="vfx-popover"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 292, refAnchor.left)),
            bottom: popoverBottom(refAnchor),
            width: 280,
          }}
        >
          <div className="vfx-popover-head">怎么参考「{activeRef.name}」</div>
          {INTENT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`vfx-popover-item ${activeRef.intent === opt.value ? 'is-active' : ''}`}
              onClick={() => {
                props.onUpdateRef(activeRef.id, { intent: opt.value })
                setOpenRefId(null)
              }}
            >
              <div className="vfx-popover-item-body">
                <div>{opt.value}</div>
                <div className="vfx-popover-item-sub">{opt.desc}</div>
              </div>
              {activeRef.intent === opt.value && <Check size={13.5} />}
            </button>
          ))}
          <div className="vfx-popover-sep" />
          <button
            type="button"
            className="vfx-popover-item"
            onClick={() => {
              props.onUpdateRef(activeRef.id, { egress: !activeRef.egress })
              setOpenRefId(null)
            }}
          >
            <span>发给云端模型参考</span>
            <strong style={{ color: activeRef.egress ? 'var(--ok)' : 'var(--warning)' }}>
              {activeRef.egress ? '已开启' : '仅本地留存'}
            </strong>
          </button>
        </div>
      )}

      {/* 暗房弹层 2：统一「精调」专业抽屉（小白不用开，高手全可控） */}
      {tuneAnchor && (
        <div
          className="vfx-popover vfx-tune-popover"
          role="dialog"
          aria-label="专业精调设置"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 360, tuneAnchor.right - 348)),
            bottom: popoverBottom(tuneAnchor),
            width: 348,
          }}
        >
          {/* 分组 1：防穿帮保护与光影过渡 */}
          <div className="vfx-tune-section">
            <div className="vfx-popover-head">
              <span>防穿帮保护与光影过渡</span>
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
                在圈选区外多留一圈柔和过渡带，让新物体的地面反光和接触影自然融进原片
              </div>
            </div>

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

            <button
              type="button"
              className="vfx-popover-item"
              onClick={props.onToggleMaskOverlay}
            >
              <div className="vfx-popover-item-body">
                <div>画布范围示意色</div>
                <div className="vfx-mask-legend">
                  <span><i className="vfx-swatch vfx-swatch-core" />生成区</span>
                  <span><i className="vfx-swatch vfx-swatch-ring" />光影过渡</span>
                  <span><i className="vfx-swatch vfx-swatch-holdout" />保护区</span>
                </div>
              </div>
              <span className={`vfx-tune-state ${props.showMaskOverlay ? 'is-on' : ''}`}>
                {props.showMaskOverlay ? '显示' : '隐藏'}
              </span>
            </button>
          </div>

          <div className="vfx-popover-sep" />

          {/* 分组 2：AI 引擎与规格 */}
          <div className="vfx-tune-section">
            <div className="vfx-popover-head">
              <span>AI 引擎与输出规格</span>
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
          </div>

          <div className="vfx-popover-sep" />

          {/* 分组 3：演示辅助（安静收在最底） */}
          <div className="vfx-tune-footer">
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
              <RotateCcw size={12} /> 重置干净原片
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
