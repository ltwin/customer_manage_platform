import { isPhysical } from '../../creative-scene/world/physicalSky.ts'
import * as T from 'three'
import type { EvaluatedScene, SceneObject } from '../../creative-scene/api.ts'
import { lightDefaultsOf } from '../../creative-scene/timeline/channels.ts'
import { worldOf } from '../../creative-scene/state/world.ts'
import { sunLight } from '../../creative-scene/render/litLook.ts'
import { physicalSun, sunVector } from '../../creative-scene/world/astro.ts'
import { effectiveObjects } from './document.ts'

type Spec = NonNullable<SceneObject['light']>
export type Emitter = {
  id: string
  name: string
  spec: Required<Spec>
  at: T.Vector3
  // Direction from a lit point towards a directional light. Spot and area
  // lights emit down local -Z, as they do in SceneLight.
  axis: T.Vector3
  rotation: T.Quaternion
  color: T.Color
  size: number
}
export const SKY = 'environment:sky'
export function sceneLights(scene: EvaluatedScene): Emitter[] {
  const world = worldOf(scene.objects),
    lights: Emitter[] = []
  for (const o of effectiveObjects(scene.objects)) {
    if (!o.light || o.kind !== 'light') continue
    const spec = { ...lightDefaultsOf(o.light.type), ...o.light }
    const matrix = world(o.id)
    const at = new T.Vector3(),
      rotation = new T.Quaternion(),
      scale = new T.Vector3()
    matrix.decompose(at, rotation, scale)
    const axis = new T.Vector3(0, 0, 1).transformDirection(matrix)
    if (spec.type === 'area') {
      spec.width *= Math.abs(scale.x)
      spec.height *= Math.abs(scale.y)
    }
    const size =
      spec.type === 'area'
        ? Math.sqrt(spec.width * spec.height) / 2
        : spec.type === 'directional'
          ? Math.tan((spec.angular_diameter_deg * Math.PI) / 360)
          : spec.radius_m
    lights.push({ id: o.id, name: o.name, spec, at, axis, rotation, color: new T.Color(spec.color), size })
  }
  const sky = scene.environment.sky
  if (sky.kind === 'procedural' || sky.kind === 'physical') {
    const { elevationDeg, azimuthDeg } = isPhysical(sky)
      ? physicalSun(sky)
      : { elevationDeg: sky.sun_elevation_deg ?? 35, azimuthDeg: sky.sun_azimuth_deg ?? 135 }
    const { intensity, color } = sunLight(elevationDeg, sky.turbidity)
    const spec = { ...lightDefaultsOf('directional'), type: 'directional' as const, cast_shadow: true, intensity }
    const axis = sunVector(elevationDeg, azimuthDeg)
    lights.push({
      id: SKY,
      name: '环境太阳',
      spec,
      axis,
      at: new T.Vector3(),
      rotation: new T.Quaternion(),
      color,
      size: Math.tan((spec.angular_diameter_deg * Math.PI) / 360),
    })
  }
  return lights
}
export function ambientOf(scene: EvaluatedScene) {
  const env = scene.environment
  const fill = new T.Color(env.ambient.color).multiplyScalar(env.ambient.intensity)
  if (env.sky.kind === 'color' && env.sky.color) fill.add(new T.Color(env.sky.color))
  return fill
}
export const faceAxes = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
] as const
// One atlas is live at a time, independent of the number of emitters.
export function projections(light: Emitter, casters: T.Box3) {
  const sun = light.spec.type === 'directional'
  const bounds = casters.isEmpty() ? new T.Box3(new T.Vector3(-1, -1, -1), new T.Vector3(1, 1, 1)) : casters
  const center = bounds.getCenter(new T.Vector3())
  const diameter = Math.max(0.01, bounds.getSize(new T.Vector3()).length())
  const span = diameter * 1.12 + 0.02
  let cameras: (T.OrthographicCamera | T.PerspectiveCamera)[]
  if (sun) {
    const camera = new T.OrthographicCamera(-span / 2, span / 2, span / 2, -span / 2, 0.01, Math.max(80, span * 6))
    camera.position.copy(center).addScaledVector(light.axis, span / 2 + 0.1)
    if (Math.abs(light.axis.y) > 0.999) camera.up.set(0, 0, 1)
    camera.lookAt(center)
    cameras = [camera]
  } else {
    const far = Math.max(1, span + center.distanceTo(light.at) + 0.1)
    const near = Math.max(0.002, Math.min(far * 0.0005, bounds.distanceToPoint(light.at) * 0.3))
    cameras = faceAxes.map((axis) => {
      const camera = new T.PerspectiveCamera(90, 1, near, far)
      camera.position.copy(light.at)
      if (axis[1]) camera.up.set(0, 0, 1)
      camera.lookAt(light.at.clone().add(new T.Vector3(...axis)))
      return camera
    })
  }
  const matrices = cameras.map((c) => {
    c.updateMatrixWorld()
    return c.projectionMatrix.clone().multiply(c.matrixWorldInverse)
  })
  while (matrices.length < 6) matrices.push(matrices[0])
  return { cameras, matrices, span, near: cameras[0].near, far: cameras[0].far }
}
