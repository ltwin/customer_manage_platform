import { Fn, float, perspectiveDepthToViewZ } from 'three/tsl'
import type { Node } from 'three/webgpu'

// Unified depth semantics for the real-time GI pipeline (Q1 scene-gi-sharpness-aa,
// design「领域模型与业务规则 2」; prepares for Q3/Q4 Reversed-Z):
//
// Three distinct roles — never conflate them:
//   1. `rawDepth`       : raw value sampled directly from a hardware depth texture in [0, 1].
//   2. `nearer-compare` : foreground/background test (`isSurfaceDepth`) and occlusion ordering
//                         (`isNearerOrEqual`). Avoid bare `depth < 1` or `a <= b` in callers.
//   3. `viewZ`          : negative camera-space Z (`rawDepthToViewZ`), delegated straight to
//                         three r186's `perspectiveDepthToViewZ`, which already adapts to
//                         `builder.renderer.reversedDepthBuffer`.
//
// WARNING: Never pre-invert `rawDepth` before calling `rawDepthToViewZ`, and NEVER pass the
// locally normalized depth returned by `TAAUtils.sampleCurrentDepth` into `rawDepthToViewZ`
// (that helper flips reversed depth to [0, 1] forward convention solely for local min/max sorting).

/* eslint-disable @typescript-eslint/no-explicit-any -- three r186 TSL Fn builders use loose node typings */
type N = any

export type DepthNodeInput = Node<'float'> | number

const isSurfaceDepthFn = /*@__PURE__*/ Fn(([rawDepth]: [N], builder: { renderer?: { reversedDepthBuffer?: boolean } }) => {
  const d = float(rawDepth)
  return builder.renderer?.reversedDepthBuffer === true ? d.greaterThan(0) : d.lessThan(1)
})

const isNearerOrEqualFn = /*@__PURE__*/ Fn(([a, b]: [N, N], builder: { renderer?: { reversedDepthBuffer?: boolean } }) => {
  const da = float(a)
  const db = float(b)
  return builder.renderer?.reversedDepthBuffer === true ? da.greaterThanEqual(db) : da.lessThanEqual(db)
})

/**
 * Returns a boolean TSL node that is true when `rawDepth` belongs to a drawn surface
 * (not the far-plane background clear value: `< 1` in forward depth, `> 0` in reversed depth).
 */
export function isSurfaceDepth(rawDepth: DepthNodeInput): Node<'bool'> {
  return isSurfaceDepthFn(rawDepth as N) as unknown as Node<'bool'>
}

/**
 * Returns a boolean TSL node that is true when raw device depth `a` is nearer to the camera
 * than or equal to raw device depth `b` (`a <= b` in forward depth, `a >= b` in reversed depth).
 */
export function isNearerOrEqual(a: DepthNodeInput, b: DepthNodeInput): Node<'bool'> {
  return isNearerOrEqualFn(a as N, b as N) as unknown as Node<'bool'>
}

/**
 * Converts a raw hardware perspective depth value in [0, 1] to camera-space viewZ (negative in
 * front of the camera) by delegating directly to three r186's `perspectiveDepthToViewZ`.
 *
 * Do NOT pre-invert `rawDepth` for reversed depth, and do NOT pass `TAAUtils.sampleCurrentDepth`
 * outputs (which are locally normalized to forward depth for sorting) into this function.
 */
export function rawDepthToViewZ(rawDepth: DepthNodeInput, near: DepthNodeInput, far: DepthNodeInput): Node<'float'> {
  return perspectiveDepthToViewZ(rawDepth as N, near as N, far as N) as unknown as Node<'float'>
}
