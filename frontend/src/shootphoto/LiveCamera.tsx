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
import { PerspectiveCamera } from 'three'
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
function Feed({
  snapshot,
  proofDoc,
  doc,
  moving,
  mode,
  complete,
  fail,
  histogram,
  scope,
}: Props & { snapshot: EvaluatedScene }) {
  const { gl, scene, camera, invalidate, size } = useThree()
  const gpu = gpuOf(gl)
  const errorHandler = useRef(fail)
  useLayoutEffect(() => {
    errorHandler.current = fail
  }, [fail])
  const renderer = useRef<SceneRenderer | null>(null)
  const draw = useRef({ count: 0, reset: true, done: false, changed: 0 })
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
    const canvas = gl.domElement as HTMLCanvasElement
    const wake = () => {
      if (!alive || !visible.current || document.hidden) return
      invalidate()
    }
    const r = new SceneRenderer(gpu, scene, camera, overlays, wake)
    renderer.current = r
    const observer = new IntersectionObserver(([entry]) => {
      visible.current = entry.isIntersecting
      if (visible.current) wake()
    })
    observer.observe(canvas)
    const stopImages = onImageShown(() => {
      const d = draw.current
      d.count = 0
      d.done = false
      d.reset = true
      wake()
    })
    document.addEventListener('visibilitychange', wake)
    void gpu.lost.then((e) => {
      if (alive) errorHandler.current(e.message)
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
  }, [gl, gpu, scene, camera, invalidate])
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
    draw.current = { count: 0, reset: true, done: false, changed: performance.now() }
    invalidate()
  }, [camera, lens, size.width, size.height, moving, histogram, scope, invalidate, fail, mode, complete])
  useFrame(() => {
    const r = renderer.current
    if (!r || 'error' in lens || document.hidden || !visible.current) return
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
      const canvas = gl.domElement as HTMLCanvasElement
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
          if (renderer.current === r) fail('摄影机暂不可用')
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
      const warming = r.upgrading || (trace.state === 'ready' && !r.probeStats?.drawn)
      const status = lightStatus(
        viewportRenderCapability(
          { kind: gpu.backend, compatibility: gpu.compatibility, maxTextureSize: gpu.maxTextureSize },
          trace,
          warming,
          'realtime_gi',
          'realtime_gi',
        ),
      )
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
  }, 1)
  return null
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
          if (!el.isConnected) g.dispose()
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

// Desk is keyed by frame/revision for editor history. Move the same portal host
// between desks so shot changes and undo do not rebuild a WebGPU device.
type Outlet = { mount: HTMLDivElement; show: (props: Props | null) => void }
const Surface = createContext<Outlet | null>(null)
export function CameraSession({ children }: { children: ReactNode }) {
  const [props, show] = useState<Props | null>(null)
  const [outlet] = useState<Outlet>(() => ({ mount: document.createElement('div'), show }))
  return (
    <Surface.Provider value={outlet}>
      {children}
      {props && createPortal(<CameraCanvas {...props} />, outlet.mount)}
    </Surface.Provider>
  )
}
export const LiveCamera = memo(function LiveCamera(props: Props) {
  const outlet = useContext(Surface)
  const slot = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!outlet || !slot.current) return
    slot.current.appendChild(outlet.mount)
    return () => {
      outlet.mount.remove()
      outlet.show(null)
    }
  }, [outlet])
  useLayoutEffect(() => {
    outlet?.show(props)
  }, [outlet, props])
  return <div ref={slot} />
})
