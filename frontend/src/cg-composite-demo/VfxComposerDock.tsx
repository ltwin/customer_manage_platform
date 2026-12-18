import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Box,
  Brush,
  Check,
  ChevronDown,
  Columns2,
  FlaskConical,
  ImagePlus,
  Lasso,
  Shield,
  Sparkles,
  X,
} from 'lucide-react'
import { INTENT_OPTIONS, type VfxReferenceItem, type VfxStage } from './vfxTypes.ts'

type Props = {
  stage: VfxStage
  collapsed: boolean
  hasSelection: boolean
  hasAiLayer: boolean
  has3DLayer: boolean
  busyCommit: boolean
  references: readonly VfxReferenceItem[]
  prompt: string
  protectSpear: boolean
  queueProgress: number
  c1Ready: boolean
  c2Ready: boolean
  activeScheme: 'c1' | 'c2' | 'blend'
  compBrushActive: boolean
  compBrushTarget: 'c1' | 'c2'
  compareEnabled: boolean
  onToggleCollapse: () => void
  onQuickSelectRight: () => void
  onAutopilot: () => void
  onChangePrompt: (v: string) => void
  onToggleProtectSpear: () => void
  onAddSampleRef: () => void
  onRemoveRef: (id: string) => void
  onUpdateRef: (id: string, patch: Partial<VfxReferenceItem>) => void
  onStartGenerate: () => void
  onStopRemaining: () => void
  onCancelGenerate: () => void
  onSelectScheme: (s: 'c1' | 'c2' | 'blend') => void
  onToggleCompBrush: () => void
  onChangeCompBrushTarget: (t: 'c1' | 'c2') => void
  onToggleCompare: () => void
  onRecompose: () => void
  onCommitAiLayer: () => void
  onEnter3D: () => void
  onOpenExport: () => void
  onTriggerSafetyDemo: () => void
  onResetDemo: () => void
}

