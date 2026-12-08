import { ClampToEdgeWrapping, DataTexture, HalfFloatType, LinearFilter, RGFormat, type Scene, type Texture } from 'three'
import * as tsl from 'three/tsl'
import { materialEntry } from '../../materials/catalog.ts'
import { bendNormal, shaderKit, triplanar, uvMapped, uvNormal, uvSurface, type MapKind, type MappingIn, type Sample } from '../../materials/maps.ts'
import { patternFns, type PatternInput, type PatternOut, type TSLNode } from '../../materials/patterns.ts'
import { preExposure } from '../../world/exposure.ts'
import { gpuTestHooks } from '../gpu.ts'
import { probeIrradiance, type ProbeNodes } from '../probes/lookup.ts'
import { EXTRA_WORDS } from './cache.ts'
import type { TraceLayer } from './layer.ts'
import { arrayOf } from './maps.ts'
import { ROW as NORMAL_ROW, STEPS } from './normals.ts'
import { HEADER, LIGHT, LIGHT_ROW, MAPS_AT, MATERIAL_ROW, presets, type TraceTables } from './tables.ts'
import { traceFirst, traceWithin, type Hit } from './wgsl.ts'
import { coneSample, effectiveFalloff, horizonDirection, hybridLobe, sinHalfOf, sphereEntry } from '../lightModel/formulas.ts'
import { clippedFormFactor, ellipseViewFormFactor, ltcEllipse, ltcTables, rectVectorFormFactor } from '../lightModel/ltc.ts'

// A ray's first hit through the world-space layer, shaded as the raster
// shades that surface (S1 design「命中点着色」, Epic I2): the same preset
// functions at the hit, from the material table, lit by three's physical
// model's own formulas (PhysicalLightingModel, MeshPhysicalNodeMaterial's
// defaults: ior 1.5, specular 1) with BRDF_GGX, BRDF_Lambert, F_Schlick and
// DFGLUT as three exports them. No bump, no clearcoat, sheen or other
// principled extras, no fog: the reflections' pass has none of those
// either (Epic「命中点着色」).
//
//   geometry  the transform slot's matrices and material row; the vertex
//             normals decoded and interpolated, turned to world space and
//             towards the ray; the object-space position in metres as
//             instances.ts's patPos
//   width     a ray cone (S0 hitShade.ts): its width where it lands,
//             stretched by 1/cos along the ray across the surface, gives
//             two ray differentials; each quantity a preset hands its width
//             function is taken again one differential over, and the width
//             is |dx| + |dy| as fwidth's
//   lights    the light rows (tables.ts): a shadow ray towards each light
//             that casts, 1 mm off the surface; the ambient lights; the
//             environment's PMREM, turned as the scene's materials turn it
//
// A probe's ray (radiance, S2 design「探针光线」) is shaded as DDGI shades it:
// the diffuse light alone, the lights that cast drawn one at a time.
//
// A principled slot's textures (C5c1 design「世界空间层」) come from the
// device's texture arrays (maps.ts), mapped by materials/maps.ts as the
// raster maps them: sampled by gradients, each the texture coordinate one
// ray differential over less the coordinate at the hit (the probes' compute
// shaders too, computePatches.ts); a UV-mapped slot's normal map turns on
// the triangle's own frame. The ORM's occlusion darkens the indirect light alone. A clip
// slot's base colour alpha below its cutoff lets every ray on, past it,
// CUT_RETRIES more times at most: then a shadow ray is blocked, and the
// others shade what they last hit (none of them looks through dense
// leaves at the sky).

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const { frameId, screenCoordinate } = tsl as unknown as Record<string, TSLNode>
const { BRDF_GGX, BRDF_Lambert, F_Schlick, If, LTC_Evaluate, LTC_Uv, Loop, Switch, abs, clamp, cos, cross, dot, float, floor, getDistanceAttenuation, isolate, length, luminance, mat3, mat4, max, min, mix, normalize, pmremTexture, pow, reflect, select, sin, smoothstep, sqrt, sRGBTransferEOTF, texture, uint, vec2, vec3, vec4 } = T
const { Break, bitcast, exp2 } = T

/**
 * Exact 16×16 RG16F DFG LUT table mirrored from three 0.186.1
 * `src/nodes/functions/BSDF/DFGLUT.js:15-32` (compare on three upgrades).
 * Sampled with explicit `.level(0)` in `lightAt` and `bounce` so ray-hit
 * branches never emit implicit-derivative `textureSample()` inside `if`.
 */
