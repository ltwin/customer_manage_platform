import '../../src/creative-scene/render/trace/computePatches.ts'
import type { Light, Scene, Texture } from 'three'
import * as tsl from 'three/tsl'
import { materialEntry } from '../../src/creative-scene/materials/catalog.ts'
import { bendNormal, shaderKit, triplanar, uvMapped, uvNormal, uvSurface, type MapKind, type MappingIn, type Sample } from '../../src/creative-scene/materials/maps.ts'
import { patternFns, type PatternInput, type PatternOut, type TSLNode } from '../../src/creative-scene/materials/patterns.ts'
import { preExposure } from '../../src/creative-scene/world/exposure.ts'
import { coneSample, effectiveFalloff, horizonDirection, sinHalfOf, sphereEntry } from '../../src/creative-scene/render/lightModel/formulas.ts'
import { clippedFormFactor, ellipseViewFormFactor, rectVectorFormFactor } from '../../src/creative-scene/render/lightModel/ltc.ts'
import { EXTRA_WORDS } from '../../src/creative-scene/render/trace/cache.ts'
import { collectLights } from '../../src/creative-scene/render/trace/collect.ts'
import { CUT_RETRIES, DFG_LUT_DATA, MISS, pcg, unit } from '../../src/creative-scene/render/trace/hit.ts'
import type { TraceLayer } from '../../src/creative-scene/render/trace/layer.ts'
import { arrayOf } from '../../src/creative-scene/render/trace/maps.ts'
import { ROW as NORMAL_ROW, STEPS } from '../../src/creative-scene/render/trace/normals.ts'
import { HEADER, LIGHT, LIGHT_ROW, MAPS_AT, MATERIAL_ROW, presets, type TraceTables } from '../../src/creative-scene/render/trace/tables.ts'
import { traceFirst, traceWithin, type Hit } from '../../src/creative-scene/render/trace/wgsl.ts'
import { ClampToEdgeWrapping, DataTexture, HalfFloatType, LinearFilter, RGFormat } from 'three'

// Q3 Spike Prototype of the two minimal interfaces proposed for render/trace/hit.ts:
//   1. `occludedWithin(origin, dir, reach)` + `shadowRayAt(tableIndex, P, nGeom, lifted, u1, u2)`
//      — reuses CUT_RETRIES clip-cutoff retries and single-source emitter sampling (J2).
//   2. `gatherOne(origin, dir, seed, opts)`
//      — configurable first-bounce diffuse gather (original/proxy layer, maxDistance with
//        distinct sky-miss vs distance-cutoff probe lookup, backface handling, envMip,
//        diffuse-only directAt + probe multi-bounce, NO GGX/LTC bloat).
// Lives solely in spike/traced-lighting/ (zero edits to frontend/src/).

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const {
  Break,
  If,
  Loop,
  Switch,
  abs,
  bitcast,
  clamp,
  cos,
  cross,
  dot,
  float,
  floor,
  getDistanceAttenuation,
  isolate,
  length,
  luminance,
  mat3,
  mat4,
  max,
  min,
  mix,
  normalize,
  pmremTexture,
  select,
  sin,
  smoothstep,
  sqrt,
  sRGBTransferEOTF,
  texture,
  uint,
  vec2,
  vec3,
  vec4,
} = T

let dfgTex: DataTexture | null = null
function dfgLutAt(roughness: TSLNode, dotNV: TSLNode): TSLNode {
  if (!dfgTex) {
    dfgTex = new DataTexture(DFG_LUT_DATA, 16, 16, RGFormat, HalfFloatType)
    dfgTex.name = 'Spike_DFG_LUT'
    dfgTex.minFilter = LinearFilter
    dfgTex.magFilter = LinearFilter
    dfgTex.wrapS = ClampToEdgeWrapping
    dfgTex.wrapT = ClampToEdgeWrapping
    dfgTex.generateMipmaps = false
    dfgTex.needsUpdate = true
  }
  return texture(dfgTex as unknown as TSLNode, vec2(roughness, dotNV)).level(0).rg
}

