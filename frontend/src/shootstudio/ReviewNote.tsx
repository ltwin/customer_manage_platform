import { useEffect, useState } from 'react'
import type { AgentBlock } from '../creative-canvas/editor/agentBlocks.ts'
import { completed, result } from '../shootroom/takes.ts'
import { roomRecord } from '../shootroom/records.ts'

type Report = {
  study: string
  items?: { status: 'keep' | 'revise' | 'uncertain'; evidence: string; action: string }[]
  observations?: string[]
}
export function ReviewNote({
  study,
  mode,
  blocks,
  running,
  labels,
  warnings,
}: {
  study: string
  mode?: string
  blocks: AgentBlock[]
  running?: boolean
  labels: string[]
  warnings: string[][]
}) {
  const [record, set] = useState<Report>()
  const [error, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const reports = completed(blocks, ['observe_frames', 'review_frames'])
  const signature = reports.map((b) => b.id).join('/')
  useEffect(() => {
    let live = true
    fail(false)
    void Promise.all(reports.map(async (b) => result(await roomRecord(b)) as Report))
      .then((rows) => {
        if (live) set(rows.reduce<Report>((r, v) => (v.study === study ? { ...r, ...v } : r), { study }))
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
    // Immutable successful tool receipts are keyed by their durable block ids.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [study, signature, attempt])
  const warned = warnings.some((row) => row?.length)
  if (error)
    return (
      <button type="button" onClick={() => retry((n) => n + 1)}>
        重新读取审片意见
      </button>
    )
  const report = record?.study === study ? record : undefined
  const ready = report?.items?.length === labels.length
  const state = ready
    ? '独立审片意见'
    : mode === 'skipped'
      ? '本次跳过审片'
      : running && mode === 'visual-review'
        ? report?.observations
          ? '正在对照分镜方向…'
          : '正在独立读图…'
        : mode === 'unavailable'
          ? '审片图不可用 · 可自行查看白模'
          : '评审未完成 · 可自行选择'
  if (!report?.observations && !ready && !warned)
    return (
      <small className="sd-review" role="status">
        {state}
      </small>
    )
  return (
    <details className="sd-review">
      <summary>
        {state}
        {warned && <span>　需核对动作</span>}
      </summary>
      {labels.map((label, i) => {
        const item = report?.items?.[i]
        return (
          <section key={i}>
            <strong>{label}</strong>
            {item && (
              <small>{{ keep: '画面可保留', revise: '建议调整', uncertain: '待核对' }[item.status]}</small>
            )}
            {!!warnings[i]?.length && (
              <p className="sd-caution">
                结构提醒　
                {warnings[i]
                  .map((s) =>
                    s
                      .replace(/^.*? · /, '')
                      .replaceAll('leftHand', '左手')
                      .replaceAll('rightHand', '右手'),
                  )
                  .join('。')}
              </p>
            )}
            {report?.observations?.[i] && <p>初看　{report.observations[i]}</p>}
            {item && (
              <>
                <p>{item.evidence}</p>
                <p>{item.action}</p>
              </>
            )}
          </section>
        )
      })}
      <small>按试摆时的机位和素体评估，未包含后续手调。</small>
    </details>
  )
}
