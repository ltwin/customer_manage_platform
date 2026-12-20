import * as T from 'three'
import { projections, type Emitter } from '../light.ts'
import { vertex } from '../shaders.ts'
import type { Surface } from '../lightingPass.ts'
import { activeRig } from './geometry.ts'
import { silhouetteOf } from './match.ts'
import type { ElementImage } from '../document.ts'
import type { Part } from './model.ts'

type Own = <A extends { dispose: () => void }>(v: A) => A
const normals = `
in vec3 surfaceNormal;
out vec4 value;
void main(){
 value=vec4(normalize(surfaceNormal)*(gl_FrontFacing?1.:-1.),gl_FragCoord.z);
}`
const filters = { minFilter: T.NearestFilter, magFilter: T.NearestFilter, generateMipmaps: false } as const

// Only pixels not represented by solid triangles need the photographed
// edge as a secondary, fractional caster. Never add the whole card twice.
const edges = new WeakMap<ElementImage, { parts: Part[]; data: Uint8Array }>()
export function fringeTexture(image: ElementImage, parts: Part[]) {
  const w = image.pixels.width,
    h = image.pixels.height
  const hit = edges.get(image)
  let data: Uint8Array
  if (hit?.parts === parts) data = hit.data
  else {
    const mask = silhouetteOf(parts, image.bounds, w, h)
    const source = image.pixels.getContext('2d')!.getImageData(0, 0, w, h).data
    data = new Uint8Array(w * h)
    for (let i = 0; i < mask.length; i++) if (!mask[i]) data[i] = source[i * 4 + 3]
    edges.set(image, { parts, data })
  }
  const tex = new T.DataTexture(data, w, h, T.RedFormat)
  tex.flipY = true
  tex.needsUpdate = true
  return tex
}

// Fit storage to the projected support, preserving the original camera,
// sample grid and precision. A box crossing the near plane is not safe
// for perspective division, so keep the entire target for that case.
export function profileBounds(
  bounds: T.Box3,
  world: T.Matrix4,
  camera: T.PerspectiveCamera | T.OrthographicCamera,
  width: number,
  height: number,
  final = false,
) {
  const view = bounds.clone().applyMatrix4(camera.matrixWorldInverse.clone().multiply(world))
  if (view.min.z > -camera.near || view.max.z < -camera.far) return
  if (view.max.z >= -camera.near) return { x: 0, y: 0, width, height }
  view.applyMatrix4(camera.projectionMatrix)
  if (view.min.x > 1 || view.min.y > 1 || view.max.x < -1 || view.max.y < -1) return
  // On export keep the raster origin unchanged. Offsetting the viewport
  // can perturb interpolated depth by a ULP on Metal, changing a receipt.
  const x = final ? 0 : Math.max(0, Math.floor(((view.min.x + 1) * 0.5 * width - 1) / 32) * 32)
  const y = final ? 0 : Math.max(0, Math.floor(((view.min.y + 1) * 0.5 * height - 1) / 32) * 32)
  const right = Math.min(width, Math.ceil((view.max.x + 1) * 0.5 * width) + 1)
  const top = Math.min(height, Math.ceil((view.max.y + 1) * 0.5 * height) + 1)
  if (right <= x || top <= y) return
  return { x, y, width: right - x, height: top - y }
}
export function meshPass(
  renderer: T.WebGLRenderer,
  camera: T.PerspectiveCamera | T.OrthographicCamera,
  own: Own,
  final: boolean,
) {
  const aux = new T.Scene()
  const material = own(
    new T.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: normals,
      side: T.DoubleSide,
      glslVersion: T.GLSL3,
      blending: T.NoBlending,
    }),
  )
  const depth = own(new T.MeshBasicMaterial({ side: T.DoubleSide, colorWrite: false }))
  const draw = (s: Surface, geometry: T.BufferGeometry, m: T.Material) => {
    const mesh = new T.Mesh(geometry, m)
    mesh.matrixAutoUpdate = false
    mesh.matrix.copy(s.mesh.matrix)
    aux.clear()
    aux.add(mesh)
  }
  const worldFromClip = camera.matrixWorld.clone().multiply(camera.projectionMatrixInverse)
  function register(s: Surface, full = false) {
    const rig = activeRig(s.entry)
    if (!rig || !s.volume) return
    const { width, height } = renderer.domElement
    const crop = profileBounds(s.volume.boundingBox!, s.mesh.matrix, camera, width, height, final)
    if (!crop) return
    s.meshFrame = new T.Vector4(crop.x, crop.y, width, height)
    function drawProfile(geo: T.BufferGeometry | undefined, region: NonNullable<typeof crop>) {
      if (!geo) return
      const buffer = own(
        new T.WebGLRenderTarget(region.width, region.height, { ...filters, type: T.FloatType }),
      )
      buffer.viewport.set(-region.x, -region.y, width, height)
      draw(s, geo, material)
      renderer.setRenderTarget(buffer)
      renderer.clear()
      renderer.render(aux, camera)
      renderer.setRenderTarget(null)
      return buffer.texture
    }
    const normalGeometry = full ? s.volume : s.proxy?.shade
    s.profile = drawProfile(normalGeometry, crop)
    s.cameraProfile =
      s.proxy?.block === normalGeometry
        ? s.profile
        : rig.depth
          ? drawProfile(s.proxy?.block, crop)
          : undefined
    return worldFromClip
  }
  // One isolated shadow atlas can be reused sequentially across subjects.
  // This lets an in-place subject self-shadow even with ground casting off.
  const pool = new Map<boolean, T.WebGLRenderTarget>()
  function self(s: Surface, light: Emitter, sum: T.ShaderMaterial, destination: T.WebGLRenderTarget) {
    const geometry = s.proxy!.block!
    const { matrices, cameras, near, far, span } = projections(
      light,
      geometry.boundingBox!.clone().applyMatrix4(s.mesh.matrix),
    )
    const directional = light.spec.type === 'directional'
    const resolution = (directional ? 1024 : 512) * (final ? 2 : 1)
    let target = pool.get(directional)
    if (!target) {
      const w = resolution * (directional ? 1 : 3),
        h = resolution * (directional ? 1 : 2)
      if (Math.max(w, h) > renderer.capabilities.maxTextureSize) throw Error('无法分配模型自身遮光贴图')
      target = own(
        new T.WebGLRenderTarget(w, h, {
          ...filters,
          depthTexture: new T.DepthTexture(w, h, T.UnsignedIntType),
        }),
      )
      pool.set(directional, target)
    }
    draw(s, geometry, depth)
    target.viewport.set(0, 0, target.width, target.height)
    renderer.setRenderTarget(target)
    renderer.clear()
    for (const [i, c] of cameras.entries()) {
      target.viewport.set((i % 3) * resolution, Math.floor(i / 3) * resolution, resolution, resolution)
      renderer.setRenderTarget(target)
      renderer.render(aux, c)
    }
    sum.uniforms.selfMatrices.value = matrices
    sum.uniforms.selfDepth.value = target.depthTexture
    sum.uniforms.selfInfo.value.set(near, far, span, resolution)
    draw(s, s.mesh.geometry, sum)
    renderer.setRenderTarget(destination)
    renderer.render(aux, camera)
  }
  return { register, self }
}
