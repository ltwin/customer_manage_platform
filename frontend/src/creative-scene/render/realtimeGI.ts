import { DirectionalLight as RayLight, HalfFloatType, Matrix4, SRGBColorSpace, UnsignedByteType, Vector2, Vector3, type Camera, type Color, type DataTexture, type DirectionalLight, type Layers, type PerspectiveCamera, type Scene, type SpotLight } from 'three'
import { abs, builtin, clamp, convertToTexture, DFGLUT, dot, Fn, float, floor, getViewPosition, If, ivec2, length, Loop, max, mix, mrt, negateOnBackSide, normalView, normalViewGeometry, output as outputNode, packNormalToRGB, pass, positionView, pow, reflect, roughness, sample, select, smoothstep, step, texture, uniform, unpackRGBToNormal, uv, vec2, vec3, vec4, velocity } from 'three/tsl'
import { NodeMaterial, PassNode, QuadMesh, RenderTarget, RendererUtils, TextureNode, type Node, type NodeFrame, type UniformNode } from 'three/webgpu'
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js'
import { ssr } from 'three/addons/tsl/display/SSRNode.js'
import { sss } from 'three/addons/tsl/display/SSSNode.js'
import { DEFAULT_EXPORT_REFLECT_MODE, GI_INTENSITY, ssgiQuality, type ExportReflectMode, type Quality } from './engines.ts'
import { isNearerOrEqual, isSurfaceDepth, rawDepthToViewZ } from './depth.ts'
import { gpuTestHooks, MAX_OUTPUT } from './gpu.ts'
import { sizeOf } from './lightModel/lights.ts'
import { giAmbient, giBase, giEnvSpec, GILightingPass, installGISplit, TracedShadowLightingPass, type TracedShadowBinding } from './giSplit.ts'
import { recurrentDenoise } from './nodes/RecurrentDenoiseNode.js'
import { ssgi } from './nodes/SSGINode.js'
import { ssrTrace } from './nodes/SSRTraceNode.js'
import { sharpTRAA } from './nodes/SharpTRAANode.js'
import { temporalReproject } from './nodes/TemporalReprojectNode.js'
import type { HitShading } from './trace/hit.ts'
import type { TraceLayer } from './trace/layer.ts'
import type { TraceTables } from './trace/tables.ts'
import { FinalGatherNode, FinalGatherFilterNode } from './traced/finalGather.ts'
import { ShadowMaskNode } from './traced/shadowMask.ts'
import { probeIrradiance, type ProbeNodes } from './probes/lookup.ts'
import { spacingOf } from './probes/cascade.ts'
import { PROBE_BIAS_SCALE } from './probes/encoding.ts'
import { aerialBehind } from '../world/atmosphere/aerial.ts'
import { applyVolumes } from './volumes/composite.ts'
import { VolumeNode } from './volumes/march.ts'

// The real-time GI's node graph (R2 design「实时 GI 管线」, Epic「实时 GI」):
// screen-space indirect light, reflections and AO over the workbench's own
// lighting, for perspective views of the lit look.
//
//  - An opaque prepass draws the materials as they are (no override: their
//    roughness and bumped normals count) into packed normal + roughness and
//    velocity; its depth is the depth every effect reads.
//  - The lighting pass draws the scene (glass too) with the materials taken
//    apart and without the fog (giSplit.ts): the whole picture, the base
//    colour, and the indirect diffuse and specular light, 32 bytes a pixel.
//  - SSGI, temporally reprojected and recurrently denoised (design
//    「SSGI 降噪」) in the viewport; in a picture to keep, filtered in space
//    only and averaged over frames (sceneRenderer.ts AccumulateNode): the
//    recurrent denoiser's output changes slowly from frame to frame, so the
//    average hardly lowers its noise (R2 tasks 5.1). The stochastic SSR
//    with three's own chain.
//  - The composite (design「合成」) puts the AO on the indirect light only and
//    the reflections in place of the environment's; then the fog, the aerial
//    perspective and the volumes (W5, render/volumes/), and the viewport's
//    helpers over it where nothing opaque is in front; then TRAA,
//    outermost of the temporal nodes, antialiases and steadies the whole.
// Nothing in the chain draws with Math.random but the DenoiseNodes, which are
// given the workbench's fixed noise.

/* eslint-disable @typescript-eslint/no-explicit-any -- three's typings leave the display nodes' TSL loosely typed */
type N = any

/**
 * The prepass roughness at and below which a reflection is a mirror's, not filtered in space where the layer draws:
 * three's getRoughness puts a floor of 0.0525 under it (the base mip of a 256 cubemap), and the normal's derivatives
 * add a little.
 */
export const MIRROR_ROUGHNESS = 0.06

/** Where an SSR sample missed: the ray length three writes for the environment. */
const MISSED = 1e3

/**
 * Explicit decay alpha written to the fixed RGBA16F `rawReflectHistory` RT in export mode
 * (Q1 design「关键机制 2」): SSR's `reprojectHitPointHistory` multiplies history RGB by
 * `(1 - history.a)`, so writing `0.1` keeps bounded positive energy retention `0.9` even
 * when raw `reflect.a` holds world ray distance `> 1` or the `1e4` environment miss sentinel.
 */
export const RAW_HISTORY_DECAY_ALPHA = 0.1

/** Roughness ramp for the Q1-U2 `'spatial-high-rough'` pure-spatial export reflection option. */
const HIGH_ROUGH_SPATIAL_START = 0.25
const HIGH_ROUGH_SPATIAL_END = 0.45

const rawHistorySize = /*@__PURE__*/ new Vector2()
let rawHistoryState: ReturnType<typeof RendererUtils.resetRendererState> | undefined

/**
 * Guards `specDenoised._renderTarget` against mid-submit WebGPU texture destruction when
 * `reflect.setHistory(specDenoised, vel)` binds `specDenoised`'s RT before `specDenoised.updateBefore()`
 * executes in the same frame: syncs RT dimensions and clears to `(0, 0, 0, 1)` BEFORE `reflect` samples it
 * on frame 0, discrete history cuts (`markClear()`), and window resizes.
 */
export function attachSpecHistoryGuard(
  reflect: { updateBefore(frame: NodeFrame): unknown },
  specDenoised: { resolutionScale?: number; getRenderTarget(): RenderTarget; setSize(width: number, height: number): void },
): { markClear(): void } {
  let pendingSpecHistoryClear = true
  const origReflectUpdate = reflect.updateBefore.bind(reflect)
  reflect.updateBefore = (frame: NodeFrame) => {
    const renderer = frame.renderer!
    const size = renderer.getDrawingBufferSize(rawHistorySize)
    if (size.width > 0 && size.height > 0) {
      const rt = specDenoised.getRenderTarget()
      const scale = specDenoised.resolutionScale ?? 1
      const targetW = Math.max(1, Math.round(scale * size.width))
      const targetH = Math.max(1, Math.round(scale * size.height))
      const specResized = rt.width !== targetW || rt.height !== targetH
      if (pendingSpecHistoryClear || specResized) {
        if (specResized) specDenoised.setSize(size.width, size.height)
        rawHistoryState = RendererUtils.resetRendererState(renderer, rawHistoryState as never)
        renderer.setMRT(null)
        renderer.initRenderTarget(rt)
        renderer.setRenderTarget(rt)
        renderer.setClearColor(0x000000, 1)
        renderer.clear()
        RendererUtils.restoreRendererState(renderer, rawHistoryState)
        pendingSpecHistoryClear = false
      }
    }
    return origReflectUpdate(frame)
  }
  return {
    markClear() {
      pendingSpecHistoryClear = true
    },
  }
}

/**
 * Fragment node that sanitizes raw SSR output into the fixed `rawReflectHistory` protocol:
 * clamps non-finite/negative RGB to `[0, MAX_OUTPUT]` and replaces the ray-length alpha
 * channel with `RAW_HISTORY_DECAY_ALPHA` (`0.1`, so `1 - a = 0.9 > 0`).
 */
export function rawReflectHistoryFragment(srcTex: N): N {
  return Fn(() => {
    const s = srcTex.sample(uv()).toConst()
    const safe = (c: N) => c.equal(c).select(clamp(c, float(0), float(MAX_OUTPUT)), float(0))
    return vec4(safe(s.r), safe(s.g), safe(s.b), float(RAW_HISTORY_DECAY_ALPHA))
  })()
}

/**
 * Nearest-depth 2x2 bilateral upsample for low-resolution SSR back into the native-DPR
 * composite (Q1 design「关键机制 3」): loads the 4 enclosing discrete low-res SSR texels
 * without linear filtering so `reflect.a` (ray length vs `1e4` miss sentinel) is never
 * linearly averaged across depth silhouettes or hit/miss edges, avoiding false `cover` fringes.
 */
