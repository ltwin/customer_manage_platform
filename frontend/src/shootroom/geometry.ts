import { PerspectiveCamera, Vector3 } from 'three'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { aspectOf, verticalFov } from '../creative-scene/cameraOptics.ts'
import { cameraDefaults } from '../creative-scene/state/cameraDefaults.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { builtinModel } from '../creative-scene/models/catalog.ts'
import { relationsAt } from '../creative-scene/rig/relations.ts'
import type { BodyRig } from '../shootpose/body.ts'

const pinned = ['head', 'hips', 'leftFoot', 'rightFoot', 'leftHand', 'rightHand'] as const
const joints = [
  'chest',
  'leftUpperArm',
  'rightUpperArm',
  'leftUpperLeg',
  'rightUpperLeg',
  'leftLowerLeg',
  'rightLowerLeg',
  'leftLowerArm',
  'rightLowerArm',
]
export function projection(scene: EvaluatedScene, id: string, frame: number) {
  const lens = scene.objects.find((o) => o.id === id)?.camera
  if (!lens) throw Error('未找到可用相机')
  const world = worldOf(scene.objects)
  const optics = { ...cameraDefaults, ...lens }
  const aspect = aspectOf(optics.aspect)
  const camera = new PerspectiveCamera(
    verticalFov(optics.focal_mm, optics.sensor_mm, aspect),
    aspect,
    optics.near,
    optics.far,
  )
  world(id).decompose(camera.position, camera.quaternion, new Vector3())
  camera.quaternion.normalize()
  camera.updateMatrixWorld()
  const visible = shownIn(scene.objects)
  const { byActor } = relationsAt(scene.objects, frame)
  const project = (point: Vector3) => {
    const { x, y, z } = point.clone().project(camera)
    return z < -1 || z > 1 || !Number.isFinite(x + y + z) ? ('behind' as const) : [(1 + x) * 50, (1 - y) * 50]
  }
  return (rig: BodyRig, actor: SceneObject, extra = 0, detail = false) => {
    const mat = world(actor.id)
    const root = new Vector3().setFromMatrixPosition(mat)
    const distance = Math.hypot(camera.position.x - root.x, camera.position.z - root.z)
    const points: Record<string, Vector3> = {}
    rig.set(actor.pose ?? {})
    for (const key of detail ? [...pinned, ...joints] : pinned) points[key] = rig.point(key).applyMatrix4(mat)
    // Upper-head estimate in world space, not a claim about a particular wig.
    const crown = (points.crown = points.head.clone().add(new Vector3(0, 0.18, 0)))
    if (extra > 0) points.headwear = crown.clone().add(new Vector3(0, extra, 0))
    const props = byActor.get(actor.id)?.filter((x) => visible(x.child.id)) ?? []
    let n = 0
    for (const { child } of props) {
      const bounds = builtinModel(child.model?.builtin ?? '')?.manifest.bounds
      if (!bounds) continue
      const suffix = ++n === 1 ? '' : String(n)
      const m = world(child.id)
      // The local Y axis of our hand props runs along the shaft.
      points['prop_high' + suffix] = new Vector3(0, bounds.max[1], 0).applyMatrix4(m)
      points['prop_low' + suffix] = new Vector3(0, bounds.min[1], 0).applyMatrix4(m)
    }
    const projected = Object.fromEntries(Object.entries(points).map(([k, p]) => [k, project(p)]))
    const outside = Object.keys(projected).filter((k) => {
      const xy = projected[k]
      return xy === 'behind' || xy.some((v) => v < 0 || v > 100)
    })
    return { distance, points, projected, outside }
  }
}

type Projected = number[] | 'behind'

// Give a photographer screen directions, not a rig-space coordinate. Percent
// overflow uses the width for the sides and the height for the top / bottom.
export function frameEdges(points: Projected[]) {
  const limits: Record<string, number> = {}
  const add = (side: string, value: number) => {
    if (value > 0) limits[side] = Math.max(value, limits[side] ?? 0)
  }
  for (const point of points) {
    if (point === 'behind') continue
    const [x, y] = point
    add('左', -x)
    add('右', x - 100)
    add('上', -y)
    add('下', y - 100)
  }
  const edges = Object.entries(limits).map(
    ([side, n]) => side + '侧出画 ' + (n < 0.1 ? '<0.1' : Math.round(n * 10) / 10) + '%',
  )
  if (points.includes('behind')) edges.push('超出相机取景范围')
  return edges.join('、')
}
