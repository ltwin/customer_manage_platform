import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three'
import type { EvaluatedScene, SceneObject, SceneTransform } from '../api.ts'
import { aspectOf, clampFocus, verticalFov } from '../cameraOptics.ts'
import { cameraDefaults } from '../state/cameraDefaults.ts'
import { localMatrix } from '../state/world.ts'
import { atFrame } from './relations.ts'

export type Tracking = NonNullable<SceneObject['tracking']>
export type TrackPoint = NonNullable<Tracking['target']>
type Joint = (actor: SceneObject, key: string) => Vector3
export type TrackResult = {
  source: SceneObject
  point?: Vector3
  focus?: Vector3
  error?: string
  // Map authored parent-space positions to displayed ones. Invert it on G.
  follow?: Matrix4
  // Orientation immediately before a manual adjustment.
  aimed?: Quaternion
}
const reports = new WeakMap<SceneObject, TrackResult>()
export const trackingOf = (o: SceneObject) => reports.get(o)
export const authoredObject = (o: SceneObject) => trackingOf(o)?.source ?? o
export const hasTracking = (o: SceneObject) => !!(o.tracking?.target || o.tracking?.focus)
const position = (m: Matrix4) => new Vector3().setFromMatrixPosition(m)
const rotation = (m: Matrix4) => {
  const q = new Quaternion()
  m.decompose(new Vector3(), q, new Vector3())
  return q.normalize()
}
const unit = (v: number[]) => new Quaternion().fromArray(v).normalize()
const Z = new Vector3(0, 0, 1)
const forward = new Vector3(0, 0, -1)

function pictureRay(o: SceneObject, key: Tracking) {
  if (!o.camera || !key.anchor) return forward.clone()
  const cam = { ...cameraDefaults, ...o.camera }
  const aspect = aspectOf(cam.aspect)
  const tan = Math.tan(MathUtils.degToRad(verticalFov(cam.focal_mm, cam.sensor_mm, aspect)) / 2)
  const [u, v] = key.anchor
  return new Vector3((2 * u - 1) * tan * aspect, (1 - 2 * v) * tan, -1).normalize()
}

// qYXZ * ray = direction. Solve pitch before yaw with the requested roll
// already applied. Near a pole the selected off-axis ray may not reach
// the target at any yaw. Preserve framing there with a minimum swing.
function upright(direction: Vector3, ray: Vector3, roll: number) {
  const r = ray.clone().applyAxisAngle(Z, roll)
  const span = Math.hypot(r.y, r.z)
  if (Math.abs(direction.y) <= span + 1e-10 && Math.hypot(direction.x, direction.z) > 1e-7) {
    const pitch = Math.asin(MathUtils.clamp(direction.y / span, -1, 1)) - Math.atan2(r.y, -r.z)
    const z = r.y * Math.sin(pitch) + r.z * Math.cos(pitch)
    const yaw = Math.atan2(-direction.x, -direction.z) - Math.atan2(-r.x, -z)
    return new Quaternion().setFromEuler(new Euler(pitch, yaw, roll, 'YXZ'))
  }
  const q = new Quaternion()
    .setFromUnitVectors(forward, direction)
    .multiply(new Quaternion().setFromAxisAngle(Z, roll))
  return q.multiply(new Quaternion().setFromUnitVectors(ray, forward))
}

function aim(o: SceneObject, key: Tracking, q: Quaternion, direction: Vector3) {
  const roll = MathUtils.degToRad(key.roll_deg ?? 0)
  const axis = o.camera || o.light ? '-z' : (key.axis ?? 'z')
  const a = new Vector3().setComponent('xyz'.indexOf(axis.slice(-1)), axis.startsWith('-') ? -1 : 1)
  const ray = o.camera ? pictureRay(o, key) : a
  if (key.mode === 'upright') {
    const frame = upright(direction, o.camera ? ray : forward, roll)
    return o.camera ? frame : frame.multiply(new Quaternion().setFromUnitVectors(a, forward))
  }
  const tilted = q.clone().multiply(new Quaternion().setFromAxisAngle(a, -roll))
  return new Quaternion().setFromUnitVectors(ray.clone().applyQuaternion(tilted), direction).multiply(tilted)
}

export function targetFilter(objects: readonly SceneObject[], owner: string, frame: number) {
  const byID = new Map(objects.map((o) => [o.id, o]))
  const seen = new Set<string>()
  const unsafe = new Set<string>()
  const depends = (key?: string | null): boolean => {
    if (!key) return false
    if (key === owner || unsafe.has(key)) return true
    if (seen.has(key)) return false
    seen.add(key)
    const o = byID.get(key)
    const blocked =
      !!o &&
      (depends(o.parent_id) ||
        depends(o.tracking?.target?.object_id) ||
        depends(atFrame(o.bone_links, frame)?.actor_id))
    if (blocked) unsafe.add(key)
    return blocked
  }
  return (id: string) => !depends(id)
}
export function canTarget(objects: readonly SceneObject[], owner: string, id: string, frame: number) {
  return targetFilter(objects, owner, frame)(id)
}

export function trackRefs(o: SceneObject) {
  const points: TrackPoint[] = []
  const add = (t?: Tracking) => {
    if (t?.target) points.push(t.target)
    if (t?.focus) points.push(t.focus)
  }
  add(o.tracking)
  for (const k of o.animation?.tracking?.keys ?? []) add(k.value as Tracking)
  return points
}

