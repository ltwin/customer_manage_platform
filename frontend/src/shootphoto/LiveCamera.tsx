import { frameBudget, type Preference } from './previewBudget.ts'
import { rememberFrame } from './stripFrames.ts'
import { meterFrame, scopePixels } from './meterFrame.ts'
import { onImageShown } from '../creative-scene/materials/images.ts'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { createPortal } from 'react-dom'
import {
  Component,
  createContext,
  useContext,
  useState,
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react'
import { PerspectiveCamera, type Camera, type Scene } from 'three'
import { useStore } from 'zustand'
import { ViewOutput } from '../creative-scene/render/canvasTarget.ts'
import type { ViewportSession, ViewDevice } from '../creative-scene/viewportSession.ts'
import type { SceneGPU } from '../creative-scene/render/gpu.ts'
import type { SceneDocument, EvaluatedScene } from '../creative-scene/api.ts'
import { Lighting } from '../creative-scene/objects/Lighting.tsx'
import { SceneObjects } from '../creative-scene/objects/SceneObjects.tsx'
import { createRenderer, gpuOf } from '../creative-scene/render/gpu.ts'
import { SceneRenderer } from '../creative-scene/render/sceneRenderer.ts'
import { cameraFraming } from '../creative-scene/host/framing.ts'
import { evaluateAt } from '../creative-scene/timeline/evaluate.ts'
import { frameExposure } from '../creative-scene/render/litLook.ts'
import { sceneLux, sceneLowSun } from '../creative-scene/world/exposure.ts'
import { viewportRenderCapability } from '../creative-scene/render/capability.ts'
import { lightStatus } from '../shootstudio/light.ts'

export type LivePicture = {
  doc: SceneDocument
  status: ReturnType<typeof lightStatus>
  histogram?: string
  pixels?: ImageData
}
type Props = {
  stage?: ViewportSession
  token?: object
  snapshot?: EvaluatedScene
  doc: SceneDocument
  mode: Preference
  proofDoc?: SceneDocument
  moving: boolean
  scope?: boolean
  histogram: boolean
  complete: (picture?: LivePicture) => void
  fail: (error: string) => void
}
const empty = new Set<string>()
const overlays = { aside: () => [], top: () => [] }
class CameraBoundary extends Component<{ children: ReactNode; fail: Props['fail'] }, { broken: boolean }> {
  state = { broken: false }
  static getDerivedStateFromError() {
    return { broken: true }
  }
  componentDidCatch(error: Error) {
    this.props.fail(error.message)
  }
  render() {
    return this.state.broken ? null : this.props.children
  }
}

// The visible camera is a view of the working scene, never an export. Giving the
// renderer empty overlay layers selects the incremental viewport path without gizmos.
type Driver = {
  gpu: SceneGPU
  canvas: HTMLCanvasElement
  scene: Scene
  camera: Camera
  invalidate: () => void
  size: { width: number; height: number }
  target?: ViewOutput
}
function Feed(props: Props & { snapshot: EvaluatedScene }) {
  const { gl, scene, camera, invalidate, size } = useThree()
  const draw = useFeed(props, { gpu: gpuOf(gl), canvas: gl.domElement, scene, camera, invalidate, size })
  useFrame(draw, 1)
  return null
}
function useFeed(
  {
    snapshot,
    proofDoc,
    doc,
    moving,
    mode,
    complete,
    fail,
    histogram,
    scope,
  }: Props & { snapshot: EvaluatedScene },
  { gpu, canvas, scene, camera, invalidate, size, target }: Driver,
) {
  const errorHandler = useRef(fail)
  useLayoutEffect(() => {
    errorHandler.current = fail
  }, [fail])
  const renderer = useRef<SceneRenderer | null>(null)
  const draw = useRef({ count: 0, reset: true, done: false, changed: 0, key: '' })
  // The completed image belongs to this camera's GPU history. It may resume
  // only if a fresh submission sees the same input *and* trace resources.
  const settled = useRef<{ key: string; stamp: string } | null>(null)
  const timings = useRef({ ms: 12, last: -Infinity, inFlight: false, queued: false })
  const budget = useRef(frameBudget(mode, 12, 0, 1))
  const lens = useMemo(
    () => cameraFraming(snapshot, doc.scene.timeline.markers[0].camera_object_id!),
    [snapshot, doc],
  )
  const visible = useRef(true)
  const timer = useRef(0)
  useLayoutEffect(() => {
    let alive = true
    const wake = () => {
      if (!alive || !visible.current || document.hidden || !canvas.isConnected) return
      invalidate()
    }
    const r = new SceneRenderer(gpu, scene, camera, overlays, wake, !!target)
    renderer.current = r
    const observer = new IntersectionObserver(([entry]) => {
      visible.current = entry.isIntersecting
      if (visible.current) wake()
    })
    observer.observe(canvas)
    settled.current = null
    const stopImages = onImageShown(() => {
      settled.current = null
      const d = draw.current
      d.count = 0
      d.done = false
      d.reset = true
      wake()
    })
    document.addEventListener('visibilitychange', wake)
    void gpu.lost.then((e) => {
      if (alive && !target) errorHandler.current(e.message)
    })
    return () => {
      alive = false
      clearTimeout(timer.current)
      observer.disconnect()
      stopImages()
      document.removeEventListener('visibilitychange', wake)
      renderer.current = null
      r.dispose()
    }
  }, [canvas, gpu, scene, camera, invalidate, target])
  useLayoutEffect(() => {
    budget.current = frameBudget(
      mode,
      timings.current.ms,
      Math.max(size.width, size.height),
      window.devicePixelRatio || 1,
    )
  }, [mode, size.width, size.height, moving])
  useLayoutEffect(() => {
    if ('error' in lens) {
      fail(lens.error)
      return
    }
    if (!moving) complete(undefined)
    const c = camera as PerspectiveCamera
    c.fov = lens.fov
    c.near = lens.near
    c.far = lens.far
    c.aspect = lens.width / lens.height
    c.position.fromArray(lens.position)
    c.quaternion.fromArray(lens.quaternion)
    c.updateProjectionMatrix()
    c.updateMatrixWorld()
    clearTimeout(timer.current)
    // Never serialize the working document in the input loop. Reopening
    // builds new immutable objects, so compare values once at rest.
    const key =
      target && !moving
        ? JSON.stringify([
            doc.id,
            doc.shot_id,
            doc.generation,
            doc.revision,
            doc.models,
            doc.scene,
            mode,
            histogram,
            scope,
            size.width,
            size.height,
            budget.current.steady,
          ])
        : ''
    if (!key || settled.current?.key !== key) settled.current = null
    draw.current = { count: 0, reset: !settled.current, done: false, changed: performance.now(), key }
    invalidate()
  }, [
    camera,
    lens,
    size.width,
    size.height,
    moving,
    histogram,
    scope,
    invalidate,
    fail,
    mode,
    complete,
    doc,
    target,
  ])
  const paint = () => {
    const r = renderer.current
    if (!r || !canvas.isConnected || 'error' in lens || document.hidden || !visible.current) return
    const t = timings.current
    const d = draw.current
    const plan = budget.current
    // No second submission until the device has drained the preceding frame.
    // A queued wake-up reads the latest React snapshot, never a captured draft.
    if (t.inFlight) {
      t.queued = true
      return
    }
    const now = performance.now()
    const delay = moving ? t.last + plan.interval - now : 0
    clearTimeout(timer.current)
    if (delay > 1) {
      timer.current = window.setTimeout(invalidate, delay)
      return
    }
    try {
      const proxy = moving && plan.freezeIndirect
      const ratio = moving ? plan.active : plan.steady
      const pixel = Math.min(ratio, 1)
      canvas.dataset.quality = proxy ? 'direct' : moving ? 'moving' : 'still'
      gpu.advanceFrame()
      const shown = r.render(camera, {
        width: Math.max(1, Math.round(size.width)),
        height: Math.max(1, Math.round(size.height)),
        pixelRatio: ratio,
        effectPixelRatio: pixel,
        aoPixelRatio: pixel,
        dof: lens.depthOfField ? (lens.optics ?? null) : null,
        ...frameExposure(snapshot, true, lens.exposure, sceneLux(scene), sceneLowSun(scene)),
        quality: 'interactive',
        engine: 'realtime_gi',
        invalidateHistory: d.reset,
        playing: proxy,
        deferUpgrade: moving,
      })
      t.last = now
      t.inFlight = true
      void gpu.settle().then(
        () => {
          t.inFlight = false
          if (renderer.current !== r) return
          if (shown && !moving && d.count > 2)
            t.ms = t.ms * 0.85 + 0.15 * Math.min(100, performance.now() - now)
          if (t.queued) {
            t.queued = false
            invalidate()
          }
        },
        () => {
          t.inFlight = false
          if (renderer.current === r && !gpu.isLost()) fail('摄影机暂不可用')
        },
      )
      if (!shown) {
        invalidate()
        return
      }
      d.reset = false
      // Briefly holding a light still can refine the low-resolution image,
      // without starting an expensive new shot or racing a subsequent move.
      if (moving) {
        if (!proxy && ++d.count < 4) timer.current = window.setTimeout(invalidate, d.count === 1 ? 150 : 50)
        return
      }
      const trace = r.trace().state
      // A warm-up frame drawing the previous pipeline is not a settled GI
      // frame. Count from the first actual draw with the warmed probes.
      const probes = r.probeStats
      const warming =
        r.upgrading || (trace.state === 'ready' && (!probes?.drawn || (!!target && trace.pending > 0)))
      const status = lightStatus(
        viewportRenderCapability(
          { kind: gpu.backend, compatibility: gpu.compatibility, maxTextureSize: gpu.maxTextureSize },
          trace,
          warming,
          'realtime_gi',
          'realtime_gi',
        ),
      )
      const base = r.trace()
      const stamp =
        status.full && probes?.drawn && !base.maps.pending
          ? [
              probes.serial,
              base.geometryVersion,
              base.lightingVersion,
              base.materialVersion,
              base.handle()?.key,
            ].join('/')
          : ''
      if (
        d.count === 0 &&
        !warming &&
        stamp &&
        settled.current?.stamp === stamp &&
        settled.current.key === d.key
      ) {
        // A newly presented sample of an unchanged, already converged view.
        d.count = r.settleFrames('realtime_gi')
      }
      if ((warming || status.state === 'preparing') && now - d.changed < 15000) d.count = 0
      if (
        ++d.count < r.settleFrames('realtime_gi') ||
        (status.state === 'preparing' && now - d.changed < 15000)
      ) {
        invalidate()
        return
      }
      if (!d.done) {
        d.done = status.state !== 'preparing'
        settled.current = d.done && d.key && stamp ? { key: d.key, stamp } : null
        if (d.done && proofDoc) rememberFrame(proofDoc, doc.scene.timeline.markers[0].id, canvas)
        complete({
          doc,
          status,
          histogram: histogram ? meterFrame(canvas) : undefined,
          pixels: scope ? scopePixels(canvas) : undefined,
        })
      }
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return () => (target ? target.run(gpu, paint) : paint())
}

function CameraCanvas(props: Props) {
  const { doc, fail } = props
  const snapshot = useMemo(() => evaluateAt(doc.scene, doc.scene.timeline.markers[0].frame), [doc])
  const camera = useMemo(() => Object.assign(new PerspectiveCamera(), { manual: true }), [])
  const active = useRef<ReturnType<typeof gpuOf> | null>(null)
  useLayoutEffect(
    () => () => {
      active.current?.dispose()
      active.current = null
    },
    [],
  )
  return (
    <CameraBoundary fail={fail}>
      <Canvas
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
        frameloop="demand"
        linear
        flat
        shadows="percentage"
        dpr={1}
        camera={camera}
        gl={async ({ canvas }) => {
          const el = canvas as HTMLCanvasElement
          el.dataset.live = 'camera'
          el.setAttribute('aria-label', '实时取景')
          const g = await createRenderer({ canvas: el, output: 'pipeline', role: 'preview', alpha: true })
          if (!el.isConnected && !el.closest('[data-camera-parking]')) g.dispose()
          else active.current = g
          return g.renderer
        }}
      >
        <Lighting
          environment={snapshot.environment}
          display="rendered"
          engine="realtime_gi"
          onError={fail}
          hdris={doc.hdris}
        />
        <SceneObjects
          scene={snapshot}
          models={doc.models}
          selected={empty}
          active={null}
          helpers={false}
          interactive={false}
          display="rendered"
          warmLights
        />
        <Feed {...props} snapshot={snapshot} />
      </Canvas>
    </CameraBoundary>
  )
}

// One portal per document. Desks and their UI callbacks can disappear at
// any frame. A detached feed is parked and wakes on the next attachment.
type Outlet = {
  mount: HTMLDivElement
  connect: (slot: HTMLDivElement, props: Props) => void
  disconnect: (slot: HTMLDivElement) => void
}
const Surface = createContext<Outlet | null>(null)
export function EditorCameraSession({ children }: { children: ReactNode }) {
  return <CameraSession retain>{children}</CameraSession>
}
export function CameraSession({ children, retain = false }: { children: ReactNode; retain?: boolean }) {
  const [props, show] = useState<Props | null>(null)
  const [outlet] = useState<Outlet>(() => {
    const mount = document.createElement('div')
    if (retain) mount.dataset.cameraParking = ''
    let current: Props | undefined
    return {
      mount,
      connect(slot, next) {
        if (mount.parentNode !== slot) slot.appendChild(mount)
        current = next
        show({
          ...next,
          complete: (picture) => {
            if (next === current && slot.isConnected) next.complete(picture)
          },
          fail: (error) => {
            if (current && next !== current) return
            if (slot.isConnected) next.fail(error)
            show(null)
          },
        })
      },
      disconnect(slot) {
        if (mount.parentNode !== slot) return
        current = undefined
        mount.remove()
        if (!retain) show(null)
      },
    }
  })
  return (
    <Surface.Provider value={outlet}>
      {children}
      {props &&
        createPortal(
          props.stage ? <SharedSurface {...props} stage={props.stage} /> : <CameraCanvas {...props} />,
          outlet.mount,
        )}
    </Surface.Provider>
  )
}
export const LiveCamera = memo(function LiveCamera(props: Props) {
  const outlet = useContext(Surface)
  const slot = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = slot.current
    if (!outlet || !el) return
    return () => outlet.disconnect(el)
  }, [outlet])
  useLayoutEffect(() => {
    if (slot.current) outlet?.connect(slot.current, props)
  }, [outlet, props])
  return <div ref={slot} />
})

// R3F owns the main canvas. A WebGPU view uses a second swap chain on
// that same renderer, never a second live mesh tree. It may miss an update,
// but can only start a sample after that exact scene is mounted.
function SharedSurface({ stage, ...props }: Props & { stage: ViewportSession }) {
  const device = useStore(stage.device)
  if (!device) return null
  if (device.gpu.backend === 'webgl2') return <CameraCanvas {...props} />
  // A lost device invalidates the canvas configuration, pending submissions
  // and convergence history together. Normal workspace changes keep all three.
  return <SharedCamera key={device.generation} {...props} stage={stage} device={device} />
}
function SharedCamera({ stage, device, ...props }: Props & { stage: ViewportSession; device: ViewDevice }) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null)
  return (
    <CameraBoundary fail={props.fail}>
      <canvas
        ref={setCanvas}
        aria-label="实时取景"
        data-live="camera"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      />
      {canvas && <SharedFeed {...props} stage={stage} device={device} surface={canvas} />}
    </CameraBoundary>
  )
}

