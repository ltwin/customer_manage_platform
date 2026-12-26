import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { shownRun, useAgentRuns } from './agentRuns.ts'
import { finishedDetail } from './agentScene.ts'
import { suggestedText, withReply, type ReplyProps } from './replyTarget.ts'

// Resolve only the last published reply set on the current turn. A stale
// detail response must never repopulate the next conversation's composer.
export function ReplyBar({ run, conversation, draft, fill, target, clear }: ReplyProps) {
  const block = useAgentRuns((state) => {
    const view = shownRun(state, run)
    if (!view || view.run.state !== 'succeeded' || view.outdated || view.run.conversation_id !== conversation)
      return
    return view.blocks.findLast(
      (b) => b.type === 'tool' && b.state === 'succeeded' && b.payload.tool_key === 'push_suggestions',
    )
  })
  const [reply, show] = useState<{ id: string; items: string[] }>()
  useEffect(() => {
    if (!block) return
    let active = true
    void finishedDetail(block)
      .then((d) => {
        if (active) show({ id: block.id, items: suggestedText(JSON.parse(d.result ?? '{}')) })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [block])
  const items = block && reply?.id === block.id && !target ? reply.items : []
  if (!items.length && !target) return null
  return (
    <div className="cc-suggested">
      {target && (
        <div className="cc-subject" title={target.context}>
          <span>{target.title}</span>
          <button type="button" onClick={clear} aria-label="移除本次讨论对象">
            <X size={13} />
          </button>
        </div>
      )}
      {items.length > 0 && (
        <div aria-label="助手建议回复" role="group">
          {items.map((item) => (
            <button
              type="button"
              key={item}
              title="带入输入框，可继续改写"
              onClick={() => fill(withReply(draft, item))}
            >
              {item}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