function normalTexel(t: TSLNode): TSLNode {
  const x = t.x.mul(2).sub(1)
  const y = t.y.mul(2).sub(1)
  const z = sqrt(max(float(1).sub(x.mul(x)).sub(y.mul(y)), 0))
  return vec4(t.x, t.y, z.mul(0.5).add(0.5), 1)
}

const none: Record<MapKind, () => TSLNode> = {
  color: () => vec4(1, 1, 1, 1),
  normal: () => vec4(0.5, 0.5, 1, 1),
  orm: () => vec4(1, 1, 1, 1),
  emissive: () => vec4(1, 1, 1, 1),
}

function decodeNormal(w: TSLNode): TSLNode {
  const qv = floor(w.div(NORMAL_ROW))
  const qu = w.sub(qv.mul(NORMAL_ROW))
  const x = qu.div(STEPS).mul(2).sub(1).toVar()
  const y = qv.div(STEPS).mul(2).sub(1).toVar()
  const z = float(1).sub(abs(x)).sub(abs(y)).toVar()
  const t = max(z.negate(), 0)
  return normalize(vec3(x.add(select(x.greaterThanEqual(0), t.negate(), t)), y.add(select(y.greaterThanEqual(0), t.negate(), t)), z))
}

function vertexColor(c: TSLNode): TSLNode {
  const channel = (k: number) => float(c.shiftRight(uint(8 * k)).bitAnd(uint(255))).div(255)
  return sRGBTransferEOTF(vec3(channel(0), channel(1), channel(2)))
}

function atHit(fn: (i: PatternInput) => PatternOut, base: Omit<PatternInput, 'width'>, dpx: TSLNode, dpy: TSLNode): PatternOut {
  const record = (list: TSLNode[]) => (x: TSLNode) => (list.push(x), float(0))
  const X: TSLNode[] = []
  const Y: TSLNode[] = []
  fn({ ...base, pos: base.pos.add(dpx), width: record(X) })
  fn({ ...base, pos: base.pos.add(dpy), width: record(Y) })
  let k = 0
  return fn({
    ...base,
    width: (x) => {
      const i = k++
      return abs(X[i].sub(x)).add(abs(Y[i].sub(x)))
    },
  })
}

export type ShadowLightSlot = {
  light: Light
  tableIndex: number
  maskSlot: number // 0..7
  texIndex: 0 | 1
  channel: 0 | 1 | 2 | 3
}

/**
 * Deterministic mapping from each visible shadow-casting Three Light in `collectLights(scene)`
 * to its TraceTables light index and its shadow mask slot (0..7 => up to two RGBA textures).
 */
export function buildShadowLightMapping(scene: Scene): {
  slots: ShadowLightSlot[]
  byLight: Map<Light, ShadowLightSlot>
  maskCount: 0 | 1 | 2
} {
  const { lights } = collectLights(scene)
  const slots: ShadowLightSlot[] = []
  const byLight = new Map<Light, ShadowLightSlot>()
  lights.forEach((light, tableIndex) => {
    if (!light.castShadow) return
    if (slots.length >= 8) return
    const maskSlot = slots.length
    const entry: ShadowLightSlot = {
      light,
      tableIndex,
      maskSlot,
      texIndex: (maskSlot < 4 ? 0 : 1) as 0 | 1,
      channel: (maskSlot % 4) as 0 | 1 | 2 | 3,
    }
    slots.push(entry)
    byLight.set(light, entry)
  })
  const maskCount = (slots.length === 0 ? 0 : slots.length <= 4 ? 1 : 2) as 0 | 1 | 2
  return { slots, byLight, maskCount }
}

/** Cosine-weighted hemisphere direction around `n` from a uint hash (Duff et al. 2017 orthonormal basis). */
export function cosineHemisphere(nIn: TSLNode, hIn: TSLNode): TSLNode {
  const n = nIn.toVar()
  const h = hIn.toVar()
  const u1 = unit(pcg(h.bitXor(uint(0x68e31da4)))).toVar()
  const u2 = unit(pcg(h.bitXor(uint(0xb5297a4d)))).toVar()
  const sz = select(n.z.lessThan(0), float(-1), float(1))
  const a = float(-1).div(sz.add(n.z))
  const t = vec3(float(1).add(sz.mul(n.x).mul(n.x).mul(a)), sz.mul(n.x).mul(n.y).mul(a), sz.mul(n.x).negate())
  const b = cross(n, t)
  const r = sqrt(u1)
  const phi = u2.mul(2 * Math.PI)
  return normalize(t.mul(r.mul(cos(phi))).add(b.mul(r.mul(sin(phi)))).add(n.mul(sqrt(max(float(1).sub(u1), float(0))))))
}

