import { CharacterImage } from '../assets/CharacterFields.tsx'
import { characterOf, type CharacterViewerSlide } from '../assets/character.ts'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Globe,
  X,
} from 'lucide-react'
import type { Content } from '../editor/api.ts'
import type { components } from '../../api/schema'
import { useFocusTrap } from '../../components/useFocusTrap'
import { useMediaURL } from '../editor/MediaView.tsx'
import { cachedMediaTicket } from '../editor/media.ts'
import { contentText } from '../editor/content.ts'
import { clampPan, zoomAt, wheelZoom, type Zoom } from './zoom.ts'
import { ViewerImageCache } from './imageCache.ts'
import { assetMaterial, modelFaces, modelManifest, modelMaterials } from './modelInfo.ts'
import { assemblyPayloadOf, isFullAssemblyPayload } from './assemblyInfo.ts'

// three.js 只随模型、材质、组合的查看浮窗加载，资产库页和画布页平时不请求。
const ModelPreview = lazy(
  () => import('../../creative-scene/preview/ModelPreview.tsx'),
)
const MaterialPreview = lazy(
  () => import('../../creative-scene/preview/MaterialPreview.tsx'),
)
const AssemblyPreview = lazy(
  () => import('../../creative-scene/preview/AssemblyPreview.tsx'),
)
import './viewer.css'

type MaterialSlot = components['schemas']['CreativeSceneMaterialSlot']

