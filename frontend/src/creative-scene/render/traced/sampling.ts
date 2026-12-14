import * as tsl from 'three/tsl'
import type { UniformNode } from 'three/webgpu'
import type { TSLNode } from '../../materials/patterns.ts'
import { pcg, unit } from '../trace/visibility.ts'

// Deterministic per-pixel / per-slot Cranley-Patterson shifted R2 low-discrepancy
// sampling (Q4 design §3.2, reused by Q5 Final Gather): driven exclusively by an
// explicit `sampleIndex = max(k, 0)` latched by SceneRenderer before pipeline.render(),
// fully decoupled from frameId and PROBE_WARMUP for bit-identical multi-shot repeatability.

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const { float, fract, uint, uniform } = T

/** Plastic-constant R2 quasi-random step constants (1 / phi_2, 1 / phi_2^2 in FP32). */
export const R2_ALPHA_1 = 0.7548776662
export const R2_ALPHA_2 = 0.569840291

/**
 * Clamps signed export sample index `k` (negative during settle warmup frames)
 * into non-negative `uint` range `[0, ∞)` for deterministic sampling.
 */
export function clampSampleIndex(k: number): number {
  return k > 0 ? Math.floor(k) : 0
}

/** Creates the explicit `uint` uniform holding the latched valid sample index `max(k, 0)`. */
export function createSampleIndexUniform(): UniformNode<'uint', number> {
  return (uniform as unknown as (value: number, type: string) => UniformNode<'uint', number>)(0, 'uint')
}

/** CPU mirror of WGSL `pcg(u32)` for unit-test parity verification. */
export function pcgCPU(v: number): number {
  const state = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0
  const shift = ((state >>> 28) + 4) >>> 0
  const word = Math.imul((state >>> shift) ^ state, 277803737) >>> 0
  return ((word >>> 22) ^ word) >>> 0
}

/** CPU mirror of WGSL `unit(u32)` in `[0, 1)`. */
export function unitCPU(h: number): number {
  return ((h >>> 8) >>> 0) / 16777216
}

/**
 * Deterministic Cranley-Patterson shifted R2 pair in `[0, 1)^2` on CPU
 * (bit-parity mirror of `r2PairTSL` using FP32 arithmetic).
 */
export function r2PairCPU(px: number, py: number, slot: number, sampleIndex: number): readonly [number, number] {
  const k = clampSampleIndex(sampleIndex)
  const key = (Math.imul(px >>> 0, 0x9e3779b1) ^ Math.imul(py >>> 0, 0x85ebca77) ^ Math.imul(slot >>> 0, 0xc2b2ae3d)) + 0x27d4eb2f
  const h1 = pcgCPU(key >>> 0)
  const h2 = pcgCPU(h1)
  const shiftX = Math.fround(unitCPU(h1))
  const shiftY = Math.fround(unitCPU(h2))
  const x = Math.fround(shiftX + Math.fround(k * Math.fround(R2_ALPHA_1)))
  const y = Math.fround(shiftY + Math.fround(k * Math.fround(R2_ALPHA_2)))
  const u1 = Math.fround(x - Math.floor(x))
  const u2 = Math.fround(y - Math.floor(y))
  return [u1 >= 1 ? 0 : u1, u2 >= 1 ? 0 : u2] as const
}

/**
 * Deterministic Cranley-Patterson shifted R2 pair in `[0, 1)^2` in TSL.
 * Depends solely on `(px, py, slot, sampleIndex)` — never on `frameId` or viewport dimensions.
 */
export function r2PairTSL(px: TSLNode, py: TSLNode, slot: TSLNode, sampleIndex: TSLNode): readonly [TSLNode, TSLNode] {
  const key = px
    .mul(uint(0x9e3779b1))
    .bitXor(py.mul(uint(0x85ebca77)))
    .bitXor(slot.mul(uint(0xc2b2ae3d)))
    .add(uint(0x27d4eb2f))
    .toVar()
  const h1 = pcg(key).toVar()
  const h2 = pcg(h1).toVar()
  const shiftX = unit(h1).toVar()
  const shiftY = unit(h2).toVar()
  const kf = float(sampleIndex).toVar()
  const u1 = fract(shiftX.add(kf.mul(float(R2_ALPHA_1)))).toVar()
  const u2 = fract(shiftY.add(kf.mul(float(R2_ALPHA_2)))).toVar()
  return [u1, u2] as const
}

export const FINAL_GATHER_SAMPLE_SLOT = 16
const MAX_U = 1 - 1e-6
type Triple = readonly [number, number, number]

// Duff's orthonormal basis is well-conditioned even at the south pole.
export function cosineHemisphereCPU([x, y, z]: Triple, u: number, v: number): Triple {
  const s = z < 0 ? -1 : 1
  const a = -1 / (s + z)
  const b = x * y * a
  const r2 = Math.min(MAX_U, Math.max(0, u))
  const p = Math.sqrt(r2) * Math.cos(2 * Math.PI * v)
  const q = Math.sqrt(r2) * Math.sin(2 * Math.PI * v)
  const h = Math.sqrt(1 - r2)
  return [(1 + s * x * x * a) * p + b * q + x * h, s * b * p + (s + y * y * a) * q + y * h, -s * x * p - y * q + z * h]
}

export function cosineHemisphereTSL(n: TSLNode, u: TSLNode, v: TSLNode): TSLNode {
  const s = T.select(n.z.lessThan(0), float(-1), float(1)).toVar()
  const a = float(-1).div(s.add(n.z)).toVar()
  const b = n.x.mul(n.y).mul(a).toVar()
  const tangent = T.vec3(s.mul(n.x).mul(n.x).mul(a).add(1), s.mul(b), s.mul(n.x).negate())
  const bitangent = T.vec3(b, s.add(n.y.mul(n.y).mul(a)), n.y.negate())
  const r2 = u.clamp(0, MAX_U).toVar()
  const r = r2.sqrt().toVar()
  const phi = v.mul(2 * Math.PI).toVar()
  return tangent.mul(r.mul(phi.cos())).add(bitangent.mul(r.mul(phi.sin()))).add(n.mul(r2.oneMinus().sqrt())).normalize().toVar()
}

export function gatherRaySeedTSL(px: TSLNode, py: TSLNode, k: TSLNode): TSLNode {
  return pcg(px.mul(uint(0x9e3779b1)).bitXor(py.mul(uint(0x85ebca77))).bitXor(k.mul(uint(0xc2b2ae3d))).bitXor(uint(0x27d4eb2f))).toVar()
}
