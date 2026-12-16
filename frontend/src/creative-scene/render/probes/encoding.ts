import * as tsl from 'three/tsl'
import type { TSLNode } from '../../materials/patterns.ts'
import { PROBE_MAX_DISTANCE_FACTOR, RAYS, RELOCATION_UPDATES } from './cascade.ts'

// Shared irradiance encoding/decoding, normalized depth-moment / safe Chebyshev
// visibility, lighting-contract evaluation, and obstacle-aware relocation
// formulas for Q2 (scene-probe-leak-hardening). Both JS and TSL implementations
// live here so kernels.ts, lookup.ts, checks.ts, and unit tests stay in lockstep.

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const { float, max, pow, select, step, vec3 } = T

export type Vec3 = readonly [number, number, number]

export type ProbeEncodingMode = 'linear' | 'rtxgi' | 'cross'

/**
 * Locked Q2 production probe constants (q2-experiments.md Steps 0–8):
 * cross-probe encoding (gamma = 3, 1 pow per level vs RTXGI's 8), backface floor 0.02,
 * shipped bias 0.5s * (0.2 nGeom + 0.8 V), weight floor 1e-6.
 */
export const PROBE_ENCODING: ProbeEncodingMode = 'cross'
export const PROBE_GAMMA = 3
export const PROBE_BACK_FLOOR = 0.02
export const PROBE_BIAS_SCALE = 0.5
export const PROBE_BIAS_NORMAL_WEIGHT = 0.2
export const PROBE_WEIGHT_FLOOR = 1e-6

// --- TSL encoding / decoding & safe Chebyshev ----------------------------------

/**
 * Component-wise NaN-safe power for vec3 irradiance values with exact 0 -> 0.
 *
 * Uses branchless `step(vec3(1e-30), v)` instead of `select(v.greaterThan(0), ...)`
 * because Three r186 ConditionalNode compiles `select(bvec3, ...)` into
 * `if (all(v > vec3(0)))`, which would zero pure-R/G/B colors like (1, 0, 0).
 */
export function safePow3(x: TSLNode, p: number): TSLNode {
  const v = x.toVar()
  return pow(max(v, vec3(1e-30)), vec3(p)).mul(step(vec3(1e-30), v))
}

/** Encodes linear stored-unit irradiance before writing to RGBA16F irradianceAtlas (including borders). */
export function encodeIrradianceTSL(E: TSLNode, mode: ProbeEncodingMode = PROBE_ENCODING, gamma = PROBE_GAMMA): TSLNode {
  if (mode === 'linear' || gamma === 1) return max(E, vec3(0))
  return safePow3(E, 1 / gamma)
}

/** Per-probe bilinear sample decode prior to 8-probe weighted averaging in levelAt. */
export function decodeSampleIrradianceTSL(tex: TSLNode, mode: ProbeEncodingMode = PROBE_ENCODING, gamma = PROBE_GAMMA): TSLNode {
  if (mode === 'rtxgi' && gamma !== 1) return safePow3(tex, gamma * 0.5)
  return max(tex, vec3(0))
}

/** Level-wide decode after 8-probe weighted averaging, restoring linear stored units before cascade mixing & toExposed. */
export function decodeLevelIrradianceTSL(avg: TSLNode, mode: ProbeEncodingMode = PROBE_ENCODING, gamma = PROBE_GAMMA): TSLNode {
  if (mode === 'rtxgi' && gamma !== 1) {
    const a = max(avg, vec3(0)).toVar()
    return a.mul(a)
  }
  if (mode === 'cross' && gamma !== 1) return safePow3(avg, gamma)
  return avg
}

/**
 * Safe Chebyshev visibility from normalized distance dNorm and depth moments (E[u], E[u²]):
 * non-negative variance `max(m.y - m.x², 0)` and safe denominator `max(variance + diff², 1e-12)`.
 * Returns 1 when `zeroDist` holds (probe == biased) or `dNorm <= m.x`.
 */
export function chebyshevVisibilityTSL(dNorm: TSLNode, moments: TSLNode, zeroDist?: TSLNode): TSLNode {
  const variance = max(moments.y.sub(moments.x.mul(moments.x)), float(0)).toVar()
  const diff = dNorm.sub(moments.x).toVar()
  const occluded = variance.div(max(variance.add(diff.mul(diff)), float(1e-12)))
  const inFront = zeroDist ? zeroDist.or(dNorm.lessThanEqual(moments.x)) : dNorm.lessThanEqual(moments.x)
  return select(inFront, float(1), occluded)
}