export function upsampleLowResReflect(reflectTex: N, depth: N): N {
  return Fn(() => {
    const uvNode: N = uv()
    const clampNode: N = clamp
    const ivec2Node: N = ivec2
    // Cast TextureSizeNode (uvec2 in TSL) to ivec2 before .toConst() for WebGL2 GLSL ES 3.00 safety.
    const ssrSizeI: N = ivec2Node(reflectTex.size()).toConst()
    const ssrSizeF: N = vec2(ssrSizeI).toConst()
    const maxSsr: N = ssrSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()

    const depthSizeI: N = ivec2Node(depth.size()).toConst()
    const depthSizeF: N = vec2(depthSizeI).toConst()
    const maxDepth: N = depthSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()

    const centerDepth: N = depth.r.toConst()
    const pos: N = uvNode.mul(ssrSizeF).sub(0.5).toConst()
    const base: N = ivec2Node(floor(pos)).toConst()

    const tapCoord = (dx: number, dy: number): N => clampNode(base.add(ivec2Node(dx, dy)), ivec2Node(0), maxSsr).toConst()
    const c00 = tapCoord(0, 0)
    const c10 = tapCoord(1, 0)
    const c01 = tapCoord(0, 1)
    const c11 = tapCoord(1, 1)

    // Unconditional discrete loads before any select (zero divergent sampling, zero ray-length blending).
    const s00 = reflectTex.load(c00).toConst()
    const s10 = reflectTex.load(c10).toConst()
    const s01 = reflectTex.load(c01).toConst()
    const s11 = reflectTex.load(c11).toConst()

    const depthAt = (c: N): N => {
      const centerUV = vec2(c).add(0.5).div(ssrSizeF)
      const dCoord = clampNode(ivec2Node(floor(centerUV.mul(depthSizeF))), ivec2Node(0), maxDepth)
      return depth.load(dCoord).r.toConst()
    }
    const d00 = depthAt(c00)
    const d10 = depthAt(c10)
    const d01 = depthAt(c01)
    const d11 = depthAt(c11)

    const score = (d: N, c: N) => {
      const delta = pos.sub(vec2(c))
      return abs(d.sub(centerDepth)).add(delta.dot(delta).mul(1e-6)).toConst()
    }
    const e00 = score(d00, c00)
    const e10 = score(d10, c10)
    const e01 = score(d01, c01)
    const e11 = score(d11, c11)

    const bestS = s00.toVar()
    const bestE = e00.toVar()

    const pick10 = e10.lessThan(bestE).toConst()
    bestS.assign(pick10.select(s10, bestS))
    bestE.assign(pick10.select(e10, bestE))

    const pick01 = e01.lessThan(bestE).toConst()
    bestS.assign(pick01.select(s01, bestS))
    bestE.assign(pick01.select(e01, bestE))

    const pick11 = e11.lessThan(bestE).toConst()
    bestS.assign(pick11.select(s11, bestS))

    return bestS
  })()
}

/**
 * Depth-weighted 2x2 bilateral upsample for smooth low-resolution denoised signals
 * (`specDenoised`, no-probe diffuse `denoised`) back into the native-DPR composite
 * (Q1 Option B+): smoothly interpolates across continuous surfaces while rejecting
 * sky/depth silhouettes (`isSurfaceDepth` + relative perspective-depth tolerance),
 * with nearest-depth fallback so thin edges never drop out or bleed.
 */
export function upsampleLowResBilateral(lowTex: N, depth: N): N {
  return Fn(() => {
    const uvNode: N = uv()
    const clampNode: N = clamp
    const ivec2Node: N = ivec2
    // Cast TextureSizeNode (uvec2 in TSL) to ivec2 before .toConst() for WebGL2 GLSL ES 3.00 safety.
    const lowSizeI: N = ivec2Node(lowTex.size()).toConst()
    const lowSizeF: N = vec2(lowSizeI).toConst()
    const maxLow: N = lowSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()

    const depthSizeI: N = ivec2Node(depth.size()).toConst()
    const depthSizeF: N = vec2(depthSizeI).toConst()
    const maxDepth: N = depthSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()

    const centerDepth: N = depth.r.toConst()
    const invCenterSpan: N = float(1).div(max(float(1).sub(centerDepth), float(1e-4))).toConst()
    const pos: N = uvNode.mul(lowSizeF).sub(0.5).toConst()
    const base: N = ivec2Node(floor(pos)).toConst()
    const f: N = clampNode(pos.sub(vec2(base)), vec2(0), vec2(1)).toConst()

    const tapCoord = (dx: number, dy: number): N => clampNode(base.add(ivec2Node(dx, dy)), ivec2Node(0), maxLow).toConst()
    const c00 = tapCoord(0, 0)
    const c10 = tapCoord(1, 0)
    const c01 = tapCoord(0, 1)
    const c11 = tapCoord(1, 1)

    // Unconditional discrete loads before any select (WGSL & GLSL ES 3.00 safe, 0 extra textures).
    const s00 = lowTex.load(c00).toConst()
    const s10 = lowTex.load(c10).toConst()
    const s01 = lowTex.load(c01).toConst()
    const s11 = lowTex.load(c11).toConst()

    const depthAt = (c: N): N => {
      const centerUV = vec2(c).add(0.5).div(lowSizeF)
      const dCoord = clampNode(ivec2Node(floor(centerUV.mul(depthSizeF))), ivec2Node(0), maxDepth)
      return depth.load(dCoord).r.toConst()
    }
    const d00 = depthAt(c00)
    const d10 = depthAt(c10)
    const d01 = depthAt(c01)
    const d11 = depthAt(c11)

    const depthWeight = (d: N, bilW: N): N => {
      // Relative perspective depth difference |z_i - z_c| / z_i ≈ |d_i - d_c| / (1 - d_c).
      const rel = abs(d.sub(centerDepth)).mul(invCenterSpan).div(0.025)
      const sim = float(1).div(float(1).add(rel.mul(rel)))
      return isSurfaceDepth(d).select(bilW.mul(sim), float(0)).toConst()
    }
    const w00 = depthWeight(d00, f.x.oneMinus().mul(f.y.oneMinus()))
    const w10 = depthWeight(d10, f.x.mul(f.y.oneMinus()))
    const w01 = depthWeight(d01, f.x.oneMinus().mul(f.y))
    const w11 = depthWeight(d11, f.x.mul(f.y))
    const wSum: N = w00.add(w10).add(w01).add(w11).toConst()
    const blended: N = s00.mul(w00).add(s10.mul(w10)).add(s01.mul(w01)).add(s11.mul(w11)).div(max(wSum, float(1e-5))).toConst()

    // Nearest-depth fallback when all 4 taps cross a silhouette boundary.
    const err00 = abs(d00.sub(centerDepth)).toConst()
    const err10 = abs(d10.sub(centerDepth)).toConst()
    const err01 = abs(d01.sub(centerDepth)).toConst()
    const err11 = abs(d11.sub(centerDepth)).toConst()
    const bestS = s00.toVar()
    const bestE = err00.toVar()
    const p10 = err10.lessThan(bestE).toConst()
    bestS.assign(p10.select(s10, bestS))
    bestE.assign(p10.select(err10, bestE))
    const p01 = err01.lessThan(bestE).toConst()
    bestS.assign(p01.select(s01, bestS))
    bestE.assign(p01.select(err01, bestE))
    const p11 = err11.lessThan(bestE).toConst()
    bestS.assign(p11.select(s11, bestS))

    return wSum.greaterThan(1e-4).select(blended, bestS)
  })()
}

export type MergeGlossyOptions = {
  probes: ProbeNodes
  probeLight: N
  aoBaked: N
  aoOn: N
  depth: N
  normalPacked: N
  geomNormalPacked: N
  base: N
  camera: Camera
  minRoughness: number
}

/**
 * Merges `envSpec * ao` — and when `glossy` probes are active (Q2 design §4), a
 * physically conserved rough glossy probe fallback — into raw SSR miss pixels
 * (`r.a >= MISSED`) at 1x CSS before `TemporalReprojectNode` + `RecurrentDenoiseNode`.
 *
 * - Without `glossy` (`world === null`, WebGL2, or `probeDisableRoughFallback`):
 *   preserves the Q1 3-texture path.
 * - With `glossy` (`<= 12/16` textures, zero changes to `SSRTraceNode.js`):
 *   every texture is loaded with discrete `textureLoad` using its own
 *   `ivec2(tex.size()).toConst()` mapped from shared `centerUV` (WebGL2 GLSL ES 3.00
 *   and fractional DPR safe); `DFGLUT` is unconditionally evaluated and `.toConst()`-hoisted
 *   BEFORE `If(needGlossy)` so no implicit-derivative texture sample ever executes inside
 *   a divergent pixel branch. Preserves `r.a` verbatim for downstream denoisers.
 */
