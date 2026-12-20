import * as T from 'three'
import { Vector3 } from 'three'
import type { EvaluatedScene, SceneObject } from '../../creative-scene/api.ts'
import { cameraFraming } from '../../creative-scene/host/framing.ts'
import { setPhotoCenter } from '../../creative-scene/photoLens.ts'
import { docToView } from '../../creative-scene/space.ts'
import { localMatrix } from '../../creative-scene/state/world.ts'
import type { Pt } from '../camera/match.ts'
import type { ElementImage } from './document.ts'
// Keep parallel and off-ground rays out of the editing model.
export function intersectFloor(eye: Vector3, ray: Vector3) {
  if (eye.y <= 0 || ray.y >= -1e-5) return
  const t = -eye.y / ray.y
  if (t > 1000) return
  const foot = eye.clone().addScaledVector(ray, t)
  return { x: foot.x, z: foot.z }
}

// Intersect both contact rays with the ground. Moving the card's vertices along
// the *same* camera rays preserves the shot while changing the casting plane.
export function fittedPlane(eye: Vector3, left: Vector3, right: Vector3, y = 0) {
  const foot = (point: Vector3) => {
    const ray = point.clone().sub(eye)
    if (ray.y >= -1e-5) return
    const t = (y - eye.y) / ray.y
    if (t < 0.65 || t > 1.35) return
    return eye.clone().addScaledVector(ray, t)
  }
  const a = foot(left),
    b = foot(right)
  if (!a || !b || a.distanceTo(b) < 0.01) return
  const normal = b
    .clone()
    .sub(a)
    .cross(new Vector3(0, 1, 0))
    .normalize()
  const distance = normal.dot(a.clone().sub(eye))
  if (Math.abs(distance) < 0.24 * a.distanceTo(eye)) return
  return (v: Vector3) => {
    const ray = v.clone().sub(eye)
    const t = distance / normal.dot(ray)
    return t > 0.5 && t < 1.6 ? eye.clone().addScaledVector(ray, t) : undefined
  }
}
export function lensCamera(scene: EvaluatedScene, id: string, side: number) {
  const frame = cameraFraming(scene, id, side)
  if ('error' in frame) throw Error(frame.error)
  const camera = new T.PerspectiveCamera(frame.fov, frame.width / frame.height, frame.near, frame.far)
  const basis = docToView.clone().invert()
  camera.position.fromArray(frame.position).applyQuaternion(basis)
  camera.quaternion.fromArray(frame.quaternion).premultiply(basis)
  setPhotoCenter(camera, frame.photoCenter)
  camera.updateMatrixWorld()
  return { camera, width: frame.width, height: frame.height, exposure: frame.exposure }
}
export function floorAt(camera: T.PerspectiveCamera, x: number, y: number) {
  const ray = new T.Raycaster()
  ray.setFromCamera(new T.Vector2(2 * x - 1, 1 - 2 * y), camera)
  return intersectFloor(ray.ray.origin, ray.ray.direction)
}
const divisions = 24
function fitContacts(
  g: T.BufferGeometry,
  matrix: T.Matrix4,
  camera: T.PerspectiveCamera,
  contacts: Pt[],
  height: number,
) {
  const points = g.getAttribute('position')
  const vertex = (i: number) => new T.Vector3().fromBufferAttribute(points, i).applyMatrix4(matrix)
  const steps = divisions + 1
  const pointsOnCard = contacts.map(({ x, y }) => {
    const col = Math.min(divisions - 1, Math.floor(x * divisions))
    const row = Math.min(divisions - 1, Math.floor((1 - y) * divisions))
    const edge = (i: number) => vertex(i).lerp(vertex(i + 1), x * divisions - col)
    return edge(row * steps + col).lerp(edge((row + 1) * steps + col), (1 - y) * divisions - row)
  })
  const fit = fittedPlane(camera.position, pointsOnCard[0], pointsOnCard[1], height)
  if (!fit) return false
  const inverse = matrix.clone().invert()
  const moved = Array.from({ length: points.count }, (_, i) => fit(vertex(i))?.applyMatrix4(inverse))
  if (moved.every((v) => v !== undefined)) {
    moved.forEach((v, i) => points.setXYZ(i, v.x, v.y, v.z))
    g.computeVertexNormals()
    return true
  }
  return false
}
// A cutout taken from the plate must cover exactly the same pixels, even
// with roll or a shifted principal point. Back-project it onto an upright
// plane through the support. Subdivision limits interpolation error under tilt.
export function registeredCard(
  camera: T.PerspectiveCamera,
  rect: { x: number; y: number; width: number; height: number },
) {
  const foot = floorAt(camera, rect.x + rect.width / 2, rect.y + rect.height)
  if (!foot) throw Error('主体底部在地平线上方。可改用独立摆放。')
  const normal = camera.getWorldDirection(new T.Vector3()).setY(0).normalize()
  const plane = new T.Plane().setFromNormalAndCoplanarPoint(normal, new T.Vector3(foot.x, 0, foot.z))
  const g = new T.PlaneGeometry(1, 1, divisions, divisions)
  const points = g.getAttribute('position'),
    uv = g.getAttribute('uv')
  const r = new T.Raycaster(),
    point = new T.Vector3()
  for (let i = 0; i < points.count; i++) {
    r.setFromCamera(
      new T.Vector2(
        (rect.x + uv.getX(i) * rect.width) * 2 - 1,
        1 - (rect.y + (1 - uv.getY(i)) * rect.height) * 2,
      ),
      camera,
    )
    if (!r.ray.intersectPlane(plane, point)) {
      g.dispose()
      throw Error('无法贴合此机位，请手动摆放元素')
    }
    points.setXYZ(i, point.x, point.y, point.z)
  }
  g.computeVertexNormals()
  return g
}

