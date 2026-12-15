import * as tsl from 'three/tsl'
import { Node } from 'three/webgpu'
import type { TSLNode } from '../../materials/patterns.ts'
import { DEPTH_TEXELS, GRID, IRRADIANCE_TEXELS, LEVELS_MAX, PROBE_MAX_DISTANCE_FACTOR, PROBES, spacingOf } from './cascade.ts'
import {
  chebyshevVisibilityTSL,
  decodeLevelIrradianceTSL,
  decodeSampleIrradianceTSL,
  PROBE_BACK_FLOOR,
  PROBE_BIAS_NORMAL_WEIGHT,
  PROBE_BIAS_SCALE,
  PROBE_ENCODING,
  PROBE_GAMMA,
  PROBE_WEIGHT_FLOOR,
} from './encoding.ts'
import { octEncode } from './octahedral.ts'

// The irradiance the probes give a point (S2 design「采样」): in each level
// the eight probes around it, weighed as DDGI weighs them; the levels from
// the coarsest drawn to the finest, each covering what it can (P5), the
// environment's irradiance only where none does. Every texture read names
// its level: the level picked and the early exit branch by pixel (the
// patterns contract: no implicit derivatives in a branch).
//
// Where a probe's data sits (volume.ts allocates, kernels.ts writes):
//   atlases  a tile per probe with a 1-texel border, 64 × 64 tiles a level,
//            the levels one under the other: irradiance 10 × 10 texels a
//            tile (640 × 640 a level), depth moments 18 × 18 (1152 × 1152)
//   state    two RGBA32F texels a probe, 128 × 64 a level: (offset, data age,
//            −1 where it is off), (the world cell it stands for, 0)

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const { If, Loop, clamp, dot, exp2, float, floor, int, ivec2, length, max, min, mix, pow, select, texture, textureLoad, uint, uniform, vec2, vec3, vec4 } = T
const Fn = tsl.Fn as unknown as (fn: (args: TSLNode[]) => TSLNode) => { setLayout(layout: object): Op }

/** Tiles along a side of a level's atlas: 4096 probes, 64 × 64. */
export const TILES = Math.sqrt(PROBES)
export const IRRADIANCE_TILE = IRRADIANCE_TEXELS + 2
export const DEPTH_TILE = DEPTH_TEXELS + 2

/** The GPU side of a probe volume, as its users read it (volume.ts makes it). */
export type ProbeNodes = {
  /** Fixed at volume construction, never a per-pixel uniform or a scene setting. */
  guardPhysicalSky?: boolean
  /** Levels allocated: the levels a lookup goes through. */
  readonly allocated: number
  /** The atlases' height in levels (float): the levels allocated of the volume drawn. */
  readonly rows: TSLNode
  /** The irradiance and depth-moment atlases (sampled, bilinear), and the state (loaded). */
  readonly irradiance: TSLNode
  readonly depth: TSLNode
  readonly state: TSLNode
  /**
   * Each level's origin, the world cell its box's lowest corner is in (xyz),
   * locked when it was last updated: a uniform a level, not a uniform array,
   * which three uploads once a render and a picture's warm-up dispatches
   * frames without one.
   */
  readonly origins: readonly TSLNode[]
  /** Levels drawn now (uint). */
  readonly levels: TSLNode
  /** The cells the coarsest level drawn fades out over at its box's low faces and high (vec3 each: cascade.ts fadeSpans). */
  readonly fadeLo: TSLNode
  readonly fadeHi: TSLNode
  /** Updates a probe's data fades in over (A0, float). */
  readonly fadeIn: TSLNode
  /** k / s_env: from what the probes store to what is drawn (S2 design P4). */
  readonly toExposed: TSLNode
}

type Valued<T> = TSLNode & { value: T }

/**
 * The probes as a pipeline reads them (scene-gi-stalls): the volume drawn
 * bound to them each frame (bind), so the volume a grown one gives way to (S2
 * design「级数」) is drawn by the same shaders, not by a pipeline built again.
 * Every level a lookup could go through; those the volume drawn has not, its
 * levels (at most its allocated) leave out.
 */
