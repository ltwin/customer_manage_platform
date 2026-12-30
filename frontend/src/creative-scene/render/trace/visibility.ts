import * as tsl from 'three/tsl'
import { photometricUV, readTable } from '../lightModel/photometry.ts'
import { bendNormal, shaderKit, triplanar, uvMapped, uvNormal, uvSurface, type MapKind, type MappingIn, type Sample } from '../../materials/maps.ts'
import type { TSLNode } from '../../materials/patterns.ts'
import { gpuTestHooks } from '../gpu.ts'
import { coneSample, effectiveFalloff, horizonDirection, sinHalfOf, sphereEntry } from '../lightModel/formulas.ts'
import { octagonFactor, ellipseViewFormFactor, rectVectorFormFactor } from '../lightModel/ltc.ts'
import { EXTRA_WORDS } from './cache.ts'
import type { TraceLayer } from './layer.ts'
import { arrayOf } from './maps.ts'
import { ROW as NORMAL_ROW, STEPS } from './normals.ts'
import { HEADER, LIGHT, MAPS_AT, MATERIAL_ROW, type TraceTables } from './tables.ts'
import { traceFirst, traceWithin, type Hit } from './wgsl.ts'

// Minimal visibility & light-sampling ops shared by render/trace/hit.ts and
// render/traced/shadowMask.ts (Epic J2, Q4 design §2.1): binds only BVH storage
// buffers, TraceTables, and (when clip is active) the base-color texture array —
// never LTC tables, DFG_LUT, PMREM, or procedural material Switch presets — so
// per-pixel shadow passes stay well within Metal's 16-texture stage budget.

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const { Break, If, Loop, abs, bitcast, bool, clamp, cos, dot, float, floor, getDistanceAttenuation, length, mat4, max, min, normalize, select, sin, smoothstep, sqrt, uint, vec2, vec3, vec4 } = T

/** How many more times a ray goes on past clip's cut faces or receiver-only planes (C5c1, Q4). */
export const CUT_RETRIES = 4

/** PCG's hash of a uint (Jarzynski and Olano 2020): deterministic random numbers without state (P3). */
export function pcg(v: TSLNode): TSLNode {
  const state = v.mul(uint(747796405)).add(uint(2891336453)).toVar()
  const word = state.shiftRight(state.shiftRight(uint(28)).add(uint(4))).bitXor(state).mul(uint(277803737)).toVar()
  return word.shiftRight(uint(22)).bitXor(word)
}

/** A uniform number in [0, 1) from a hash. */
export const unit = (h: TSLNode) => float(h.shiftRight(uint(8))).div(16777216)

/** An RG normal texel (maps.ts: the arrays keep x and y) as the raster's RGB, z rebuilt. */
export function normalTexel(t: TSLNode): TSLNode {
  const x = t.x.mul(2).sub(1)
  const y = t.y.mul(2).sub(1)
  const z = sqrt(max(float(1).sub(x.mul(x)).sub(y.mul(y)), 0))
  return vec4(t.x, t.y, z.mul(0.5).add(0.5), 1)
}

/** A missing texture's texel: white, flat, an ORM of ones, as the raster's placeholders (images.ts). */
const none: Record<MapKind, () => TSLNode> = {
  color: () => vec4(1, 1, 1, 1),
  normal: () => vec4(0.5, 0.5, 1, 1),
  orm: () => vec4(1, 1, 1, 1),
  emissive: () => vec4(1, 1, 1, 1),
}

/** The unit normal an encoded w stands for (normals.ts decodeNormal). */
export function decodeNormal(w: TSLNode): TSLNode {
  const qv = floor(w.div(NORMAL_ROW))
  const qu = w.sub(qv.mul(NORMAL_ROW))
  const x = qu.div(STEPS).mul(2).sub(1).toVar()
  const y = qv.div(STEPS).mul(2).sub(1).toVar()
  const z = float(1).sub(abs(x)).sub(abs(y)).toVar()
  const t = max(z.negate(), 0)
  return normalize(vec3(x.add(select(x.greaterThanEqual(0), t.negate(), t)), y.add(select(y.greaterThanEqual(0), t.negate(), t)), z))
}