// Bake only the local surface, never a world matrix. The native object remains
// free to move, rotate, scale and be parented after alignment.
export function registerImage(camera: T.PerspectiveCamera, image: ElementImage, o: SceneObject) {
  const { source, bounds } = image
  const plane = registeredCard(camera, {
    x: bounds.x / source.pixels.width,
    y: bounds.y / source.pixels.height,
    width: bounds.width / source.pixels.width,
    height: bounds.height / source.pixels.height,
  })
  try {
    const matrix = localMatrix(o.transform)
    plane.applyMatrix4(matrix.invert())
    return {
      local: new Float32Array(plane.getAttribute('position').array),
      width: Number(o.primitive?.params?.width),
      height: Number(o.primitive?.params?.height),
    }
  } finally {
    plane.dispose()
  }
}

export function elementGeometry(o: SceneObject, image: ElementImage) {
  const p = o.primitive?.params
  const w = Number(p?.width ?? 1),
    h = Number(p?.height ?? 1)
  const g = new T.PlaneGeometry(w, h, divisions, divisions).translate(0, h / 2, 0)
  const baked = image.fitted ?? image.registration
  if (baked) {
    g.setAttribute('position', new T.BufferAttribute(baked.local.slice(), 3))
    g.scale(w / baked.width, h / baked.height, 1)
    g.computeVertexNormals()
  }
  return g
}
export function fitSupport(
  image: ElementImage,
  o: SceneObject,
  camera: T.PerspectiveCamera,
  world: T.Matrix4,
  contacts: Pt[],
) {
  if (contacts.length !== 2 || Math.abs(world.determinant()) < 1e-12) return
  const g = elementGeometry(o, image)
  try {
    const y = new Vector3().setFromMatrixPosition(world).y
    if (!fitContacts(g, world, camera, contacts, y)) return
    return {
      local: new Float32Array(g.getAttribute('position').array),
      width: Number(o.primitive?.params?.width),
      height: Number(o.primitive?.params?.height),
    }
  } finally {
    g.dispose()
  }
}
// The native pivot may no longer coincide with the visible cutout after
// trimming. Use the same local bounds for placement, scaling and new proxies.
export function elementSize(image: ElementImage, o: SceneObject) {
  const geometry = elementGeometry(o, image)
  try {
    geometry.computeBoundingBox()
    const box = geometry.boundingBox!
    const size = box.getSize(new Vector3())
    const base = box.getCenter(new Vector3()).setY(box.min.y)
    if (image.fitted) base.y = 0
    return { height: size.y, width: size.x, base }
  } finally {
    geometry.dispose()
  }
}
export function elementHeight(image: ElementImage, o: SceneObject, world: T.Matrix4) {
  return elementSize(image, o).height * new Vector3().setFromMatrixColumn(world, 1).length()
}
export function cameraRay(camera: T.PerspectiveCamera, pt: Pt) {
  const caster = new T.Raycaster()
  caster.setFromCamera(new T.Vector2(pt.x * 2 - 1, 1 - pt.y * 2), camera)
  return caster.ray
}
export function groundPoint(camera: T.PerspectiveCamera, p: Pt) {
  const point = floorAt(camera, p.x, p.y)
  if (!point) throw Error('请在地平线下方指定与地面的接触点')
  return new T.Vector3(point.x, 0, point.z)
}
export function heightAt(camera: T.PerspectiveCamera, base: T.Vector3, p: Pt) {
  const normal = camera.getWorldDirection(new Vector3()).setY(0).normalize()
  const point = cameraRay(camera, p).intersectPlane(
    new T.Plane().setFromNormalAndCoplanarPoint(normal, base),
    new T.Vector3(),
  )
  if (!point || point.y - base.y < 0.01) throw Error('请在底边上方标记高度')
  return point.y - base.y
}
export function lensYaw(camera: T.PerspectiveCamera) {
  const d = camera.getWorldDirection(new T.Vector3())
  return Math.atan2(-d.x, -d.z)
}

