import { useState, type ReactNode } from 'react'
import { MessageSquareText, ChevronDown } from 'lucide-react'

export function ShotConversation({
  children,
  ask,
  canAsk,
}: {
  children: ReactNode
  ask: () => void
  canAsk: boolean
}) {
  const [show, expand] = useState(false)
  return (
    <div className={'ex-row v10-actions ss-frame-talk' + (show ? ' ss-show' : '')}>
      <button type="button" className="ss-more" aria-expanded={show} onClick={() => expand(!show)}>
        更多操作
        <ChevronDown size={14} />
      </button>
      <button type="button" disabled={!canAsk} className="ss-chat ex-primary" onClick={ask}>
        <MessageSquareText size={15} />
        带到对话
      </button>
      {children}
    </div>
  )
}