export function mergeReflectWithEnv(reflectTex: N, envSpec: N, ao: N, glossy?: MergeGlossyOptions | null): N {
  if (!glossy) {
    return Fn(() => {
      const uvNode: N = uv()
      const clampNode: N = clamp
      const ivec2Node: N = ivec2
      // Cast TextureSizeNode (uvec2 in TSL) to ivec2 before .toConst() for WebGL2 GLSL ES 3.00 safety.
      const ssrSizeI: N = ivec2Node(reflectTex.size()).toConst()
      const ssrSizeF: N = vec2(ssrSizeI).toConst()
      const maxSsr: N = ssrSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()
      const ssrCoord: N = clampNode(ivec2Node(floor(uvNode.mul(ssrSizeF))), ivec2Node(0), maxSsr).toConst()
      const r: N = reflectTex.load(ssrCoord).toConst()

      const envSizeI: N = ivec2Node(envSpec.size()).toConst()
      const envSizeF: N = vec2(envSizeI).toConst()
      const maxEnv: N = envSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()
      const centerUV: N = vec2(ssrCoord).add(0.5).div(ssrSizeF)
      const envCoord: N = clampNode(ivec2Node(floor(centerUV.mul(envSizeF))), ivec2Node(0), maxEnv).toConst()
      const env: N = envSpec.load(envCoord).rgb.mul(ao).toConst()

      const hit: N = r.a.lessThan(MISSED)
      return vec4(hit.select(r.rgb, env), r.a)
    })()
  }

  const projectionInverse = uniform(new Matrix4()).onRenderUpdate(() => glossy.camera.projectionMatrixInverse)
  const cameraWorld = uniform(new Matrix4()).onRenderUpdate(() => glossy.camera.matrixWorld)
  const eyePos = new Vector3()
  const eye = uniform(new Vector3()).onRenderUpdate(() => eyePos.setFromMatrixPosition(glossy.camera.matrixWorld))

  return Fn(() => {
    const uvNode: N = uv()
    const clampNode: N = clamp
    const ivec2Node: N = ivec2
    const loadAt = (tex: N, u: N): N => {
      // Cast TextureSizeNode (uvec2 in TSL) to ivec2 before .toConst() for WebGL2 GLSL ES 3.00 safety.
      const sizeI: N = ivec2Node(tex.size()).toConst()
      const maxC: N = sizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()
      const coord: N = clampNode(ivec2Node(floor(u.mul(vec2(sizeI)))), ivec2Node(0), maxC).toConst()
      return tex.load(coord).toConst()
    }

    const ssrSizeI: N = ivec2Node(reflectTex.size()).toConst()
    const ssrSizeF: N = vec2(ssrSizeI).max(vec2(1)).toConst()
    const maxSsr: N = ssrSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()
    const ssrCoord: N = clampNode(ivec2Node(floor(uvNode.mul(ssrSizeF))), ivec2Node(0), maxSsr).toConst()
    const r: N = reflectTex.load(ssrCoord).toConst()
    const centerUV: N = vec2(ssrCoord).add(0.5).div(ssrSizeF).toConst()

    // Unconditional discrete loads before any branch (zero divergent sampling).
    const envSample: N = loadAt(envSpec, centerUV)
    const envSpecRgb: N = envSample.rgb.toConst()
    const specScale: N = envSample.a.toConst()
    const screenAO: N = glossy.aoBaked ? mix(float(1), loadAt(glossy.aoBaked, centerUV).r, glossy.aoOn).toConst() : float(1)

    const depthSizeI: N = ivec2Node(glossy.depth.size()).toConst()
    const depthSizeF: N = vec2(depthSizeI).max(vec2(1)).toConst()
    const maxDepth: N = depthSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()
    const depthCoord: N = clampNode(ivec2Node(floor(centerUV.mul(depthSizeF))), ivec2Node(0), maxDepth).toConst()
    const d: N = glossy.depth.load(depthCoord).r.toConst()
    const depthUV: N = vec2(depthCoord).add(0.5).div(depthSizeF).toConst()

    const normalSample: N = loadAt(glossy.normalPacked, centerUV)
    const baseSample: N = loadAt(glossy.base, centerUV)
    const probeDiffSample: N = loadAt(glossy.probeLight, centerUV)

    const P: N = cameraWorld.mul(vec4(getViewPosition(depthUV, d, projectionInverse), 1)).xyz.toVar()
    const toEye: N = (eye as N).sub(P).toVar()
    const toEyeLen: N = length(toEye).toVar()
    const V: N = mix(vec3(0, 1, 0), toEye.div(max(toEyeLen, float(1e-6))), step(float(1e-6), toEyeLen)).toVar()

    const nView: N = unpackRGBToNormal(normalSample.rgb).toVar()
    const nWorldRaw: N = cameraWorld.mul(vec4(nView, 0)).xyz.toVar()
    const nWorldLen: N = length(nWorldRaw).toVar()
    const n: N = mix(vec3(0, 1, 0), nWorldRaw.div(max(nWorldLen, float(1e-6))), step(float(1e-6), nWorldLen)).toVar()

    const gView: N = unpackRGBToNormal(loadAt(glossy.geomNormalPacked, centerUV).rgb).toVar()
    const gWorldRaw: N = cameraWorld.mul(vec4(gView, 0)).xyz.toVar()
    const gWorldLen: N = length(gWorldRaw).toVar()
    const gValid: N = step(float(0.05), length(gView)).mul(step(float(1e-6), gWorldLen))
    const nGeom: N = mix(n, gWorldRaw.div(max(gWorldLen, float(1e-6))), gValid).toVar()

    const rawRough: N = normalSample.a.toConst()
    const rough: N = clampNode(rawRough, float(0.0525), float(1)).toConst()
    const dotNV: N = clampNode(dot(n, V), float(0), float(1)).toConst()

    const rRaw: N = mix(reflect(V.negate(), n), n, pow(rough, float(4))).toVar()
    const rLen: N = length(rRaw).toVar()
    const rDir: N = mix(n, rRaw.div(max(rLen, float(1e-6))), step(float(1e-6), rLen)).toVar()

    // Hoist DFGLUT unconditionally BEFORE If(needGlossy): DFG_LUT uses implicit-derivative textureSample.
    const dfg: N = (DFGLUT({ roughness: rough, dotNV } as never) as N).toConst()

    const albedo: N = baseSample.rgb.toConst()
    const metal: N = baseSample.a.toConst()
    const probeDiffE: N = probeDiffSample.rgb.toConst()

    const hit: N = r.a.lessThan(MISSED).toConst()
    const envFallback: N = envSpecRgb.mul(screenAO).toConst()
    const outRgb: N = select(hit, r.rgb, envFallback).toVar()

    const needGlossy: N = hit
      .not()
      .and(isSurfaceDepth(d))
      .and(specScale.greaterThan(0))
      .and(rawRough.greaterThanEqual(float(glossy.minRoughness)))
      .toConst()

    If(needGlossy, () => {
      // Compute dielectric (f0 = 0.04) and metallic (f0 = albedo) multiscattering separately
      // and mix by metalness (matching PhysicalLightingModel.js:832-837 & giSplit.ts for exact
      // per-channel RGB conservation on partial metals).
      const Ess: N = dfg.x.add(dfg.y).toConst()
      const Ems: N = float(1).sub(Ess).toConst()
      const multiscatter = (f0: N): [N, N] => {
        const s: N = f0.mul(dfg.x).add(dfg.y).toConst()
        const Favg: N = f0.add(float(1).sub(f0).mul(0.047619)).toConst()
        const m: N = s.mul(Favg).div(max(float(1).sub(Ems.mul(Favg)), vec3(1e-6))).mul(Ems).toConst()
        return [s, m]
      }
      const [singleD, multiD] = multiscatter(vec3(0.04))
      const [singleM, multiM] = multiscatter(albedo)
      const single: N = mix(singleD, singleM, metal).toConst()
      const multi: N = mix(multiD, multiM, metal).toConst()

      const { pre, coverage: covSpec } = probeIrradiance(glossy.probes, P, nGeom, rDir, V)
      const radSpec: N = pre.div(max(covSpec, float(1e-6))).div(Math.PI)
      const radDiff: N = probeDiffE.div(Math.PI)
      const probeSpec: N = radSpec.mul(single).add(radDiff.mul(multi)).mul(specScale).mul(screenAO)
      outRgb.assign(mix(envFallback, probeSpec, covSpec))
    })

    return vec4(outRgb, r.a)
  })()
}

/** The roughness below which the reflections retrace what the screen missed (S1 design「反射补追」, Epic U3): 1.01 in a picture to keep so roughness === 1.0 passes SSRTraceNode's strict `< rMax`. */
export const retraceBelow: Record<Quality, number> = { interactive: 0.5, final: 1.01 }

// The velocity's projection, one matrix for every pipeline (gi-jitter diagnosis, 2026-11-09). VelocityNode.setup
// binds the matrix it is given then as a uniform, and the shader is kept by a cache key that does not see it: each
// TRAA handing its own left a pipeline after the first drawing with the first's projection, a still surface some
// 34 px a frame on the move under another FOV, and TRAA and the temporal denoisers kept no history. The shader
// reads this one, filled before each draw with what a TRAA gives (its camera's unjittered) or else the camera's.
const unjittered = new Matrix4()
let given: Matrix4 | null = null
velocity.projectionMatrix = unjittered
velocity.setProjectionMatrix = (projection) => void (given = projection)
const updateVelocity = velocity.update.bind(velocity)
// Key each object's previous matrixWorld by frameId (matching VelocityNode's camera tracking):
// while SceneRenderer builds a `next` pipeline alongside `built`, both prepasses run in the same
// frameId and `next`'s updateAfter() otherwise overwrites the object's previous matrix with the
// current frame's, making `built` see only camera motion on moving objects.
const objectMatrices = new WeakMap<object, { frameId: number; previous: Matrix4; current: Matrix4 }>()
velocity.update = (frame) => {
  const projection = given ?? frame.camera?.projectionMatrix
  if (projection) unjittered.copy(projection)
  const result = updateVelocity(frame)
  const object = frame.object
  if (object) {
    let data = objectMatrices.get(object)
    if (!data) {
      data = { frameId: frame.frameId, previous: object.matrixWorld.clone(), current: object.matrixWorld.clone() }
      objectMatrices.set(object, data)
    } else if (data.frameId !== frame.frameId) {
      data.frameId = frame.frameId
      data.previous.copy(data.current)
      data.current.copy(object.matrixWorld)
    }
    velocity.previousModelWorldMatrix.value.copy(data.previous)
  }
  return result
}

// Viewer-oriented geometric face normal in view space (Q2 design §3): matches BVH
// triangle face normal across smooth bevels, curved surfaces, skinning, and negative scales,
// using a scale-invariant relative derivative degeneracy threshold and strictly finite fallbacks
// (never aliasing `normalFlat` under `flatShading`, and guarding zero-length view/smooth normals).
const geomNormalView: N = (Fn as N)((builder: { isFlatShading(): boolean }) => {
  const dPdx: N = positionView.dFdx().toVar()
  const dPdy: N = positionView.dFdy().toVar()
  const rawFlat: N = dPdx.cross(dPdy).toVar()
  const rawLen: N = length(rawFlat).toVar()
  const degThresh: N = max(length(dPdx).mul(length(dPdy)).mul(1e-4), float(1e-12)).toVar()
  const viewDirRaw: N = positionView.negate().toVar()
  const viewLen: N = length(viewDirRaw).toVar()
  const safeViewDir: N = mix(vec3(0, 0, 1), viewDirRaw.div(max(viewLen, float(1e-6))), step(float(1e-6), viewLen)).toVar()
  const flatOriented: N = select(dot(rawFlat, safeViewDir).lessThan(0), rawFlat.negate(), rawFlat)
  let fallbackGeom: N = safeViewDir
  if (!builder.isFlatShading()) {
    const smoothRaw: N = negateOnBackSide(normalViewGeometry).toVar()
    const smoothLen: N = length(smoothRaw).toVar()
    fallbackGeom = mix(safeViewDir, smoothRaw.div(max(smoothLen, float(1e-6))), step(float(1e-6), smoothLen)).toVar()
  }
  return select(rawLen.greaterThan(degThresh), flatOriented.div(max(rawLen, float(1e-12))), fallbackGeom)
})()

