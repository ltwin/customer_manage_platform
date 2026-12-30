import { Matrix4, Quaternion, Vector3 } from 'three'
import type { SceneObject, SceneTransform } from '../api.ts'
import { type Pose, mergePose } from '../pose/stored.ts'
import { ikChains, solveTwoBone, twoBone } from '../pose/ik.ts'
import { handPoseToQ, type HandSide } from '../pose/semantic.ts'
import { pose, poseFromScene, type Posable } from './pose.ts'
import { editStart, nodeOf, storedRotations } from './poseEdit.ts'
import { inRoot } from './retarget.ts'
import { localMatrix } from '../state/world.ts'

export type Link = NonNullable<SceneObject['bone_links']>[number]
export type Socket = NonNullable<Link['driver']>
export type GripAxis = NonNullable<Socket['grip_axis']>
export function shaft(axis: GripAxis = 'y') {
  return new Vector3().setComponent('xyz'.indexOf(axis.slice(-1)), axis.startsWith('-') ? -1 : 1)
}
export type Space = { rig: Posable; actor: Matrix4; parent: Matrix4 }
export type Report = { bone: string; socket: Vector3; actual: Vector3; error: number; palmGap?: number }
export const v3 = (a: readonly number[]) => new Vector3().fromArray(a)
export const quat = (a: readonly number[]) => new Quaternion().fromArray(a).normalize()
export const rotation = (m: Matrix4) => {
  const q = new Quaternion()
  m.decompose(new Vector3(), q, new Vector3())
  return q.normalize()
}
const pos = (m: Matrix4) => new Vector3().setFromMatrixPosition(m)
export const hand = (s: HandSide) => s + 'Hand'
export const sideOf = (s: string): HandSide => (s === 'rightHand' ? 'right' : 'left')
export { atFrame } from './relations.ts'
export function insertLink(keys: SceneObject['bone_links'], step: Link) {
  return [...(keys ?? []).filter((x) => x.frame !== step.frame), step].sort((a, b) => a.frame - b.frame)
}
export function setRig(p: Posable, value: Pose) {
  pose(p, poseFromScene(value, p.prepared))
}
export function boneMatrix(p: Posable, bone: string) {
  const node = nodeOf(p, bone)
  if (!node) throw Error('骨架缺少 ' + bone + '，请重新选择挂点')
  return inRoot(p.instance.root, node)
}
export const space = (rig: Posable, actor = new Matrix4(), parent = new Matrix4()): Space => ({
  rig,
  actor,
  parent,
})
export function gripPose(input: Pose, side: HandSide) {
  const curl = handPoseToQ(side, { preset: 'grip' })
  return (
    mergePose(
      input,
      Object.fromEntries(Object.entries(curl).map(([k, q]) => [k, { rotation: q.toArray() }])),
    ) ?? {}
  )
}

// Measure a palm once. Save the point and all three rotation axes in the
// wrist's space: opening fingers later must not translate or roll the prop.
export function palmSocket(p: Posable, side: HandSide, point: number[] = [0, 0, 0]): Socket {
  const bone = hand(side),
    wrist = boneMatrix(p, bone)
  const get = (name: string) => pos(boneMatrix(p, side + name)).applyMatrix4(wrist.clone().invert())
  const index = get('IndexProximal'),
    little = get('LittleProximal')
  const c = index.clone().add(little).add(get('MiddleDistal')).add(get('RingDistal')).multiplyScalar(0.25)
  const axis = index.clone().sub(little).normalize()
  const across = get('MiddleProximal').normalize()
  const z = across.clone().cross(axis).normalize()
  if (!z.lengthSq()) throw Error('手部缺少可用的握持方向')
  const frame = new Matrix4().makeBasis(axis.clone().cross(z), axis, z)
  return { bone, point, position: c.toArray(), rotation: rotation(frame).toArray() }
}
// Use the current palm on an already positioned prop as an editable
// model-local anchor (e.g. an imported grip with its origin at the floor).
export function palmPoint(s: Space, bone: string, t: SceneTransform) {
  const h = palmSocket(s.rig, sideOf(bone))
  return v3(h.position)
    .applyMatrix4(boneMatrix(s.rig, bone))
    .applyMatrix4(s.actor)
    .applyMatrix4(s.parent.clone().multiply(localMatrix(t)).invert())
    .toArray()
}
export function needsUniformScale(s: Space) {
  return [s.actor, s.parent].some((m) => {
    const size = new Vector3().setFromMatrixScale(m)
    return Math.abs(size.x - size.y) > 1e-5 || Math.abs(size.y - size.z) > 1e-5
  })
}

