import { useEffect, useMemo, useState } from 'react'
import { FolderOpen, Image as ImageIcon, Layers, Upload, X } from 'lucide-react'
import type { CanvasNode } from '../../creative-canvas/editor/api.ts'
import * as api from '../../creative-canvas/editor/api.ts'
import { imageReference, startImageDrag, type ImageReference } from '../../creative-canvas/editor/imageTransfer.ts'
import type { ProjectMaterial } from '../api.ts'
import { matchesMaterial } from '../state/materials.ts'
import { droppedImage } from '../state/placement.ts'
import { MediaFigure } from '../../creative-canvas/editor/MediaView.tsx'
import { MaterialImage } from './MaterialViewer.tsx'

type PlaceTab = 'local' | 'library' | 'canvas' | 'project'

export function PlaceImageDialog({
  canvasNodes,
  busy,
  materials,
  onPlace,
  onClose,
}: {
  canvasNodes: readonly CanvasNode[]
  busy: boolean
  materials?: Record<string, ProjectMaterial>
  onPlace: (image: ImageReference | { title: string; blob: Blob }) => Promise<void>
  onClose: () => void
}) {
  const [tab, setTab] = useState<PlaceTab>('local')
  const [assets, setAssets] = useState<api.Asset[]>([])
  const [loadingAssets, setLoadingAssets] = useState(false)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [projectQuery, setProjectQuery] = useState('')
  const project = Object.entries(materials ?? {}).filter(([, m]) => matchesMaterial(m, projectQuery))
    .sort((a, b) => a[1].name.localeCompare(b[1].name, 'zh') || a[0].localeCompare(b[0]))

  const readyCanvasImages = useMemo(
    () =>
      canvasNodes.filter(
        (n) =>
          n.metadata.type_key === 'core.image' &&
          n.content?.kind === 'image' &&
          n.status.content_state === 'ready',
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

  async function place(image: Parameters<typeof onPlace>[0]) {
    if (busy) return
    setError(null)
    try {
      await onPlace(image)
    } catch (err) {
      setError(err instanceof Error ? err.message : '置入图片失败')
    }
  }
  function pick(image: ImageReference) {
    return {
      disabled: busy,
      draggable: !busy,
      onClick: () => void place(image),
      onDragStart(event: React.DragEvent) {
        startImageDrag(event, [image], used => { if (used) onClose() })
      },
    }
  }
  function placeFiles(files: FileList) {
    if (busy) return
    try {
      const file = droppedImage(files)
      void place({ blob: file, title: file.name.replace(/\.[^.]+$/, '') || '置入图片' })
    } catch (err) {
      setError(err instanceof Error ? err.message : '置入图片失败')
    }
  }

  return (
    <div
      className="cc-image-modal-backdrop cc-image-place-picker"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="cc-image-modal cc-image-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="置入图片"
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') onClose()
        }}
      >
        <header className="cc-image-modal-head">
          <h3>置入图片（复制像素为独立图层）</h3>
          <button
            type="button"
            className="btn is-icon"
            aria-label="关闭"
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
            {materials && <button type="button" role="tab" aria-selected={tab === 'project'}
              className={tab === 'project' ? 'is-active' : ''} onClick={() => setTab('project')}>
              <FolderOpen size={13} /> 工程素材
            </button>}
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
            {tab === 'local' ? '置入完成后，文档会独立保留原图像素。' : '点击居中置入，或拖到画面指定位置。图层独立保留原图像素。'}
          </p>

          {busy && <p className="cc-image-hint" role="status">正在加载原图…</p>}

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
                event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
              }}
              onDrop={(event) => {
                event.preventDefault()
                event.stopPropagation()
                placeFiles(event.dataTransfer.files)
              }}
            >
              <ImageIcon size={24} />
              <strong>{busy ? '正在读取图片…' : '拖入图片或点击选择文件'}</strong>
              <span className="cc-image-hint">支持 PNG、JPEG 和 WebP</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                disabled={busy}
                onChange={(e) => {
                  if (e.currentTarget.files?.length) placeFiles(e.currentTarget.files)
                  e.currentTarget.value = ''
                }}
              />
            </label>
          )}

          {tab === 'project' && <div className="cc-image-picker-pane">
            <input type="search" className="cc-image-input" placeholder="按名称或描述查找…" aria-label="搜索工程素材"
              value={projectQuery} onChange={event => setProjectQuery(event.target.value)} />
            {!project.length ? <p className="cc-image-hint">没有匹配的工程素材</p> :
              <div className="cc-image-picker-grid" role="listbox" aria-label="工程素材图片">
                {project.map(([key, m]) => <button key={key} type="button" role="option" aria-selected={false}
                  className="cc-image-picker-card" {...pick(imageReference(m.content_revision_id, m.name))}>
                  <span className="cc-image-picker-thumb"><MaterialImage id={m.content_revision_id} /></span>
                  <span className="cc-image-picker-name">{m.name}</span>
                </button>)}
              </div>}
          </div>}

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
                      {...pick(imageReference(asset.content_revision_id, asset.title, asset.content))}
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
                      {...pick(imageReference(node.content!.id, node.metadata.title || '画布图片', node.content))}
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
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
        </footer>
      </div>
    </div>
  )
}
