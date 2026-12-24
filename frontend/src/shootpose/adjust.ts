import { Quaternion, Vector3 } from 'three'
import { type BodyRig, type Vec, xyz, rad, v, up, sides } from './body.ts'
import { type Take, fit } from './frame.ts'
import type { EditKey } from './history.ts'
import {
  type HandSide,
  type HandPreset,
  type FingerName,
  type PosePart,
  handFingerBones,
  handPoseToQ,
} from '../creative-scene/pose/semantic.ts'
import type { PoseIKEnd, IKTargetSpec } from '../creative-scene/pose/solvePose.ts'
import { type Gear, type Item, gear, swap, mount, supported, canShare } from './props.ts'

export const partNames: Record<PosePart, string> = {
  all: '全身',
  upper: '上半身',
  lower: '下半身',
  torso: '躯干',
  head: '头颈',
  left_arm: '左臂',
  right_arm: '右臂',
  left_hand: '左手指',
  right_hand: '右手指',
  legs: '双腿',
}
export type Handle = PoseIKEnd | 'hips'
export type Rotation =
  | 'head'
  | 'chest'
  | 'spine'
  | 'hips'
  | 'neck'
  | 'leftHand'
  | 'rightHand'
  | 'leftFoot'
  | 'rightFoot'
  | 'leftShoulder'
  | 'rightShoulder'
export const handles: Record<Handle, string> = {
  leftHand: '左手',
  rightHand: '右手',
  hips: '骨盆',
  leftFoot: '左脚',
  rightFoot: '右脚',
}
export const rotations: Record<Rotation, string> = {
  head: '头',
  neck: '颈',
  chest: '胸腔',
  spine: '腰',
  hips: '胯',
  leftShoulder: '左肩',
  rightShoulder: '右肩',
  leftHand: '左腕',
  rightHand: '右腕',
  leftFoot: '左踝',
  rightFoot: '右踝',
}

export type Change = (next: Take, key?: EditKey) => void
export type Edit = { rig: BodyRig; take: Take; change: Change }
export function move(rig: BodyRig, t: Take, key: Handle, point: Vector3) {
  rig.set(t.pose)
  if (key === 'hips') {
    // Keep both feet planted during a hip drag, including ankle orientation.
    const prep = rig.rig.prepared!
    const footKeys: PoseIKEnd[] = ['leftFoot', 'rightFoot']
    const targets = footKeys.map((end) => ({ end, position: xyz(rig.point(end)) }))
    const rotations = new Map(footKeys.map((end) => [end, rig.rotation(end)]))
    const result = rig.adjust(t.pose, {
      hips_position: xyz(point.clone().sub(prep.hipsRest).applyQuaternion(prep.facing.clone().invert())),
      ik: targets,
    })
    return { ...t, pose: rig.orient(result.pose, rotations) }
  }
  const rotation = rig.rotation(key)
  const pose = rig.adjust(t.pose, { ik: [{ end: key, position: xyz(point) }] }).pose
  return { ...t, pose: key.endsWith('Foot') ? rig.orient(pose, new Map([[key, rotation]])) : pose }
}

export function twist(rig: BodyRig, t: Take, key: Rotation, axis: Vec, deg: number) {
  rig.set(t.pose)
  const rotation = new Quaternion().setFromAxisAngle(v(axis), rad(deg)).multiply(rig.rotation(key))
  const feet: PoseIKEnd[] = ['leftFoot', 'rightFoot']
  const ankles = feet.map((end) => ({ end, position: xyz(rig.point(end)) }))
  const ankleRot = new Map(feet.map((end) => [end, rig.rotation(end)]))
  let pose = rig.orient(t.pose, new Map([[key, rotation]]))
  if (key === 'hips') pose = rig.orient(rig.adjust(pose, { ik: ankles }).pose, ankleRot)
  return { ...t, pose }
}
// Rotate the bend plane around the line from shoulder to wrist or hip to
// ankle while keeping both end points and the end effector orientation.
export function bend(rig: BodyRig, t: Take, end: PoseIKEnd, deg: number) {
  rig.set(t.pose)
  const name = end.slice(0, -4)
  const limb = end.endsWith('Foot') ? 'Leg' : 'Arm'
  const root = rig.point(name + 'Upper' + limb),
    w = rig.point(end)
  const dir = w.clone().sub(root).normalize()
  const pole = rig
    .point(name + 'Lower' + limb)
    .sub(root)
    .normalize()
    .applyAxisAngle(dir, rad(deg))
  const q = rig.rotation(end)
  const pose = rig.adjust(t.pose, { ik: [{ end, position: xyz(w), pole_hint: xyz(pole) }] }).pose
  return { ...t, pose: rig.orient(pose, new Map([[end, q]])) }
}

