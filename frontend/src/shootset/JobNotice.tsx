import { useState } from 'react'
import { RotateCw, Images, CircleAlert } from 'lucide-react'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { useThumbnails } from '../creative-canvas/editor/MediaView.tsx'
import { priceText, type Quote } from '../shootgeneration/parameters.ts'
import type { Job } from './group.ts'
import { recovery, phase, problem } from './jobState.ts'

export function JobNotice({
  job,
  nodes,
  disabled,
  again,
  price,
  readBack,
  batches,
  attach,
  error,
}: {
  job: Job
  nodes?: CanvasNode[]
  disabled?: boolean
  again: () => void
  price?: Quote
  readBack: () => void
  batches: CanvasNode[]
  attach: (node: CanvasNode) => void
  error?: string
}) {
  const [open, show] = useState(false)
  const [selected, select] = useState<string>()
  const batch = batches.find((n) => n.status.latest_execution_id === selected)
  const state = phase(job)
  const view = recovery(job, nodes)
  const rebuild = view.action === 'rebuild'
  const reason = view.busy || rebuild ? '' : problem(job)
  const cost = price ?? job.quote
  const amount = cost ? priceText(cost) : job.estimate == null ? '按次计费' : '$' + job.estimate / 1e6
  const canAttach = !view.busy && job.done && state !== 'ready' && batches.length > 0
  const thumbs = useThumbnails(open && canAttach ? batches.map((n) => n.content) : [])
  return (
    <div className="rs-job" data-alert={!!job.done && !view.busy}>
      <div>
        <span role="status">
          {job.done && !view.busy && <CircleAlert size={14} />}
          {view.title}
        </span>
        {view.action ? (
          <button
            disabled={disabled}
            onClick={again}
            aria-label={(rebuild ? '重建并生成第 ' : '重试第 ') + job.label + ' 镜，' + amount}
          >
            <RotateCw size={13} />
            {rebuild ? '重建并生成' : '重试'} · {amount}
          </button>
        ) : (
          (state === 'partial' || state === 'unknown' || (!job.done && !!job.error)) && (
            <button disabled={disabled} onClick={readBack}>
              {state === 'partial' ? '重新取图' : '查询原任务'}
            </button>
          )
        )}
      </div>
      {reason && <small>{reason}</small>}
      {canAttach && (
        <button disabled={disabled} aria-expanded={open} onClick={() => show(!open)}>
          <Images size={14} />
          从画布补入已有初稿
        </button>
      )}
      {open && canAttach && (
        <div>
          <div className="rs-batches">
            {batches.map((n) => (
              <button
                key={n.id}
                aria-pressed={n === batch}
                disabled={disabled}
                onClick={() => select(n.status.latest_execution_id ?? undefined)}
              >
                {n.content && thumbs[n.content.id] && <img src={thumbs[n.content.id]} alt="" />}
                <span>
                  {n.metadata.title || 'MJ 初稿'}
                  <small>{String(n.prompt?.parameters.aspect_ratio ?? '')} · 查看这批</small>
                </span>
              </button>
            ))}
          </div>
          {batch && (
            <div className="rs-attach">
              {batch.content && thumbs[batch.content.id] && (
                <img alt="画布主图" src={thumbs[batch.content.id]} />
              )}
              <button className="rs-primary" disabled={disabled} onClick={() => attach(batch)}>
                补入这批候选
              </button>
              <small>加入第 {job.label} 镜，不再生图</small>
            </div>
          )}
        </div>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