export type ViewerItem = {
  layered_image?: components['schemas']['CreativeLayeredAssetSummary']
  id: string
  kind: string
  title: string
  content?: Content
  unavailable?: boolean
  /** 内置贴图材质（C5c2）：没有内容修订，直接给槽位和打包进来的缩略图。 */
  builtin?: { slot: MaterialSlot; thumbnail: string }
  builtinPoseThumbnail?: string
  /** 内置模型（data: 内置模型库）：按模型键加载，带条目的 manifest、材质和打包进来的缩略图。 */
  builtinModel?: { key: string; manifest: components['schemas']['CreativeModelManifest']; materials: components['schemas']['CreativeSceneMaterialSlots']; thumbnail: string }
  /** 组合资产单详情返回的内部模型摘要表，列表态为 undefined。 */
  assembly_models?: components['schemas']['CreativeLibraryAsset']['assembly_models']
}
/** 通用查看外框；宿主负责列表、详情读取、信息面板与动作。 */
export default function MediaViewer({
  item,
  index,
  count,
  characterSlide,
  posePreview,
  canPrev,
  canNext,
  countLabel,
  prevLabel,
  nextLabel,
  panel,
  overlays,
  blocked,
  loading,
  error,
  onRetry,
  onStep,
  onClose,
  onRate,
  label = '查看',
}: {
  item: ViewerItem
  index: number
  count: number
  characterSlide?: CharacterViewerSlide
  posePreview?: ReactNode
  canPrev?: boolean
  canNext?: boolean
  countLabel?: string
  prevLabel?: string
  nextLabel?: string
  panel: ReactNode
  overlays?: ReactNode
  blocked: boolean
  loading: boolean
  error: string
  onRetry: () => void
  onStep: (delta: -1 | 1) => void
  onClose: () => void
  onRate: (rating: number | null) => void
  label?: string
}) {
  const prevEnabled = (canPrev ?? index > 0) && !blocked
  const nextEnabled = (canNext ?? index < count - 1) && !blocked
  const ref = useFocusTrap<HTMLDivElement>(true, onClose, !blocked)
  const media = useRef<HTMLMediaElement | null>(null)
  const [images] = useState(() => new ViewerImageCache())
  useEffect(() => () => images.clear(), [images])
  // 背景媒体不与浮窗同时播放；卸载当前项的原生媒体会停止播放。
  useEffect(() => {
    document
      .querySelectorAll<HTMLMediaElement>(
        '.cc-node video, .cc-node audio, .al-tile video, .cl-tile video',
      )
      .forEach((el) => el.pause())
  }, [])
  return createPortal(
    <div
      className="viewer-back"
      onClick={(e) => {
        if (e.target === e.currentTarget && !blocked) onClose()
      }}
    >
      <div
        className="viewer"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={`${label}：${item.title}`}
        tabIndex={-1}
        onKeyDown={(e) => {
          const target = e.target instanceof Element ? e.target : null
          if (
            target?.closest('[role="dialog"], [role="alertdialog"]') !==
            ref.current
          )
            return
          if (e.key === 'Escape' || e.key === 'Tab') return // 顶层 focus trap 管理嵌套弹层。
          e.stopPropagation()
          if (
            e.key === ' ' &&
            target?.closest('button') &&
            !target.closest('.v-close')
          )
            return
          if (
            e.nativeEvent.isComposing ||
            target?.closest(
              'input, textarea, select, [contenteditable], [role="slider"]',
            )
          )
            return
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            if (target?.closest('video, audio')) return
            e.preventDefault()
            if (!blocked) onStep(e.key === 'ArrowRight' ? 1 : -1)
          } else if (e.key === ' ') {
            e.preventDefault()
            if (media.current) {
              if (media.current.paused)
                void media.current.play().catch(() => {})
              else media.current.pause()
            } else if (!blocked) onClose()
          } else if (
            !blocked &&
            !e.metaKey &&
            !e.ctrlKey &&
            !e.altKey &&
            /^[0-5]$/.test(e.key)
          ) {
            e.preventDefault()
            onRate(Number(e.key) || null)
          }
        }}
      >
        <div className="v-stage" data-kind={item.kind}>
          {error ? (
            <div className="v-state" role="alert">
              <p>{error}</p>
              <button className="btn" onClick={onRetry}>
                重试
              </button>
            </div>
          ) : loading &&
            ((item.kind !== 'image' && item.kind !== 'assembly') || !item.content?.media?.length) ? (
            <div className="v-state" role="status">
              正在读取素材…
            </div>
          ) : item.unavailable ? (
            <div className="v-state" role="status">
              素材当前不可用
            </div>
          ) : (
            <>
              {item.kind === 'layered_image' ? (
                item.layered_image?.preview_content_revision_id
                  ? <CharacterImage key={item.id} id={item.layered_image.preview_content_revision_id} label={item.title} className="v-layered-preview" />
                  : <div className="v-state">此版本暂无合成预览，可放入项目继续编辑</div>
              ) : item.kind === 'model' ? (
                <ModelStage
                  key={`${item.id}:${item.content?.id ?? ''}`}
                  item={item}
                />
              ) : item.kind === 'material' ? (
                <MaterialStage
                  key={`${item.id}:${item.content?.id ?? ''}`}
                  item={item}
                />
              ) : item.kind === 'assembly' ? (
                <AssemblyStage
                  key={`${item.id}:${item.content?.id ?? ''}`}
                  item={item}
                />
              ) : item.kind === 'pose' ? (
                <PoseStage key={posePreview ? 'preview' : `${item.id}:${item.content?.id ?? ''}`} item={item} preview={posePreview} />
              ) : item.kind === 'character' ? (
                <CharacterStage
                  item={item}
                  slide={characterSlide}
                  blocked={blocked}
                  canPrev={prevEnabled}
                  canNext={nextEnabled}
                  onStep={onStep}
                />
              ) : (
                <MediaStage
                  key={`${item.id}:${item.content?.id ?? ''}`}
                  item={item}
                  images={images}
                  mediaRef={(el) => {
                    media.current = el
                  }}
                />
              )}
              {loading && (
                <div className="v-detail-loading" role="status">
                  正在读取素材…
                </div>
              )}
            </>
          )}
          <button
            className="v-nav prev"
            aria-label={prevLabel ?? '上一项'}
            disabled={!prevEnabled}
            onClick={() => onStep(-1)}
          >
            <ChevronLeft size={20} />
          </button>
          <button
            className="v-nav next"
            aria-label={nextLabel ?? '下一项'}
            disabled={!nextEnabled}
            onClick={() => onStep(1)}
          >
            <ChevronRight size={20} />
          </button>
          <span className="v-count">
            {countLabel ?? `${index + 1} / ${count}`}
          </span>
        </div>
        <aside className="v-panel" aria-label="素材信息">
          {panel}
        </aside>
        <button
          className="v-close al-icon-btn"
          aria-label="关闭查看"
          data-autofocus
          disabled={blocked}
          onClick={onClose}
        >
          <X size={18} />
        </button>
        {overlays}
      </div>
    </div>,
    document.querySelector('.cc-workspace') ?? document.body,
  )
}

