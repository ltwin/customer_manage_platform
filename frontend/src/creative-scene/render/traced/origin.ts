import { Matrix4, Vector3, type Camera } from 'three'
import * as tsl from 'three/tsl'
import type { TSLNode } from '../../materials/patterns.ts'
import { isSurfaceDepth } from '../depth.ts'

// Shared per-pixel prepass surface reconstruction (Q4 design §3.1, reused by Q5 Final Gather):
// reconstructs pixel-center world position P, smooth shading normal n, geometric face normal nGeom,
// view vector V, and tier-appropriate lifted ray origin along nGeom using Forward-Z depth.ts.

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const { clamp, float, floor, getViewPosition, ivec2, length, max, mix, step, uniform, unpackRGBToNormal, vec2, vec3, vec4 } = T

/** Minimum ray-origin lift along geometric face normal for Tier-1 original BVH (1 mm). */
export const LIFT_FLOOR_FULL = 1e-3
/** Minimum ray-origin lift along geometric face normal for Tier-2 proxy BVH (3 mm, Q3 U7 locked). */
export const LIFT_FLOOR_PROXY = 3e-3
/** Distance-proportional float-precision margin added to ray-origin lift. */
export const LIFT_REL_SCALE = 1e-5

/** Tier-specific minimum ray-origin lift in metres (Q3 U7). */
export function liftFloorFor(tier: 'full' | 'proxy'): number {
  return tier === 'proxy' ? LIFT_FLOOR_PROXY : LIFT_FLOOR_FULL
}

export type OriginInput = {
  depthTex: TSLNode
  normalPackedTex: TSLNode
  geomNormalPackedTex: TSLNode
  camera: Camera
  tier: 'full' | 'proxy'
}

export type ReconstructedSurface = {
  /** Clamped integer pixel coordinate in target pixel space. */
  coord: TSLNode
  /** Raw Forward-Z prepass depth at pixel center. */
  depth: TSLNode
  /** TSL bool: true when pixel hits a raster surface (not sky/background). */
  surface: TSLNode
  /** Reconstructed world-space surface position at pixel center. */
  P: TSLNode
  /** Unit smooth shading normal in world space (material-bumped). */
  n: TSLNode
  /** Unit viewer-oriented geometric face normal in world space (falls back to n if degenerate). */
  nGeom: TSLNode
  /** Unit view direction from P toward camera eye. */
  V: TSLNode
  /** Distance from camera eye to P in metres. */
  viewDist: TSLNode
  /** Ray origin lifted along nGeom by tier-aware margin to avoid self-intersection. */
  lifted: TSLNode
}

/**
 * Builds a reusable per-pixel surface reconstructor from prepass attachments.
 * `projectionMatrixInverse` and `matrixWorld` update automatically via `.onRenderUpdate`
 * so per-frame export subpixel jitter (`withExportJitter`) stays aligned without shader rebuilds.
 */
export function createOriginReconstructor(input: OriginInput) {
  const { depthTex, normalPackedTex, geomNormalPackedTex, camera, tier } = input
  const projectionInverse = (uniform as unknown as (v: Matrix4) => TSLNode & { onRenderUpdate(fn: () => Matrix4): TSLNode })(new Matrix4()).onRenderUpdate(
    () => camera.projectionMatrixInverse,
  )
  const cameraWorld = (uniform as unknown as (v: Matrix4) => TSLNode & { onRenderUpdate(fn: () => Matrix4): TSLNode })(new Matrix4()).onRenderUpdate(
    () => camera.matrixWorld,
  )
  const eyePos = new Vector3()
  const eye = (uniform as unknown as (v: Vector3) => TSLNode & { onRenderUpdate(fn: () => Vector3): TSLNode })(eyePos).onRenderUpdate(() =>
    eyePos.setFromMatrixPosition(camera.matrixWorld),
  )
  const liftFloor = liftFloorFor(tier)

  /**
   * Reconstructs world-space surface properties at `pixelCoord` within a pass of `targetSizeI`.
   * All returned fields are materialised via `.toVar()` / `.toConst()` before any downstream `If`
   * branch (avoiding TSL lazy hoisting inside conditional blocks).
   */
  function reconstructAt(pixelCoord: TSLNode, targetSizeI: TSLNode): ReconstructedSurface {
    const sizeF = vec2(targetSizeI).max(vec2(1)).toConst()
    const maxTarget = targetSizeI.sub(ivec2(1)).max(ivec2(0)).toConst()
    const coord = clamp(pixelCoord, ivec2(0), maxTarget).toConst()
    const centerUV = vec2(coord).add(0.5).div(sizeF).toConst()

    // Cast TextureSizeNode (uvec2) to ivec2 before .toConst() for WebGPU + WebGL2 safety.
    const dSizeI = ivec2(depthTex.size()).toConst()
    const dSizeF = vec2(dSizeI).max(vec2(1)).toConst()
    const dMax = dSizeI.sub(ivec2(1)).max(ivec2(0)).toConst()
    const dCoord = clamp(ivec2(floor(centerUV.mul(dSizeF))), ivec2(0), dMax).toConst()
    const depth = depthTex.load(dCoord).r.toConst()
    const depthUV = vec2(dCoord).add(0.5).div(dSizeF).toConst()

    const surface = (isSurfaceDepth(depth) as unknown as TSLNode).toVar()

    const P = cameraWorld.mul(vec4(getViewPosition(depthUV, depth, projectionInverse), 1)).xyz.toVar()
    const toEye = eye.sub(P).toVar()
    const viewDist = length(toEye).toVar()
    const V = mix(vec3(0, 1, 0), toEye.div(max(viewDist, float(1e-6))), step(float(1e-6), viewDist)).toVar()

    const nSizeI = ivec2(normalPackedTex.size()).toConst()
    const nCoord = clamp(ivec2(floor(depthUV.mul(vec2(nSizeI)))), ivec2(0), nSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
    const nView = unpackRGBToNormal(normalPackedTex.load(nCoord).rgb).toVar()
    const nWorldRaw = cameraWorld.mul(vec4(nView, 0)).xyz.toVar()
    const nLen = length(nWorldRaw).toVar()
    const n = mix(vec3(0, 1, 0), nWorldRaw.div(max(nLen, float(1e-6))), step(float(1e-6), nLen)).toVar()

    const gSizeI = ivec2(geomNormalPackedTex.size()).toConst()
    const gCoord = clamp(ivec2(floor(depthUV.mul(vec2(gSizeI)))), ivec2(0), gSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
    const gView = unpackRGBToNormal(geomNormalPackedTex.load(gCoord).rgb).toVar()
    const gWorldRaw = cameraWorld.mul(vec4(gView, 0)).xyz.toVar()
    const gLen = length(gWorldRaw).toVar()
    const gValid = step(float(0.05), length(gView)).mul(step(float(1e-6), gLen))
    const nGeom = mix(n, gWorldRaw.div(max(gLen, float(1e-6))), gValid).toVar()

    const lift = max(float(liftFloor), viewDist.add(length(P)).mul(LIFT_REL_SCALE)).toVar()
    const lifted = P.add(nGeom.mul(lift)).toVar()

    return { coord, depth, surface, P, n, nGeom, V, viewDist, lifted }
  }

  return { reconstructAt }
}
