import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Redo2, Undo2 } from 'lucide-react'
import type { ViewportCamera } from '../engine/compositor.ts'
import type { ReviewTile } from '../state/pixelReview.ts'
import { preparePixelReview, type LocalReviewPreview, type ReviewInput } from '../state/pixelReviewSession.ts'
import { ValueControl } from './ValueControl.tsx'
import './pixelReview.css'

export type { PixelReviewPlan } from '../state/pixelReview.ts'
type Review = Awaited<ReturnType<typeof preparePixelReview>>
type Props = ReviewInput & {
  camera: ViewportCamera
  renderPreview: (result: LocalReviewPreview, onReady: (ready: boolean) => void) => ReactNode
  disabled: boolean
  onApply: (result: Awaited<ReturnType<Review['stage']>>) => Promise<boolean>
}
const message = (e: unknown) => e instanceof Error ? e.message : '局部合并未完成，请重试'

function paintPlane(ctx: CanvasRenderingContext2D, scratch: CanvasRenderingContext2D, tile: ReviewTile,
  x: number, y: number, zoom: number) {
  const { width, height, pixels, conflicts } = tile
  const left = Math.round(x), top = Math.round(y)
  const w = Math.round(x + width * zoom) - left, h = Math.round(y + height * zoom) - top
  if (left + w <= 0 || top + h <= 0 || left >= ctx.canvas.width || top >= ctx.canvas.height) return
  const plane = scratch.createImageData(width, height)
  for (let k = 0; k < pixels.length; k++) if (conflicts[k]) {
    const v = pixels[k]!
    plane.data[4 * k] = 255 - v
    plane.data[4 * k + 1] = 40 + v * .72
    plane.data[4 * k + 2] = 64 + v * .72
    plane.data[4 * k + 3] = 145
  }
  scratch.putImageData(plane, 0, 0)
  ctx.clearRect(left, top, w, h)
  ctx.drawImage(scratch.canvas, 0, 0, width, height, left, top, w, h)
}