// --- JS pure reference equivalents ---------------------------------------------

export function safePowScalar(x: number, p: number): number {
  return x >= 1e-30 ? Math.pow(x, p) : 0
}

export function encodeIrradianceJS(E: Vec3, mode: ProbeEncodingMode = PROBE_ENCODING, gamma = PROBE_GAMMA): [number, number, number] {
  if (mode === 'linear' || gamma === 1) return [E[0] > 0 ? E[0] : 0, E[1] > 0 ? E[1] : 0, E[2] > 0 ? E[2] : 0]
  const inv = 1 / gamma
  return [safePowScalar(E[0], inv), safePowScalar(E[1], inv), safePowScalar(E[2], inv)]
}

export function decodeSampleIrradianceJS(tex: Vec3, mode: ProbeEncodingMode = PROBE_ENCODING, gamma = PROBE_GAMMA): [number, number, number] {
  if (mode === 'rtxgi' && gamma !== 1) {
    const half = gamma * 0.5
    return [safePowScalar(tex[0], half), safePowScalar(tex[1], half), safePowScalar(tex[2], half)]
  }
  return [tex[0] > 0 ? tex[0] : 0, tex[1] > 0 ? tex[1] : 0, tex[2] > 0 ? tex[2] : 0]
}

export function decodeLevelIrradianceJS(avg: Vec3, mode: ProbeEncodingMode = PROBE_ENCODING, gamma = PROBE_GAMMA): [number, number, number] {
  if (mode === 'rtxgi' && gamma !== 1) {
    const a0 = avg[0] > 0 ? avg[0] : 0
    const a1 = avg[1] > 0 ? avg[1] : 0
    const a2 = avg[2] > 0 ? avg[2] : 0
    return [a0 * a0, a1 * a1, a2 * a2]
  }
  if (mode === 'cross' && gamma !== 1) {
    return [safePowScalar(avg[0], gamma), safePowScalar(avg[1], gamma), safePowScalar(avg[2], gamma)]
  }
  return [avg[0], avg[1], avg[2]]
}

/** Normalized depth written to depth moments: compresses negative distance by 0.2x ONLY when enclosed. */
export function normalizeDepthWrite(rawDist: number, farthest: number, enclosed: boolean): number {
  const dist = rawDist < 0 ? (enclosed ? -rawDist * 0.2 : -rawDist) : rawDist
  return Math.min(dist, farthest) / farthest
}

/** Normalized depth moments (u, u²), normalized BEFORE squaring so both lie in [0, 1]. */
export function depthMomentsJS(u: number): [number, number] {
  return [u, u * u]
}

/** Safe Chebyshev visibility matching chebyshevVisibilityTSL. */
export function chebyshevJS(dNorm: number, meanU: number, meanU2: number, distLen = 1): number {
  if (distLen <= 1e-6 || dNorm <= meanU) return 1
  const variance = Math.max(meanU2 - meanU * meanU, 0)
  const diff = dNorm - meanU
  return variance / Math.max(variance + diff * diff, 1e-12)
}

// --- IEEE 754 binary16 (FP16) quantizer ----------------------------------------

const _f32 = new Float32Array(1)
const _u32 = new Uint32Array(_f32.buffer)

/** Converts a JS number to IEEE 754 binary16 bit pattern (round-to-nearest-even). */
export function floatToHalfBits(x: number): number {
  _f32[0] = x
  const bits = _u32[0]
  const sign = (bits >>> 16) & 0x8000
  const exp = (bits >>> 23) & 0xff
  const mant = bits & 0x7fffff

  if (exp === 0xff) {
    if (mant !== 0) return sign | 0x7e00 | (mant >>> 13)
    return sign | 0x7c00
  }

  const unbiased = exp - 127
  if (unbiased > 15) return sign | 0x7c00

  if (unbiased >= -14) {
    const halfExp = unbiased + 15
    const halfMant = mant >>> 13
    const rem = mant & 0x1fff
    const roundUp = rem > 0x1000 || (rem === 0x1000 && (halfMant & 1) === 1)
    const combined = (halfExp << 10) | halfMant
    return sign | (roundUp ? combined + 1 : combined)
  }

  if (unbiased >= -25) {
    const fullMant = 0x800000 | mant
    const shift = -14 - unbiased + 13
    const halfMant = fullMant >>> shift
    const halfWay = 1 << (shift - 1)
    const rem = fullMant & ((1 << shift) - 1)
    const roundUp = rem > halfWay || (rem === halfWay && (halfMant & 1) === 1)
    return sign | (roundUp ? halfMant + 1 : halfMant)
  }

  return sign
}

