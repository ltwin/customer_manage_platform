import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three'
import type { components } from '../../api/schema'
import { humanBones } from '../rig/bones.ts'

// patterns: 人形关节语义与手势映射 (Epic v16).
// Standard space: right-handed, +Y up, character faces +Z, character's left is +X.
// T-pose: left arm along +X, right arm along -X, back of hand +Y, legs along -Y.
// Left side s = +1, right side s = -1; all paired limbs except leftEye/rightEye
// satisfy the YZ-plane mirror homomorphism (x, y, z, w) <-> (x, -y, -z, w).

export type JointMode = 'set' | 'add'
export type PoseClampInfo = components['schemas']['CreativeScenePoseClampInfo']

export type HandSide = 'left' | 'right'
export type HandPreset = 'relax' | 'open' | 'fist' | 'grip' | 'point' | 'pinch'
export type FingerName = 'thumb' | 'index' | 'middle' | 'ring' | 'little'
export type FingerSpec = { curl?: number; spread?: number }
export type HandPoseSpec = {
  preset?: HandPreset
  strength?: number
  fingers?: Partial<Record<FingerName, FingerSpec>>
}

export type PosePart =
  | 'all'
  | 'torso'
  | 'head'
  | 'upper'
  | 'lower'
  | 'left_arm'
  | 'right_arm'
  | 'left_hand'
  | 'right_hand'
  | 'legs'

export const poseParts: readonly PosePart[] = [
  'all',
  'torso',
  'head',
  'upper',
  'lower',
  'left_arm',
  'right_arm',
  'left_hand',
  'right_hand',
  'legs',
]

export const handPresets: readonly HandPreset[] = ['relax', 'open', 'fist', 'grip', 'point', 'pinch']
export const fingerNames: readonly FingerName[] = ['thumb', 'index', 'middle', 'ring', 'little']

type AxisRange = readonly [number, number]
type HingeInfo = { axis: string; quatAxis: 'x' | 'y'; sign: 1 | -1; max: number }

type CoreBoneDef = {
  axes: Readonly<Record<string, AxisRange>>
  side: 1 | -1 | 0
  upperArm?: boolean
  hinge?: HingeInfo
  build: (a: Readonly<Record<string, number>>, s: number) => Quaternion
}

const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)
const Z = new Vector3(0, 0, 1)

/** Right-hand rule rotation around standard axis a by deg degrees. */
export function axisQuat(axis: 'x' | 'y' | 'z', deg: number): Quaternion {
  if (deg === 0) return new Quaternion()
  const v = axis === 'x' ? X : axis === 'y' ? Y : Z
  return new Quaternion().setFromAxisAngle(v, MathUtils.degToRad(deg))
}

const mul = (...qs: Quaternion[]): Quaternion => {
  const out = new Quaternion()
  for (const q of qs) out.multiply(q)
  return out.normalize()
}

const yxz = (a: Readonly<Record<string, number>>): Quaternion =>
  mul(axisQuat('y', a.yaw ?? 0), axisQuat('x', a.pitch ?? 0), axisQuat('z', a.roll ?? 0))

const upperArmDelta = (a: Readonly<Record<string, number>>, s: number): Quaternion =>
  mul(axisQuat('x', -(a.raise ?? 0)), axisQuat('z', s * (a.abduct ?? 0)), axisQuat('y', s * (a.twist ?? 0)))

const lowerArmDelta = (a: Readonly<Record<string, number>>, s: number): Quaternion =>
  mul(axisQuat('y', -s * (a.bend ?? 0)), axisQuat('x', a.twist ?? 0))

const handDelta = (a: Readonly<Record<string, number>>, s: number): Quaternion =>
  mul(axisQuat('y', s * (a.deviate ?? 0)), axisQuat('z', -s * (a.flex ?? 0)), axisQuat('x', a.roll ?? 0))

const shoulderDelta = (a: Readonly<Record<string, number>>, s: number): Quaternion =>
  mul(axisQuat('y', -s * (a.protract ?? 0)), axisQuat('z', s * (a.shrug ?? 0)))

const upperLegDelta = (a: Readonly<Record<string, number>>, s: number): Quaternion =>
  mul(axisQuat('x', -(a.raise ?? 0)), axisQuat('z', s * (a.abduct ?? 0)), axisQuat('y', s * (a.twist ?? 0)))