function PoseStage({ item, preview }: { item: ViewerItem; preview?: ReactNode }) {
  return preview ?? <PoseStill item={item} />
}

function PoseStill({ item }: { item: ViewerItem }) {
  const ticket = useMediaURL(item.content?.id, item.content?.media, 'thumbnail', !item.builtinPoseThumbnail)
  const [failed, setFailed] = useState(false)
  const src = item.builtinPoseThumbnail ?? ticket.url
  const available = item.builtinPoseThumbnail || item.content?.media?.some((media) => media.role === 'thumbnail')
  if (ticket.error || failed)
    return (
      <div className="v-state" role="alert">
        <p>{ticket.error || '姿态缩略图加载失败'}</p>
        {!item.builtinPoseThumbnail && (
          <button type="button" className="btn" onClick={() => { setFailed(false); ticket.retry() }}>重试</button>
        )}
      </div>
    )
  return src ? (
    <img className="v-pose-still" src={src} alt={item.title} width={256} height={256} draggable={false} onError={() => setFailed(true)} />
  ) : (
    <div className="v-state" role="status">{available ? '正在加载姿态缩略图…' : '姿态缩略图当前不可用'}</div>
  )
}

function CharacterStage({
  item,
  slide,
  blocked,
  canPrev,
  canNext,
  onStep,
}: {
  item: ViewerItem
  slide?: CharacterViewerSlide
  blocked: boolean
  canPrev: boolean
  canNext: boolean
  onStep: (delta: -1 | 1) => void
}) {
  const first = characterOf(item.content)?.views[0]
  const activeRevisionID =
    slide?.content_revision_id ?? first?.content_revision_id
  const activeKey = slide?.key ?? activeRevisionID ?? 'empty'
  const activeLabel = slide ? `${item.title} · ${slide.label}` : item.title
  const swipe = useRef<{ pointerId: number; x: number; y: number } | null>(null)

  if (!activeRevisionID) {
    return (
      <div className="v-state" role="status">
        参考图当前不可用
      </div>
    )
  }

  return (
    <div
      className="v-character-stage"
      data-revision-id={activeRevisionID}
      onPointerDown={(e) => {
        if (blocked || (e.pointerType !== 'touch' && e.pointerType !== 'pen'))
          return
        swipe.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY }
      }}
      onPointerUp={(e) => {
        const start = swipe.current
        swipe.current = null
        if (!start || start.pointerId !== e.pointerId || blocked) return
        const dx = e.clientX - start.x
        const dy = e.clientY - start.y
        if (Math.abs(dx) <= 40 || Math.abs(dx) <= Math.abs(dy)) return
        if (dx < 0 && canNext) onStep(1)
        else if (dx > 0 && canPrev) onStep(-1)
      }}
      onPointerCancel={() => {
        swipe.current = null
      }}
    >
      <CharacterImage
        key={activeKey}
        id={activeRevisionID}
        label={activeLabel}
      />
    </div>
  )
}