/** Two deterministic uniform numbers for (seed, salt). */
export function randPair(seed: TSLNode, salt: TSLNode): readonly [TSLNode, TSLNode] {
  const h = pcg(seed.add(salt.mul(uint(0x85ebca6b))).add(uint(0x27d4eb2f))).toVar()
  return [unit(h), unit(pcg(h))] as const
}

export type GatherOptions = {
  /** Max trace distance in metres; 0 = unlimited full-scene BVH trace. */
  maxDistance: number
  /** Environment PMREM mip/roughness level on true sky miss (e.g. 0, 0.5, 1.0). */
  envMip: number
  /** Probe indirect irradiance lookup at a hit point (for bounces >= 2) or at truncated cutoff point. */
  indirect: (P: TSLNode, nGeom: TSLNode, n: TSLNode, V: TSLNode) => TSLNode
  /** Fallback probe irradiance on distance cutoff (`maxDistance > 0` miss). */
  cutoffFallback?: (P: TSLNode, nGeom: TSLNode, n: TSLNode, V: TSLNode) => TSLNode
  /** Ambient fill multiplier. */
  fill: TSLNode
  /** Ray cone spread (rad/m); default sqrt(2*pi/64) for hemisphere gather. */
  coneSpread?: number
  /** Skip expensive procedural patterns & textures (for fast A/B profiling)? Default false (full shading). */
  fastAlbedoOnly?: boolean
  /**
   * Bounce-2 probe lookup bias view vector mode:
   * - `'rayBack'` (legacy): pass `V = -dir` (can overshoot short corner rays through thin walls!).
   * - `'hitNormal'` (default safe): pass `V = nGeom` (biases strictly inward along hit face normal, zero corner punch-through).
   */
  bounce2ViewMode?: 'rayBack' | 'hitNormal'
}

export type TracedOps = {
  /** Minimal finite-distance visibility test with clip-alpha CUT_RETRIES (0 reach = unlimited). */
  occludedWithin(origin: TSLNode, dir: TSLNode, reach: TSLNode): TSLNode
  /**
   * Samples one shadow ray toward light `tableIndex` from surface `(P, nGeom, lifted)` using `(u1, u2)` in [0, 1).
   * Returns visibility `1` (lit) or `0` (occluded/back-facing/out-of-range).
   */
  traceLightVisibility(tableIndex: number, P: TSLNode, nGeom: TSLNode, lifted: TSLNode, u1: TSLNode, u2: TSLNode): TSLNode
  /**
   * Configurable first-bounce diffuse gather ray: returns `{ L, t, hitKind }`.
   * hitKind: 0 = true sky miss, 1 = surface hit, 2 = distance cutoff (probe fallback), -1 = FrontSide backface.
   */
  gatherOne(origin: TSLNode, dir: TSLNode, originGeomN: TSLNode, originShadN: TSLNode, originV: TSLNode, seed: TSLNode, opts: GatherOptions): { L: TSLNode; t: TSLNode; hitKind: TSLNode }
  /** Updates scene environment texture reference if changed. */
  update(): void
}

const GATHER_SPREAD = Math.sqrt((2 * Math.PI) / 16)