export class ProbeView implements ProbeNodes {
  readonly allocated = LEVELS_MAX
  readonly rows: TSLNode
  readonly irradiance: TSLNode
  readonly depth: TSLNode
  readonly state: TSLNode
  readonly origins: readonly TSLNode[]
  readonly levels: TSLNode
  readonly fadeLo: TSLNode
  readonly fadeHi: TSLNode
  readonly fadeIn: TSLNode
  readonly toExposed: TSLNode

  readonly guardPhysicalSky: boolean

  constructor(first: ProbeNodes) {
    this.guardPhysicalSky = first.guardPhysicalSky === true
    const of = (n: TSLNode) => (n as Valued<unknown>).value
    this.rows = uniform(of(first.rows))
    this.irradiance = texture(of(first.irradiance))
    this.depth = texture(of(first.depth))
    this.state = texture(of(first.state))
    this.origins = first.origins.map((o) => uniform((of(o) as { clone(): unknown }).clone()))
    this.levels = uniform(of(first.levels), 'uint')
    this.fadeLo = uniform((of(first.fadeLo) as { clone(): unknown }).clone())
    this.fadeHi = uniform((of(first.fadeHi) as { clone(): unknown }).clone())
    this.fadeIn = uniform(of(first.fadeIn))
    this.toExposed = uniform(of(first.toExposed))
  }

  /** Reads the volume v from now on, as its last step left it. */
  bind(v: ProbeNodes) {
    const to = <T>(n: TSLNode) => n as Valued<T>
    for (const k of ['rows', 'irradiance', 'depth', 'state', 'levels', 'fadeIn', 'toExposed'] as const) to(this[k]).value = to(v[k]).value
    for (const k of ['fadeLo', 'fadeHi'] as const) to<{ copy(o: unknown): void }>(this[k]).value.copy(to(v[k]).value)
    this.origins.forEach((o, l) => to<{ copy(o: unknown): void }>(o).value.copy(to(v.origins[l]).value))
  }
}

/** a mod 16, never negative, for an int or a float of an integral value. */
export const emodGrid = (a: TSLNode) => a.sub(floor(a.div(GRID)).mul(GRID))

/** The slot a world cell (vec3 of integral floats) is stored in: each axis mod 16 (cascade.ts slotOf). */
export const slotNode = (cell: TSLNode) => {
  const m = emodGrid(cell)
  return uint(m.x.add(m.y.mul(GRID)).add(m.z.mul(GRID * GRID)))
}

/** The world cell a slot (uint) stands for in a box whose lowest corner is origin (vec3, integral): cascade.ts cellOf. */
export const cellNode = (slot: TSLNode, origin: TSLNode) => {
  const at = vec3(float(slot.mod(uint(GRID))), float(slot.div(uint(GRID)).mod(uint(GRID))), float(slot.div(uint(GRID * GRID))))
  return origin.add(emodGrid(at.sub(origin)))
}

/** One of a uniform a level (origins), for a level given as a node. */
export const ofLevel = (perLevel: readonly TSLNode[], level: TSLNode) => perLevel.slice(1).reduce((v: TSLNode, u, i) => select(level.equal(uint(i + 1)), u, v), perLevel[0])

/** A level's probe spacing in metres, for a level given as a node (uint or float). */
export const spacingNode = (level: TSLNode) => exp2(float(level)).mul(spacingOf(0))

/** The state's texels of a probe: (x, y) of its first; the second is beside it. */
export const stateTexel = (slot: TSLNode, level: TSLNode) => ivec2(int(slot.mod(uint(TILES)).mul(uint(2))), int(slot.div(uint(TILES)).add(uint(level).mul(uint(TILES)))))

/** A tile's first texel (its border's corner) in an atlas of tiles of side `tile`. */
export const tileCorner = (slot: TSLNode, level: TSLNode, tile: number) => vec2(float(slot.mod(uint(TILES))), float(slot.div(uint(TILES)).add(uint(level).mul(uint(TILES))))).mul(tile)

