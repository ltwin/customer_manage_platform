import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { mediaTicket } from '../creative-canvas/editor/media.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { atMarker } from '../shootdemo/data.ts'
import type { SceneDocument } from '../creative-scene/api.ts'
import { studioDemo } from '../shootbinding/version.ts'
import { samplePicture } from '../shootstudio/spot.ts'
import { drawing } from '../shootdemo/draw.ts'
import { sampleBytes } from '../shootstudio/spot.ts'
import { lightStatus } from '../shootstudio/light.ts'
import { measure } from '../shootdemo/meter.ts'
import type { Take } from './takes.ts'

export type Loader = (take: Take) => Promise<SceneDocument>
export function ReviewDialog({
  label,
  children,
  close,
}: {
  label: string
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className="sr-dialog14"
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        if (e.target === ref.current) close()
      }}
    >
      <div className="sr-review">
        <header>
          <h2>{label}</h2>
          <button type="button" aria-label="关闭对照" onClick={close}>
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}

export function ProofImage({
  take,
  load,
  title,
  meter = false,
}: {
  take: Take
  load: Loader
  title: string
  meter?: boolean
}) {
  const [reading, show] = useState('')
  const [local, spots] = useState('')
  const gi = lightStatus(take.capability)
  function onLoad(image: HTMLImageElement) {
    if (!meter || take.mode !== 'lit') return
    if (studioDemo)
      void load(take)
        .then((doc) => samplePicture(doc, take.marker, image))
        .then((s) => {
          if (s?.regions && image.isConnected) spots(s.regions)
        })
        .catch(() => {})
    try {
      const c = document.createElement('canvas')
      const ctx = c.getContext('2d')
      if (!ctx) return
      c.width = 150
      c.height = Math.max(1, Math.round((c.width * image.naturalHeight) / image.naturalWidth))
      ctx.drawImage(image, 0, 0, c.width, c.height)
      const m = measure(ctx.getImageData(0, 0, c.width, c.height).data)
      if (m) show('全图中位亮度 ' + m.middle + ' · 近白 ' + m.bright + '%')
    } catch {
      /* Some external media may not allow pixel reads. */
    }
  }
  const [url, setURL] = useState('')
  const [fallback, rebuild] = useState(!take.image)
  const [doc, setDoc] = useState<SceneDocument>()
  const [lost, fail] = useState(false)
  useEffect(() => {
    let alive = true
    if (!fallback && take.image) {
      void mediaTicket(take.image, 'original', 'display')
        .then((ticket) => {
          if (alive) setURL(ticket.url)
        })
        .catch(() => {
          if (alive) rebuild(true)
        })
    } else {
      void load(take)
        .then((d) => {
          if (!alive) return
          if (atMarker(d, take.marker)) {
            setDoc(d)
            if (studioDemo && meter && take.mode === 'lit') {
              void drawing(d, take.marker, 'lit')
                .then((r) => sampleBytes(d, take.marker, r.image))
                .then((m) => {
                  if (!m || !alive) return
                  show('全图中位亮度 ' + m.middle + ' · 近白 ' + m.bright + '%')
                  spots(m.regions ?? '')
                })
                .catch(() => {})
            }
          } else fail(true)
        })
        .catch(() => {
          if (alive) fail(true)
        })
    }
    return () => {
      alive = false
    }
  }, [take, load, fallback, meter])
  return (
    <div className="sr-proof" data-light={(studioDemo && take.mode === 'lit') || undefined}>
      {lost ? (
        <span>此版已不可读</span>
      ) : fallback && doc ? (
        <Preview doc={doc} id={take.marker} lit={take.mode === 'lit'} />
      ) : url ? (
        <img src={url} alt={title} onLoad={(e) => onLoad(e.currentTarget)} onError={() => rebuild(true)} />
      ) : (
        <span>取景中…</span>
      )}
      {studioDemo && take.mode === 'lit' && !fallback && url && (
        <small
          className="ss-light-status"
          data-trace={gi.state ?? 'unknown'}
          data-ready={gi.full}
          title={gi.detail}
        >
          {gi.label}
        </small>
      )}
      {reading && (
        <small
          className="sr-readout"
          title={local ? '骨架投影附近取样，可能包含背景和遮挡。' + local : undefined}
        >
          {reading}
          {local && <span className="ss-region">局部估算 · {local}</span>}
        </small>
      )}
    </div>
  )
}