export function measure(space: Space, t: SceneTransform, bone: string, point: number[]): Socket {
  const boneLocal = boneMatrix(space.rig, bone)
  const world = space.parent.clone().multiply(localMatrix(t))
  const contact = v3(point).applyMatrix4(world)
  const position = contact.applyMatrix4(space.actor.clone().multiply(boneLocal).invert())
  const relative = rotation(boneLocal)
    .invert()
    .multiply(rotation(space.actor).invert())
    .multiply(rotation(space.parent))
    .multiply(quat(t.rotation))
  return { bone, point, position: position.toArray(), rotation: relative.normalize().toArray() }
}
export function follow(space: Space, socket: Socket, t: SceneTransform): SceneTransform {
  const m = boneMatrix(space.rig, socket.bone)
  const boneToParent = space.parent.clone().invert().multiply(space.actor).multiply(m)
  const q = rotation(space.parent)
    .invert()
    .multiply(rotation(space.actor))
    .multiply(rotation(m))
    .multiply(quat(socket.rotation))
    .normalize()
  const pivot = v3(socket.position).applyMatrix4(boneToParent)
  const offset = v3(socket.point).multiply(v3(t.scale)).applyQuaternion(q)
  return { position: pivot.sub(offset).toArray(), rotation: q.toArray(), scale: t.scale }
}
export function linkTransform(s: Space, key: Link, t: SceneTransform) {
  return key.driver ? follow(s, key.driver, t) : (key.placement ?? t)
}
// An aligned socket can still have a calibrated air gap. A wrist without
// finger landmarks can follow, but cannot certify a new grip.
export const contactMiss = (r: Report) => Math.max(r.error, r.palmGap ?? Infinity)
export const contactNote = (r: Report) =>
  r.palmGap === undefined
    ? '缺少指节，无法验证掌心接触'
    : '手掌距握点 ' + (1000 * contactMiss(r)).toFixed(1) + ' mm'
export function report(s: Space, socket: Socket, t: SceneTransform): Report {
  const goal = v3(socket.point).applyMatrix4(localMatrix(t)).applyMatrix4(s.parent)
  const actual = v3(socket.position).applyMatrix4(boneMatrix(s.rig, socket.bone)).applyMatrix4(s.actor)
  let palmGap: number | undefined
  if (socket.bone === 'leftHand' || socket.bone === 'rightHand') {
    const side = sideOf(socket.bone)
    const tips = ['IndexProximal', 'LittleProximal', 'MiddleDistal', 'RingDistal'].map((part) => side + part)
    if (tips.every((b) => nodeOf(s.rig, b))) {
      const palm = new Vector3()
      for (const bone of tips) palm.add(pos(boneMatrix(s.rig, bone)))
      palmGap = palm.multiplyScalar(0.25).applyMatrix4(s.actor).distanceTo(goal)
    }
  }
  return { bone: socket.bone, socket: goal, actual, error: goal.distanceTo(actual), palmGap }
}

export function wristTarget(s: Space, socket: Socket, t: SceneTransform) {
  const C = boneMatrix(s.rig, socket.bone)
  const object = s.parent.clone().multiply(localMatrix(t))
  const goal = v3(socket.point).applyMatrix4(object).applyMatrix4(s.actor.clone().invert())
  const q = socket.position_only
    ? rotation(C)
    : rotation(s.actor)
        .invert()
        .multiply(rotation(s.parent))
        .multiply(quat(t.rotation))
        .multiply(quat(socket.rotation).invert())
        .normalize()
  const offset = v3(socket.position).multiply(new Vector3().setFromMatrixScale(C)).applyQuaternion(q)
  const wrist = goal.sub(offset)
  return { wrist, q }
}
/** Solve in actor space. IK targets the wrist, not the handle; the two differ
 * by the calibrated palm offset. The native solver caps reach at limb length. */