export function pointOnCard(
  camera: T.PerspectiveCamera,
  o: SceneObject,
  image: ElementImage,
  world: T.Matrix4,
  pt: Pt,
) {
  const g = elementGeometry(o, image)
  const mat = new T.MeshBasicMaterial({ side: T.DoubleSide })
  const mesh = new T.Mesh(g, mat)
  mesh.matrixWorld.copy(world)
  const ray = new T.Raycaster()
  ray.setFromCamera(new T.Vector2(pt.x * 2 - 1, 1 - pt.y * 2), camera)
  const hit = ray.intersectObject(mesh, false)[0]
  mat.dispose()
  g.dispose()
  return hit?.uv && { x: hit.uv.x, y: hit.uv.y }
}

// New cropped UVs refer back to the same immutable source pixels. Resampling
// the local plane at those source coordinates prevents a mask edit from
// stretching or translating the rest of the element.
export function refitMask(before: ElementImage, after: ElementImage, o: SceneObject) {
  const g = elementGeometry(o, before)
  const attr = g.getAttribute('position'),
    uv = g.getAttribute('uv')
  const local = new Float32Array(attr.count * 3)
  const from = before.bounds,
    to = after.bounds
  // A new file need not have the previous aspect ratio. Fit it without
  // stretching the object and pin the bottom centre to the support.
  const scale = Math.min(
    before.source.pixels.width / after.source.pixels.width,
    before.source.pixels.height / after.source.pixels.height,
  )
  const x0 = (before.source.pixels.width - after.source.pixels.width * scale) / 2
  const y0 = before.source.pixels.height - after.source.pixels.height * scale
  const vertex = (i: number) => new Vector3().fromBufferAttribute(attr, i)
  for (let i = 0; i < attr.count; i++) {
    const x = (((to.x + uv.getX(i) * to.width) * scale + x0 - from.x) / from.width) * divisions
    const y = (((to.y + (1 - uv.getY(i)) * to.height) * scale + y0 - from.y) / from.height) * divisions
    const col = T.MathUtils.clamp(Math.floor(x), 0, divisions - 1),
      row = T.MathUtils.clamp(Math.floor(y), 0, divisions - 1)
    const edge = (j: number) => vertex(j).lerp(vertex(j + 1), x - col)
    edge(row * (divisions + 1) + col)
      .lerp(edge((row + 1) * (divisions + 1) + col), y - row)
      .toArray(local, i * 3)
  }
  g.dispose()
  return { local, width: Number(o.primitive?.params?.width), height: Number(o.primitive?.params?.height) }
}