const footDelta = (a: Readonly<Record<string, number>>, s: number): Quaternion =>
  mul(axisQuat('y', s * (a.yaw ?? 0)), axisQuat('x', a.pitch ?? 0), axisQuat('z', s * (a.roll ?? 0)))

/** Natural arm-down 0° base offset B = R_z(-s·90°) for upper arms. */
export function upperArmRestBase(side: HandSide): Quaternion {
  return axisQuat('z', side === 'left' ? -90 : 90)
}

/** 25 non-finger core standard bones with semantic axes, ROM and composition rules. */
const coreBoneDefs: Readonly<Record<string, CoreBoneDef>> = {
  hips: { axes: { pitch: [-45, 90], yaw: [-180, 180], roll: [-45, 45] }, side: 0, build: yxz },
  spine: { axes: { pitch: [-30, 60], yaw: [-45, 45], roll: [-30, 30] }, side: 0, build: yxz },
  chest: { axes: { pitch: [-25, 45], yaw: [-40, 40], roll: [-25, 25] }, side: 0, build: yxz },
  upperChest: { axes: { pitch: [-20, 35], yaw: [-30, 30], roll: [-20, 20] }, side: 0, build: yxz },
  neck: { axes: { pitch: [-35, 40], yaw: [-45, 45], roll: [-30, 30] }, side: 0, build: yxz },
  head: { axes: { pitch: [-40, 45], yaw: [-55, 55], roll: [-35, 35] }, side: 0, build: yxz },
  // Documented mirror exception: both eyes share common gaze yaw (+yaw looks toward character's left).
  leftEye: {
    axes: { pitch: [-25, 25], yaw: [-35, 35] },
    side: 1,
    build: (a) => mul(axisQuat('y', a.yaw ?? 0), axisQuat('x', a.pitch ?? 0)),
  },
  rightEye: {
    axes: { pitch: [-25, 25], yaw: [-35, 35] },
    side: -1,
    build: (a) => mul(axisQuat('y', a.yaw ?? 0), axisQuat('x', a.pitch ?? 0)),
  },
  jaw: {
    axes: { open: [0, 35] },
    side: 0,
    hinge: { axis: 'open', quatAxis: 'x', sign: 1, max: 35 },
    build: (a) => axisQuat('x', a.open ?? 0),
  },
  leftShoulder: { axes: { shrug: [-15, 30], protract: [-20, 25] }, side: 1, build: shoulderDelta },
  rightShoulder: { axes: { shrug: [-15, 30], protract: [-20, 25] }, side: -1, build: shoulderDelta },
  leftUpperArm: {
    axes: { raise: [-50, 170], abduct: [-35, 170], twist: [-85, 95] },
    side: 1,
    upperArm: true,
    build: upperArmDelta,
  },
  rightUpperArm: {
    axes: { raise: [-50, 170], abduct: [-35, 170], twist: [-85, 95] },
    side: -1,
    upperArm: true,
    build: upperArmDelta,
  },
  leftLowerArm: {
    axes: { bend: [0, 145], twist: [-85, 85] },
    side: 1,
    hinge: { axis: 'bend', quatAxis: 'y', sign: -1, max: 145 },
    build: lowerArmDelta,
  },
  rightLowerArm: {
    axes: { bend: [0, 145], twist: [-85, 85] },
    side: -1,
    hinge: { axis: 'bend', quatAxis: 'y', sign: 1, max: 145 },
    build: lowerArmDelta,
  },
  leftHand: { axes: { flex: [-70, 75], deviate: [-20, 35], roll: [-20, 20] }, side: 1, build: handDelta },
  rightHand: { axes: { flex: [-70, 75], deviate: [-20, 35], roll: [-20, 20] }, side: -1, build: handDelta },
  leftUpperLeg: { axes: { raise: [-35, 125], abduct: [-30, 75], twist: [-45, 55] }, side: 1, build: upperLegDelta },
  rightUpperLeg: { axes: { raise: [-35, 125], abduct: [-30, 75], twist: [-45, 55] }, side: -1, build: upperLegDelta },
  leftLowerLeg: {
    axes: { bend: [0, 145] },
    side: 1,
    hinge: { axis: 'bend', quatAxis: 'x', sign: 1, max: 145 },
    build: (a) => axisQuat('x', a.bend ?? 0),
  },
  rightLowerLeg: {
    axes: { bend: [0, 145] },
    side: -1,
    hinge: { axis: 'bend', quatAxis: 'x', sign: 1, max: 145 },
    build: (a) => axisQuat('x', a.bend ?? 0),
  },
  leftFoot: { axes: { pitch: [-35, 55], yaw: [-25, 35], roll: [-25, 25] }, side: 1, build: footDelta },
  rightFoot: { axes: { pitch: [-35, 55], yaw: [-25, 35], roll: [-25, 25] }, side: -1, build: footDelta },
  leftToes: { axes: { pitch: [-45, 35] }, side: 1, build: (a) => axisQuat('x', a.pitch ?? 0) },
  rightToes: { axes: { pitch: [-45, 35] }, side: -1, build: (a) => axisQuat('x', a.pitch ?? 0) },
}

