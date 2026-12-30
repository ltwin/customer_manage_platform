import { dragJoint, poleTurn } from '../shootbinding/grip.ts'
import { boneName } from '../creative-scene/pose/names.ts'
import { boneROM } from '../creative-scene/pose/semantic.ts'
import { poseFromScene } from '../creative-scene/rig/pose.ts'
import { mergePose } from '../creative-scene/pose/stored.ts'
import { Euler, MathUtils, Quaternion, Vector3, type Vector2 } from 'three'
import { type BodyRig, rad, xyz } from '../shootpose/body.ts'
import { type Take } from '../shootpose/frame.ts'
import { type Rotation, type Handle, handles } from '../shootpose/adjust.ts'
import { ends, swivel, isPinned, type Pins, type End } from './limbArc.ts'
import { ikChains } from '../creative-scene/pose/ik.ts'
import { type Pose } from '../creative-scene/pose/stored.ts'

export function holdEnd(t: Take, pins: Pins, end: End) {
  const held = t.gear.find(
    (g) => g.link?.driver?.bone === end || g.link?.targets?.some((p) => p.bone === end),
  )
  if (held?.link?.mode === 'fixed' || held?.link?.targets?.some((p) => p.bone === end)) return true
  return pins[end] ?? (!!held || isPinned(pins, end))
}

export function goalsFor(rig: BodyRig, t: Take, pins: Pins) {
  rig.set(t.pose)
  return ends.flatMap((end) => {
    if (!holdEnd(t, pins, end) || !rig.rig.mapping[end]) return []
    const [a, b] = ikChains[end]
    const root = rig.point(a),
      mid = rig.point(b),
      tip = rig.point(end)
    const l1 = mid.distanceTo(root),
      l2 = mid.distanceTo(tip)
    return [
      {
        end,
        root: a,
        position: xyz(tip),
        point: tip,
        q: rig.rotation(end),
        max: l1 + l2,
        min: Math.abs(l1 - l2),
      },
    ]
  })
}

// A drag starts from the same pose on every pointer sample. If a foot or
// hand can't reach, bisect the requested motion, never stretch the limb.
export function pinnedMotion(rig: BodyRig, t: Take, pins: Pins, change: (weight: number) => Pose) {
  const locked = goalsFor(rig, t, pins)
  const evaluate = (weight: number) => {
    rig.set(t.pose)
    const pose = change(weight)
    rig.set(pose)
    const miss = locked.find((g) => {
      const d = rig.point(g.root).distanceTo(g.point)
      return d > g.max + 0.00001 || d < g.min - 0.00001
    })
    return { pose, miss }
  }
  let { pose, miss } = evaluate(1)
  if (miss) {
    let lo = 0,
      hi = 1
    for (let i = 0; i < 11; i++) {
      const mid = 0.5 * (lo + hi)
      if (evaluate(mid).miss) hi = mid
      else lo = mid
    }
    pose = evaluate(lo).pose
  }
  const moving = locked.filter(
    (g) => rig.point(g.end).distanceTo(g.point) > 1e-6 || rig.rotation(g.end).angleTo(g.q) > 0.00001,
  )
  if (moving.length) {
    const next = rig.adjust(pose, { ik: moving.map(({ end, position }) => ({ end, position })) })
    pose = rig.orient(next.pose, new Map(moving.map((g) => [g.end, g.q])))
  }
  return {
    take: { ...t, pose },
    message: miss ? handles[miss.end] + '已到伸展极限，请移近支点或解除固定。' : '',
  }
}
export function balance(rig: BodyRig, t: Take, pins: Pins, target: Vector3) {
  const prepared = rig.rig.prepared!
  rig.set(t.pose)
  const start = rig.point('hips')
  return pinnedMotion(rig, t, pins, (weight) => {
    const point = start.clone().lerp(target, weight)
    return rig.adjust(t.pose, {
      hips_position: xyz(point.sub(prepared.hipsRest).applyQuaternion(prepared.facing.clone().invert())),
    }).pose
  })
}
// Limit the absolute orientation, including all earlier edits. Preserve
// non-standard poses outside the range until the artist turns back into it.
export function turnTrunk(rig: BodyRig, t: Take, pins: Pins, bone: string, delta: Record<string, number>) {
  const def = rig.rig.prepared
  const rest = def?.restQ.get(bone)
  if (!rest || !rig.rig.mapping[bone])
    return { take: t, message: '缺少' + boneName(bone) + '映射，请选择其他部位。' }
  const q = poseFromScene(t.pose, def)?.bones?.[bone] ?? rest
  const shoulder = bone.endsWith('Shoulder')
  const sign = bone.startsWith('left') ? 1 : -1
  const basis = new Euler().setFromQuaternion(q, shoulder ? 'YZX' : 'YXZ')
  let limited = ''
  const bounded = (axis: string, now: number, weight: number) => {
    const d = delta[axis] ?? 0
    const range = boneROM(bone, axis)
    if (!d || !range) return now
    const degrees = MathUtils.radToDeg(now)
    const next = degrees + d * weight
    const actual = MathUtils.clamp(next, Math.min(degrees, range[0]), Math.max(degrees, range[1]))
    if (Math.abs(next - actual) > 1e-5) limited = boneName(bone) + '活动范围 ' + range.join(' 至 ') + '°'
    return rad(actual)
  }
  const apply = (weight: number) => {
    const e = basis.clone()
    if (shoulder) {
      e.y = -sign * bounded('protract', -sign * e.y, weight)
      e.z = sign * bounded('shrug', sign * e.z, weight)
    } else {
      e.y = bounded('yaw', e.y, weight)
      e.x = bounded('pitch', e.x, weight)
      e.z = bounded('roll', e.z, weight)
    }
    const rotation = rest.clone().invert().multiply(new Quaternion().setFromEuler(e)).normalize().toArray()
    return mergePose(t.pose, { [bone]: { rotation } }) ?? {}
  }
  const result = pinnedMotion(rig, t, pins, apply)
  return { ...result, message: result.message || limited }
}
export function turnBody(rig: BodyRig, t: Take, pins: Pins, bone: Rotation, axis: Vector3, degrees: number) {
  if (bone.endsWith('Shoulder'))
    return turnTrunk(rig, t, pins, bone, { shrug: (axis.z - axis.x) * degrees, protract: axis.y * degrees })
  return turnTrunk(rig, t, pins, bone, {
    yaw: axis.y * degrees,
    pitch: axis.x * degrees,
    roll: axis.z * degrees,
  })
}