export const DFG_LUT_DATA = new Uint16Array([
  0x30b5, 0x3ad1, 0x314c, 0x3a4d, 0x33d2, 0x391c, 0x35ef, 0x3828, 0x37f3, 0x36a6, 0x38d1, 0x3539, 0x3979, 0x3410, 0x39f8, 0x3252, 0x3a53, 0x30f0, 0x3a94, 0x2fc9, 0x3abf, 0x2e35, 0x3ada, 0x2d05, 0x3ae8, 0x2c1f, 0x3aed, 0x2ae0, 0x3aea, 0x29d1, 0x3ae1, 0x28ff,
  0x3638, 0x38e4, 0x364a, 0x38ce, 0x3699, 0x385e, 0x374e, 0x372c, 0x3839, 0x35a4, 0x38dc, 0x3462, 0x396e, 0x32c4, 0x39de, 0x3134, 0x3a2b, 0x3003, 0x3a59, 0x2e3a, 0x3a6d, 0x2ce1, 0x3a6e, 0x2bba, 0x3a5f, 0x2a33, 0x3a49, 0x290a, 0x3a2d, 0x2826, 0x3a0a, 0x26e8,
  0x3894, 0x36d7, 0x3897, 0x36c9, 0x38a3, 0x3675, 0x38bc, 0x35ac, 0x38ee, 0x349c, 0x393e, 0x3332, 0x3997, 0x3186, 0x39e2, 0x3038, 0x3a13, 0x2e75, 0x3a29, 0x2cf5, 0x3a2d, 0x2bac, 0x3a21, 0x29ff, 0x3a04, 0x28bc, 0x39dc, 0x2790, 0x39ad, 0x261a, 0x3978, 0x24fa,
  0x39ac, 0x34a8, 0x39ac, 0x34a3, 0x39ae, 0x3480, 0x39ae, 0x3423, 0x39b1, 0x330e, 0x39c2, 0x31a9, 0x39e0, 0x3063, 0x39fc, 0x2eb5, 0x3a0c, 0x2d1d, 0x3a14, 0x2bcf, 0x3a07, 0x29ff, 0x39e9, 0x28a3, 0x39be, 0x273c, 0x3989, 0x25b3, 0x394a, 0x2488, 0x3907, 0x2345,
  0x3a77, 0x3223, 0x3a76, 0x321f, 0x3a73, 0x3204, 0x3a6a, 0x31b3, 0x3a58, 0x3114, 0x3a45, 0x303b, 0x3a34, 0x2eb6, 0x3a26, 0x2d31, 0x3a1e, 0x2bef, 0x3a0b, 0x2a0d, 0x39ec, 0x28a1, 0x39c0, 0x271b, 0x3987, 0x2580, 0x3944, 0x2449, 0x38fa, 0x22bd, 0x38ac, 0x2155,
  0x3b07, 0x2fca, 0x3b06, 0x2fca, 0x3b00, 0x2fb8, 0x3af4, 0x2f7c, 0x3adb, 0x2eea, 0x3ab4, 0x2e00, 0x3a85, 0x2cec, 0x3a5e, 0x2bc5, 0x3a36, 0x2a00, 0x3a0d, 0x2899, 0x39dc, 0x2707, 0x39a0, 0x2562, 0x395a, 0x2424, 0x390b, 0x2268, 0x38b7, 0x20fd, 0x385f, 0x1fd1,
  0x3b69, 0x2cb9, 0x3b68, 0x2cbb, 0x3b62, 0x2cbb, 0x3b56, 0x2cae, 0x3b3b, 0x2c78, 0x3b0d, 0x2c0a, 0x3acf, 0x2ae3, 0x3a92, 0x2998, 0x3a54, 0x2867, 0x3a17, 0x26d0, 0x39d3, 0x253c, 0x3989, 0x2402, 0x3935, 0x2226, 0x38dc, 0x20bd, 0x387d, 0x1f54, 0x381d, 0x1db3,
  0x3ba9, 0x296b, 0x3ba8, 0x296f, 0x3ba3, 0x297b, 0x3b98, 0x2987, 0x3b7f, 0x2976, 0x3b4e, 0x2927, 0x3b0e, 0x2895, 0x3ac2, 0x27b7, 0x3a73, 0x263b, 0x3a23, 0x24e7, 0x39d0, 0x239b, 0x3976, 0x21d9, 0x3917, 0x207e, 0x38b2, 0x1ee7, 0x384b, 0x1d53, 0x37c7, 0x1c1e,
  0x3bd2, 0x25cb, 0x3bd1, 0x25d3, 0x3bcd, 0x25f0, 0x3bc2, 0x261f, 0x3bad, 0x2645, 0x3b7d, 0x262d, 0x3b3e, 0x25c4, 0x3aec, 0x250f, 0x3a93, 0x243a, 0x3a32, 0x22ce, 0x39d0, 0x215b, 0x3969, 0x202a, 0x38fe, 0x1e6e, 0x388f, 0x1cf1, 0x381f, 0x1b9b, 0x3762, 0x19dd,
  0x3be9, 0x21ab, 0x3be9, 0x21b7, 0x3be5, 0x21e5, 0x3bdd, 0x2241, 0x3bc9, 0x22a7, 0x3ba0, 0x22ec, 0x3b62, 0x22cd, 0x3b0f, 0x2247, 0x3aae, 0x2175, 0x3a44, 0x2088, 0x39d4, 0x1f49, 0x3960, 0x1dbe, 0x38e9, 0x1c77, 0x3870, 0x1ae8, 0x37f1, 0x1953, 0x3708, 0x181b,
  0x3bf6, 0x1cea, 0x3bf6, 0x1cfb, 0x3bf3, 0x1d38, 0x3bec, 0x1dbd, 0x3bda, 0x1e7c, 0x3bb7, 0x1f25, 0x3b7d, 0x1f79, 0x3b2c, 0x1f4c, 0x3ac6, 0x1ea6, 0x3a55, 0x1dbb, 0x39da, 0x1cbd, 0x395a, 0x1b9d, 0x38d8, 0x1a00, 0x3855, 0x18ac, 0x37ab, 0x173c, 0x36b7, 0x1598,
  0x3bfc, 0x1736, 0x3bfc, 0x1759, 0x3bf9, 0x17e7, 0x3bf4, 0x1896, 0x3be4, 0x1997, 0x3bc6, 0x1aa8, 0x3b91, 0x1b84, 0x3b43, 0x1bd2, 0x3ade, 0x1b8a, 0x3a65, 0x1acd, 0x39e2, 0x19d3, 0x3957, 0x18cd, 0x38ca, 0x17b3, 0x383e, 0x1613, 0x376d, 0x14bf, 0x366f, 0x135e,
  0x3bff, 0x101b, 0x3bff, 0x1039, 0x3bfc, 0x10c8, 0x3bf9, 0x1226, 0x3bea, 0x1428, 0x3bcf, 0x1584, 0x3b9f, 0x16c5, 0x3b54, 0x179a, 0x3af0, 0x17ce, 0x3a76, 0x1771, 0x39ea, 0x16a4, 0x3956, 0x15a7, 0x38bf, 0x14a7, 0x3829, 0x1379, 0x3735, 0x11ea, 0x362d, 0x10a1,
  0x3c00, 0x061b, 0x3c00, 0x066a, 0x3bfe, 0x081c, 0x3bfa, 0x0a4c, 0x3bed, 0x0d16, 0x3bd5, 0x0fb3, 0x3ba9, 0x114d, 0x3b63, 0x127c, 0x3b01, 0x132f, 0x3a85, 0x1344, 0x39f4, 0x12d2, 0x3957, 0x120d, 0x38b5, 0x1122, 0x3817, 0x103c, 0x3703, 0x0ed3, 0x35f0, 0x0d6d,
  0x3c00, 0x007a, 0x3c00, 0x0089, 0x3bfe, 0x011d, 0x3bfb, 0x027c, 0x3bf0, 0x04fa, 0x3bda, 0x0881, 0x3bb1, 0x0acd, 0x3b6f, 0x0c97, 0x3b10, 0x0d7b, 0x3a93, 0x0df1, 0x39fe, 0x0def, 0x3959, 0x0d8a, 0x38af, 0x0ce9, 0x3808, 0x0c31, 0x36d5, 0x0af0, 0x35b9, 0x09a3,
  0x3c00, 0x0000, 0x3c00, 0x0001, 0x3bff, 0x0015, 0x3bfb, 0x0059, 0x3bf2, 0x00fd, 0x3bdd, 0x01df, 0x3bb7, 0x031c, 0x3b79, 0x047c, 0x3b1d, 0x05d4, 0x3aa0, 0x06d5, 0x3a08, 0x075a, 0x395d, 0x075e, 0x38aa, 0x06f7, 0x37f4, 0x0648, 0x36ac, 0x0576, 0x3586, 0x049f,
])

let dfgLutTex: DataTexture | null = null

function dfgLutTexture(): DataTexture {
  if (dfgLutTex === null) {
    dfgLutTex = new DataTexture(DFG_LUT_DATA, 16, 16, RGFormat, HalfFloatType)
    dfgLutTex.name = 'DFG_LUT'
    dfgLutTex.minFilter = LinearFilter
    dfgLutTex.magFilter = LinearFilter
    dfgLutTex.wrapS = ClampToEdgeWrapping
    dfgLutTex.wrapT = ClampToEdgeWrapping
    dfgLutTex.generateMipmaps = false
    dfgLutTex.needsUpdate = true
  }
  return dfgLutTex
}

/** Explicit-LOD DFG LUT sample safe inside non-uniform fragment/compute hit branches. */
const dfgLutAt = (roughness: TSLNode, dotNV: TSLNode): TSLNode => texture(dfgLutTexture() as unknown as TSLNode, vec2(roughness, dotNV)).level(0).rg

/** How many more times a ray goes on past clip's cut faces (C5c1 design「透明裁切」). */
export const CUT_RETRIES = 4