export const coreBones: readonly string[] = Object.keys(coreBoneDefs)

export function isCoreBone(bone: string): boolean {
  return Object.hasOwn(coreBoneDefs, bone)
}

export function boneAxesOf(bone: string): Readonly<Record<string, AxisRange>> | null {
  return coreBoneDefs[bone]?.axes ?? null
}

export function boneROM(bone: string, axis: string): AxisRange | null {
  return coreBoneDefs[bone]?.axes[axis] ?? null
}

function roundDeg(deg: number): number {
  const r = Math.round(deg * 1000) / 1000
  return r === 0 ? 0 : r
}

function clampReason(bone: string, axis: string, min: number, max: number): string {
  if ((bone === 'leftHand' || bone === 'rightHand') && axis === 'roll') {
    return `手腕滚转受防捏起保护限制在 [${min}°, ${max}°]，掌心旋前/旋后请用前臂 twist`
  }
  return `超出 ${bone}.${axis} 生理活动范围 [${min}°, ${max}°]`
}

/** Ensures canonical half-sphere (w >= 0, or first non-zero x/y/z positive) without mutating input. */
export function positiveW(q: Quaternion): Quaternion {
  const out = q.clone().normalize()
  const first = [out.w, out.x, out.y, out.z].find((c) => Math.abs(c) > 1e-12)
  if (first !== undefined && first < 0) out.set(-out.x, -out.y, -out.z, -out.w)
  return out
}

/**
 * Extracts signed hinge angle (degrees, in (-180, 180]) for single-axis hinge
 * decomposition q = R_hinge(angle) · q_rest. Exact for R_y(-s·bend)·R_x(twist)
 * when |twist| < 180° because (q.y, q.w) = cos(twist/2)·(sin(-s·bend/2), cos(-s·bend/2)).
 */
function extractHingeDeg(q: Quaternion, hinge: HingeInfo): number {
  const n = positiveW(q)
  const comp = hinge.quatAxis === 'x' ? n.x : n.y
  const raw = MathUtils.radToDeg(2 * Math.atan2(comp, n.w))
  return hinge.sign * raw
}

/** Replaces the left-side hinge twist component of q with targetDeg while keeping q_rest intact. */
function setHingeDeg(q: Quaternion, hinge: HingeInfo, targetDeg: number): Quaternion {
  const curDeg = extractHingeDeg(q, hinge)
  const fix = axisQuat(hinge.quatAxis, hinge.sign * (targetDeg - curDeg))
  return fix.multiply(q).normalize()
}

const isHandBone = (bone: string) => bone === 'leftHand' || bone === 'rightHand'

/**
 * Extracts the right-side local X wrist roll angle (degrees, in (-180, 180]) for
 * hand rotations R_y(s·deviate) · R_z(-s·flex) · R_x(roll). Because row 2 of
 * R_y·R_z·R_x is [sin(β), cos(β)cos(γ), -cos(β)sin(γ)] and cos(β) > 0 across
 * the full flex ROM [-70°, 75°], atan2(-m[9], m[5]) recovers roll exactly.
 */
function extractHandRollDeg(q: Quaternion): number {
  const n = positiveW(q)
  const m = new Matrix4().makeRotationFromQuaternion(n).elements
  if (Math.hypot(m[5], m[9]) >= 1e-6) {
    return MathUtils.radToDeg(Math.atan2(-m[9], m[5]))
  }
  return MathUtils.radToDeg(2 * Math.atan2(n.x, n.w))
}