export function limbFor(bone: string) {
  return ends.find((end) => end === bone || ikChains[end].includes(bone))
}
export function placeEnd(rig: BodyRig, t: Take, pins: Pins, key: Handle, goal: Vector3) {
  if (key === 'hips') return balance(rig, t, pins, goal)
  rig.set(t.pose)
  const target = t.gear.find((g) => g.link?.targets?.some((slot) => slot.bone === key))
  if (target?.link?.mode === 'fixed')
    return { take: t, message: '手已固定在道具上。请选择道具移动，或先松开。' }
  const moved = dragJoint(rig, t, key, goal)
  rig.set(moved.pose)
  const gap = rig.point(key).distanceTo(goal)
  return {
    take: moved,
    message: target
      ? '副手沿握柄滑动'
      : gap > 0.003
        ? '已到伸展极限 · 还差 ' + (gap * 100).toFixed(1) + ' cm'
        : '',
  }
}
export function dragBody(
  rig: BodyRig,
  t: Take,
  pins: Pins,
  part: string,
  delta: Vector2,
  displacement: Vector3,
  alternate: boolean,
) {
  rig.set(t.pose)
  const end = limbFor(part)
  const dx = delta.x * 0.46,
    dy = -delta.y * 0.46
  const label = boneName(part)
  if (!rig.rig.mapping[part]) return { take: t, message: label + '缺少关节映射，可切换其他部位。' }
  if (end && part === end && !alternate) {
    const result = placeEnd(rig, t, pins, end, rig.point(end).add(displacement))
    return { ...result, message: result.message || label + ' · 移动' }
  }
  if (part === 'hips' && !alternate) {
    const result = balance(rig, t, pins, rig.point('hips').add(displacement))
    return { ...result, message: result.message || '移动重心 · 站位不变' }
  }
  const left = part.startsWith('left')
  const sign = left ? 1 : -1
  if (end && part !== end && holdEnd(t, pins, end)) {
    const item = t.gear.find((g) => g.link?.targets?.some((k) => k.bone === end))
    const text = handles[end] + '固定 · 调整弯向'
    if (item) return { take: poleTurn(rig, t, item, left ? 'left' : 'right', dy + dx), message: text }
    return { take: swivel(rig, t, end, dy + dx), message: text }
  }
  if (end && part.includes('Upper')) {
    const tip = rig.point(ikChains[end][1])
    const dir = tip.clone().sub(rig.point(part))
    const goal = dir.clone().add(displacement)
    if (goal.length() < 0.012) return { take: t, message: '请沿肢体侧面拖动' }
    const turn = new Quaternion().setFromUnitVectors(dir.normalize(), goal.normalize())
    const degrees = turn.angleTo(new Quaternion())
    if (degrees > rad(110)) turn.slerp(new Quaternion(), 1 - rad(110) / degrees)
    const pose = rig.orient(t.pose, new Map([[part, turn.multiply(rig.rotation(part))]]))
    return { take: { ...t, pose }, message: label + ' · 带动整肢' }
  }
  const joint = (weight: number): Record<string, number> => {
    const x = dx * weight,
      y = dy * weight
    if (part.endsWith('Shoulder')) return { shrug: y, protract: sign * x }
    if (part === 'rightHand' || part === 'leftHand') return { flex: -y, roll: sign * x }
    if (part.endsWith('Foot')) return { pitch: -y, yaw: sign * x }
    if (part.includes('Lower')) return { bend: Math.abs(y) >= Math.abs(x) ? y : -x * sign }
    if (part.includes('Upper')) return { raise: y, abduct: sign * x }
    return alternate ? { roll: -x } : { yaw: x, pitch: -y }
  }
  if (!end) {
    const result = turnTrunk(rig, t, pins, part, joint(1))
    return {
      ...result,
      message:
        result.message ||
        label + ' · ' + (alternate ? '侧倾' : part.endsWith('Shoulder') ? '抬沉与前后' : '转向'),
    }
  }
  const handLink = end && t.gear.find((g) => g.link?.targets?.some((slot) => slot.bone === end))
  if (handLink && part === end) return { take: t, message: '握柄控制这只手的朝向，可转动道具或先松开。' }
  let limited = false
  const apply = (weight: number) => {
    const result = rig.adjust(t.pose, { joint_mode: 'add', joints: { [part]: joint(weight) } })
    limited = !!result.report.clamped?.length
    return result.pose
  }
  const result = { take: { ...t, pose: apply(1) }, message: '' }
  const value = Math.trunc(Math.abs(dx) > Math.abs(dy) ? dx : dy)
  return {
    take: result.take,
    message: result.message || (limited ? label + ' · 已到活动范围' : label + ' · ' + value + '°'),
  }
}