export function gesture(rig: BodyRig, t: Take, s: HandSide, preset: HandPreset) {
  const pose = rig.adjust(
    t.pose,
    s === 'left' ? { left_hand_pose: { preset } } : { right_hand_pose: { preset } },
  ).pose
  return { ...t, pose }
}
// Derive the sliders from the saved joint rotations. No extra per-pose
// fields, so undo, mirror and native pose imports stay in sync.
export function readFinger(rig: BodyRig, t: Take, side: HandSide, finger: FingerName) {
  const [root, , tip] = handFingerBones(side, [finger])
  const current = rig.asset(t.pose, side === 'left' ? 'left_hand' : 'right_hand').bones
  const rotation = (k: string) => new Quaternion().fromArray(current[k]?.rotation ?? [0, 0, 0, 1])
  const at = (curl: number, spread: number) => handPoseToQ(side, { fingers: { [finger]: { curl, spread } } })
  const tipAtFull = at(1, 0)[tip]
  const curl = Math.min(1, new Quaternion().angleTo(rotation(tip)) / new Quaternion().angleTo(tipAtFull))
  const neutral = at(curl, 0)[root].invert()
  const turn = (d: Quaternion) => 2 * Math.atan2(d.y * Math.sign(d.w), Math.abs(d.w))
  const range = turn(at(0, 1)[root])
  const spread =
    Math.abs(range) < 0.001 ? 0 : Math.max(-1, Math.min(1, turn(rotation(root).multiply(neutral)) / range))
  return { curl, spread }
}
export function tuneFinger(
  rig: BodyRig,
  t: Take,
  side: HandSide,
  finger: FingerName,
  values: { curl: number; spread: number },
) {
  const hand = { fingers: { [finger]: values } }
  const result = rig.adjust(t.pose, side === 'left' ? { left_hand_pose: hand } : { right_hand_pose: hand })
  return { ...t, pose: result.pose }
}
export function put(rig: BodyRig, t: Take, s: HandSide, kind?: Item): Take {
  // Changing the support hand must not delete the primary weapon.
  const other = t.gear.filter((g) => g.side !== s).map((g) => (g.two ? { ...g, two: false } : g))
  const current = t.gear.find((g) => g.side === s)
  if (current && kind === current.kind) return t
  if (current?.two && kind && canShare(kind)) {
    return { ...t, gear: [gear(kind, s, true)] }
  }
  const release = t.gear.some((g) => g.two && g.side === s)
  let next = release ? gesture(rig, t, swap(s), 'relax') : t
  if (!kind) return { ...gesture(rig, next, s, 'relax'), gear: other }
  const a = gear(kind, s)
  next = gesture(rig, next, s, 'grip')
  // Put the shaft on the thumb side of the fist. The two-arm editor below
  // can change this; there is no character, scene or subject lookup.
  rig.set(next.pose)
  const dir = rig.palm(s).across
  if (dir.y < -0.25) a.reverse = true
  next = { ...next, gear: [...other, a] }
  return next
}

export function changeGear(t: Take, side: HandSide, patch: Partial<Gear>) {
  return {
    ...t,
    gear: t.gear
      .filter((g) => g.side === side || !patch.two)
      .map((g) => (g.side === side ? { ...g, ...patch } : g)),
  }
}

export function joinGrip(rig: BodyRig, t: Take, g: Gear) {
  // Preserve the main wrist. Move only the supporting hand, then show the
  // measured separation and warn if this grip cannot reach the handle.
  const secondary = swap(g.side)
  let p = gesture(rig, t, secondary, 'grip').pose
  rig.set(p)
  const palm = rig.palm(g.side)
  const axis = palm.across.clone().multiplyScalar(g.reverse ? -1 : 1)
  const grip = palm.point.clone().addScaledVector(axis, -handSpan(g))
  const end = secondary === 'left' ? 'leftHand' : 'rightHand'
  let wrist = grip.clone()
  for (let i = 0; i < 5; i++) {
    const item: IKTargetSpec = {
      end,
      position: xyz(wrist),
      pole_hint: [secondary === 'left' ? 1 : -1, -1, -0.2],
    }
    p = rig.adjust(p, { ik: [item] }).pose
    p = rig.hand(p, secondary, axis)
    wrist = grip.clone().sub(rig.palm(secondary).point.sub(rig.point(end)))
  }
  return { ...t, gear: [{ ...g, two: true, reverse: false }], pose: p }
}
const handSpan = (g: Gear) =>
  Math.max(
    0.095,
    Math.min(
      0.31,
      (g.kind === '大剑'
        ? 0.19
        : ['双手斧', '大锤', '长枪', '长棍', '法杖'].includes(g.kind)
          ? 0.285
          : 0.126) * g.size,
    ),
  )