/** Converts an IEEE 754 binary16 bit pattern back to a JS number. */
export function halfBitsToFloat(h: number): number {
  const sign = (h & 0x8000) !== 0 ? -1 : 1
  const exp = (h >>> 10) & 0x1f
  const mant = h & 0x3ff
  if (exp === 0) return sign * mant * 2 ** -24
  if (exp === 31) return mant === 0 ? sign * Infinity : Number.NaN
  return sign * (1 + mant / 1024) * 2 ** (exp - 15)
}

/** Quantizes a JS number to IEEE 754 binary16 (FP16) precision. */
export function toHalfFloat(x: number): number {
  return halfBitsToFloat(floatToHalfBits(x))
}

export function toHalfFloatVec3(v: Vec3): [number, number, number] {
  return [toHalfFloat(v[0]), toHalfFloat(v[1]), toHalfFloat(v[2])]
}

// --- Zero-vector safe single-probe weight & lighting-contract evaluator --------

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const len3 = (v: Vec3) => Math.hypot(v[0], v[1], v[2])
const sub3 = (a: Vec3, b: Vec3): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

export type ProbeSampleInput = {
  P: Vec3
  biased: Vec3
  nGeom: Vec3
  probe: Vec3
  spacing: number
  moments: readonly [number, number]
  trilinear: number
  valid: boolean
  backFloor?: number
  weightFloor?: number
}

export type ProbeWeightResult = {
  dirToProbe: [number, number, number]
  dirFrom: [number, number, number]
  side: number
  dNorm: number
  cheb: number
  weight: number
}

/** Pure JS mirror of lookup.ts per-probe weight and direction calculation, including zero-vector guards. */
export function evaluateProbeWeightJS(input: ProbeSampleInput): ProbeWeightResult {
  const backFloor = input.backFloor ?? PROBE_BACK_FLOOR
  const weightFloor = input.weightFloor ?? PROBE_WEIGHT_FLOOR
  const toProbeVec = sub3(input.probe, input.P)
  const toProbeLen = len3(toProbeVec)
  const dirToProbe: [number, number, number] =
    toProbeLen > 1e-6 ? [toProbeVec[0] / toProbeLen, toProbeVec[1] / toProbeLen, toProbeVec[2] / toProbeLen] : [input.nGeom[0], input.nGeom[1], input.nGeom[2]]
  const side = toProbeLen > 1e-6 ? dot3(dirToProbe, input.nGeom) * 0.5 + 0.5 : 1

  const fromProbe = sub3(input.biased, input.probe)
  const distLen = len3(fromProbe)
  const dirFrom: [number, number, number] =
    distLen > 1e-6 ? [fromProbe[0] / distLen, fromProbe[1] / distLen, fromProbe[2] / distLen] : [input.nGeom[0], input.nGeom[1], input.nGeom[2]]

  const farthest = input.spacing * PROBE_MAX_DISTANCE_FACTOR
  const dNorm = distLen / farthest
  const cheb = chebyshevJS(dNorm, input.moments[0], input.moments[1], distLen)
  const rawW0 = (side * side + backFloor) * Math.max(cheb ** 3, 0)
  const w0 = weightFloor > 0 ? Math.max(rawW0, weightFloor) : Math.max(rawW0, 0)
  const crushed = w0 < 0.2 ? (w0 * w0 * w0) / 0.04 : w0
  const weight = input.valid ? crushed * input.trilinear : 0
  return { dirToProbe, dirFrom, side, dNorm, cheb, weight }
}

const UNCOVERED_THRESHOLD = 1 / 1024

export type CascadeLevelResult = {
  /** Linear stored-unit irradiance returned by levelAt (already decoded). */
  stored: Vec3
  /** Level coverage in [0, 1] (fade * weighted maturity, 0 when no valid probes). */
  coverage: number
}

