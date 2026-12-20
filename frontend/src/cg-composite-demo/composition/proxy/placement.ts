import { Matrix4, Vector3, type BufferGeometry } from 'three'
import type { Area } from '../../shot.ts'

// Unit square -> registered card (a projective quad in owner space).
// The fourth coordinate keeps the perspective of a tilted photo plane.
export type Placement = {
  // A rigid edit carries the previous local corrections with it. Consecutive
  // rigid gestures share one matrix until another pin edit intervenes.
  prior?: { placement?: Placement; pins: import('./model.ts').Handle[] }
  originalSeat?: boolean
  matrix: number[]
  plane: number[]
  unit: number
  eye?: number[]
  anchor: number
  seated: boolean
  bounds: Area
}
export function binding(
  card: BufferGeometry,
  bounds: Area,
  eye: number[] | undefined,
  support: { anchor: number; seated: boolean },
  matrix: Matrix4,
): Placement {
  const a = card.getAttribute('position'),
    n = Math.sqrt(a.count)
  const at = (i: number) => new Vector3().fromBufferAttribute(a, i)
  const origin = at(0),
    x = at(n - 1),
    y = at(a.count - n),
    end = at(a.count - 1)
  const u = x.clone().sub(origin),
    v = y.clone().sub(origin)
  const z = v.clone().cross(u).normalize()
  const weight = (p: Vector3, q: Vector3) => p.clone().cross(q).dot(z)
  const s = x.clone().sub(end),
    t = y.clone().sub(end),
    gap = end.clone().add(origin).sub(x).sub(y)
  const g = weight(gap, t) / weight(s, t),
    h = weight(s, gap) / weight(s, t)
  const plane = new Matrix4()
    .makeBasis(u.addScaledVector(x, g), v.addScaledVector(y, h), z)
    .setPosition(origin)
  plane.elements[3] = g
  plane.elements[7] = h
  const mid = (n - 1) / 2
  const unit = Math.min(
    at(mid * n).distanceTo(at(mid * n + n - 1)),
    at(mid).distanceTo(at(a.count - 1 - mid)),
  )
  if (!Number.isFinite(plane.determinant()) || Math.abs(plane.determinant()) < 1e-14 || !unit)
    throw Error('主体平面太小，无法变换代理')
  return { matrix: matrix.toArray(), plane: plane.toArray(), eye, unit, bounds, ...support }
}
// Undo the bind-eye projection, apply the rigid edit, then reproject. All
// consumers (including scissors, pin edits and GLB export) see the same pose.
export function reposition(values: Float32Array, b: Placement, crop: Area) {
  const plane = new Matrix4().fromArray(b.plane),
    inverse = plane.clone().invert()
  const z = new Vector3().setFromMatrixColumn(plane, 2),
    base = new Vector3().setFromMatrixPosition(plane)
  const eye = b.eye && new Vector3().fromArray(b.eye)
  const d = eye ? z.dot(eye.clone().sub(base)) : 0
  const edit = new Matrix4().fromArray(b.matrix),
    p = new Vector3()
  const scale = Math.min(crop.width, crop.height) / Math.min(b.bounds.width, b.bounds.height)
  for (let i = 0; i < values.length; i += 3) {
    const x = (crop.x - b.bounds.x + values[i] * crop.width) / b.bounds.width
    const y = (crop.y - b.bounds.y + values[i + 1] * crop.height) / b.bounds.height
    p.set(x, y, 0).applyMatrix4(plane)
    const depth = b.unit * (values[i + 2] * scale - b.anchor)
    if (eye && Math.abs(d) > b.unit * 0.1) p.lerp(eye, Math.min(0.95, depth / d))
    else p.addScaledVector(z, depth)
    if (b.seated && p.y < 0) p.y = 0
    p.applyMatrix4(edit)
    const dz = z.dot(p) - z.dot(base)
    if (eye && Math.abs(d) > b.unit * 0.1) {
      if (dz / d >= 0.95) throw Error('部件过于靠近绑定镜头，请减小位移')
      p.lerp(eye, -dz / (d - dz))
    } else p.addScaledVector(z, -dz)
    p.applyMatrix4(inverse)
    values[i] = (p.x * b.bounds.width + b.bounds.x - crop.x) / crop.width
    values[i + 1] = (p.y * b.bounds.height + b.bounds.y - crop.y) / crop.height
    values[i + 2] = (dz / b.unit + b.anchor) / scale
  }
}
