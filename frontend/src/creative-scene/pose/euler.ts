import { Euler, MathUtils, Matrix4, Quaternion } from 'three'

export function quatToEulerDeg(q: readonly number[]): [number, number, number] {
  const m = new Matrix4().makeRotationFromQuaternion(new Quaternion().fromArray(q).normalize()).elements
  // Matrix columns for XYZ. atan2 retains the small distance to the singularity
  // even when asin would round its input to ±1.
  const cosY = Math.hypot(m[0], m[4])
  const y = Math.atan2(m[8], cosY)
  // Below this, the small matrix entries lose precision to cancellation.
  const regular = cosY > 1e-8
  const x = regular ? Math.atan2(-m[9], m[10]) : Math.atan2(m[6], m[5])
  const z = regular ? Math.atan2(-m[4], m[0]) : 0
  return [MathUtils.radToDeg(x), MathUtils.radToDeg(y), MathUtils.radToDeg(z)]
}

export function formatDeg(deg: number): string {
  const text = deg.toFixed(1)
  return text === '-0.0' ? '0.0' : text
}

export function eulerDegToQuat([x, y, z]: readonly number[]): number[] {
  const r = MathUtils.degToRad
  // Preview uses full precision. The pose and key stores quantize on write.
  return new Quaternion().setFromEuler(new Euler(r(x), r(y), r(z), 'XYZ')).toArray()
}

export function clampHipsPosition([x, y, z]: readonly number[]): [number, number, number] {
  return [MathUtils.clamp(x, -100, 100), MathUtils.clamp(y, -100, 100), MathUtils.clamp(z, -100, 100)]
}

export const boneRotationMergeKey = (objectID: string, bone: string, frame: number) =>
  `${objectID}:pose.${bone}.rotation:${frame}`
export const hipsPositionMergeKey = (objectID: string, frame: number) =>
  `${objectID}:pose.hips.position:${frame}`
