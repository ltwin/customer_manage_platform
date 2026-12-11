import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen, Image as ImageIcon, Layers, Upload, X } from 'lucide-react'
import type { CanvasNode } from '../../creative-canvas/editor/api.ts'
import * as api from '../../creative-canvas/editor/api.ts'
import { droppedImage, placementPreview, type PlacementPreview } from '../state/placement.ts'
import { MediaFigure } from '../../creative-canvas/editor/MediaView.tsx'
import { readPlacementOriginal } from './usePlacementMedia.ts'

type PlaceTab = 'local' | 'library' | 'canvas'

export function PlaceImageDialog({
  canvasNodes,
  busy,
  onPlaceBlob,
  onPlacePreview,
  onClose,
}: {
  canvasNodes: readonly CanvasNode[]
  busy: boolean
  onPlaceBlob: (blob: Blob, title: string, revision?: string) => Promise<void>
  onPlacePreview: (source: PlacementPreview, title: string) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<PlaceTab>('local')
  const [assets, setAssets] = useState<api.Asset[]>([])
  const [loadingAssets, setLoadingAssets] = useState(false)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [fetching, setFetching] = useState(false)

  const reading = useRef<AbortController | null>(null)
  useEffect(() => () => reading.current?.abort(), [])

  const readyCanvasImages = useMemo(
    () =>
      canvasNodes.filter(
        (n) =>
          n.metadata.type_key === 'core.image' &&
          n.content &&
          n.status.content_state !== 'unavailable',
      ),
    [canvasNodes],
  )

  useEffect(() => {
    if (tab !== 'library') return
    const controller = new AbortController()
    setLoadingAssets(true)
    const params = new URLSearchParams({ kind: 'image', limit: '40' })
    if (query.trim()) params.set('q', query.trim())
    api
      .read<api.AssetPage>(`/assets?${params}`, controller.signal)
      .then((page) => {
        setAssets(page.items.filter((a) => !a.deleted_at && !a.unavailable))
        setError(null)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : '资产库读取失败')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingAssets(false)
      })
    return () => controller.abort()
  }, [tab, query])

  const placeFromRevision = async (contentRevisionID: string, title: string, content?: api.Content) => {
    setError(null)
    if (reading.current) return
    const controller = new AbortController()
    try {
      const preview = placementPreview(contentRevisionID, content)
      if (preview) {
        onPlacePreview(preview, title)
        return
      }
      reading.current = controller
      setFetching(true)
      const blob = await readPlacementOriginal(contentRevisionID, controller.signal)
      controller.signal.throwIfAborted()
      await onPlaceBlob(blob, title, contentRevisionID)
      onClose()
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '置入图片失败')
    } finally {
      reading.current = null
      if (!controller.signal.aborted) setFetching(false)
    }
  }

  const disabled = busy || fetching
  const placeFiles = async (files: FileList) => {
    if (disabled) return
    setError(null)
    try {
      const file = droppedImage(files)
      await onPlaceBlob(file, file.name.replace(/\.[^.]+$/, '') || '置入图片')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '置入图片失败')
    }
  }

  return (
    <div
      className="cc-image-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="cc-image-modal cc-image-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="置入图片"
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape' && !busy) onClose()
        }}
      >
        <header className="cc-image-modal-head">
          <h3>置入图片（复制像素为独立图层）</h3>
          <button
            type="button"
            className="btn is-icon"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </header>

        <div className="cc-image-modal-body">
          <div className="cc-image-segmented" role="tablist" aria-label="图片来源">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'local'}
              className={tab === 'local' ? 'is-active' : ''}
              onClick={() => setTab('local')}
            >
              <Upload size={13} /> 本机文件
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'library'}
              className={tab === 'library' ? 'is-active' : ''}
              onClick={() => setTab('library')}
            >
              <FolderOpen size={13} /> 资产库
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'canvas'}
              className={tab === 'canvas' ? 'is-active' : ''}
              onClick={() => setTab('canvas')}
            >
              <Layers size={13} /> 画布节点
            </button>
          </div>

          <p className="cc-image-hint">
            置入完成后，文档会独立保留原图像素。
          </p>

          {fetching && <p className="cc-image-hint" role="status">正在加载原图…</p>}

          {error && (
            <div className="cc-image-alert is-danger" role="alert">
              {error}
            </div>
          )}

          {tab === 'local' && (
            <label className="cc-image-dropzone"
              onDragOver={(event) => {
                event.preventDefault()
                event.stopPropagation()
                event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
              }}
              onDrop={(event) => {
                event.preventDefault()
                event.stopPropagation()
                void placeFiles(event.dataTransfer.files)
              }}
            >
              <ImageIcon size={24} />
              <strong>{disabled ? '正在读取图片…' : '拖入图片或点击选择文件'}</strong>
              <span className="cc-image-hint">支持 PNG、JPEG 和 WebP</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                disabled={disabled}
                onChange={(e) => {
                  if (e.currentTarget.files?.length) void placeFiles(e.currentTarget.files)
                  e.currentTarget.value = ''
                }}
              />
            </label>
          )}

          {tab === 'library' && (
            <div className="cc-image-picker-pane">
              <input
                type="search"
                className="cc-image-input"
                placeholder="搜索资产库图片…"
                aria-label="搜索资产库图片"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {loadingAssets ? (
                <p className="cc-image-hint" role="status">
                  正在读取资产库…
                </p>
              ) : assets.length === 0 ? (
                <p className="cc-image-hint">资产库中暂无可用图片</p>
              ) : (
                <div className="cc-image-picker-grid" role="listbox" aria-label="资产库图片">
                  {assets.map((asset) => (
                    <button
                      key={asset.id}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="cc-image-picker-card"
                      disabled={disabled}
                      onClick={() => void placeFromRevision(asset.content_revision_id, asset.title, asset.content)}
                    >
                      <MediaFigure
                        content={asset.content}
                        kind="image"
                        title={asset.title}
                        className="cc-image-picker-thumb"
                      />
                      <span className="cc-image-picker-name">{asset.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'canvas' && (
            <div className="cc-image-picker-pane">
              {readyCanvasImages.length === 0 ? (
                <p className="cc-image-hint">当前画布上暂无已就绪的图片节点</p>
              ) : (
                <div className="cc-image-picker-grid" role="listbox" aria-label="画布图片节点">
                  {readyCanvasImages.map((node) => (
                    <button
                      key={node.id}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="cc-image-picker-card"
                      disabled={disabled}
                      onClick={() =>
                        void placeFromRevision(node.content!.id, node.metadata.title || '画布图片', node.content!)
                      }
                    >
                      <MediaFigure
                        content={node.content}
                        kind="image"
                        title={node.metadata.title || '图片'}
                        className="cc-image-picker-thumb"
                      />
                      <span className="cc-image-picker-name">
                        {node.metadata.title || '未命名图片'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="cc-image-modal-foot">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
        </footer>
      </div>
    </div>
  )
}
