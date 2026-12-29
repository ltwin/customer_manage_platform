import type { SceneDocument, Marker } from '../creative-scene/api.ts'
import { cameraFraming } from '../creative-scene/host/framing.ts'
import { loadModels } from '../creative-scene/host/loadModels.ts'
import { openShooter, type Shooter } from '../creative-scene/host/render.ts'
import { evaluateAt } from '../creative-scene/timeline/evaluate.ts'
import { bindingProblem } from '../creative-scene/rig/attachmentRuntime.ts'

// The sheet belongs to the immutable, saved document. A fitting trial, solo
// light or unsaved pose must never replace a saved shot in the strip.
const sheets = new WeakMap<SceneDocument, Strip>()
const side = 192
export function sheet(doc: SceneDocument) {
  let value = sheets.get(doc)
  if (!value) {
    value = new Strip(doc)
    sheets.set(doc, value)
  }
  return value
}
function copy(from: HTMLCanvasElement | ImageBitmap, to: HTMLCanvasElement) {
  const scale = Math.min(side / Math.max(from.width, from.height), 1)
  to.width = Math.max(1, Math.round(from.width * scale))
  to.height = Math.max(1, Math.round(from.height * scale))
  const ctx = to.getContext('2d')
  if (!ctx) return
  ctx.drawImage(from, 0, 0, to.width, to.height)
  to.removeAttribute('title')
  to.dataset.ready = 'true'
}
export function rememberFrame(doc: SceneDocument, id: string, canvas: HTMLCanvasElement) {
  const strip = sheet(doc)
  if (strip.has(id)) return
  // WebGPU presents at frame end. Copy while the last settled frame is still
  // attached, without encoding or reading pixels back from the live view.
  const out = document.createElement('canvas')
  copy(canvas, out)
  if (out.dataset.ready) strip.put(id, out)
}

class Strip {
  private readonly doc: SceneDocument
  private readonly frames = new Map<string, HTMLCanvasElement>()
  private readonly visible = new Map<Marker, HTMLCanvasElement>()
  private timer = 0
  private ready = false
  private pressed = false
  private job?: AbortController
  constructor(doc: SceneDocument) {
    this.doc = doc
  }
  has(id: string) {
    return this.frames.has(id)
  }
  put(id: string, image: HTMLCanvasElement) {
    if (this.frames.size >= 48 && !this.has(id)) this.frames.delete(this.frames.keys().next().value!)
    this.frames.set(id, image)
    for (const [m, c] of this.visible) if (m.id === id) copy(image, c)
  }
  attach(m: Marker, canvas: HTMLCanvasElement) {
    const hit = this.frames.get(m.id)
    if (hit) copy(hit, canvas)
    this.visible.set(m, canvas)
    this.schedule()
    return () => {
      this.visible.delete(m)
      if (!this.visible.size) this.cancel()
    }
  }
  private next() {
    for (const [m, c] of this.visible) if (!c.dataset.ready && c.isConnected) return m
  }
  settle(ready: boolean) {
    this.ready = ready
    if (ready) this.schedule()
    else this.cancel()
  }
  private cancel() {
    clearTimeout(this.timer)
    this.job?.abort()
  }
  private schedule() {
    clearTimeout(this.timer)
    if (this.ready && !this.pressed && !this.job && !document.hidden && this.next())
      this.timer = window.setTimeout(() => void this.render(), 1500)
  }
  listen() {
    const stop = (event: Event) => {
      if (event.type === 'pointerdown') this.pressed = true
      else if (event.type !== 'wheel' && event.type !== 'keydown') this.pressed = false
      this.cancel()
      this.schedule()
    }
    const events = [
      'pointerdown',
      'pointerup',
      'pointercancel',
      'blur',
      'wheel',
      'keydown',
      'visibilitychange',
    ]
    for (const event of events) window.addEventListener(event, stop, { capture: true, passive: true })
    return () => {
      for (const event of events) window.removeEventListener(event, stop, true)
      this.cancel()
      this.pressed = false
    }
  }
  // Only the visible, missing shots need work. One reusable device for the
  // whole idle batch, never one full-size render per tile. Yield to any input.
  private async render() {
    if (this.job || this.pressed || document.hidden) return
    const { signal } = (this.job = new AbortController())
    const doc = this.doc
    let shooter: Shooter | undefined
    try {
      for (let m = this.next(); m && !signal.aborted; m = this.next()) {
        const item = this.visible.get(m)!
        try {
          if (!m.camera_object_id) throw Error('机位不可用')
          const snapshot = evaluateAt(doc.scene, m.frame)
          const scene = { ...snapshot, render: { ...snapshot.render, engine: 'realtime_gi' as const } }
          const framing = cameraFraming(scene, m.camera_object_id, side)
          if ('error' in framing) throw Error(framing.error)
          const issue = bindingProblem(scene)
          if (issue) throw Error(issue)
          await loadModels(scene, doc.models)
          if (signal.aborted) break
          if (shooter) await shooter.setScene(scene)
          else shooter = await openShooter(scene, doc.models, 'lit')
          if (signal.aborted) break
          const blob = await shooter.shoot(framing, {
            kind: 'lit',
            type: 'image/png',
            depthOfField: framing.depthOfField,
            use: 'view',
            signal,
          })
          await shooter.confirm()
          if (signal.aborted) break
          const bitmap = await createImageBitmap(blob)
          try {
            if (!this.has(m.id)) {
              const small = document.createElement('canvas')
              copy(bitmap, small)
              if (!small.dataset.ready) throw Error('无法读取监看')
              this.put(m.id, small)
            } else copy(this.frames.get(m.id)!, item)
          } finally {
            bitmap.close()
          }
        } catch (e) {
          if (signal.aborted) break
          item.dataset.ready = 'failed'
          item.title = (e as Error).message
          shooter?.close()
          shooter = undefined
        }
      }
    } finally {
      shooter?.close()
      this.job = undefined
      this.schedule()
    }
  }
}

export function pauseStrip(doc: SceneDocument, busy: boolean) {
  sheet(doc).settle(!busy)
}
export function observeStrip(doc: SceneDocument) {
  return sheet(doc).listen()
}