// The passes' outputs, static module-level MRTs shared across every pipeline: three keys
// a pass's render state by its MRT node, and the scene's materials outlive a pipeline
// built per picture; a new MRT per picture would leave render objects behind per export.
// Dual prepass MRTs keep `world === null` / WebGL2 at 2 attachments (0 extra bandwidth).
const prepassOutputsBase = mrt({ output: vec4(packNormalToRGB(normalView), roughness), velocity })
const prepassOutputsWithGeom = mrt({
  output: vec4(packNormalToRGB(normalView), roughness),
  velocity,
  geomNormal: vec4(packNormalToRGB(geomNormalView), 1),
})
// On Metal, replaying the very same opaque pass can change the derivatives
// of skinny triangles, affecting both geometric normals and roughness. Write
// the rasterizer's own depth in both passes so visibility is resolved after
// shading. Reconstructing Z from view space would introduce a second rounding.
// three r186 exposes only xy via screenCoordinate. Request its WGSL builtin
// through the same builder so position is declared once. FG requires WebGPU.
// The material still controls depth testing and whether depth is stored.
const rasterDepth = Fn((builder) => {
  const b = builder as unknown as {
    getBuiltin(name: string, property: string, type: string): string
    getType(type: string): string
  }
  return builtin(b.getBuiltin('position', 'fragCoord', b.getType('vec4')) + '.z')
})()
// Within one offscreen shot the camera, pose and transforms are fixed.
// Halton jitter is excluded from motion. Keep the velocity attachment for
// reflection history, but avoid transforming all vertices twice more or
// reading a previous shot's camera. Interactive passes keep real velocity.
const gatherPrepass = mrt({ ...prepassOutputsWithGeom.outputNodes, velocity: vec4(0, 0, 0, 1), depth: rasterDepth })
const lightingOutputs = mrt({ output: outputNode, base: giBase, ambient: giAmbient, envSpec: giEnvSpec })
const gatherLighting = mrt({ ...lightingOutputs.outputNodes, depth: rasterDepth })
// Blended as the picture is: glass writes alpha 0 there, which keeps what is behind it.
for (const outputs of [lightingOutputs, gatherLighting]) {
  for (const name of ['base', 'ambient', 'envSpec']) outputs.setBlendMode(name, outputs.getBlendMode('output'))
}

export function giPassOutputs({ world, tracedShadows, finalGather }: Pick<RealtimeGIOptions, 'world' | 'tracedShadows' | 'finalGather'>) {
  if (world && finalGather) return { prepass: gatherPrepass, lighting: gatherLighting }
  return { prepass: world || tracedShadows ? prepassOutputsWithGeom : prepassOutputsBase, lighting: lightingOutputs }
}

/**
 * A display node set up once (scene-gi-stalls diagnosis, root cause 1). three's set their own materials up anew in
 * every node graph that reads them, and a material set up anew builds its shader again at its next draw: the
 * reflections, read by four nodes, built their 0.6 MB shader three times, some 0.7 s each. What a setup makes does
 * not depend on the graph reading it: a later one gives what the first gave (later: what it gives instead), the
 * materials as they are. A setter that changes what a material bakes in still rebuilds it itself.
 */
function setupOnce<T extends { setup(builder: unknown): N }>(node: T, later?: (builder: unknown) => N): T {
  const first = node.setup.bind(node)
  let made: { out: N } | null = null
  node.setup = (builder: unknown) => {
    if (made) return later ? later(builder) : made.out
    made = { out: first(builder) }
    return made.out
  }
  return node
}

/** convertToTexture, its render-to-texture node set up once: a later graph reading it sets its texture up alone. */
export const textureOf = (n: N, options?: { type?: typeof HalfFloatType; resolutionScale?: number }): N => {
  const t: N = options ? convertToTexture(n, null, null, options) : convertToTexture(n)
  return t.isRTTNode ? setupOnce(t, (builder) => TextureNode.prototype.setup.call(t, builder as never)) : t
}

/**
 * Wraps an `RTTNode` with `Math.max(1, Math.round(scale * size))` sizing (matching
 * `SSRTraceNode`, `TemporalReprojectNode`, and `RecurrentDenoiseNode`) instead of upstream
 * `RTTNode`'s `Math.floor(size * scale)`, which drifts by 1px under odd or fractional DPR
 * (e.g. `837x387 @ 1.5x -> 1255` physical -> `floor = 836` vs `round = 837`).
 * Preserves `HalfFloatType`, `setupOnce`, `setResolutionScale`, and `dispose()`.
 */
export function createRoundedRTT(node: N, initialScale: number): N {
  // Explicit 1x1 dimensions set `autoResize === false` on RTTNode so its base `updateBefore`
  // skips its own `Math.floor` resize while our wrapper sizes the HalfFloat RT via `Math.round`.
  const rttNode: N = convertToTexture(node, 1, 1, { type: HalfFloatType })
  if (!rttNode.isRTTNode) return rttNode
  const wrapped: N = setupOnce(rttNode, (builder) => TextureNode.prototype.setup.call(rttNode, builder as never))
  let scale = initialScale
  const size = new Vector2()
  const origUpdateBefore = wrapped.updateBefore.bind(wrapped)
  wrapped.setResolutionScale = (next: number) => {
    scale = next
    wrapped._resolutionScale = next
    return wrapped
  }
  wrapped.getResolutionScale = () => scale
  wrapped.setSize = (width: number, height: number) => {
    const effectiveWidth = Math.max(1, Math.round(scale * width))
    const effectiveHeight = Math.max(1, Math.round(scale * height))
    if (effectiveWidth !== wrapped.renderTarget.width || effectiveHeight !== wrapped.renderTarget.height) {
      wrapped.renderTarget.setSize(effectiveWidth, effectiveHeight)
      wrapped.textureNeedsUpdate = true
    }
  }
  wrapped.updateBefore = (frame: NodeFrame) => {
    if (wrapped.textureNeedsUpdate === false && wrapped.autoUpdate === false) return
    frame.renderer!.getDrawingBufferSize(size)
    if (size.width > 0 && size.height > 0) {
      wrapped.setSize(size.width, size.height)
    }
    return origUpdateBefore(frame)
  }
  wrapped.setResolutionScale(initialScale)
  return wrapped
}

export function createRoundedSpecInput(node: N, initialScale: number): N {
  return createRoundedRTT(node, initialScale)
}

export type RealtimeGIOptions = {
  /** Only the moving/settling viewport can use screen-space gap evidence. */
  viewport?: boolean
  /** The viewport's, or a picture to keep's: the SSGI's samples, its denoising and the flicker suppression. */
  quality: Quality
  /** The layers the prepass draws: what has a surface. */
  layers: Layers
  /** The layers the lighting pass draws: those and the sky behind them. */
  pictureLayers: Layers
  /**
   * The viewport's helpers (the grid, light icons, camera frustums), drawn by
   * a pass of their own: in the lighting pass they would be in the picture
   * the SSGI and the SSR sample, as light on the surface behind them. None in
   * a picture to keep.
   */
  aside: { color: TextureNode; depth: TextureNode } | null
  /** The fixed-seed noise for the AO's DenoiseNode (sceneRenderer.ts fixedNoise). */
  noise: () => DataTexture
  /**
   * The light whose contact shadows are traced on screen (mainLight), asked
   * every frame: the sun setting or another light taking over changes no
   * pipeline. None, none traced.
   */
  mainLight: () => DirectionalLight | SpotLight | null
  /** The viewport's redraw: a new march for the volumes compiles ahead and draws then (volumes/march.ts). */
  redraw: (() => void) | null
  /**
   * The world-space layer, once it is ready (render/trace/base.ts): the
   * reflections retrace what the screen missed through it. None, three's
   * SSR as before (S1 L1).
   */
  trace: HitShading | null
  /**
   * The probes, once warm (S2 design「合成」): the composite takes their
   * irradiance in place of the environment's where they cover; ambient is the
   * scene's ambient lights as the base's tables last added them up (exposed,
   * L_amb). None, the screen-space indirect light as before (P1). ao, the
   * e2e's S2-U7 comparison alone (gpuTestHooks.probeAO): the probes' light
   * times the SSGI's AO at that radius in metres, contact shadows smaller
   * than a probe cell.
   */
  world: { probes: ProbeNodes; ambient: Color; fill: number; ao?: number | null } | null
  /** Transparent sky/background pass: clears to (0, 0, 0, 0) and uses 4D SharpTRAA. */
  transparent?: boolean
  /** Multi-frame export / render_view SSAA accumulation: bypasses TRAA and temporal specular denoise. */
  accumulate?: boolean
  /** Q1-U2 export reflection strategy (only used when quality === 'final' && accumulate). */
  exportReflectMode?: ExportReflectMode
  /** Resolution scale (effectPixelRatio / pixelRatio) for heavy 1x CSS effects (SSGI, SSR, probeLight, SSS). */
  effectScale?: number
  /**
   * Q4 per-pixel ray-traced shadow mask configuration (realtime_gi final accumulation when trace is ready
   * and device has not latched shadow-mask failure). Independent of `world` (works with probes off).
   */
  finalGather?: { layer: TraceLayer; tables: TraceTables; tier: 'full' | 'proxy' } | null
  tracedShadows?: {
    layer: TraceLayer
    tables: TraceTables
    tier: 'full' | 'proxy'
    binding: TracedShadowBinding
    maskCount?: 1 | 2
  } | null
}

