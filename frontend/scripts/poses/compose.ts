// Authoring utilities only. Runtime readers use the native pose catalog.
import { Vector3 } from 'three'
import { type BodyRig, type Vec, rad, sides, v, xyz } from '../../src/shootpose/body.ts'
import { fit, blankTake, lens, checkFrame } from '../../src/shootpose/frame.ts'
import { type Gear, type Seat, gear, swap, type Item } from '../../src/shootpose/props.ts'
import type { HandPreset, HandSide, HandPoseSpec } from '../../src/creative-scene/pose/semantic.ts'
import type { IKTargetSpec } from '../../src/creative-scene/pose/solvePose.ts'

export type Foot = [x: number, z: number, yaw?: number, pitch?: number, ankleHeight?: number, pole?: Vec]
export type Arm = { wrist: Vec; elbow: Vec; gesture: HandPoseSpec; axis?: Vec; fingers?: Vec; grip?: Vec }
export type Idea = {
  // Explicitly staged in mid-air. Heights are measured on the skinned body.
  airborne?: boolean
  id: string
  title: string
  tags: string
  cue: string
  look: string
  // Absolute hip centre and joint targets in cm. Angles in degrees. L/R refer to the performer.
  hips: Vec
  pelvis: Vec
  spine: Vec
  chest: Vec
  face: Vec
  shoulders?: [number, number, number, number]
  neck?: Vec
  left: Arm
  right: Arm
  feet: [Foot, Foot]
  seat?: Seat
  gear?: Gear[]
  // yaw, elevation, focal length, roll, aspect
  view: [number, number, number?, number?, string?]
}
export function arm(
  wrist: Vec,
  elbow: Vec,
  gesture: HandPreset | HandPoseSpec = 'relax',
  axis?: Vec,
  fingers?: Vec,
): Arm {
  return { wrist, elbow, gesture: typeof gesture === 'string' ? { preset: gesture } : gesture, axis, fingers }
}
export function hold(grip: Vec, axis: Vec, elbow: Vec): Arm {
  return { ...arm(grip, elbow, 'grip', axis), grip }
}
export function pair(
  grip: Vec,
  axis: Vec,
  gap: number,
  rightElbow: Vec,
  leftElbow: Vec,
  kind: Item = '中世纪双手剑',
  handle: Partial<Gear> = {},
  side: HandSide = 'right',
) {
  const main = hold(grip, axis, rightElbow),
    support = hold(xyz(v(grip).addScaledVector(v(axis).normalize(), -gap)), axis, leftElbow)
  const sharing = gear(kind, side, true)
  return {
    left: side === 'left' ? main : support,
    right: side === 'right' ? main : support,
    gear: [{ ...sharing, ...handle }],
  }
}
const list = (a: Vec) => ({ yaw: a[0], pitch: a[1], roll: a[2] })
const cm = (a: Vec) => v(a).multiplyScalar(0.01)
const toward = (a: number): Vec => [Math.sin(rad(a)), 0, Math.cos(rad(a))]
export function make(rig: BodyRig, d: Idea) {
  const { pelvis, spine, chest, face, view } = d
  const [ls, lp, rs, rp] = d.shoulders ?? [0, 3, 0, 3]
  const joints = {
    hips: list(pelvis),
    spine: list(spine),
    chest: list(chest),
    leftShoulder: { shrug: ls, protract: lp },
    rightShoulder: { shrug: rs, protract: rp },
    leftUpperArm: { abduct: 15 },
    leftLowerArm: { bend: 22 },
    rightUpperArm: { abduct: 15 },
    rightLowerArm: { bend: 22 },
    leftLowerLeg: { bend: 5 },
    rightLowerLeg: { bend: 5 },
    neck: list(d.neck ?? xyz(v(face).multiplyScalar(0.33))),
    head: list(d.neck ? face : xyz(v(face).multiplyScalar(0.67))),
  }
  const rest = rig.rig.prepared!
  const hipPosition = cm(d.hips)
  const offset = () =>
    xyz(hipPosition.clone().sub(rest.hipsRest).applyQuaternion(rest.facing.clone().invert()))
  const legs: IKTargetSpec[] = []
  const feet: Vec[] = []
  let p = rig.adjust(
    {},
    {
      hips_position: offset(),
      joints,
      left_hand_pose: d.left.gesture,
      right_hand_pose: d.right.gesture,
    },
  ).pose
  // Lower the pelvis just enough to keep a planted foot reachable.
  for (const [i, s] of sides.entries()) {
    const [x, z, yaw = 0, pitch = 0, y, pole] = d.feet[i]
    const ankle = rig.point(s + 'Foot')
    const theta = rad(pitch)
    // Calibrated against the skinned heel and toe on the studio mannequin.
    const h =
      Math.max(
        0.0794 * Math.cos(theta) + 0.188 * Math.sin(theta),
        0.0794 * Math.cos(theta) - 0.037 * Math.sin(theta),
      ) - (pitch > 0 ? 0.003 * Math.sin(Math.min(1, pitch / 25) * Math.PI) : 0)
    const foot = new Vector3(x / 100, y !== undefined ? y / 100 : h, z / 100)
    const hip = rig.point(s + 'UpperLeg'),
      knee = rig.point(s + 'LowerLeg')
    const reach = hip.distanceTo(knee) + knee.distanceTo(ankle) - 0.0005
    const delta = hip.sub(foot),
      drop = delta.y - Math.sqrt(Math.max(0, reach * reach - delta.x ** 2 - delta.z ** 2))
    if (y === undefined && drop > 0) hipPosition.y = Math.min(hipPosition.y, d.hips[1] / 100 - drop)
    legs.push({
      end: s === 'left' ? 'leftFoot' : 'rightFoot',
      position: xyz(foot),
      pole_hint: pole ?? toward(yaw),
    })
    feet.push([yaw, pitch, 0])
  }
  const lower = rig.adjust(p, { hips_position: offset(), ik: legs })
  p = lower.pose
  for (const [i, s] of sides.entries()) p = rig.foot(p, s, feet[i])
  const wrists = { left: cm(d.left.wrist), right: cm(d.right.wrist) }
  const loops = d.left.grip || d.right.grip ? 6 : 1
  const errors: string[] = []
  let hands
  for (let n = 0; n < loops; n++) {
    hands = rig.adjust(p, {
      ik: sides.map((s) => ({
        end: s === 'left' ? 'leftHand' : 'rightHand',
        position: xyz(wrists[s]),
        pole_hint: d[s].elbow,
      })),
    })
    p = hands.pose
    for (const side of sides) {
      const a = d[side]
      if (a.axis)
        p = rig.hand(p, side, v(a.axis).normalize(), a.fingers ? v(a.fingers).normalize() : undefined)
      if (a.grip) wrists[side] = cm(a.grip).sub(rig.palm(side).point.sub(rig.point(side + 'Hand')))
    }
  }
  for (const side of sides) {
    const hand = d[side]
    const error = hand.grip
      ? cm(hand.grip).distanceTo(rig.palm(side).point)
      : cm(hand.wrist).distanceTo(rig.point(side + 'Hand'))
    if (error > 0.012) errors.push(side + ' hand ' + Math.round(error * 100) + 'cm')
  }
  for (const r of lower.report.ik_results ?? [])
    if (!r.reached) errors.push(r.end + ' ' + Math.round(r.residual_m * 100) + 'cm')
  for (const g of d.gear ?? [])
    if (g.two) {
      const dir = v(d[g.side].axis!).normalize()
      const delta = rig.palm(g.side).point.sub(rig.palm(swap(g.side)).point)
      const err = delta.clone().cross(dir).length()
      if (err > 0.006) errors.push('shaft ' + Math.round(err * 1000) + 'mm')
    }
  const t = {
    ...blankTake(),
    body: rig.id,
    pose: p,
    gear: d.gear ?? [],
    seat: d.seat,
    lens: lens(view[0], view[1], view[2] ?? 55, view[4] ?? '4:5', view[3] ?? 0),
  }
  t.lens = fit(rig, t)
  const posture = rig.asset(t.pose)
  return {
    take: t,
    pose: posture,
    errors: [...errors, ...checkFrame(rig, t, d.airborne)],
    description: [d.cue, d.look].join('\n'),
    title: d.title,
    tags: ['Cosplay', ...d.tags.split(' ')],
  }
}

export function validSupport(idea: Pick<Idea, 'airborne' | 'feet' | 'seat'>, min: number) {
  if (!Number.isFinite(min)) return false
  if (!idea.airborne) return Math.abs(min) <= 0.004
  return !idea.seat && idea.feet.every((foot) => foot[4] !== undefined) && min > 0.01
}
