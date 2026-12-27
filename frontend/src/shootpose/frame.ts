import { Box3, Euler, Matrix4, MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three'
import { objectWorldMatrix } from '../creative-scene/pose/solvePose.ts'
import { aspectOf, fullFrame, verticalFov, type Sensor } from '../creative-scene/cameraOptics.ts'
import { humanBones } from '../creative-scene/rig/bones.ts'
import { primitiveGeometry } from '../creative-scene/builtins/geometry.ts'
import type { Pose } from '../creative-scene/pose/stored.ts'
import type { PosePart } from '../creative-scene/pose/semantic.ts'
import type { PoseAsset } from '../creative-scene/pose/library.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import { angles, type Body, type BodyRig, female, rad, sides, v, type Vec, xyz } from './body.ts'
import { retarget } from './retarget.ts'
import { type Gear, type Seat, furnishing, mount, swap, supported } from './props.ts'

export const ratios = ['2:3', '4:5', '3:4', '9:16', '1:1', '3:2', '16:9','21:9'] as const
export type Lens = {
  yaw: number
  elevation: number
  roll: number
  target: Vec
  distance: number
  mm: number
  sensor?: Sensor
  aspect: string
}
export type Light = { azimuth: number; height: number; intensity: number; fill: number; rim: number }
export const lens = (yaw = 0, elevation = 0, mm = 55, aspect = '4:5', roll = 0): Lens => ({
  yaw,
  elevation,
  roll,
  mm,
  aspect,
  distance: (mm * 2.12) / 36,
  target: [0, 0.91, 0],
})
export type Take = { body: Body; pose: Pose; gear: Gear[]; seat?: Seat; lens: Lens; light: Light }
export const blankTake = (): Take => ({
  body: female,
  pose: {},
  gear: [],
  lens: lens(),
  light: { azimuth: -43, height: 50, intensity: 2.45, fill: 1.05, rim: 1.9 },
})

export function camera(spec: Lens) {
  const { target, yaw, elevation, roll, distance, mm, aspect } = spec
  const a = aspectOf(aspect)
  const c = new PerspectiveCamera(verticalFov(mm, spec.sensor ?? fullFrame, a), a, 0.025, 200)
  c.quaternion.copy(angles([yaw, -elevation, roll]))
  c.position.set(0, 0, distance).applyQuaternion(c.quaternion).add(v(target))
  c.updateMatrixWorld(true)
  return c
}

export function lensOf(o: SceneObject, pivot = new Vector3(0, 0.95, 0)): Lens {
  const rot = new Quaternion().fromArray(o.transform.rotation)
  const dir = new Vector3(0, 0, -1).applyQuaternion(rot)
  const pos = v(o.transform.position)
  const dist = Math.max(0.01, pivot.clone().sub(pos).dot(dir))
  const e = new Euler().setFromQuaternion(rot, 'YXZ')
  return {
    mm: o.camera?.focal_mm ?? 50,
    sensor: o.camera?.sensor_mm?.length === 2 ? [o.camera.sensor_mm[0], o.camera.sensor_mm[1]] : undefined,
    aspect: o.camera?.aspect ?? '3:2',
    target: xyz(pos.addScaledVector(dir, dist)),
    distance: dist,
    yaw: MathUtils.radToDeg(e.y),
    elevation: -MathUtils.radToDeg(e.x),
    roll: MathUtils.radToDeg(e.z),
  }
}
// A borrowed camera needs the same view relative to the subject even when
// they were grouped, scaled or moved away from the scene origin.
export function relativeLens(objects: SceneObject[], cam: SceneObject, actor?: SceneObject) {
  const map = new Map(objects.map((o) => [o.id, o]))
  const matrix = objectWorldMatrix(map, cam.id)
  if (actor) matrix.premultiply(objectWorldMatrix(map, actor.id).invert())
  const pos = new Vector3(),
    rotation = new Quaternion(),
    scale = new Vector3()
  matrix.decompose(pos, rotation, scale)
  // A skewed or reflected frame cannot be represented by an orbit camera.
  if (
    Math.min(...scale.toArray()) < 0.000001 ||
    Math.abs(rotation.lengthSq() - 1) > 0.00001 ||
    Math.abs(scale.x / scale.y - 1) > 0.00001 ||
    Math.abs(scale.z / scale.y - 1) > 0.00001
  )
    return
  const l = lensOf({
    ...cam,
    transform: { position: xyz(pos), rotation: rotation.toArray(), scale: [1, 1, 1] },
  })
  if (l.distance > 100) return
  return l
}

export function equipment(rig: BodyRig, t: Take) {
  rig.set(t.pose)
  return [...t.gear.flatMap((g) => mount(rig, g).objects), ...(t.seat ? furnishing(t.seat) : [])]
}

const transform = (o: SceneObject) =>
  new Matrix4().compose(
    v(o.transform.position),
    new Quaternion().fromArray(o.transform.rotation),
    v(o.transform.scale),
  )
export function itemCorners(objects: SceneObject[]) {
  const parents = new Map(objects.filter((o) => o.kind === 'group').map((o) => [o.id, transform(o)]))
  const points: Vector3[] = []
  for (const o of objects) {
    const p = o.primitive
    if (!p) continue
    const g = primitiveGeometry(p.builtin, p.params)
    if (!g) continue
    g.computeBoundingBox()
    const m = transform(o)
    const par = parents.get(o.parent_id ?? '')
    if (par) m.premultiply(par)
    const { min, max } = g.boundingBox!
    for (const x of [min.x, max.x])
      for (const y of [min.y, max.y])
        for (const z of [min.z, max.z]) points.push(new Vector3(x, y, z).applyMatrix4(m))
    g.dispose()
  }
  return points
}
// Full-body framing uses the visible solid, not the nominal height. Include
// the reach of both mitts, headroom, toes and equipment at their own depths.
export function extent(rig: BodyRig, t: Take, withGear = true) {
  rig.set(t.pose)
  const points: Vector3[] = []
  const add = (p: Vector3, r: number) => {
    for (const i of ['x', 'y', 'z'] as const)
      for (const offset of [-r, r]) {
        const p1 = p.clone()
        p1[i] += offset
        points.push(p1)
      }
  }
  const head = rig.point('head'),
    rotation = rig.rotation('head')
  add(head, 0.119)
  add(
    head
      .clone()
      .add(
        new Vector3(0, 0.09, 0.015).applyQuaternion(
          rotation.multiply(rig.rig.prepared!.tPose.get('head')!.clone().invert()),
        ),
      ),
    0.13,
  )
  for (const k of humanBones) {
    if (!rig.rig.mapping[k]) continue
    add(
      rig.point(k),
      k.endsWith('Leg') || k.endsWith('Arm') || k === 'hips' || k === 'chest'
        ? 0.085
        : k.endsWith('Toes') || k.endsWith('Foot')
          ? 0.078
          : 0.028,
    )
  }
  if (withGear) points.push(...itemCorners(t.gear.flatMap((g) => mount(rig, g).objects)))
  return points
}

export function fit(rig: BodyRig, t: Take, margin = 1.07, withGear = true): Lens {
  const pts = extent(rig, t, withGear)
  const spec = t.lens,
    c = camera(spec),
    inv = c.quaternion.clone().invert()
  pts.forEach((p) => p.applyQuaternion(inv))
  const box = new Box3().setFromPoints(pts)
  const ctr = box.getCenter(new Vector3())
  const vy = Math.tan(rad(c.fov / 2)),
    vx = vy * c.aspect
  let distance = 0
  for (let i = 0; i < 4; i++) {
    distance = Math.max(
      ...pts.map(
        (p) => p.z - ctr.z + margin * Math.max(Math.abs(p.x - ctr.x) / vx, Math.abs(p.y - ctr.y) / vy),
      ),
    )
    const projected = new Box3().setFromPoints(
      pts.map((p) =>
        p
          .clone()
          .sub(ctr)
          .multiplyScalar(distance / (distance - p.z + ctr.z)),
      ),
    )
    const correction = projected.getCenter(new Vector3())
    ctr.x += correction.x
    ctr.y += correction.y
  }
  return { ...spec, target: xyz(ctr.applyQuaternion(c.quaternion)), distance }
}

// A shot stores a camera explicitly. A pose only suggests framing. A partial
// application never changes the lens, opposite limb or the selected props.
export type Base = { title: string; description: string; asset: PoseAsset; guide?: Take }
export type Blend = { part: PosePart; mirror: boolean; amount: number; gear: boolean; framing: boolean }
export const whole: Blend = { part: 'all', mirror: false, amount: 1, gear: true, framing: true }
function mirrorGear(g: Gear): Gear {
  const item = { ...g, side: swap(g.side), roll: -g.roll }
  if (!g.link) return item
  const link = structuredClone(g.link)
  const mirrorPoint = (v: number[]) => [-v[0], v[1], v[2]]
  const mirrorQ = (q: number[]) => [q[0], -q[1], -q[2], q[3]]
  if (link.placement) {
    link.placement.position = mirrorPoint(link.placement.position)
    link.placement.rotation = mirrorQ(link.placement.rotation)
  }
  for (const h of [...(link.driver ? [link.driver] : []), ...(link.targets ?? [])]) {
    h.bone = h.bone.replace(/^(left|right)/, (s) => (s === 'left' ? 'right' : 'left'))
    h.point = mirrorPoint(h.point)
    h.position = mirrorPoint(h.position)
    h.rotation = mirrorQ(h.rotation)
    if (h.pole) h.pole = mirrorPoint(h.pole)
  }
  return { ...item, link }
}
export function tryPose(rig: BodyRig, t: Take, base: Base, options: Blend, reference?: BodyRig): Take {
  const { part, mirror, amount } = options
  if (!amount) return t
  let asset = base.asset
  if (
    part === 'all' &&
    base.guide &&
    reference &&
    reference.id === base.guide.body &&
    reference.id !== rig.id
  ) {
    const adapted = retarget(reference, rig, { ...base.guide, pose: reference.apply({}, asset) })
    asset = rig.asset(adapted.pose)
  }
  const pose = rig.apply(t.pose, asset, part, mirror, amount)
  const next = { ...t, pose }
  if (part !== 'all') return next
  const guide = base.guide
  // A partial/native asset with no stage suggestion shouldn't strip props
  // or reframe the scene when applied with the default selection.
  if (!guide) return next
  if (options.gear) {
    next.gear = guide.gear.map((g) => (mirror ? mirrorGear(g) : g))
    const s = guide.seat
    next.seat = s && mirror ? { ...s, pos: [-s.pos[0], s.pos[1], s.pos[2]], yaw: -s.yaw } : s
  }
  if (options.framing) {
    // An unmodified full pose can have a deliberately cropped or off-centre
    // camera. Refit only when adapting the body, blend, props or reflection.
    if (rig.id === guide.body && !mirror && amount === 1 && options.gear) {
      next.lens = guide.lens
      return next
    }
    next.lens = {
      ...t.lens,
      yaw: (mirror ? -1 : 1) * guide.lens.yaw,
      elevation: guide.lens.elevation,
      roll: (mirror ? -1 : 1) * guide.lens.roll,
      mm: guide.lens.mm,
      sensor: guide.lens.sensor,
      aspect: guide.lens.aspect,
    }
    next.lens = fit(rig, next)
  }
  return next
}
export function checkFrame(rig: BodyRig, t: Take, airborne = false) {
  const c = camera(t.lens),
    warnings: string[] = []
  const anchors = extent(rig, t, false)
  const isOut = (p: Vector3) => {
    const d = p.clone().project(c)
    return Math.abs(d.x) > 1 || Math.abs(d.y) > 1 || Math.abs(d.z) > 1
  }
  if (anchors.some(isOut)) warnings.push('人体靠边或被裁切')
  const floor = sides.map((s) =>
    Math.min(rig.point(s + 'Foot').y - (t.body === female ? 0.079 : 0.096), rig.point(s + 'Toes').y - 0.025),
  )
  if (!airborne && Math.min(...floor) > 0.05 && !t.seat) warnings.push('双脚离地，确认抓拍方式')
  if (Math.min(...floor) < -0.04) warnings.push('检查脚底是否穿地')
  for (const g of t.gear) {
    const m = mount(rig, g),
      pts = itemCorners(m.objects)
    if (pts.some(isOut)) warnings.push(g.kind + '部分出画')
    if (pts.some((p) => p.y < -0.015)) warnings.push(g.kind + '触地或穿地')
    if (g.two && (m.aligned < 0.86 || m.support < 0.86)) warnings.push('检查手腕与握柄方向')
    if (!supported(g, m.gap)) warnings.push(g.two ? '核对双手间距与握点' : '检查握点是否在柄上')
  }
  return [...new Set(warnings)]
}
