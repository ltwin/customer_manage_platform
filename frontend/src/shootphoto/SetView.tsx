import {
  useState,
  useMemo,
  useRef,
  useLayoutEffect,
  useEffectEvent,
  useEffect,
  type PointerEvent as Pointer,
  type DragEvent,
} from 'react'
import {
  Camera,
  PanelRightOpen,
  Bone,
  Rotate3D,
  Move3D,
  Scaling,
  BoxSelect,
  MousePointer2,
  PersonStanding,
  Eye,
  Focus,
  Grid2X2,
  Magnet,
  Minus,
  Plus,
  RotateCcw,
  Ruler,
  Scan,
  ScanFace,
  SquareStack,
  SunMedium,
  TriangleAlert,
  Crosshair,
  MoveVertical,
  Hand,
  Orbit,
  X,
  SquareMousePointer,
} from 'lucide-react'
import { MathUtils, Matrix4, Plane, Raycaster, Vector2, Vector3, type Camera as ViewCamera } from 'three'
import { camera, fit, checkFrame, relativeLens, type Lens, type Take } from '../shootpose/frame.ts'
import { handles, type Handle } from '../shootpose/adjust.ts'
import { v, xyz } from '../shootpose/body.ts'
import { Studio, prepareStudio } from '../shootpose/studio.ts'
import { Review } from '../shootpose/Review.tsx'
import { contactsOf } from '../shootbinding/native.ts'
import { dragJoint, gripStats } from '../shootbinding/grip.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { modelKey } from '../creative-scene/models/key.ts'
import { aspectOf } from '../creative-scene/cameraOptics.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { type SceneObject } from '../creative-scene/api.ts'
import { actorType, type Draft } from './scene.ts'
import { aperture } from '../creative-scene/fixtures/catalog.ts'
import {
  dragOrbit,
  dragZoom,
  pointerAction,
  orbitAngles,
  viewDirections,
  wheelInput,
  type WheelSample,
} from '../creative-scene/input/navigation.ts'
import { snap } from '../creative-scene/placement/snap.ts'
import { pickableIn } from '../creative-scene/input/selection.ts'
import { studioActions } from './contextActions.ts'
import { contextSelection, dispatchSceneKey, type CommandView, type ScreenPoint } from '../creative-scene/input/commands.ts'
import { lookup, isMac, shortcutFor } from '../creative-scene/input/keymap.ts'
import { sideCamera, fromGeneral, toGeneral, observation, faceAxis, pan, allowViewport } from './observe.ts'
import { meterStudio, poseViewport } from '../shootbinding/version.ts'
import { fLabel } from '../creative-scene/fixtures/incident.ts'
import { placeEnd, dragBody } from './bodyMotion.ts'
import { boneName } from '../creative-scene/pose/names.ts'
import { SkinHint } from './SkinHint.tsx'
import { DepthView } from './DepthView.tsx'
import { BendControl } from './BendControl.tsx'
import { bendArc, projectArc, swivel, knuckles, type Arc, type End } from './limbArc.ts'
import { ikChains } from '../creative-scene/pose/ik.ts'
import { GripOverlay } from './GripOverlay.tsx'
import { AxisControl } from './AxisControl.tsx'
import { TrackGuide } from '../creative-scene/rig/TrackGuide.tsx'
import { trackSubject } from './trackSubject.ts'
import { useTransform } from './useTransform.ts'
import { canCopyEquipment } from '../creative-scene/fixtures/equipmentProp.ts'
import { useServices, useStudio, canMove } from './session.ts'
import { useAssets } from './audition.ts'
import { lensIn, position, relocate, facing } from './spatial.ts'
import { onImageShown } from '../creative-scene/materials/images.ts'
import { lightSet } from './lightView.ts'
import { ViewLooks } from '../creative-scene/ViewLooks.tsx'
import { auxiliary } from './auxiliary.ts'
import { WorkplacePicker } from './WorkplacePicker.ts'
import { loadSet, StudioScene } from './StudioScene.ts'

type Drag = {
  id: number
  start: Vector2
  c: ViewCamera
  initial: Draft
  free: Lens
  key: symbol
  mode: 'dolly' | 'orbit' | 'pan' | 'move' | 'height' | 'joint'
  item?: SceneObject
  origin: Vector3
  grab: Vector3
  alternate?: boolean
  touched?: boolean
  body?: { part: string; alternate: boolean }
  bend?: { arc: Arc; angle: number }
  handle?: Handle
  root: Matrix4
  take: Take
}
const clamp = MathUtils.clamp
const turn = (n: number) => MathUtils.euclideanModulo(n + 180, 360) - 180
const xy = (p: Vector3, c: ViewCamera, w: number, h: number) => {
  const q = p.clone().project(c)
  return {
    x: ((q.x + 1) * w) / 2,
    y: ((1 - q.y) * h) / 2,
    visible: Math.abs(q.z) <= 1 && Math.max(Math.abs(q.x), Math.abs(q.y)) < 1,
  }
}
function floorPoint(cursor: Vector2, c: ViewCamera, w: number, h: number, y: number) {
  const ray = new Raycaster()
  ray.setFromCamera(new Vector2((cursor.x * 2) / w - 1, 1 - (cursor.y * 2) / h), c)
  return ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -y), new Vector3())
}
function depthShift(delta: Vector2, center: Vector3, c: ViewCamera, w: number, h: number) {
  const z = center.clone().project(c).z
  return new Vector3((2 * delta.x) / w, (-2 * delta.y) / h, z)
    .unproject(c)
    .sub(new Vector3(0, 0, z).unproject(c))
}
const startView = (root: Matrix4, close: boolean): Lens =>
  lensIn(
    {
      yaw: close ? 10 : -12,
      elevation: close ? 7 : 16,
      roll: 0,
      target: close ? [0, 0.93, 0] : [0, 1.12, 0.28],
      distance: close ? 2.86 : 5.38,
      mm: 39,
      aspect: '1:1',
    },
    root,
  )
// Only choose an unobstructed working angle on entry / reset. Keep the
// photographer's orbit untouched while moving stands or changing shots.
function openingView(
  root: Matrix4, close: boolean, objects: SceneObject[], world: (id: string) => Matrix4,
  shotID?: string, aspect = 1.2,
) {
  const home = startView(root, close)
  if (close || !meterStudio) return home
  const shown = shownIn(objects)
  const axis = position(root)
  const stands = objects.flatMap((o) => {
    if (!shown(o.id) || (!(o.camera && o.id === shotID) && (!o.light || o.light.type === 'directional'))) return []
    const m = world(o.id)
    const offset = position(m).sub(axis)
    const face = o.light?.type === 'area' ? aperture(o.light) : undefined
    const size = face ? Math.max(
      face.width * new Vector3().setFromMatrixColumn(m, 0).length(),
      face.height * new Vector3().setFromMatrixColumn(m, 1).length(),
    ) : 0.24
    return [{ offset, radius: size * 0.5 + 0.44, pad: o.camera ? 0.25 : size * 0.5 + 0.1 }]
  })
  if (!stands.length) return home
  const clear = (lens: Lens) => {
    const dir = camera(lens).position.sub(axis).setY(0)
    const max = dir.length()
    dir.normalize()
    return stands.every(({ offset: p, radius }) => {
      const depth = p.dot(dir)
      return depth < 0 || depth > max || Math.abs(dir.z * p.x - dir.x * p.z) > radius
    })
  }
  const angle = [0, -18, 18, -30, 30, 44, -44]
    .map((delta) => ({ ...home, yaw: home.yaw + delta })).find(clear) ?? home
  if (!shotID) return angle
  // Fit the optical centres and tripod feet into the 45° working view.
  // Never change the shot lens or keep chasing the set during a drag.
  const basis = camera(angle).quaternion.invert()
  const target = v(angle.target)
  const span = Math.tan(Math.PI / 8)
  let distance = angle.distance
  function include(point: Vector3, radius: number) {
    const p = point.sub(target).applyQuaternion(basis)
    const dx = (Math.abs(p.x) + radius) / Math.max(0.99, aspect)
    distance = Math.max(distance, p.z + Math.max(dx, Math.abs(p.y) + radius) / (span * 0.85))
  }
  for (const { offset, pad } of stands) {
    const point = offset.clone().add(axis)
    include(point.clone(), pad)
    include(point.setY(axis.y), 0.35)
  }
  return { ...angle, distance: Math.min(99, distance) }
}
const tools = [
  ['box', '框选 · W', BoxSelect],
  ['tweak', '调整 · W', MousePointer2],
  ['move', '移动 · G', Move3D],
  ['rotate', '旋转 · R', Rotate3D],
  ['scale', '缩放 · S', Scaling],
] as const

