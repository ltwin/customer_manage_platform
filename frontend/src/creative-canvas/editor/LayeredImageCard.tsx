import { useEffect, useState } from 'react'
import { Layers, RefreshCw } from 'lucide-react'
import type { CanvasNode } from './api.ts'
import { notifyCanvasInvalidate } from './canvasEvents.ts'
import { mediaTicket } from './media.ts'

// Document summaries can predate the current wire schema. Ignore malformed
// versions without losing the thumbnail or enabling a retry for a bad target.
function previewRevision(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)) return null
  const n = BigInt(value)
  return n <= 9223372036854775807n ? n : null
}

// 分层图像文档卡片：冷画布阶段不加载编辑器引擎，直接展示预览缩略图与尺寸/层数摘要。
export function LayeredImageCard({ node }: { node: CanvasNode }) {
  const summary = (
    node.document_summary as
      | {
          image?: {
            width?: number
            height?: number
            layer_count?: number
            preview_content_revision_id?: string
            preview_revision?: string
            preview_target_revision?: string
            preview_failed?: boolean
          }
        }
      | null
      | undefined
  )?.image
  const previewRevID = summary?.preview_content_revision_id ?? null
  const target = previewRevision(summary?.preview_target_revision)
  const current = summary?.preview_revision == null ? 0n : previewRevision(summary.preview_revision)
  const pending = !!summary && !node.document_trashed && target !== null && current !== null && target > current
  const [retrying, setRetrying] = useState(false)
  useEffect(() => {
    if (!retrying) return
    if (!pending || !summary?.preview_failed) { setRetrying(false); return }
    const timer = window.setTimeout(() => setRetrying(false), 5200)
    return () => window.clearTimeout(timer)
  }, [pending, retrying, summary?.preview_failed])
  const [previewURL, setPreviewURL] = useState<string | null>(null)
  useEffect(() => {
    if (!previewRevID) {
      setPreviewURL(null)
      return
    }
    let live = true
    void mediaTicket(previewRevID, 'display', 'display')
      .catch(() => mediaTicket(previewRevID, 'original', 'display'))
      .then((t) => {
        if (live) setPreviewURL(t.url)
      })
      .catch(() => {
        // Retain the previous thumbnail if the new ticket is unavailable.
      })
    return () => {
      live = false
    }
  }, [previewRevID])
  if (node.status.content_state === 'unavailable')
    return <p>当前无法显示此图像文档</p>
  const metaText =
    typeof summary?.width === 'number' && typeof summary?.height === 'number'
      ? `${summary.width} × ${summary.height} · ${summary.layer_count ?? 0} 层`
      : '正在创建图像文档…'
  return (
    <div className="cc-layered-image-card" role="group" aria-label="图像文档">
      {pending && (summary.preview_failed ?
        <button type="button" className="cc-preview-wait nodrag nopan" title="预览未能更新，点击重试"
          disabled={retrying || !node.data.document_id} onDoubleClick={e => e.stopPropagation()}
          onClick={e => {
            e.stopPropagation()
            if (!node.data.document_id || !summary.preview_target_revision) return
            setRetrying(true)
            notifyCanvasInvalidate({ retryPreview: {
              documentID: node.data.document_id, revision: summary.preview_target_revision,
            } })
          }}>
          <RefreshCw size={12}/>{retrying ? '正在重试…' : '重试更新预览'}
        </button> :
        <small className="cc-preview-wait" role="status">预览更新中</small>)}
      {previewURL ? (
        <>
          <img src={previewURL} alt={node.metadata.title || '图像文档预览'} draggable={false} />
          <span className="cc-layered-image-meta">{metaText}</span>
        </>
      ) : (
        <>
          <Layers size={36} />
          <span>{metaText}</span>
          {node.document_trashed && <small>图像文档在回收站</small>}
          <small className="cc-empty-hint">双击打开编辑</small>
        </>
      )}
    </div>
  )
}
