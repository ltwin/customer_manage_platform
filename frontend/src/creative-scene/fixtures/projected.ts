import { Vector3 } from 'three'
import type { aperture } from './catalog.ts'
// Diffuse incident irradiance per unit luminance. Project the aperture onto
// the unit sphere, clip it to the front of the flat receiver and integrate
// the edge vectors. A disc uses a 64-gon. No point-source singularity.
type Face = ReturnType<typeof aperture>
export function projected(face: Face, center: Vector3, x: Vector3, y: Vector3, normal: Vector3) {
  const count = face.shape === 'octagon' ? 8 : face.shape === 'ellipse' ? 64 : 4
  const r = face.shape === 'ellipse' ? 1 : 1 / Math.cos(Math.PI / count)
  const polygon: Vector3[] = []
  const start = Math.PI / count
  let prev: Vector3 | undefined
  for (let i = 0; i <= count; i++) {
    const angle = start + (2 * Math.PI * i) / count
    const p = center
      .clone()
      .addScaledVector(x, 0.5 * r * face.width * Math.cos(angle))
      .addScaledVector(y, 0.5 * r * face.height * Math.sin(angle))
    if (prev) {
      const a = normal.dot(prev),
        b = normal.dot(p)
      if (a > 0) polygon.push(prev)
      if (a > 0 !== b > 0) polygon.push(prev.clone().lerp(p, a / (a - b)))
    }
    prev = p
  }
  if (polygon.length < 3) return 0
  const cross = new Vector3()
  let sum = 0
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i],
      b = polygon[(i + 1) % polygon.length]
    const s = cross.crossVectors(a, b).length()
    if (s > 1e-14) sum += (normal.dot(cross) * Math.atan2(s, a.dot(b))) / s
  }
  return Math.min(Math.PI, Math.abs(sum) * 0.5)
}
export const faceArea = (face: Face) =>
  face.width *
  face.height *
  (face.shape === 'ellipse' ? Math.PI / 4 : face.shape === 'octagon' ? 2 * (Math.SQRT2 - 1) : 1)