/** What texturesAt needs of a hit: object-space position and normal in metres, differentials, triangle, instance matrices and world normal. */
export type MapsIn = {
  pos: TSLNode
  docNormal: TSLNode
  dpx: TSLNode
  dpy: TSLNode
  idx: TSLNode
  b: TSLNode
  M: TSLNode
  inv: TSLNode
  scale: TSLNode
  normalWorld: TSLNode
  only?: 'color'
}

export type PastCutsOptions = {
  /** Also pass through one-sided back faces (primary reflection rays). */
  backFaces?: boolean
  /** Also pass through instances with mesh.castShadow === false (Q4 traced shadow mask). */
  respectCastShadow?: boolean
}

export type OccludeOptions = {
  /** Skip instances marked castShadow === false in TraceTables row(MAPS_AT + 2).y. */
  respectCastShadow?: boolean
  /**
   * Whether `reach` is a finite segment length (point / spot / area light).
   * When true, `reach <= 1e-4` returns unoccluded without calling BVH traversal
   * (avoiding three-mesh-bvh's `ray.maxDist <= 0.0` infinite-ray semantics).
   * When false (directional / sun), `reach = 0` traces to infinity.
   */
  finite?: boolean | TSLNode
}

export type VisibilityOps = ReturnType<typeof visibilityOps>

/**
 * Builds lean visibility & light-table sampling operations on `(layer, tables)`
 * without touching LTC tables, DFG_LUT, PMREM, or procedural material presets.
 */