export function PixelReview({ tabID, pixel, binding, state, pool, manifests, camera, disabled, onApply, delegate, selection, renderPreview }: Props) {
  const [review, setReview] = useState<Review>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [previewReady, setPreviewReady] = useState(false)
  const [preview, setPreview] = useState<LocalReviewPreview>()
  const [keep, setKeep] = useState(!!delegate && !!selection)
  const [diameter, setDiameter] = useState(48)
  const [history, setHistory] = useState({ undo: false, redo: false })
  const canvas = useRef<HTMLCanvasElement>(null)
  const ring = useRef<HTMLSpanElement>(null)
  const pointer = useRef<number | null>(null)
  const activeReview = useRef<Review | undefined>(undefined)
  // The user may close the dialog, switch views or receive an update
  // while tiles are staging. A late upload must never submit a decision.
  useLayoutEffect(() => {
    activeReview.current = disabled ? undefined : review
    return () => { activeReview.current = undefined }
  }, [disabled, review])
  const redraw = useRef<() => void>(() => {})
  const { width, height } = state.canvas
  const { zoom, panX, panY } = camera
  const { account, document: documentID, canvasID, nodeID, revision, layerID, face, sessionID } = binding

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const frame = { account, document: documentID, canvasID, nodeID, revision, layerID, face, sessionID }
    setError('')
    setNotice('')
    setReview(undefined)
    setPreview(undefined)
    setHistory({ undo: false, redo: false })
    setBusy(false)
    pointer.current = null
    void preparePixelReview({ delegate, selection, tabID, pixel, binding: frame, state, pool, manifests }, signal).then(result => {
      if (signal.aborted) return
      try {
        const json = sessionStorage.getItem(result.key)
        if (json) {
          result.mask.restore(json)
          setHistory({ undo: !!result.mask.past.length, redo: false })
          setNotice('已恢复本页的涂抹草稿')
        }
      } catch { setNotice('本页的涂抹草稿不可用，请重新核对') }
      setReview(result)
    }).catch(e => { if (!signal.aborted) setError(message(e)) })
    return () => controller.abort()
  }, [account, tabID, delegate, selection, documentID, canvasID, nodeID, revision, layerID, face, sessionID, pixel, state, pool, manifests, attempt])

  useLayoutEffect(() => {
    const surface = canvas.current!
    const ctx = surface.getContext('2d')!
    const buffer = document.createElement('canvas')
    buffer.width = buffer.height = 512
    const scratch = buffer.getContext('2d')!
    const draw = (all: boolean) => {
      const scale = window.devicePixelRatio || 1
      if (all) {
        surface.width = Math.round(surface.clientWidth * scale)
        surface.height = Math.round(surface.clientHeight * scale)
        ctx.imageSmoothingEnabled = zoom < 1
      }
      if (!review) return
      const tiles = all ? review.mask.tiles.values() : review.mask.dirty
      for (const tile of tiles) paintPlane(ctx, scratch, tile,
        surface.width / 2 + (panX + (tile.x - width / 2) * zoom) * scale,
        surface.height / 2 + (panY + (tile.y - height / 2) * zoom) * scale, zoom * scale)
      review.mask.dirty.clear()
    }
    let animation = 0
    redraw.current = () => {
      if (!animation) animation = requestAnimationFrame(() => { animation = 0; draw(false) })
    }
    draw(true)
    const observer = new ResizeObserver(() => draw(true))
    observer.observe(surface)
    return () => { cancelAnimationFrame(animation); observer.disconnect() }
  }, [review, zoom, panX, panY, width, height])

  const blocked = busy || disabled || !review || !!preview
  const hasMask = !!review?.mask.tiles.size
  const save = () => {
    if (!review) return
    const { mask, key } = review
    setHistory({ undo: !!mask.past.length, redo: !!mask.future.length })
    try {
      if (mask.past.length) sessionStorage.setItem(key, JSON.stringify(mask.past))
      else sessionStorage.removeItem(key)
      setNotice('')
    } catch { setNotice('本页无法暂存涂抹，请保持对比窗口开启') }
    redraw.current()
  }
  const moveHistory = (redo: boolean) => {
    if (!review || blocked || pointer.current !== null) return
    review.mask.history(redo)
    save()
  }
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.isComposing || e.altKey) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        e.stopPropagation()
        moveHistory(e.shiftKey)
      } else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        e.preventDefault()
        e.stopPropagation()
        setDiameter(d => Math.max(1, Math.min(512, d + (e.code === 'BracketLeft' ? -1 : 1) * (d < 20 ? 1 : 5))))
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  })
  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left, y = event.clientY - rect.top
    Object.assign(ring.current!.style, { display: 'block', left: x + 'px', top: y + 'px' })
    return {
      x: width / 2 + (x - rect.width / 2 - panX) / zoom,
      y: height / 2 + (y - rect.height / 2 - panY) / zoom,
    }
  }
  const showResult = async () => {
    if (preview) { setPreview(undefined); return }
    if (!review || blocked || pointer.current !== null) return
    setBusy(true)
    setError('')
    try {
      setPreviewReady(false)
      const result = await review.preview()
      if (activeReview.current === review) setPreview(result)
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  const apply = async () => {
    if (!review || busy || disabled || pointer.current !== null || (delegate && (!preview || !previewReady))) return
    setBusy(true)
    setError('')
    try {
      const result = await review.stage()
      if (activeReview.current !== review) return
      if (await onApply(result)) {
        try { sessionStorage.removeItem(review.key) } catch { /* already adopted */ }
      }
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  const size = Math.max(3, diameter * zoom)
  return <div className="cc-pixel-review">
    <canvas ref={canvas} aria-label="涂抹冲突区域" data-ready={hasMask && !blocked}
      onPointerDown={e => {
        if (blocked || !hasMask || pointer.current !== null || e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        pointer.current = e.pointerId
        review!.mask.begin(point(e), diameter, e.altKey ? !keep : keep)
        redraw.current()
      }}
      onPointerMove={e => {
        if (!review || blocked || !hasMask) return
        const p = point(e)
        if (pointer.current !== e.pointerId) return
        review.mask.move(p)
        redraw.current()
      }}
      onPointerLeave={() => { ring.current!.style.display = 'none' }}
      onPointerUp={e => {
        if (pointer.current !== e.pointerId || !review) return
        review.mask.move(point(e))
        pointer.current = null
        if (review.mask.end()) save()
      }}
      onLostPointerCapture={e => {
        if (pointer.current !== e.pointerId) return
        pointer.current = null
        if (review?.mask.end()) save()
      }} />
    {preview && <div className="cc-pixel-composite">{renderPreview(preview, setPreviewReady)}</div>}
    <span hidden={!!preview} className="cc-pixel-ring" ref={ring} style={{ width: size, height: size }} />
    <div className="cc-pixel-controls">
      {error && <span role="alert">{error}</span>}
      {!review && (error ? <button className="btn is-compact" onClick={() => setAttempt(t => t + 1)}>重试</button> :
        <span role="status">正在核对重叠像素…</span>)}
      {review && <>
        <span role="status">{preview ? previewReady ? '合并预览 · 尚未修改原图' : '正在载入合并预览…' : notice || (delegate ?
          !hasMask ? '没有可授权的重叠区域，请关闭对比后拒绝请求。' :
          (selection ? '已限定在当前选区，保留羽化。' : '') + '涂入青色采用候选，用「涂回当前」排除眼睛等区域。' :
          !review.conflictPixels ? '没有重叠像素，可直接合并' : hasMask ?
            '红色保留当前，青色采用候选。其余改动自动合并。' : '画幅外的冲突保留当前像素')}</span>
        <div>
          {hasMask && !preview && <>
            <button type="button" disabled={blocked} className="btn is-compact" aria-pressed={!keep}
              onClick={() => setKeep(false)}>涂入候选</button>
            <button type="button" disabled={blocked} className="btn is-compact" aria-pressed={keep}
              onClick={() => setKeep(true)}>涂回当前</button>
            <ValueControl label="笔尖" value={diameter} unit="px" min={1} max={512}
              onChange={setDiameter} disabled={blocked} />
            <button type="button" className="btn is-icon" aria-label="撤销涂抹" disabled={blocked || !history.undo}
              onClick={() => moveHistory(false)}><Undo2 size={15} /></button>
            <button type="button" className="btn is-icon" aria-label="重做涂抹" disabled={blocked || !history.redo}
              onClick={() => moveHistory(true)}><Redo2 size={15} /></button>
          </>}
          <button type="button" className="btn is-compact" disabled={busy || disabled || (!!delegate && !hasMask)}
            onClick={() => void showResult()}>{preview ? '返回范围' : '预览合并'}</button>
          {(!delegate || preview) &&
            <button type="button" className="btn btn-primary is-compact" disabled={busy || disabled || (!!preview && !previewReady)} onClick={() => void apply()}>
              {busy ? '正在提交…' : delegate ? '授权本次合并' : '应用合并'}</button>}
        </div>
      </>}
    </div>
  </div>
}