export function VfxComposerDock(props: Props) {
  const [openRefId, setOpenRefId] = useState<string | null>(null)
  const [refAnchor, setRefAnchor] = useState<{ left: number; top: number } | null>(null)
  const [demoMenuAnchor, setDemoMenuAnchor] = useState<{ left: number; top: number } | null>(null)
  const dockRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const close = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.vfx-popover') || target?.closest('.vfx-ref-chip') || target?.closest('[data-demo-trigger]')) {
        return
      }
      setOpenRefId(null)
      setDemoMenuAnchor(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [])

  // ⌘V 粘贴参考图（仅当浮条展开且在 compose 阶段）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (props.collapsed || props.stage !== 'compose') return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyV') {
        e.preventDefault()
        props.onAddSampleRef()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props.collapsed, props.stage, props.onAddSampleRef])

  if (props.collapsed) {
    return (
      <div className="vfx-dock-anchor">
        <button type="button" className="vfx-dock-pill" onClick={props.onToggleCollapse}>
          <Sparkles size={14} />
          <span>展开 AI 合成面板</span>
        </button>
      </div>
    )
  }

  const activeRef = openRefId ? props.references.find((r) => r.id === openRefId) : null

  return (
    <div className="vfx-dock-anchor" ref={dockRef}>
      <div className="vfx-dock-card" role="region" aria-label="AI 局部合成浮条">
        {props.stage === 'generating' && (
          <div className="vfx-dock-progress" style={{ width: `${props.queueProgress}%` }} />
        )}

        <div className="vfx-dock-body">
          {/* 1. 空闲态：引导第一步或收尾下一步 */}
          {props.stage === 'idle' && (
            <div className="vfx-dock-row">
              <div className="vfx-dock-hint">
                {props.hasAiLayer ? (
                  <>
                    <span className="vfx-dot-ok" />
                    <span>
                      <strong>已落入真实图层！</strong>
                      {props.has3DLayer
                        ? '可继续用左侧工具/调整层精修，或右上角导出'
                        : '可去顶栏「3D 道具」加虚焦前景，或用右侧图层坞调色/加蒙版'}
                    </span>
                  </>
                ) : (
                  <>
                    <Lasso size={15} />
                    <span>
                      <strong>第 1 步</strong>：用左侧套索(L)/选框(M)圈选位置，或一键选中右侧空地
                    </span>
                  </>
                )}
              </div>

              <div className="vfx-3d-group">
                <button
                  type="button"
                  className="btn is-ghost is-compact"
                  data-demo-trigger="1"
                  title="边界护栏演示剧本与重置"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect()
                    setDemoMenuAnchor(demoMenuAnchor ? null : { left: r.left, top: r.top })
                  }}
                >
                  <FlaskConical size={13} /> 剧本 <ChevronDown size={12} />
                </button>
                {!props.hasAiLayer ? (
                  <>
                    <button type="button" className="btn is-compact" onClick={props.onAutopilot}>
                      <Sparkles size={13} /> AI 帮我自动做
                    </button>
                    <button type="button" className="btn btn-primary is-compact" onClick={props.onQuickSelectRight}>
                      一键选中右侧空地
                    </button>
                  </>
                ) : (
                  <>
                    {!props.has3DLayer && (
                      <button type="button" className="btn is-compact" onClick={props.onEnter3D}>
                        <Box size={13} /> 加 3D 前景道具
                      </button>
                    )}
                    <button type="button" className="btn is-compact" onClick={props.onQuickSelectRight}>
                      继续局部添加
                    </button>
                    <button type="button" className="btn btn-primary is-compact" onClick={props.onOpenExport}>
                      导出成片
                    </button>
                  </>
                )}
                <button type="button" className="btn is-icon" title="收起浮条，专注手绘" onClick={props.onToggleCollapse}>
                  <ChevronDown size={14} />
                </button>
              </div>
            </div>
          )}

          {/* 2. 选区已就绪 → 参考托盘 + 保护前景长枪 + 一键生成 2 版 */}
          {props.stage === 'compose' && (
            <>
              <div className="vfx-dock-row">
                <div className="vfx-ref-strip">
                  {props.references.map((r) => (
                    <div
                      key={r.id}
                      className="vfx-ref-chip"
                      title="点击调整参考图用法与外发权限"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('.vfx-ref-del')) return
                        const rect = e.currentTarget.getBoundingClientRect()
                        setOpenRefId(openRefId === r.id ? null : r.id)
                        setRefAnchor({ left: rect.left, top: rect.top })
                      }}
                    >
                      <img src={r.thumb} alt={r.name} />
                      <div className="vfx-ref-meta">
                        <span className="vfx-ref-name">{r.name}</span>
                        <span className="vfx-ref-intent">{r.intent}</span>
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
                    title="点此贴入示例参考图，也可直接按 ⌘V"
                    onClick={props.onAddSampleRef}
                  >
                    <ImagePlus size={13} /> 贴图参考
                  </button>
                </div>

                <div className="vfx-3d-group">
                  <button
                    type="button"
                    className={`btn is-compact ${props.protectSpear ? 'is-active' : 'is-ghost'}`}
                    aria-pressed={props.protectSpear}
                    title="前景遮挡切边（Holdout）：确保生成物严格落在长枪与人物五官之后"
                    onClick={props.onToggleProtectSpear}
                  >
                    <Shield size={13} /> {props.protectSpear ? '已保护前景长枪与面部' : '未开启前景保护'}
                  </button>
                  <button type="button" className="btn is-icon" title="收起浮条" onClick={props.onToggleCollapse}>
                    <ChevronDown size={14} />
                  </button>
                </div>
              </div>

              <div className="vfx-dock-row-nowrap">
                <input
                  type="text"
                  className="vfx-input"
                  value={props.prompt}
                  placeholder="用白话描述想在当前选区中加入什么…"
                  onChange={(e) => props.onChangePrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') props.onStartGenerate()
                  }}
                />
                <button type="button" className="btn btn-primary" onClick={props.onStartGenerate}>
                  <Sparkles size={14} /> 生成 2 版
                </button>
              </div>
            </>
          )}

          {/* 3. RunningHub 诚实串行流式生成中 */}
          {props.stage === 'generating' && (
            <div className="vfx-dock-row">
              <div className="vfx-dock-hint">
                <span className="vfx-dot-run" />
                <span>
                  {props.c1Ready
                    ? '第 1 版已直接贴合显示在画布上 · 第 2 版正在串行排队生成…'
                    : '正在生成第 1 / 2 版（仅改写选区，人物与前景长枪像素零改动）…'}
                </span>
              </div>
              <div className="vfx-3d-group">
                {props.c1Ready ? (
                  <button type="button" className="btn is-compact" onClick={props.onStopRemaining}>
                    停止剩余，先用第 1 版
                  </button>
                ) : (
                  <button type="button" className="btn is-ghost is-compact" onClick={props.onCancelGenerate}>
                    取消
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 4. 原位挑版 + 真局部拼合画笔 + 落入真实图层 */}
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
                    <span className="vfx-dot-ok" /> 方案 1 · 街灯与邦布
                  </button>
                  {props.c2Ready && (
                    <>
                      <button
                        type="button"
                        className="vfx-cand-btn"
                        aria-pressed={props.activeScheme === 'c2'}
                        onClick={() => props.onSelectScheme('c2')}
                      >
                        <span className="vfx-dot-ok" /> 方案 2 · 能量信标
                      </button>
                      <button
                        type="button"
                        className="vfx-cand-btn"
                        aria-pressed={props.activeScheme === 'blend'}
                        onClick={() => props.onSelectScheme('blend')}
                      >
                        局部拼合结果
                      </button>
                    </>
                  )}
                </div>

                <div className="vfx-3d-group">
                  <button
                    type="button"
                    className={`btn is-compact ${props.compareEnabled ? 'is-active' : 'is-ghost'}`}
                    onClick={props.onToggleCompare}
                  >
                    <Columns2 size={13} /> 拉帘对比
                  </button>
                  {props.c2Ready && (
                    <button
                      type="button"
                      className={`btn is-compact ${props.compBrushActive ? 'is-active' : ''}`}
                      onClick={props.onToggleCompBrush}
                      title="直接在照片右侧涂抹，把两版方案的优点无缝拼在一起"
                    >
                      <Brush size={13} /> 局部拼合画笔
                    </button>
                  )}
                  <button type="button" className="btn is-ghost is-compact" onClick={props.onRecompose}>
                    重写提示词
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary is-compact"
                    disabled={props.busyCommit}
                    onClick={props.onCommitAiLayer}
                  >
                    <Check size={14} /> {props.busyCommit ? '写入图层中…' : '确认放入图层'}
                  </button>
                </div>
              </div>

              {props.compBrushActive && (
                <div className="vfx-dock-row" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                  <span className="vfx-dock-hint">直接在画布右侧涂抹，实时把选中方案融入当前预览：</span>
                  <div className="vfx-seg">
                    <button
                      type="button"
                      className={props.compBrushTarget === 'c1' ? 'is-active' : ''}
                      onClick={() => props.onChangeCompBrushTarget('c1')}
                    >
                      刷入方案 1（街灯/邦布）
                    </button>
                    <button
                      type="button"
                      className={props.compBrushTarget === 'c2' ? 'is-active' : ''}
                      onClick={() => props.onChangeCompBrushTarget('c2')}
                    >
                      刷入方案 2（能量信标）
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* 5. 演示剧本：Cosplay 安全审核误杀零扣费局部逃生 */}
          {props.stage === 'safety' && (
            <>
              <div className="vfx-safety-head">
                <span className="vfx-safety-title">
                  <AlertTriangle size={15} />
                  <span>整图触发云端内容安全误判，已自动终止并退回</span>
                </span>
                <span className="vfx-zero-pill">已确认 0 扣费</span>
              </div>
              <div className="vfx-dock-row">
                <span className="vfx-dock-hint">
                  已为你自动锁定避开人物的右侧空地裁片，仅提交局部空地重试即可无缝回贴。
                </span>
                <div className="vfx-3d-group">
                  <button type="button" className="btn is-compact" onClick={props.onEnter3D}>
                    改用本地 3D 道具
                  </button>
                  <button type="button" className="btn btn-primary is-compact" onClick={props.onStartGenerate}>
                    仅提交右侧空地裁片重试
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 参考图意图设置弹层 */}
      {activeRef && refAnchor && (
        <div
          className="vfx-popover"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 280, refAnchor.left)),
            top: Math.max(12, refAnchor.top - 235),
            width: 272,
          }}
        >
          <div className="vfx-popover-head">参考图用法 · {activeRef.name}</div>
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
              <div>
                <div>{opt.value}</div>
                <div style={{ fontSize: 11, color: 'var(--fg-3)' }}>{opt.desc}</div>
              </div>
              {activeRef.intent === opt.value && <Check size={14} />}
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
            <span>允许外发云端生成</span>
            <strong style={{ color: activeRef.egress ? 'var(--ok)' : 'var(--warning)' }}>
              {activeRef.egress ? '已允许' : '仅本地'}
            </strong>
          </button>
        </div>
      )}

      {/* 演示剧本菜单（安静收在入口里，不干扰日常主界） */}
      {demoMenuAnchor && (
        <div
          className="vfx-popover"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 280, demoMenuAnchor.left - 80)),
            top: Math.max(12, demoMenuAnchor.top - 165),
            width: 270,
          }}
        >
          <div className="vfx-popover-head">边界护栏演示剧本</div>
          <button
            type="button"
            className="vfx-popover-item"
            onClick={() => {
              setDemoMenuAnchor(null)
              props.onTriggerSafetyDemo()
            }}
          >
            <span>Cosplay 审核误杀 · 0 扣费局部重试</span>
          </button>
          <button
            type="button"
            className="vfx-popover-item"
            onClick={() => {
              setDemoMenuAnchor(null)
              props.onEnter3D()
            }}
          >
            <span>直接体验真 3D 道具与浅景深落层</span>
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
            <span>重置到干净原片重新跑一遍</span>
          </button>
        </div>
      )}
    </div>
  )
}
