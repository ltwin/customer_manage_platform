import { Matrix4, Quaternion, Vector3, type PerspectiveCamera } from 'three'
import type { ObjectUpdate, SceneObject, SceneTransform } from '../../creative-scene/api.ts'
import { newLight, newPrimitive } from '../../creative-scene/editing.ts'
import { localUnder, worldOf } from '../../creative-scene/state/world.ts'
import { clamp, type Pt } from '../camera/match.ts'
import { blocker, catcher, caster, normal, asElement, type ElementImage, type Entry } from './document.ts'
import { groundPoint, heightAt, lensYaw, registerImage, floorAt, elementSize, cameraRay } from './geometry.ts'

export type SurfaceKind = 'ground' | 'wall' | 'pillar' | 'stairs' | 'box'
export const surfaces = { ground: '地面', wall: '墙面', pillar: '立柱', stairs: '台阶', box: '方块' }
export type Addition = { object: SceneObject; entry?: Entry }
const up = new Vector3(0, 1, 0)
const yawRotation = (yaw: number) => new Quaternion().setFromAxisAngle(up, yaw).toArray()
const xyz = (v: Vector3): [number, number, number] => [v.x, v.y, v.z]
function unique(name: string, objects: readonly SceneObject[]) {
  let next = name,
    i = 2
  const names = new Set(objects.map((o) => o.name))
  while (names.has(next)) next = name + ' ' + i++
  return next
}
export function surface(
  objects: SceneObject[],
  kind: SurfaceKind,
  base = new Vector3(),
  yaw = 0,
  options: {
    width?: number
    height?: number
    depth?: number
    color?: string
    name?: string
    solid?: boolean
  } = {},
): Addition {
  const {
    width = kind === 'ground' ? 36 : kind === 'pillar' ? 0.32 : kind === 'wall' ? 3.8 : 1.4,
    height = kind === 'stairs' ? 0.64 : kind === 'box' ? 1 : 2.5,
    depth = kind === 'wall' ? 0.055 : 1.2,
  } = options
  const type =
    kind === 'ground' ? 'ground@1' : kind === 'pillar' ? 'cylinder@1' : kind === 'stairs' ? 'stairs@1' : 'box@1'
  const o = newPrimitive(type, xyz(base), objects)
  o.name = unique(options.name ?? (kind === 'ground' ? '接影地面' : surfaces[kind] + '代理'), objects)
  o.locked = false
  o.transform = { ...o.transform, position: xyz(base), rotation: yawRotation(yaw) }
  const dim =
    kind === 'ground'
      ? { size: width }
      : kind === 'pillar'
        ? { radius_top: width / 2, radius_bottom: width / 2, height, radial_segments: 48 }
        : kind === 'stairs'
          ? { width, step_count: 4, step_height: height / 4, step_depth: depth / 4 }
          : { width, height, depth }
  o.primitive = { builtin: type, params: dim }
  o.material_slots = {
    main: { preset: 'principled@1', params: { color: options.color ?? '#8c99ae', roughness: 0.7, metalness: 0 } },
  }
  const flags = options.solid
    ? { ...normal, cast: kind !== 'ground' && kind !== 'wall' }
    : kind === 'ground'
      ? catcher
      : kind === 'pillar'
        ? blocker
        : { ...catcher, block: true }
  return { object: o, entry: { role: 'surface', flags: { ...flags } } }
}

// Drawing from the camera produces the same native primitives as the Add menu.
// Both ends of a wall are floor rays. The last point sets its physical height.
export function drawSurface(
  objects: SceneObject[],
  camera: PerspectiveCamera,
  kind: SurfaceKind,
  points: Pt[],
): Addition {
  const a = groundPoint(camera, points[0]),
    yaw = lensYaw(camera)
  if (kind === 'ground') return surface(objects, kind, a, yaw)
  if (kind === 'pillar') {
    const h = heightAt(camera, a, points[1])
    const width = points[2] ? groundPoint(camera, points[2]).distanceTo(a) * 2 : h * 0.14
    return surface(objects, kind, a, yaw, { width: clamp(width, 0.01, 1000), height: h })
  }
  const b = groundPoint(camera, points[1]),
    width = a.distanceTo(b)
  if (width < 0.02) throw Error('请拉开底边两端')
  const angle = Math.atan2(a.z - b.z, b.x - a.x)
  const base = a.clone().lerp(b, 0.5)
  const height = heightAt(camera, base, points[2])
  return surface(objects, kind, base, angle, {
    width,
    height,
    depth: kind === 'wall' ? 0.055 : kind === 'stairs' ? height * 1.8 : width * 0.72,
  })
}

