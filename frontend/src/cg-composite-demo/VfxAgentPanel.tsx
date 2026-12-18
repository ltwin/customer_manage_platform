import { useState } from 'react'
import { Play, Send, Sparkles, X } from 'lucide-react'
import type { VfxAgentCommand } from './vfxTypes.ts'

export type AgentMessage = {
  id: string
  role: 'ai' | 'creator'
  text: string
  actions?: { label: string; cmd: VfxAgentCommand }[]
}

type Props = {
  width: number
  busy: boolean
  messages: readonly AgentMessage[]
  onCommand: (cmd: VfxAgentCommand, userText?: string) => void
  onClose: () => void
}

export function VfxAgentPanel({ width, busy, messages, onCommand, onClose }: Props) {
  const [draft, setDraft] = useState('')

  const handleSend = () => {
    const txt = draft.trim()
    if (!txt || busy) return
    setDraft('')
    if (/3d|前景|反光锥|景深|路障|地台/i.test(txt)) {
      onCommand({ type: 'place-3d-cone' }, txt)
    } else if (/导出|下载/i.test(txt)) {
      onCommand({ type: 'open-export' }, txt)
    } else if (/对比|原片/i.test(txt)) {
      onCommand({ type: 'toggle-compare' }, txt)
    } else if (/重置|清空/i.test(txt)) {
      onCommand({ type: 'reset-demo' }, txt)
    } else {
      onCommand({ type: 'autopilot-right' }, txt)
    }
  }

  return (
    <aside className="vfx-agent-drawer" style={{ width }} aria-label="共享 AI 创作助手">
      <header className="vfx-agent-head">
        <span className="vfx-agent-title">
          <Sparkles size={15} />
          <span>AI 创作助手 · 与编辑器同源</span>
        </span>
        <button type="button" className="btn is-icon" aria-label="收起助手" onClick={onClose}>
          <X size={15} />
        </button>
      </header>

      <div className="vfx-agent-feed">
        {messages.map((m) => (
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
                    <Play size={12} />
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
          placeholder="用白话说出你想加的道具、前景或调整…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSend()
          }}
        />
        <button type="button" className="btn btn-primary" disabled={busy || !draft.trim()} onClick={handleSend} aria-label="发送">
          <Send size={14} />
        </button>
      </div>
    </aside>
  )
}
