import { Matrix4, Vector3, type Camera, type Intersection, type Line, type LineSegments, type Mesh, type Object3D, type OrthographicCamera, type PerspectiveCamera, type Raycaster, type Vector2 } from 'three'

export const LINE_PICK_PX = 6

export type RaycastContext = { width: number; height: number; ndcX: number; ndcY: number; surfaceOnly?: boolean }

const contexts = new WeakMap<Raycaster, RaycastContext>()
const surfaceRaycasts = new WeakMap<Mesh['raycast'], Mesh['raycast']>()
const orthoOrigin = new Vector3()

export function setRaycasterContext(raycaster: Raycaster, ctx: RaycastContext): void {
  contexts.set(raycaster, ctx)
}

/**
 * Sets up the viewport raycaster for object picking or surface queries.
 * For orthographic cameras (which may have negative near), shifts the ray origin
 * to the true near plane so lines and meshes share one depth origin across the full frustum.
 */
export function aimRaycaster(
  raycaster: Raycaster,
  camera: Camera,
  coords: Vector2,
  size: { width: number; height: number },
  surfaceOnly: boolean,
): void {
  raycaster.setFromCamera(coords, camera)
  raycaster.near = 0
  const ortho = camera as OrthographicCamera
  if (ortho.isOrthographicCamera === true) {
    // Three starts at the camera plane, which can be inside the visible depth range.
    const originViewZ = orthoOrigin.copy(raycaster.ray.origin).applyMatrix4(camera.matrixWorldInverse).z
    raycaster.ray.origin.addScaledVector(raycaster.ray.direction, originViewZ + ortho.near)
    raycaster.far = Math.max(0, ortho.far - ortho.near)
  } else {
    raycaster.far = Infinity
  }
  setRaycasterContext(raycaster, { width: size.width, height: size.height, ndcX: coords.x, ndcY: coords.y, surfaceOnly })
}

/**
 * Picks the winning scene object ID from sorted raycaster hits.
 * When a surface-mounted helper (such as an empty cross) lands at the same depth as its supporting
 * surface within floating-point tolerance, prefers the helper while still allowing true foreground objects to occlude it.
 */
export function firstPickableObject(
  hits: readonly Intersection[],
  objectOf: (hit: Object3D) => string | null,
  canPick: (id: string) => boolean,
): string | null {
  let firstID: string | null = null
  let firstDistance = Infinity
  for (const hit of hits) {
    const id = objectOf(hit.object)
    if (!id || !canPick(id)) continue
    if (firstID === null) {
      if (hit.object.userData?.preferOnTie === true) return id
      firstID = id
      firstDistance = hit.distance
      continue
    }
    if (hit.distance - firstDistance > 1e-4) break
    if (hit.object.userData?.preferOnTie === true) return id
  }
  return firstID
}

export function isSurfaceQuery(raycaster: Raycaster): boolean {
  return contexts.get(raycaster)?.surfaceOnly === true
}

export function surfaceOnlyRaycast(inner: Mesh['raycast']): Mesh['raycast'] {
  let wrapped = surfaceRaycasts.get(inner)
  if (!wrapped) {
    wrapped = function (this: Mesh, raycaster, intersects) {
      if (isSurfaceQuery(raycaster)) inner.call(this, raycaster, intersects)
    }
    surfaceRaycasts.set(inner, wrapped)
  }
  return wrapped
}

const mv = new Matrix4()
const cursor = new Vector3()
const centerView = new Vector3()
const rayOriginView = new Vector3()
const rayDirView = new Vector3()
const a = new Vector3()
const b = new Vector3()
const hitWorld = new Vector3()
const bestPoint = new Vector3()

