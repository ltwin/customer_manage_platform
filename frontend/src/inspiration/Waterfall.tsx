import { intentStudio } from '../shootbinding/version.ts'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Check, Heart, Layers, LoaderCircle, Sparkles } from 'lucide-react'
import type { Photo } from '../shootsearch/picker.ts'
import { keep, saved } from '../shootset/choices.ts'
import { brand, inView, layout } from './session.ts'
import { aiLabel, metadata } from './similar.ts'
import { Media } from './Media.tsx'

const compact = (x: number) => (x >= 10000 ? (x / 10000).toFixed(1) + '万' : String(x))
export function Waterfall({
  photos,
  collecting,
  metered,
  batch,
  end,
  loaded,
  similar,
  canvas,
  store,
  pins,
  auto,
  more,
  busy,
  groups,
  ids,
  toggle,
  focus,
  locked,
  favorites,
  failed,
  empty,
}: {
  loaded?: (id: string, img: HTMLImageElement) => void
  similar?: Map<string, Photo[]>
  collecting?: boolean
  metered?: boolean
  batch?: boolean
  end?: React.ReactNode
  photos: Photo[]
  canvas: string
  store: string
  pins: boolean
  auto: boolean
  more?: () => void
  busy: boolean
  groups: Map<string, Photo[]>
  ids: string[]
  toggle: (id: string) => void
  focus: (id: string) => void
  locked: boolean
  favorites: boolean
  failed: string[]
  empty: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [box, measure] = useState({ width: 0, height: 0, top: 0 })
  const wall = useMemo(() => layout(photos, box.width), [photos, box.width])
  const last = useRef(0)
  useLayoutEffect(() => {
    const el = ref.current!
    function read() {
      measure({ width: el.clientWidth, height: el.clientHeight, top: el.scrollTop })
    }
    const obs = new ResizeObserver(read)
    obs.observe(el)
    read()
    return () => obs.disconnect()
  }, [])
  const restored = useRef(false)
  const gesture = useRef(0)
  const touchTop = useRef(0)
  function arm(down = false) {
    gesture.current = performance.now() + 1200
    // Includes a short page with no scrollbar and a restored bottom.
    const el = ref.current
    if (
      intentStudio &&
      down &&
      auto &&
      more &&
      !busy &&
      el &&
      el.scrollHeight - el.clientHeight - el.scrollTop <= 2
    ) {
      gesture.current = 0
      more()
    }
  }
  useLayoutEffect(() => {
    if (!box.width || !photos.length || restored.current) return
    const el = ref.current!
    restored.current = true
    el.scrollTop = saved(store, 0)
    last.current = el.scrollTop
    measure((b) => ({ ...b, top: el.scrollTop }))
  }, [box.width, photos.length, store])
  return (
    <div
      ref={ref}
      className="in-flow"
      onWheel={(e) => {
        if (e.deltaY > 0) arm(true)
      }}
      onTouchStart={(e) => {
        touchTop.current = e.touches[0]?.clientY ?? 0
      }}
      onTouchMove={(e) => {
        const y = e.touches[0]?.clientY ?? 0
        if (y < touchTop.current) arm(true)
        touchTop.current = y
      }}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) arm()
      }}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && ['PageDown', 'ArrowDown', 'End', ' '].includes(e.key)) arm(true)
      }}
      onScroll={(e) => {
        const el = e.currentTarget,
          top = el.scrollTop
        const down = top > last.current
        last.current = top
        if (restored.current) keep(store, top)
        measure((b) => ({ ...b, top }))
        if (
          down &&
          top > 0 &&
          el.scrollHeight - el.clientHeight - top < 300 &&
          auto &&
          !busy &&
          (!(intentStudio || metered) || gesture.current > performance.now())
        ) {
          gesture.current = 0
          more?.()
        }
      }}
    >
      {!!photos.length && (
        <div className="in-matrix" style={{ height: wall.height }}>
          {wall.tiles
            .filter((t) => inView(t, box.top, box.height))
            .map(({ photo: p, x, y, w, height }) => {
              const index = ids.indexOf(p.id),
                n = groups.get(p.post ?? p.id)?.length ?? 1,
                metric = favorites || p.page.batch ? p.favorites : p.likes
              return (
                <article
                  key={p.id}
                  data-id={p.id}
                  data-picked={index >= 0}
                  style={{ width: w, transform: 'translate(' + x + 'px,' + y + 'px)' }}
                >
                  <button
                    className="in-view"
                    onClick={() => focus(p.id)}
                    style={{ height }}
                    title={p.title}
                    aria-label={'查看 ' + p.title}
                  >
                    <Media p={p} canvas={canvas} loaded={p.page.batch ? loaded : undefined} />
                    {metadata(p)?.ai && <span className="in-ai">AI 标记</span>}
                    {similar?.has(p.id) && (
                      <span className="in-layers">{similar.get(p.id)!.length} 张近似</span>
                    )}
                    {intentStudio &&
                      n === 1 &&
                      !pins &&
                      p.page.platform === 'xiaohongshu' &&
                      p.page.kind !== 'note' &&
                      p.page.kind !== 'album' && (
                        <span className="in-layers">
                          <Layers size={12} />
                          笔记
                        </span>
                      )}
                    {n > 1 && (
                      <span className="in-layers">
                        <Layers size={12} />
                        {n}
                        {intentStudio ? ' 张' : ''}
                      </span>
                    )}
                    {p.use && (
                      <span className="in-star">
                        <Sparkles size={12} />
                        推荐
                      </span>
                    )}
                  </button>
                  {!locked && (
                    <button
                      className="in-check"
                      aria-label={(index < 0 ? '选择 ' : '取消选择 ') + p.title}
                      aria-pressed={index >= 0}
                      onClick={() => toggle(p.id)}
                    >
                      {index < 0 ? <Check size={15} /> : index + 1}
                    </button>
                  )}
                  <strong title={p.use || p.title}>
                    {failed.includes(p.id) ? '导入失败 · ' : ''}
                    {p.use || p.title}
                  </strong>
                  <div className="in-meta">
                    <span>
                      {brand(p.page.platform)}
                      {p.page.batch ? ' · ' + aiLabel(p) : p.author ? ' · ' + p.author : ''}
                    </span>
                    {metric != null && (
                      <small>
                        {favorites || p.page.batch ? <Bookmark size={13} /> : <Heart size={13} />}
                        {compact(metric)}
                      </small>
                    )}
                  </div>
                </article>
              )
            })}
        </div>
      )}
      {!photos.length && !busy && empty}
      {busy ? (
        collecting ? null : (
          <div className="in-end">
            <LoaderCircle size={18} className="in-spin" />
            正在查找作品…
          </div>
        )
      ) : more ? (
        <button type="button" className="in-end" onClick={more}>
          {intentStudio && auto && photos.length
            ? '下滑加载更多'
            : metered
              ? '加载下一页 · ≤ $0.06'
              : batch
                ? '查看下一页 · 已含在本批'
                : '加载更多 · ' + (pins ? '1 次搜索' : '约 ¥0.10')}
        </button>
      ) : (
        end
      )}
    </div>
  )
}
