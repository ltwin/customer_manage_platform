import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { ACESFilmicToneMapping, PCFShadowMap, PerspectiveCamera, SRGBColorSpace } from 'three'
import type { ViewportSession } from '../creative-scene/viewportSession.ts'
import type { SceneGPU } from '../creative-scene/render/gpu.ts'
import { ViewOutput } from '../creative-scene/render/canvasTarget.ts'
import { docToView } from '../creative-scene/space.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { prepareStudio } from '../shootpose/studio.ts'
import { TileBatch } from './stripWorker.ts'
import { poseViewport, unifiedStudio } from '../shootbinding/version.ts'
import { loadSet, StudioScene } from './StudioScene.ts'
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
  delete to.dataset.composition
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

// A single scratch target serves the saved framings. It borrows the live
// device for the synchronous draw only. The saved pose has its own scene.
function composition(gpu: SceneGPU, draw: () => void) {
  const output = gpu.cache('strip-composition', () => new ViewOutput(document.createElement('canvas')))
  output.run(gpu, () => {
    const r = gpu.renderer
    const was = [
      r.outputColorSpace,
      r.toneMapping,
      r.toneMappingExposure,
      r.shadowMap.enabled,
      r.shadowMap.type,
    ] as const
    try {
      r.outputColorSpace = SRGBColorSpace
      r.toneMapping = ACESFilmicToneMapping
      r.toneMappingExposure = 1.08
      r.shadowMap.enabled = true
      r.shadowMap.type = PCFShadowMap
      draw()
    } finally {
      ;[r.outputColorSpace, r.toneMapping, r.toneMappingExposure, r.shadowMap.enabled, r.shadowMap.type] = was
    }
  })
}