export type RealtimeGI = {
  /** The linear HDR picture, antialiased (viewport) or raw linear for SSAA (export), before depth of field and tone mapping. */
  color: Node<'vec4'>
  /** Opaque surface contributions before display mapping, shared with layered exports. */
  indirectDiffuse: Node<'vec4'>
  indirectSpecular: Node<'vec4'>
  /** The prepass's depth: the depth of field reads it. */
  depth: TextureNode
  /** The scene passes with the layers each draws, to compile for. */
  passes: { node: PassNode; layers: Layers }[]
  /** Frame.ao = false: the AO multiplies by one. */
  aoOn: UniformNode<'float', number>
  /** The reflections' material when they trace, its pipeline watched (SceneGPU.pipelineFailed); null without the layer. */
  traced: object | null
  /** The traced shadow mask material when active, watched independently by SceneGPU.pipelineFailed (J6); null when off. */
  tracedShadow: object | null
  tracedFinalGather: NodeMaterial | null
  tracedFinalGatherFilter: NodeMaterial | null
  setFinalGatherSampleIndex: ((k: number) => void) | null
  gather: FinalGatherNode | null
  gatherFilter: FinalGatherFilterNode | null
  /** Latches the valid zero-based sample index `max(k, 0)` on the traced shadow mask before rendering; null when off. */
  setShadowSampleIndex: ((k: number) => void) | null
  /** The active traced shadow mask node (for diagnostics/e2e); null when off. */
  shadowMask: ShadowMaskNode | null
  /** The world-space reflection cutoff, set to zero during viewport playback. */
  retraceMax: { value: number } | null
  retraceMaxDefault: number
  /** The prepass, its velocity read back by the e2e (SceneRenderer.velocityAt). */
  prepass: PassNode
  /** Updates resolution scale for 1x CSS heavy effects (SSGI, SSR, probeLight, SSS, AO denoise); never touches VolumeNode. */
  setEffectScale(scale: number): void
  /** Explicitly invalidates temporal history (SharpTRAANode + TemporalReprojectNode + RecurrentDenoiseNode) on discrete events. */
  resetHistory(): void
  dispose(): void
}

/**
 * The composite (design「合成」), on linear HDR values. Written with the
 * inputs' own methods only, so the unit test runs it on plain numbers.
 *
 * With the world-space layer (world; S2 design「合成」) the probes' light
 * takes the place of the environment map's irradiance in the material's
 * indirect diffuse light, as far as they cover the point: c (ambient's
 * alpha, giSplit.ts diffuseShare) takes the scene's ambient lights' share
 * (A_light, L_amb through the material) out of the rest (A_env); the probes
 * give kd · c · E / π without the screen's AO, which they need not have
 * (their visibility is their own); the ambient lights keep theirs with the AO
 * and the fill. The SSGI's light is not added: the probes carry the bounces.
 */
export function composite(i: { output: N; base: N; ambient: N; envSpec: N; gi: N; ao: N; contact: N; reflection: N; cover: N; split: N; world?: { probe: N; ambientLight: N; fill: N; probeAO?: N; useSplit?: boolean } }): N {
  // Diffuse colour times (1 − metalness): what the indirect diffuse light is coloured by.
  const kd = i.base.rgb.mul(i.base.a.oneMinus())
  // Direct light and emission: the whole picture without its indirect light.
  const direct = i.output.rgb.sub(i.ambient.rgb).sub(i.envSpec.rgb)
  const lit = direct
    // Contact shadows darken the direct light, where a material was taken apart: mix(1, contact, split).
    .mul(i.contact.sub(1).mul(i.split).add(1))
    .add(i.envSpec.rgb.mul(i.ao).mul(i.cover.oneMinus()))
    .add(i.reflection.mul(i.split))
  if (!i.world) return lit.add(i.ambient.rgb.mul(i.ao)).add(kd.mul(i.gi))
  const { probe, ambientLight, fill, probeAO } = i.world
  const share = kd.mul(i.ambient.a).mul(1 / Math.PI)
  const aLight = share.mul(ambientLight)
  const aEnv = i.ambient.rgb.sub(aLight).max(0)
  const covered = i.world.useSplit ? probe.a.mul(i.split) : probe.a
  const fromProbes = probeAO ? share.mul(probe.rgb).mul(probeAO) : share.mul(probe.rgb)
  // mix(A_env · ao, D_probe, coverage) + A_light · fill · ao
  const diffuse = aEnv.mul(i.ao).mul(covered.oneMinus()).add(fromProbes.mul(covered)).add(aLight.mul(fill).mul(i.ao))
  return lit.add(diffuse)
}

// The viewport has no secondary hit. Search along the projected geometric
// normal in the existing opaque prepass. Only visible, nearly opposing faces
// can bound a slit. Keep the strongest observation, never count it twice.
function viewportGapVisibility(
  depth: N, geom: N, size: N, position: N, normal: N, grazing: N, projection: N, inverse: N,
): N {
  const pitch = spacingOf(0)
  const reach = pitch * PROBE_BIAS_SCALE
  const radius = reach / 4
  const blocked: N = float(0).toVar()
  If(grazing, () => {
    const start = projection.mul(vec4(position, 1)).toVar()
    const direction = projection.mul(vec4(normal, 0)).toVar()
    const axis: N = select(normal.x.abs().greaterThan(normal.y.abs()), vec2(1, 0), vec2(0, 1)).toVar()
    const last = (ivec2 as N)(size).sub(ivec2(1)).toVar()
    const distance: N = float(radius / 2).toVar()
    // Log spacing covers different gap widths without depending on the
    // pixel ratio. Only an opposing normal needs a second depth read.
    Loop(5, () => {
      const clip = start.add(direction.mul(distance)).toVar()
      distance.mulAssign(1.5)
      const sampleUV = clip.xy.div(max(clip.w, 1e-5)).mul(vec2(0.5, -0.5)).add(0.5).toVar()
      const inside = clip.w.greaterThan(0).and(sampleUV.x.greaterThanEqual(0)).and(sampleUV.x.lessThan(1))
        .and(sampleUV.y.greaterThanEqual(0)).and(sampleUV.y.lessThan(1))
      // Interpolate visibility along the dominant projected axis. Filtering
      // depth itself would invent a surface across silhouettes.
      const at = sampleUV.mul(size).sub(axis.mul(0.5)).toVar()
      const t: N = dot(at.sub(floor(at)), axis).toVar()
      const blended: N = float(0).toVar()
      for (let i = 0; i < 2; i++) {
        const pixel: N = (ivec2 as N)(floor(at.add(axis.mul(i)))).clamp(ivec2(0), last).toVar()
        const other: N = unpackRGBToNormal(geom.load(pixel).rgb).toVar()
        const facing: N = dot(normal, other).negate().sub(0.9).div(0.08).clamp(0, 1)
        If(inside.and(facing.greaterThan(0)), () => {
          const d = depth.load(pixel).r.toVar()
          const center = vec2(pixel).add(0.5).div(size)
          const delta: N = (getViewPosition(center, d, inverse) as N).sub(position).toVar()
          const gap: N = dot(delta, normal).toVar()
          const valid = isSurfaceDepth(d).and(gap.greaterThan(0.001)).and(dot(delta, other).lessThan(-0.001))
          const dist2: N = dot(delta, delta).toVar()
          const lateral2 = dist2.sub(gap.mul(gap)).max(0)
          const local = dist2.div(pitch * pitch).clamp(0, 1).oneMinus().div(lateral2.div(reach * reach / 4).add(1))
          const narrow = gap.mul(2 / reach).sub(1).clamp(0, 1).oneMinus()
          // A disk's cosine-weighted solid angle, capped at half the
          // hemisphere because we have no proof beyond this visible patch.
          const fraction: N = float(radius * radius).div(gap.mul(gap).add(2 * radius * radius))
          const amount = fraction.mul(facing).mul(local).mul(narrow)
          blended.addAssign(select(valid, amount.mul(i ? t : t.oneMinus()), float(0)))
        })
      }
      blocked.assign(max(blocked, blended))
    })
  })
  return blocked.oneMinus()
}

/**
 * Builds the `probeLight` fragment node (`<= 6/16` textures): loads same-pixel discrete
 * depth, shading normal, and viewer-oriented geometric face normal (`geomNormal`)
 * from the prepass, reconstructs world-space `(P, n, nGeom, V)`, and evaluates
 * `probeIrradiance(probes, P, nGeom, n, V)`.
 */