export function studioObjects(objects: SceneObject[], camera: PerspectiveCamera, hasFloor: boolean): Addition[] {
  const yaw = lensYaw(camera)
  const out: Addition[] = []
  const list = () => objects.concat(out.map((a) => a.object))
  const offset = (x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(up, yaw)
  if (!hasFloor)
    out.push(surface(list(), 'ground', new Vector3(), yaw, { solid: true, name: '棚景地面', color: '#9ba7b7' }))
  out.push(
    surface(list(), 'wall', offset(0, 0, -3.5), yaw, {
      width: 30,
      height: 15,
      solid: true,
      name: '背景墙',
      color: '#5f768e',
    }),
  )
  for (const [x, y, z, intensity, color, name] of [
    [-1.35, 1.25, -2.22, 7, '#b5e8ff', '冷色背景灯'],
    [1.7, 0.85, -1.75, 8, '#ffd5ad', '暖色轮廓灯'],
  ] as const) {
    const o = newLight('point', [0, 0, 0], [0, 0, 0, 1], list())
    o.transform.position = xyz(offset(x, y, z))
    o.light = { type: 'point', intensity, color, cast_shadow: true, distance: 6, radius_m: 0.24 }
    o.name = unique(name, list())
    out.push({ object: o })
  }
  return out
}
export function lightAt(
  objects: SceneObject[],
  camera: PerspectiveCamera,
  type: NonNullable<SceneObject['light']>['type'],
  at?: Vector3,
): Addition {
  const yaw = lensYaw(camera)
  const point = at ?? new Vector3(1.3, 0, 1.7).applyAxisAngle(up, yaw)
  const o = newLight(type, xyz(point), camera.quaternion.toArray(), objects)
  const d = new Vector3().fromArray(o.transform.position).normalize()
  o.transform.rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), d).toArray()
  o.light = { ...o.light!, cast_shadow: true, intensity: { directional: 1.2, point: 5, spot: 9, area: 32 }[type] }
  return { object: o }
}
export function lightAngles(objects: SceneObject[], id: string) {
  const v = new Vector3(0, 0, 1).transformDirection(worldOf(objects)(id))
  return {
    azimuth: Math.round((Math.atan2(v.x, v.z) * 180) / Math.PI),
    elevation: Math.round((Math.asin(clamp(v.y, -1, 1)) * 180) / Math.PI),
  }
}
export function aimLight(
  objects: SceneObject[],
  o: SceneObject,
  azimuth: number,
  elevation: number,
): ObjectUpdate {
  const a = (azimuth * Math.PI) / 180,
    b = (elevation * Math.PI) / 180
  const d = new Vector3(Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b))
  const inv = worldOf(objects)(o.parent_id).invert()
  const rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), d.transformDirection(inv))
  return { object_id: o.id, transform: { ...o.transform, rotation: rotation.toArray() } }
}
export function projectLight(camera: PerspectiveCamera, a: Pt, b: Pt, height: number) {
  const d = groundPoint(camera, a).sub(groundPoint(camera, b))
  if (d.length() < 0.01) throw Error('请分别指定物体落点和影子末端')
  return {
    azimuth: (Math.atan2(d.x, d.z) * 180) / Math.PI,
    elevation: (Math.atan2(height, d.length()) * 180) / Math.PI,
  }
}

