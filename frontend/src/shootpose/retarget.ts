import { Quaternion, Vector3 } from 'three'
import type { Pose } from '../creative-scene/pose/stored.ts'
import type { HandSide } from '../creative-scene/pose/semantic.ts'
import type { IKTargetSpec } from '../creative-scene/pose/solvePose.ts'
import { type BodyRig, female, sides, up, xyz } from './body.ts'
import { swap } from './props.ts'
import type { Take } from './frame.ts'

// Measure local skin contacts only when switching bodies. Ankles are not
// soles, and two rigs with similar legs can have very different feet.
export function contacts(rig: BodyRig) {
  const low: Record<string, number> = {}
  const root = rig.rig.instance.root
  root.updateMatrixWorld(true)
  const keys = ['hips', ...sides.flatMap((s) => [s + 'Foot', s + 'LowerLeg', s + 'Hand'])]
  const landmarks = keys.map((k) => rig.point(k))
  const v = new Vector3()
  let min = Infinity
  for (const { mesh } of rig.rig.instance.skinned) {
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
      mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld)
      min = Math.min(v.y, min)
      for (let j = 0; j < keys.length; j++) {
        const k = keys[j]
        if (v.y >= (low[k] ?? Infinity)) continue
        const radius = k === 'hips' ? 0.17 : k.endsWith('Leg') ? 0.125 : 0.232
        if (landmarks[j].distanceToSquared(v) < radius ** 2) low[k] = v.y
      }
    }
  }
  // A headless pose solver may have the GLB hierarchy without its skin.
  const foot = rig.id === female ? 0.079 : 0.096
  for (const [j, k] of keys.entries())
    low[k] ??= landmarks[j].y - (k.endsWith('Foot') ? foot : k === 'hips' ? 0.07 : 0.035)
  low.min = Math.min(min, ...Object.values(low))
  return low
}

// Keep feet on the same supporting surfaces, including steps and seats.
// Preserve an airborne foot instead of forcing a flat, standing pose.
function support(old: BodyRig, rig: BodyRig, p: Pose, t: Take, refine = true): Pose {
  const before = contacts(old),
    after = contacts(rig)
  const feet = ['leftFoot', 'rightFoot'] as const
  const elevations = t.seat ? (t.seat.kind === '台阶' ? [1, 2, 3] : [1]).map((i) => i * t.seat!.height) : []
  const supporting = feet.filter(
    (k) => before[k] < 0.032 || elevations.some((h) => Math.abs(before[k] - h) < 0.03),
  )
  const knees = ['leftLowerLeg', 'rightLowerLeg'].filter((k) => before[k] < 0.028)
  const seated = before.hips < 0.035 || elevations.some((h) => Math.abs(before.hips - h) < 0.045)
  const bases = seated ? ['hips'] : knees.length ? knees : supporting
  if (!bases.length) return p
  const delta = Math.min(...bases.map((k) => before[k] - after[k]))
  const goals = new Map<string, Quaternion>()
  const limbs: IKTargetSpec[] = []
  for (const end of supporting) {
    const k = end.startsWith('left') ? 'left' : 'right'
    const ankle = rig.point(end)
    ankle.y += before[end] - after[end]
    const aim = rig.point(k + 'LowerLeg').sub(rig.point(k + 'UpperLeg'))
    limbs.push({ end, position: xyz(ankle), pole_hint: xyz(aim) })
    goals.set(end, rig.rotation(end))
  }
  // A braced palm is a support too. Account for the move of the hip
  // when solving it, but leave airborne gestures under the user's control.
  for (const end of ['leftHand', 'rightHand'] as const) {
    if (before[end] > 0.024) continue
    const wrist = rig.point(end)
    wrist.y += before[end] - after[end]
    const s = end.startsWith('left') ? 'left' : 'right'
    limbs.push({
      end,
      position: xyz(wrist),
      pole_hint: xyz(rig.point(s + 'LowerArm').sub(rig.point(s + 'UpperArm'))),
    })
    goals.set(end, rig.rotation(end))
  }
  const offset = up.clone().multiplyScalar(delta).applyQuaternion(rig.rig.prepared!.facing.clone().invert())
  const moved = rig.adjust(p, {
    hips_position: xyz(offset),
    joint_mode: 'add',
    ...(limbs.length ? { ik: limbs } : {}),
  }).pose
  const result = goals.size ? rig.orient(moved, goals) : moved
  // Changing a knee angle also moves the skinned surface at the seat.
  return refine && (seated || knees.length) ? support(old, rig, result, t, false) : result
}

// Restore the old grip axis and spacing around the new palms' midpoint.
// Match elbow bend planes and wrist orientations rather than scaling props.
function grasp(old: BodyRig, rig: BodyRig, p: Pose, t: Take) {
  const g = t.gear.find((item) => item.two)
  if (!g) return p
  const other = swap(g.side)
  const span = old.palm(g.side).point.sub(old.palm(other).point)
  const centre = rig.palm(g.side).point.add(rig.palm(other).point).multiplyScalar(0.5)
  const grips = new Map<HandSide, Vector3>()
  const hands = new Map<string, Quaternion>()
  const ik: IKTargetSpec[] = []
  for (const s of sides) {
    const end = s === 'left' ? 'leftHand' : 'rightHand'
    const palm = rig.palm(s)
    const rot = new Quaternion().setFromUnitVectors(palm.across, old.palm(s).across)
    const point = centre.clone().addScaledVector(span, s === g.side ? 0.5 : -0.5)
    grips.set(s, point)
    const wrist = point.clone().sub(palm.point.sub(rig.point(end)).applyQuaternion(rot))
    hands.set(end, rot.multiply(rig.rotation(end)))
    ik.push({
      end,
      position: xyz(wrist),
      pole_hint: xyz(rig.point(s + 'LowerArm').sub(rig.point(s + 'UpperArm'))),
    })
  }
  for (let i = 0; i < 3; i++) {
    p = rig.orient(rig.adjust(p, { ik }).pose, hands)
    const shift = new Vector3()
    for (const s of sides) shift.add(rig.palm(s).point.sub(grips.get(s)!))
    if (shift.length() < 0.001) break
    for (const arm of ik) arm.position = xyz(new Vector3().fromArray(arm.position!).add(shift))
    for (const point of grips.values()) point.add(shift)
  }
  return p
}
export function retarget(old: BodyRig, rig: BodyRig, t: Take): Take {
  if (old.id === rig.id) return t
  old.set(t.pose)
  const pose = rig.apply({}, old.asset(t.pose))
  const grounded = support(old, rig, pose, t)
  return { ...t, body: rig.id, pose: grasp(old, rig, grounded, t) }
}