export function probeLightFragment(probes: ProbeNodes, depth: N, normalPacked: N, geomNormalPacked: N, camera: Camera, viewport = false): N {
  const projection = viewport && probes.guardPhysicalSky ? uniform(new Matrix4()).onRenderUpdate(() => camera.projectionMatrix) : null
  const projectionInverse = uniform(new Matrix4()).onRenderUpdate(() => camera.projectionMatrixInverse)
  const cameraWorld = uniform(new Matrix4()).onRenderUpdate(() => camera.matrixWorld)
  const at = new Vector3()
  const eye = uniform(new Vector3()).onRenderUpdate(() => at.setFromMatrixPosition(camera.matrixWorld))
  return Fn(() => {
    const uvNode: N = uv()
    const clampNode: N = clamp
    const ivec2Node: N = ivec2
    // Cast TextureSizeNode (uvec2 in TSL) to ivec2 before .toConst() for WebGL2 GLSL ES 3.00 safety.
    const depthSizeI: N = ivec2Node(depth.size()).toConst()
    const depthSizeF: N = vec2(depthSizeI).max(vec2(1)).toConst()
    const maxDepth: N = depthSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()
    const depthCoord: N = clampNode(ivec2Node(floor(uvNode.mul(depthSizeF))), ivec2Node(0), maxDepth).toConst()
    const d: N = depth.load(depthCoord).r.toConst()
    const depthUV: N = vec2(depthCoord).add(0.5).div(depthSizeF).toConst()

    const position: N = getViewPosition(depthUV, d, projectionInverse)
    const P: N = cameraWorld.mul(vec4(position, 1)).xyz.toVar()
    const nSizeI: N = ivec2Node(normalPacked.size()).toConst()
    const maxN: N = nSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()
    const nCoord: N = clampNode(ivec2Node(floor(depthUV.mul(vec2(nSizeI)))), ivec2Node(0), maxN).toConst()
    const nView: N = unpackRGBToNormal(normalPacked.load(nCoord).rgb).toVar()
    const nWorldRaw: N = cameraWorld.mul(vec4(nView, 0)).xyz.toVar()
    const nWorldLen: N = length(nWorldRaw).toVar()
    const n: N = mix(vec3(0, 1, 0), nWorldRaw.div(max(nWorldLen, float(1e-6))), step(float(1e-6), nWorldLen)).toVar()

    const gSizeI: N = ivec2Node(geomNormalPacked.size()).toConst()
    const maxG: N = gSizeI.sub(ivec2Node(1)).max(ivec2Node(0)).toConst()
    const gCoord: N = clampNode(ivec2Node(floor(depthUV.mul(vec2(gSizeI)))), ivec2Node(0), maxG).toConst()
    const gView: N = unpackRGBToNormal(geomNormalPacked.load(gCoord).rgb).toVar()
    const gWorldRaw: N = cameraWorld.mul(vec4(gView, 0)).xyz.toVar()
    const gWorldLen: N = length(gWorldRaw).toVar()
    const gValid: N = step(float(0.05), length(gView)).mul(step(float(1e-6), gWorldLen))
    const nGeom: N = mix(n, gWorldRaw.div(max(gWorldLen, float(1e-6))), gValid).toVar()

    const toEye: N = (eye as N).sub(P).toVar()
    const toEyeLen: N = length(toEye).toVar()
    const V: N = mix(n, toEye.div(max(toEyeLen, float(1e-6))), step(float(1e-6), toEyeLen)).toVar()
    const { pre, coverage } = probeIrradiance(probes, P, nGeom, n, V)
    // Preserve coverage: reducing it here would fill the seam with sky.
    const irradiance = pre.div(max(coverage, 1e-6))
    if (!projection) return select(isSurfaceDepth(d), vec4(irradiance, coverage), vec4(0))
    const cosine: N = dot(nGeom, V)
    const grazing = isSurfaceDepth(d).and(gValid.greaterThan(0)).and(cosine.lessThan(0.5))
    const visibility = viewportGapVisibility(depth, geomNormalPacked, depthSizeF, position, gView, grazing, projection, projectionInverse)
    return select(isSurfaceDepth(d), vec4(irradiance.mul(visibility), coverage), vec4(0))
  })()
}

/**
 * The probes' light on screen (S2 design「屏幕采样 pass」 + Q2 design §3): a pass of its own,
 * sized with `createRoundedRTT` (`Math.round`) to align 1:1 with `specInput` and SSR under
 * fractional DPR (`1.25x`/`1.5x`). Each pixel's point, shading normal, and geometric face
 * normal come from the prepass, producing `vec4(E, coverage)`.
 */
function probeLight(
  world: NonNullable<RealtimeGIOptions['world']>,
  depth: N,
  normalPacked: N,
  geomNormalPacked: N,
  camera: Camera,
  viewport: boolean,
  initialScale: number,
  own: <T extends { dispose(): void }>(n: T) => T,
) {
  const light = probeLightFragment(world.probes, depth, normalPacked, geomNormalPacked, camera, viewport)
  const probe: N = own(createRoundedRTT(light, initialScale))
  return diffuseWorld(world, probe)
}

function diffuseWorld(world: NonNullable<RealtimeGIOptions['world']>, probe: N) {
  const ambient = new Vector3()
  const ambientLight = uniform(new Vector3()).onRenderUpdate(() => ambient.set(world.ambient.r, world.ambient.g, world.ambient.b))
  return { probe, ambientLight, fill: uniform(world.fill) }
}

