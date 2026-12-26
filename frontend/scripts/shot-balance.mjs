import { Vector3 } from 'three'
import { localMatrix } from '../src/creative-scene/state/world.ts'

const legs = ['left', 'right']
const finite = (n, min, max) => Number.isFinite(n) && n >= min && n <= max
function requireBalance(ok, message) {
  if (!ok) throw Error('双脚与髋位 · ' + message)
}
function pair(p) {
  return Array.isArray(p) && p.length === 2 && p.every((q) => finite(q, -2, 2))
}

// An optional blocking control, independent of pose assets and subjects.
// x/z are relative to the actor, never world coordinates. Preserve the
// authored root and yaw, and solve the two legs against actual bone lengths.
export function plantedBalance(rig, body, actor, rest, preliminary, request) {
  const b = body.balance
  requireBalance(
    b && pair(b.left) && pair(b.right),
    'balance.left 和 right 各填角色局部 [x,z] 落脚点，单位米',
  )
  requireBalance(finite(b.left_pct, 0, 100), 'left_pct 是髋在右脚到左脚的投影 0–100')
  requireBalance(finite(b.bend, 0, 100), 'bend 填希望支撑腿屈膝的度数 0–100')
  requireBalance(
    !body.offset && !body.hips_shift_m && !body.stance && !body.plant?.length,
    'balance 已包含髋位与双脚，不再传 offset、plant 或其他重心字段',
  )
  requireBalance(
    !request.ik?.some((k) => k.end.endsWith('Foot')),
    'balance 与脚部 IK 只用一种，手部可另指定 IK',
  )
  rig.set(preliminary)
  const mat = localMatrix(actor.transform)
  const hip = rig.point('hips')
  const foot = (side) => new Vector3(b[side][0], rest[side + 'Foot'].y, b[side][1])
  const left = foot('left'),
    right = foot('right')
  requireBalance(left.distanceTo(right) > 0.08, '两踝过近，核对脚距')
  const centre = right.clone().lerp(left, b.left_pct / 100)
  const travel = centre.sub(hip).setY(0)
  const support = b.left_pct >= 50 ? 'left' : 'right'
  const ik = [...(request.ik ?? [])]
  let dy = Infinity
  for (const side of legs) {
    const root = rig.point(side + 'UpperLeg'),
      knee = rig.point(side + 'LowerLeg'),
      ankle = rig.point(side + 'Foot')
    const a = root.distanceTo(knee),
      c = knee.distanceTo(ankle)
    const theta = ((side === support || b.left_pct === 50 ? b.bend : 0) * Math.PI) / 180
    // Law of cosines. Lower the pelvis only as far as the tighter
    // reach requires. The reported knee bend is measured after IK.
    const length2 = a * a + c * c + 2 * a * c * Math.cos(theta)
    const goal = foot(side)
    const d2 = (goal.x - root.x - travel.x) ** 2 + (goal.z - root.z - travel.z) ** 2
    requireBalance(length2 > d2 + 0.02, '跨步与屈膝无法同时到达，请缩小脚距、屈膝或髋偏移')
    dy = Math.min(dy, goal.y + Math.sqrt(length2 - d2) - root.y)
    const yaw = body[side + '_foot_yaw'] ?? 0
    requireBalance(finite(yaw, -100, 100), '脚尖朝向需要 -100 到 100 度')
    const pole = body[side + '_knee'] ?? [Math.sin((yaw * Math.PI) / 180), 0, Math.cos((yaw * Math.PI) / 180)]
    requireBalance(
      Array.isArray(pole) &&
        pole.length === 3 &&
        pole.every((v) => finite(v, -100, 100)) &&
        Math.hypot(...pole) > 0.0001,
      '膝盖朝向需要非零三元向量',
    )
    ik.push({
      end: side + 'Foot',
      position: goal.applyMatrix4(mat).toArray(),
      pole_hint: new Vector3(...pole).transformDirection(mat).toArray(),
    })
  }
  // The caller uses additive offsets when the actor already has a pose.
  // Stored hip offsets use the skeleton's facing basis, not its GLB axes.
  const facing = rig.rig.prepared.facing
  return { ik, hips_position: travel.setY(dy).applyQuaternion(facing.clone().invert()).toArray() }
}