function ModelStage({ item }: { item: ViewerItem }) {
  const thumbnail = useMediaURL(
    item.content?.id,
    item.content?.media,
    'thumbnail',
    true,
  )
  const builtin = item.builtinModel
  if (builtin)
    return (
      <Suspense
        fallback={
          <div className="v-model">
            <img className="v-model-still" src={builtin.thumbnail} alt={item.title} />
          </div>
        }
      >
        <ModelPreview
          revision={builtin.key}
          manifest={builtin.manifest}
          materials={builtin.materials}
          faces={null}
          title={item.title}
          thumbnail={builtin.thumbnail}
        />
      </Suspense>
    )
  const manifest = modelManifest(item.content)
  if (!item.content || !manifest)
    return (
      <div className="v-state" role="status">
        无法预览
      </div>
    )
  return (
    <Suspense
      fallback={
        <div className="v-model">
          {thumbnail.url && (
            <img className="v-model-still" src={thumbnail.url} alt={item.title} />
          )}
        </div>
      }
    >
      <ModelPreview
        revision={item.content.id}
        manifest={manifest}
        materials={modelMaterials(item.content)}
        faces={modelFaces(item.content)}
        title={item.title}
        thumbnail={thumbnail.url}
      />
    </Suspense>
  )
}

function MaterialStage({ item }: { item: ViewerItem }) {
  const thumbnail = useMediaURL(
    item.content?.id,
    item.content?.media,
    'thumbnail',
    true,
  )
  const slot = item.builtin?.slot ?? assetMaterial(item.content)
  const still = item.builtin?.thumbnail ?? thumbnail.url
  if (!slot)
    return (
      <div className="v-state" role="status">
        无法预览
      </div>
    )
  return (
    <Suspense
      fallback={
        <div className="v-model">
          {still && (
            <img className="v-model-still" src={still} alt={item.title} />
          )}
        </div>
      }
    >
      <MaterialPreview slot={slot} title={item.title} thumbnail={still} />
    </Suspense>
  )
}

function AssemblyStage({ item }: { item: ViewerItem }) {
  const thumbnail = useMediaURL(
    item.content?.id,
    item.content?.media,
    'thumbnail',
    true,
  )
  const payload = assemblyPayloadOf(item.content)
  if (!item.content || !isFullAssemblyPayload(payload) || item.assembly_models === undefined) {
    return (
      <div className="v-model">
        {thumbnail.url ? (
          <img className="v-model-still" src={thumbnail.url} alt={item.title} />
        ) : (
          <div className="v-state" role="status">
            正在读取组合…
          </div>
        )}
      </div>
    )
  }
  return (
    <Suspense
      fallback={
        <div className="v-model">
          {thumbnail.url && (
            <img className="v-model-still" src={thumbnail.url} alt={item.title} />
          )}
        </div>
      }
    >
      <AssemblyPreview
        revision={item.content.id}
        assembly={payload}
        assemblyModels={item.assembly_models}
        title={item.title}
        thumbnail={thumbnail.url}
      />
    </Suspense>
  )
}

