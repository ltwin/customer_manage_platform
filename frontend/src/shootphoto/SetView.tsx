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
import { MathUtils, Matrix4, Plane, Raycaster, Vector2, Vector3, type PerspectiveCamera } from 'three'
import { camera, fit, checkFrame, type Lens, type Take } from '../shootpose/frame.ts'
import { handles, type Handle } from '../shootpose/adjust.ts'
import { v, xyz } from '../shootpose/body.ts'
import { Studio, prepareStudio } from '../shootpose/studio.ts'
import { Review } from '../shootpose/Review.tsx'
import { dragJoint, gripStats } from '../shootbinding/grip.ts'
import { modelKey } from '../creative-scene/models/key.ts'
import { aspectOf } from '../creative-scene/cameraOptics.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { type SceneObject } from '../creative-scene/api.ts'
import { actorType, type Draft } from './scene.ts'
import { aperture } from '../creative-scene/fixtures/catalog.ts'
import { meterStudio } from '../shootbinding/version.ts'
import { fLabel } from '../creative-scene/fixtures/incident.ts'
import { useStudio, canMove } from './session.ts'
import { useAssets } from './audition.ts'
import { lensIn, position, relocate, facing } from './spatial.ts'
import { onImageShown } from '../creative-scene/materials/images.ts'
import { loadSet, StudioScene } from './StudioScene.ts'

