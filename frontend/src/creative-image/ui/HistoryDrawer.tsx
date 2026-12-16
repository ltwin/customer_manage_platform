import { useEffect, useState } from 'react'
import { RotateCcw, X } from 'lucide-react'
import { readImageRevisions, type RevisionItem } from '../api.ts'
import type { HistoryBlock } from '../state/undo.ts'
import { groupImageRevisions } from '../state/history.ts'

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

const ACTOR_LABELS: Record<string, string> = {
  photographer: '你',
  agent: '助手',
  system: '系统',
}

export function HistoryDrawer({
  kept = [],
  onOpenRun,
  documentID,
  currentRevision,
  previewRevision,
  loadingRevision,
  restoring,
  error: externalError,
  width,
  onPreviewRevision,
  onRestoreRevision,
  onClose,
}: {
  kept?: readonly HistoryBlock[]
  onOpenRun?: (runID: string) => void
  documentID: string
  currentRevision: string
  previewRevision: string | null
  loadingRevision: string | null
  restoring: boolean
  error: string | null
  width: number
  onPreviewRevision: (revision: string) => void
  onRestoreRevision: (revision: string) => void
  onClose: () => void
}) {
  const [items, setItems] = useState<RevisionItem[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    readImageRevisions(documentID, null, controller.signal)
      .then((page) => {
        setItems(page.items)
        setCursor(page.next_cursor)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : '历史版本加载失败')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [documentID, currentRevision])

  const loadMore = () => {
    if (!cursor || loading) return
    setLoading(true)
    readImageRevisions(documentID, cursor)
      .then((page) => {
        setItems((old) => [...old, ...page.items])
        setCursor(page.next_cursor)
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : '加载失败'))
      .finally(() => setLoading(false))
  }

  const groups = groupImageRevisions(items)

  return (
    <aside
      className="cc-image-drawer"
      style={{ width }}
      aria-label="历史版本"
    >
      <header className="cc-image-drawer-head">
        <h3>历史版本</h3>
        <button type="button" className="btn is-icon" aria-label="关闭历史版本" onClick={onClose}>
          <X size={15} />
        </button>
      </header>

      {error && (
        <p className="cc-image-alert is-danger" role="alert">
          {error}
        </p>
      )}
      {externalError && (
        <p className="cc-image-alert is-danger" role="alert">
          {externalError}
        </p>
      )}

      <ol className="cc-image-history-list">
        {!!kept.length && (
          <li>
            <details>
              <summary className="cc-image-hint">本次已保留现状（{kept.length}）</summary>
              {kept.map(item => (
                <div key={item.id} className="cc-image-history-item">
                  <div className="cc-image-history-main">
                    <strong>{item.direction === 'undo' ? '未撤销' : '未重做'}「{item.label}」</strong>
                    <span className="cc-image-hint">{item.reason}</span>
                  </div>
                </div>
              ))}
            </details>
          </li>
        )}
        {groups.map((g) => {
          const isCurrent = g.latest === currentRevision
          const isPreview = g.latest === previewRevision
          return (
            <li key={g.latest}>
              <div className={`cc-image-history-item ${isPreview ? 'is-active' : ''}`}>
                <button
                  type="button"
                  className="cc-image-history-main"
                  aria-current={isPreview || undefined}
                  aria-busy={loadingRevision === g.latest || undefined}
                  onClick={() => onPreviewRevision(g.latest)}
                >
                  <strong>
                    {g.label}
                    {isCurrent && <span className="cc-image-pill-muted">当前</span>}
                  </strong>
                  <span className="cc-image-hint">
                    第 {g.revisions.at(-1)}
                    {g.revisions.length > 1 ? `–${g.latest}` : ''} 版 ·{' '}
                    {ACTOR_LABELS[g.actor] ?? g.actor} · {formatTime(g.to)}
                    {g.layerCount > 0 ? ` · ${g.layerCount} 层` : ''}
                  </span>
                </button>
                {onOpenRun && g.runID && (
                  <button type="button" className="btn is-compact" onClick={() => onOpenRun(g.runID!)}>本轮改动</button>
                )}
                {!isCurrent && (
                  <button
                    type="button"
                    className="btn is-compact"
                    disabled={restoring}
                    title={`恢复到第 ${g.latest} 版`}
                    onClick={() => onRestoreRevision(g.latest)}
                  >
                    <RotateCcw size={12} /> 恢复
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ol>

      {cursor && (
        <div className="cc-image-drawer-foot">
          <button type="button" className="btn" disabled={loading} onClick={loadMore}>
            {loading ? '正在加载…' : '加载更早的版本'}
          </button>
        </div>
      )}
    </aside>
  )
}