function MediaStage({
  item,
  mediaRef,
  images,
}: {
  item: ViewerItem
  mediaRef: (el: HTMLMediaElement | null) => void
  images: ViewerImageCache
}) {
  const isMedia = ['image', 'video', 'audio', 'hdri'].includes(item.kind)
  // 浮窗用于看清细节，图片也取原图；列表与画布仍用展示图。
  const ticket = useMediaURL(
    item.content?.id,
    item.content?.media,
    item.kind === 'hdri' ? 'display' : 'original',
    isMedia,
  )
  const [failed, setFailed] = useState(false)
  const fail = useCallback(() => setFailed(true), [])
  const text = contentText(item.content?.payload)
  if (isMedia) {
    if (ticket.error || failed)
      return (
        <div className="v-state" role="alert">
          <p>{ticket.error || '媒体加载失败'}</p>
          <button
            className="btn"
            onClick={() => {
              setFailed(false)
              ticket.retry()
            }}
          >
            重试媒体
          </button>
        </div>
      )
    const preview =
      item.kind === 'image' && item.content?.id
        ? cachedMediaTicket(item.content.id, 'display')?.url
        : undefined
    if ((item.kind === 'image' || item.kind === 'hdri') && (ticket.url || preview))
      return (
        <ImageStage
          url={ticket.url}
          preview={preview}
          images={images}
          title={item.title}
          onError={fail}
        />
      )
    if (!ticket.url)
      return (
        <div className="v-state" role="status">
          正在加载媒体…
        </div>
      )
    return (
      <>
        {item.kind === 'video' && (
          <div className="v-backdrop" aria-hidden="true">
            <video
              src={ticket.url}
              muted
              playsInline
              preload="metadata"
              tabIndex={-1}
            />
          </div>
        )}
        <div className={`v-media v-${item.kind}`}>
          {item.kind === 'video' ? (
            <video
              ref={mediaRef}
              tabIndex={0}
              src={ticket.url}
              aria-label={item.title}
              controls
              playsInline
              preload="metadata"
              onError={() => setFailed(true)}
            />
          ) : (
            <div className="v-audio-player">
              <AudioLines size={64} strokeWidth={1} />
              <strong>{item.title}</strong>
              <audio
                ref={mediaRef}
                tabIndex={0}
                src={ticket.url}
                aria-label={item.title}
                controls
                preload="metadata"
                onError={() => setFailed(true)}
              />
            </div>
          )}
        </div>
      </>
    )
  }
  if (item.kind === 'text')
    return (
      <article className="v-media v-text">
        <h2>{item.title}</h2>
        <p>{text}</p>
      </article>
    )
  let url: URL | null = null
  try {
    const candidate = new URL(text)
    if (
      ['http:', 'https:'].includes(candidate.protocol) &&
      !candidate.username &&
      !candidate.password
    )
      url = candidate
  } catch {
    /* 无效网址不创建可点击链接。 */
  }
  return (
    <div className="v-media v-link">
      <div className="v-link-blank">
        <Globe size={44} />
      </div>
      <div>
        <strong>{item.title}</strong>
        <span>{url?.hostname ?? '网址不可用'}</span>
        <p>{text}</p>
        {url && (
          <a
            className="btn btn-primary"
            href={url.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={14} />
            打开网址
          </a>
        )}
      </div>
    </div>
  )
}

function ImageStage({
  url,
  preview,
  images,
  title,
  onError,
}: {
  url: string | null
  preview?: string
  images: ViewerImageCache
  title: string
  onError: () => void
}) {
  const image = useRef<HTMLImageElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState<Zoom>({ s: 1, x: 0, y: 0 })
  const current = useRef(zoom)
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const [panning, setPanning] = useState(false)
  const [decoded, setDecoded] = useState<{
    source: string
    url: string
  } | null>(() => {
    const ready = url && images.peek(url)
    return url && ready ? { source: url, url: ready } : null
  })
  const [previewFailed, setPreviewFailed] = useState(false)
  // 原图在后台解码；升级清晰度保留当前缩放，翻项由上层 key 复位。
  useEffect(() => {
    if (!url) return
    let live = true
    const controller = new AbortController()
    let release: (() => void) | undefined
    const original = new Image()
    void images
      .load(url, controller)
      .then(async (lease) => {
        if (!live) {
          lease.release()
          return
        }
        release = lease.release
        original.src = lease.url
        await original.decode()
        if (live) setDecoded({ source: url, url: lease.url })
      })
      .catch(() => {
        if (live) {
          images.invalidate(url)
          onError()
        }
      })
    return () => {
      live = false
      controller.abort()
      original.src = ''
      release?.()
    }
  }, [url, images, onError])
  const availablePreview = previewFailed ? undefined : preview
  const originalReady = !!url && decoded?.source === url
  const visibleURL = originalReady ? decoded.url : availablePreview
  const bounds = () => ({
    width: surface.current?.clientWidth ?? 0,
    height: surface.current?.clientHeight ?? 0,
    imageWidth: image.current?.offsetWidth ?? 0,
    imageHeight: image.current?.offsetHeight ?? 0,
  })
  function paint(next: Zoom) {
    current.current = next
    setZoom(next)
  }
  useEffect(() => {
    const el = surface.current
    if (!el) return
    const at = (s: number, x: number, y: number) => {
      const r = el.getBoundingClientRect()
      paint(
        zoomAt(
          current.current,
          s,
          { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 },
          bounds(),
        ),
      )
    }
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = wheelZoom(e)
      if (factor !== null) at(current.current.s * factor, e.clientX, e.clientY)
      else
        paint(
          clampPan(
            {
              ...current.current,
              x: current.current.x - e.deltaX,
              y: current.current.y - e.deltaY,
            },
            bounds(),
          ),
        )
    }
    let base = 1
    const gestureStart = (e: Event) => {
      e.preventDefault()
      base = current.current.s
    }
    const gestureChange = (e: Event) => {
      e.preventDefault()
      if (
        'scale' in e &&
        typeof e.scale === 'number' &&
        'clientX' in e &&
        typeof e.clientX === 'number' &&
        'clientY' in e &&
        typeof e.clientY === 'number'
      )
        at(base * e.scale, e.clientX, e.clientY)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('gesturestart', gestureStart, { passive: false })
    el.addEventListener('gesturechange', gestureChange, { passive: false })
    const resize = new ResizeObserver(() =>
      paint(clampPan(current.current, bounds())),
    )
    resize.observe(el)
    return () => {
      resize.disconnect()
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('gesturestart', gestureStart)
      el.removeEventListener('gesturechange', gestureChange)
    }
  }, [])
  return (
    <>
      <div
        className="v-backdrop"
        style={{
          backgroundImage:
            availablePreview || visibleURL
              ? `url(${JSON.stringify(availablePreview || visibleURL)})`
              : undefined,
        }}
        aria-hidden="true"
      />
      {!visibleURL && (
        <div className="v-state" role="status">
          正在加载媒体…
        </div>
      )}
      <div
        className={`v-media v-image${zoom.s > 1 ? ' zoomed' : ''}${panning ? ' panning' : ''}`}
        ref={surface}
        onPointerDown={(e) => {
          if (e.button !== 0 || current.current.s === 1) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = {
            pointer: e.pointerId,
            x: e.clientX - current.current.x,
            y: e.clientY - current.current.y,
          }
          setPanning(true)
        }}
        onPointerMove={(e) => {
          if (drag.current?.pointer === e.pointerId)
            paint(
              clampPan(
                {
                  ...current.current,
                  x: e.clientX - drag.current.x,
                  y: e.clientY - drag.current.y,
                },
                bounds(),
              ),
            )
        }}
        onPointerUp={() => {
          drag.current = null
          setPanning(false)
        }}
        onPointerCancel={() => {
          drag.current = null
          setPanning(false)
        }}
      >
        <img
          ref={image}
          src={visibleURL ?? undefined}
          data-quality={originalReady ? 'original' : 'preview'}
          alt={title}
          draggable={false}
          onError={() => {
            // 展示图只是占位；它失败时继续等原图，不能卸载解码任务。
            if (originalReady) onError()
            else setPreviewFailed(true)
          }}
          style={{
            transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`,
          }}
        />
      </div>
      {zoom.s > 1 && (
        <button
          className="v-zoom"
          aria-label="还原缩放"
          onClick={() => paint({ s: 1, x: 0, y: 0 })}
        >
          {Math.round(zoom.s * 100)}% · 还原
        </button>
      )}
    </>
  )
}