type Drag = {
  id: number
  start: Vector2
  c: PerspectiveCamera
  initial: Draft
  free: Lens
  key: symbol
  mode: 'orbit' | 'pan' | 'move' | 'height' | 'joint'
  item?: SceneObject
  origin: Vector3
  grab: Vector3
  handle?: Handle
  root: Matrix4
  take: Take
}
const clamp = MathUtils.clamp
const turn = (n: number) => MathUtils.euclideanModulo(n + 180, 360) - 180
const xy = (p: Vector3, c: PerspectiveCamera, w: number, h: number) => {
  const q = p.clone().project(c)
  return {
    x: ((q.x + 1) * w) / 2,
    y: ((1 - q.y) * h) / 2,
    visible: Math.abs(q.z) <= 1 && Math.max(Math.abs(q.x), Math.abs(q.y)) < 1,
  }
}
function floorPoint(cursor: Vector2, c: PerspectiveCamera, w: number, h: number, y: number) {
  const ray = new Raycaster()
  ray.setFromCamera(new Vector2((cursor.x * 2) / w - 1, 1 - (cursor.y * 2) / h), c)
  return ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -y), new Vector3())
}
function depthShift(delta: Vector2, center: Vector3, c: PerspectiveCamera, w: number, h: number) {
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
function openingView(root: Matrix4, close: boolean, objects: SceneObject[], world: (id: string) => Matrix4) {
  const home = startView(root, close)
  if (close || !meterStudio) return home
  const shown = shownIn(objects)
  const axis = position(root)
  const stands = objects.flatMap((o) => {
    if (!o.light || !shown(o.id) || o.light.type === 'directional') return []
    const m = world(o.id)
    const offset = position(m).sub(axis)
    const width =
      o.light.type === 'area'
        ? aperture(o.light).width * new Vector3().setFromMatrixColumn(m, 0).length()
        : 0.24
    return [{ offset, radius: width * 0.5 + 0.44 }]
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
  for (const delta of [0, -18, 18, -30, 30, 44, -44]) {
    const candidate = { ...home, yaw: home.yaw + delta }
    if (clear(candidate)) return candidate
  }
  return home
}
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
  quick,
  resetLens,
  canResetLens,
}: {
  quick: boolean
  resetLens: () => void
  canResetLens: boolean
}) {
  const s = useStudio()
  const assets = useAssets()
  const { showing } = assets
  const { b, scene, current, view, world, edit, select, focus, memory } = s
  const { rig, take, handle, setHandle, change } = view
  const editJoints = view.editJoints && !showing
  const host = useRef<HTMLDivElement>(null),
    surface = useRef<HTMLCanvasElement>(null)
  const device = useRef<StudioScene | null>(null)
  const [size, resize] = useState([0, 0])
  const [grid, lines] = useState(memory.grid ?? true),
    [equipment, show] = useState(memory.equipment ?? !quick),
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
  const [advice, tip] = useState(false)
  const root = world(b.actor.id),
    focusRoot = world(focus.id)
  const [free, look] = useState(() => memory.orbit ?? openingView(root, quick, scene.objects, world))
  useEffect(() => {
    Object.assign(memory, { orbit: free, shooting, equipment, measure, grid })
  }, [free, shooting, equipment, measure, grid, memory])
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
  const lens = edit.take.lens,
    shot = lensIn(lens, root)
  const aspect = shooting ? aspectOf(shot.aspect) : size[0] / (size[1] || 1) || 1
  const h = Math.max(1, Math.round(Math.min(size[1], size[0] / aspect))),
    w = Math.max(1, Math.round(h * aspect))
  // Independent, uncropped working view. Only the explicit camera view affects a shot.
  const orbit = { ...free, mm: (Math.min(1, aspect / 1.32) * 40) / Math.max(1, aspect), aspect: w + ':' + h }
  const c = camera(shooting ? shot : orbit)
  const eye = camera(shot).position
  const issues = useMemo(() => checkFrame(rig, take), [rig, take])
  const pinned = useMemo(() => take.gear.flatMap((g) => gripStats(rig, take, g)), [rig, take])
  const navigate = (next: Lens, key?: string | symbol) => {
    if (shooting) s.set({ ...edit, take: { ...edit.take, lens: lensIn(next, root.clone().invert()) } }, key)
    else {
      look(next)
      shift(true)
    }
  }
  const zoom = (factor: number) => {
    const l = shooting ? shot : free
    navigate({ ...l, distance: clamp(l.distance * factor, 0.16, 99) }, 'zoom')
  }
  const wheel = useEffectEvent((e: WheelEvent) => {
    if (!drag.current) zoom(Math.exp(clamp(e.deltaY * (e.deltaMode === 1 ? 16 : 1) * 0.0014, -0.36, 0.36)))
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
    mount.addEventListener('wheel', scroll, { passive: false })
    return () => {
      ob.disconnect()
      mount.removeEventListener('wheel', scroll)
    }
  }, [])
  useLayoutEffect(() => {
    const d = new StudioScene(surface.current!, b.models)
    device.current = d
    const proof = s.proof
    return () => {
      proof.detach()
      d.dispose()
      device.current = null
    }
  }, [b, attempt, s.proof])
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
    if (!d || w < 2 || h < 2) return
    try {
      const [gpu] = await Promise.all([prepareStudio(), loadSet(scene, b.models)])
      if (!active() || device.current !== d) return
      const dpr = window.devicePixelRatio || 1
      d.draw(
        gpu,
        scene,
        c,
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
    let active = true
    const job = requestAnimationFrame(() => void draw(() => active))
    return () => {
      active = false
      cancelAnimationFrame(job)
    }
  }, [w, h, scene, free, shooting, grid, equipment, ink, s.solo, current?.id, attempt, keys])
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
  const begin = (e: Pointer, part?: Handle, id?: string, lift = false) => {
    if (drag.current || e.button > 2) return
    e.preventDefault()
    e.stopPropagation()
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
    const hit =
      !showing && !id && e.button === 0 && tool === 'select' && !shooting && !part
        ? device.current?.pick(c, new Vector2((2 * p.x) / w - 1, 1 - (2 * p.y) / h))
        : undefined
    const key = id ?? hit?.id
    const item = key ? scene.objects.find((o) => o.id === key) : undefined
    const group = part ? focusRoot : root
    let target = v((shooting ? shot : free).target)
    let mode: Drag['mode'] = tool === 'pan' || e.button !== 0 || e.shiftKey ? 'pan' : 'orbit'
    if (part) {
      setHandle(part)
      rig.set(take.pose)
      target = rig.point(part).applyMatrix4(focusRoot)
      mode = 'joint'
    } else if (item) {
      select(item.id)
      if (!canMove(s, item)) return
      target = position(world(item.id))
      mode = lift || e.shiftKey ? 'height' : 'move'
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
      free: shooting ? shot : free,
      initial: edit,
      item,
      handle: part,
      take,
      root: group,
      key: Symbol('studio drag'),
    }
    start(true)
  }
  const travel = (e: Pointer) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const p = cursor(e),
      delta = p.clone().sub(d.start),
      l = d.free
    if (delta.lengthSq() < 5) return
    if (d.mode === 'orbit')
      navigate(
        { ...l, yaw: turn(l.yaw - 0.31 * delta.x), elevation: clamp(l.elevation + delta.y * 0.26, -85, 87) },
        d.key,
      )
    else if (d.mode === 'pan')
      navigate({ ...l, target: xyz(d.origin.clone().sub(depthShift(delta, d.origin, d.c, w, h))) }, d.key)
    else if (d.handle) {
      const next = d.origin
        .clone()
        .add(depthShift(delta, d.origin, d.c, w, h))
        .applyMatrix4(d.root.clone().invert())
      change(dragJoint(rig, d.take, d.handle, next), d.key)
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
  const end = (e: Pointer) => {
    if (drag.current?.id === e.pointerId) {
      drag.current = undefined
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
    look(openingView(world(focus.id), false, scene.objects, world))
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
  const props = !shooting && !ink && equipment
  const lamps = scene.objects.filter((o) => o.light && visible(o.id))
  const chosen = current && canMove(s, current) ? current : undefined
  const markers = scene.objects.filter(
    (o) =>
      visible(o.id) && (o.id === b.shot.camera_object_id || !!o.light || actorType(o) || o.id === chosen?.id),
  )
  const here = chosen && position(world(chosen.id))
  const base = position(root)
  const at = here && xy(here, c, w, h)
  const target =
    here && chosen?.light && chosen.light.type !== 'point'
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
  const controls = !showing && props && s.tab !== 'pose'
  return (
    <main className="ph-stage" data-trying={showing} aria-label="三维影棚">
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
        onPointerMove={travel}
        onPointerCancel={end}
        onPointerUp={end}
        onLostPointerCapture={end}
        onContextMenu={(e) => e.preventDefault()}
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
          <canvas aria-label="3D 分镜预演" ref={surface} />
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
                      <line
                        x1={at.x}
                        y1={at.y}
                        x2={aim.x}
                        y2={aim.y}
                        stroke="#ffbe61"
                        strokeDasharray="5 5"
                      />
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
                  if (person && editJoints && !recipient) return null
                  const pos = position(world(o.id))
                  const p = xy(person ? pos.clone().add(new Vector3(0, 1.96, 0)) : pos, c, w, h)
                  if (!p.visible || p.y < 12 || p.y > h - 12) return null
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
                      {(recipient ? person : active) && (
                        <strong>{o.camera ? lens.mm + ' mm' : o.name}</strong>
                      )}
                    </button>
                  )
                })}
              {editJoints &&
                (Object.keys(handles) as Handle[]).map((k) => {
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
                  {pinned.map(({ actual, socket, error }, i) => {
                    const a = xy(actual.clone().applyMatrix4(focusRoot), c, w, h),
                      t = xy(socket.clone().applyMatrix4(focusRoot), c, w, h)
                    return (
                      <g key={i} stroke={error > 0.003 ? '#ff8060' : '#63d4c8'}>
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
      <div className="ph-view-switch ph-float">
        <button aria-pressed={!shooting} onClick={() => through(false)} title="环绕观察，不影响机位">
          <Eye />
          自由观察
        </button>
        <button
          aria-pressed={shooting}
          onClick={() => {
            through(true)
            if (!showing) s.open('camera')
          }}
          title={showing ? '查看预览机位' : '拖动和滚轮将修改拍摄机位'}
        >
          <Camera />
          机位视角
        </button>
      </div>
      <div className="ph-scene-tools ph-float">
        {(
          [
            ['select', '选择与移动', SquareMousePointer],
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
          title="显示摄影机和灯架"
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
              ? '拖动修改机位'
              : editJoints
                ? '拖动关节点调姿态'
                : '拖动物件移动 · Shift 升降'}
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
