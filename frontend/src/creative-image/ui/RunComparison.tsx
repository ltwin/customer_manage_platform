import { useLayoutEffect, useRef, useState } from 'react'
import { Columns2, X } from 'lucide-react'
import { issueImageTileTickets } from '../api.ts'
import { ImageCompositor, type CompositorScene, type ViewportCamera } from '../engine/compositor.ts'
import type { ImageGpuDevice } from '../engine/device.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { zoomComparison } from '../state/runChanges.ts'

type Props = {
  label: string
  scene: CompositorScene
  account: string
  live: ImageCompositor
  gpu: ImageGpuDevice
  pool: TileWorkerPool
  viewport: HTMLElement
  original: ViewportCamera
  onClose: () => void
}

// The editor stays mounted. Only its presentation camera and canvas width
// change temporarily. Keep the live worker epoch, selection and history.
export function RunComparison({ label, scene, account, live, gpu, pool, viewport, original, onClose }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const mirror = useRef<ImageCompositor | null>(null)
  const [split, setSplit] = useState(false)
  const [current, setCurrent] = useState(false)
  const [camera, setCamera] = useState(original)
  const pan = useRef<{ pointer: number; x: number; y: number; camera: ViewportCamera } | null>(null)
  useLayoutEffect(() => {
    const dialog = modal.current!
    const other = new ImageCompositor({ gpu, pool, canvas: canvas.current!, accountID: account,
      resolveTickets: async (ids, signal) => new Map((await issueImageTileTickets(ids, signal)).map(t => [t.tile_id, t.url])) })
    mirror.current = other
    other.setScene(scene)
    dialog.showModal()
    const measure = () => {
      const { left, top, width, height } = viewport.getBoundingClientRect()
      Object.assign(dialog.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' })
      live.scheduleRender()
      other.scheduleRender()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    window.addEventListener('resize', measure)
    const reset = () => setCurrent(false)
    window.addEventListener('blur', reset)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('blur', reset)
      dialog.close()
      other.dispose()
      mirror.current = null
      delete viewport.dataset.comparing
      live.setCamera(original)
      live.scheduleRender()
      viewport.focus({ preventScroll: true })
    }
  }, [account, gpu, live, original, pool, scene, viewport])
  useLayoutEffect(() => {
    viewport.dataset.comparing = split ? 'split' : 'single'
    const other = mirror.current!
    const dialog = modal.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = dialog.getBoundingClientRect()
      setCamera(c => zoomComparison(c, e.clientX - r.left, e.clientY - r.top, r.width, r.height, split, Math.exp(-e.deltaY * .004)))
    }
    dialog.addEventListener('wheel', wheel, { passive: false })
    live.scheduleRender()
    other.scheduleRender()
    return () => dialog.removeEventListener('wheel', wheel)
  }, [split, viewport, live])
  useLayoutEffect(() => {
    live.setCamera(camera)
    mirror.current!.setCamera(camera)
  }, [live, camera])
  return <dialog className="cc-run-comparison" ref={modal} aria-label="本轮改动对比" aria-modal="true"
    data-split={split} data-current={current} onCancel={e => { e.preventDefault(); onClose() }}
    onKeyDown={e => {
      if (e.code === 'Space' && !split) { e.preventDefault(); setCurrent(true) }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') e.preventDefault()
    }} onKeyUp={e => { if (e.code === 'Space') setCurrent(false) }}>
    <canvas ref={canvas} aria-label={label} />
    <div className="cc-run-pan" onPointerDown={e => {
      e.currentTarget.setPointerCapture(e.pointerId)
      pan.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, camera }
    }} onPointerMove={e => {
      const p = pan.current
      if (p?.pointer === e.pointerId) setCamera({ ...p.camera, panX: p.camera.panX + e.clientX - p.x, panY: p.camera.panY + e.clientY - p.y })
    }} onLostPointerCapture={() => { pan.current = null }} />
    <div className="cc-run-labels">{split && <span>当前</span>}<span>{current ? '当前' : label}</span></div>
    <div className="cc-run-controls">
      <button className="btn is-icon" aria-label="退出对比" onClick={onClose}><X size={15} /></button>
      <span>{Number((camera.zoom * 100).toFixed(1))}%</span>
      {!split && <button className="btn is-compact" title="按住空格键也可瞬切"
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); setCurrent(true) }}
        onLostPointerCapture={() => setCurrent(false)}>按住看当前</button>}
      <button className="btn is-compact" aria-pressed={split} onClick={() => { setCurrent(false); setSplit(!split) }}>
        <Columns2 size={14} /> 并排</button>
    </div>
  </dialog>
}