/**
 * Pure JS mirror of lookup.ts energy-conserving cascade accumulation and
 * environment fallback: `pre + (1 - coverage) * envIrradiance`.
 */
export function evaluateCascadeLighting(
  levels: readonly CascadeLevelResult[],
  envIrradiance: Vec3,
  toExposed = 1,
): { pre: [number, number, number]; coverage: number; composite: [number, number, number] } {
  let pre0 = 0
  let pre1 = 0
  let pre2 = 0
  let rest = 1
  for (const l of levels) {
    if (rest <= UNCOVERED_THRESHOLD) break
    const c = Math.max(0, Math.min(1, l.coverage))
    const w = c * rest
    pre0 += l.stored[0] * toExposed * w
    pre1 += l.stored[1] * toExposed * w
    pre2 += l.stored[2] * toExposed * w
    rest *= 1 - c
  }
  const coverage = 1 - rest
  const pre: [number, number, number] = [pre0, pre1, pre2]
  const composite: [number, number, number] = [
    pre0 + (1 - coverage) * envIrradiance[0],
    pre1 + (1 - coverage) * envIrradiance[1],
    pre2 + (1 - coverage) * envIrradiance[2],
  ]
  return { pre, coverage, composite }
}

// --- Relocation & opposing-hemisphere enclosure JS mirror ----------------------

export type ProbeRaySample = {
  /** Hit distance along the ray: negative for any geometric backface hit, positive for frontface or MISS. */
  dist: number
  /** Unit world direction of the ray. */
  dir: Vec3
}

export type EnclosureClassification = {
  backs: number
  back: number
  backDir: [number, number, number]
  front: number
  frontDir: [number, number, number]
  oppTotal: number
  oppBacks: number
  enclosed: boolean
  singleSidedBack: boolean
}

/** Pure JS mirror of kernels.ts thread-0 opposing-hemisphere enclosure precomputation. */
export function classifyEnclosedJS(rays: readonly ProbeRaySample[]): EnclosureClassification {
  let backs = 0
  let back = 1e30
  let backDir: [number, number, number] = [0, 0, 0]
  let front = 1e30
  let frontDir: [number, number, number] = [0, 0, 0]

  for (const ray of rays) {
    if (ray.dist < 0) {
      backs++
      const d = -ray.dist
      if (d < back) {
        back = d
        backDir = [ray.dir[0], ray.dir[1], ray.dir[2]]
      }
    } else if (ray.dist < front) {
      front = ray.dist
      frontDir = [ray.dir[0], ray.dir[1], ray.dir[2]]
    }
  }

  let oppTotal = 0
  let oppBacks = 0
  const oppDir: Vec3 = [-backDir[0], -backDir[1], -backDir[2]]
  for (const ray of rays) {
    if (dot3(ray.dir, oppDir) > 0.3) {
      oppTotal++
      if (ray.dist < 0) oppBacks++
    }
  }

  const rayCount = rays.length || RAYS
  const manyBacks = backs > rayCount * 0.25
  const enclosed = manyBacks && (backs > rayCount * 0.6 || (oppTotal > 0 && oppBacks / oppTotal > 0.25))
  const singleSidedBack = manyBacks && !enclosed

  return { backs, back, backDir, front, frontDir, oppTotal, oppBacks, enclosed, singleSidedBack }
}

/** 64-ray forward-cone obstacle clearance along `moveDir` (`dot > 0.5`, min `abs(r) * dot`). */
export function clearanceAlongJS(rays: readonly ProbeRaySample[], moveDir: Vec3): number {
  let clear = 1e30
  for (const ray of rays) {
    const proj = dot3(ray.dir, moveDir)
    if (proj > 0.5) clear = Math.min(clear, Math.abs(ray.dist) * proj)
  }
  return clear
}