export function imageObject(
  objects: SceneObject[],
  camera: PerspectiveCamera,
  input: ElementImage,
  align: boolean,
  index = 0,
  count = 1,
): Addition {
  const image = { ...input, aligned: align }
  const yaw = lensYaw(camera),
    aspect = image.pixels.width / image.pixels.height
  const middle = (index + 0.5) / count
  const bottom = align
    ? {
        x: (image.bounds.x + image.bounds.width / 2) / image.source.pixels.width,
        y: (image.bounds.y + image.bounds.height) / image.source.pixels.height,
      }
    : { x: 0.12 + 0.76 * middle, y: 0.86 }
  const pt = floorAt(camera, bottom.x, bottom.y)
  image.floating = align && (!pt || !!input.floating)
  const base = pt ? new Vector3(pt.x, 0, pt.z) : new Vector3((middle - 0.5) * 2, 0, 0).applyAxisAngle(up, yaw)
  if (image.floating) {
    // A branch or an overhead sign has no ground intersection. Start it
    // halfway to the scene origin, then allow changing depth along its ray.
    const ray = cameraRay(camera, bottom)
    const distance = clamp(camera.position.length() * 0.5, camera.near * 1.5, camera.far * 0.9)
    ray.at(distance / ray.direction.dot(camera.getWorldDirection(new Vector3())), base)
  }
  // Scale from projected frame coverage, never from assumed subject type.
  const depth = -base.clone().applyMatrix4(camera.matrixWorldInverse).z
  const span = 2 * Math.max(0.1, depth) * Math.tan((camera.fov * Math.PI) / 360)
  const ratio = align
    ? image.bounds.height / image.source.pixels.height
    : Math.min(0.68, (0.78 * camera.aspect) / (count * aspect))
  const height = clamp(span * ratio, 0.01, 1000),
    width = clamp(
      image.floating ? (span * camera.aspect * image.bounds.width) / image.source.pixels.width : height * aspect,
      0.01,
      1000,
    )
  const o = newPrimitive('plane@1', xyz(base), objects)
  o.primitive = { builtin: 'plane@1', params: { height, width } }
  o.name = unique(image.label ?? image.source.title, objects)
  o.transform = { ...o.transform, rotation: image.floating ? camera.quaternion.toArray() : yawRotation(yaw) }
  if (align && !image.floating) image.registration = registerImage(camera, image, o)
  return { object: o, entry: { role: 'element', flags: align ? { ...blocker } : { ...asElement }, image } }
}
export function proxyFor(
  objects: SceneObject[],
  source: SceneObject,
  kind: SurfaceKind,
  image?: ElementImage,
): Addition {
  const p = source.primitive?.params
  const { width, height, base } = image
    ? elementSize(image, source)
    : { width: Number(p?.width ?? 1), height: Number(p?.height ?? 1), base: new Vector3() }
  const add = surface(objects, kind, base, 0, {
    width,
    height,
    depth: Math.max(0.01, width * 0.55),
    name: source.name + ' · ' + surfaces[kind] + '代理',
  })
  add.object.parent_id = source.id
  add.entry = { role: 'surface', flags: { ...caster }, proxyFor: source.id }
  return add
}

export function fittedProxy(objects: SceneObject[], source: SceneObject, entry: Entry): Addition {
  const shape = entry.subject?.shape
  if (!entry.image || !shape) throw Error('请先拟合体积')
  const { width, height } = elementSize(entry.image, source)
  const depth = Math.max(0.001, Math.min(width, height) * shape.depth)
  const dims = { width, height, depth }
  // This editor already carries procedural surfaces on native primitives.
  // The initial extents are the dimension handles, not a replacement box.
  const object = newPrimitive('box@1', [0, 0, 0], objects)
  object.name = unique(source.name + ' · 体积代理', objects)
  object.parent_id = source.id
  object.primitive = { builtin: 'box@1', params: { ...dims } }
  object.order = objects.reduce((n, o) => (o.parent_id === source.id ? Math.max(n, o.order) : n), 0) + 1
  return { object, entry: { role: 'surface', flags: { ...caster }, proxyFor: source.id, fittedProxy: dims } }
}

export function toPosition(
  objects: SceneObject[],
  o: SceneObject,
  target: Vector3,
  foot: Vector3,
): SceneTransform {
  const world = worldOf(objects)
  const m = world(o.id)
  m.setPosition(new Vector3().setFromMatrixPosition(m).add(target.clone().sub(foot)))
  const local = localUnder(o.parent_id ? world(o.parent_id) : new Matrix4(), m)
  if (!local) throw Error('当前父级变换无法分解')
  return local
}

// Scale around the current cutout's contact point. Trimming a picture or
// fitting two supports can put this point away from the native pivot.
export function resizeElement(objects: SceneObject[], o: SceneObject, image: ElementImage, meters: number) {
  const before = worldOf(objects)(o.id)
  const { base, height } = elementSize(image, o)
  const measured = height * new Vector3().setFromMatrixColumn(before, 1).length()
  const scale = o.transform.scale.map((n) => (n * meters) / measured)
  if (scale.some((n) => !Number.isFinite(n) || n < 0.001 || n > 1000)) return
  const scaled = { ...o, transform: { ...o.transform, scale } }
  const next = objects.map((item) => (item.id === o.id ? scaled : item))
  const after = worldOf(next)(o.id)
  return toPosition(next, scaled, base.clone().applyMatrix4(before), base.applyMatrix4(after))
}

// Uniform scaling about the lens preserves every projected pixel, including
// the silhouette of all child proxies, at any roll and lens shift.
export function changeDepth(
  objects: readonly SceneObject[],
  o: SceneObject,
  camera: PerspectiveCamera,
  meters: number,
) {
  const world = worldOf(objects),
    matrix = world(o.id)
  const origin = new Vector3().setFromMatrixPosition(matrix)
  const current = -origin.clone().applyMatrix4(camera.matrixWorldInverse).z
  if (current <= 0 || !Number.isFinite(meters) || meters <= camera.near || meters >= camera.far) return
  const k = meters / current
  const position = origin.sub(camera.position).multiplyScalar(k).add(camera.position)
  return localUnder(world(o.parent_id ?? null), matrix.scale(new Vector3(k, k, k)).setPosition(position))
}