export function realtimeGI(scene: Scene, camera: Camera, options: RealtimeGIOptions): RealtimeGI {
  installGISplit()
  const disposables: { dispose(): void }[] = []
  const own = <T extends { dispose(): void }>(n: T) => (disposables.push(n), n)
  const persp = camera as PerspectiveCamera

  if (options.trace) own(options.trace)
  const needsGeomNormal = Boolean(options.world || options.tracedShadows)
  const outputs = giPassOutputs(options)
  const prepass = own(pass(scene, camera, { samples: 0 }))
  prepass.transparent = false
  prepass.setLayers(options.layers)
  prepass.setMRT(outputs.prepass)
  // Its output stays three's: PassNode.setup sets it to the renderer's output buffer type (half float) each time it
  // is set up, and an 8-bit output asked for here held for the first draw alone, the materials built for it twice.
  prepass.getTexture('velocity').type = HalfFloatType
  if (needsGeomNormal) prepass.getTexture('geomNormal').type = UnsignedByteType
  const normalPacked: N = prepass.getTextureNode()
  const depth = prepass.getTextureNode('depth')
  const vel: N = prepass.getTextureNode('velocity')
  const geomNormalPacked: N = needsGeomNormal ? prepass.getTextureNode('geomNormal') : null
  // SSGI, SSR and DenoiseNode normalize what they sample; the temporal nodes unpack it themselves.
  const normal: N = sample((uv: N) => unpackRGBToNormal(normalPacked.sample(uv).rgb))

  const shadowMask: ShadowMaskNode | null = options.tracedShadows
    ? own(
        new ShadowMaskNode({
          scene,
          camera,
          pictureLayers: options.pictureLayers,
          layer: options.tracedShadows.layer,
          tables: options.tracedShadows.tables,
          tier: options.tracedShadows.tier,
          depthTex: depth,
          normalPackedTex: normalPacked,
          geomNormalPackedTex: geomNormalPacked,
          maskCount: options.tracedShadows.maskCount,
        }),
      )
    : null

  const lit = own(
    shadowMask && options.tracedShadows
      ? new TracedShadowLightingPass(PassNode.COLOR, scene, camera, { samples: 0 }, options.transparent === true, shadowMask, options.tracedShadows.binding)
      : new GILightingPass(PassNode.COLOR, scene, camera, { samples: 0 }, options.transparent === true),
  )
  lit.setLayers(options.pictureLayers)
  lit.setMRT(outputs.lighting)
  const output: N = lit.getTextureNode('output')
  const base: N = lit.getTextureNode('base')
  const ambient: N = lit.getTextureNode('ambient')
  const envSpec: N = lit.getTextureNode('envSpec')
  // 8 bits a channel, sRGB-encoded: a dark albedo keeps its precision where it carries the probes' light (S2
  // design「合成」, D17), at no more bytes a pixel. The GPU encodes on write and decodes on sampling; the alpha
  // (metalness) stays linear.
  lit.getTexture('base').type = UnsignedByteType
  lit.getTexture('base').colorSpace = SRGBColorSpace

  const final = options.quality === 'final'
  const exportAccumulate = final && options.accumulate === true
  const reflectMode: ExportReflectMode = options.exportReflectMode ?? DEFAULT_EXPORT_REFLECT_MODE
  const initialScale = Math.min(1, Math.max(0.1, options.effectScale ?? 1))
  const world = options.world

  const temporalReprojects: N[] = []
  const scaledDenoisers: N[] = []
  let clearSpecHistory: (() => void) | null = null

  const gather = world && options.finalGather
    ? own(new FinalGatherNode({
        ...options.finalGather, scene, camera, probes: world.probes, fill: world.fill,
        depthTex: depth, normalPackedTex: normalPacked, geomNormalPackedTex: geomNormalPacked,
      }))
    : null
  const gatherFilter = gather ? own(new FinalGatherFilterNode(gather, depth, normalPacked, persp)) : null
  const aoOn = uniform(1)
  let gi: N = null
  let ao: N = float(1)
  let aoBaked: N = null
  let aoFiltered: { node: N; input: N } | null = null
  // Filtered in space with depth and normals, as the AO is; the fixed noise keeps a picture the same every time.
  // A node made into a texture here is freed with the rest; one the display nodes convert themselves would be left behind.
  const filtered = (n: N, scale = 1): { node: N; input: N } => {
    const input: N = own(textureOf(n))
    if (input.isRTTNode) input.setResolutionScale(scale)
    const d: N = own(denoise(input, depth, normal, camera))
    ;(d.noiseNode as { value: DataTexture }).value = own(options.noise())
    return { node: d, input }
  }
  // Flicker suppression weighs bright samples down: steadier while moving, darker highlights in a picture.
  const flicker = final ? 0 : 1
  let indirect: N = vec3(0)
  let indirectInput: N = null
  if (!gather) {
    gi = own(setupOnce(ssgi(output, depth, normal, persp)))
    gi.resolutionScale = initialScale
    // With the probes the SSGI gives the AO alone: its light is not composited (Epic I6, S2 design D10).
    gi.giIntensity.value = world ? 0 : GI_INTENSITY
    if (world?.ao) {
      gi.useScreenSpaceSampling.value = false
      gi.radius.value = world.ao
    }
    gi.sliceCount.value = ssgiQuality[options.quality].slices
    gi.stepCount.value = ssgiQuality[options.quality].steps
    const giAO: N = gi.getTextureNode()
    if (world) {
      // The SSGI's light goes nowhere: no denoising chain for it.
    } else if (final) {
      const f = filtered(vec4(giAO.rgb, 1), initialScale)
      indirectInput = f.input
      indirect = f.node.rgb
    } else {
      const reprojected: N = own(temporalReproject(giAO, depth, normalPacked, vel, camera, { mode: 'diffuse', accumulate: false }))
      const denoised: N = own(recurrentDenoise(reprojected, camera, { depth, normal: normalPacked, raw: giAO, mode: 'diffuse', accumulate: true }))
      reprojected.resolutionScale = initialScale
      denoised.resolutionScale = initialScale
      // raw.a is the AO: it sets the kernel and keeps AO edges.
      denoised.alphaSource = 'ao'
      // The history is last frame's denoised result; the denoiser is the one accumulator.
      reprojected.setHistoryTexture(denoised)
      reprojected.flickerSuppression.value = flicker
      denoised.flickerSuppression.value = flicker
      temporalReprojects.push(reprojected)
      scaledDenoisers.push(denoised)
      indirect = upsampleLowResBilateral(denoised.getTextureNode(), depth).rgb
    }
    // The recurrent denoiser does not give back a denoised AO: the AO is filtered on its own,
    // baked once at effectScale (1x CSS in viewport) so seen & shaded share one lookup instead of
    // running the 16-tap Poisson filter twice at native DPR (also saving 1 texture binding in aerial).
    aoFiltered = filtered(vec4(vec3(giAO.a), 1), initialScale)
    aoBaked = own(textureOf(aoFiltered.node))
    if (aoBaked.isRTTNode) aoBaked.setResolutionScale(initialScale)
    ao = mix(float(1), aoBaked.r, aoOn)
  }

  // Contact shadows from the main light, along its direction (a spot's as if parallel: the rays are short).
  // SSSNode traces maxDistance times light − target, not made a unit: the sun stands 60 m from its target
  // (objects/Lighting.tsx), and its rays would run 6 m. It traces along a stand-in a unit from the origin,
  // set to the main light's direction every frame, which also gives that direction in view space.
  const ray = new RayLight()
  ray.matrixAutoUpdate = false
  const at = new Vector3()
  const to = new Vector3()
  const toLight = uniform(new Vector3())
  const contactOn = uniform(0)
  const shadow: N = own(sss(depth, camera, ray))
  // When SSSNode is skipped for an entire shot (e.g. mainLight covered by ShadowMaskNode or sized light),
  // its internal RenderTarget is never initialized on GPU, so RenderTarget.dispose() won't destroy the
  // 1x1 SSS texture uploaded by composite's updateTexture(). Disposing the texture explicitly is idempotent.
  own({ dispose: () => (shadow.getTextureNode?.()?.value as { dispose?(): void } | null)?.dispose?.() })
  shadow.resolutionScale = initialScale
  const before = shadow.updateBefore.bind(shadow)
  shadow.updateBefore = (frame: unknown) => {
    // A sized main light's shadow is soft already: the screen's trace would lay a hard dark band on it (U4).
    // When traced shadows cover mainLight, suppress duplicate screen contact shadows (Epic J5).
    const main = options.mainLight()
    const traced = main && sizeOf(main) === 0 && !shadowMask?.hasLight(main) ? main : null
    contactOn.value = traced ? 1 : 0
    // Nothing traced: the composite weighs the last trace by zero.
    if (!traced) return undefined
    traced.updateWorldMatrix(true, false)
    traced.target.updateWorldMatrix(true, false)
    at.setFromMatrixPosition(traced.matrixWorld).sub(to.setFromMatrixPosition(traced.target.matrixWorld)).normalize()
    ray.matrixWorld.makeTranslation(at)
    toLight.value.copy(at).transformDirection(camera.matrixWorldInverse)
    return before(frame)
  }
  // A new offset every frame, which TRAA and the accumulation average.
  shadow.useTemporalFiltering = true
  // Only where the main light reaches: the composite darkens all the direct light by it, and a surface turned
  // away from the main light (its rays start inside it) shaded every other light on it in grain, cut off
  // where the rays left the screen (R2 tasks 7.3, the studio set's back wall with the sun behind it).
  const contact: N = mix(float(1), shadow.r, normal.dot(toLight).mul(4).clamp(0, 1).mul(contactOn))

  // Where the prepass saw a surface (not the background), and the lighting pass took a material apart there
  // (its c, above 0: giSplit.ts diffuseShare).
  const opaque = isSurfaceDepth(depth.r).select(1, 0)
  // Keep the same producer in both node graphs so Three schedules it once per frame.
  const probes = world && gatherFilter
    ? { ...diffuseWorld(world, gatherFilter), useSplit: true }
    : world ? { ...probeLight(world, depth, normalPacked, geomNormalPacked, camera, options.viewport === true, initialScale, own), probeAO: world.ao ? ao : undefined } : undefined
  const split = ambient.a.greaterThan(0).select(opaque, 0)
  // What a ray the screen-space march ends on shows, with the layer: the picture as the composite lights it, less
  // the reflections and the environment's specular (S2 tasks 5.2b). The lighting pass's own output has the
  // environment's irradiance and its specular where the composite has the probes' light and the reflections: the
  // sky unoccluded, a room's wall in a mirror brighter than out of it, blue at a grazing view. Its own reflection
  // comes in as before, the hit's last frame's (SSRTraceNode's multi-bounce).
  const seen: N = options.trace ? own(textureOf(composite({ output, base, ambient, envSpec, gi: indirect, ao, contact, reflection: vec3(0), cover: float(1), split, world: probes }))) : output

  const reflected = { stochastic: true, diffuseNode: base, metalnessNode: base.a, roughnessNode: normalPacked.a, camera }
  const retraceMaxDefault = retraceBelow[options.quality]
  const reflect: N = own(setupOnce(options.trace ? ssrTrace(seen, depth, normal, { ...reflected, trace: options.trace, rMax: retraceMaxDefault }) : ssr(output, depth, normal, reflected)))
  reflect.resolutionScale = initialScale

  let reflection: N
  let cover: N
  let specInput: N = null
  if (exportAccumulate) {
    // Export / render_view SSAA (Q1 design「关键机制 2」): bypass RecurrentDenoiseNode 8-tap spatial blur &
    // TemporalReprojectNode. Use fixed RGBA16F rawReflectHistory RT writing (reflect.rgb, RAW_HISTORY_DECAY_ALPHA)
    // so multi-bounce feedback stays positive and bounded while preserving raw reflect.a ray length for cover.
    if (reflectMode !== 'raw-no-bounce') {
      const historyRT = own(new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType }))
      historyRT.texture.name = 'RealtimeGI.rawReflectHistory'
      // Bind the fixed texture reference once before setup() (works for both traced ssrTrace and untraced upstream ssr).
      reflect.setHistory(historyRT.texture, vel)
      const copyMat = own(new NodeMaterial())
      copyMat.name = 'RealtimeGI.rawReflectHistoryCopy'
      copyMat.fog = false
      copyMat.fragmentNode = rawReflectHistoryFragment(texture(reflect.getRenderTarget().texture))
      const copyQuad = new QuadMesh(copyMat)
      copyQuad.name = 'SSR [ RawHistoryCopy ]'
      const origUpdateBefore = reflect.updateBefore.bind(reflect)
      let initialized = false
      clearSpecHistory = () => { initialized = false }
      reflect.updateBefore = (frame: NodeFrame) => {
        const renderer = frame.renderer!
        const size = renderer.getDrawingBufferSize(rawHistorySize)
        const w = Math.max(1, Math.round(reflect.resolutionScale * size.width))
        const h = Math.max(1, Math.round(reflect.resolutionScale * size.height))
        if (!initialized || historyRT.width !== w || historyRT.height !== h) {
          historyRT.setSize(w, h)
          rawHistoryState = RendererUtils.resetRendererState(renderer, rawHistoryState as never)
          renderer.setMRT(null)
          renderer.initRenderTarget(historyRT)
          renderer.setRenderTarget(historyRT)
          renderer.setClearColor(0x000000, 1)
          renderer.clear()
          RendererUtils.restoreRendererState(renderer, rawHistoryState)
          initialized = true
        }
        const res = origUpdateBefore(frame)
        const target = reflect.getRenderTarget()
        if (target.width > 0 && target.height > 0) {
          if (historyRT.width !== target.width || historyRT.height !== target.height) historyRT.setSize(target.width, target.height)
          rawHistoryState = RendererUtils.resetRendererState(renderer, rawHistoryState as never)
          renderer.setMRT(null)
          renderer.setRenderTarget(historyRT)
          copyQuad.render(renderer)
          RendererUtils.restoreRendererState(renderer, rawHistoryState)
        }
        return res
      }
    }
    if (reflectMode === 'spatial-high-rough') {
      const spatialSpec = filtered(vec4(reflect.rgb, 1), 1)
      const spatialSpecBaked: N = own(textureOf(spatialSpec.node))
      reflection = mix(reflect.rgb, spatialSpecBaked.rgb, smoothstep(HIGH_ROUGH_SPATIAL_START, HIGH_ROUGH_SPATIAL_END, normalPacked.a))
    } else {
      reflection = reflect.rgb
    }
    cover = reflect.a.lessThan(MISSED).select(1, 0)
  } else {
    // Merge envSpec * ao (and rough glossy probe fallback when probes are active) into SSR miss pixels
    // at 1x CSS BEFORE TemporalReprojectNode + RecurrentDenoiseNode (HalfFloatType preserves r.a = 1e4
    // miss sentinel; Math.round sizing matches SSR & both denoisers under odd/fractional DPR;
    // SSRTraceNode stays untouched at 16/16 textures).
    const reflectTex: N = reflect.getTextureNode()
    const glossy: MergeGlossyOptions | null =
      world && probes && !(gpuTestHooks as { probeDisableRoughFallback?: boolean }).probeDisableRoughFallback
        ? {
            probes: world.probes,
            probeLight: gatherFilter?.outputTextureNode ?? probes.probe,
            aoBaked,
            aoOn,
            depth,
            normalPacked,
            geomNormalPacked,
            base,
            camera,
            minRoughness: retraceMaxDefault,
          }
        : null
    specInput = own(createRoundedSpecInput(mergeReflectWithEnv(reflectTex, envSpec, ao, glossy), initialScale))

    const specReprojected: N = own(temporalReproject(specInput, depth, normalPacked, vel, camera, { mode: 'specular', accumulate: false }))
    const specDenoised: N = own(
      recurrentDenoise(specReprojected, camera, {
        depth,
        normal: normalPacked,
        raw: specInput,
        metalRoughness: sample((u: N) => vec2(base.sample(u).a, normalPacked.sample(u).a)),
        mode: 'specular',
        accumulate: true,
      }),
    )
    specReprojected.resolutionScale = initialScale
    specDenoised.resolutionScale = initialScale
    specDenoised.alphaSource = 'raylength'
    // Multi-bounce: the reflection reads last frame's.
    reflect.setHistory(specDenoised, vel)
    specReprojected.setHistoryTexture(specDenoised)
    specReprojected.flickerSuppression.value = flicker
    specDenoised.flickerSuppression.value = flicker
    temporalReprojects.push(specReprojected)
    scaledDenoisers.push(specDenoised)
    const specHistory = attachSpecHistoryGuard(reflect, specDenoised)
    clearSpecHistory = specHistory.markClear
    // Edge-safe depth-aware upsample of low-res denoised rough specular back to native DPR:
    // smooth specDenoised uses depth-weighted 2x2 bilateral upsampling (zero silhouette/sky bleed);
    // traced mirrors keep discrete nearest-depth upsampledReflect so ray length vs 1e4 is never blended.
    const upsampledSpecDenoised: N = upsampleLowResBilateral(specDenoised.getTextureNode(), depth)
    if (options.trace) {
      // A mirror's reflection is left out of the denoiser where the layer draws (S1 design A11): its lobe has little
      // noise to filter, while the spatial filter's radius has a floor (√roughness at least 0.01) and grows with the
      // ray's length, so a retraced ray's mirror took eight taps from up to some 7 pixels off, other objects' colours
      // among them. The denoiser's temporal accumulation goes with it (specDenoised is both): a mirror's edges are
      // antialiased by the TRAA alone. Up to MIRROR_ROUGHNESS this frame's colour, faded into the denoised one by
      // twice that. Mirror misses still take envSpec * ao via (1 - rawCover), while rough surfaces (m -> 1) already
      // carry denoised envSpec * ao inside specDenoised so cover -> 1 preserves exact energy conservation.
      const upsampledReflect: N = upsampleLowResReflect(reflectTex, depth)
      const m: N = smoothstep(MIRROR_ROUGHNESS, MIRROR_ROUGHNESS * 2, normalPacked.a)
      const rawCover: N = upsampledReflect.a.lessThan(MISSED).select(float(1), float(0))
      reflection = mix(upsampledReflect.rgb, upsampledSpecDenoised.rgb, m)
      cover = mix(rawCover, float(1), m)
    } else {
      reflection = upsampledSpecDenoised.rgb
      cover = float(1)
    }
  }

  if (gpuTestHooks.fgPassOrderLog) {
    const watch = (label: string, node: N) => {
      if (!node?.updateBefore) return
      const update = node.updateBefore.bind(node)
      node.updateBefore = (frame: NodeFrame) => {
        const stats = frame.renderer?.info.render
        const triangles = stats?.triangles ?? 0
        const draws = stats?.drawCalls ?? 0
        const result = update(frame)
        if (typeof frame.frameId === 'number') {
          gpuTestHooks.fgPassOrderLog?.push({ label, frameId: frame.frameId, triangles: (stats?.triangles ?? 0) - triangles, draws: (stats?.drawCalls ?? 0) - draws })
        }
        return result
      }
    }
    watch('prepass', prepass)
    watch('lit', lit)
    watch('shadowMask', shadowMask)
    watch('finalGather', gather)
    watch('finalGatherFilter', gatherFilter)
    if (options.trace) watch('seen', seen)
    watch('ssrTrace', reflect)
    watch('ssgi', gi)
    if (!gather) watch('probeLight', probes?.probe)
  }

  const shaded = composite({ output, base, ambient, envSpec, gi: indirect, ao, contact, reflection, cover, split, world: probes })
  // Split the actual light integral. In particular the world-space diffuse
  // term already includes ambient fill and replaces screen-space irradiance.
  const specular = envSpec.rgb.mul(ao).mul(cover.oneMinus()).add(reflection.mul(split))
  const direct = output.rgb.sub(ambient.rgb).sub(envSpec.rgb).mul(contact.sub(1).mul(split).add(1))
  // The fog as three's rangeFogFactor has it, by the view depth of the opaque surface: glass takes the fog of
  // what is behind it. The background has none, as in three, where the sky box is too near for the fog.
  // Then the aerial perspective (W4, world/atmosphere/aerial.ts), likewise by the opaque surface.
  const { fog } = lit
  const cameraNear = uniform(0).onRenderUpdate(() => persp.near)
  const cameraFar = uniform(0).onRenderUpdate(() => persp.far)
  const haze = smoothstep(fog.near, fog.far, rawDepthToViewZ(depth.r, cameraNear, cameraFar).negate()).mul(fog.on).mul(opaque)
  const foggedLinear: N = mix(shaded, fog.color.mul(output.a), haze)
  const aerial: N = aerialBehind(vec4(foggedLinear, output.a), depth, camera)
  // The volumes after the lighting pass, which draws the shadow maps they read (same fixed noise: an export needs no settled frames).
  // With the helpers over it, over the picture so far as a texture of its own: in the one pass, its textures, the
  // volumes' and the helpers' were 17, over WebGPU's 16 a stage, and the viewport drew nothing. An export has no helpers.
  // VolumeNode keeps its own 0.5 / dpr half-CSS resolution baseline untouched.
  let picture: N = applyVolumes(options.aside ? own(textureOf(aerial)) : aerial, depth, camera, own(new VolumeNode(depth, camera, [output], options.redraw)))
  if (options.aside) {
    // Premultiplied, in front of the opaque scene as one pass's depth test would have it; over glass always.
    const { color: over, depth: overDepth } = options.aside
    const front: N = isNearerOrEqual(overDepth.r, depth.r).select(1, 0)
    const overAlpha: N = over.a.mul(front)
    picture = vec4(picture.rgb.mul(overAlpha.oneMinus()).add(over.rgb.mul(front)), mix(picture.a, float(1), overAlpha))
  }

  let sharpAA: ReturnType<typeof sharpTRAA> | null = null
  let color: N
  if (exportAccumulate) {
    // Export / render_view SSAA bypasses TRAA completely and never accesses _previousDepthNode.
    color = picture
  } else {
    sharpAA = own(sharpTRAA(own(textureOf(picture)), depth, vel, camera, options.transparent === true))
    // SharpTRAANode inherits TRAANode's stand-in for the previous depth, drawn with on the first frame and then replaced: dispose() leaves it.
    own((sharpAA as unknown as { _previousDepthNode: { value: { dispose(): void } } })._previousDepthNode.value)
    color = sharpAA
  }

  return {
    color,
    indirectDiffuse: vec4(shaded.sub(direct).sub(specular).max(0).mul(haze.oneMinus()).mul(split), 0),
    indirectSpecular: vec4(specular.max(0).mul(haze.oneMinus()).mul(split), 0),
    depth,
    passes: [
      { node: lit, layers: options.pictureLayers },
      { node: prepass, layers: options.layers },
    ],
    aoOn,
    // Our fork's own material (nodes/SSRTraceNode.js), not upstream's API.
    traced: options.trace ? (reflect as unknown as { _ssrMaterial: object })._ssrMaterial : null,
    tracedShadow: shadowMask ? shadowMask.material : null,
    tracedFinalGather: gather?.material ?? null,
    tracedFinalGatherFilter: gatherFilter?.material ?? null,
    gather,
    gatherFilter,
    setFinalGatherSampleIndex: gather ? (k: number) => gather.setSampleIndex(k) : null,
    setShadowSampleIndex: shadowMask ? (k: number) => shadowMask.setSampleIndex(k) : null,
    shadowMask,
    retraceMax: options.trace ? (reflect as unknown as { rMax: { value: number } }).rMax : null,
    retraceMaxDefault,
    prepass,
    setEffectScale(scale: number) {
      const clamped = Math.min(1, Math.max(0.1, scale))
      if (gi) gi.resolutionScale = clamped
      reflect.resolutionScale = clamped
      shadow.resolutionScale = clamped
      for (const r of temporalReprojects) r.resolutionScale = clamped
      for (const d of scaledDenoisers) d.resolutionScale = clamped
      if (probes?.probe?.isRTTNode) probes.probe.setResolutionScale(clamped)
      if (aoFiltered?.input?.isRTTNode) aoFiltered.input.setResolutionScale(clamped)
      if (aoBaked?.isRTTNode) aoBaked.setResolutionScale(clamped)
      if (indirectInput?.isRTTNode) indirectInput.setResolutionScale(clamped)
      if (specInput?.isRTTNode) specInput.setResolutionScale(clamped)
    },
    resetHistory() {
      sharpAA?.resetHistory()
      // Both export modes have a stochastic sequence independent of NodeFrame.
      if (exportAccumulate) reflect._noiseIndex.value = 0
      clearSpecHistory?.()
      for (const r of temporalReprojects) r.resetHistory()
    },
    dispose() {
      for (const d of disposables) d.dispose()
    },
  }
}
