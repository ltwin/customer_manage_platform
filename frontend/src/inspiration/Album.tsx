import { Check, Layers, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { Photo } from '../shootsearch/picker.ts'
import { Media } from './Media.tsx'

type Strip = {
  photos: Photo[]
  ids: string[]
  active: string
  canvas: string
  focus: (photo: Photo) => void
  toggle: (id: string) => void
  locked: boolean
  busy: boolean
}

export function Album({
  photos,
  ids,
  active,
  canvas,
  focus,
  toggle,
  locked,
  busy,
  reading,
  fetch,
  related,
}: Strip & {
  reading: boolean
  fetch?: () => void
  related: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const at = photos.findIndex((p) => p.id === active)
  useEffect(() => {
    const el = ref.current
    const thumb = el?.children[at] as HTMLElement | undefined
    if (!thumb || !el) return
    const left = thumb.offsetLeft
    if (
      thumb.offsetTop < el.scrollTop ||
      thumb.offsetTop + thumb.offsetHeight > el.scrollTop + el.clientHeight
    )
      el.scrollTop = thumb.offsetTop
    if (left < el.scrollLeft || left + thumb.offsetWidth > el.scrollLeft + el.clientWidth)
      el.scrollLeft = left - (el.clientWidth - thumb.offsetWidth) / 2
  }, [at, photos.length])
  return (
    <div className="in-album">
      <div>
        <strong>{related ? '近似图' : fetch ? '同帖图片' : '笔记组图'}</strong>
        <span>
          {at + 1} / {photos.length}
        </span>
        {fetch && (
          <button disabled={busy || reading} onClick={fetch}>
            {reading ? (
              <>
                <LoaderCircle size={14} className="in-spin" />
                读取中
              </>
            ) : (
              <>
                <Layers size={14} />
                查看整篇 · ¥0.10
              </>
            )}
          </button>
        )}
      </div>
      {photos.length > 1 && (
        <div className="in-strip" ref={ref}>
          {photos.map((x, i) => {
            const rank = ids.indexOf(x.id)
            return (
              <div key={x.id} className="in-frame">
                <button
                  aria-label={'组图 ' + (i + 1)}
                  aria-pressed={x.id === active}
                  onClick={() => focus(x)}
                >
                  <Media p={x} canvas={canvas} />
                </button>
                {!locked && (
                  <button
                    disabled={busy}
                    aria-pressed={rank !== -1}
                    className="in-tick"
                    aria-label={(rank < 0 ? '选入' : '移除') + '组图第 ' + (i + 1) + ' 张'}
                    onClick={() => toggle(x.id)}
                  >
                    {rank < 0 ? <Check size={13} /> : rank + 1}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function Tray({
  photos,
  ids,
  active,
  canvas,
  focus,
  toggle,
  busy,
  label,
}: Omit<Strip, 'locked'> & {
  label?: (id: string) => string
}) {
  return (
    <div className="in-strip in-tray">
      {ids.map((id, i) => {
        const p = photos.find((x) => x.id === id)
        return (
          <div className="in-frame" key={id}>
            <button
              title={p?.title}
              aria-label={'已选图 ' + (i + 1)}
              aria-pressed={active === id}
              disabled={!p}
              onClick={() => p && focus(p)}
            >
              {p ? <Media p={p} canvas={canvas} /> : <span>已失效</span>}
              {label && <span className="in-target">{label(id)}</span>}
            </button>
            <button
              className="in-remove"
              disabled={busy}
              aria-label={'移除已选图 ' + (i + 1)}
              title="移除"
              onClick={() => toggle(id)}
            >
              <X size={13} strokeWidth={2.5} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