/** Replaces the right-side X wrist roll angle of q with targetDeg without disturbing flex/deviate. */
function setHandRollDeg(q: Quaternion, targetDeg: number): Quaternion {
  const curDeg = extractHandRollDeg(q)
  return q.clone().multiply(axisQuat('x', targetDeg - curDeg)).normalize()
}

/**
 * Computes standard-space rotation q_b for a core bone in 'set' or 'add' mode.
 *
 * - 'set': computes q_b directly from semantic angles (upper arms include natural
 *   arm-down base B = R_z(-s·90°)), clamping each axis to its ROM.
 * - 'add': zero delta returns qBase identically without decomposing library poses.
 *   Non-zero delta clamps input axes against ROM, conjugates upper arm deltas back
 *   to the arm-down frame via normalize(qBase · B⁻¹ · Δ · B), and ensures single-axis
 *   hinge bones (LowerArm.bend, LowerLeg.bend, jaw.open) never hyperextend or exceed max.
 */
export function applySemanticBone(
  bone: string,
  qBase: Quaternion,
  angles: Readonly<Record<string, number>>,
  mode: JointMode,
): { quaternion: Quaternion; clamped: PoseClampInfo[] } {
  const def = coreBoneDefs[bone]
  if (!def) throw new Error(`未知核心语义骨骼：${bone}`)

  for (const [axis, value] of Object.entries(angles)) {
    if (!Object.hasOwn(def.axes, axis)) throw new Error(`骨骼 ${bone} 不支持语义轴 ${axis}`)
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`骨骼 ${bone}.${axis} 角度必须为有限数值`)
  }

  const clamped: PoseClampInfo[] = []
  const applied: Record<string, number> = {}

  if (mode === 'set') {
    for (const [axis, [min, max]] of Object.entries(def.axes)) {
      const requested = angles[axis] ?? 0
      const value = MathUtils.clamp(requested, min, max)
      applied[axis] = value
      if (axis in angles && value !== requested) {
        clamped.push({
          bone,
          axis,
          requested_deg: requested,
          applied_deg: roundDeg(value),
          reason: clampReason(bone, axis, min, max),
        })
      }
    }
    const delta = def.build(applied, def.side)
    if (def.upperArm) {
      const base = upperArmRestBase(def.side === 1 ? 'left' : 'right')
      return { quaternion: positiveW(delta.multiply(base)), clamped }
    }
    return { quaternion: positiveW(delta), clamped }
  }

  // Incremental mode ('add'): zero delta MUST return qBase unchanged.
  const hasNonZero = Object.values(angles).some((v) => v !== 0)
  if (!hasNonZero) return { quaternion: qBase.clone(), clamped: [] }

  let hingeTouched = false
  let handRollTouched = false
  let handRollClamped = false
  for (const [axis, [min, max]] of Object.entries(def.axes)) {
    const requested = angles[axis] ?? 0
    if (requested === 0) {
      applied[axis] = 0
      continue
    }
    if (def.hinge && def.hinge.axis === axis) {
      hingeTouched = true
      const baseDeg = extractHingeDeg(qBase, def.hinge)
      // Allow negative deltas to straighten an already-bent hinge, while forbidding
      // hyperextension (< 0°) or exceeding max after combining with qBase.
      const desiredTotal = baseDeg + requested
      const clampedTotal = MathUtils.clamp(desiredTotal, 0, max)
      const effectiveDelta = clampedTotal - baseDeg
      applied[axis] = effectiveDelta
      if (Math.abs(effectiveDelta - requested) > 1e-9) {
        clamped.push({
          bone,
          axis,
          requested_deg: requested,
          applied_deg: roundDeg(effectiveDelta),
          reason: clampReason(bone, axis, min, max),
        })
      }
      continue
    }
    if (isHandBone(bone) && axis === 'roll') {
      handRollTouched = true
      const baseRoll = extractHandRollDeg(qBase)
      const desiredTotal = baseRoll + requested
      const clampedTotal = MathUtils.clamp(desiredTotal, min, max)
      const effectiveDelta = clampedTotal - baseRoll
      applied[axis] = effectiveDelta
      if (Math.abs(effectiveDelta - requested) > 1e-9) {
        handRollClamped = true
        clamped.push({
          bone,
          axis,
          requested_deg: requested,
          applied_deg: roundDeg(effectiveDelta),
          reason: clampReason(bone, axis, min, max),
        })
      }
      continue
    }
    const value = MathUtils.clamp(requested, min, max)
    applied[axis] = value
    if (value !== requested) {
      clamped.push({
        bone,
        axis,
        requested_deg: requested,
        applied_deg: roundDeg(value),
        reason: clampReason(bone, axis, min, max),
      })
    }
  }

  const delta = def.build(applied, def.side)
  let out: Quaternion
  if (def.upperArm) {
    const base = upperArmRestBase(def.side === 1 ? 'left' : 'right')
    const baseInv = base.clone().invert()
    out = qBase.clone().multiply(baseInv).multiply(delta).multiply(base).normalize()
  } else {
    out = qBase.clone().multiply(delta).normalize()
  }

  // Post-combination guard for single-axis hinge bones (e.g. forearm bend combined with twist).
  if (def.hinge && hingeTouched) {
    const after = extractHingeDeg(out, def.hinge)
    if (after < -1e-4 || after > def.hinge.max + 1e-4) {
      const target = MathUtils.clamp(after, 0, def.hinge.max)
      out = setHingeDeg(out, def.hinge, target)
    }
  }

  // Post-combination wrist anti-pinch guard: cumulative roll stays strictly within ±20°.
  if (handRollTouched) {
    const [min, max] = def.axes.roll
    const afterRoll = extractHandRollDeg(out)
    if (afterRoll < min - 1e-4 || afterRoll > max + 1e-4) {
      const targetRoll = MathUtils.clamp(afterRoll, min, max)
      out = setHandRollDeg(out, targetRoll)
      if (!handRollClamped) {
        clamped.push({
          bone,
          axis: 'roll',
          requested_deg: angles.roll ?? 0,
          applied_deg: roundDeg(targetRoll - extractHandRollDeg(qBase)),
          reason: clampReason(bone, 'roll', min, max),
        })
      }
    }
  }

  return { quaternion: positiveW(out), clamped }
}

