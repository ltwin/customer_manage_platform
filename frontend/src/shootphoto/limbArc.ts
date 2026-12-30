import { MathUtils, Vector2, Vector3, type Camera, type Matrix4 } from 'three'
import { bend, handles } from '../shootpose/adjust.ts'
import { poleTurn } from '../shootbinding/grip.ts'
import { ikChains } from '../creative-scene/pose/ik.ts'
import { type PoseIKEnd } from '../creative-scene/pose/solvePose.ts'
import type { BodyRig } from '../shootpose/body.ts'
import type { Take } from '../shootpose/frame.ts'

export type End = PoseIKEnd
export const ends: End[] = ['leftHand', 'rightHand', 'leftFoot', 'rightFoot']
export const knuckles: Record<End, string> = {
  leftHand: '左肘',
  rightHand: '右肘',
  leftFoot: '左膝',
  rightFoot: '右膝',
}
export const jointFor = (key: string) => ends.find((k) => ikChains[k][1] === key)
export type Pins = Partial<Record<End, boolean>>
export const isPinned = (pins: Pins, k: End) => pins[k] ?? k.endsWith('Foot')
export function attachment(t: Take, k: End) {
  const item = t.gear.find((g) => g.link?.driver?.bone === k || g.link?.targets?.some((s) => s.bone === k))
  if (!item) return
  return item.link?.mode === 'fixed'
    ? item.kind + ' · 固定'
    : item.link?.driver?.bone === k
      ? '带动' + item.kind
      : '沿' + item.kind + '握柄'
}

export function swivel(rig: BodyRig, t: Take, end: End, degrees: number) {
  const driven = t.gear.find((g) => g.link?.targets?.some((s) => s.bone === end))
  return driven
    ? poleTurn(rig, t, driven, end.startsWith('left') ? 'left' : 'right', degrees)
    : bend(rig, t, end, degrees)
}

export type Arc = ReturnType<typeof bendArc>
export function bendArc(rig: BodyRig, end: End, root: Matrix4, c: Camera, w: number, h: number) {
  const [first, second] = ikChains[end]
  const a = rig.point(first),
    b = rig.point(second)
  const dir = rig.point(end).sub(a)
  const span = dir.length()
  dir.normalize()
  const center = a.clone().addScaledVector(dir, b.clone().sub(a).dot(dir))
  const radius = b.clone().sub(center)
  const project = (q: Vector3) => {
    const p = q.applyMatrix4(root).project(c)
    return new Vector2(((p.x + 1) * w) / 2, ((1 - p.y) * h) / 2)
  }
  const projected = (degrees: number) =>
    project(radius.clone().applyAxisAngle(dir, MathUtils.degToRad(degrees)).add(center))
  const p = projected(0)
  // At full-body framing a useful knee motion can be under two pixels.
  // Magnify only its control arc about the exact projected joint.
  const extent = projected(-15).distanceTo(projected(15))
  const gain = MathUtils.clamp(16 / Math.max(extent, 0.01), 1, 8)
  const at = (n: number) => projected(n).sub(p).multiplyScalar(gain).add(p)
  const warning =
    span < 0.001 || radius.length() < 0.006
      ? '肢体接近伸直，请先将' + handles[end] + '向身体收一点。'
      : extent < 0.8
        ? '这个角度难以判断弯向，请转动视角或用侧视。'
        : ''
  return { end, center, dir, radius, p, at, gain, warning }
}
// Continue along the visible part of the bend circle. A local search
// avoids hopping to its back when two points project to the same pixel.
export function projectArc(arc: Arc, delta: Vector2, previous: number) {
  if (arc.warning) return previous
  const goal = arc.p.clone().add(delta)
  let angle = previous
  const cost = (n: number) => arc.at(n).distanceToSquared(goal) + 0.00045 * (n - previous) ** 2
  let best = cost(previous)
  for (let diff = -38; diff <= 38; diff += 2) {
    const n = previous + diff
    const score = cost(n)
    if (score < best) {
      best = score
      angle = n
    }
  }
  for (let step = 1; step > 0.008; step /= 2) {
    const left = cost(angle - step),
      right = cost(angle + step)
    if (left < best || right < best) {
      angle += left < right ? -step : step
      best = Math.min(left, right)
    }
  }
  return MathUtils.clamp(angle, -165, 165)
}