/** Uniformly scales `delta` so `offset + delta * tScale` stays inside `[-limit, limit]³` without bending direction. */
export function uniformScaleIntoBoxJS(offset: Vec3, delta: Vec3, limit: number): { tScale: number; applied: [number, number, number]; nextOffset: [number, number, number] } {
  let tScale = 1
  for (let a = 0; a < 3; a++) {
    const d = delta[a]
    if (d > 1e-6) {
      tScale = Math.min(tScale, Math.max(0, Math.min(1, (limit - offset[a]) / d)))
    } else if (d < -1e-6) {
      tScale = Math.min(tScale, Math.max(0, Math.min(1, (-limit - offset[a]) / d)))
    }
  }
  const applied: [number, number, number] = [delta[0] * tScale, delta[1] * tScale, delta[2] * tScale]
  const clampAxis = (v: number) => Math.max(-limit, Math.min(limit, v))
  const nextOffset: [number, number, number] = [
    clampAxis(offset[0] + applied[0]),
    clampAxis(offset[1] + applied[1]),
    clampAxis(offset[2] + applied[2]),
  ]
  return { tScale, applied, nextOffset }
}

export type RelocationState = {
  offset: [number, number, number]
  on: number
  dataAge: number
  editAge: number
  geometryAge: number
  relocationAge: number
}

export type RelocationStepResult = {
  state: RelocationState
  classification: EnclosureClassification
  delta: [number, number, number]
  applied: [number, number, number]
  moved: boolean
  stateAtlasW: number
}

/**
 * Pure JS mirror of kernels.ts single relocation step:
 * - Uniform scaling into [-0.45s, 0.45s]³
 * - 64-ray forward-cone clearance heuristic
 * - Resets dataAge = editAge = geometryAge = 0 (stateAtlas.w = 0) whenever length(applied) > 1e-4
 * - Decides on = enclosed ? 0 : 1 ONLY at relocationAge === RELOCATION_UPDATES (frame 8, after tracing at final offset)
 */
export function relocateStepJS(rays: readonly ProbeRaySample[], spacing: number, prev: RelocationState): RelocationStepResult {
  const cls = classifyEnclosedJS(rays)
  let offset: [number, number, number] = [prev.offset[0], prev.offset[1], prev.offset[2]]
  let on = prev.on
  let delta: [number, number, number] = [0, 0, 0]
  let applied: [number, number, number] = [0, 0, 0]
  let moved = false

  if (prev.relocationAge < RELOCATION_UPDATES) {
    const targetDist = spacing * 0.2
    if (cls.enclosed) {
      const mag = cls.back + spacing * 0.1
      delta = [cls.backDir[0] * mag, cls.backDir[1] * mag, cls.backDir[2] * mag]
    } else if (cls.singleSidedBack && cls.back < targetDist) {
      const away: Vec3 = [-cls.backDir[0], -cls.backDir[1], -cls.backDir[2]]
      const clear = clearanceAlongJS(rays, away)
      const step = Math.max(0, Math.min(targetDist - cls.back, (clear - cls.back) * 0.5))
      delta = [away[0] * step, away[1] * step, away[2] * step]
    } else if (!cls.singleSidedBack && cls.front < targetDist) {
      const away: Vec3 = [-cls.frontDir[0], -cls.frontDir[1], -cls.frontDir[2]]
      const clear = clearanceAlongJS(rays, away)
      const step = Math.max(0, Math.min(targetDist - cls.front, (clear - cls.front) * 0.5))
      delta = [away[0] * step, away[1] * step, away[2] * step]
    }

    const scaled = uniformScaleIntoBoxJS(offset, delta, spacing * 0.45)
    applied = scaled.applied
    if (len3(applied) > 1e-4) {
      offset = scaled.nextOffset
      moved = true
    }
  }

  if (prev.relocationAge === RELOCATION_UPDATES) {
    on = cls.enclosed ? 0 : 1
  }

  const nextDataAge = moved ? 0 : Math.min(prev.dataAge + 1, 1e6)
  const nextEditAge = moved ? 0 : Math.min(prev.editAge + 1, 1e6)
  const nextGeometryAge = moved ? 0 : Math.min(prev.geometryAge + 1, 1e6)
  const nextRelocationAge = Math.min(prev.relocationAge + 1, 1e6)
  const stateAtlasW = on > 0.5 ? nextDataAge : -1

  return {
    state: {
      offset,
      on,
      dataAge: nextDataAge,
      editAge: nextEditAge,
      geometryAge: nextGeometryAge,
      relocationAge: nextRelocationAge,
    },
    classification: cls,
    delta,
    applied,
    moved,
    stateAtlasW,
  }
}
