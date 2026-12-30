import {
  AmbientLight,
  Color,
  DirectionalLight,
  MeshStandardMaterial,
  SRGBColorSpace,
  type Camera,
  type Object3D,
} from 'three'
import { type ViewDevice, applyViewCamera } from '../creative-scene/viewportSession.ts'
import { ViewOutput } from '../creative-scene/render/canvasTarget.ts'
import { prepareStudio } from '../shootpose/studio.ts'
import type { SceneGPU } from '../creative-scene/render/gpu.ts'

function auxiliaryResources() {
  const output = new ViewOutput(document.createElement('canvas'))
  const fill = new AmbientLight(0xe0edff, 1)
  const key = new DirectionalLight(0xfff6eb, 2.45)
  const surface = new MeshStandardMaterial({ color: '#d8d5d1', roughness: 0.85 })
  const background = new Color('#424851')
  return {
    output,
    fill,
    key,
    surface,
    background,
    dispose: () => {
      surface.dispose()
      fill.dispose()
      key.dispose()
      output.dispose()
    },
  }
}
// Draw only the geometry needed for a pose check. Nothing is cloned except
// the auxiliary camera. Always restore the main scene before the next pass.
function proof(
  host: ViewDevice,
  gpu: SceneGPU,
  eye: Camera,
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
  only?: ReadonlySet<string>,
) {
  const { scene } = host
  if (gpu.isLost() || !canvas.isConnected) return
  const { output, fill, key, surface, background } = gpu.cache('composition-only', auxiliaryResources)
  const camera = eye.clone()
  applyViewCamera(camera, eye)
  const previous = [scene.environment, scene.background, scene.overrideMaterial, scene.fog] as const
  const skipped: Object3D[] = []
  const r = gpu.renderer
  const color = r.outputColorSpace
  const draw = () => {
    const target = canvas.getContext('2d', { alpha: false })
    if (!target) return
    const width = Math.max(1, w),
      height = Math.max(1, h)
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    try {
      camera.layers.set(0)
      scene.traverseVisible((o) => {
        const id = o.userData.objectID
        if ('isLight' in o || (only && id && !only.has(id) && !o.children.some((ch) => ch.userData.objectID)))
          skipped.push(o)
      })
      for (const o of skipped) o.visible = false
      scene.environment = null
      scene.background = background
      scene.overrideMaterial = surface
      scene.fog = null
      key.position.set(-2, 3, 5).applyQuaternion(camera.quaternion)
      scene.add(fill, key)
      r.outputColorSpace = SRGBColorSpace
      const c = r.domElement
      if (c.width !== width || c.height !== height) r.setSize(width, height, false)
      gpu.advanceFrame()
      r.render(scene, camera)
      target.drawImage(c, 0, 0)
    } finally {
      r.outputColorSpace = color
      scene.remove(fill, key)
      for (const o of skipped) o.visible = true
      ;[scene.environment, scene.background, scene.overrideMaterial, scene.fog] = previous
    }
  }
  if (gpu.backend === 'webgpu') output.run(gpu, draw)
  else draw()
}
export function auxiliary(
  host: ViewDevice,
  eye: Camera,
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
  only?: ReadonlySet<string>,
) {
  if (host.gpu.backend === 'webgpu') proof(host, host.gpu, eye, canvas, w, h, only)
  else void prepareStudio().then((gpu) => proof(host, gpu, eye, canvas, w, h, only))
}