/** The UV in an atlas of a direction in a probe's tile: its octahedral point, within the tile's interior. */
function atlasUV(n: TSLNode, slot: TSLNode, level: TSLNode, tile: number, interior: number, rows: TSLNode): TSLNode {
  const e = octEncode(n).mul(0.5).add(0.5)
  const at = tileCorner(slot, level, tile).add(1).add(e.mul(interior))
  return at.div(vec2(TILES * tile, rows.mul(TILES * tile)))
}

type Receiver = { point: TSLNode; normal: TSLNode }
type Gap = { normal: TSLNode; distance: TSLNode; strength: TSLNode; across: TSLNode }

// A short diffuse ray supplies a second, known boundary. A cell-sized
// normal bias can jump through that boundary (e.g. a flush ceiling light).
// The receiver is a finite patch, so let its plane influence only near,
// opposing hits. Use the finest pitch even if a coarser level takes over.
function receiverGap(hit: TSLNode, face: TSLNode, receiver: Receiver): Gap {
  const pitch = spacingOf(0)
  const bias = pitch * PROBE_BIAS_SCALE
  const delta = hit.sub(receiver.point).toVar()
  const distance = dot(delta, receiver.normal).max(0).toVar()
  // Full influence inside half a cell, none beyond one cell. Fade out
  // before the gap reaches the usual bias or the faces cease to oppose.
  const near = dot(delta, delta).sub(bias * bias).div(pitch * pitch - bias * bias).clamp(0, 1).oneMinus()
  const narrow = distance.sub(bias * 0.5).div(bias * 0.5).clamp(0, 1).oneMinus()
  const facing = dot(receiver.normal, face).negate().sub(0.9).div(0.08).clamp(0, 1)
  const strength = near.mul(facing).mul(narrow).toVar()
  // A common nonzero factor cancels out if every valid tap is on the
  // other side. Dropping all of them would open a new sky fallback.
  const across = mix(float(1), float(PROBE_WEIGHT_FLOOR), strength).toVar()
  return { normal: receiver.normal, distance, strength, across }
}

/**
 * One level's irradiance at P (normal n, towards the viewer V): the eight
 * probes about it weighed by trilinear, their side of the surface, Chebyshev
 * visibility and whether they are on; where its state names another world
 * cell (moved since, not yet updated: S2 design B3), a probe weighs 0.
 * Returns the irradiance as stored and how far the level covers P: its
 * probes' maturity, faded over the box's outer cell, or over the cells
 * fadeSpans gives when it is the coarsest level drawn.
 *
 * The level k (uint) and the probe are a loop's, not unrolled in JS: the
 * shader holds the eight probes' reads once, not once a probe, a level and a
 * caller (scene-gi-stalls, root cause 2: 64 copies made the reflections'
 * shader 0.6 MB). The spacing, a power of two times spacingOf(0), is exact
 * as a constant was.
 */