export function createTracedOps(layer: TraceLayer, tables: TraceTables, scene: Scene): TracedOps {
  const table = tables.node
  const { transforms, attributes } = layer.stores
  const extras = layer.extrasNode
  const maps = tables.maps
  const header = (k: number) => table.element(uint(k))

  let shown: Texture | null = scene.environment
  const environment: TSLNode | null = shown ? pmremTexture(shown) : null
  const environmentAt = (dir: TSLNode, level: TSLNode) => {
    if (!environment) return vec3(0)
    const turn = mat3(header(3).xyz, header(4).xyz, header(5).xyz)
    return isolate(environment.context({ getUV: () => turn.mul(dir), getTextureLevel: () => level }).mul(header(2).x))
  }

  const rowOf = (mi: TSLNode) => {
    const base = uint(HEADER).add(mi.mul(uint(MATERIAL_ROW))).toVar()
    return (k: number) => table.element(base.add(uint(k)))
  }

  function fetch(which: MapKind, layerIdx: TSLNode, coord: TSLNode, gx: TSLNode, gy: TSLNode): TSLNode {
    const node = maps!.nodes[arrayOf(which)]
    const at = uint(max(layerIdx, 0))
    const texel = node.sample(coord).depth(at).grad(gx, gy).toVar()
    return select(layerIdx.greaterThanEqual(0), which === 'normal' ? normalTexel(texel) : texel, none[which]())
  }

  type MapsIn = { pos: TSLNode; docNormal: TSLNode; dpx: TSLNode; dpy: TSLNode; idx: TSLNode; b: TSLNode; M: TSLNode; inv: TSLNode; scale: TSLNode; normalWorld: TSLNode; only?: 'color' }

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

  function objectNormal(hit: Hit, idx: TSLNode, b: TSLNode, M: TSLNode): TSLNode {
    const wA = attributes.element(idx.x).get('position').w.toVar()
    const wB = attributes.element(idx.y).get('position').w.toVar()
    const wC = attributes.element(idx.z).get('position').w.toVar()
    const faceObject = vec4(hit.get('normal'), 0).mul(M).xyz
    const smooth = decodeNormal(wA).mul(b.x).add(decodeNormal(wB).mul(b.y)).add(decodeNormal(wC).mul(b.z))
    return normalize(select(min(wA, min(wB, wC)).lessThan(0), faceObject, smooth))
  }

  function cutAt(hit: Hit, P: TSLNode): TSLNode {
    const cut = float(0).toVar()
    if (!maps) return cut
    const slot = transforms.element(hit.get('objectIndex'))
    const row = rowOf(slot.get('_alignment0'))
    const clip = row(0).w.toVar()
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

  const backFace = (hit: Hit) => hit.get('side').lessThan(0).and(rowOf(transforms.element(hit.get('objectIndex')).get('_alignment0'))(0).y.lessThan(0.5))

  function pastCuts(hit: Hit, travelled: TSLNode, origin: TSLNode, dir: TSLNode, reach: TSLNode | null): void {
    if (!maps) return
    Loop({ start: uint(0), end: uint(CUT_RETRIES + 1), type: 'uint', condition: '<' }, ({ i }: { i: TSLNode }) => {
      If(hit.get('didHit').not(), () => Break())
      const t = travelled.add(hit.get('dist')).toVar()
      const passed = cutAt(hit, origin.add(dir.mul(t))).greaterThan(0.5)
      If(passed.not(), () => Break())
      If(i.equal(uint(CUT_RETRIES)), () => Break())
      travelled.assign(t.add(1e-4))
      const from = origin.add(dir.mul(travelled))
      if (reach === null) hit.assign(traceFirst(layer, from, dir))
      else hit.assign(traceWithin(layer, from, dir, select(reach.greaterThan(0), max(reach.sub(travelled), 1e-5), float(0))))
    })
  }

  function occludedWithin(originIn: TSLNode, dirIn: TSLNode, reachIn: TSLNode): TSLNode {
    const origin = originIn.toVar()
    const dir = dirIn.toVar()
    const reach = reachIn.toVar()
    const hit = traceWithin(layer, origin, dir, reach).toVar() as Hit
    pastCuts(hit, float(0).toVar(), origin, dir, reach)
    return hit.get('didHit')
  }

  function tableLight(at: TSLNode, P: TSLNode) {
    const kind = table.element(at).toVar()
    const where = table.element(at.add(uint(1))).toVar()
    const shine = table.element(at.add(uint(2))).toVar()
    const size = table.element(at.add(uint(4))).x.toVar()
    const l = vec3(0).toVar()
    const toCentre = vec3(0).toVar()
    const color = vec3(0).toVar()
    const reach = float(0).toVar()
    const sinHalf = float(0).toVar()
    const inRange = float(1).toVar()
    If(kind.x.lessThan(LIGHT.point - 0.5), () => {
      l.assign(where.xyz)
      toCentre.assign(where.xyz)
      color.assign(shine.xyz)
      sinHalf.assign(select(size.greaterThan(0), clamp(size, 1e-3, 0.9999), float(0)))
    }).Else(() => {
      const toLight = where.xyz.sub(P).toVar()
      const d = length(toLight).toVar()
      l.assign(toLight.div(max(d, float(1e-6))))
      toCentre.assign(toLight)
      const attenuation = getDistanceAttenuation({ lightDistance: d, cutoffDistance: kind.z, decayExponent: kind.w } as never).mul(effectiveFalloff(d, size, kind.w)).toVar()
      If(kind.x.greaterThan(LIGHT.spot - 0.5), () => {
        const aim = table.element(at.add(uint(3))).xyz
        attenuation.mulAssign(smoothstep(where.w, shine.w, dot(l.negate(), aim)))
      })
      inRange.assign(select(attenuation.greaterThan(1e-6), float(1), float(0)))
      color.assign(shine.xyz.mul(attenuation))
      reach.assign(max(d.sub(1e-3), float(1e-4)))
      sinHalf.assign(select(size.greaterThan(0), sinHalfOf(size, d), float(0)))
    })
    const sized = size.greaterThan(0).toVar()
    const diffuseWay = (n: TSLNode) => select(sized, horizonDirection({ lightVector: toCentre, sinHalf }, n), l)
    const shadowRay = (u1: TSLNode, u2: TSLNode) => {
      const way = select(sized, coneSample(l, sinHalf, u1, u2), l).toVar()
      const sphere = sized.and(kind.x.greaterThan(LIGHT.point - 0.5))
      return { way, reach: select(sphere, max(sphereEntry(toCentre, size, way).sub(1e-3), 1e-4), reach) }
    }
    return { kind, l, color, sized, sinHalf, toCentre, inRange, diffuseWay, shadowRay }
  }

  function areaLight(at: TSLNode, P: TSLNode) {
    const kind = table.element(at).toVar()
    const centre = table.element(at.add(uint(1))).xyz.toVar()
    const color = table.element(at.add(uint(2))).xyz.toVar()
    const halfX = table.element(at.add(uint(3))).xyz.toVar()
    const halfY = table.element(at.add(uint(4))).xyz.toVar()
    const ellipse = kind.z.greaterThan(0.5).toVar()
    const corners = [centre.add(halfX).sub(halfY).toVar(), centre.sub(halfX).sub(halfY).toVar(), centre.sub(halfX).add(halfY).toVar(), centre.add(halfX).add(halfY).toVar()] as const
    const F = vec3(0).toVar()
    If(ellipse, () => F.assign(ellipseViewFormFactor(P, centre, halfX, halfY))).Else(() => F.assign(rectVectorFormFactor(P, ...corners)))
    const shadowRay = (u1: TSLNode, u2: TSLNode, from: TSLNode) => {
      const r = sqrt(u1)
      const phi = u2.mul(Math.PI * 2)
      const s = select(ellipse, vec2(r.mul(cos(phi)), r.mul(sin(phi))), vec2(u1.mul(2).sub(1), u2.mul(2).sub(1)))
      const toward = centre.add(halfX.mul(s.x)).add(halfY.mul(s.y)).sub(from).toVar()
      const d = length(toward).toVar()
      return { way: toward.div(max(d, float(1e-6))), reach: max(d.sub(1e-3), 1e-4) }
    }
    return { kind, centre, color, halfX, halfY, ellipse, corners, F, shadowRay }
  }

  /**
   * Evaluates one shadow sample (0 or 1) for table light `tableIndex` at receiver `(P, nGeom, lifted)`.
   * Back-facing emitters or out-of-range/cone pixels skip BVH traversal cleanly and return 0.
   */
  function traceLightVisibility(tableIndex: number, PIn: TSLNode, nGeomIn: TSLNode, liftedIn: TSLNode, u1In: TSLNode, u2In: TSLNode): TSLNode {
    const P = PIn.toVar()
    const nGeom = nGeomIn.toVar()
    const lifted = liftedIn.toVar()
    const u1 = u1In.toVar()
    const u2 = u2In.toVar()
    const vis = float(0).toVar()
    const first = header(0).y.toUint().toVar()
    const at = first.add(uint(tableIndex * LIGHT_ROW)).toVar()
    If(table.element(at).x.greaterThan(LIGHT.spot + 0.5), () => {
      const a = areaLight(at, P)
      // Area light emits toward -(halfX x halfY); only trace when receiver is on lit side of emitter
      // and at least part of the emitter lies above the receiver's geometric horizon.
      const E = clippedFormFactor(a.F, nGeom).toVar()
      If(E.greaterThan(0), () => {
        const ray = a.shadowRay(u1, u2, lifted)
        // Sampled point on the emitter must also lie in front of the receiver's geometric plane.
        If(dot(nGeom, ray.way).greaterThan(0), () => {
          If(occludedWithin(lifted, ray.way, ray.reach).not(), () => vis.assign(1))
        })
      })
    }).Else(() => {
      const tl = tableLight(at, P)
      const wl = tl.diffuseWay(nGeom).toVar()
      If(tl.inRange.greaterThan(0.5).and(dot(nGeom, wl).greaterThan(0)), () => {
        const ray = tl.shadowRay(u1, u2)
        If(dot(nGeom, ray.way).greaterThan(0), () => {
          If(occludedWithin(lifted, ray.way, ray.reach).not(), () => vis.assign(1))
        })
      })
    })
    return vis
  }

  function surfaceAt(row: (k: number) => TSLNode, posIn: TSLNode, normalIn: TSLNode, footprintIn: TSLNode, dpxIn: TSLNode, dpyIn: TSLNode) {
    const pos = posIn.toVar()
    const normal = normalIn.toVar()
    const footprint = footprintIn.toVar()
    const dpx = dpxIn.toVar()
    const dpy = dpyIn.toVar()
    const albedo = vec3(0).toVar()
    const rough = float(0).toVar()
    const metal = float(0).toVar()
    const emission = vec3(0).toVar()
    const sw = Switch(row(0).x.toUint())
    presets.forEach((id, k) => {
      sw.Case(uint(2 + k), () => {
        const pm = Object.fromEntries(Object.entries(materialEntry(id)?.params ?? {}).map(([name, spec], j) => [name, spec.type === 'color' ? row(1 + j).xyz : row(1 + j).x]))
        const o = atHit(patternFns[id], { pos, normal, footprint, pm }, dpx, dpy)
        albedo.assign(o.albedo)
        rough.assign(o.rough)
        metal.assign(o.metal)
        emission.assign(o.emission)
      })
    })
    sw.Default(() => {
      albedo.assign(row(1).xyz)
      rough.assign(row(2).x)
      metal.assign(row(3).x)
      emission.assign(row(4).xyz.mul(row(5).x))
    })
    return { albedo, rough, metal, emission: emission.mul(preExposure).toVar(), ao: float(1).toVar() }
  }

  function directAt(P: TSLNode, n: TSLNode, liftedIn: TSLNode, seedIn: TSLNode): TSLNode {
    const lifted = liftedIn.toVar()
    const seed = seedIn.toVar()
    const e = vec3(0).toVar()
    const total = float(0).toVar()
    const picked = vec3(0).toVar()
    const towards = vec3(0).toVar()
    const reach = float(0).toVar()
    const first = header(0).y.toUint().toVar()
    Loop({ start: uint(0), end: header(0).x.toUint(), type: 'uint', condition: '<' }, ({ i }: { i: TSLNode }) => {
      const at = first.add(i.mul(uint(LIGHT_ROW))).toVar()
      const consider = (kind: TSLNode, irradiance: TSLNode, shadowRay: (u1: TSLNode, u2: TSLNode) => { way: TSLNode; reach: TSLNode }) => {
        If(kind.y.lessThan(0.5), () => {
          e.addAssign(irradiance)
        }).Else(() => {
          const w = luminance(irradiance).toVar()
          If(w.greaterThan(0), () => {
            total.addAssign(w)
            If(unit(pcg(seed.add(i.mul(uint(0x9e3779b9))))).mul(total).lessThan(w), () => {
              const [u1, u2] = randPair(seed, i)
              const ray = shadowRay(u1, u2)
              picked.assign(irradiance)
              towards.assign(ray.way)
              reach.assign(ray.reach)
            })
          })
        })
      }
      If(table.element(at).x.greaterThan(LIGHT.spot + 0.5), () => {
        const a = areaLight(at, P)
        consider(a.kind, a.color.mul(clippedFormFactor(a.F, n).mul(Math.PI)).toVar(), (u1, u2) => a.shadowRay(u1, u2, lifted))
      }).Else(() => {
        const { kind, color, diffuseWay, shadowRay } = tableLight(at, P)
        consider(kind, color.mul(clamp(dot(n, diffuseWay(n)), 0, 1)).toVar(), shadowRay)
      })
    })
    If(total.greaterThan(0), () => {
      If(occludedWithin(lifted, towards, reach).not(), () => {
        e.addAssign(picked.mul(total.div(max(luminance(picked), 1e-30))))
      })
    })
    return e
  }

  function gatherOne(
    originIn: TSLNode,
    dirIn: TSLNode,
    originGeomNIn: TSLNode,
    originShadNIn: TSLNode,
    originVIn: TSLNode,
    seedIn: TSLNode,
    opts: GatherOptions,
  ): { L: TSLNode; t: TSLNode; hitKind: TSLNode } {
    const origin = originIn.toVar()
    const dir = dirIn.toVar()
    const originGeomN = originGeomNIn.toVar()
    const originShadN = originShadNIn.toVar()
    const originV = originVIn.toVar()
    const seed = seedIn.toVar()
    const spread = opts.coneSpread ?? GATHER_SPREAD
    const L = vec3(0).toVar()
    const tOut = float(opts.maxDistance > 0 ? opts.maxDistance : MISS).toVar()
    const hitKind = float(0).toVar()

    const maxD = opts.maxDistance > 0 ? float(opts.maxDistance) : null
    const hit = (maxD ? traceWithin(layer, origin, dir, maxD) : traceFirst(layer, origin, dir)).toVar() as Hit
    const travelled = float(0).toVar()
    pastCuts(hit, travelled, origin, dir, maxD)

    If(hit.get('didHit'), () => {
      const t = travelled.add(hit.get('dist')).toVar()
      tOut.assign(t)
      If(backFace(hit), () => {
        L.assign(vec3(0))
        hitKind.assign(-1)
      }).Else(() => {
        hitKind.assign(1)
        const slot = transforms.element(hit.get('objectIndex'))
        const M = mat4(slot.get('matrixWorld')).toVar()
        const inv = mat4(slot.get('inverseMatrixWorld')).toVar()
        const mi = slot.get('_alignment0').toVar()
        const row = rowOf(mi)
        const P = origin.add(dir.mul(t)).toVar()
        const idx = hit.get('indices').toVar()
        const b = hit.get('barycoord').toVar()
        const normalObject = objectNormal(hit, idx, b, M).toVar()
        const normalWorld = normalize(vec4(normalObject, 0).mul(inv).xyz).toVar()
        const n = select(dot(normalWorld, dir).greaterThan(0), normalWorld.negate(), normalWorld).toVar()
        const face = normalize(hit.get('normal')).toVar()
        const nGeom = select(dot(face, dir).greaterThan(0), face.negate(), face).toVar()
        const lifted = P.add(nGeom.mul(max(1e-3, t.add(length(P)).mul(1e-5)))).toVar()
        const scale = vec3(length(M.mul(vec4(1, 0, 0, 0)).xyz), length(M.mul(vec4(0, 1, 0, 0)).xyz), length(M.mul(vec4(0, 0, 1, 0)).xyz)).toVar()
        const toPattern = (x: TSLNode, w: number) => inv.mul(vec4(x, w)).xyz.mul(scale)
        const cosI = max(abs(dot(n, dir)), 0.2)
        const width = float(spread).mul(t).toVar()
        const sz = select(n.z.lessThan(0), float(-1), float(1))
        const a = float(-1).div(sz.add(n.z))
        const tangent = vec3(float(1).add(sz.mul(n.x).mul(n.x).mul(a)), sz.mul(n.x).mul(n.y).mul(a), sz.mul(n.x).negate())
        const onSurface = dir.sub(n.mul(dot(dir, n))).toVar()
        const along = select(length(onSurface).greaterThan(1e-5), normalize(onSurface), tangent).toVar()
        const across = cross(n, along)
        const dpx = toPattern(along.mul(width.div(cosI)), 0).toVar()
        const dpy = toPattern(across.mul(width), 0).toVar()
        const s = surfaceAt(row, toPattern(P, 1), normalObject.div(scale), max(length(abs(dpx).add(abs(dpy))), 1e-6), dpx, dpy)
        If(row(0).z.greaterThan(0.5), () => {
          const c = (k: TSLNode) => vertexColor(extras.element(k.toUint().mul(uint(EXTRA_WORDS))))
          s.albedo.mulAssign(c(idx.x).mul(b.x).add(c(idx.y).mul(b.y)).add(c(idx.z).mul(b.z)))
        })
        if (maps) {
          const layers = row(MAPS_AT)
          If(max(max(layers.x, row(MAPS_AT + 2).x), max(layers.y, layers.z)).greaterThanEqual(0), () => {
            const tm = texturesAt(row, { pos: toPattern(P, 1), docNormal: normalObject.div(scale), dpx, dpy, idx, b, M, inv, scale, normalWorld })
            s.albedo.mulAssign(tm.color.xyz)
            s.rough.mulAssign(tm.orm.y)
            s.metal.mulAssign(tm.orm.z)
            s.ao.assign(tm.orm.x)
            s.emission.mulAssign(tm.glow)
            n.assign(select(dot(normalWorld, dir).greaterThan(0), tm.normal.negate(), tm.normal))
          })
        }
        const dfg = dfgLutAt(min(max(s.rough, 0.0525), 1), clamp(dot(n, dir.negate()), 0, 1)).toVar()
        const Ess = dfg.x.add(dfg.y)
        const FssEss = float(0.04).mul(dfg.x).add(dfg.y)
        const Favg = float(0.04).add(float(0.96).mul(0.047619))
        const c = float(1).sub(FssEss.add(FssEss.mul(Favg).div(float(1).sub(float(1).sub(Ess).mul(Favg))).mul(float(1).sub(Ess))))
        const kd = s.albedo.mul(float(1).sub(s.metal))
        const albedo = kd.mul(c).add(s.albedo.mul(s.metal)).toVar()
        const b2V = opts.bounce2ViewMode === 'rayBack' ? dir.negate() : nGeom
        const E = directAt(P, n, lifted, seed).add(opts.indirect(P, nGeom, n, b2V).add(header(1).xyz.mul(opts.fill)).mul(s.ao))
        L.assign(albedo.mul(E).div(Math.PI).add(s.emission))
      })
    }).Else(() => {
      if (opts.maxDistance > 0 && opts.cutoffFallback) {
        // Distance-truncated ray: DO NOT misclassify as open sky — query Q2 hardened probes at cutoff point
        // (or origin along ray dir) so enclosed interiors never leak bright sky!
        hitKind.assign(2)
        const endP = origin.add(dir.mul(float(opts.maxDistance * 0.5))).toVar()
        const probeE = opts.cutoffFallback(endP, originGeomN, dir, originV)
        L.assign(probeE.div(Math.PI))
      } else {
        hitKind.assign(0)
        L.assign(environmentAt(dir, float(opts.envMip)))
      }
    })

    return { L, t: tOut, hitKind }
  }

  return {
    occludedWithin,
    traceLightVisibility,
    gatherOne,
    update() {
      const env = scene.environment
      if (!environment || !env || env === shown) return
      shown = env
      environment.value = env
    },
  }
}