export function reach(s: Space, current: Pose, socket: Socket, t: SceneTransform): Pose {
  const { rig: p } = s
  const end = socket.bone,
    chain = ikChains[end]
  if (!chain || !end.endsWith('Hand')) throw Error('请指定左手或右手作为接触目标')
  const [a, b] = chain
  const A = boneMatrix(p, a),
    B = boneMatrix(p, b),
    C = boneMatrix(p, end)
  const { wrist, q } = wristTarget(s, socket, t)
  if (!socket.pole && wrist.distanceTo(pos(C)) < 1e-5 && q.angleTo(rotation(C)) < 0.00002) return current
  const limb = twoBone(pos(A), pos(B), pos(C), new Vector3(1, 0, 0).applyQuaternion(rotation(A)))
  const solved = solveTwoBone(limb, wrist, socket.pole ? v3(socket.pole) : undefined)
  const keys = [a, b, end]
  const start = editStart(p, poseFromScene(current, p.prepared), keys)
  const goals = new Map([
    [a, solved.upper.multiply(rotation(A))],
    [b, solved.lower.multiply(rotation(B))],
    [end, q],
  ])
  const patch = storedRotations(p, start, keys, goals)
  const next =
    mergePose(current, Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { rotation: v }]))) ?? {}
  setRig(p, next)
  return next
}
export function resolveLink(s: Space, input: Pose, key: Link, base: SceneTransform) {
  setRig(s.rig, input)
  const transform = linkTransform(s, key, base)
  let next = input
  for (const h of key.targets ?? []) next = reach(s, next, h, transform)
  const contacts = [...(key.driver ? [key.driver] : []), ...(key.targets ?? [])].map((h) =>
    report(s, h, transform),
  )
  return { transform, pose: next, contacts }
}

export function turnPole(s: Space, socket: Socket, angle: number): Socket {
  const [a, b] = ikChains[socket.bone]
  const origin = pos(boneMatrix(s.rig, a))
  const mid = pos(boneMatrix(s.rig, b)).sub(origin)
  const dir = pos(boneMatrix(s.rig, socket.bone)).sub(origin).normalize()
  const normal = mid.addScaledVector(dir, -mid.dot(dir))
  const axis =
    normal.lengthSq() > 1e-9 ? normal.normalize() : new Vector3(socket.bone === 'leftHand' ? 1 : -1, -1, 0)
  return { ...socket, pole: axis.applyAxisAngle(dir, angle).normalize().toArray() }
}
export function withHand(
  s: Space,
  pose: Pose,
  t: SceneTransform,
  side: HandSide,
  point: number[],
  flip = false,
  gripAxis?: GripAxis,
) {
  const closed = gripPose(pose, side)
  setRig(s.rig, closed)
  const slot = palmSocket(s.rig, side, point)
  const q = rotation(s.actor).invert().multiply(rotation(s.parent)).multiply(quat(t.rotation))
  const C = rotation(boneMatrix(s.rig, slot.bone))
  const previous = C.clone().multiply(quat(slot.rotation))
  const up = new Vector3(0, 1, 0)
  const axis = up.clone().applyQuaternion(previous)
  const wanted = shaft(gripAxis)
    .applyQuaternion(q)
    .multiplyScalar(flip ? -1 : 1)
  if (gripAxis) slot.grip_axis = gripAxis
  const handTurn = new Quaternion().setFromUnitVectors(axis, wanted).multiply(C)
  slot.rotation = handTurn.invert().multiply(q).normalize().toArray()
  const posed = reach(s, closed, slot, t)
  return { pose: posed, socket: slot, report: report(s, slot, t) }
}
