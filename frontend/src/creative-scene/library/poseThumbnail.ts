import {
  Box3, Color, DirectionalLight, Group, HemisphereLight, MathUtils, Matrix4, Mesh, MeshStandardMaterial,
  OrthographicCamera, PerspectiveCamera, Scene, SkinnedMesh, Vector3,
} from 'three'
import type { components } from '../../api/schema'
import type { ModelParts } from '../models/cache.ts'
import type { Pose } from '../pose/stored.ts'
import { poseBodyChain } from '../pose/names.ts'
import { posableOf, posedGeometries, poseFromScene, type Posable } from '../rig/pose.ts'
import { drawThumbnail, onThumbnailGPU } from '../sandbox/thumbnail.ts'

export type PoseThumbnailCamera = PerspectiveCamera | OrthographicCamera

export type PoseThumbnailInput = {
  modelKey: string
  parts: ModelParts
  manifest: Pick<components['schemas']['CreativeModelManifest'], 'skeleton'>
  rig?: components['schemas']['CreativeModelRig']
  /** The effective pose visible at capture time, in the scene's relative-to-rest format. */
  evaluatedPose?: Pose
  objectWorldMatrix?: Matrix4
  viewportCamera?: PoseThumbnailCamera
  /** Bones collected by a partial pose; omit for a full-body thumbnail. */
  boneKeys?: readonly string[]
}

const size = 256
const fill = 0.78

function squareCamera(source: PoseThumbnailCamera): PoseThumbnailCamera {
  source.updateWorldMatrix(true, false)
  const camera = source.clone()
  source.getWorldPosition(camera.position)
  source.getWorldQuaternion(camera.quaternion)
  camera.scale.setScalar(1)
  camera.matrixAutoUpdate = true
  camera.clearViewOffset()
  if (camera instanceof PerspectiveCamera) {
    camera.zoom *= Math.max(1, 1 / camera.aspect)
    camera.aspect = 1
  } else {
    const width = camera.right - camera.left
    const height = camera.top - camera.bottom
    const side = Math.min(width, height)
    const x = (camera.left + camera.right) / 2
    const y = (camera.bottom + camera.top) / 2
    camera.left = x - side / 2
    camera.right = x + side / 2
    camera.bottom = y - side / 2
    camera.top = y + side / 2
  }
  return camera
}

function corners(box: Box3): Vector3[] {
  return [box.min.x, box.max.x].flatMap((x) =>
    [box.min.y, box.max.y].flatMap((y) => [box.min.z, box.max.z].map((z) => new Vector3(x, y, z))),
  )
}

function fits(camera: PoseThumbnailCamera, points: readonly Vector3[]): boolean {
  const projected = new Box3()
  for (const point of points) {
    const depth = -point.clone().applyMatrix4(camera.matrixWorldInverse).z
    if (!(depth > camera.near && depth < camera.far)) return false
    projected.expandByPoint(point.clone().project(camera))
  }
  const height = (projected.max.y - projected.min.y) / 2
  return height >= 0.15 && height <= 1.1 &&
    projected.min.x >= -1 && projected.max.x <= 1 &&
    projected.min.y >= -1 && projected.max.y <= 1
}

/** Center-crop the frozen viewport and reframe if the reference would be clipped or too small. */
export function framePoseThumbnailCamera(reference: Box3, viewport?: PoseThumbnailCamera): PoseThumbnailCamera {
  const camera = viewport ? squareCamera(viewport) : new PerspectiveCamera(32, 1)
  if (!viewport) {
    camera.position.set(0.7, 0.25, 1)
    camera.lookAt(0, 0, 0)
  }
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
  const points = corners(reference)
  if (viewport && fits(camera, points)) return camera

  const center = reference.getCenter(new Vector3())
  const view = camera.quaternion.clone().invert()
  const offsets = points.map((point) => point.sub(center).applyQuaternion(view))
  const extent = new Box3().setFromPoints(offsets)
  const radius = Math.max(extent.getSize(new Vector3()).length() / 2, 0.01)
  let distance = extent.max.z + radius
  if (camera instanceof PerspectiveCamera) {
    camera.filmOffset = 0
    const slope = Math.tan(MathUtils.degToRad(camera.fov / 2)) / camera.zoom
    distance = Math.max(extent.max.z + 0.01, ...offsets.map(({ x, y, z }) =>
      z + Math.max(Math.abs(x), Math.abs(y)) / (fill * slope),
    ))
  } else {
    const edge = Math.max(extent.max.x, extent.max.y, 0.01) / fill
    camera.left = camera.bottom = -edge
    camera.right = camera.top = edge
    camera.zoom = 1
  }
  camera.near = Math.max(0.001, (distance - extent.max.z) / 10)
  camera.far = distance - extent.min.z + radius * 4
  camera.position.copy(center).add(new Vector3(0, 0, distance).applyQuaternion(camera.quaternion))
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
  return camera
}

