import { useEffect, useRef, useState } from 'react'
import { Box, ChevronDown, ChevronUp, Layers, Play, Send, Sparkles, X } from 'lucide-react'
import type { VfxAgentCommand } from './vfxTypes.ts'

export type AgentMessage = {
  id: string
  role: 'ai' | 'creator'
  text: string
  actions?: { label: string; cmd: VfxAgentCommand }[]
}

export const VFX_QUICK_ACTIONS: readonly {
  label: string
  tag: string
  cmd: VfxAgentCommand
}[] = [
  {
    label: '一键带跑 0→1 完整漫展半合成（3D 通道A → NB3 蒙版重绘 → 3D 通道B 物理景深）',
    tag: '完整闭环',
    cmd: { type: 'autopilot-full' },
  },
  {
    label: '去「3D 空间」看机位与空间结构，并拍出通道 A 深度参考',
    tag: '通道 A',
    cmd: { type: 'autopilot-step-3d-a' },
  },
  {
    label: '用当前选区调用 NB3 蒙版重绘并白盒拆层',
    tag: 'NB3 白盒',
    cmd: { type: 'autopilot-step-nb3' },
  },
  {
    label: '用 3D 通道 B 落入物理虚焦前景反光锥',
    tag: '通道 B',
    cmd: { type: 'autopilot-step-3d-b' },
  },
]

export const INITIAL_VFX_AGENT_MESSAGES: AgentMessage[] = [
  {
    id: 'vfx-welcome-p0',
    role: 'ai',
    text: '你好！当前工作台打通了「真实 2D 分层编辑器 ↔ 真实 3D 空间 ↔ RunningHub NB3 实机重绘」三模块同源联动。所有生成与渲染结果都会落为可独立开关、调色与回 3D 重调的真实图层。你可以点下方任一步立即体验：',
    actions: VFX_QUICK_ACTIONS.map((a) => ({ label: a.label, cmd: a.cmd })),
  },
]

export type VfxAgentPanelProps = {
  width: number
  busy: boolean
  messages: readonly AgentMessage[]
  activeMode?: '2d' | '3d'
  nb3LiveReady?: boolean
  onCommand: (cmd: VfxAgentCommand, creatorText?: string) => void
  onClose: () => void
}

function routeNaturalLanguageCommand(text: string): VfxAgentCommand {
  if (/完整|全部|一条龙|0\s*到\s*1|0→1|全套|帮我做完/i.test(text)) {
    return { type: 'autopilot-full' }
  }
  if (/通道\s*a|结构参考|深度参考|白模|拍出通道|机位.*结构/i.test(text)) {
    return { type: 'autopilot-step-3d-a' }
  }
  if (/通道\s*b|前景|反光锥|虚焦|景深|路障|地台/i.test(text)) {
    return { type: 'autopilot-step-3d-b' }
  }
  if (/打开.*3d|去.*3d|进.*3d|3d\s*空间/i.test(text)) {
    return { type: 'open-3d' }
  }
  if (/nb3|重绘|蒙版|白盒|拆层|路牌|邦布|植入|生成/i.test(text)) {
    return { type: 'autopilot-step-nb3' }
  }
  if (/安全|误杀|护栏|0\s*扣费|裁片/i.test(text)) {
    return { type: 'trigger-safety' }
  }
  if (/导出|下载|成片/i.test(text)) {
    return { type: 'open-export' }
  }
  if (/对比|原片|拉帘/i.test(text)) {
    return { type: 'toggle-compare' }
  }
  if (/重置|清空|重来/i.test(text)) {
    return { type: 'reset-demo' }
  }
  return { type: 'autopilot-full' }
}