function levelAt(v: ProbeNodes, k: TSLNode, P: TSLNode, nGeom: TSLNode, queryDir: TSLNode, V: TSLNode, feedback: boolean, gap?: Gap) {
  const s = spacingNode(k).toVar()
  const origin = ofLevel(v.origins, k).xyz.toVar()
  const nFace = nGeom.toVar()
  const bias = s.mul(PROBE_BIAS_SCALE)
  const offset = gap ? mix(bias, gap.distance.mul(0.5), gap.strength) : bias
  const biased = P.add(nFace.mul(PROBE_BIAS_NORMAL_WEIGHT).add(V.mul(1 - PROBE_BIAS_NORMAL_WEIGHT)).mul(offset)).toVar()
  const local = biased.div(s).sub(origin).toVar()
  const g = local.sub(0.5)
  const base = floor(g).toVar()
  const f = g.sub(base).toVar()
  const outer = v.levels.equal(k.add(uint(1)))
  const faded = min(clamp(local.sub(0.5).div(select(outer, v.fadeLo, vec3(1))), 0, 1), clamp(vec3(GRID).sub(local).sub(0.5).div(select(outer, v.fadeHi, vec3(1))), 0, 1))
  const fade = min(faded.x, min(faded.y, faded.z))
  const farthest = s.mul(PROBE_MAX_DISTANCE_FACTOR).toVar()
  const sum = vec3(0).toVar()
  const weights = float(0).toVar()
  const ageWeight = float(0).toVar()
  // Maturity and coverage describe geometry. Keep their weights independent
  // of colour, even while new cells fade into the viewport.
  const geometry = v.guardPhysicalSky ? float(0).toVar() : weights
  const visible = v.guardPhysicalSky ? vec3(0).toVar() : sum
  const obstruction = v.guardPhysicalSky ? float(0).toVar() : null
  Loop({ start: uint(0), end: uint(8), type: 'uint', condition: '<', name: 'corner' }, ({ corner: c }: { corner: TSLNode }) => {
    const bit = (j: number) => float(c.shiftRight(uint(j)).bitAnd(uint(1)))
    const off = vec3(bit(0), bit(1), bit(2)).toVar()
    const at = base.add(off)
    const inside = at.x.greaterThanEqual(0).and(at.y.greaterThanEqual(0)).and(at.z.greaterThanEqual(0)).and(at.x.lessThan(GRID)).and(at.y.lessThan(GRID)).and(at.z.lessThan(GRID))
    const cell = origin.add(at).toVar()
    const slot = slotNode(cell).toVar()
    const texel = stateTexel(slot, k).toVar()
    const a = textureLoad(v.state, texel, int(0)).toVar()
    const b = textureLoad(v.state, texel.add(ivec2(1, 0)), int(0))
    const valid = inside.and(b.x.equal(cell.x)).and(b.y.equal(cell.y)).and(b.z.equal(cell.z)).and(a.w.greaterThan(0))
    const probe = cell.add(0.5).mul(s).add(a.xyz).toVar()
    // Zero-vector guard 1: probe == P falls back to valid unit nFace and side = 1.
    const toProbeVec = probe.sub(P).toVar()
    const toProbeLen = length(toProbeVec).toVar()
    const toProbeValid = toProbeLen.greaterThan(1e-6).toVar()
    const dirToProbe = select(toProbeValid, toProbeVec.div(max(toProbeLen, 1e-6)), nFace).toVar()
    const tri = mix(vec3(1).sub(f), f, off).toVar()
    const side = select(toProbeValid, dot(dirToProbe, nFace).mul(0.5).add(0.5), float(1)).toVar()
    // Zero-vector guard 2: probe == biased falls back to valid unit nFace (never octEncode(0)).
    const fromProbe = biased.sub(probe).toVar()
    const distLen = length(fromProbe).toVar()
    const fromProbeZero = distLen.lessThanEqual(1e-6).toVar()
    const dirFrom = select(fromProbeZero, nFace, fromProbe.div(max(distLen, 1e-6))).toVar()
    const m = texture(v.depth, atlasUV(dirFrom, slot, k, DEPTH_TILE, DEPTH_TEXELS, v.rows)).level(0).toVar()
    const dNorm = distLen.div(farthest).toVar()
    // Near a concave junction the interior probe's cone also sees the
    // intersecting plane. Allow 10% for that footprint on the depth test.
    const cheb = chebyshevVisibilityTSL(v.guardPhysicalSky ? dNorm.mul(0.90) : dNorm, m, fromProbeZero).toVar()
    const w0 = max(side.mul(side).add(PROBE_BACK_FLOOR).mul(max(pow(cheb, 3), 0)), PROBE_WEIGHT_FLOOR).toVar()
    // Crush the small weights (DDGI): they otherwise leak through thin walls.
    const spatial = tri.x.mul(tri.y).mul(tri.z).toVar()
    const w = select(w0.lessThan(0.2), w0.mul(w0).mul(w0).div(0.04), w0).mul(spatial).mul(select(valid, float(1), float(0))).toVar()
    if (gap) {
      // Test the relocated probe against the primary plane in hit-local coordinates.
      const behind = dot(toProbeVec, gap.normal).add(gap.distance).lessThan(0)
      w.mulAssign(select(behind, gap.across, float(1)))
    }
    const irrTex = texture(v.irradiance, atlasUV(queryDir, slot, k, IRRADIANCE_TILE, IRRADIANCE_TEXELS, v.rows)).level(0).rgb.toVar()
    const sample = decodeSampleIrradianceTSL(irrTex, PROBE_ENCODING, PROBE_GAMMA)
    if (!feedback) {
      const age = min(a.w.div(v.fadeIn), 1)
      // Sum the deficit so a fully mature guarded field has exactly unit coverage.
      ageWeight.addAssign(w.mul(obstruction ? float(1).sub(age) : age))
    }
    if (obstruction) {
      geometry.addAssign(w)
      visible.addAssign(sample.mul(w))
      // Only use the conservative estimate near a depth discontinuity.
      // Leave a quarter-cell transition beyond one cell of clearance.
      const clearance = m.x.sub(dNorm).mul(PROBE_MAX_DISTANCE_FACTOR)
      // Fade the obstruction with the tap at cell boundaries. A tap with
      // zero trilinear weight must never switch the other seven to a new estimate.
      const near = float(1.25).sub(clearance).mul(4).clamp(0, 1)
      const influence = near.mul(spatial)
      obstruction.addAssign(select(valid, influence, float(0)))
      // Bound contrast in sky-relative cube-root units on both sides.
      // The maximum ratio is 16^8. A fully occluded tap (2.5e-17 before
      // interpolation) stays below 1.1e-7 relative to a unit visible tap.
      const key = dot(irrTex, vec3(0.2126, 0.7152, 0.0722)).clamp(1.5 / 16, 1.5).toVar()
      const square = key.mul(key).toVar()
      const fourth = square.mul(square).toVar()
      w.divAssign(fourth.mul(fourth))
    }
    sum.addAssign(sample.mul(w))
    weights.addAssign(w)
  })
  const covered = geometry.greaterThan(0).toVar()
  const safeW = max(geometry, 1e-30).toVar()
  const plain = visible.div(safeW).toVar()
  // In a room dominated by artificial light the sky is the dark side
  // of the wall. Fade back to geometric interpolation in that regime.
  let avg = plain
  if (obstruction) {
    // A corner may have only a fraction of a cell behind the wall.
    // Ramp up to the guarded estimate at 1/32 of the interpolation mass.
    const occlusion = min(1, obstruction.mul(32))
    const blocked = gap ? max(occlusion, gap.strength) : occlusion
    // Encoded levels 2..3 represent 8..27 times unit sky irradiance.
    const sky = float(3).sub(dot(plain, vec3(0.2126, 0.7152, 0.0722))).clamp(0, 1)
    avg = mix(plain, sum.div(max(weights, 1e-30)), blocked.mul(sky))
  }
  const ratio = ageWeight.div(safeW)
  const maturity = obstruction ? float(1).sub(ratio).clamp(0, 1) : ratio
  const decoded = decodeLevelIrradianceTSL(avg, PROBE_ENCODING, PROBE_GAMMA)
  return {
    stored: select(covered, decoded, vec3(0)),
    // Maturity fades the displayed result, not the feedback that builds
    // its history. Treating a young valid tap as sky feeds unoccluded
    // daylight back into closed rooms. Preserve geometric cascade fade.
    coverage: select(covered, feedback ? fade : fade.mul(maturity), float(0)),
  }
}

