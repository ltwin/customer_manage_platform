import { Matrix4 } from 'three'
import { velocity } from 'three/tsl'

// Deterministic sub-pixel jitter for multi-frame export & render_view SSAA
// (Q1 scene-gi-sharpness-aa, design「关键机制 1」).
//
// Applied synchronously around RenderPipeline.render() in try/finally rather
// than via EventNode / viewOffsetOwner hooks so the cold first frame never
// misses jitter registration and cleanup always runs even on render failure.

/** Computes the 1-based radical-inverse Halton value in (0, 1) for a positive integer index and base. */
export function halton(index: number, base: number): number {
  let i = Math.floor(index)
  let fraction = 1
  let result = 0
  while (i > 0) {
    fraction /= base
    result += fraction * (i % base)
    i = Math.floor(i / base)
  }
  return result
}

/** Deterministic 64-point Halton(2, 3) sub-pixel offsets in [-0.5, +0.5) pixels. */
export const HALTON_64: readonly (readonly [number, number])[] = Object.freeze(
  Array.from({ length: 64 }, (_, i) => Object.freeze([halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5] as const)),
)

/** Minimal camera contract needed for sub-pixel view-offset jittering. */
export interface JitterableCamera {
  projectionMatrix: Matrix4
  updateProjectionMatrix(): void
  setViewOffset(fullWidth: number, fullHeight: number, x: number, y: number, width: number, height: number): void
  clearViewOffset(): void
}

/** Minimal velocity-node contract matching three/tsl's `velocity.setProjectionMatrix`. */
export interface VelocityProjectionTarget {
  setProjectionMatrix(projection: Matrix4 | null): void
}

/** Returns the deterministic Halton(2, 3) sub-pixel offset in [-0.5, +0.5) for a sample index. */
export function halton64Offset(sampleIndex: number): readonly [number, number] {
  const n = HALTON_64.length
  const idx = ((Math.trunc(sampleIndex) % n) + n) % n
  return HALTON_64[idx]
}

/**
 * Synchronously wraps an export / render_view draw with a deterministic Halton(2, 3)
 * camera sub-pixel offset while preserving the unjittered projection matrix for
 * `velocity.setProjectionMatrix(...)`.
 *
 * - When `sampleIndex < 0` (warmup/settle frames before `k = 0`), executes `fn()`
 *   directly without jittering the camera or overriding the velocity projection.
 * - When `sampleIndex >= 0`, updates the camera projection, saves the unjittered
 *   matrix, installs it on `velocityTarget`, applies `camera.setViewOffset`, runs
 *   `fn()`, and ALWAYS restores `camera.clearViewOffset()` and
 *   `velocityTarget.setProjectionMatrix(null)` in `finally`.
 */
export function withExportJitter<T>(
  camera: JitterableCamera,
  width: number,
  height: number,
  sampleIndex: number,
  fn: () => T,
  velocityTarget: VelocityProjectionTarget = velocity,
): T {
  if (sampleIndex < 0 || !(width > 0 && height > 0)) return fn()

  const [jx, jy] = halton64Offset(sampleIndex)
  camera.updateProjectionMatrix()
  const unjittered = new Matrix4().copy(camera.projectionMatrix)

  try {
    velocityTarget.setProjectionMatrix(unjittered)
    camera.setViewOffset(width, height, jx, jy, width, height)
    return fn()
  } finally {
    try {
      camera.clearViewOffset()
    } finally {
      velocityTarget.setProjectionMatrix(null)
    }
  }
}