class Strip {
  private stage?: ViewportSession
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
    if (!this.ready || this.pressed || this.job || document.hidden || !this.next()) return
    if (poseViewport) {
      for (const [marker, tile] of this.visible) {
        if (tile.dataset.ready || tile.dataset.composition || !tile.isConnected) continue
        this.timer = window.setTimeout(() => void this.compose(marker, tile), 90)
        return
      }
    }
    this.timer = window.setTimeout(() => void this.render(), 1500)
  }
  // Show a missing framing quickly, one visible tile at a time. Use the same
  // warm workbench device as the main view, but evaluate the recorded shot in
  // its own display scene. Never change live poses or cache a draft as GI.
  private async compose(m: Marker, tile: HTMLCanvasElement) {
    if (this.job || this.pressed || document.hidden || this.visible.get(m) !== tile) return
    const { signal } = (this.job = new AbortController())
    try {
      await drawComposition(this.doc, m.frame, m.camera_object_id ?? '', tile, this.stage, side, signal,
        () => tile.isConnected && !tile.dataset.ready && this.visible.get(m) === tile)
      if(signal.aborted || !tile.isConnected || tile.dataset.ready || this.visible.get(m) !== tile) return
      tile.dataset.composition = 'clay'
      tile.title = '白模构图 · 静置后细化光影'
    } catch {
      // A missing model or unsupported camera must not stall the strip.
      // The normal render below owns retry/error presentation.
      if (!signal.aborted) tile.dataset.composition = 'unavailable'
    } finally {
      this.job = undefined
      this.schedule()
    }
  }
  listen(stage?: ViewportSession) {
    this.stage = stage
    const stop = (event: Event) => {
      if (event.type === 'pointerdown') this.pressed = true
      else if (event.type !== 'wheel' && event.type !== 'keydown') this.pressed = false
      this.cancel()
      this.schedule()
    }
    const events = ['pointerdown', 'pointerup', 'pointercancel', 'blur', 'wheel', 'keydown', 'visibilitychange']
    for (const event of events) window.addEventListener(event, stop, { capture: true, passive: true })
    return () => {
      for (const event of events) window.removeEventListener(event, stop, true)
      this.cancel()
      this.pressed = false
      if (this.stage === stage) this.stage = undefined
    }
  }
  // Only the visible, missing shots need work. One reusable device for the
  // whole idle batch, never one full-size render per tile. Yield to any input.
  private async render() {
    if (this.job || this.pressed || document.hidden) return
    const { signal } = (this.job = new AbortController())
    const doc = this.doc
    let shooter: Shooter | undefined
    const batch = unifiedStudio ? new TileBatch(signal) : undefined
    try {
      for (let m = this.next(); m && !signal.aborted; m = this.next()) {
        const item = this.visible.get(m)!
        try {
          if (!m.camera_object_id) throw Error('机位不可用')
          const snapshot = evaluateAt(doc.scene, m.frame)
          const scene = { ...snapshot, render: { ...snapshot.render, engine: 'realtime_gi' as const } }
          const framing = cameraFraming(scene, m.camera_object_id, side)
          if ('error' in framing) throw Error(framing.error)
          const issue = bindingProblem(snapshot)
          if (issue) throw Error(issue)
          await loadModels(scene, doc.models)
          if (signal.aborted) break
          let blob = await batch?.take(scene, doc.models, framing)
          if (signal.aborted) break
          if (blob) item.dataset.via = 'worker'
          else {
            if (shooter) await shooter.setScene(scene)
            else shooter = await openShooter(scene, doc.models, 'lit')
            if (signal.aborted) break
            blob = await shooter.shoot(framing, {
              kind: 'lit',
              type: 'image/png',
              depthOfField: framing.depthOfField,
              use: 'view',
              signal,
            })
            await shooter.confirm()
          }
          if (signal.aborted) break
          const bitmap = await createImageBitmap(blob)
          try {
            if (signal.aborted || this.visible.get(m) !== item) continue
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
      batch?.close()
      shooter?.close()
      this.job = undefined
      this.schedule()
    }
  }
}

export function pauseStrip(doc: SceneDocument, busy: boolean) {
  sheet(doc).settle(!busy)
}
export function observeStrip(doc: SceneDocument, stage?: ViewportSession) {
  return sheet(doc).listen(stage)
}

// Registered by the photography extension. The thumbnail uses the same
// authored scene, actor bindings and optics, never the currently open view.
async function drawComposition(
  doc: SceneDocument, frame:number, cameraID:string, tile:HTMLCanvasElement,
  stage:ViewportSession|undefined,sideLength:number,signal:AbortSignal,current:()=>boolean,
){
  let display:StudioScene|undefined
  try{
      const id = cameraID
      if (!id) throw Error('机位不可用')
      const saved = evaluateAt(doc.scene, frame)
      const framing = cameraFraming(saved, id, sideLength)
      if ('error' in framing || bindingProblem(saved)) throw Error('分镜暂不可用')
      await loadSet(saved, doc.models)
      const live = stage?.device.getState()?.gpu
      const shared = live?.backend === 'webgpu'
      const gpu = shared ? live : await prepareStudio()
      if (signal.aborted || !current()) return
      const c = new PerspectiveCamera(framing.fov, framing.width / framing.height, framing.near, framing.far)
      const inverse = docToView.clone().invert()
      c.position.fromArray(framing.position).applyQuaternion(inverse)
      c.quaternion.fromArray(framing.quaternion).premultiply(inverse)
      c.updateMatrixWorld(true)
      const actor = saved.objects.find((o) => o.model && o.pose)?.id ?? id
      const view = new StudioScene(tile, doc.models)
      display = view
      const draw = () =>
        view.draw(
          gpu,
          saved,
          c,
          {
            world: worldOf(saved.objects),
            actor,
            camera: id,
            helper: false,
            grid: false,
            ink: false,
            solo: '',
            active: '',
          },
          framing.width,
          framing.height,
        )
      if (shared) composition(gpu, draw)
      else draw()

  }finally{ display?.dispose() }
}
export async function composeShotPreview(doc:SceneDocument,stage:ViewportSession|undefined,signal:AbortSignal){
  const frame=doc.shot_frame
  if(!frame || frame.missing)throw Error('取景相机已移除')
  await prepareAttached(doc)
  signal.throwIfAborted()
  const tile=document.createElement('canvas')
  await drawComposition(doc,frame.frame,frame.camera_object_id,tile,stage,320,signal,()=>true)
  signal.throwIfAborted()
  return tile.toDataURL('image/jpeg',0.88)
}
