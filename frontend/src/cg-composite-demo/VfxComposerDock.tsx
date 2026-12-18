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
  FlaskConical,
  ImagePlus,
  Lasso,
  Layers,
  Lock,
  Scan,
  Shield,
  ShieldAlert,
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

export type VfxWorkflowStep =
  | '3d-structure'
  | 'dual-mask'
  | 'nb3-repaint'
  | 'whitebox-commit'
  | '3d-fg-export'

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

  // 3D 空间通道 A 联动
  structure3D: Scene3DChannelAPayload | null
  show3DContour: boolean
  onToggle3DStrictLock: () => void
  onClearStructure3D: () => void
  onToggle3DContour: () => void

  // 双层语义蒙版控制
  ringWidthPx: number
  protectSpear: boolean
  showMaskOverlay: boolean
  faceConflict: boolean
  onChangeRingWidthPx: (px: number) => void
  onToggleProtectSpear: () => void
  onToggleMaskOverlay: () => void

  // 零摩擦参考托盘（支持 ⌘V 粘贴与本地图片上传）
  references: readonly VfxReferenceItem[]
  onAddSampleRef: () => void
  onUploadRef: (payload: { name: string; dataUrl: string; file?: File }) => void
  onRemoveRef: (id: string) => void
  onUpdateRef: (id: string, patch: Partial<VfxReferenceItem>) => void

  // RunningHub NB3 实机引擎栏与提示词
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

  // 串行流式生成状态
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

  // 审阅、3D 轮廓核验、局部拼合画笔与诚实白盒落层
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

  // 5 步导航、3D 空间、演练与导出
  onToggleCollapse: () => void
  onJumpStep?: (step: VfxWorkflowStep) => void
  onQuickSelectRight: () => void
  onAutopilot: () => void
  onEnter3D: () => void
  onOpenExport: () => void
  onTriggerSafetyDemo: () => void
  onResetDemo: () => void
}

type PopoverAnchor = { left: number; top: number }

const WORKFLOW_STEPS: readonly { id: VfxWorkflowStep; num: string; label: string; tip: string }[] = [
  { id: '3d-structure', num: '1', label: '3D 空间定结构', tip: '进入 3D 空间调整机位与粗模，拍出通道 A 白模+深度参考' },
  { id: 'dual-mask', num: '2', label: '双层蒙版', tip: '调整核心植入区、光影融合外环与前景长枪/五官硬锁' },
  { id: 'nb3-repaint', num: '3', label: 'NB3 重绘', tip: '选择 RunningHub NB3 真机或本地回放，仅改写可改蒙版' },
  { id: 'whitebox-commit', num: '4', label: '白盒落层', tip: '挑版拼合并拆分为独立「AI 主体层」与「估计地面阴影层」' },
  { id: '3d-fg-export', num: '5', label: '3D 前景与导出', tip: '用 3D 空间通道 B 落入物理虚焦前景道具，完成后导出成片' },
]

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取参考图失败'))
    reader.readAsDataURL(file)
  })
}