export function visibilityOps(layer: TraceLayer, tables: TraceTables) {
  const table = tables.node
  const { transforms, attributes } = layer.stores
  const extras = layer.extrasNode
  const maps = tables.maps
  const cutout = maps ? tables.cutout : 'none'

  const header = (k: number) => table.element(uint(k))

  /** The material row's vec4s, by material index. */
  const rowOf = (mi: TSLNode) => {
    const base = uint(HEADER).add(mi.mul(uint(MATERIAL_ROW))).toVar()
    return (k: number) => table.element(base.add(uint(k)))
  }

  /** One of the arrays at a texture coordinate, with its gradients along the two differentials; a layer of -1 as none. */
  function fetch(which: MapKind, layerIdx: TSLNode, coord: TSLNode, gx: TSLNode, gy: TSLNode): TSLNode {
    const node = maps!.nodes[arrayOf(which)]
    const at = uint(max(layerIdx, 0))
    const texel = node.sample(coord).depth(at).grad(gx, gy).toVar()
    return select(layerIdx.greaterThanEqual(0), which === 'normal' ? normalTexel(texel) : texel, none[which]())
  }

  /**
   * A slot's textures at a hit: base colour with alpha, ORM, emission, and world normal.
   * When `g.only === 'color'` (clip alpha test), only the color texture array is accessed.
   */
  function texturesAt(row: (k: number) => TSLNode, g: MapsIn) {
    const layers = row(MAPS_AT).toVar()
    const tr = row(MAPS_AT + 1).toVar()
    const glowLayer = row(MAPS_AT + 2).x.toVar()
    const m: MappingIn<TSLNode> = { scale: tr.xy.toVar(), cos: cos(tr.z).toVar(), sin: sin(tr.z).toVar(), strength: tr.w.toVar() }
    const has = { color: true, normal: g.only === undefined, orm: g.only === undefined, emissive: g.only === undefined }
    const layerOf = (w: MapKind) => (w === 'color' ? layers.x : w === 'normal' ? layers.y : w === 'orm' ? layers.z : glowLayer)
    const record = (run: (sample: Sample<TSLNode>) => unknown) => {
      const out: Record<MapKind, TSLNode[]> = { color: [], normal: [], orm: [], emissive: [] }
      run((which, coord) => (out[which].push(coord), vec4(0)))
      return out
    }
    const withGradients = (X: Record<MapKind, TSLNode[]>, Y: Record<MapKind, TSLNode[]>): Sample<TSLNode> => {
      const n: Record<MapKind, number> = { color: 0, normal: 0, orm: 0, emissive: 0 }
      return (which, coord) => {
        const k = n[which]++
        return fetch(which, layerOf(which), coord, X[which][k].sub(coord), Y[which][k].sub(coord))
      }
    }
    const color = vec4(1).toVar()
    const orm = vec3(1).toVar()
    const glow = vec3(1).toVar()
    const normal = g.normalWorld.toVar()
    If(layers.w.lessThan(0.5), () => {
      const X = record((sample) => triplanar(shaderKit, g.pos.add(g.dpx), g.docNormal, m, has, sample))
      const Y = record((sample) => triplanar(shaderKit, g.pos.add(g.dpy), g.docNormal, m, has, sample))
      const t = triplanar(shaderKit, g.pos, g.docNormal, m, has, withGradients(X, Y))
      color.assign(t.color)
      orm.assign(t.orm)
      if (t.emissive) glow.assign(t.emissive)
      if (t.bend) normal.assign(bendNormal(shaderKit, g.normalWorld, vec4(t.bend.mul(g.scale), 0).mul(g.inv).xyz))
    }).Else(() => {
      const uvOf = (i: TSLNode) => {
        const at = i.toUint().mul(uint(EXTRA_WORDS))
        return vec2(bitcast(extras.element(at.add(uint(1))), 'float'), bitcast(extras.element(at.add(uint(2))), 'float'))
      }
      const ua = uvOf(g.idx.x).toVar()
      const ub = uvOf(g.idx.y).toVar()
      const uc = uvOf(g.idx.z).toVar()
      const here = ua.mul(g.b.x).add(ub.mul(g.b.y)).add(uc.mul(g.b.z)).toVar()
      const pa = attributes.element(g.idx.x).get('position').xyz
      const e1 = attributes.element(g.idx.y).get('position').xyz.sub(pa).toVar()
      const e2 = attributes.element(g.idx.z).get('position').xyz.sub(pa).toVar()
      const a11 = dot(e1, e1).toVar()
      const a12 = dot(e1, e2).toVar()
      const a22 = dot(e2, e2).toVar()
      const det = max(a11.mul(a22).sub(a12.mul(a12)), 1e-30).toVar()
      const along = (dp: TSLNode) => {
        const d = dp.div(g.scale)
        const r1 = dot(e1, d)
        const r2 = dot(e2, d)
        return ub.sub(ua).mul(a22.mul(r1).sub(a12.mul(r2)).div(det)).add(uc.sub(ua).mul(a11.mul(r2).sub(a12.mul(r1)).div(det)))
      }
      const X = record((sample) => uvSurface(shaderKit, uvMapped(shaderKit, here.add(along(g.dpx)), m), m, has, sample))
      const Y = record((sample) => uvSurface(shaderKit, uvMapped(shaderKit, here.add(along(g.dpy)), m), m, has, sample))
      const u = uvSurface(shaderKit, uvMapped(shaderKit, here, m), m, has, withGradients(X, Y))
      color.assign(u.color)
      orm.assign(u.orm)
      if (u.emissive) glow.assign(u.emissive)
      if (u.normal) {
        const world = (v: TSLNode) => g.M.mul(vec4(v, 0)).xyz
        const mapped = (x: TSLNode) => uvMapped(shaderKit, x, m)
        normal.assign(uvNormal(shaderKit, g.normalWorld, world(e1), world(e2), mapped(ub).sub(mapped(ua)), mapped(uc).sub(mapped(ua)), u.normal))
      }
    })
    return { color, orm, glow, normal }
  }

  /** A hit's object-space normal: the vertices' interpolated, or the face's own where the geometry has none. */
  function objectNormal(hit: Hit, idx: TSLNode, b: TSLNode, M: TSLNode): TSLNode {
    const wA = attributes.element(idx.x).get('position').w.toVar()
    const wB = attributes.element(idx.y).get('position').w.toVar()
    const wC = attributes.element(idx.z).get('position').w.toVar()
    const faceObject = vec4(hit.get('normal'), 0).mul(M).xyz
    const smooth = decodeNormal(wA).mul(b.x).add(decodeNormal(wB).mul(b.y)).add(decodeNormal(wC).mul(b.z))
    return normalize(select(min(wA, min(wB, wC)).lessThan(0), faceObject, smooth))
  }

  /** Whether a hit is on a clip slot's face where its base colour's alpha is below the cutoff, sampled at its finest level. */
  function cutAt(hit: Hit, P: TSLNode): TSLNode {
    const cut = float(0).toVar()
    if (cutout === 'none') return cut
    const slot = transforms.element(hit.get('objectIndex'))
    const row = rowOf(slot.get('_alignment0'))
    const clip = row(0).w.toVar()
    // The missing base-color map samples (1,1,1,1). The row stores
    // cutoff / opacity, so the comparison is identical even at opacity 0.
    if (cutout === 'constant') return select(clip.greaterThan(1), float(1), float(0))
    If(clip.greaterThan(0), () => {
      const M = mat4(slot.get('matrixWorld')).toVar()
      const inv = mat4(slot.get('inverseMatrixWorld')).toVar()
      const scale = vec3(length(M.mul(vec4(1, 0, 0, 0)).xyz), length(M.mul(vec4(0, 1, 0, 0)).xyz), length(M.mul(vec4(0, 0, 1, 0)).xyz)).toVar()
      const idx = hit.get('indices').toVar()
      const b = hit.get('barycoord').toVar()
      const g: MapsIn = { pos: inv.mul(vec4(P, 1)).xyz.mul(scale), docNormal: objectNormal(hit, idx, b, M).div(scale), dpx: vec3(0), dpy: vec3(0), idx, b, M, inv, scale, normalWorld: hit.get('normal'), only: 'color' }
      cut.assign(select(texturesAt(row, g).color.w.lessThan(clip), float(1), float(0)))
    })
    return cut
  }

  /** Whether a hit is a one-sided material's back face (D8): the raster culls it. */
  const backFace = (hit: Hit) => hit.get('side').lessThan(0).and(rowOf(transforms.element(hit.get('objectIndex')).get('_alignment0'))(0).y.lessThan(0.5))

  /** Whether a hit belongs to an instance with mesh.castShadow === false (tables.ts row(MAPS_AT + 2).y). */
  const nonShadowCaster = (hit: Hit) => rowOf(transforms.element(hit.get('objectIndex')).get('_alignment0'))(MAPS_AT + 2).y.lessThan(0.5)

  /**
   * Continues along a ray past clip's cut faces, optionally one-sided back faces (`backFaces`)
   * and non-shadow-casting receiver planes (`respectCastShadow`), up to `CUT_RETRIES` retries.
   * For finite shadow segments (`reach > 0`), terminates cleanly as unoccluded if advancing
   * past a skipped face reaches or crosses the light endpoint.
   */
  function pastCuts(hit: Hit, travelled: TSLNode, origin: TSLNode, dir: TSLNode, reach: TSLNode | null, opts: PastCutsOptions = {}): TSLNode {
    const { backFaces = false, respectCastShadow = false } = opts
    const exhausted = float(0).toVar()
    if (cutout === 'none' && !backFaces && !respectCastShadow) return exhausted
    Loop({ start: uint(0), end: uint(CUT_RETRIES + 1), type: 'uint', condition: '<' }, ({ i }: { i: TSLNode }) => {
      If(hit.get('didHit').not(), () => Break())
      const t = travelled.add(hit.get('dist')).toVar()
      let passed: TSLNode = cutout !== 'none' ? cutAt(hit, origin.add(dir.mul(t))).greaterThan(0.5) : bool(false)
      if (backFaces) passed = passed.or(backFace(hit))
      if (respectCastShadow) passed = passed.or(nonShadowCaster(hit))
      If(passed.not(), () => Break())
      If(i.equal(uint(CUT_RETRIES)), () => {
        exhausted.assign(1)
        if (gpuTestHooks.traceCutsLeak) hit.get('didHit').assign(false)
        Break()
      })
      travelled.assign(t.add(1e-4))
      const from = origin.add(dir.mul(travelled))
      if (reach === null) {
        hit.assign(traceFirst(layer, from, dir))
      } else {
        const remaining = reach.sub(travelled).toVar()
        If(reach.greaterThan(0).and(remaining.lessThanEqual(1e-5)), () => {
          hit.get('didHit').assign(false)
          Break()
        })
        hit.assign(traceWithin(layer, from, dir, select(reach.greaterThan(0), remaining, float(0))))
      }
    })
    return exhausted
  }

  /**
   * Minimal visibility test along `(origin, dir)` up to `reach` (0 = unlimited when `finite` is false).
   * Guards finite empty segments (`reach <= 1e-4`) and degenerate directions (`length(dir) <= 1e-6`)
   * as unoccluded so BVH never receives `maxDist <= 0` for a finite light.
   */
  function occludedWithin(originIn: TSLNode, dirIn: TSLNode, reachIn: TSLNode, opts: OccludeOptions = {}): TSLNode {
    const origin = originIn.toVar()
    const dir = dirIn.toVar()
    const reach = reachIn.toVar()
    const occluded = bool(false).toVar()
    const finiteFlag =
      opts.finite === undefined ? bool(false).toVar() : typeof opts.finite === 'boolean' ? bool(opts.finite).toVar() : opts.finite.toVar()
    const dirLen = length(dir).toVar()
    const valid = dirLen.greaterThan(1e-6).and(finiteFlag.not().or(reach.greaterThan(1e-4)))
    If(valid, () => {
      const maxDist = select(finiteFlag, reach, float(0)).toVar()
      const hit = traceWithin(layer, origin, dir, maxDist).toVar() as Hit
      pastCuts(hit, float(0).toVar(), origin, dir, maxDist, { respectCastShadow: opts.respectCastShadow === true })
      occluded.assign(hit.get('didHit'))
    })
    return occluded
  }

  /**
   * A directional, point, or spot light of TraceTables at dynamic vec4 offset `at`, evaluated at `P`.
   * Shared single source of truth between hit.ts and ShadowMaskNode (Epic J2).
   */
  function tableLight(at: TSLNode, P: TSLNode) {
    const kind = table.element(at).toVar()
    const where = table.element(at.add(uint(1))).toVar()
    const shine = table.element(at.add(uint(2))).toVar()
    const size = table.element(at.add(uint(4))).x.toVar()
    const finite = kind.x.greaterThan(LIGHT.point - 0.5).toVar()
    const l = vec3(0, 1, 0).toVar()
    const toCentre = vec3(0, 1, 0).toVar()
    const color = vec3(0).toVar()
    const reach = float(0).toVar()
    const sinHalf = float(0).toVar()
    const inRange = float(1).toVar()
    If(finite.not(), () => {
      l.assign(where.xyz)
      toCentre.assign(where.xyz)
      color.assign(shine.xyz)
      // Held off 0 and 1 as the raster's sun is (lightModel/nodes.ts).
      sinHalf.assign(select(size.greaterThan(0), clamp(size, 1e-3, 0.9999), float(0)))
    }).Else(() => {
      const toLight = where.xyz.sub(P).toVar()
      const d = length(toLight).toVar()
      l.assign(select(d.greaterThan(1e-6), toLight.div(max(d, float(1e-6))), vec3(0, 1, 0)))
      toCentre.assign(toLight)
      // At the effective distance max(d, r): a factor 1 at r = 0 (formulas.ts effectiveFalloff).
      const attenuation = getDistanceAttenuation({ lightDistance: d, cutoffDistance: kind.z, decayExponent: kind.w } as never)
        .mul(effectiveFalloff(d, size, kind.w))
        .toVar()
      If(kind.x.greaterThan(LIGHT.spot - 0.5), () => {
        const aim = table.element(at.add(uint(3))).xyz
        attenuation.mulAssign(smoothstep(where.w, shine.w, dot(l.negate(), aim)))
      })
      inRange.assign(select(attenuation.greaterThan(1e-6), float(1), float(0)))
      color.assign(shine.xyz.mul(attenuation))
      // Finite reach clamped to >= 0 (never negative); d <= 1 mm yields reach = 0 handled as unoccluded by occludedWithin.
      reach.assign(max(d.sub(1e-3), float(0)))
      sinHalf.assign(select(size.greaterThan(0), sinHalfOf(size, max(d, float(1e-6))), float(0)))
    })
    const sized = size.greaterThan(0).toVar()
    // The diffuse's way: Snyder's bent toward the part above the horizon; passes unit `l` so d = 0 never produces NaN.
    const diffuseWay = (n: TSLNode) => select(sized, horizonDirection({ lightVector: l, sinHalf }, n), l)
    /**
     * A shadow ray's way and reach toward a random point of the light, u1 and u2 uniform in [0, 1):
     * within its cone, stopping 1 mm short of a sphere's surface so a bulb model does not shadow it.
     * For size === 0, returns the exact centre direction independent of (u1, u2).
     */
    const shadowRay = (u1: TSLNode, u2: TSLNode) => {
      const way = select(sized, coneSample(l, sinHalf, u1, u2), l).toVar()
      const sphere = sized.and(finite)
      return {
        way,
        reach: select(sphere, max(sphereEntry(toCentre, size, way).sub(1e-3), float(0)), reach),
        finite,
      }
    }
    return { kind, l, color, sized, sinHalf, toCentre, inRange, finite, diffuseWay, shadowRay }
  }

  /**
   * An area light of TraceTables at dynamic vec4 offset `at`, evaluated at `P`.
   * Shared single source of truth between hit.ts and ShadowMaskNode (Epic J2).
   */
  function areaLight(at: TSLNode, P: TSLNode) {
    const kind = table.element(at).toVar()
    const centre = table.element(at.add(uint(1))).xyz.toVar()
    const color = table.element(at.add(uint(2))).xyz.toVar()
    const halfX = table.element(at.add(uint(3))).xyz.toVar()
    const halfY = table.element(at.add(uint(4))).xyz.toVar()
    If(kind.w.greaterThan(0), () => {
      const uv = photometricUV(P.sub(centre), halfX, halfY)
      color.mulAssign(readTable(table, kind.w.toUint(), uv))
    })
    const octagon = kind.z.greaterThan(1.5).toVar()
    const ellipse = kind.z.equal(1).toVar()
    // Variables here, before the branches: an expression first built inside one is declared there, out of reach of the next.
    const corners = [
      centre.add(halfX).sub(halfY).toVar(),
      centre.sub(halfX).sub(halfY).toVar(),
      centre.sub(halfX).add(halfY).toVar(),
      centre.add(halfX).add(halfY).toVar(),
    ] as const
    const F = vec3(0).toVar()
    If(octagon, () => F.assign(octagonFactor(P, centre, halfX, halfY)))
      .ElseIf(ellipse, () => F.assign(ellipseViewFormFactor(P, centre, halfX, halfY)))
      .Else(() => F.assign(rectVectorFormFactor(P, ...corners)))
    const shadowRay = (u1: TSLNode, u2: TSLNode, from: TSLNode) => {
      // A uniform point of the face: the square [-1, 1]^2, the disc by sqrt(u).
      const r = sqrt(u1)
      const phi = u2.mul(Math.PI * 2)
      const sector = floor(u2.mul(8))
      const base = sector.mul(Math.PI / 4)
      const edge = u2
        .mul(8)
        .sub(sector)
        .mul(2)
        .sub(1)
        .mul(Math.SQRT2 - 1)
      const polygon = vec2(cos(base).sub(sin(base).mul(edge)), sin(base).add(cos(base).mul(edge))).mul(r)
      const s = select(
        octagon,
        polygon,
        select(ellipse, vec2(r.mul(cos(phi)), r.mul(sin(phi))), vec2(u1.mul(2).sub(1), u2.mul(2).sub(1))),
      )
      const toward = centre.add(halfX.mul(s.x)).add(halfY.mul(s.y)).sub(from).toVar()
      const d = length(toward).toVar()
      return {
        way: select(d.greaterThan(1e-6), toward.div(max(d, float(1e-6))), vec3(0, 1, 0)),
        reach: max(d.sub(1e-3), float(0)),
        finite: bool(true),
      }
    }
    return { kind, centre, color, halfX, halfY, ellipse, octagon, corners, F, shadowRay }
  }

  return {
    header,
    rowOf,
    texturesAt,
    objectNormal,
    backFace,
    pastCuts,
    occludedWithin,
    tableLight,
    areaLight,
  }
}