function SharedFeed({
  surface,
  device,
  stage,
  ...props
}: Props & { surface: HTMLCanvasElement; device: ViewDevice; stage: ViewportSession }) {
  const { doc } = props
  const [camera] = useState(() => new PerspectiveCamera())
  const [size, resize] = useState(() => ({ width: surface.clientWidth, height: surface.clientHeight }))
  const target = useMemo(() => new ViewOutput(surface), [surface])
  const [clock] = useState(() => {
    let raf = 0
    return {
      run: () => {},
      wake() {
        if (raf || !surface.isConnected || document.hidden) return
        raf = requestAnimationFrame(() => {
          raf = 0
          clock.run()
        })
      },
      stop() {
        cancelAnimationFrame(raf)
        raf = 0
      },
    }
  })
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0)
        resize((old) => (old.width === width && old.height === height ? old : { width, height }))
    })
    ro.observe(surface)
    return () => {
      ro.disconnect()
      clock.stop()
      target.dispose()
    }
  }, [surface, target, clock])
  const refresh = useMemo(() => () => clock.wake(), [clock])
  const snapshot = props.snapshot ?? doc.scene
  const draw = useFeed(
    { ...props, snapshot },
    { gpu: device.gpu, canvas: surface, camera, scene: device.scene, size, invalidate: refresh, target },
  )
  useLayoutEffect(() => {
    clock.run = () => {
      if (!surface.isConnected || !size.width || !size.height || device.gpu.isLost()) return
      if (stage.presented !== props.token) return
      draw()
    }
    const release = stage.subscribeView(() => {
      if (!props.moving) return refresh()
      // This is already the end of an animation frame. A separate rAF can
      // miss every matching revision during a continuous drag. The feed's
      // own interval and GPU fence still limit submissions.
      clock.stop()
      clock.run()
    })
    refresh()
    return () => {
      release()
      clock.run = () => {}
    }
  }, [clock, draw, refresh, props.moving, props.token, stage, size, surface, device])
  return null
}
