import { BufferAttribute, BufferGeometry, Vector3, type PerspectiveCamera } from 'three'
import type { SceneObject } from '../../../creative-scene/api.ts'
import { worldOf } from '../../../creative-scene/state/world.ts'
import type { ElementImage, Entry } from '../document.ts'
import { elementGeometry } from '../geometry.ts'
import { mappedPoints } from './match.ts'
import type { Part, Rig } from './model.ts'

export function activeRig(e: Entry) {
  const s = e.subject
  return s?.proxyMode === 'mesh' && s.rig?.parts.some((p) => p.enabled) ? s.rig : undefined
}
// Bypassing a model changes only the geometry source. An implicit source
// stays implicit so linked scene objects retain their per-lamp fallback.
export function enableModel(entry: Entry, enabled: boolean): Entry {
  const s = entry.subject
  if (!s?.rig?.parts.some((p) => p.enabled)) throw Error('请先导入或采用模型代理')
  if (enabled === (s.proxyMode === 'mesh')) return entry
  return {
    ...entry,
    subject: {
      ...s,
      ...(s.proxyMode === 'mesh'
        ? { proxyMode: s.beforeModel }
        : { beforeModel: s.proxyMode, proxyMode: 'mesh' }),
    },
  }
}
export function eyeFor(objects: readonly SceneObject[], id: string, camera?: PerspectiveCamera) {
  if (!camera) return
  return camera.position.clone().applyMatrix4(worldOf(objects)(id).invert()).toArray()
}
export function withPart(entry: Entry, part: Part, eye: Rig['eye'], append = false): Entry {
  if (!entry.image) throw Error('主体已移除')
  const previous = entry.subject?.rig
  if (!append && previous?.parts.some((p) => p.enabled && p.locked))
    throw Error('模型部件已锁定，可叠加新部件或先解锁')
  const parts =
    append && previous
      ? [...previous.parts, part]
      : [...(previous?.parts.map((p) => (p.enabled ? { ...p, enabled: false } : p)) ?? []), part]
  const rig: Rig = {
    depth: true,
    grounded: !entry.image.floating,
    normals: 1,
    fusion: 'auto',
    occlusion: 0.75,
    transmission: 0,
    fringe: 0,
    ...previous,
    parts,
    eye: append && previous ? previous.eye : eye,
  }
  return enableModel({ ...entry, subject: { ...entry.subject, rig } }, true)
}
export function changePart(entry: Entry, index: number, adjust: (p: Part) => Part) {
  const s = entry.subject,
    rig = s?.rig
  if (!rig?.parts[index]) throw Error('模型代理已改变')
  const parts = rig.parts.map((p, i) => (i === index ? adjust(p) : p))
  return { ...entry, subject: { ...s, rig: { ...rig, parts } } }
}
// Interpolate the stored registration grid. Extrapolate for points outside
// the crop (a sword, wing, changed mask). Never clamp geometry to the matte.
function grid(card: BufferGeometry) {
  const a = card.getAttribute('position')
  const n = Math.round(Math.sqrt(a.count)) - 1
  const v = new Vector3(),
    q = new Vector3()
  return (x: number, y: number, target: Vector3) => {
    const i = Math.min(n - 1, Math.max(0, Math.floor(x * n)))
    const j = Math.min(n - 1, Math.max(0, Math.floor(y * n)))
    const k = j * (n + 1) + i
    target.fromBufferAttribute(a, k).lerp(v.fromBufferAttribute(a, k + 1), x * n - i)
    q.fromBufferAttribute(a, k + n + 1).lerp(v.fromBufferAttribute(a, k + n + 2), x * n - i)
    return target.lerp(q, y * n - j)
  }
}
export function buildMesh(image: ElementImage, rig: Rig, card: BufferGeometry) {
  const sample = grid(card)
  const center = sample(0.5, 0.5, new Vector3())
  const axis = sample(1, 0.5, new Vector3()).sub(sample(0, 0.5, new Vector3()))
  const up = sample(0.5, 0, new Vector3()).sub(sample(0.5, 1, new Vector3()))
  const unit = Math.min(axis.length(), up.length())
  const normal = axis.cross(up).normalize()
  const eye = rig.eye && new Vector3().fromArray(rig.eye)
  const distance = eye ? normal.dot(eye.clone().sub(center)) : 0
  const parts = rig.parts.filter((p) => p.enabled)
  const positions = new Float32Array(parts.reduce((n, p) => n + p.asset.points.length, 0))
  const indices = new Uint32Array(parts.reduce((n, p) => n + p.asset.indices.length, 0))
  let offset = 0,
    k = 0
  const p = new Vector3()
  for (const part of parts) {
    const values = mappedPoints(part, image.bounds)
    // The card foot is the *visible* contact in the plate. Centering the
    // solid there leaves its near edge in mid-air and its rear below the
    // receiver. Find the front of the lowest band in the object's actual
    // Y-up frame (including roll and contact registration), then seat the
    // back on local Y=0. Floating parts retain their independent offset.
    let minimum = Infinity
    for (let i = 0; i < values.length; i += 3) {
      sample(values[i], values[i + 1], p).toArray(positions, offset + i)
      minimum = Math.min(minimum, p.y)
    }
    const seated =
      rig.grounded && Math.abs(minimum) < 0.075 * unit && eye && eye.y > 0 && distance > unit * 0.1
    let anchor = 0
    if (seated) {
      const shift =
        (part.pose.z * Math.min(part.bounds.width, part.bounds.height)) /
        Math.min(image.bounds.width, image.bounds.height)
      for (let i = 0; i < values.length; i += 3) {
        if (positions[offset + i + 1] <= minimum + 0.018 * unit)
          anchor = Math.max(anchor, values[i + 2] - shift)
      }
    }
    for (let i = 0; i < values.length; i += 3) {
      p.fromArray(positions, offset + i)
      const z = unit * (values[i + 2] - anchor)
      // Fixed bind eye in the owner's local frame. A light/camera move
      // never causes the physical caster to swivel with it.
      if (eye && Math.abs(distance) > unit * 0.1) p.lerp(eye, Math.min(0.95, z / distance))
      else p.addScaledVector(normal, z)
      if (seated && p.y < 0) p.y = 0
      p.toArray(positions, offset + i)
    }
    for (const index of part.asset.indices) indices[k++] = index + offset / 3
    offset += values.length
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setIndex(new BufferAttribute(indices, 1))
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  return geometry
}
// One last bake per image. An undo stack can hold hundreds of poses. It
// should retain the lightweight parameters, not a full mesh for every pose.
const geometries = new WeakMap<
  ElementImage,
  { parts: Part[]; eye: Rig['eye']; grounded: boolean; width: number; height: number; mesh: BufferGeometry }
>()
function baked(o: SceneObject, image: ElementImage, rig: Rig) {
  const cache = geometries.get(image)
  const width = Number(o.primitive?.params?.width),
    height = Number(o.primitive?.params?.height)
  if (
    cache &&
    cache.parts === rig.parts &&
    cache.eye === rig.eye &&
    cache.grounded === rig.grounded &&
    cache.width === width &&
    cache.height === height
  )
    return cache.mesh
  const card = elementGeometry(o, image)
  try {
    const mesh = buildMesh(image, rig, card)
    geometries.set(image, { parts: rig.parts, eye: rig.eye, grounded: rig.grounded, width, height, mesh })
    return mesh
  } finally {
    card.dispose()
  }
}
// All callers own and dispose their GPU attributes. The backing arrays are
// immutable across the spin viewer, viewport and compositor.
export function meshGeometry(o: SceneObject, image: ElementImage, rig: Rig) {
  const data = baked(o, image, rig)
  const out = new BufferGeometry()
  for (const key of ['position', 'normal']) {
    const a = data.getAttribute(key)
    out.setAttribute(key, new BufferAttribute(a.array, a.itemSize))
  }
  out.setIndex(new BufferAttribute(data.index!.array, 1))
  out.boundingBox = data.boundingBox!.clone()
  return out
}