function referenceBox(full: Box3, instance: Posable, world: Matrix4, keys?: readonly string[]): Box3 {
  if (!keys?.length || (instance.prepared && new Set(keys.map(poseBodyChain)).size > 3)) return full
  if (!instance.prepared && instance.skeleton.joints.every(({ node }) => keys.includes(`node:${node}`))) return full
  const toWorld = world.clone().multiply(instance.instance.root.matrixWorld.clone().invert())
  const box = new Box3()
  for (const key of keys) {
    const joint = instance.prepared ? instance.mapping[key] : instance.instance.nodes.get(Number(key.slice(5)))
    if (joint) box.expandByPoint(new Vector3().setFromMatrixPosition(joint.matrixWorld).applyMatrix4(toWorld))
  }
  if (box.isEmpty()) return full
  box.expandByScalar(0.18).intersect(full)
  return box.isEmpty() ? full : box
}

function studioLight(scene: Scene, box: Box3, camera: PoseThumbnailCamera) {
  scene.add(new HemisphereLight(0xffffff, 0x999393, 1.15))
  const center = box.getCenter(new Vector3())
  const radius = Math.max(box.getSize(new Vector3()).length() / 2, 0.1)
  for (const [x, y, z, intensity] of [[-3, 5, 4, 1.8], [4, 1, 2, 0.65], [1, 3, -4, 1.15]]) {
    const light = new DirectionalLight(0xffffff, intensity)
    light.position.set(x, y, z).applyQuaternion(camera.quaternion).multiplyScalar(radius).add(center)
    light.target.position.copy(center)
    scene.add(light, light.target)
  }
}

/** Hold the posed geometry until drawing completes, then release it even if drawing fails. */
export async function withPoseThumbnailScene<T>(
  input: PoseThumbnailInput,
  draw: (scene: Scene, camera: PoseThumbnailCamera) => Promise<T>,
): Promise<T> {
  const { modelKey, parts, manifest, rig, evaluatedPose, viewportCamera, boneKeys } = input
  if (!parts.skeleton || !manifest.skeleton?.joints.length) throw new Error('模型没有可用于渲染姿态的骨架')
  const instance = posableOf(parts.skeleton.template, rig, manifest.skeleton)
  const world = input.objectWorldMatrix?.clone() ?? new Matrix4()
  const held = posedGeometries(instance, modelKey, parts.skeleton.rest, poseFromScene(evaluatedPose, instance.prepared))
  const white = new MeshStandardMaterial({ color: 0xd8dce2, roughness: 0.78, metalness: 0.05 })
  try {
    const model = new Group()
    model.matrixAutoUpdate = false
    model.matrix.copy(world)
    for (const geometry of held.geometries.values()) model.add(new Mesh(geometry, white))
    for (const part of parts.meshes) model.add(new Mesh(part.geometry, white))
    const root = instance.instance.root
    const toRoot = root.matrixWorld.clone().invert()
    root.traverseVisible((node) => {
      if (!(node instanceof Mesh) || node instanceof SkinnedMesh) return
      const mesh = new Mesh(node.geometry, white)
      mesh.matrixAutoUpdate = false
      mesh.matrix.multiplyMatrices(toRoot, node.matrixWorld)
      model.add(mesh)
    })
    model.updateMatrixWorld(true)
    const box = new Box3().setFromObject(model)
    if (box.isEmpty()) throw new Error('角色没有可绘制的网格')
    const camera = framePoseThumbnailCamera(referenceBox(box, instance, world, boneKeys), viewportCamera)
    const scene = new Scene()
    scene.background = new Color('#17181c')
    scene.add(model)
    studioLight(scene, box, camera)
    return await draw(scene, camera)
  } finally {
    white.dispose()
    held.release()
  }
}

/** Render the isolated pose on the shared thumbnail GPU, with a background local to this scene. */
export function renderPoseThumbnail(input: PoseThumbnailInput): Promise<Blob> {
  return withPoseThumbnailScene(input, (scene, camera) =>
    onThumbnailGPU((gpu) => drawThumbnail(gpu, scene, camera)),
  )
}

/** A 256 × 256 canvas for previews or explicit WebP encoding offline. */
export async function renderPoseThumbnailCanvas(input: PoseThumbnailInput): Promise<HTMLCanvasElement> {
  const image = await createImageBitmap(await renderPoseThumbnail(input))
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建姿态缩略图画布')
    context.drawImage(image, 0, 0)
    return canvas
  } finally {
    image.close()
  }
}