/**
 * What is left uncovered below which the coarser levels are not sampled: their
 * share of the result is at most this (a level's irradiance against its
 * finer ones', about alike), under half a level of an 8-bit picture.
 */
const UNCOVERED = 1 / 1024

/**
 * A volume's lookup called in a shader: the shader function its builder made
 * of it. three keeps the code of a function with a layout per function and
 * backend, the names of the uniforms and textures it reads with it, which are
 * another shader's names in the next shader built; a function a builder, made
 * when it first calls one, keeps them its own.
 */
class LookupCall extends Node {
  private readonly lookupOf: (builder: object) => Op
  private readonly args: TSLNode[]

  constructor(lookupOf: (builder: object) => Op, args: TSLNode[]) {
    super('vec4')
    this.lookupOf = lookupOf
    this.args = args
  }

  setup(builder: object): TSLNode {
    return this.lookupOf(builder)(...this.args)
  }
}

/** Each volume's lookups, a shader function each builder: every caller in a shader calls it (the reflections twice a hit). */
const feedbackLookups = new WeakMap<ProbeNodes, (builder: object) => Op>()
const lookups = new WeakMap<ProbeNodes, (builder: object) => Op>()
const gatherLookups = new WeakMap<ProbeNodes, (builder: object) => Op>()

/**
 * The probes' irradiance at P, exposed and premultiplied by how far they
 * cover it, and that coverage (S2 design P5): each level laid over the
 * coarser by its own coverage, so what is drawn there is pre + fallback ×
 * (1 − coverage). Gathered from the finest to the coarsest, front to back
 * (pre += rest · c · E, rest ×= 1 − c), as the same sum: once the finer
 * ones cover P but UNCOVERED, the coarser are not sampled, nor is a level
 * whose box does not hold P.
 *
 * A shader function (WGSL), the levels a loop: P, n and V are its
 * parameters, assigned in every level's branch.
 */