/** An RG normal texel (maps.ts: the arrays keep x and y) as the raster's RGB, z rebuilt. */
function normalTexel(t: TSLNode): TSLNode {
  const x = t.x.mul(2).sub(1)
  const y = t.y.mul(2).sub(1)
  const z = sqrt(max(float(1).sub(x.mul(x)).sub(y.mul(y)), 0))
  return vec4(t.x, t.y, z.mul(0.5).add(0.5), 1)
}

/** A missing texture's texel: white, flat, an ORM of ones, as the raster's placeholders (images.ts). */
const none: Record<MapKind, () => TSLNode> = { color: () => vec4(1, 1, 1, 1), normal: () => vec4(0.5, 0.5, 1, 1), orm: () => vec4(1, 1, 1, 1), emissive: () => vec4(1, 1, 1, 1) }

/** three's specular occlusion from an ambient occlusion (computeSpecularOcclusion, Lagarde). */
const specularOcclusion = (dotNV: TSLNode, ao: TSLNode, roughness: TSLNode) => clamp(pow(dotNV.add(ao), exp2(roughness.mul(-16).sub(1))).sub(1).add(ao), 0, 1)

/** What texturesAt needs of a hit: object-space position and normal in metres (patterns' pos and normal), the differentials there, the triangle, the instance's matrices and scale, the world normal. */
type MapsIn = { pos: TSLNode; docNormal: TSLNode; dpx: TSLNode; dpy: TSLNode; idx: TSLNode; b: TSLNode; M: TSLNode; inv: TSLNode; scale: TSLNode; normalWorld: TSLNode; only?: 'color' }


/** A material at a hit, as the lighting takes it: emission already exposed. */
export type Surface = { albedo: TSLNode; rough: TSLNode; metal: TSLNode; emission: TSLNode; ao: TSLNode }

/**
 * What shade gives: lit, all of it; and for the e2e's checks (checks.ts
 * hitCheck): unshadowed (no shadow rays), direct and directUnshadowed (the
 * lights alone and the emission, with and without), the material's outputs (albedo; and
 * roughness, metalness, emission's luminance), or id (the material row); and for a defect's
 * source (gpuTestHooks.traceShade): object (the transform slot hashed to a colour) or distance
 * (grey over 30 m); exhausted, 1 where the ray ran out of goes past clip's cut faces (CUT_RETRIES).
 */
export type ShadeMode = 'lit' | 'unshadowed' | 'direct' | 'directUnshadowed' | 'albedo' | 'outputs' | 'id' | 'object' | 'distance' | 'exhausted'

export type HitShading = {
  /**
   * The first hit along origin → dir (normalised), shaded: color, and dist
   * along the ray (−1 where nothing is hit). coneWidth is the ray's width
   * at the origin and coneSpread its growth a metre (S1 design: the pixel's
   * angle × the view distance, and the pixel's angle + 2 roughness²).
   * neighbours, a primary ray's (the e2e's checks): the rays of the pixels
   * beside it from the same origin, whose meeting with the hit's plane
   * gives the differentials exactly, as fwidth's screen pixels would.
   */
  shade(origin: TSLNode, dir: TSLNode, coneWidth: TSLNode, coneSpread: TSLNode, mode?: ShadeMode, neighbours?: { dx: TSLNode; dy: TSLNode }): { color: TSLNode; dist: TSLNode }
  /**
   * A probe ray's radiance and hit distance (S2 design「探针光线」): the
   * diffuse light at its first hit, kd · c / π · (E_direct + indirect(P, n)
   * + the ambient lights × fill) + emission, as exposed as the raster's. A
   * back face, one-sided or not, is evidence of being inside: radiance 0,
   * the distance negative. A miss is the environment at roughness 0.5 along
   * the ray (no distance: MISS). indirect gives the irradiance at a hit from
   * the probes, exposed (the bounces); seed is the ray's own, for which light
   * casts its shadow.
   */
  radiance(origin: TSLNode, dir: TSLNode, seed: TSLNode, indirect: (P: TSLNode, nGeom: TSLNode, n: TSLNode) => TSLNode, fill: TSLNode): TSLNode
  /**
   * radiance's hit and where a path goes on from it (checks.ts's per-pixel
   * reference): L and t as radiance gives them; on a front face (or a
   * DoubleSide back face shaded along the incoming ray), the point, the point
   * a ray leaves from (lifted), the geometric face normal (nGeom), the shading
   * normal (n), the diffuse albedo kd · c, ORM ao, and front 1; a miss or a
   * FrontSide back face, front 0.
   */
  bounce(origin: TSLNode, dir: TSLNode, seed: TSLNode, indirect: (P: TSLNode, nGeom: TSLNode, n: TSLNode) => TSLNode, fill: TSLNode): Bounce
  /** The environment's irradiance at a normal, exposed, turned as the scene's materials turn it: what the probes fall back to. */
  environmentIrradiance(n: TSLNode): TSLNode
  /** Before each frame: the environment as the scene lights with it now (a new sky is a new texture, not a new shader). */
  update(): void
}

export type Bounce = { L: TSLNode; t: TSLNode; P: TSLNode; lifted: TSLNode; nGeom: TSLNode; n: TSLNode; albedo: TSLNode; ao: TSLNode; front: TSLNode }

/** What radiance gives as the distance of a ray that hits nothing: past any probe's depth range. */
export const MISS = 1e4

/** A ray's cone spread a metre for a probe's 64 rays: the solid angle each covers (S2 design「探针光线」). */
const PROBE_SPREAD = Math.sqrt((4 * Math.PI) / 64)

/** PCG's hash of a uint (Jarzynski and Olano 2020): the probes' random numbers, from the frame, the probe and the ray alone (P3). */
export function pcg(v: TSLNode): TSLNode {
  const state = v.mul(uint(747796405)).add(uint(2891336453)).toVar()
  const word = state.shiftRight(state.shiftRight(uint(28)).add(uint(4))).bitXor(state).mul(uint(277803737)).toVar()
  return word.shiftRight(uint(22)).bitXor(word)
}

/** A uniform number in [0, 1) from a hash. */
export const unit = (h: TSLNode) => float(h.shiftRight(uint(8))).div(16777216)

/** The unit normal an encoded w stands for (normals.ts decodeNormal). */
function decodeNormal(w: TSLNode): TSLNode {
  const qv = floor(w.div(NORMAL_ROW))
  const qu = w.sub(qv.mul(NORMAL_ROW))
  const x = qu.div(STEPS).mul(2).sub(1).toVar()
  const y = qv.div(STEPS).mul(2).sub(1).toVar()
  const z = float(1).sub(abs(x)).sub(abs(y)).toVar()
  const t = max(z.negate(), 0)
  return normalize(vec3(x.add(select(x.greaterThanEqual(0), t.negate(), t)), y.add(select(y.greaterThanEqual(0), t.negate(), t)), z))
}

/** A vertex's colour, RGBA8 sRGB in a u32 (build.worker.ts Segment.extras), linear. */
function vertexColor(c: TSLNode): TSLNode {
  const channel = (k: number) => float(c.shiftRight(uint(8 * k)).bitAnd(uint(255))).div(255)
  return sRGBTransferEOTF(vec3(channel(0), channel(1), channel(2)))
}

/**
 * A preset at a hit with its width from the ray differentials: run one
 * differential over in x and in y first, recording what it hands width,
 * then at the hit with width the sum of the two differences (S0 hit-shading.md).
 */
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