export function VfxAgentPanel({
  width,
  busy,
  messages,
  activeMode = '2d',
  nb3LiveReady,
  onCommand,
  onClose,
}: VfxAgentPanelProps) {
  const [draft, setDraft] = useState('')
  const [quickOpen, setQuickOpen] = useState(true)
  const feedRef = useRef<HTMLDivElement>(null)

  const displayMessages = messages.length > 0 ? messages : INITIAL_VFX_AGENT_MESSAGES

  useEffect(() => {
    const el = feedRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [displayMessages.length, busy])

  const handleSend = () => {
    const txt = draft.trim()
    if (!txt || busy) return
    setDraft('')
    const cmd = routeNaturalLanguageCommand(txt)
    onCommand(cmd, txt)
  }

  return (
    <aside className="vfx-agent-drawer" style={{ width }} aria-label="共享 AI 创作助手">
      <header className="vfx-agent-head">
        <span className="vfx-agent-title">
          <Sparkles size={14.5} className="vfx-icon-amber" />
          <span>AI 创作助手 · 三模块同源</span>
          {busy && <span className="vfx-dot-run" title="正在协同执行" />}
        </span>
        <button type="button" className="btn is-icon" aria-label="收起助手" onClick={onClose}>
          <X size={15} />
        </button>
      </header>

      {/* 三模块同源协同状态条 */}
      <div className="vfx-agent-synergy" aria-label="同源协同模块">
        <span className={`vfx-agent-synergy-chip ${activeMode === '2d' ? 'is-current' : ''}`}>
          <Layers size={11.5} /> 2D 真实图层
        </span>
        <span className="vfx-agent-synergy-link" aria-hidden="true">↔</span>
        <span className={`vfx-agent-synergy-chip ${activeMode === '3d' ? 'is-current' : ''}`}>
          <Box size={11.5} /> 3D 空间
        </span>
        <span className="vfx-agent-synergy-link" aria-hidden="true">↔</span>
        <span className={`vfx-agent-synergy-chip ${nb3LiveReady ? 'is-live' : ''}`}>
          <Sparkles size={11.5} /> NB3 实机
        </span>
      </div>

      <div className="vfx-agent-feed" ref={feedRef}>
        {/* 常驻可收折的 P0 0→1 协同指令卡 */}
        <section className="vfx-agent-quick-card" aria-label="P0 协同快捷指令">
          <button
            type="button"
            className="vfx-agent-quick-head"
            aria-expanded={quickOpen}
            onClick={() => setQuickOpen((v) => !v)}
          >
            <span>P0 漫展半合成 · 0→1 快捷指令</span>
            {quickOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>

          {quickOpen && (
            <div className="vfx-chat-actions">
              {VFX_QUICK_ACTIONS.map((a) => (
                <button
                  key={a.label}
                  type="button"
                  className="vfx-chat-action-btn"
                  disabled={busy}
                  onClick={() => onCommand(a.cmd)}
                >
                  <span className="vfx-chat-action-text">
                    <span className="vfx-chat-action-tag">{a.tag}</span>
                    <span>{a.label}</span>
                  </span>
                  <Play size={12} className="vfx-chat-action-play" />
                </button>
              ))}
            </div>
          )}
        </section>

        {displayMessages.map((m) => (
          <div key={m.id} className={`vfx-chat-bubble is-${m.role}`}>
            <div>{m.text}</div>
            {m.actions && m.actions.length > 0 && (
              <div className="vfx-chat-actions">
                {m.actions.map((a) => (
                  <button
                    key={a.label}
                    type="button"
                    className="vfx-chat-action-btn"
                    disabled={busy}
                    onClick={() => onCommand(a.cmd)}
                  >
                    <span>{a.label}</span>
                    <Play size={12} className="vfx-chat-action-play" />
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="vfx-agent-composer">
        <input
          type="text"
          className="vfx-input"
          value={draft}
          disabled={busy}
          placeholder="输入指令，如：拍出通道A、用NB3重绘、落入前景反光锥…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSend()
          }}
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !draft.trim()}
          onClick={handleSend}
          aria-label="发送指令"
        >
          <Send size={14} />
        </button>
      </div>
    </aside>
  )
}