/** Deterministic unilateral (curl, spread) table calibrated against builtin fist_right@1. */
export const handPosePresets: Readonly<Record<HandPreset, Readonly<Record<FingerName, readonly [number, number]>>>> = {
  relax: {
    thumb: [0.2, 0.1],
    index: [0.22, 0.15],
    middle: [0.28, 0.0],
    ring: [0.34, 0.15],
    little: [0.4, 0.2],
  },
  open: {
    thumb: [0.0, 0.6],
    index: [0.0, 0.5],
    middle: [0.0, 0.0],
    ring: [0.0, 0.5],
    little: [0.0, 0.5],
  },
  fist: {
    thumb: [0.75, 0.0],
    index: [0.95, 0.0],
    middle: [0.95, 0.0],
    ring: [0.95, 0.0],
    little: [0.95, 0.0],
  },
  grip: {
    thumb: [0.55, 0.15],
    index: [0.72, 0.05],
    middle: [0.74, 0.0],
    ring: [0.76, 0.05],
    little: [0.78, 0.05],
  },
  point: {
    thumb: [0.65, -0.1],
    index: [0.0, 0.0],
    middle: [0.9, 0.0],
    ring: [0.9, 0.0],
    little: [0.9, 0.0],
  },
  pinch: {
    thumb: [0.52, -0.15],
    index: [0.58, -0.2],
    middle: [0.25, 0.1],
    ring: [0.3, 0.15],
    little: [0.35, 0.2],
  },
}

const longFingerConfig: Readonly<
  Record<Exclude<FingerName, 'thumb'>, { cap: string; curl: readonly [number, number, number]; spreadDeg: number }>
> = {
  index: { cap: 'Index', curl: [78, 98, 59], spreadDeg: -12 },
  middle: { cap: 'Middle', curl: [84, 103, 63], spreadDeg: 0 },
  ring: { cap: 'Ring', curl: [88, 104, 65], spreadDeg: 8 },
  little: { cap: 'Little', curl: [93, 101, 68], spreadDeg: 16 },
}

/**
 * Expands a unilateral hand gesture spec into standard-space finger bone rotations q_b.
 * When preset is omitted, ONLY fingers explicitly named in spec.fingers are returned
 * so unlisted fingers retain their stage-1 base pose.
 */