export function VfxComposerDock(props: VfxComposerDockProps) {
  const [openRefId, setOpenRefId] = useState<string | null>(null)
  const [refAnchor, setRefAnchor] = useState<PopoverAnchor | null>(null)
  const [engineAnchor, setEngineAnchor] = useState<PopoverAnchor | null>(null)
  const [demoMenuAnchor, setDemoMenuAnchor] = useState<PopoverAnchor | null>(null)
  const [structPreviewMode, setStructPreviewMode] = useState<'clay' | 'depth'>('clay')
  const [localElapsed, setLocalElapsed] = useState(0)

  const dockRef = useRef<HTMLDivElement>(null)
  const promptInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // 生成态兜底实时计时器（若父层未传 genElapsedSec 则自动驱动）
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

  // 点击浮层外部关闭弹层
  useEffect(() => {
    const close = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target?.closest('.vfx-popover') ||
        target?.closest('.vfx-ref-chip') ||
        target?.closest('[data-demo-trigger]') ||
        target?.closest('[data-engine-trigger]')
      ) {
        return
      }
      setOpenRefId(null)
      setEngineAnchor(null)
      setDemoMenuAnchor(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [])

  // Esc 关闭弹层
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenRefId(null)
        setEngineAnchor(null)
        setDemoMenuAnchor(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ⌘V 粘贴参考图：优先读取剪贴板真实图片，无真实图片时贴入示例参考图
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
          <span>展开 P0 合成浮条</span>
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

  // 计算 5 步闭环动线完成态与当前高亮步
  const stepDone: Record<VfxWorkflowStep, boolean> = {
    '3d-structure': Boolean(props.structure3D) || props.hasAiLayer,
    'dual-mask': props.hasSelection || props.stage === 'generating' || props.stage === 'review' || props.hasAiLayer,
    'nb3-repaint': (props.stage === 'review' && props.c1Ready) || props.hasAiLayer,
    'whitebox-commit': props.hasAiLayer,
    '3d-fg-export': props.has3DLayer,
  }

  const activeStep: VfxWorkflowStep =
    props.stage === 'generating'
      ? 'nb3-repaint'
      : props.stage === 'review'
        ? 'whitebox-commit'
        : props.stage === 'compose' || props.stage === 'safety'
          ? 'dual-mask'
          : !props.structure3D && !props.hasSelection && !props.hasAiLayer
            ? '3d-structure'
            : !props.hasAiLayer
              ? 'dual-mask'
              : '3d-fg-export'

  const handleStepClick = (step: VfxWorkflowStep) => {
    if (props.onJumpStep) {
      props.onJumpStep(step)
      return
    }
    if (step === '3d-structure') {
      props.onEnter3D()
    } else if (step === 'dual-mask') {
      if (!props.hasSelection) props.onQuickSelectRight()
      else if (props.stage !== 'compose') props.onRecompose()
    } else if (step === 'nb3-repaint') {
      if (props.stage === 'compose') {
        promptInputRef.current?.focus()
      } else if (!props.hasSelection) {
        props.onQuickSelectRight()
      } else {
        props.onRecompose()
      }
    } else if (step === 'whitebox-commit') {
      if (props.stage === 'review' && !props.busyCommit) {
        props.onCommitAiLayer()
      }
    } else if (step === '3d-fg-export') {
      if (!props.has3DLayer) props.onEnter3D()
      else props.onOpenExport()
    }
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const dataUrl = await readFileAsDataUrl(file)
      props.onUploadRef({ name: file.name, dataUrl, file })
    } catch {
      // 忽略无效文件读取错误
    }
  }

  const c1Label =
    props.candidateLabels?.c1 ?? (isLiveMode ? 'NB3 第 1 版' : '方案 1 · 街灯与邦布')
  const c2Label =
    props.candidateLabels?.c2 ?? (isLiveMode ? 'NB3 第 2 版' : '方案 2 · 能量信标')

  const phaseText = (() => {
    if (props.genStatusText) return props.genStatusText
    const phase = props.genPhase ?? (props.c1Ready ? 'running-2' : 'running-1')
    if (phase === 'uploading') {
      return isLiveMode
        ? '正在上传原片、双层引导蒙版与参考图至 RunningHub…'
        : '正在准备双层语义蒙版与参考上下文…'
    }
    if (phase === 'running-2' || props.c1Ready) {
      return '第 1 张已就绪并原地贴合预览 · 第 2 张正在串行排队生成…'
    }
    if (phase === 'finalizing') {
      return '正在完成像素锁定校验与预览合成…'
    }
    return isLiveMode
      ? `第 1 / ${props.batchCount} 张 NB3 实机重绘中（仅改写可改蒙版，人物与长枪 0 像素改动）…`
      : `正在生成第 1 / ${props.batchCount} 版（仅改写可改蒙版，人物与长枪 0 像素改动）…`
  })()

  const popoverBottom = (anchor: PopoverAnchor) =>
    Math.max(12, window.innerHeight - anchor.top + 8)

  return (
    <div className="vfx-dock-anchor" ref={dockRef}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => void handleFileChange(e)}
      />

      <div className="vfx-dock-card" role="region" aria-label="P0 局部合成与 NB3 重绘浮条">
        {props.stage === 'generating' && (
          <div className="vfx-dock-progress" style={{ width: `${Math.max(6, Math.min(100, props.queueProgress))}%` }} />
        )}

        {/* 顶部安静清爽的 P0 闭环 0→1 五步动线 */}
        <div className="vfx-step-bar">
          <div className="vfx-step-list" role="navigation" aria-label="P0 0到1合成动线">
            {WORKFLOW_STEPS.map((s, idx) => {
              const isDone = stepDone[s.id]
              const isActive = activeStep === s.id
              const isRunning = props.stage === 'generating' && s.id === 'nb3-repaint'
              return (
                <span key={s.id} className="vfx-step-node">
                  {idx > 0 && <span className="vfx-step-sep" aria-hidden="true">›</span>}
                  <button
                    type="button"
                    className={`vfx-step-pill ${isDone ? 'is-done' : ''} ${isActive ? 'is-active' : ''} ${isRunning ? 'is-running' : ''}`}
                    title={s.tip}
                    onClick={() => handleStepClick(s.id)}
                  >
                    {isRunning ? (
                      <span className="vfx-dot-run" />
                    ) : isDone ? (
                      <span className="vfx-dot-ok" />
                    ) : (
                      <span className="vfx-step-num">{s.num}</span>
                    )}
                    <span>{s.label}</span>
                  </button>
                </span>
              )
            })}
          </div>

          <div className="vfx-step-tools">
            <button
              type="button"
              className="btn is-ghost is-compact"
              data-demo-trigger="1"
              title="安全护栏演练、进入 3D 空间或重置原片"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                setOpenRefId(null)
                setEngineAnchor(null)
                setDemoMenuAnchor(demoMenuAnchor ? null : { left: r.left, top: r.top })
              }}
            >
              <FlaskConical size={12.5} /> 演练 <ChevronDown size={11.5} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              title="收起合成浮条，专注手绘与图层"
              aria-label="收起合成浮条"
              onClick={props.onToggleCollapse}
            >
              <ChevronDown size={14} />
            </button>
          </div>
        </div>

        {/* 五官 5 级硬锁冲突拦截护栏条 */}
        {props.faceConflict && (
          <div className="vfx-face-guard" role="alert">
            <span className="vfx-face-guard-icon">
              <ShieldAlert size={14} />
            </span>
            <span className="vfx-face-guard-text">
              已拦截五官区：人物面部受硬锁保护，已自动从可改蒙版中扣除
            </span>
            <span className="vfx-face-guard-badge">5 级保护 · 0 改动</span>
          </div>
        )}

        <div className="vfx-dock-body">
          {/* 1. 空闲态：清晰展示 0→1 入口与下一步推进 */}
          {props.stage === 'idle' && (
            <div className="vfx-dock-row">
              <div className="vfx-dock-hint">
                {props.hasAiLayer ? (
                  <>
                    <span className="vfx-dot-ok" />
                    <span>
                      <strong>已白盒落入真实图层</strong>
                      {props.has3DLayer
                        ? ' · 2D 主体/阴影层与 3D 虚焦前景已齐备，可在右侧图层坞精修或导出'
                        : ' · 可在图层坞独立开关阴影层，或去「3D 空间」补入物理虚焦前景'}
                    </span>
                  </>
                ) : props.structure3D ? (
                  <>
                    <Box size={14} />
                    <span>
                      <strong>已锚定 3D 空间结构</strong> · 下一步进入双层蒙版微调外环并启动 NB3 局部重绘
                    </span>
                  </>
                ) : (
                  <>
                    <Lasso size={14} />
                    <span>
                      <strong>从 0 开始</strong>：先去「3D 空间」定机位与结构，或直接框选右侧空地配置双层蒙版
                    </span>
                  </>
                )}
              </div>

              <div className="vfx-3d-group">
                {!props.hasAiLayer ? (
                  <>
                    <button type="button" className="btn is-compact" onClick={props.onAutopilot}>
                      <Sparkles size={13} className="vfx-icon-amber" /> AI 带跑 0→1
                    </button>
                    <button type="button" className="btn is-compact" onClick={props.onEnter3D}>
                      <Box size={13} /> 1. 3D 空间定结构
                    </button>
                    <button type="button" className="btn btn-primary is-compact" onClick={props.onQuickSelectRight}>
                      2. 选中右侧配蒙版
                    </button>
                  </>
                ) : (
                  <>
                    {!props.has3DLayer && (
                      <button type="button" className="btn is-compact" onClick={props.onEnter3D}>
                        <Box size={13} /> 5. 加 3D 虚焦前景
                      </button>
                    )}
                    <button type="button" className="btn is-compact" onClick={props.onQuickSelectRight}>
                      继续局部重绘
                    </button>
                    <button type="button" className="btn btn-primary is-compact" onClick={props.onOpenExport}>
                      导出成片
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* 2. 双层蒙版配置 + 3D 通道 A 参考托盘 + 实机 NB3 引擎栏 */}
          {props.stage === 'compose' && (
            <>
              {/* 行 1：双层语义蒙版实时控制区 */}
              <div className="vfx-mask-bar">
                <div className="vfx-mask-controls">
                  <label className="vfx-mask-slider" title="拖动实时伸缩融合外环（0–160px），为地面反光与接触影留出过渡带">
                    <span>融合外环</span>
                    <input
                      type="range"
                      className="vfx-range-input"
                      min={0}
                      max={160}
                      step={4}
                      value={props.ringWidthPx}
                      onChange={(e) => props.onChangeRingWidthPx(Number(e.target.value))}
                    />
                    <span className="vfx-mono vfx-mask-val">{props.ringWidthPx}px</span>
                  </label>

                  <button
                    type="button"
                    className={`btn is-compact ${props.protectSpear ? 'is-active' : 'is-ghost'}`}
                    aria-pressed={props.protectSpear}
                    title="前景遮挡切边（Holdout）：将长枪枪杆从可改蒙版中切穿保护，保证生成物落在枪杆后方"
                    onClick={props.onToggleProtectSpear}
                  >
                    <Shield size={12.5} /> 前景长枪切边
                  </button>

                  <button
                    type="button"
                    className={`btn is-compact ${props.showMaskOverlay ? 'is-active' : 'is-ghost'}`}
                    aria-pressed={props.showMaskOverlay}
                    title="在画布上显示/隐藏冷青核心区、暖沙融合外环与暗红硬锁叠色"
                    onClick={props.onToggleMaskOverlay}
                  >
                    {props.showMaskOverlay ? <Eye size={12.5} /> : <EyeOff size={12.5} />} 蒙版叠色
                  </button>
                </div>

                <div className="vfx-mask-legend" aria-label="双层蒙版图例">
                  <span><i className="vfx-swatch vfx-swatch-core" />核心植入</span>
                  <span><i className="vfx-swatch vfx-swatch-ring" />光影外环</span>
                  <span><i className="vfx-swatch vfx-swatch-holdout" />前景硬锁</span>
                </div>
              </div>

              {/* 行 2：零摩擦参考托盘（首槽 3D 空间通道 A + 截图参考 + 本地上传） */}
              <div className="vfx-ref-strip">
                {props.structure3D ? (
                  <div className="vfx-ref-chip is-3d-anchor">
                    <button
                      type="button"
                      className="vfx-ref-thumb-wrap"
                      title="点击切换预览 3D 白模结构图 / Z-Depth 深度图"
                      onClick={() => setStructPreviewMode((m) => (m === 'clay' ? 'depth' : 'clay'))}
                    >
                      <img
                        src={
                          structPreviewMode === 'clay'
                            ? props.structure3D.clayDataUrl
                            : props.structure3D.depthDataUrl
                        }
                        alt={structPreviewMode === 'clay' ? '3D 白模结构' : '3D 深度图'}
                      />
                      <span className="vfx-ref-thumb-tag">
                        {structPreviewMode === 'clay' ? '白模' : '深度'}
                      </span>
                    </button>

                    <div className="vfx-ref-meta">
                      <span className="vfx-ref-name">
                        3D 空间结构 + 深度锚定
                      </span>
                      <span className="vfx-ref-intent">
                        {props.structure3D.cameraSummary} · {props.structure3D.objectCount} 物件
                      </span>
                    </div>

                    <button
                      type="button"
                      className={`vfx-ref-lock-btn ${props.structure3D.strictLock ? 'is-strict' : ''}`}
                      title="切换 3D 约束强度：结构参考（允许细节写实演绎）vs 商业严保（紧锁体块轮廓）"
                      onClick={props.onToggle3DStrictLock}
                    >
                      {props.structure3D.strictLock && <Lock size={10.5} />}
                      {props.structure3D.strictLock ? '商业严保' : '结构参考'}
                    </button>

                    <button
                      type="button"
                      className="vfx-ref-del"
                      aria-label="移除 3D 空间结构参考"
                      title="移除 3D 通道 A 锚定"
                      onClick={props.onClearStructure3D}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="vfx-ref-entry-btn"
                    title="进入「3D 空间」用真实机位拍出白模结构与深度图送入 NB3"
                    onClick={props.onEnter3D}
                  >
                    <Box size={13} />
                    <span>接入 3D 空间结构</span>
                  </button>
                )}

                {props.references.map((r) => (
                  <div
                    key={r.id}
                    className={`vfx-ref-chip ${!r.egress ? 'is-local-only' : ''}`}
                    title="点击配置参考图用途（4 种意图）与云端外发权限"
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('.vfx-ref-del')) return
                      const rect = e.currentTarget.getBoundingClientRect()
                      setEngineAnchor(null)
                      setDemoMenuAnchor(null)
                      setOpenRefId(openRefId === r.id ? null : r.id)
                      setRefAnchor({ left: rect.left, top: rect.top })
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
                  className="btn is-compact"
                  title="从本地选择参考图参与真实 NB3 重绘"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={12.5} /> 本地上传
                </button>

                <button
                  type="button"
                  className="btn is-ghost is-compact"
                  title="贴入示例参考图，或在画布按 ⌘V 直接粘贴剪贴板图片"
                  onClick={props.onAddSampleRef}
                >
                  <ImagePlus size={12.5} /> 贴图 ⌘V
                </button>
              </div>

              {/* 行 3：真实 RunningHub NB3 引擎菜单 + 批量/分辨率 + 提示词与主按钮 */}
              <div className="vfx-engine-row">
                <div className="vfx-engine-group">
                  <button
                    type="button"
                    className="vfx-select-trigger"
                    data-engine-trigger="1"
                    aria-haspopup="listbox"
                    aria-expanded={Boolean(engineAnchor)}
                    title="切换 RunningHub NB3 真机模型或本地零消耗快速回放"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect()
                      setOpenRefId(null)
                      setDemoMenuAnchor(null)
                      setEngineAnchor(engineAnchor ? null : { left: r.left, top: r.top })
                    }}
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
                    <span className="vfx-select-label">
                      {isLiveMode
                        ? selectedModel?.label ?? '真机 NB3'
                        : '本地即时回放'}
                    </span>
                    <ChevronDown size={12} className="vfx-select-caret" />
                  </button>

                  <div className="vfx-seg" role="group" aria-label="生成张数">
                    <button
                      type="button"
                      className={props.batchCount === 1 ? 'is-active' : ''}
                      title="单张快速生成"
                      onClick={() => props.onChangeBatchCount(1)}
                    >
                      N=1
                    </button>
                    <button
                      type="button"
                      className={props.batchCount === 2 ? 'is-active' : ''}
                      title="双版串行生成（首张出图即可预览，支持局部拼合画笔）"
                      onClick={() => props.onChangeBatchCount(2)}
                    >
                      N=2
                    </button>
                  </div>

                  <div className="vfx-seg" role="group" aria-label="输出分辨率">
                    <button
                      type="button"
                      className={props.resolution === '1k' ? 'is-active' : ''}
                      onClick={() => props.onChangeResolution('1k')}
                    >
                      1K
                    </button>
                    <button
                      type="button"
                      className={props.resolution === '2k' ? 'is-active' : ''}
                      onClick={() => props.onChangeResolution('2k')}
                    >
                      2K
                    </button>
                  </div>
                </div>

                <div className="vfx-prompt-group">
                  <input
                    ref={promptInputRef}
                    type="text"
                    className="vfx-input"
                    value={props.prompt}
                    placeholder="描述要在核心蒙版植入的元素，如：蓝白街灯路牌与机械邦布…"
                    onChange={(e) => props.onChangePrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') props.onStartGenerate()
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary vfx-run-btn"
                    disabled={isLiveMode && !props.nb3Status.ready}
                    title={
                      isLiveMode && !props.nb3Status.ready
                        ? 'RunningHub 实机未就绪，请先切至本地即时回放或检查接口配置'
                        : '开始按双层蒙版局部重绘'
                    }
                    onClick={props.onStartGenerate}
                  >
                    <Sparkles size={13.5} />
                    <span>
                      {isLiveMode
                        ? `NB3 重绘 (${props.batchCount}张)`
                        : `生成 ${props.batchCount} 版`}
                    </span>
                  </button>
                </div>
              </div>
            </>
          )}

          {/* 3. RunningHub NB3 诚实串行流式生成中 */}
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
                      ? props.nb3Status.endpointHint || selectedModel?.endpoint || selectedModel?.label || 'RunningHub NB3'
                      : '本地零消耗回放引擎'}
                    {' · '}
                    {props.resolution.toUpperCase()}
                    {' · '}
                    外环 {props.ringWidthPx}px
                  </span>
                </div>
              </div>

              <div className="vfx-3d-group">
                {props.c1Ready && props.batchCount === 2 ? (
                  <button type="button" className="btn is-compact" onClick={props.onStopRemaining}>
                    停止剩余，先用第 1 张
                  </button>
                ) : (
                  <button type="button" className="btn is-ghost is-compact" onClick={props.onCancelGenerate}>
                    取消
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 4. 审阅挑版 + 叠看 3D 轮廓 + 局部拼合画笔 + 诚实白盒落层 */}
          {props.stage === 'review' && (
            <>
              <div className="vfx-dock-row">
                <div className="vfx-3d-group">
                  <button
                    type="button"
                    className="vfx-cand-btn"
                    aria-pressed={props.activeScheme === 'c1'}
                    onClick={() => props.onSelectScheme('c1')}
                  >
                    <span className="vfx-dot-ok" /> {c1Label}
                  </button>

                  {props.c2Ready && (
                    <>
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
                  )}
                </div>

                <div className="vfx-3d-group">
                  <button
                    type="button"
                    className={`btn is-compact ${props.show3DContour && props.structure3D ? 'is-active' : 'is-ghost'}`}
                    disabled={!props.structure3D}
                    aria-pressed={Boolean(props.show3DContour && props.structure3D)}
                    title={
                      props.structure3D
                        ? '叠加 3D 通道 A 空间轮廓线，直观核验 NB3 生成物透视与体块对齐度'
                        : '先在「3D 空间」拍出通道 A 结构参考后可叠加轮廓核验'
                    }
                    onClick={props.onToggle3DContour}
                  >
                    <Scan size={12.5} /> 叠看 3D 轮廓
                  </button>

                  <button
                    type="button"
                    className={`btn is-compact ${props.compareEnabled ? 'is-active' : 'is-ghost'}`}
                    aria-pressed={props.compareEnabled}
                    onClick={props.onToggleCompare}
                  >
                    <Columns2 size={12.5} /> 拉帘对比
                  </button>

                  {props.c2Ready && (
                    <button
                      type="button"
                      className={`btn is-compact ${props.compBrushActive ? 'is-active' : ''}`}
                      aria-pressed={props.compBrushActive}
                      title="直接在画布涂抹，将两版候选的局部细节无缝拼合"
                      onClick={props.onToggleCompBrush}
                    >
                      <Brush size={12.5} /> 局部拼合画笔
                    </button>
                  )}

                  <button type="button" className="btn is-ghost is-compact" onClick={props.onRecompose}>
                    调整重跑
                  </button>

                  <button
                    type="button"
                    className="btn btn-primary is-compact"
                    disabled={props.busyCommit}
                    onClick={props.onCommitAiLayer}
                  >
                    <Layers size={13} />
                    <span>{props.busyCommit ? '白盒拆层中…' : '确认白盒落层（主体+光影）'}</span>
                  </button>
                </div>
              </div>

              {props.compBrushActive && props.c2Ready && (
                <div className="vfx-subrow">
                  <span className="vfx-dock-hint">在画布可改区域直接涂抹，实时混合两版候选：</span>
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
                  诚实白盒落层：将自动拆分为独立「AI 主体层」与「估计地面反光与接触影」，落层后可在图层坞独立开关与调节阴影透明度
                </span>
              </div>
            </>
          )}

          {/* 5. 演练态：Cosplay 安全误杀 0 扣费局部裁片逃生 */}
          {props.stage === 'safety' && (
            <>
              <div className="vfx-safety-head">
                <span className="vfx-safety-title">
                  <AlertTriangle size={14} />
                  <span>整图触发云端内容安全误判，已自动终止并退回</span>
                </span>
                <span className="vfx-zero-pill">已确认 0 扣费</span>
              </div>
              <div className="vfx-dock-row">
                <span className="vfx-dock-hint">
                  系统已自动裁出避开人物主体的右侧空地局部块，仅提交空地裁片即可安全重试并无缝回贴。
                </span>
                <div className="vfx-3d-group">
                  <button type="button" className="btn is-compact" onClick={props.onEnter3D}>
                    <Box size={12.5} /> 改用 3D 空间直出
                  </button>
                  <button type="button" className="btn btn-primary is-compact" onClick={props.onStartGenerate}>
                    仅提交局部空地裁片重试
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 自定义暗房弹层 1：参考图 4 种意图与外发权限 */}
      {activeRef && refAnchor && (
        <div
          className="vfx-popover"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 292, refAnchor.left)),
            bottom: popoverBottom(refAnchor),
            width: 280,
          }}
        >
          <div className="vfx-popover-head">参考图意图 · {activeRef.name}</div>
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
            <span>允许随请求外发至 NB3 云端</span>
            <strong style={{ color: activeRef.egress ? 'var(--ok)' : 'var(--warning)' }}>
              {activeRef.egress ? '已允许' : '仅本地'}
            </strong>
          </button>
        </div>
      )}

      {/* 自定义暗房弹层 2：RunningHub NB3 实机模型 / 本地即时回放切换（零原生 select） */}
      {engineAnchor && (
        <div
          className="vfx-popover"
          role="listbox"
          aria-label="重绘引擎与 NB3 模型选择"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 328, engineAnchor.left)),
            bottom: popoverBottom(engineAnchor),
            width: 316,
          }}
        >
          <div className="vfx-popover-head">
            <span>RunningHub NB3 真机实跑</span>
            <span className={`vfx-popover-status ${props.nb3Status.ready ? 'is-ready' : 'is-warn'}`}>
              {props.nb3Status.loading
                ? '检测中…'
                : props.nb3Status.ready
                  ? '实机在线'
                  : '未就绪'}
            </span>
          </div>

          {props.nb3Status.models.length > 0 ? (
            props.nb3Status.models.map((m) => {
              const selected = isLiveMode && props.nb3Status.selectedModelId === m.id
              const disabled = m.available === false
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={disabled}
                  className={`vfx-popover-item ${selected ? 'is-active' : ''}`}
                  onClick={() => {
                    props.onChangeEngineMode('nb3-live')
                    props.onSelectNb3Model(m.id)
                    setEngineAnchor(null)
                  }}
                >
                  <div className="vfx-popover-item-body">
                    <div className="vfx-popover-title-row">
                      <span>{m.label}</span>
                      {typeof m.supportsNativeMask === 'boolean' && (
                        <span className={`vfx-popover-tag ${m.supportsNativeMask ? 'is-native' : ''}`}>
                          {m.supportsNativeMask ? '原生 PNG 蒙版' : '视觉引导'}
                        </span>
                      )}
                    </div>
                    {(m.note || m.description) && (
                      <div className="vfx-popover-item-sub">{m.note ?? m.description}</div>
                    )}
                  </div>
                  {selected && <Check size={13.5} />}
                </button>
              )
            })
          ) : (
            <div className="vfx-popover-empty">
              {props.nb3Status.error || '未读取到 RunningHub 模型列表，请先使用本地即时回放'}
            </div>
          )}

          {!props.nb3Status.ready && props.nb3Status.error && props.nb3Status.models.length > 0 && (
            <div className="vfx-popover-warn">{props.nb3Status.error}</div>
          )}

          <div className="vfx-popover-sep" />
          <div className="vfx-popover-head"><span>离线快速体验</span></div>
          <button
            type="button"
            role="option"
            aria-selected={!isLiveMode}
            className={`vfx-popover-item ${!isLiveMode ? 'is-active' : ''}`}
            onClick={() => {
              props.onChangeEngineMode('local-replay')
              setEngineAnchor(null)
            }}
          >
            <div className="vfx-popover-item-body">
              <div>本地即时回放（0 消耗）</div>
              <div className="vfx-popover-item-sub">无需云端额度，即刻演示双层蒙版、拼合画笔与白盒拆层</div>
            </div>
            {!isLiveMode && <Check size={13.5} />}
          </button>
        </div>
      )}

      {/* 自定义暗房弹层 3：演练菜单 */}
      {demoMenuAnchor && (
        <div
          className="vfx-popover"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 292, demoMenuAnchor.left - 180)),
            bottom: popoverBottom(demoMenuAnchor),
            width: 280,
          }}
        >
          <div className="vfx-popover-head">边界护栏与快捷演练</div>
          <button
            type="button"
            className="vfx-popover-item"
            onClick={() => {
              setDemoMenuAnchor(null)
              props.onTriggerSafetyDemo()
            }}
          >
            <div className="vfx-popover-item-body">
              <div>Cosplay 安全误杀 · 0 扣费局部裁片重试</div>
              <div className="vfx-popover-item-sub">演练审核拦截自动退费与避开人物裁片逃生</div>
            </div>
          </button>
          <button
            type="button"
            className="vfx-popover-item"
            onClick={() => {
              setDemoMenuAnchor(null)
              props.onEnter3D()
            }}
          >
            <div className="vfx-popover-item-body">
              <div>跳进 3D 空间</div>
              <div className="vfx-popover-item-sub">查看物理机位、拍通道 A 结构参考或通道 B 虚焦前景</div>
            </div>
          </button>
          <div className="vfx-popover-sep" />
          <button
            type="button"
            className="vfx-popover-item"
            onClick={() => {
              setDemoMenuAnchor(null)
              props.onResetDemo()
            }}
          >
            <span>重置原片，从 0 重跑一遍</span>
          </button>
        </div>
      )}
    </div>
  )
}
