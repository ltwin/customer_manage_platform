import { Color, type Scene } from 'three'
import type { SceneEnvironment } from '../api.ts'
import { SKY_LAYER } from './sceneRenderer.ts'
import { disposeSky, panoramaSky } from './sky.ts'
import { hdriFailure, hdriGain, type Panorama } from '../world/hdri.ts'

type Sky = SceneEnvironment['sky']
export const pendingPanoramas = new WeakMap<Scene, Promise<boolean>>()

export async function waitForPanorama(scene: Scene) {
  if ((await pendingPanoramas.get(scene)) === false) throw new Error(hdriFailure)
}

export function installPanorama(scene: Scene, map: Panorama) {
  const sky = panoramaSky(map.texture)
  sky.mesh.layers.set(SKY_LAYER)
  scene.add(sky.mesh)
  scene.environment = map.environment
  return {
    update(s: Sky) {
      const angle = ((s.rotation_deg ?? 0) * Math.PI) / 180
      const gain = hdriGain(s)
      const visible = s.background_visible !== false
      const blur = s.background_blur ?? 0
      // Document Y-up → view Z-up. PMREM applies its render-target Y flip
      // before material rotation, but after background rotation (r186).
      scene.environmentRotation.set(-Math.PI / 2, angle, 0, 'XYZ')
      scene.backgroundRotation.set(Math.PI / 2, angle, 0, 'XYZ')
      scene.userData.panoramaGain = gain
      scene.environmentIntensity = scene.backgroundIntensity = gain
      scene.backgroundBlurriness = blur
      sky.angle.value = angle
      sky.gain.value = gain
      sky.mesh.visible = visible && !blur
      scene.background = !visible ? new Color(s.background_color ?? '#1a1a1a') : blur ? map.environment : null
    },
    dispose() {
      sky.mesh.removeFromParent()
      disposeSky(sky.mesh)
      scene.background = scene.environment = null
      delete scene.userData.panoramaGain
      scene.environmentIntensity = scene.backgroundIntensity = 1
      scene.backgroundBlurriness = 0
      scene.environmentRotation.set(0, 0, 0)
      scene.backgroundRotation.set(0, 0, 0)
    },
  }
}