export function handPoseToQ(side: HandSide, spec: HandPoseSpec): Record<string, Quaternion> {
  const s = side === 'left' ? 1 : -1
  const out: Record<string, Quaternion> = {}
  const presetTable = spec.preset ? handPosePresets[spec.preset] : null
  const strength = MathUtils.clamp(spec.strength ?? 1, 0, 1)

  for (const finger of fingerNames) {
    const override = spec.fingers?.[finger]
    if (!presetTable && !override) continue

    const baseCurl = presetTable ? presetTable[finger][0] * strength : 0
    const baseSpread = presetTable ? presetTable[finger][1] * strength : 0
    const curl = MathUtils.clamp(override?.curl ?? baseCurl, 0, 1)
    const spread = MathUtils.clamp(override?.spread ?? baseSpread, -1, 1)

    if (finger === 'thumb') {
      const metaY = s * MathUtils.clamp(37 * curl - 18 * spread, -25, 45)
      out[`${side}ThumbMetacarpal`] = positiveW(mul(axisQuat('y', metaY), axisQuat('x', 56 * curl)))
      out[`${side}ThumbProximal`] = positiveW(mul(axisQuat('z', -s * 16 * curl), axisQuat('x', 64 * curl)))
      out[`${side}ThumbDistal`] = positiveW(axisQuat('x', 56 * curl))
    } else {
      const cfg = longFingerConfig[finger]
      const proxY = s * cfg.spreadDeg * spread
      out[`${side}${cfg.cap}Proximal`] = positiveW(mul(axisQuat('y', proxY), axisQuat('z', -s * cfg.curl[0] * curl)))
      out[`${side}${cfg.cap}Intermediate`] = positiveW(axisQuat('z', -s * cfg.curl[1] * curl))
      out[`${side}${cfg.cap}Distal`] = positiveW(axisQuat('z', -s * cfg.curl[2] * curl))
    }
  }

  return out
}

/** Standard finger bones belonging to a side (15 per side). */
export function handFingerBones(side: HandSide, fingers?: readonly FingerName[]): string[] {
  const list = fingers ?? fingerNames
  const out: string[] = []
  for (const f of list) {
    if (f === 'thumb') {
      out.push(`${side}ThumbMetacarpal`, `${side}ThumbProximal`, `${side}ThumbDistal`)
    } else {
      const cap = longFingerConfig[f].cap
      out.push(`${side}${cap}Proximal`, `${side}${cap}Intermediate`, `${side}${cap}Distal`)
    }
  }
  return out
}

const torsoBones = ['hips', 'spine', 'chest', 'upperChest'] as const
const headBones = ['neck', 'head', 'jaw', 'leftEye', 'rightEye'] as const
const leftArmBones = ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand'] as const
const rightArmBones = ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'] as const
const leftHandBones = handFingerBones('left')
const rightHandBones = handFingerBones('right')
const legBones = [
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'leftToes',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'rightToes',
] as const

const partBoneLists: Readonly<Record<PosePart, readonly string[]>> = {
  all: humanBones,
  torso: torsoBones,
  head: headBones,
  left_arm: leftArmBones,
  right_arm: rightArmBones,
  left_hand: leftHandBones,
  right_hand: rightHandBones,
  legs: legBones,
  upper: [...torsoBones, ...headBones, ...leftArmBones, ...rightArmBones, ...leftHandBones, ...rightHandBones],
  lower: ['hips', ...legBones],
}

/**
 * Resolves the 10-part filter (evaluated on post-mirror target bone names).
 * `hips.position` belongs strictly to `torso`, `lower`, or `all` (contracts.md).
 */
export function resolvePoseParts(parts?: readonly PosePart[]): { bones: Set<string>; hipsPosition: boolean } {
  const effective: readonly PosePart[] = parts && parts.length > 0 ? parts : ['all']
  const bones = new Set<string>()
  let hipsPosition = false
  for (const part of effective) {
    const list = partBoneLists[part]
    if (!list) throw new Error(`未知部位名称：${String(part)}`)
    for (const b of list) bones.add(b)
    if (part === 'all' || part === 'torso' || part === 'lower') hipsPosition = true
  }
  return { bones, hipsPosition }
}