function CheckAngles({
  rig,
  take,
  ink,
  close,
}: Pick<React.ComponentProps<typeof Review>, 'rig' | 'take' | 'ink' | 'close'>) {
  const [studio] = useState(() => new Studio(document.createElement('canvas')))
  useEffect(() => () => studio.dispose(), [studio])
  return <Review studio={studio} rig={rig} take={take} visible={take} ink={ink} close={close} />
}
export function SetView({
  source,
  moving = false,
  quick,
  resetLens,
  canResetLens,
}: {
  source?: import('../creative-scene/api.ts').SceneDocument
  moving?: boolean
  quick: boolean
  resetLens: () => void
  canResetLens: boolean
}) {
  const s = useStudio()
  const services = useServices()
  const assets = useAssets()
  const { showing } = assets
  const { b, scene, current, view, world, edit, select, focus, memory } = s
  const { rig, take, handle, setHandle, change } = view
  const editJoints = view.editJoints && !showing
  const host = useRef<HTMLDivElement>(null),
    surface = useRef<HTMLCanvasElement | HTMLDivElement>(null)
  const tracker = trackSubject(s)
  const stage = memory.viewport?.stage
  const device = useRef<StudioScene | WorkplacePicker | null>(null)
  const [size, resize] = useState([0, 0])
  const enterPosing = poseViewport && b.hasMarker && editJoints && !memory.viewport?.camera
  const [grid, lines] = useState(memory.grid ?? true),
    [equipment, show] = useState(memory.equipment ?? (!quick && !enterPosing)),
    [measure, dim] = useState(memory.measure ?? false)
  const [inspect, check] = useState(false),
    [ink, silhouette] = useState(false),
    [contacts, showGrip] = useState(false)
  const [shooting, through] = useState(memory.shooting ?? false),
    [tool, choose] = useState<'select' | 'orbit' | 'pan'>('select')
  const [failure, fail] = useState(''),
    [attempt, retry] = useState(0)
  const [dragging, start] = useState(false),
    [dropping, over] = useState(false)
  const [recipient, hover] = useState('')
  const [aimedAt, aimDrop] = useState('')
  const side = useRef<HTMLCanvasElement>(null)
  const [depth, toggleDepth] = useState(memory.depth ?? false)
  const [showRig, toggleRig] = useState(memory.showRig ?? false)
  const [flipDepth, flip] = useState(memory.flipDepth ?? false)
  const [rotation, angleLabel] = useState('')
  const [advice, tip] = useState(false)
  const root = world(b.actor.id),
    focusRoot = world(focus.id)
  const [free, look] = useState(
    () =>
      memory.orbit ??
      (memory.viewport?.camera
        ? fromGeneral(memory.viewport.camera)
        : openingView(root, quick || enterPosing, scene.objects, world, stage && b.shot.camera_object_id)),
  )
  const [ortho, setOrtho] = useState(memory.ortho ?? memory.viewport?.camera?.ortho ?? false)
  const [toolbar, setToolbar] = useState(true)
  const [adjustCamera, adjust] = useState(!poseViewport)
  const [skin, highlight] = useState('')
  const [choices, offer] = useState<{ id: string; part?: string }[]>([])
  const hoverFrame = useRef(0)
  const [menu, showMenu] = useState<Vector2>()
  const samples = useRef<WheelSample[]>([])
  const mac = isMac()
  useEffect(() => {
    Object.assign(memory, {
      orbit: free,
      shooting,
      equipment,
      measure,
      grid,
      ortho,
      depth,
      flipDepth,
      showRig,
    })
    if (memory.viewport) memory.viewport.camera = toGeneral(free, ortho)
  }, [free, shooting, equipment, measure, grid, memory, ortho, depth, flipDepth, showRig])
  const [moved, shift] = useState(false)
  const [ready, started] = useState(false)
  // A newly placed fixture should never be invisible behind an actor-only view.
  const lampCount = edit.lamps.length
  const lastCount = useRef(lampCount)
  useEffect(() => {
    if (showing) return
    if (lampCount > lastCount.current) {
      show(true)
      through(false)
      silhouette(false)
    }
    lastCount.current = lampCount
  }, [lampCount, showing])
  const drag = useRef<Drag | undefined>(undefined)
  const visible = shownIn(scene.objects)
  const shotCamera = scene.objects.find(o => o.id === b.shot.camera_object_id)
  const lens = edit.take.lens
  const shot = (shotCamera?.tracking?.target && relativeLens(scene.objects, shotCamera)) || lensIn(lens, root)
  const aspect = shooting ? aspectOf(shot.aspect) : size[0] / (size[1] || 1) || 1
  const h = Math.max(1, Math.round(Math.min(size[1], size[0] / aspect))),
    w = Math.max(1, Math.round(h * aspect))
  // Independent, uncropped working view. Only the explicit camera view affects a shot.
  const orbit = { ...free, mm: (Math.min(1, aspect / 1.32) * 40) / Math.max(1, aspect), aspect: w + ':' + h }
  const c = !shooting && poseViewport ? observation(orbit, ortho, aspect) : camera(shooting ? shot : orbit)
  if (!shooting && poseViewport && w > 10 && h > 10) {
    const phone = window.innerWidth <= 700 && w >= 300
    const scale = Math.min(1, aspect / (phone ? 1.52 : 0.99))
    if (scale < 1 || phone) {
      c.zoom = scale
      if (phone) c.setViewOffset(w, h, 0.14 * w, 0, w, h)
      c.updateProjectionMatrix()
    }
  }
  const eye = camera(shot).position
  const sideOpen = poseViewport && editJoints && depth && !shooting && !ink && h > 235 && w >= 300
  const sideWidth = Math.max(116, Math.min(228, Math.round(w * 0.285), Math.round(h * 0.34)))
  const sideHeight = Math.min(Math.round(sideWidth * 1.12), Math.round(h * 0.55))
  const depthCam = sideOpen ? sideCamera(c, focusRoot, sideWidth, sideHeight, flipDepth) : undefined
  const ctl = useTransform(s, c, w, h, showing || inspect || shooting)
  const issues = useMemo(() => checkFrame(rig, take), [rig, take])
  const pinned = useMemo(() => {
    if (!poseViewport) return take.gear.flatMap((g) => gripStats(rig, take, g))
    const visible = shownIn(scene.objects)
    return scene.objects.flatMap((o) => {
      const link = atFrame(o.bone_links, b.shot.frame)
      if (!visible(o.id) || link?.actor_id !== focus.id || link.mode === 'parent') return []
      return contactsOf(scene, o.id) ?? []
    })
  }, [rig, take, scene, b.shot.frame, focus.id])
  const navigate = (next: Lens, key?: string | symbol) => {
    if (shooting && adjustCamera) {
      if (shotCamera?.tracking?.mode && !shotCamera.tracking.disabled) {
        s.set(relocate(b,edit,shotCamera,camera(next).position),key)
      } else s.set({ ...edit, take: { ...edit.take, lens: lensIn(next, root.clone().invert()) } }, key)
    } else {
      through(false)
      look(next)
      shift(true)
    }
  }
  const zoom = (factor: number) => {
    const l = shooting && adjustCamera ? shot : free
    navigate({ ...l, distance: clamp(l.distance * factor, 0.16, 99) }, 'zoom')
  }
  const wheel = useEffectEvent((e: WheelEvent) => {
    if (drag.current || ctl.active()) return
    if (!poseViewport)
      return zoom(Math.exp(clamp(e.deltaY * (e.deltaMode === 1 ? 16 : 1) * 0.0014, -0.36, 0.36)))
    const vp = memory.viewport
    const {
      samples: next,
      guess,
      action: a,
    } = wheelInput(e, samples.current, vp?.device ?? 'auto', vp?.guessed)
    samples.current = next
    if (vp) vp.guessed = guess
    const l = shooting && adjustCamera ? shot : free
    if (a.kind === 'dolly') {
      const k = e.ctrlKey ? 0.01 : 0.0015
      const dz = a.amount * k
      zoom(
        ortho && !shooting
          ? 1 / Math.max(0.1, 1 - dz)
          : Math.max(0.1, 1 + (dz * Math.max(1, l.distance)) / l.distance),
      )
    } else if (a.kind === 'orbit') {
      const [azimuth, polar] = orbitAngles(a.dx, a.dy)
      navigate(
        {
          ...l,
          yaw: turn(l.yaw + MathUtils.radToDeg(azimuth)),
          elevation: clamp(l.elevation - MathUtils.radToDeg(polar), -89.994, 89.994),
        },
        'orbit',
      )
    } else {
      const k = ortho && !shooting ? (l.distance * 2 * Math.tan(Math.PI / 8)) / h : l.distance * 0.0015
      navigate(pan(l, c, a.dx * k, -a.dy * k), 'pan')
    }
  })
  useLayoutEffect(() => {
    const mount = host.current!
    const ob = new ResizeObserver(([box]) => {
      if (box.contentRect.width && box.contentRect.height)
        resize([box.contentRect.width, box.contentRect.height])
    })
    ob.observe(mount)
    function scroll(e: WheelEvent) {
      e.preventDefault()
      wheel(e)
    }
    let scale = 1
    const pinch = (e: Event) => {
      if (!poseViewport) return
      e.preventDefault()
      const next = (e as Event & { scale: number }).scale
      if (e.type === 'gesturechange' && next > 0)
        wheel(new WheelEvent('wheel', { ctrlKey: true, deltaY: (scale / next - 1) * 100 }))
      scale = next || 1
    }
    mount.addEventListener('gesturestart', pinch)
    mount.addEventListener('gesturechange', pinch)
    mount.addEventListener('wheel', scroll, { passive: false })
    return () => {
      ob.disconnect()
      mount.removeEventListener('gesturestart', pinch)
      mount.removeEventListener('gesturechange', pinch)
      mount.removeEventListener('wheel', scroll)
    }
  }, [])
  useLayoutEffect(() => {
    if (stage) {
      device.current = new WorkplacePicker(stage)
      const proof = s.proof
      return () => {
        proof.detach()
        device.current = null
      }
    }
    if (!(surface.current instanceof HTMLCanvasElement)) return
    const d = new StudioScene(surface.current, b.models)
    device.current = d
    const proof = s.proof
    return () => {
      proof.detach()
      d.dispose()
      device.current = null
    }
  }, [b, attempt, s.proof, stage])
  useLayoutEffect(() => {
    if (!stage) return
    const el = surface.current
    return () => {
      if (stage.frame.getState()?.slot === el) stage.frame.setState(null, true)
    }
  }, [stage])
  const visibleState = useMemo(
    () => (stage ? lightSet(scene, s.meter.view, s.solo) : scene),
    [stage, scene, s.meter.view, s.solo],
  )
  const publish = useEffectEvent(() => {
    const el = surface.current
    if (!stage || !el || w < 2 || h < 2) return
    let first = true
    stage.frame.setState(
      {
        slot: el,
        token: source ?? scene,
        moving: moving || dragging,
        scene: visibleState,
        models: b.models,
        eye: c,
        grid: grid && !shooting && !ink,
        equipment: equipment && !shooting && !ink,
        ink,
        active: current?.id ?? '',
        through: shooting ? b.shot.camera_object_id : undefined,
        meterCamera: b.shot.camera_object_id,
        shown: () => {
          if (!el.isConnected || !first) return
          const active = stage.device.getState()
          if (!active) return
          first = false
          started(true)
          try {
            if (side.current && depthCam) {
              const actors = new Set([focus.id])
              for (const o of scene.objects)
                if (atFrame(o.bone_links, b.shot.frame)?.actor_id === focus.id) actors.add(o.id)
              const scale = window.devicePixelRatio || 1
              auxiliary(
                active,
                depthCam,
                side.current,
                Math.round(sideWidth * scale),
                Math.round(sideHeight * scale),
                actors,
              )
            }
            s.proof.bind(paper, (lens, out) => {
              const a = aspectOf(lens.aspect)
              auxiliary(
                active,
                camera(lensIn(lens, root)),
                out,
                Math.round(212 * Math.min(1, a)),
                Math.round(212 * Math.min(1, 1 / a)),
              )
            })
            fail('')
          } catch (error) {
            fail((error as Error).message)
          }
        },
      },
      true,
    )
  })
  useLayoutEffect(() => {
    if (stage) publish()
  }, [
    stage,
    source,
    moving,
    dragging,
    visibleState,
    scene,
    free,
    ortho,
    shooting,
    w,
    h,
    grid,
    equipment,
    ink,
    current?.id,
    b,
    attempt,
    sideOpen,
    flipDepth,
    focus.id,
  ])
  const preview = useRef<
    { scene: typeof scene; solo: string; canvas: HTMLCanvasElement; w: number; h: number } | undefined
  >(undefined)
  const paper = useMemo(() => ({ scene, solo: s.solo, ink }), [scene, s.solo, ink])
  const keys = scene.objects
    .map((o) => modelKey(o.model))
    .filter(Boolean)
    .sort()
    .join('|')
  const draw = useEffectEvent(async (active: () => boolean) => {
    const d = device.current
    if (!(d instanceof StudioScene) || w < 2 || h < 2) return
    try {
      const [gpu] = await Promise.all([prepareStudio(), loadSet(scene, b.models)])
      if (!active() || device.current !== d) return
      const dpr = window.devicePixelRatio || 1
      d.draw(
        gpu,
        scene,
        // WebGPU switches the projection's depth range during rendering.
        // Keep the picking / navigation camera independent of the pass.
        poseViewport ? c.clone() : c,
        {
          grid: grid && !shooting,
          helper: equipment && !shooting,
          ink,
          solo: s.solo,
          camera: b.shot.camera_object_id!,
          actor: b.actor.id,
          active: current?.id ?? '',
          world,
        },
        Math.round(w * dpr),
        Math.round(h * dpr),
      )
      if (side.current && depthCam) {
        const visible = new Set([focus.id])
        for (const o of scene.objects)
          if (atFrame(o.bone_links, b.shot.frame)?.actor_id === focus.id) visible.add(o.id)
        d.quickFrame(
          gpu,
          depthCam,
          side.current,
          Math.round(sideWidth * dpr),
          Math.round(sideHeight * dpr),
          visible,
        )
      }
      s.proof.bind(paper, (lens, out) => {
        const a = aspectOf(lens.aspect)
        const width = Math.round(212 * Math.min(1, a)),
          height = Math.round(212 * Math.min(1, 1 / a))
        d.quickFrame(gpu, camera(lensIn(lens, root)), out, width, height)
      })
      const fast = s.fast.current
      if (fast) {
        const a = aspectOf(shot.aspect)
        const width = Math.max(1, Math.round(560 * Math.min(1, a))),
          height = Math.max(1, Math.round(560 * Math.min(1, 1 / a)))
        if (
          preview.current?.scene !== scene ||
          preview.current.solo !== s.solo ||
          preview.current.canvas !== fast ||
          ink
        ) {
          d.quickFrame(gpu, camera(shot), fast, width, height)
          preview.current = ink ? undefined : { scene, solo: s.solo, canvas: fast, w: width, h: height }
        }
      }
      fail('')
      started(true)
    } catch (e) {
      if (active()) fail((e as Error).message)
    }
  })
  useLayoutEffect(() => {
    if (stage) return
    let active = true
    const job = requestAnimationFrame(() => void draw(() => active))
    return () => {
      active = false
      cancelAnimationFrame(job)
    }
  }, [
    stage,
    w,
    h,
    scene,
    free,
    ortho,
    shooting,
    sideOpen,
    flipDepth,
    focus.id,
    grid,
    equipment,
    ink,
    s.solo,
    current?.id,
    attempt,
    keys,
  ])
  useEffect(() => {
    let active = true,
      frame = 0
    const off = onImageShown(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => void draw(() => active))
    })
    return () => {
      active = false
      off()
      cancelAnimationFrame(frame)
    }
  }, [])
  const cursor = (e: { clientX: number; clientY: number }) => {
    const rect = surface.current!.getBoundingClientRect()
    return new Vector2(e.clientX - rect.left, e.clientY - rect.top)
  }
  const begin = (e: Pointer, part?: Handle, id?: string, lift = false, elbow?: End) => {
    if (ctl.active()) {
      e.preventDefault()
      e.stopPropagation()
      ctl.noMenu.current = e.button === 2
      ctl.finish(e.button === 0)
      return
    }
    ctl.noMenu.current = false
    if (drag.current || e.button > 2) return
    e.preventDefault()
    e.stopPropagation()
    const p = cursor(e)
    if (poseViewport && e.button === 2) return
    showMenu(undefined)
    highlight('')
    cancelAnimationFrame(hoverFrame.current)
    const action = poseViewport ? pointerAction(e) : 'none'
    const navigating = poseViewport && (action !== 'none' || tool !== 'select')
    if (navigating) {
      part = undefined
      id = undefined
      elbow = undefined
    }
    if (!navigating && s.pickingGrip && e.button === 0 && !showing) {
      const pick = device.current?.pick(c, new Vector2((2 * p.x) / w - 1, 1 - (2 * p.y) / h), true)
      if (!pick || pick.id !== s.pickingGrip) {
        s.message('请点选当前道具的表面。')
        return
      }
      s.setContact({
        id: pick.id,
        frame: b.shot.frame,
        center: 'custom',
        point: pick.point.applyMatrix4(world(pick.id).invert()).toArray(),
      })
      s.pickGrip()
      return
    }
    if (!navigating && s.meter.settings.picking && !showing && e.button === 0) {
      const point = device.current?.pick(c, new Vector2((2 * p.x) / w - 1, 1 - (2 * p.y) / h), true)
      if (point)
        s.meter.change({
          ...s.meter.settings,
          target: 'custom',
          custom: point.point.toArray(),
          picking: false,
        })
      else s.message('未选中表面，请点人物、地面或布景。')
      return
    }
    const hit =
      !navigating && !showing && !id && e.button === 0 && tool === 'select' && !shooting && !part
        ? device.current?.pick(c, new Vector2((2 * p.x) / w - 1, 1 - (2 * p.y) / h))
        : undefined
    const key = id ?? hit?.id
    const item = key ? scene.objects.find((o) => o.id === key) : undefined
    const skinPart = poseViewport && editJoints && hit?.id === focus.id ? hit.part : undefined
    const group = part || skinPart ? focusRoot : root
    let target = v((shooting && adjustCamera ? shot : free).target)
    let mode: Drag['mode'] = tool === 'pan' || e.button !== 0 || e.shiftKey ? 'pan' : 'orbit'
    const general = poseViewport && !navigating && !part && !showing && !shooting && !lift && tool === 'select'
    const placing = ctl.tool === 'move' || ctl.tool === 'rotate' || ctl.tool === 'scale'
    // Drag the actual hit point on a horizontal plane, just like dragging the
    // person's name tag. Shift selection, Tweak and axis handles stay native.
    const walk =
      s.personTab === 'person' && item && actorType(item) && !editJoints && !e.shiftKey &&
      (ctl.tool === 'box' || ctl.tool === 'move') && canMove(s, item)
    const poseHit = item && actorType(item) && editJoints && (s.personTab === 'person' || !placing)
    if (general && !id && !walk && !poseHit && !item?.light && !item?.camera) {
      host.current!.focus({ preventScroll: true })
      if (ctl.press(p, item?.id, e)) host.current!.setPointerCapture(e.pointerId)
      return
    }
    if (navigating)
      mode =
        action === 'dolly'
          ? 'dolly'
          : action === 'truck' || (action === 'none' && tool === 'pan')
            ? 'pan'
            : 'orbit'
    else if (part) {
      if (elbow) s.setPart(ikChains[elbow][1])
      else setHandle(part)
      rig.set(take.pose)
      target = rig.point(part).applyMatrix4(focusRoot)
      mode = 'joint'
    } else if (item) {
      if (poseViewport && editJoints && actorType(item) && !id) {
        if (focus.id !== item.id) {
          select(item.id)
          return
        }
        if (!skinPart) return
        s.setPart(skinPart)
        rig.set(take.pose)
        target = rig.point(skinPart).applyMatrix4(focusRoot)
        mode = 'joint'
      } else {
        select(item.id)
        if (!canMove(s, item)) return
        target = position(world(item.id))
        mode = lift || e.shiftKey ? 'height' : 'move'
      }
    }
    host.current!.focus({ preventScroll: true })
    host.current!.setPointerCapture(e.pointerId)
    drag.current = {
      id: e.pointerId,
      c,
      mode,
      start: p,
      origin: target,
      grab: hit?.point ?? target,
      free: shooting && adjustCamera ? shot : free,
      initial: edit,
      item,
      body: skinPart && poseHit ? { part: skinPart, alternate: e.shiftKey } : undefined,
      bend: elbow ? { arc: bendArc(rig, elbow, focusRoot, c, w, h), angle: 0 } : undefined,
      handle: part,
      alternate: e.shiftKey,
      take,
      root: group,
      key: Symbol('studio drag'),
    }
    start(true)
  }
  const travel = (e: Pointer) => {
    if (ctl.travel(cursor(e), e)) return
    const d = drag.current
    if (
      !d &&
      poseViewport &&
      editJoints &&
      !e.buttons &&
      !shooting &&
      tool === 'select' &&
      !s.meter.settings.picking
    ) {
      cancelAnimationFrame(hoverFrame.current)
      const point = cursor(e)
      if (e.target !== surface.current) {
        highlight('')
        return
      }
      hoverFrame.current = requestAnimationFrame(() => {
        if (drag.current) return
        const hit = device.current?.pick(c, new Vector2((2 * point.x) / w - 1, 1 - (2 * point.y) / h))
        highlight(hit?.id === focus.id ? (hit.part ?? '') : '')
      })
    }
    if (!d || d.id !== e.pointerId) return
    const p = cursor(e),
      delta = p.clone().sub(d.start),
      l = d.free
    if (delta.lengthSq() < 5) {
      if (d.touched) {
        if (['pan', 'orbit', 'dolly'].includes(d.mode)) navigate(d.free, d.key)
        else s.set(d.initial, d.key)
        d.touched = false
        angleLabel('')
      }
      return
    }
    d.touched = true
    if (d.mode === 'orbit') {
      const angle = poseViewport
        ? dragOrbit(delta.x, delta.y, h)
        : { yaw: -0.31 * delta.x, elevation: 0.26 * delta.y }
      navigate(
        {
          ...l,
          yaw: turn(l.yaw + angle.yaw),
          elevation: clamp(l.elevation + angle.elevation, -89.994, 89.994),
        },
        d.key,
      )
    } else if (d.mode === 'dolly') {
      const distance = clamp(l.distance * dragZoom(delta.y), 0.16, 99)
      const offset = depthShift(d.start.clone().sub(new Vector2(w / 2, h / 2)), d.origin, d.c, w, h)
      const target = xyz(d.origin.clone().addScaledVector(offset, 1 - distance / l.distance))
      navigate({ ...l, target, distance }, d.key)
    } else if (d.mode === 'pan')
      navigate({ ...l, target: xyz(d.origin.clone().sub(depthShift(delta, d.origin, d.c, w, h))) }, d.key)
    else if (d.body) {
      const local = depthShift(delta, d.origin, d.c, w, h)
        .add(d.origin)
        .applyMatrix4(d.root.clone().invert())
        .sub(d.origin.clone().applyMatrix4(d.root.clone().invert()))
      try {
        const result = dragBody(rig, d.take, s.pins, d.body.part, delta, local, d.body.alternate)
        angleLabel(result.message)
        if (result.take !== d.take) change(result.take, d.key)
      } catch (e) {
        angleLabel((e as Error).message)
      }
    } else if (d.bend) {
      const { arc, angle } = d.bend
      if (arc.warning) {
        angleLabel(arc.warning)
        return
      }
      const degrees = projectArc(arc, delta, angle)
      d.bend.angle = degrees
      const n = e.shiftKey ? Math.round(degrees / 5) * 5 : degrees
      angleLabel(knuckles[arc.end] + ' · ' + Math.round(n) + '°' + (arc.gain > 1.1 ? ' · 精调' : ''))
      change(swivel(rig, d.take, arc.end, n), d.key)
    } else if (d.handle) {
      const next = d.origin
        .clone()
        .add(depthShift(delta, d.origin, d.c, w, h))
        .applyMatrix4(d.root.clone().invert())
      if (poseViewport && d.alternate) {
        const result = dragBody(rig, d.take, s.pins, d.handle, delta, new Vector3(), true)
        angleLabel(result.message)
        change(result.take, d.key)
      } else if (poseViewport) {
        const result = placeEnd(rig, d.take, s.pins, d.handle, next)
        if (result.take !== d.take) change(result.take, d.key)
        angleLabel(result.message)
      } else change(dragJoint(rig, d.take, d.handle, next), d.key)
    } else if (d.item) {
      const to = d.origin.clone()
      if (d.mode === 'height') {
        const up = depthShift(new Vector2(0, delta.y), d.grab, d.c, w, h)
        to.y = Math.max(-10, to.y - Math.sign(delta.y) * up.length())
      } else {
        // A stand tag may be offset from the light, and the clicked shoulder
        // may be a metre above the actor origin. Use the real hit's plane.
        const projected = xy(d.grab, d.c, w, h)
        const dest = floorPoint(new Vector2(projected.x, projected.y).add(delta), d.c, w, h, d.grab.y)
        if (dest && dest.distanceTo(d.grab) < 30 && Math.abs(d.c.position.y - d.grab.y) > 0.45)
          to.add(dest.sub(d.grab))
        else {
          const depth = depthShift(delta, d.origin, d.c, w, h)
          const right = new Vector3(1, 0, 0).applyQuaternion(d.c.quaternion).setY(0).normalize()
          const toward = new Vector3(0, 0, 1).applyQuaternion(d.c.quaternion).setY(0).normalize()
          to.addScaledVector(right, depth.dot(right)).addScaledVector(
            toward,
            Math.sign(delta.y) * depthShift(new Vector2(0, delta.y), d.origin, d.c, w, h).length() * 1.7,
          )
        }
      }
      s.set(relocate(b, d.initial, d.item, to, s.follow), d.key)
    }
  }
  useEffect(() => {
    const clear = () => {
      drag.current = undefined
      start(false)
      angleLabel('')
    }
    window.addEventListener('blur', clear)
    return () => {
      cancelAnimationFrame(hoverFrame.current)
      window.removeEventListener('blur', clear)
    }
  }, [])
  const end = (e: Pointer) => {
    if (ctl.active()) {
      if (e.type === 'pointerup') ctl.release(e)
      else ctl.finish(false)
    }
    if (drag.current?.id === e.pointerId) {
      drag.current = undefined
      angleLabel('')
      start(false)
    }
  }
  const recipientAt = (e: DragEvent) => {
    if (!assets.forActor() && !assets.forObject()) return
    const tag = (e.target as Element).closest('[data-id]')?.getAttribute('data-id')
    if (tag) return tag
    const p = cursor(e)
    return device.current?.pick(c, new Vector2((2 * p.x) / w - 1, 1 - (2 * p.y) / h))?.id
  }
  const clearDrop = () => {
    over(false)
    hover('')
    aimDrop('')
  }
  const drop = (e: DragEvent) => {
    e.preventDefault()
    clearDrop()
    const at = floorPoint(cursor(e), c, w, h, 0)
    const p = cursor(e)
    if (s.meter.settings.picking && !showing && e.button === 0) {
      const point = device.current?.pick(c, new Vector2((2 * p.x) / w - 1, 1 - (2 * p.y) / h), true)
      if (point)
        s.meter.change({
          ...s.meter.settings,
          target: 'custom',
          custom: point.point.toArray(),
          picking: false,
        })
      else s.message('未选中表面，请点人物、地面或布景。')
      return
    }
    const hit = assets.forModel()
      ? device.current?.pick(c, new Vector2((2 * p.x) / w - 1, 1 - (2 * p.y) / h))
      : undefined
    assets.drop(e, {
      hit: hit?.normal ? { point: hit.point.toArray(), normal: hit.normal.toArray() } : undefined,
      actor: recipientAt(e),
      point: at && at.distanceTo(position(root)) <= 50 ? at : undefined,
    })
  }
  useEffect(() => {
    window.addEventListener('dragend', clearDrop)
    return () => window.removeEventListener('dragend', clearDrop)
  }, [])
  const home = () => {
    setOrtho(false)
    look(openingView(world(focus.id), false, scene.objects, world, stage && b.shot.camera_object_id, size[0] / (size[1] || 1)))
    shift(false)
    through(false)
    show(true)
    silhouette(false)
    choose('select')
  }
  const frame = () => {
    const t = { ...take, lens: { ...take.lens, mm: 50, aspect: w + ':' + h, roll: 0, elevation: 6, yaw: 0 } }
    const fitted = fit(rig, t, 1.22)
    const view = lensIn(fitted, focusRoot)
    look({ ...view, distance: (view.distance * orbit.mm) / fitted.mm })
    through(false)
    show(false)
    shift(true)
    choose('select')
  }
  const frameHere = () => {
    const o = current
    if (!o) return
    const pivot = position(world(o.id))
    if (actorType(o) && view.editJoints) {
      rig.set(take.pose)
      pivot.copy(rig.point(s.part && rig.rig.mapping[s.part] ? s.part : handle)).applyMatrix4(focusRoot)
    }
    if (s.selection.selected.length > 1) {
      pivot.set(0, 0, 0)
      for (const id of s.selection.selected) pivot.add(position(world(id)))
      pivot.divideScalar(s.selection.selected.length)
    }
    through(false)
    look({ ...free, target: xyz(pivot), distance: Math.min(free.distance, view.editJoints ? 1.05 : 2.8) })
    shift(true)
  }
  const mouse = useRef<ScreenPoint | undefined>(undefined)
  const bridge = services?.commands?.view
  useLayoutEffect(() => {
    if (!bridge || !services || !stage || !surface.current) return
    const rect = () => surface.current!.getBoundingClientRect()
    const center = () => ({ x: rect().left + w / 2, y: rect().top + h / 2 })
    const local = (at = center()) => new Vector2(at.x - rect().left, at.y - rect().top)
    const ground: CommandView['groundPoint'] = (at) => {
      const p = floorPoint(local(at), c, w, h, 0)
      return p && p.length() < 5000 ? [p.x, 0, p.z] : [free.target[0], 0, free.target[2]]
    }
    bridge.current = {
      pointer: () => mouse.current ?? center(),
      focus: () => host.current?.focus({preventScroll:true}),
      viewPose: () => ({position: c.position.toArray(), rotation: c.quaternion.toArray()}),
      groundPoint: ground,
      centrePoint: () => {
        const hit = device.current?.hits(c, new Vector2(), true)[0]?.point
        const p = hit ?? c.getWorldDirection(new Vector3()).multiplyScalar(3).add(c.position)
        return [p.x,p.y,p.z]
      },
      snapAt: (at, model) => {
        const p = local(at)
        const ndc = new Vector2(2*p.x/w-1, 1-2*p.y/h)
        const hits = device.current?.hits(c,ndc,true) ?? []
        return snap({...model, fallback:ground(at),ray:null, hits:hits.flatMap(h =>
          h.normal ? [{point:xyz(h.point),normal:xyz(h.normal)}] : [])})
      },
      select: next => {
        if (!next.active || scene.objects.some(o=>o.id===next.active)) s.chooseSelection(next)
        else {
          // A scene write will remount the desk with the saved revision.
          memory.picked = next.active
          memory.selection = next
          memory.tab = undefined
          memory.part = ''
          memory.viewport!.posing = false
        }
      },
      duplicate: (copies,roots,commit)=>ctl.duplicate(copies,roots,local(mouse.current),commit),
      transform: mode => ctl.begin(mode,s.selection.selected,local(mouse.current)),
      notify: s.message,
      shelf: services.shelf,
      shot: services.shot,
      pose:(id,bone)=>{s.select(id);s.open('pose');s.setPart(bone)},
      prop:id=>{
        const item=scene.objects.find(o=>o.id===id)
        if(item)services.copyEquipment?.(item)
      },
      home, frame: frameHere,
      extras: id => studioActions(s,services,id),
    }
    return () => { bridge.current = null }
  })
  useLayoutEffect(()=>{
    if (!bridge || !stage || services?.commands?.busy) return
    const prev = stage.ui.getState().selection
    const next = s.selection
    if (prev.active!==next.active || prev.selected.length!==next.selected.length ||
        prev.selected.some((id,i)=>id!==next.selected[i])) stage.ui.setState({selection:next})
  }, [bridge, stage, services?.commands?.busy, s.selection])
  const viewKey = useEffectEvent((e: KeyboardEvent) => {
    if (bridge && (e.target as Element)?.closest?.('[data-scene-commands]')) return
    if (e.key === 'Escape' && drag.current) {
      const d = drag.current
      if (['pan', 'orbit', 'dolly'].includes(d.mode) && !shooting) {
        look(d.free)
        drag.current = undefined
        start(false)
        e.preventDefault()
        e.stopImmediatePropagation()
      }
      return
    }
    if (s.pickingGrip && e.key === 'Escape') {
      s.pickGrip()
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    if (menu && e.key === 'Escape') {
      showMenu(undefined)
      e.preventDefault()
      e.stopImmediatePropagation()
      host.current?.focus()
      return
    }
    if (!poseViewport || !allowViewport(e) || showing || inspect ||
        (bridge && stage?.ui.getState().popup)) return
    if ((!drag.current || ctl.active()) && ctl.key(e)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    const commands = services?.commands
    if (commands && !drag.current && !shooting && !s.pickingGrip && !stage?.targetPick.getState() &&
        dispatchSceneKey(e, editJoints ? 'pose' : 'idle', mac, (command) => {
          if (!commands.busy) commands.run(command)
        }, true)) {
      e.stopImmediatePropagation()
      return
    }
    const action = lookup(e, 'idle', mac)?.action
    if (drag.current) return
    else if (e.key === 'Escape' && s.personTab === 'person' && editJoints && !shooting) {
      s.open('person')
      highlight('')
    } else if (action === 'frame-all') home()
    else if (action === 'frame-selected') frameHere()
    else if (action === 'camera-view') {
      adjust(false)
      through(!shooting)
    } else if (action === 'view-ortho') {
      through(false)
      setOrtho(!ortho)
    } else if (action === 'toggle-toolbar') setToolbar(!toolbar)
    else if (action && Object.hasOwn(viewDirections, action)) {
      through(false)
      look(faceAxis(free, viewDirections[action as keyof typeof viewDirections]))
      shift(true)
    } else return
    e.preventDefault()
    e.stopImmediatePropagation()
  })
  useEffect(() => {
    const note = (e: KeyboardEvent) => viewKey(e)
    window.addEventListener('keydown', note, true)
    return () => window.removeEventListener('keydown', note, true)
  }, [])
  const props = !shooting && !ink && equipment
  const menuTarget = menu && props && services?.copyEquipment
    ? scene.objects.find((o) => o.id === choices[0]?.id && canCopyEquipment(o))
    : undefined
  const lamps = scene.objects.filter((o) => o.light && visible(o.id))
  const chosen = current && canMove(s, current) ? current : undefined
  const markers = scene.objects.filter(
    (o) =>
      visible(o.id) && (o.id === b.shot.camera_object_id || !!o.light || actorType(o) || o.id === chosen?.id),
  )
  // Keep tag hit areas distinct when a light projects onto the actor.
  const occupied: { x: number; y: number; half: number }[] = []
  const tags = new Map<string, { x: number; y: number }>()
  if (props) {
    for (const o of [...markers].sort((a, b) =>
      Number(b.id === current?.id) - Number(a.id === current?.id) || Number(actorType(a)) - Number(actorType(b)))) {
      const person = actorType(o)
      if (person && editJoints && !recipient) continue
      const centre = position(world(o.id))
      if (person) centre.y += 1.96
      const p = xy(centre, c, w, h)
      if (!p.visible || p.y < 12 || p.y > h - 12) continue
      const half = o.id === current?.id ? 55 : 22
      const x = clamp(p.x, half + 4, w - half - 4)
      const y = [0, -27, -54, 27, 54].map((dy) => p.y + dy).find((y) =>
        y > 40 && y < h && !occupied.some((r) => Math.abs(x - r.x) < half + r.half && Math.abs(y - r.y) < 26))
      if (y == null) continue
      occupied.push({ x, y, half })
      tags.set(o.id, { x, y })
    }
  }
  const here = chosen && position(world(chosen.id))
  const base = position(root)
  const at = here && xy(here, c, w, h)
  const target =
    here && chosen?.light && chosen.light.type !== 'point' && !chosen.tracking?.mode
      ? here
          .clone()
          .addScaledVector(
            facing(world(chosen.id)),
            Math.max(0.4, here.distanceTo(base.clone().add(new Vector3(0, 1.15, 0)))),
          )
      : undefined
  const aim = target && xy(target, c, w, h)
  const line = here && xy(here.clone().setY(0), c, w, h)
  const actor = xy(base, c, w, h)
  const meterPin = s.meter.point && xy(s.meter.point, c, w, h)
  const grip = contacts && pinned.length > 0 && !ink
  if (editJoints) rig.set(take.pose)
  const nearest = editJoints ? xy(rig.point(handle).applyMatrix4(focusRoot), c, w, h) : undefined
  const suggested = () => {
    const left = 65,
      right = w - sideWidth - 14,
      bottom = h - sideHeight - 87
    const visible = [
      'head',
      'chest',
      'hips',
      'leftHand',
      'rightHand',
      'leftLowerArm',
      'rightLowerArm',
      'leftLowerLeg',
      'rightLowerLeg',
      'leftFoot',
      'rightFoot',
    ]
      .filter((k) => rig.rig.mapping[k])
      .map((k) => xy(rig.point(k).applyMatrix4(focusRoot), c, w, h))
    const cost = ({ left: x, top: y }: { left: number; top: number }) => {
      const contains = (p: { x: number; y: number }) =>
        p.x > x - 36 && p.x < x + sideWidth + 38 && p.y > y - 35 && p.y < y + sideHeight + 70
      return (
        visible.reduce((sum, p, i) => sum + (contains(p) ? (i < 2 ? 8 : 1) : 0), 0) +
        (nearest && contains(nearest) ? 20 : 0)
      )
    }
    if (window.innerWidth <= 700) return { left: 52, top: Math.max(66, bottom) }
    return [
      { left: right, top: w < 580 ? 56 : 12 },
      { left: right, top: bottom },
      { left, top: 66 },
      { left, top: bottom },
      { left, top: Math.max(66, bottom - 78) },
    ].sort((a, b) => cost(a) - cost(b))[0]
  }
  const controls =
    !showing && props && s.tab !== 'pose' && (!poseViewport || !!chosen?.light || !!chosen?.camera)
  return (
    <main
      className="ph-stage"
      data-pose-view={poseViewport}
      data-details={showRig}
      data-trying={showing}
      aria-label="三维影棚"
    >
      <div
        className="ph-stageview"
        ref={host}
        tabIndex={-1}
        data-cursor={
          s.meter.settings.picking ? 'meter' : dragging ? 'grabbing' : tool === 'select' ? 'default' : 'grab'
        }
        data-drop={dropping}
        data-shoot={shooting}
        onPointerDown={(e) => begin(e)}
        onPointerMove={e => {
          mouse.current = { x:e.clientX, y:e.clientY }
          travel(e)
        }}
        onPointerLeave={() => {
          cancelAnimationFrame(hoverFrame.current)
          highlight('')
        }}
        onPointerCancel={end}
        onPointerUp={end}
        onLostPointerCapture={end}
        onContextMenu={(e) => {
          e.preventDefault()
          if (poseViewport && !drag.current && !showing && !ctl.noMenu.current) {
            const p = cursor(e)
            const tag = (e.target as Element).closest<HTMLElement>('.ph-tag')?.dataset.id
            const hits = device.current?.hits(c, new Vector2((2 * p.x) / w - 1, 1 - (2 * p.y) / h)) ?? []
            if (services?.commands) {
              if (services.commands.busy || shooting || inspect || s.pickingGrip || stage?.targetPick.getState()) return
              const canPick=pickableIn(scene.objects)
              const ids=[...new Set([...(tag?[tag]:[]),...hits.map(hit=>hit.id)])].filter(canPick)
              const target = editJoints ? s.focus.id : ids[0]
              if (editJoints) {
                const bone=hits.find(hit=>hit.id===target)?.part
                if(bone) s.setPart(bone)
              } else if (target) s.chooseSelection(contextSelection(s.selection,target))
              mouse.current = {x:e.clientX,y:e.clientY}
              services.commands.context(target,mouse.current,ids,editJoints)
              return
            }
            offer((tag ? [{ id: tag }, ...hits.filter((hit) => hit.id !== tag)] : hits).slice(0, 8))
            showMenu(new Vector2(e.clientX, e.clientY))
          }
        }}
        onDragOver={(e) => {
          if (assets.dragging(e)) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'copy'
            over(true)
            const hit = recipientAt(e)
            const people = markers.filter(actorType)
            const actor = hit ? people.find((o) => o.id === hit) : people.length === 1 ? people[0] : undefined
            aimDrop(assets.forLight() ? (hit ?? '') : assets.forActor() ? (actor?.id ?? '') : '')
            const name = actor?.name
            const object = assets.forObject() && scene.objects.find((o) => o.id === hit)
            hover(
              assets.forActor()
                ? name
                  ? '套用到 ' + name
                  : '拖到目标人物'
                : assets.forLight()
                  ? object && object.light
                    ? '装配到 ' + object.name
                    : '拖到目标灯具'
                  : assets.forObject()
                    ? object
                      ? '应用材质 · ' + object.name
                      : '拖到目标物件'
                    : '',
            )
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) clearDrop()
        }}
        onDrop={drop}
      >
        {recipient && <span className="ph-drop-target">{recipient}</span>}
        <div className="pr-sheet" style={{ width: w, height: h }}>
          {tracker&&!showing&&<TrackGuide key={tracker.owner.id} edit={tracker} hidden={!props}/>}
          {stage ? (
            <div
              className="ph-native-surface"
              aria-label="3D 分镜预演"
              ref={(el) => {
                surface.current = el
              }}
            />
          ) : (
            <canvas
              aria-label="3D 分镜预演"
              ref={(el) => {
                surface.current = el
              }}
            />
          )}
          {poseViewport &&
            !showing &&
            !shooting &&
            tool === 'select' &&
            (s.tab === 'gear' || s.tab === 'prop') && (
              <GripOverlay
                s={s}
                c={c}
                w={w}
                h={h}
                aim={(e, roll) => {
                  if (pointerAction(e) !== 'none' || e.button !== 0 || s.pickingGrip) return
                  e.preventDefault()
                  e.stopPropagation()
                  host.current!.focus({ preventScroll: true })
                  if (ctl.aim(cursor(e), e.pointerId, roll)) host.current!.setPointerCapture(e.pointerId)
                }}
              />
            )}
          {editJoints && skin && !dragging && <SkinHint part={skin} root={focusRoot} c={c} w={w} h={h} />}
          {ctl.rectangle && <div className="pv-rect" style={ctl.rectangle} />}
          {poseViewport && !showing && !shooting && tool === 'select' &&
            (props || (!current?.light && !current?.camera)) && (
            <AxisControl
              s={s}
              ctl={ctl}
              start={(e, mode, axis) => {
                if (pointerAction(e) !== 'none' || e.button !== 0) return
                e.preventDefault()
                e.stopPropagation()
                host.current!.focus({ preventScroll: true })
                if (ctl.begin(mode, s.selection.selected, cursor(e), e.pointerId, axis))
                  host.current!.setPointerCapture(e.pointerId)
              }}
            />
          )}
          {meterPin?.visible && s.meter.reading && (
            <div className="ex-pin" aria-label="测光点" style={{ left: meterPin.x, top: meterPin.y }}>
              <span>{s.meter.reading.reason ? '测光点' : fLabel(s.meter.reading.aperture)}</span>
            </div>
          )}
          {ready && !failure && (
            <>
              {controls && at?.visible && (
                <svg className="ph-guides" viewBox={'0 0 ' + w + ' ' + h}>
                  {aim?.visible && (
                    <>
                      <line x1={at.x} y1={at.y} x2={aim.x} y2={aim.y} stroke="#ffbe61" strokeDasharray="5 5" />
                      <circle cx={aim.x} cy={aim.y} r={4} fill="none" stroke="#ffbe61" />
                    </>
                  )}
                  {line?.visible && (
                    <>
                      <line
                        x1={at.x}
                        y1={at.y}
                        x2={line.x}
                        y2={line.y}
                        stroke="#ffca76"
                        strokeDasharray="2 4"
                      />
                      <ellipse cx={line.x} cy={line.y} rx="17" ry="6" fill="#ffbf5430" stroke="#ffbe61" />
                    </>
                  )}
                  {measure && line && (
                    <line
                      x1={line.x}
                      y1={line.y}
                      x2={actor.x}
                      y2={actor.y}
                      stroke="#fff"
                      strokeDasharray="3 3"
                    />
                  )}
                </svg>
              )}
              {controls && at?.visible && here && chosen && (
                <>
                  <button
                    className="ph-lift"
                    aria-label="垂直移动"
                    title="拖动改变高度"
                    style={{ left: at.x, top: at.y }}
                    onPointerDown={(e) => begin(e, undefined, chosen.id, true)}
                  >
                    <MoveVertical />
                  </button>
                  {measure && line && (
                    <span
                      style={{ left: (line.x + actor.x) / 2, top: (line.y + actor.y) / 2 }}
                      className="ph-distance"
                    >
                      {Math.hypot(here.x - base.x, here.z - base.z).toFixed(2)} m
                    </span>
                  )}
                </>
              )}
              {props &&
                markers.map((o) => {
                  const person = actorType(o)
                  const p = tags.get(o.id)
                  if (!p) return null
                  const id = o.id
                  const active = id === current?.id
                  const light = o.light,
                    label = o.camera ? '摄影机' : light ? '灯 ' + (lamps.indexOf(o) + 1) : o.name
                  return (
                    <button
                      type="button"
                      className="ph-tag"
                      key={id}
                      title={o.name + ' · ' + (canMove(s, o) ? '拖动平移，Shift 拖动升降' : '点击查看')}
                      aria-label={'影棚选择 ' + label}
                      data-active={recipient ? id === aimedAt : active}
                      data-recipient={(person || !!light) && !!recipient}
                      data-id={id}
                      style={{ left: p.x, top: p.y }}
                      onPointerDown={showing ? undefined : (e) => begin(e, undefined, id)}
                      onClick={(e) => {
                        if (!showing && !e.detail) select(id)
                      }}
                    >
                      {light ? (
                        <>
                          <i style={{ backgroundColor: light.intensity === 0 ? '#4e5054' : light.color }} />
                          {String(lamps.indexOf(o) + 1).padStart(2, '0')}
                        </>
                      ) : o.camera ? (
                        <Camera />
                      ) : (
                        <span>{person ? '人物' : '道具'}</span>
                      )}
                      {(recipient ? person : active) && <strong>{o.camera ? lens.mm + ' mm' : o.name}</strong>}
                    </button>
                  )
                })}
              {poseViewport && editJoints && (
                <BendControl
                  c={c}
                  w={w}
                  h={h}
                  root={focusRoot}
                  skin={skin}
                  begin={(e, k) => begin(e, k, undefined, false, k)}
                />
              )}
              {editJoints &&
                (Object.keys(handles) as Handle[]).map((k) => {
                  if (!rig.rig.mapping[k]) return null
                  const p = xy(rig.point(k).applyMatrix4(focusRoot), c, w, h)
                  return (
                    p.visible && (
                      <div
                        className="pr-target"
                        data-id={focus.id}
                        key={k}
                        role="button"
                        tabIndex={0}
                        title={'拖动' + handles[k]}
                        aria-label={'拖动' + handles[k]}
                        data-related={
                          k === handle ||
                          k === s.part ||
                          skin === k ||
                          take.gear.some(
                            (g) => g.link?.driver?.bone === k || g.link?.targets?.some((t) => t.bone === k),
                          )
                        }
                        aria-pressed={handle === k}
                        style={{ left: p.x, top: p.y }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') setHandle(k)
                        }}
                        onPointerDown={(e) => begin(e, k)}
                      />
                    )
                  )
                })}
              {grip && (
                <svg className="ph-guides" aria-label="握点检查">
                  {pinned.map(({ actual, socket, error, palmGap }, i) => {
                    const a = xy(
                        poseViewport ? actual.clone() : actual.clone().applyMatrix4(focusRoot),
                        c,
                        w,
                        h,
                      ),
                      t = xy(poseViewport ? socket.clone() : socket.clone().applyMatrix4(focusRoot), c, w, h)
                    return (
                      <g key={i} stroke={Math.max(error, palmGap ?? 0) > 0.003 ? '#ff8060' : '#63d4c8'}>
                        <line x1={a.x} y1={a.y} x2={t.x} y2={t.y} />
                        <circle cx={a.x} cy={a.y} r={4} fill="white" />
                        <circle cx={t.x} cy={t.y} r={7} fill="none" />
                      </g>
                    )
                  })}
                </svg>
              )}
            </>
          )}
        </div>
      </div>
      {depthCam && (
        <DepthView
          paper={side}
          camera={depthCam}
          flip={() => flip(!flipDepth)}
          close={() => toggleDepth(false)}
          width={sideWidth}
          height={sideHeight}
          suggested={suggested()}
          bounds={{ w, h }}
        />
      )}
      {menu && (
        <div
          className="pv-context"
          role="menu"
          style={{
            left: Math.min(innerWidth - 180, menu.x),
            top: Math.max(12, Math.min(innerHeight - 190 - (choices.length + Number(!!menuTarget)) * 34, menu.y)),
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) showMenu(undefined)
          }}
        >
          {menuTarget && (
            <button
              role="menuitem"
              title="在原器材旁创建可入镜的独立模型，保留原照明和机位"
              onClick={() => {
                showMenu(undefined)
                services?.copyEquipment?.(menuTarget)
              }}
            >
              创建为场景道具
            </button>
          )}
          {choices.map(({ id, part }) => {
            const o = scene.objects.find((o) => o.id === id)
            if (!o) return null
            return (
              <button
                role="menuitem"
                key={id + part}
                onClick={() => {
                  select(id)
                  if (part && actorType(o)) s.setPart(part)
                  showMenu(undefined)
                }}
              >
                {o.name}
                {part ? ' · ' + boneName(part) : ''}
              </button>
            )
          })}
          <button
            autoFocus
            role="menuitem"
            onClick={() => {
              frameHere()
              showMenu(undefined)
            }}
          >
            聚焦所选 <kbd>{shortcutFor('frame-selected', mac)}</kbd>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              home()
              showMenu(undefined)
            }}
          >
            影棚全景 <kbd>Home</kbd>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              through(false)
              setOrtho(!ortho)
              showMenu(undefined)
            }}
          >
            切换投影 <kbd>5</kbd>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setToolbar(!toolbar)
              showMenu(undefined)
            }}
          >
            工具栏 <kbd>T</kbd>
          </button>
        </div>
      )}
      {stage && (
        <div className="ph-look ph-float">
          <ViewLooks ui={stage.ui} engine={scene.render.engine} compact />
        </div>
      )}
      <div className="ph-view-switch ph-float">
        <button aria-pressed={!shooting} onClick={() => through(false)} title="环绕观察，不影响机位">
          <Eye />
          自由观察
        </button>
        <button
          aria-pressed={shooting}
          onClick={() => {
            adjust(!poseViewport)
            through(true)
            if (!showing) s.open('camera')
          }}
          title={showing || poseViewport ? '查看预览机位 · 0' : '拖动和滚轮将修改拍摄机位'}
        >
          <Camera />
          机位视角
        </button>
        {poseViewport && shooting && !showing && (
          <button aria-pressed={adjustCamera} onClick={() => adjust(!adjustCamera)}>
            {adjustCamera ? '结束调机位' : '调整机位'}
          </button>
        )}
        {poseViewport && !shooting && (
          <button
            title="切换投影 · 5"
            aria-label="切换投影"
            aria-pressed={ortho}
            onClick={() => setOrtho(!ortho)}
          >
            {ortho ? '正交' : '透视'}
          </button>
        )}
      </div>
      <div className="ph-scene-tools ph-float" style={toolbar ? undefined : { display: 'none' }}>
        {poseViewport &&
          tools.map(([key, label, Icon]) => (
            <button
              key={key}
              title={label}
              aria-label={label.split(' · ')[0]}
              aria-pressed={tool === 'select' && ctl.tool === key}
              onClick={() => {
                choose('select')
                ctl.changeTool(key)
              }}
            >
              <Icon />
            </button>
          ))}
        {s.personTab === 'person' && (s.tab === 'person' || s.tab === 'pose') && !shooting && !showing && (
          <button
            title={editJoints ? '返回站位 · Esc' : '进入摆姿'}
            aria-label={editJoints ? '返回站位' : '进入摆姿'}
            aria-pressed={editJoints}
            disabled={!s.ready}
            onClick={() => {
              choose('select')
              s.toggle()
            }}
          >
            <PersonStanding />
          </button>
        )}
        {poseViewport && editJoints && (
          <>
            <i />
            <button
              title="显示全部关节"
              aria-label="显示全部关节"
              aria-pressed={showRig}
              onClick={() => toggleRig(!showRig)}
            >
              <Bone />
            </button>
            <button
              title="侧视 · 调纵深"
              aria-label="侧视"
              aria-pressed={sideOpen}
              onClick={() => toggleDepth(!depth)}
            >
              <PanelRightOpen />
            </button>
          </>
        )}
        {poseViewport && <i />}
        {(
          [
            ...(!poseViewport ? ([['select', '选择与移动', SquareMousePointer]] as const) : []),
            ['orbit', '环绕', Orbit],
            ['pan', '平移视图', Hand],
          ] as const
        ).map(([id, title, Icon]) => (
          <button
            key={id}
            aria-label={title}
            title={title}
            aria-pressed={id === tool}
            onClick={() => choose(id)}
          >
            <Icon />
          </button>
        ))}
        <i />
        <button aria-label="影棚全景" title="回到影棚全景" onClick={home}>
          <Scan />
        </button>
        <button aria-label="聚焦人物" title="聚焦人物，收起器材" disabled={!s.ready} onClick={frame}>
          <Focus />
        </button>
        <button
          aria-label="显示器材"
          title={equipment ? '隐藏器材，保留照明和取景' : '显示摄影机、摄影灯和支架'}
          disabled={ink || shooting}
          aria-pressed={equipment && !shooting && !ink}
          onClick={() => show(!equipment)}
        >
          <SunMedium />
        </button>
        <button
          aria-label="地面网格"
          title="地面网格"
          disabled={shooting || ink}
          aria-pressed={grid && !shooting && !ink}
          onClick={() => lines(!grid)}
        >
          <Grid2X2 />
        </button>
        <button
          aria-label="测距"
          title="到人物的水平距离"
          disabled={!controls}
          aria-pressed={measure && controls}
          onClick={() => dim(!measure)}
        >
          <Ruler />
        </button>
        <button aria-label="剪影" title="检查剪影" aria-pressed={ink} onClick={() => silhouette(!ink)}>
          <ScanFace />
        </button>
      </div>
      <div className="ph-view-zoom ph-float">
        <button disabled={showing && shooting} aria-label="拉远" title="拉远" onClick={() => zoom(1.15)}>
          <Minus />
        </button>
        <button disabled={showing && shooting} aria-label="拉近" title="拉近" onClick={() => zoom(1 / 1.15)}>
          <Plus />
        </button>
        <button
          title="多角度检查"
          aria-label="多角度检查"
          disabled={!ready || !s.ready}
          onClick={() => check(true)}
        >
          <SquareStack />
        </button>
        <button
          title="检查手与道具的握点"
          aria-label="握点"
          disabled={!pinned.length}
          aria-pressed={contacts}
          onClick={() => showGrip(!contacts)}
        >
          <Crosshair />
        </button>
      </div>
      {moved && !shooting && !showing && (
        <button
          className="ph-framing"
          onClick={() => {
            const next = lensIn(
              { ...free, mm: lens.mm, aspect: lens.aspect, sensor: lens.sensor },
              root.clone().invert(),
            )
            s.set({ ...edit, take: { ...edit.take, lens: next } })
            shift(false)
          }}
          title="沿用当前镜头与画幅，将摄影机移至观察位置"
        >
          <Magnet />
          设为机位
        </button>
      )}
      {rotation && (
        <div className="pv-value" role="status">
          {rotation}
        </div>
      )}
      {ctl.status && (
        <div className="pv-value" role="status">
          <strong>{ctl.status}</strong>
          <span>Enter 确定 · Esc 取消</span>
        </div>
      )}
      <footer className="ph-stage-status">
        <span
          className="pr-camera-info"
          title={`拍摄机位 · ${lens.aspect} · ${lens.mm} mm · 高 ${eye.y.toFixed(2)} m · 视距 ${shot.distance.toFixed(2)} m`}
        >
          <Camera /> {lens.mm} mm
        </span>
        <span>
          {showing
            ? '预览中 · Esc 取消'
            : shooting
              ? adjustCamera
                ? '拖动修改机位'
                : '查看机位 · 拖动返回观察'
              : s.tab === 'person' && s.current
                ? ctl.tool === 'box' || ctl.tool === 'move'
                  ? '拖动人物改站位 · R 旋转'
                  : 'G 移动人物 · R 旋转'
              : editJoints
                ? s.personTab === 'person'
                  ? '拖动身体摆姿 · Esc 返回站位'
                  : poseViewport
                  ? '拖动身体摆姿 · 菱形调弯向'
                  : '拖动关节点调姿态'
                : !poseViewport || s.tab === 'light'
                  ? '拖动灯架移动 · Shift 升降'
                  : s.pickingGrip
                    ? '点选道具表面'
                    : s.tab === 'gear'
                      ? '拖动剑身移动 · 末端调方向'
                      : 'G 移动 · R 旋转 · S 缩放'}
        </span>
        <span className="ph-fill" />
        {s.ready && issues.length > 0 && (
          <button
            className="ph-alert"
            aria-label="取景提示"
            title={issues.join('、')}
            onClick={() => tip(!advice)}
          >
            <TriangleAlert />
            {issues.length}
          </button>
        )}
        <button disabled={!canResetLens} aria-label="还原机位" title="仅还原本镜的摄影机" onClick={resetLens}>
          <RotateCcw />
          还原机位
        </button>
      </footer>
      {inspect && s.ready && <CheckAngles rig={rig} take={take} ink={ink} close={() => check(false)} />}
      {advice && (
        <button className="ph-advice" onClick={() => tip(false)}>
          {issues.join(' · ') || '当前取景没有提醒'} <X />
        </button>
      )}
      {(!ready || failure) && (
        <div className="ph-wait">
          {failure ? <button onClick={() => retry(attempt + 1)}>{failure} · 重试</button> : '正在搭建影棚…'}
        </div>
      )}
    </main>
  )
}