/**
 * Shading at the hits of rays through one layer: the reflections' (handle.reflect) or the probes' (handle.probes).
 * world, the probes once the screen draws with them (S2 design「命中点的间接光」): shade's light from the
 * environment, its irradiance and its radiance along the reflection, becomes the probes' where they cover the hit,
 * the ambient lights' times fill. Without (the probes' own rays, checks.ts's hitCheck), the environment's.
 */
export function hitShading(layer: TraceLayer, tables: TraceTables, scene: Scene, world: { probes: ProbeNodes; fill: number } | null = null): HitShading {
  const table = tables.node
  // three's LTC tables for the area lights' specular, the half-float ones: filterable on every device.
  const ltc = ltcTables()
  const { transforms, attributes } = layer.stores
  const extras = layer.extrasNode
  const maps = tables.maps
  const header = (k: number) => table.element(uint(k))
  // The environment the scene lights with: made once there is one, its texture kept up to date (update).
  let shown: Texture | null = scene.environment
  const environment: TSLNode | null = shown ? pmremTexture(shown) : null

  /** The environment along a world direction at a roughness level, turned as the scene's materials turn it, times its intensity (tables.ts header). */
  const environmentAt = (dir: TSLNode, level: TSLNode) => {
    if (!environment) return vec3(0)
    const turn = mat3(header(3).xyz, header(4).xyz, header(5).xyz)
    // Each sample isolated, as EnvironmentNode's: one node in two contexts would otherwise build once.
    return isolate(environment.context({ getUV: () => turn.mul(dir), getTextureLevel: () => level }).mul(header(2).x))
  }

  /** The material row's vec4s, by material index. */
  const rowOf = (mi: TSLNode) => {
    const base = uint(HEADER).add(mi.mul(uint(MATERIAL_ROW))).toVar()
    return (k: number) => table.element(base.add(uint(k)))
  }

  /** The material at a hit: the presets behind one Switch, the principled and unknown materials in its Default. */
  function surfaceAt(row: (k: number) => TSLNode, posIn: TSLNode, normalIn: TSLNode, footprintIn: TSLNode, dpxIn: TSLNode, dpyIn: TSLNode): Surface {
    // Every input a variable before the Switch: an expression the cases share is otherwise made a variable where
    // TSL first builds it, inside the first case, and the others read it unassigned (S0).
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
    // tables.ts rowParams: colour, roughness, metalness, emissive, emissive_intensity.
    sw.Default(() => {
      albedo.assign(row(1).xyz)
      rough.assign(row(2).x)
      metal.assign(row(3).x)
      emission.assign(row(4).xyz.mul(row(5).x))
    })
    // A variable: a slot's emission map multiplies it (surfaceHit).
    return { albedo, rough, metal, emission: emission.mul(preExposure).toVar(), ao: float(1).toVar() }
  }

  /** One of the arrays at a texture coordinate, with its gradients along the two differentials; a layer of −1 (none, not written) as none. */
  function fetch(which: MapKind, layer: TSLNode, coord: TSLNode, gx: TSLNode, gy: TSLNode): TSLNode {
    const node = maps!.nodes[arrayOf(which)]
    const at = uint(max(layer, 0))
    // By gradient in compute too (computePatches.ts). A variable here, outside select's branch: the coordinate's parts other samples share are
    // otherwise declared in the first sample's branch, and read unassigned where it is not taken.
    const texel = node.sample(coord).depth(at).grad(gx, gy).toVar()
    return select(layer.greaterThanEqual(0), which === 'normal' ? normalTexel(texel) : texel, none[which]())
  }

  /**
   * A slot's textures at a hit (row: its material row): base colour with
   * alpha, ORM, emission (white without its map), and the world normal they
   * bend it to. The texture coordinates
   * one differential over are recorded first (the recording's samples are
   * not used), and each sample takes its coordinate's differences from them
   * as gradients, exactly: the mappings are affine along a plane.
   */
  function texturesAt(row: (k: number) => TSLNode, g: MapsIn) {
    const layers = row(MAPS_AT).toVar()
    const tr = row(MAPS_AT + 1).toVar()
    const glowLayer = row(MAPS_AT + 2).x.toVar()
    // Variables before the If: both mappings read them (surfaceAt's Switch, S0).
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
      // Box projection at the object-space point in metres; its bend a covector, into object space by the scale, on to world space as normals go.
      const X = record((sample) => triplanar(shaderKit, g.pos.add(g.dpx), g.docNormal, m, has, sample))
      const Y = record((sample) => triplanar(shaderKit, g.pos.add(g.dpy), g.docNormal, m, has, sample))
      const t = triplanar(shaderKit, g.pos, g.docNormal, m, has, withGradients(X, Y))
      color.assign(t.color)
      orm.assign(t.orm)
      if (t.emissive) glow.assign(t.emissive)
      if (t.bend) normal.assign(bendNormal(shaderKit, g.normalWorld, vec4(t.bend.mul(g.scale), 0).mul(g.inv).xyz))
    }).Else(() => {
      // The triangle's UVs (build.worker.ts Segment.extras), interpolated; a differential onto the triangle's plane in object space, the UV it moves by.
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
        // The triangle's own frame of (u′, w′), its edges in world space as the raster's are in view space.
        const world = (v: TSLNode) => g.M.mul(vec4(v, 0)).xyz
        const mapped = (x: TSLNode) => uvMapped(shaderKit, x, m)
        normal.assign(uvNormal(shaderKit, g.normalWorld, world(e1), world(e2), mapped(ub).sub(mapped(ua)), mapped(uc).sub(mapped(ua)), u.normal))
      }
    })
    return { color, orm, glow, normal }
  }

  /** A hit's object-space normal: the vertices' interpolated, or the face's own where the geometry has none (normals.ts NONE). */
  function objectNormal(hit: Hit, idx: TSLNode, b: TSLNode, M: TSLNode): TSLNode {
    const wA = attributes.element(idx.x).get('position').w.toVar()
    const wB = attributes.element(idx.y).get('position').w.toVar()
    const wC = attributes.element(idx.z).get('position').w.toVar()
    const faceObject = vec4(hit.get('normal'), 0).mul(M).xyz
    const smooth = decodeNormal(wA).mul(b.x).add(decodeNormal(wB).mul(b.y)).add(decodeNormal(wC).mul(b.z))
    return normalize(select(min(wA, min(wB, wC)).lessThan(0), faceObject, smooth))
  }

  /** Whether a hit is on a clip slot's face where its base colour's alpha is below the cutoff (the raster's mask), sampled at its finest level. */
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
      // The normal the hit is shaded with (surfaceHit's): the box projection picks the same planes, mirrored alike, on either side.
      const idx = hit.get('indices').toVar()
      const b = hit.get('barycoord').toVar()
      const g: MapsIn = { pos: inv.mul(vec4(P, 1)).xyz.mul(scale), docNormal: objectNormal(hit, idx, b, M).div(scale), dpx: vec3(0), dpy: vec3(0), idx, b, M, inv, scale, normalWorld: hit.get('normal'), only: 'color' }
      cut.assign(select(texturesAt(row, g).color.w.lessThan(clip), float(1), float(0)))
    })
    return cut
  }

  /** Whether a hit is a one-sided material's back face (D8): the raster culls it. */
  const backFace = (hit: Hit) => hit.get('side').lessThan(0).and(rowOf(transforms.element(hit.get('objectIndex')).get('_alignment0'))(0).y.lessThan(0.5))

  /**
   * Goes on along a ray past clip's cut faces, and with backFaces past
   * one-sided back faces too (a primary ray's: the raster culls them),
   * CUT_RETRIES times at most: hit and travelled (where along it was traced
   * from) are moved on; reach a shadow ray's (0: any distance), null for a
   * ray without one. 1 where the goes ran out on a face still passed, which
   * then stands.
   */
  function pastCuts(hit: Hit, travelled: TSLNode, origin: TSLNode, dir: TSLNode, reach: TSLNode | null, backFaces = false): TSLNode {
    const exhausted = float(0).toVar()
    if (!maps && !backFaces) return exhausted
    Loop({ start: uint(0), end: uint(CUT_RETRIES + 1), type: 'uint', condition: '<' }, ({ i }: { i: TSLNode }) => {
      If(hit.get('didHit').not(), () => Break())
      const t = travelled.add(hit.get('dist')).toVar()
      const passed = cutAt(hit, origin.add(dir.mul(t))).greaterThan(0.5)
      If((backFaces ? passed.or(backFace(hit)) : passed).not(), () => Break())
      If(i.equal(uint(CUT_RETRIES)), () => {
        exhausted.assign(1)
        if (gpuTestHooks.traceCutsLeak) hit.get('didHit').assign(false)
        Break()
      })
      travelled.assign(t.add(1e-4))
      const from = origin.add(dir.mul(travelled))
      if (reach === null) hit.assign(traceFirst(layer, from, dir))
      else hit.assign(traceWithin(layer, from, dir, select(reach.greaterThan(0), max(reach.sub(travelled), 1e-5), float(0))))
    })
    return exhausted
  }

  /** Whether a shadow ray from P along way meets anything within reach (0: any distance), past clip's cut faces; one that runs out of goes is blocked. */
  function blockedAlong(P: TSLNode, way: TSLNode, reach: TSLNode): TSLNode {
    const hit = traceWithin(layer, P, way, reach).toVar() as Hit
    pastCuts(hit, float(0).toVar(), P, way, reach)
    return hit.get('didHit')
  }

  /**
   * A light of the table at P as a hit takes it (scene-light-radius design「灯光表与命中点」): the unit way to its
   * centre, its colour there (falloff at the effective distance, a spot's cone), how far a shadow ray toward the
   * centre goes (0: all the way), and its size: s, the sine of its angular radius (0 without a size), and the way
   * to its centre d long (a directional light's at d = 1), as render/lightModel/formulas.ts takes them.
   */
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
    If(kind.x.lessThan(LIGHT.point - 0.5), () => {
      l.assign(where.xyz)
      toCentre.assign(where.xyz)
      color.assign(shine.xyz)
      // Held off 0 and 1 as the raster's sun is (lightModel/nodes.ts).
      sinHalf.assign(select(size.greaterThan(0), clamp(size, 1e-3, 0.9999), float(0)))
    }).Else(() => {
      const toLight = where.xyz.sub(P).toVar()
      const d = length(toLight).toVar()
      l.assign(toLight.div(d))
      toCentre.assign(toLight)
      // At the effective distance max(d, r): a factor 1 at r = 0 (formulas.ts effectiveFalloff).
      const attenuation = getDistanceAttenuation({ lightDistance: d, cutoffDistance: kind.z, decayExponent: kind.w } as never).mul(effectiveFalloff(d, size, kind.w)).toVar()
      If(kind.x.greaterThan(LIGHT.spot - 0.5), () => {
        const aim = table.element(at.add(uint(3))).xyz
        attenuation.mulAssign(smoothstep(where.w, shine.w, dot(l.negate(), aim)))
      })
      color.assign(shine.xyz.mul(attenuation))
      reach.assign(d.sub(1e-3))
      sinHalf.assign(select(size.greaterThan(0), sinHalfOf(size, d), float(0)))
    })
    const sized = size.greaterThan(0).toVar()
    // The diffuse's way: Snyder's bent toward the part above the horizon (formulas.ts horizonDirection); a light without a size, its centre's.
    const diffuseWay = (n: TSLNode) => select(sized, horizonDirection({ lightVector: toCentre, sinHalf }, n), l)
    /**
     * A shadow ray's way and reach toward a random point of the light, u1 and u2 uniform: within its cone, stopping
     * 1 mm short of a sphere's surface, not its centre, so a bulb model round the light does not shadow it. Without
     * a size, the centre as before.
     */
    const shadowRay = (u1: TSLNode, u2: TSLNode) => {
      const way = select(sized, coneSample(l, sinHalf, u1, u2), l).toVar()
      const sphere = sized.and(kind.x.greaterThan(LIGHT.point - 0.5))
      return { way, reach: select(sphere, max(sphereEntry(toCentre, size, way).sub(1e-3), 1e-4), reach) }
    }
    return { kind, l, color, sized, sinHalf, toCentre, diffuseWay, shadowRay }
  }

  /**
   * An area light of the table at P (scene-area-light design「命中点」), as the raster's (lightModel/direct.ts): its
   * vector form factor from P with the identity LTC (|F| over its face, F / |F| its average way, lightModel/ltc.ts),
   * its colour × luminance, its face's centre and half axes, three's corners of it, and a shadow ray from a point
   * toward a uniform point of its face.
   */
  function areaLight(at: TSLNode, P: TSLNode) {
    const kind = table.element(at).toVar()
    const centre = table.element(at.add(uint(1))).xyz.toVar()
    const color = table.element(at.add(uint(2))).xyz.toVar()
    const halfX = table.element(at.add(uint(3))).xyz.toVar()
    const halfY = table.element(at.add(uint(4))).xyz.toVar()
    const ellipse = kind.z.greaterThan(0.5).toVar()
    // Variables here, before the branches: an expression first built inside one is declared there, out of reach of the next.
    const corners = [centre.add(halfX).sub(halfY).toVar(), centre.sub(halfX).sub(halfY).toVar(), centre.sub(halfX).add(halfY).toVar(), centre.add(halfX).add(halfY).toVar()] as const
    const F = vec3(0).toVar()
    If(ellipse, () => F.assign(ellipseViewFormFactor(P, centre, halfX, halfY))).Else(() => F.assign(rectVectorFormFactor(P, ...corners)))
    const shadowRay = (u1: TSLNode, u2: TSLNode, from: TSLNode) => {
      // A uniform point of the face: the square [−1, 1]², the disc by √u.
      const r = sqrt(u1)
      const phi = u2.mul(Math.PI * 2)
      const s = select(ellipse, vec2(r.mul(cos(phi)), r.mul(sin(phi))), vec2(u1.mul(2).sub(1), u2.mul(2).sub(1)))
      const toward = centre.add(halfX.mul(s.x)).add(halfY.mul(s.y)).sub(from).toVar()
      const d = length(toward).toVar()
      return { way: toward.div(d), reach: max(d.sub(1e-3), 1e-4) }
    }
    return { kind, centre, color, halfX, halfY, ellipse, corners, F, shadowRay }
  }

  /** Two uniform numbers for light i's shadow ray, from a seed. */
  const pair = (seed: TSLNode, i: TSLNode) => {
    const h = pcg(seed.add(i.mul(uint(0x85ebca6b))).add(uint(0x27d4eb2f))).toVar()
    return [unit(h), unit(pcg(h))] as const
  }

  /**
   * Lit at P (world), normal n towards the viewer, v towards the viewer:
   * PhysicalLightingModel's direct and indirect terms. Shadow rays leave from
   * lifted, P off its face; toward a sized light, one a pixel and frame to a
   * random point of it, which the real-time GI's temporal accumulation averages.
   */
  function lightAt(P: TSLNode, n: TSLNode, nGeom: TSLNode, vIn: TSLNode, s: Surface, shadows: boolean, indirect: boolean, lifted: TSLNode): TSLNode {
    const v = vIn.toVar()
    const specularColor = vec3(0.04)
    const specularF90 = float(1)
    const diffuseContribution = s.albedo.mul(float(1).sub(s.metal)).toVar()
    const specularColorBlended = mix(specularColor, s.albedo, s.metal).toVar()
    // getRoughness without its geometry term (screen derivatives of the normal: none at a hit).
    const roughness = min(max(s.rough, 0.0525), 1).toVar()
    const dotNV = clamp(dot(n, v), 0, 1).toVar()
    const dfg = dfgLutAt(roughness, dotNV).toVar()
    const Ess = dfg.x.add(dfg.y).toVar()
    const msComp = specularColorBlended.mul(Ess.reciprocal().sub(1)).add(1).toVar()
    const multiscatter = (f0: TSLNode) => {
      const FssEss = f0.mul(dfg.x).add(specularF90.mul(dfg.y))
      const Ems = float(1).sub(Ess)
      const Favg = f0.add(float(1).sub(f0).mul(0.047619))
      const Fms = FssEss.mul(Favg).div(float(1).sub(Ems.mul(Favg)))
      return [FssEss.toVar(), Fms.mul(Ems).toVar()]
    }
    const light = vec3(0).toVar()
    // A pixel's and frame's seed for the shadow rays toward sized lights.
    const seed = uint(screenCoordinate.x).add(uint(screenCoordinate.y).mul(uint(65536))).add(uint(frameId).mul(uint(0x9e3779b9))).toVar()
    // The direct lights.
    const first = header(0).y.toUint().toVar()
    Loop({ start: uint(0), end: header(0).x.toUint(), type: 'uint', condition: '<' }, ({ i }: { i: TSLNode }) => {
      const at = first.add(i.mul(uint(LIGHT_ROW))).toVar()
      If(table.element(at).x.greaterThan(LIGHT.spot + 0.5), () => {
        // An area light: its irradiance π · L · F; the diffuse toward its average way, the specular its LTC's.
        const a = areaLight(at, P)
        const E = clippedFormFactor(a.F, n).mul(Math.PI).toVar()
        If(E.greaterThan(0), () => {
          const visible = float(1).toVar()
          if (shadows)
            If(a.kind.y.greaterThan(0.5), () => {
              const [u1, u2] = pair(seed, i)
              const ray = a.shadowRay(u1, u2, lifted)
              If(blockedAlong(lifted, ray.way, ray.reach), () => visible.assign(0))
            })
          const along = normalize(a.F).toVar()
          const wl = normalize(along.add(n.mul(max(float(1e-3).sub(dot(along, n)), 0))))
          const h = normalize(wl.add(v))
          const F = F_Schlick({ f0: specularColor, f90: specularF90, dotVH: clamp(dot(v, h), 0, 1) } as never)
          light.addAssign(a.color.mul(E).mul(visible).mul(BRDF_Lambert({ diffuseColor: diffuseContribution } as never)).mul(float(1).sub(F)))
          const uv = LTC_Uv({ N: n, V: v, roughness } as never)
          const t1 = texture(ltc.LTC_HALF_1, uv).level(0).toVar()
          const t2 = texture(ltc.LTC_HALF_2, uv).level(0).toVar()
          const mInv = mat3(vec3(t1.x, 0, t1.y), vec3(0, 1, 0), vec3(t1.z, 0, t1.w)).toVar()
          // Both shapes, one selected: three r186 leaves a float empty when either is built in a branch of its own here.
          const [p0, p1, p2, p3] = a.corners
          const form = select(a.ellipse, ltcEllipse({ N: n, V: v, P, mInv, centre: a.centre, halfX: a.halfX, halfY: a.halfY }).x, LTC_Evaluate({ N: n, V: v, P, mInv, p0, p1, p2, p3 } as never).x)
          // LTC Fresnel Approximation by Stephen Hill, as three's directRectArea.
          const fresnel = specularColorBlended.mul(t2.x).add(specularF90.sub(specularColorBlended).mul(t2.y))
          light.addAssign(a.color.mul(fresnel).mul(form).mul(visible).mul(msComp))
        })
      }).Else(() => {
        const { kind, l, color, sized, sinHalf, toCentre, diffuseWay, shadowRay } = tableLight(at, P)
        const wl = diffuseWay(n).toVar()
        const dotNL = clamp(dot(n, wl), 0, 1).toVar()
        If(dotNL.greaterThan(0), () => {
          const visible = float(1).toVar()
          if (shadows)
            If(kind.y.greaterThan(0.5), () => {
              const [u1, u2] = pair(seed, i)
              const ray = shadowRay(u1, u2)
              If(blockedAlong(lifted, ray.way, ray.reach), () => visible.assign(0))
            })
          const irradiance = color.mul(dotNL).mul(visible).toVar()
          const h = normalize(wl.add(v))
          const F = F_Schlick({ f0: specularColor, f90: specularF90, dotVH: clamp(dot(v, h), 0, 1) } as never)
          light.addAssign(irradiance.mul(BRDF_Lambert({ diffuseColor: diffuseContribution } as never)).mul(float(1).sub(F)))
          // The specular toward the hybrid lobe of a sized light (formulas.ts hybridLobe), as the raster's (lightModel/direct.ts).
          const lobe = hybridLobe({ lightVector: toCentre, sinHalf }, roughness, n, v)
          const way = select(sized, lobe.direction, l).toVar()
          const specularIrradiance = select(sized, color.mul(clamp(dot(n, way), 0, 1)).mul(lobe.energy).mul(visible), irradiance)
          light.addAssign(specularIrradiance.mul(BRDF_GGX({ lightDirection: way, f0: specularColorBlended, f90: 1, roughness: select(sized, lobe.roughness, roughness), normalView: n, viewDirection: v } as never)).mul(msComp))
        })
      })
    })
    if (!indirect) return light.add(s.emission)
    // The ambient lights: irradiance through the indirect diffuse term.
    const [ssD, msD] = multiscatter(specularColor)
    const keptDiffuse = float(1).sub(ssD.add(msD))
    // The ORM's occlusion (C5c1): the indirect diffuse times it, the indirect specular by three's specular occlusion.
    light.addAssign(header(1).xyz.mul(world ? world.fill : 1).mul(BRDF_Lambert({ diffuseColor: diffuseContribution } as never)).mul(keptDiffuse).mul(s.ao))
    // The environment (EnvironmentNode): radiance along the reflection bent towards the normal as roughness grows,
    // irradiance at its roughest level (over π, as three's diffuse and multiscatter terms take it); turned as the
    // scene's materials turn it (tables.ts environmentLookup).
    // With the probes, where they cover the hit, both are theirs: the irradiance their E over π, the radiance along r
    // their E about r over π (DDGI's glossy fallback). A hit has no reflections of its own, and the environment's
    // radiance is the sky unoccluded: indoors, at a grazing view, a wall or floor in a mirror turned sky blue.
    const r = normalize(mix(reflect(v.negate(), n), n, pow(roughness, 4))).toVar()
    const irradiance = (environment ? environmentAt(n, float(1)) : vec3(0)).toVar()
    const radiance = (environment ? environmentAt(r, roughness) : vec3(0)).toVar()
    if (world) {
      const diffuse = probeIrradiance(world.probes, P, nGeom, n, v)
      const along = probeIrradiance(world.probes, P, nGeom, r, v)
      irradiance.assign(irradiance.mul(float(1).sub(diffuse.coverage)).add(diffuse.pre.div(Math.PI)))
      radiance.assign(radiance.mul(float(1).sub(along.coverage)).add(along.pre.div(Math.PI)))
    }
    if (environment || world) {
      const [ssM, msM] = multiscatter(s.albedo)
      light.addAssign(radiance.mul(mix(ssD, ssM, s.metal)).mul(specularOcclusion(dotNV, s.ao, roughness)).add(mix(msD, msM, s.metal).mul(irradiance).mul(s.ao)))
      light.addAssign(diffuseContribution.mul(keptDiffuse).mul(irradiance).mul(s.ao))
    }
    return light.add(s.emission)
  }

  /**
   * A hit as the material at it shades: where it is (P), its normal towards
   * the ray (n), the surface, the point shadow rays leave from (lifted) and
   * its material row (mi). t is the distance along the ray from origin; the
   * width a preset filters by is the ray's cone where it lands, or from the
   * neighbours' rays (a primary ray's).
   */
  function surfaceHit(origin: TSLNode, dir: TSLNode, hit: Hit, t: TSLNode, coneWidth: TSLNode, coneSpread: TSLNode, neighbours?: { dx: TSLNode; dy: TSLNode }) {
    const slot = transforms.element(hit.get('objectIndex'))
    // The library's struct types its matrices 'mat4x4f', a name TSL does not know: as mat4 they convert as matrices.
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
    // Off the face itself on the ray's side, not along the smooth normal, by a margin that grows with the float
    // error of P (its coordinates, the distance it was found at): a shadow ray does not find its own face.
    // Stored as a var before any downstream branches (directAt/lightAt) so TSL never hoists it inside a branch.
    const face = normalize(hit.get('normal')).toVar()
    const nGeom = select(dot(face, dir).greaterThan(0), face.negate(), face).toVar()
    const lifted = P.add(nGeom.mul(max(1e-3, t.add(length(P)).mul(1e-5)))).toVar()
    // The columns' lengths (a column read as M[i] loses its swizzle in r186's WGSL: the axes transformed instead).
    const scale = vec3(length(M.mul(vec4(1, 0, 0, 0)).xyz), length(M.mul(vec4(0, 1, 0, 0)).xyz), length(M.mul(vec4(0, 0, 1, 0)).xyz)).toVar()
    const toPattern = (x: TSLNode, w: number) => inv.mul(vec4(x, w)).xyz.mul(scale)
    const dpx = vec3(0).toVar()
    const dpy = vec3(0).toVar()
    if (neighbours) {
      // Where the neighbours' rays meet the hit's plane, less the hit (S0 hit-shading.md).
      const g = hit.get('normal')
      const onPlane = (r: TSLNode) => origin.add(r.mul(dot(P.sub(origin), g).div(dot(r, g)))).sub(P)
      dpx.assign(toPattern(onPlane(neighbours.dx), 0))
      dpy.assign(toPattern(onPlane(neighbours.dy), 0))
    } else {
      // The cone where it lands, across the surface along the ray stretched by 1/cos.
      const cosI = max(abs(dot(n, dir)), 0.2)
      const width = coneWidth.add(coneSpread.mul(t)).toVar()
      // The ray along the surface; head on, any tangent (Duff et al. 2017, a basis from n without a branch).
      const sz = select(n.z.lessThan(0), float(-1), float(1))
      const a = float(-1).div(sz.add(n.z))
      const tangent = vec3(float(1).add(sz.mul(n.x).mul(n.x).mul(a)), sz.mul(n.x).mul(n.y).mul(a), sz.mul(n.x).negate())
      const onSurface = dir.sub(n.mul(dot(dir, n))).toVar()
      const along = select(length(onSurface).greaterThan(1e-5), normalize(onSurface), tangent).toVar()
      const across = cross(n, along)
      dpx.assign(toPattern(along.mul(width.div(cosI)), 0))
      dpy.assign(toPattern(across.mul(width), 0))
    }
    const s = surfaceAt(row, toPattern(P, 1), normalObject.div(scale), max(length(abs(dpx).add(abs(dpy))), 1e-6), dpx, dpy)
    If(row(0).z.greaterThan(0.5), () => {
      // The vertex number as u32 first: TSL types a struct's index as float, and would multiply in floats.
      const c = (k: TSLNode) => vertexColor(extras.element(k.toUint().mul(uint(EXTRA_WORDS))))
      s.albedo.mulAssign(c(idx.x).mul(b.x).add(c(idx.y).mul(b.y)).add(c(idx.z).mul(b.z)))
    })
    // The slot's textures (C5c1), where any of its layers is written: the constants times them, the normal bent, toward the ray as before.
    if (maps) {
      const layers = row(MAPS_AT)
      If(max(max(layers.x, row(MAPS_AT + 2).x), max(layers.y, layers.z)).greaterThanEqual(0), () => {
        const t = texturesAt(row, { pos: toPattern(P, 1), docNormal: normalObject.div(scale), dpx, dpy, idx, b, M, inv, scale, normalWorld })
        s.albedo.mulAssign(t.color.xyz)
        s.rough.mulAssign(t.orm.y)
        s.metal.mulAssign(t.orm.z)
        s.ao.assign(t.orm.x)
        s.emission.mulAssign(t.glow)
        n.assign(select(dot(normalWorld, dir).greaterThan(0), t.normal.negate(), t.normal))
      })
    }
    return { P, n, nGeom, s, lifted, mi }
  }

  function shade(originIn: TSLNode, dirIn: TSLNode, coneWidth: TSLNode, coneSpread: TSLNode, mode: ShadeMode = gpuTestHooks.traceShade ?? 'lit', neighbours?: { dx: TSLNode; dy: TSLNode }) {
    const origin = originIn.toVar()
    const dir = dirIn.toVar()
    const color = vec3(0).toVar()
    const dist = float(-1).toVar()
    const hit = traceFirst(layer, origin, dir).toVar() as Hit
    const found = hit.get('didHit').toVar()
    const travelled = float(0).toVar()
    // On past one-sided back faces (D8) and clip's cut faces, as the raster culls and cuts them; a back face the goes run out on is not drawn.
    const exhausted = float(0).toVar()
    If(found, () => {
      exhausted.assign(pastCuts(hit, travelled, origin, dir, null, true))
      found.assign(hit.get('didHit').and(backFace(hit).not()))
    })
    If(found, () => {
      const t = travelled.add(hit.get('dist')).toVar()
      const { P, n, nGeom, s, lifted, mi } = surfaceHit(origin, dir, hit, t, coneWidth, coneSpread, neighbours)
      if (mode === 'albedo') color.assign(s.albedo)
      else if (mode === 'outputs') color.assign(vec3(s.rough, s.metal, tsl.luminance(s.emission as never) as TSLNode))
      else if (mode === 'id') color.assign(vec3(float(mi), 0, 0))
      else if (mode === 'object') color.assign(T.fract(T.sin(float(hit.get('objectIndex')).mul(vec3(12.9898, 78.233, 37.719))).mul(43758.5453)))
      else if (mode === 'distance') color.assign(vec3(t.div(30)))
      else if (mode === 'exhausted') color.assign(vec3(exhausted))
      else color.assign(lightAt(P, n, nGeom, dir.negate(), s, mode === 'lit' || mode === 'direct', mode === 'lit' || mode === 'unshadowed', lifted))
      dist.assign(t)
    })
    return { color, dist }
  }

  /**
   * The direct light's irradiance at P (normal n): the lights that do not
   * cast added up as the raster adds them; of those that cast, one drawn by
   * its unshadowed share (weighted reservoir sampling, one pass) and a
   * shadow ray towards it alone, its irradiance over the chance it was drawn.
   * Unbiased; one shadow ray a hit however many lights; the probes' 64 rays
   * and their history average the noise (S2 design「探针光线」, D6).
   */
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
      /** A light of irradiance at P: added, or if it casts, weighed into the draw, its shadow ray made once drawn. */
      const consider = (kind: TSLNode, irradiance: TSLNode, shadowRay: (u1: TSLNode, u2: TSLNode) => { way: TSLNode; reach: TSLNode }) => {
        If(kind.y.lessThan(0.5), () => {
          e.addAssign(irradiance)
        }).Else(() => {
          const w = luminance(irradiance).toVar()
          If(w.greaterThan(0), () => {
            total.addAssign(w)
            // This light takes the place of the one drawn so far with chance w / total.
            If(unit(pcg(seed.add(i.mul(uint(0x9e3779b9))))).mul(total).lessThan(w), () => {
              const [u1, u2] = pair(seed, i)
              const ray = shadowRay(u1, u2)
              picked.assign(irradiance)
              towards.assign(ray.way)
              reach.assign(ray.reach)
            })
          })
        })
      }
      If(table.element(at).x.greaterThan(LIGHT.spot + 0.5), () => {
        // An area light: its irradiance π · L · F, the weight and what is picked alike (I4).
        const a = areaLight(at, P)
        consider(a.kind, a.color.mul(clippedFormFactor(a.F, n).mul(Math.PI)).toVar(), (u1, u2) => a.shadowRay(u1, u2, lifted))
      }).Else(() => {
        const { kind, color, diffuseWay, shadowRay } = tableLight(at, P)
        // Weighed by its irradiance toward the bent way, as lightAt lights by it: past the terminator a sized light still lights.
        consider(kind, color.mul(clamp(dot(n, diffuseWay(n)), 0, 1)).toVar(), shadowRay)
      })
    })
    If(total.greaterThan(0), () => {
      If(blockedAlong(lifted, towards, reach).not(), () => {
        e.addAssign(picked.mul(total.div(max(luminance(picked), 1e-30))))
      })
    })
    return e
  }

  function bounce(originIn: TSLNode, dirIn: TSLNode, seedIn: TSLNode, indirect: (P: TSLNode, nGeom: TSLNode, n: TSLNode) => TSLNode, fill: TSLNode): Bounce {
    const origin = originIn.toVar()
    const dir = dirIn.toVar()
    const seed = seedIn.toVar()
    const out = {
      L: environmentAt(dir, float(0.5)).toVar(),
      t: float(MISS).toVar(),
      P: vec3(0).toVar(),
      lifted: vec3(0).toVar(),
      nGeom: vec3(0, 1, 0).toVar(),
      n: vec3(0, 1, 0).toVar(),
      albedo: vec3(0).toVar(),
      ao: float(1).toVar(),
      front: float(0).toVar(),
    }
    const hit = traceFirst(layer, origin, dir).toVar() as Hit
    const travelled = float(0).toVar()
    pastCuts(hit, travelled, origin, dir, null)
    If(hit.get('didHit'), () => {
      const t = travelled.add(hit.get('dist')).toVar()
      const isBack = hit.get('side').lessThan(0).toVar()
      If(backFace(hit), () => {
        out.L.assign(vec3(0))
        out.t.assign(t.negate())
        out.front.assign(0)
      }).Else(() => {
        // The cone a probe's ray covers, from a point.
        const { P, n, nGeom, s, lifted } = surfaceHit(origin, dir, hit, t, float(0), float(PROBE_SPREAD))
        // c as the composite's (giSplit.ts diffuseShare): what the specular lobe leaves the diffuse layer, a hit's
        // dielectric specular as lightAt's.
        const dfg = dfgLutAt(min(max(s.rough, 0.0525), 1), clamp(dot(n, dir.negate()), 0, 1)).toVar()
        const Ess = dfg.x.add(dfg.y)
        const FssEss = float(0.04).mul(dfg.x).add(dfg.y)
        const Favg = float(0.04).add(float(0.96).mul(0.047619))
        const c = float(1).sub(FssEss.add(FssEss.mul(Favg).div(float(1).sub(float(1).sub(Ess).mul(Favg))).mul(float(1).sub(Ess))))
        const kd = s.albedo.mul(float(1).sub(s.metal))
        // A metal's specular reflectance taken as diffuse (S2 tasks 5.2b): diffuse alone, a mirror is black to the
        // probes, and a ball before it, lit by its probes there, black in the mirror where it sees the sky.
        const albedo = kd.mul(c).add(s.albedo.mul(s.metal)).toVar()
        // The ORM's occlusion on the indirect light alone (C5c1).
        const E = directAt(P, n, lifted, seed).add(indirect(P, nGeom, n).add(header(1).xyz.mul(fill)).mul(s.ao))
        out.L.assign(albedo.mul(E).div(Math.PI).add(s.emission))
        // Preserve geometric winding sign on DoubleSide backfaces so updateKernel detects closed DoubleSide solids.
        out.t.assign(select(isBack, t.negate(), t))
        out.P.assign(P)
        out.lifted.assign(lifted)
        out.nGeom.assign(nGeom)
        out.n.assign(n)
        out.albedo.assign(albedo)
        out.ao.assign(s.ao)
        out.front.assign(1)
      })
    })
    return out
  }

  function radiance(origin: TSLNode, dir: TSLNode, seed: TSLNode, indirect: (P: TSLNode, nGeom: TSLNode, n: TSLNode) => TSLNode, fill: TSLNode): TSLNode {
    const b = bounce(origin, dir, seed, indirect, fill)
    return vec4(b.L, b.t)
  }

  return {
    shade,
    radiance,
    bounce,
    // π: the roughest level is the cosine-weighted mean radiance, as EnvironmentNode's irradiance multiplies it.
    environmentIrradiance: (n) => environmentAt(n, float(1)).mul(Math.PI),
    update() {
      const env = scene.environment
      if (!environment || !env || env === shown) return
      shown = env
      environment.value = env
    },
  }
}