export function probeIrradiance(v: ProbeNodes, at: TSLNode, geomNormal: TSLNode, queryDir: TSLNode, toward: TSLNode, usage: 'surface' | 'feedback' | Receiver = 'surface'): { pre: TSLNode; coverage: TSLNode } {
  const feedback = usage === 'feedback' && v.guardPhysicalSky === true
  const bounded = v.guardPhysicalSky === true && typeof usage === 'object'
  const cache = bounded ? gatherLookups : feedback ? feedbackLookups : lookups
  let lookupOf = cache.get(v)
  if (!lookupOf) {
    const made = new WeakMap<object, Op>()
    const make = () =>
      Fn(([P, nGeom, qDir, V, point, normal]) => {
        const gap = bounded ? receiverGap(P, nGeom, { point, normal }) : undefined
        const pre = vec3(0).toVar()
        const rest = float(1).toVar()
        Loop({ start: uint(0), end: uint(Math.min(v.allocated, LEVELS_MAX)), type: 'uint', condition: '<', name: 'level' }, ({ level: k }: { level: TSLNode }) => {
          const local = P.div(spacingNode(k)).sub(ofLevel(v.origins, k).xyz)
          const held = local.x.greaterThanEqual(0).and(local.y.greaterThanEqual(0)).and(local.z.greaterThanEqual(0)).and(local.x.lessThan(GRID)).and(local.y.lessThan(GRID)).and(local.z.lessThan(GRID))
          If(v.levels.greaterThan(k).and(held).and(rest.greaterThan(UNCOVERED)), () => {
            const l = levelAt(v, k, P, nGeom, qDir, V, feedback, gap)
            const c = l.coverage.toVar()
            pre.addAssign(l.stored.mul(v.toExposed).mul(c.mul(rest)))
            rest.mulAssign(float(1).sub(c))
          })
        })
        return vec4(pre, float(1).sub(rest))
      }).setLayout({
        name: bounded ? 'gatherProbeIrradiance' : 'probeIrradiance',
        type: 'vec4',
        inputs: [
          { name: 'at', type: 'vec3' },
          { name: 'geomNormal', type: 'vec3' },
          { name: 'queryDir', type: 'vec3' },
          { name: 'toward', type: 'vec3' },
          ...(bounded ? [{ name: 'receiverPoint', type: 'vec3' }, { name: 'receiverNormal', type: 'vec3' }] : []),
        ],
      })
    lookupOf = (builder) => {
      let fn = made.get(builder)
      if (!fn) made.set(builder, (fn = make()))
      return fn
    }
    cache.set(v, lookupOf)
  }
  const args = [at, geomNormal, queryDir, toward]
  if (bounded) args.push(usage.point, usage.normal)
  const r = (tsl.nodeObject(new LookupCall(lookupOf, args) as never) as unknown as TSLNode).toVar()
  return { pre: r.xyz, coverage: r.w }
}