export function pickLineSegments(
  line: Line | LineSegments,
  raycaster: Raycaster,
  intersects: Intersection[],
  ctx: Pick<RaycastContext, 'width' | 'height'> & { ndcX?: number; ndcY?: number },
  thresholdPx = LINE_PICK_PX,
): void {
  const { geometry } = line
  const { index, drawRange } = geometry
  const position = geometry.getAttribute('position')
  const camera = raycaster.camera as PerspectiveCamera | OrthographicCamera | null
  if (!position || !camera || ctx.width <= 0 || ctx.height <= 0) return
  const total = index ? index.count : position.count
  const start = Math.max(0, drawRange.start)
  const end = Math.min(total, drawRange.start + drawRange.count)
  if (end - start < 2) return

  const isOrtho = (camera as OrthographicCamera).isOrthographicCamera === true
  const zMax = isOrtho ? -camera.near : Math.min(-camera.near, -1e-4)
  const zMin = -camera.far
  const ray = raycaster.ray
  const proj = camera.projectionMatrix.elements
  mv.multiplyMatrices(camera.matrixWorldInverse, line.matrixWorld)

  let { ndcX, ndcY } = ctx
  if (ndcX === undefined || ndcY === undefined) {
    cursor.copy(ray.origin).add(ray.direction).project(camera)
    ndcX = cursor.x
    ndcY = cursor.y
  }
  const halfW = ctx.width * 0.5
  const halfH = ctx.height * 0.5
  const cursorX = ndcX * halfW
  const cursorY = ndcY * halfH
  const threshSq = thresholdPx * thresholdPx

  if (geometry.boundingSphere === null) geometry.computeBoundingSphere()
  const sphere = geometry.boundingSphere
  if (sphere) {
    centerView.copy(sphere.center).applyMatrix4(mv)
    const e = mv.elements
    // The Frobenius norm bounds the stretch even when the transform has shear.
    const radius = sphere.radius * Math.hypot(e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10])
    if (centerView.z - radius > zMax || centerView.z + radius < zMin) return
    const p0 = Math.abs(proj[0])
    const p5 = Math.abs(proj[5])
    if (p0 !== 0 && p5 !== 0) {
      const farDepth = isOrtho ? 1 : Math.max(1e-4, -Math.max(zMin, centerView.z - radius))
      const worldPerPx = farDepth * Math.max(2 / (p0 * ctx.width), 2 / (p5 * ctx.height))
      rayOriginView.copy(ray.origin).applyMatrix4(camera.matrixWorldInverse)
      rayDirView.copy(ray.direction).transformDirection(camera.matrixWorldInverse)
      // Distance to the infinite line also covers positive view-space Z in orthographic views.
      const perpSq = centerView.sub(rayOriginView).cross(rayDirView).lengthSq()
      if (perpSq > (radius + thresholdPx * worldPerPx) ** 2) return
    }
  }

  const step = (line as LineSegments).isLineSegments === true ? 2 : 1
  let bestT = Infinity
  for (let i = start; i + 1 < end; i += step) {
    a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mv)
    b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(mv)

    if (a.z > zMax && b.z > zMax) continue
    if (a.z > zMax) clipAtZ(a, b, zMax)
    else if (b.z > zMax) clipAtZ(b, a, zMax)
    if (a.z < zMin && b.z < zMin) continue
    if (a.z < zMin) clipAtZ(a, b, zMin)
    else if (b.z < zMin) clipAtZ(b, a, zMin)

    const cw0 = proj[3] * a.x + proj[7] * a.y + proj[11] * a.z + proj[15]
    const cw1 = proj[3] * b.x + proj[7] * b.y + proj[11] * b.z + proj[15]
    if (!isOrtho && !(cw0 > 1e-6 && cw1 > 1e-6)) continue
    const sx0 = ((proj[0] * a.x + proj[4] * a.y + proj[8] * a.z + proj[12]) / cw0) * halfW
    const sy0 = ((proj[1] * a.x + proj[5] * a.y + proj[9] * a.z + proj[13]) / cw0) * halfH
    const sx1 = ((proj[0] * b.x + proj[4] * b.y + proj[8] * b.z + proj[12]) / cw1) * halfW
    const sy1 = ((proj[1] * b.x + proj[5] * b.y + proj[9] * b.z + proj[13]) / cw1) * halfH
    if (Math.min(sx0, sx1) > cursorX + thresholdPx || Math.max(sx0, sx1) < cursorX - thresholdPx ||
        Math.min(sy0, sy1) > cursorY + thresholdPx || Math.max(sy0, sy1) < cursorY - thresholdPx) continue

    const dx = sx1 - sx0
    const dy = sy1 - sy0
    const lenSq = dx * dx + dy * dy
    const pointLike = lenSq <= 1e-12
    const u = pointLike ? 0 : Math.min(1, Math.max(0, ((cursorX - sx0) * dx + (cursorY - sy0) * dy) / lenSq))
    const distSq = (cursorX - (sx0 + u * dx)) ** 2 + (cursorY - (sy0 + u * dy)) ** 2
    if (distSq > threshSq) continue
    const invW0 = (1 - u) / cw0
    const invW1 = u / cw1
    // The nearest screen point must be interpolated in homogeneous coordinates before comparing depths.
    const alpha = pointLike ? (a.z >= b.z ? 0 : 1) : invW1 / (invW0 + invW1)
    hitWorld.copy(a).lerp(b, alpha).applyMatrix4(camera.matrixWorld)
    const t = (hitWorld.x - ray.origin.x) * ray.direction.x +
      (hitWorld.y - ray.origin.y) * ray.direction.y +
      (hitWorld.z - ray.origin.z) * ray.direction.z
    if (!(t >= raycaster.near && t <= raycaster.far && t < bestT)) continue
    bestT = t
    bestPoint.copy(hitWorld)
  }
  if (bestT < Infinity) intersects.push({ distance: bestT, point: bestPoint.clone(), object: line })
}

function clipAtZ(from: Vector3, to: Vector3, z: number): void {
  from.lerp(to, (z - from.z) / (to.z - from.z))
  from.z = z
}

export function pickLinesRaycast(this: Line | LineSegments, raycaster: Raycaster, intersects: Intersection[]): void {
  const ctx = contexts.get(raycaster)
  if (!ctx || ctx.surfaceOnly) return
  pickLineSegments(this, raycaster, intersects, ctx, LINE_PICK_PX)
}
