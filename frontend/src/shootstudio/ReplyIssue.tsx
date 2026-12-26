import { generationDemo, version as studioVersion } from '../shootbinding/version.ts'
import { RoomContext } from '../shootroom/host.ts'
import { useContext, useEffect, useState } from 'react'
import { read } from '../creative-canvas/editor/api.ts'
import { runFailure } from '../creative-canvas/editor/agentState.ts'

type ReplyHint = { code: string; reported_by?: string; preferred?: string }

// Keep the provider that refused a historical request distinct from the
// current preferred provider. Reading this notice never submits a new turn.
export function ReplyIssue({
  canvas,
  run,
  code,
  latest,
}: {
  canvas: string
  run: string
  code?: string
  latest?: boolean
}) {
  const room = useContext(RoomContext)
  const [hint, setHint] = useState<ReplyHint & { query: string }>()
  const query = new URLSearchParams({ canvas, run }).toString()
  useEffect(() => {
    if (code === 'creative_model_empty_result' && !generationDemo) return
    const controller = new AbortController()
    void read<ReplyHint>('/' + studioVersion + '/reply-issue?' + query, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setHint({ ...result, query })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [query, code])
  const limited = hint?.query === query && hint.code === 'reasoning_length_limit'
  if (
    code === 'creative_model_empty_result' ||
    (hint?.query === query && hint.code === 'incomplete_tool_call')
  )
    return (
      <>
        {limited
          ? '推理用完了本轮输出额度，未收到答复。已完成的操作仍保留。可降低思考强度，先做一小步。'
          : code === 'creative_model_empty_result'
            ? '这轮没有收到完整回复，已保存的内容仍在画布。'
            : '助手返回的操作参数不完整，这一步没有执行。'}
        {latest && (
          <button
            className="sg-resume"
            type="button"
            onClick={() => {
              const session = room.current
              if (session?.host.canvas.id !== canvas || session.host.agentState) return
              session.follow(
                limited
                  ? '只接着做上次未完成的第一步。优先沿用已有测量和画面，核对修订后直接执行，给我看一版就停下。保留已完成的部分，不重复建卡、搭景或发起生成。'
                  : '继续上次未完成的委托。先读画布，核对已保存的成果，只接着做尚未完成的部分。复杂操作分步进行。不要重复建卡、另建同一场景或直接出图。',
                'cosplay-shoot-planning',
                false,
              )
            }}
          >
            接着做
          </button>
        )}
      </>
    )
  if (hint?.query !== query || hint.code !== 'creative_model_balance_exhausted') {
    return <>{runFailure(code ?? 'creative_model_providers_exhausted')}</>
  }
  const changed = hint.reported_by && hint.preferred && hint.reported_by !== hint.preferred
  return (
    <>
      {hint.reported_by || '上游模型服务'} 在这次请求中返回 402，提示额度不足。
      {changed ? `新请求优先使用 ${hint.preferred}。` : '可在输入框下方换用其他模型。'}
    </>
  )
}