export function gripProblem(rig: BodyRig, g: Gear) {
  const h = mount(rig, g)
  if (!supported(g, h.gap)) return '手掌超出握柄，请检查握点和道具尺寸。'
  if (g.two && (h.aligned < 0.86 || h.support < 0.86)) return '手腕与柄轴方向不一致。'
  return ''
}

// Explicit two-arm refit. Build a plane from the current shoulders and
// spine. Resolve both palms around the shaft, never moving the legs or lens.
export function centerGrip(rig: BodyRig, t: Take, g: Gear) {
  rig.set(t.pose)
  const left = rig.point('leftUpperArm'),
    right = rig.point('rightUpperArm')
  const chest = left.clone().lerp(right, 0.5)
  const lateral = left.sub(right).normalize()
  const normal = lateral
    .clone()
    .cross(chest.clone().sub(rig.point('hips')))
    .normalize()
  const vertical = normal.clone().cross(lateral)
  const span = handSpan(g)
  const axis = vertical
    .clone()
    .multiplyScalar(span > 0.23 ? 0.35 : 0.88)
    .addScaledVector(lateral, (g.side === 'left' ? 1 : -1) * (span > 0.23 ? 0.92 : 0.43))
    .addScaledVector(normal, 0.22)
    .normalize()
  const middle = chest.clone().addScaledVector(normal, 0.345).addScaledVector(vertical, -0.174)
  const wrists = sides.map((s) => middle.clone().addScaledVector(axis, (s === g.side ? 0.5 : -0.5) * span))
  const goals = wrists.map((p) => p.clone())
  let pose = rig.adjust(t.pose, {
    left_hand_pose: { preset: 'grip' },
    right_hand_pose: { preset: 'grip' },
  }).pose
  for (let i = 0; i < 6; i++) {
    const ik: IKTargetSpec[] = sides.map((s, j) => ({
      end: s === 'left' ? 'leftHand' : 'rightHand',
      position: xyz(wrists[j]),
      pole_hint: xyz(
        lateral
          .clone()
          .multiplyScalar(s === 'left' ? 1 : -1)
          .addScaledVector(vertical, -1)
          .addScaledVector(normal, -0.2),
      ),
    }))
    pose = rig.adjust(pose, { ik }).pose
    for (const [j, s] of sides.entries()) {
      pose = rig.hand(pose, s, axis)
      wrists[j] = goals[j].clone().sub(rig.palm(s).point.sub(rig.point(s + 'Hand')))
    }
  }
  const item = { ...g, two: true, reverse: false }
  if (!supported(item, span)) item.slide = 0
  return { ...t, pose, gear: [item] }
}

export function tiltGear(rig: BodyRig, t: Take, g: Gear, degrees: number) {
  rig.set(t.pose)
  const mounted = mount(rig, g)
  const axis = mounted.axis
  const pole = axis.clone().cross(up)
  if (pole.lengthSq() < 0.001) pole.set(1, 0, 0)
  const rotated = axis.clone().applyAxisAngle(pole.normalize(), rad(degrees))
  let pose = rig.hand(
    t.pose,
    g.side,
    rotated
      .clone()
      .multiplyScalar((g.two ? mounted.axis.dot(rig.palm(g.side).across) < 0 : g.reverse) ? -1 : 1),
  )
  if (g.two) {
    const s = swap(g.side)
    const desired = rig.palm(g.side).point.addScaledVector(rotated, -mounted.gap)
    const end = s === 'left' ? 'leftHand' : 'rightHand'
    let wrist = rig.point(end)
    const pole_hint = xyz(rig.point(s + 'LowerArm').sub(rig.point(s + 'UpperArm')))
    for (let i = 0; i < 5; i++) {
      wrist = desired.clone().sub(rig.palm(s).point.sub(wrist))
      pose = rig.adjust(pose, { ik: [{ end, position: xyz(wrist), pole_hint }] }).pose
      pose = rig.hand(pose, s, rotated)
      wrist = rig.point(end)
    }
  }
  return { ...t, pose }
}
export { retarget } from './retarget.ts'
export function reframe(rig: BodyRig, t: Take) {
  return { ...t, lens: fit(rig, t) }
}