// Targets are taken from the final rig, after IK and sockets. Only walk
// dependencies reached by active constraints. A focus-only dependency may
// legitimately point back at the owner, so evaluate optical depth last.
export function resolveTracking(input: EvaluatedScene, joint?: Joint): EvaluatedScene {
  if (!input.objects.some(hasTracking)) return input
  const objects = new Map(input.objects.map((o) => [o.id, o]))
  const worlds = new Map<string, Matrix4>()
  const visiting = new Set<string>()
  const points = new Map<string, Vector3>()
  function target(p: TrackPoint) {
    const item = objects.get(p.object_id)
    if (!item) throw Error('目标已移除，请重新拾取')
    const root = world(item.id)
    const key = item.id + ':' + (p.bone ?? '')
    let at = points.get(key)
    if (!at) {
      if (p.bone && !joint) throw Error('正在准备目标骨架')
      at = p.bone && joint ? joint(item, p.bone).clone().applyMatrix4(root) : position(root)
      points.set(key, at)
    }
    const point = at.clone()
    if (p.offset_m) point.add(new Vector3().fromArray(p.offset_m).applyQuaternion(rotation(root)))
    return { point, root }
  }
  function world(id: string | null): Matrix4 {
    if (!id) return new Matrix4()
    const existing = worlds.get(id)
    if (existing) return existing
    const owner = objects.get(id)
    if (!owner) return new Matrix4()
    if (visiting.has(id)) throw Error('循环跟踪，请更换目标')
    visiting.add(id)
    const parent = world(owner.parent_id)
    const t = owner.tracking
    let result = owner
    if (t?.target || t?.focus) {
      const report: TrackResult = { source: owner }
      result = { ...owner }
      try {
        if (t.target) {
          const { point, root } = target(t.target)
          report.point = point
          if (!t.disabled) result.transform = solve(owner, t, parent, root, point, report)
        }
      } catch (error) {
        report.error = (error as Error).message
      }
      objects.set(id, result)
      reports.set(result, report)
    }
    const matrix = parent.clone().multiply(localMatrix(result.transform))
    worlds.set(id, matrix)
    visiting.delete(id)
    return matrix
  }
  for (const o of input.objects) if (hasTracking(o)) world(o.id)
  for (const o of objects.values()) {
    const key = o.tracking,
      report = reports.get(o)
    if (!o.camera || !key?.focus || key.disabled || !report) continue
    try {
      const { point } = target(key.focus)
      report.focus = point
      const frame = world(o.id)
      const depth = point.clone().sub(position(frame)).dot(forward.clone().transformDirection(frame))
      if (depth <= 0) throw Error('对焦点在相机后方')
      const c = { ...cameraDefaults, ...o.camera }
      o.camera = { ...o.camera, focus_object_id: '', focus: clampFocus(depth, c.near, c.far, c.focal_mm) }
    } catch (error) {
      report.error = (error as Error).message
    }
  }
  return { ...input, objects: [...objects.values()] }
}

function solve(
  o: SceneObject,
  t: Tracking,
  parent: Matrix4,
  root: Matrix4,
  point: Vector3,
  report: TrackResult,
) {
  const local = o.transform
  const inv = parent.clone().invert()
  const p = new Vector3().fromArray(local.position)
  const q = unit(local.rotation)
  const scale = new Vector3().setFromMatrixScale(parent).toArray()
  if (Math.max(...scale) / Math.min(...scale) > 1.00001) throw Error('请先将父级改为等比缩放')
  const frame = rotation(parent)
  let pos = local.position
  if (t.origin_m || t.basis) {
    const pivot = position(root)
    const origin = t.origin_m ? new Vector3().fromArray(t.origin_m) : pivot
    const delta = t.basis ? rotation(root).multiply(unit(t.basis).invert()) : new Quaternion()
    const offset = pivot.clone().sub(origin.clone().applyQuaternion(delta))
    report.follow = inv
      .clone()
      .multiply(new Matrix4().makeRotationFromQuaternion(delta).setPosition(offset))
      .multiply(parent)
    pos = p.applyMatrix4(report.follow).toArray()
    q.premultiply(frame.clone().invert().multiply(delta).multiply(frame))
  }
  if (t.mode) {
    const d = point.clone().sub(p.applyMatrix4(parent))
    if (d.lengthSq() < 1e-12) {
      report.error = '目标与物件重合，暂时保持原朝向'
      return { ...local, position: pos, rotation: q.toArray() }
    }
    const aimed = aim(o, t, frame.clone().multiply(q), d.normalize())
    const dest = frame.clone().invert().multiply(aimed).normalize()
    q.slerp(dest, t.influence ?? 1)
    // Manual R is a trim on top of the weighted result. Extrapolating
    // 1 / influence wraps past 180 degrees for small weights.
    report.aimed = q.clone()
    if (t.rotation_offset) q.multiply(unit(t.rotation_offset))
  }
  return { ...local, position: pos, rotation: q.normalize().toArray() }
}

// G edits the base position, R edits the offset from the solved rotation.
// Never feed an evaluated pose or focus distance into a source channel.
export function editTransform(o: SceneObject, next: SceneTransform): SceneObject {
  const result = trackingOf(o)
  if (!result || o.tracking?.disabled) return { ...authoredObject(o), transform: next }
  const { source, follow, aimed } = result
  const transform = { ...source.transform, scale: next.scale }
  const delta = new Vector3().fromArray(next.position).sub(new Vector3().fromArray(o.transform.position))
  if (delta.lengthSq() > 1e-14) {
    transform.position = follow
      ? new Vector3().fromArray(next.position).applyMatrix4(follow.clone().invert()).toArray()
      : next.position
  }
  const q = unit(next.rotation)
  let tracking = source.tracking
  if (q.angleTo(unit(o.transform.rotation)) > 1e-6) {
    if (aimed) {
      tracking = { ...tracking, rotation_offset: aimed.clone().invert().multiply(q).normalize().toArray() }
    } else transform.rotation = follow ? rotation(follow).invert().multiply(q).toArray() : q.toArray()
  }
  return { ...source, transform, tracking }
}
