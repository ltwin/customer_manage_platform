import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AtSign, ImageOff, ImagePlus, Minus, Plus, X } from 'lucide-react'
import { mediaTicket, pickRendition } from '../../creative-canvas/editor/media.ts'
import { imageReference, startImageDrag, type ImageReference } from '../../creative-canvas/editor/imageTransfer.ts'
import { read, type Content } from '../../creative-canvas/editor/api.ts'

export type ViewImage = { id: string; title: string; name?: string; caption?: string }
export type MaterialActions = {
  place?: (image: ImageReference) => void
  reference?: (image: ImageReference) => void
}

export function ImageActions({ image, actions, close }: {
  image: ImageReference; actions: MaterialActions; close?: () => void
}) {
  return <div className="im-mat-use">
    <button type="button" aria-label={'置入 ' + image.title} title="居中置入为独立图层" disabled={!actions.place}
      onClick={() => { close?.(); actions.place?.(image) }}><ImagePlus size={13} />置入</button>
    {actions.reference && <button type="button" aria-label={'引用 ' + image.title} title="插入助手草稿，发送时附上这张图"
      onClick={() => { close?.(); actions.reference?.(image) }}><AtSign size={13} />引用</button>}
  </div>
}

export function MaterialImage({ id, full = false, onContent }: { id: string; full?: boolean; onContent?: (value: Content) => void }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [visual, setVisual] = useState<{ id: string; url?: string; deferred?: boolean }>()
  useEffect(() => {
    let live = true
    const abort = new AbortController()
    const load = async () => {
      try {
        const ref = await read<Content>('/content-revisions/' + encodeURIComponent(id), abort.signal)
        if (!live) return
        if (ref.kind === 'image' && ref.id === id) onContent?.(ref)
        const media = full ? pickRendition(ref.media, 'original')
          : pickRendition(ref.media, 'thumbnail') ?? pickRendition(ref.media, 'display')
        if (!media || media.role === 'attachment') {
          if (live) setVisual({ id })
          return
        }
        // Generated images can have only an original. Allow a visible 1K
        // sample, but fetch large or unmeasured originals only on explicit open.
        if (!full && media.role === 'original' && (media.byte_size > 2 * 1024 ** 2 ||
            !media.width || !media.height || media.width * media.height > 1536 ** 2)) {
          if (live) setVisual({ id, deferred: true })
          return
        }
        if (!live) return
        const ticket = await mediaTicket(id, media.role, 'display')
        if (live) setVisual({ id, url: ticket.url })
      } catch { if (live) setVisual({ id }) }
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect()
        void load()
      }
    })
    if (ref.current) observer.observe(ref.current)
    return () => { live = false; abort.abort(); observer.disconnect() }
  }, [id, full, onContent])
  return (
    <span ref={ref} className="im-mat-picture">
      {visual?.id !== id ? <span aria-label="载入图片" className="im-mat-wait" /> :
        visual.url ? <img src={visual.url} alt="" draggable={false} onError={() => setVisual({ id })} /> :
        <span role="status" className="im-mat-off"><ImageOff size={16} />{full ? '当前无法查看原图' : visual.deferred ? '点看原图' : '无预览'}</span>}
    </span>
  )
}

export function MaterialViewer({ images, close, actions }: { images: ViewImage[]; close: () => void; actions: MaterialActions }) {
  const modal = useRef<HTMLDialogElement>(null)
  const [zoom, setZoom] = useState<number | null>(null)
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({})
  // Fit is per pane. A numbered zoom compares all originals at the same
  // source-pixel scale, including on high-density displays.
  const dpr = window.devicePixelRatio || 1
  function step(factor: number) {
    const view = modal.current?.querySelector<HTMLElement>('.im-mat-views figure > div')
    const size = images[0] && sizes[images[0].id]
    const fit = view && size ? Math.min(view.clientWidth / size.width, view.clientHeight / size.height) * dpr : 1
    setZoom(Math.max(0.01, Math.min(16, (zoom ?? fit) * factor)))
  }
  useLayoutEffect(() => {
    if (zoom === null) return
    modal.current?.querySelectorAll<HTMLElement>('.im-mat-views figure > div').forEach(view => {
      view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2
      view.scrollTop = (view.scrollHeight - view.clientHeight) / 2
    })
  }, [zoom, sizes])
  useEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  // Let the real viewport and prompt receive the drop. Restore this exact
  // comparison (including zoom) if the drag is cancelled.
  function drag(event: React.DragEvent, image: ImageReference) {
    const dialog = modal.current!
    const frame = requestAnimationFrame(() => dialog.close())
    startImageDrag(event, [image], used => {
      cancelAnimationFrame(frame)
      if (used) close()
      else if (dialog.isConnected && !dialog.open) dialog.showModal()
    })
  }
  return (
    <dialog ref={modal} aria-label="查看工程素材" role="dialog" aria-modal="true" className="im-mat-compare"
      onCancel={e => { e.preventDefault(); close() }}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close() }}>
      <header>
        <strong>{images.length === 1 ? '查看原图' : '对比版本'}</strong>
        <button type="button" aria-pressed={zoom === null} onClick={() => setZoom(null)}>适应</button>
        <button type="button" aria-pressed={zoom === 1} title="原始像素" onClick={() => setZoom(1)}>100%</button>
        <button type="button" aria-label="缩小" disabled={zoom === 0.01} onClick={() => step(0.5)}><Minus size={15} /></button>
        {zoom !== null && zoom !== 1 && <small>{Math.round(zoom * 100)}%</small>}
        <button type="button" aria-label="放大" disabled={zoom === 16} onClick={() => step(2)}><Plus size={15} /></button>
        <button type="button" aria-label="关闭原图" onClick={close}><X size={16} /></button>
      </header>
      <div className="im-mat-views">{images.map(({ id, title, name, caption }, index) => {
        const image = imageReference(id, name ?? title)
        const size = sizes[id]
        const scale = size && zoom !== null ? { width: size.width * zoom / dpr, height: size.height * zoom / dpr } :
          { width: '100%', height: '100%' }
        return <figure key={index + id}>
          <div><div draggable={!!(actions.place || actions.reference)} onDragStart={event => drag(event, image)}
            onLoadCapture={event => {
              const img = event.target
              if (img instanceof HTMLImageElement) {
                setSizes(prev => ({ ...prev, [id]: { width: img.naturalWidth, height: img.naturalHeight } }))
              }
            }} style={scale}><MaterialImage id={id} full /></div></div>
          <figcaption>{title} <small>{caption ?? id.slice(-8)}</small>
            <ImageActions image={image} actions={actions} close={close} />
          </figcaption>
        </figure>
      })}</div>
    </dialog>
  )
}
