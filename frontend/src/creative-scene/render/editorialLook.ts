import {
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  type Material,
  AmbientLight,
  HemisphereLight,
  DirectionalLight,
  type Scene,
} from 'three'
import type { SceneGPU } from './gpu.ts'
import type { EvaluatedScene } from '../api.ts'
import type { DisplayMode } from '../state/sceneStore.ts'
import { SKY_LAYER } from './sceneRenderer.ts'
import { roomEnvironment } from './sky.ts'

// Display materials are scoped to the draw. Helpers are separate layers and
// neither these tints nor the modelling lights belong in the shot.
function resources() {
  const clay = (color: string) =>
    new MeshStandardMaterial({ color, side: DoubleSide, roughness: 0.91, metalness: 0 })
  const model = clay('#e4ddd3'),
    prop = clay('#979fab'),
    wall = clay('#626c7b'),
    floor = clay('#515c6e')
  const ink = new MeshBasicMaterial({ color: '#16202b', side: DoubleSide })
  const wire = new MeshBasicMaterial({
    color: '#9aa4b3',
    wireframe: true,
    transparent: true,
    opacity: 0.68,
    depthTest: false,
    depthWrite: false,
  })
  const bg = new Color('#3d4653'),
    white = new Color('#edece6'),
    dark = new Color('#2c3239'),
    preview = new Color('#5b5d61')
  const up = new HemisphereLight(0xe0ecff, 0xe5dbd1, 0.65)
  up.position.set(0, 0, 1)
  const key = new DirectionalLight(0xfff5e8, 4.1)
  key.userData.studio = true
  const fill = new AmbientLight(0xffffff, 0.45)
  const lights = [key, up, fill]
  return {
    model,
    prop,
    wall,
    floor,
    ink,
    wire,
    bg,
    white,
    dark,
    preview,
    lights,
    dispose: () => {
      for (const item of [model, wall, prop, floor, ink, wire, ...lights]) item.dispose()
    },
  }
}

export function editorialLook<T>(
  gpu: SceneGPU,
  scene: Scene,
  data: EvaluatedScene,
  display: DisplayMode,
  silhouette: boolean,
  draw: () => T,
): T {
  if (display === 'rendered' && !silhouette) return draw()
  const s = gpu.cache('viewport-materials', resources)
  const saved = [
    scene.environment,
    scene.background,
    scene.fog,
    scene.environmentIntensity,
    scene.backgroundIntensity,
    scene.userData,
  ] as const
  const swap = new Map<Mesh, Material | Material[]>()
  const hidden: Object3D[] = []
  const items = new Map(data.objects.map((o) => [o.id, o]))
  const clay = display === 'solid' && !silhouette
  try {
    scene.traverseVisible((obj) => {
      if ('isLight' in obj || obj.layers.isEnabled(SKY_LAYER)) {
        hidden.push(obj)
        return
      }
      if (!(obj instanceof Mesh) || !obj.layers.isEnabled(0) || (!silhouette && display === 'preview')) return
      let owner: Object3D | null = obj
      while (owner && !owner.userData.objectID) owner = owner.parent
      const item = owner && items.get(owner.userData.objectID)
      if (!item || item.camera || item.light) return
      if (silhouette && !item.model) {
        hidden.push(obj)
        return
      }
      swap.set(obj, obj.material)
      obj.material = silhouette
        ? s.ink
        : display === 'wireframe'
          ? s.wire
          : item.model
            ? item.pose || item.model.builtin?.startsWith('body_')
              ? s.model
              : s.prop
            : item.primitive?.builtin === 'ground@1'
              ? s.floor
              : s.wall
    })
    for (const o of hidden) o.visible = false
    scene.userData = {}
    scene.environment =
      display === 'preview' && !silhouette
        ? gpu.cache('room', () => roomEnvironment(gpu.renderer)).texture
        : null
    scene.environmentIntensity = 1
    scene.backgroundIntensity = 1
    scene.background = silhouette ? s.white : clay ? s.bg : display === 'preview' ? s.preview : s.dark
    scene.fog = null
    if (clay) scene.add(...s.lights)
    return draw()
  } finally {
    if (clay) scene.remove(...s.lights)
    for (const [mesh, material] of swap) mesh.material = material
    for (const obj of hidden) obj.visible = true
    ;[
      scene.environment,
      scene.background,
      scene.fog,
      scene.environmentIntensity,
      scene.backgroundIntensity,
      scene.userData,
    ] = saved
  }
}
