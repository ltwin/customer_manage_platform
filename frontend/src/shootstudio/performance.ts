import type { SceneObject } from '../creative-scene/api.ts'
import type { Pose } from '../creative-scene/pose/stored.ts'
import { builtinPose } from '../creative-scene/pose/builtin.ts'
import type { BodyRig } from '../shootpose/body.ts'
import type { projection } from '../shootroom/geometry.ts'

type Project = ReturnType<typeof projection>
type Frame = ReturnType<Project>
type XY = Frame['projected'][string]
const decimal = (n: number) => Math.round(n * 10) / 10
const clamp = (a: number) => Math.max(0, Math.min(1, a))
const visible = (p: XY) => p !== 'behind' && p.every((x) => x >= 0 && x <= 100)
const bones = [
  'leftFoot',
  'rightFoot',
  'leftLowerLeg',
  'rightLowerLeg',
  'chest',
  'leftHand',
  'rightHand',
  'head',
]

// A visual diagnostic, not a beauty score. Compare with neutral under the
// SAME lens, scale, root position and heading. Check contact in world space.
export function performance(project: Project, rig: BodyRig, actor: SceneObject, aspect: number) {
  const neutral = builtinPose('natural_stand@1')
  if (!neutral) throw Error('缺少自然站姿参照')
  const pose: Pose = {}
  for (const [id, b] of Object.entries(neutral.bones)) {
    if (b)
      pose[id] = {
        rotation: b.rotation ? [...b.rotation] : undefined,
        position: b.position ? [...b.position] : undefined,
      }
  }
  const base = project(rig, { ...actor, pose }, 0, true)
  const now = project(rig, actor, 0, true)
  const { points: p, projected: xy } = now
  const metric = (a: XY, b: XY) =>
    a === 'behind' || b === 'behind' ? 0 : Math.hypot((b[0] - a[0]) * aspect, b[1] - a[1])
  const tilt = (a: XY, b: XY) => {
    if (a === 'behind' || b === 'behind') return 0
    const theta = (Math.atan2(a[1] - b[1], (b[0] - a[0]) * aspect) * 180) / Math.PI
    return decimal(((theta + 270) % 180) - 90)
  }
  const height = Math.max(1, metric(base.projected.head, base.projected.hips) * 2.55)
  const shift = (key: string) => decimal((100 * metric(xy[key], base.projected[key])) / height)
  // Compare articulation in actor space so moving, turning or scaling the
  // entire model cannot masquerade as a change of performance.
  const hipRoot = rig.point('hips')
  const local = bones.map((key) => rig.point(key).sub(hipRoot))
  const lower = Math.max(...bones.slice(0, 4).map(shift))
  const upper = Math.max(...bones.slice(4).map(shift))
  const shoulder = tilt(xy.rightUpperArm, xy.leftUpperArm)
  const pelvis = tilt(xy.rightUpperLeg, xy.leftUpperLeg)
  const above = tilt(xy.hips, xy.head)
  const hinge = (side: string, arm = false) => {
    const a = p[side + (arm ? 'UpperArm' : 'UpperLeg')],
      b = p[side + (arm ? 'LowerArm' : 'LowerLeg')],
      c = p[side + (arm ? 'Hand' : 'Foot')]
    return Math.round((a.clone().sub(b).angleTo(b.clone().sub(c)) * 180) / Math.PI)
  }
  const left = p.leftFoot.clone().setY(0),
    right = p.rightFoot.clone().setY(0),
    hip = p.hips.clone().setY(0)
  const span = left.clone().sub(right)
  const span2 = span.lengthSq()
  const bias = span2 > 0.0001 ? clamp(hip.clone().sub(right).dot(span) / span2) : 0.5
  const line = right.clone().addScaledVector(span, bias)
  const axis = decimal(
    Math.abs(shoulder - pelvis) > 90 ? 180 - Math.abs(shoulder - pelvis) : Math.abs(shoulder - pelvis),
  )
  const delta = shift('hips')
  const whole = ['head', 'leftFoot', 'rightFoot', 'hips'].every((k) => visible(xy[k]))
  const knees = [hinge('left'), hinge('right')]
  const elbows = [hinge('left', true), hinge('right', true)]
  const straight = knees.every((a) => a < 10) && delta < 3 && upper < 10 && axis < 5
  const near = whole && ((lower < 9 && delta < 4.5 && upper < 11 && axis < 9) || straight)
  const cautions: string[] = []
  if (elbows.every((v) => v < 12)) cautions.push('双肘几乎同时伸直，核对是有意伸展还是被目标拉直')
  if (near) cautions.push('全身轮廓接近自然站姿，试改变承重与下一步方向，静态意图可保留')
  if (whole && metric(xy.leftFoot, xy.rightFoot) / height < 0.055) cautions.push('双脚在画面上几乎重合')
  for (const side of ['left', 'right']) {
    const wrist = xy[side + 'Hand']
    if (!visible(wrist)) continue
    if (metric(wrist, xy.head) < height * 0.08)
      cautions.push((side === 'left' ? '左' : '右') + '手靠近脸，核对遮挡')
    if (whole && metric(wrist, xy.hips) < height * 0.08)
      cautions.push((side === 'left' ? '左' : '右') + '手融入髋部轮廓')
  }
  if (whole && hip.distanceTo(line) > 0.29) cautions.push('髋投影远离双脚连线，核对支撑或借力点')
  const armGap = (side: string) => {
    const elbow = xy[side + 'LowerArm']
    const waist = xy.hips,
      chest = xy.chest
    if (elbow === 'behind' || waist === 'behind' || chest === 'behind') return null
    const dx = (chest[0] - waist[0]) * aspect,
      dy = chest[1] - waist[1],
      ax = (elbow[0] - waist[0]) * aspect,
      ay = elbow[1] - waist[1]
    const t = clamp((ax * dx + ay * dy) / Math.max(0.0001, dx * dx + dy * dy))
    return decimal((100 * Math.hypot(ax - t * dx, ay - t * dy)) / height)
  }
  const prop = xy.prop_high
  if (prop && prop !== 'behind' && metric(prop, xy.head) / height < 0.12) cautions.push('道具端点靠近脸')
  const metrics = {
    full_body: whole,
    near_neutral: near,
    hip_shift_pct: delta,
    lower_shift_pct: lower,
    upper_shift_pct: upper,
    shoulder_deg: shoulder,
    pelvis_deg: pelvis,
    axis_gap_deg: axis,
    torso_lean_deg: decimal(90 - Math.abs(above)),
    stance_cm: decimal(Math.sqrt(span2) * 100),
    hip_toward_left_pct: Math.round(100 * bias),
    knees_deg: knees,
    elbows_deg: elbows,
    elbow_gap_pct: [armGap('left'), armGap('right')],
  }
  return { metrics, cautions, local }
}

export function comparePerformance(a: ReturnType<typeof performance>, b: ReturnType<typeof performance>) {
  const shifts = a.local.map((q, i) => q.distanceTo(b.local[i]) * 100)
  const lower = decimal(Math.max(...shifts.slice(0, 4))),
    upper = decimal(Math.max(...shifts.slice(4)))
  return { lower_cm: lower, upper_cm: upper, similar: lower < 7 && upper < 9 }
}
