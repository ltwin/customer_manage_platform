import * as T from 'three'
import type { EvaluatedScene, SceneObject } from '../../creative-scene/api.ts'
import { targetForScene, visibleRegions } from '../shot.ts'
import { newCanvas } from '../shotImages.ts'
import type { Target } from '../vfxTypes.ts'
import type { Composition } from './document.ts'
import { lensCamera } from './geometry.ts'
import { sceneSurfaces } from './surfaces.ts'
import { vertex } from './shaders.ts'

// Never include source colours in a structure guide. Opacity and depth come
// from the same surfaces as the shot, so holes and holdouts survive picking.
const shader = `
in vec3 worldPoint;
in vec3 surfaceNormal;
in vec2 tex;
uniform sampler2D imageMap;
uniform bool hasImage;
uniform vec3 id;
uniform int pass;
uniform float alpha;
uniform vec2 depthRange;
out vec4 result;
void main(){
 float coverage=alpha*(hasImage?texture(imageMap,tex).a:1.);
 if(coverage<.004)discard;
 if(pass==0){
   result=vec4(id,coverage);
   return;
 }
 if(length(id)==0.){result=vec4(0.);return;}
 vec3 n=normalize(surfaceNormal)*(gl_FrontFacing?1.:-1.);
 if(pass==1){
   float z=-(viewMatrix*vec4(worldPoint,1.)).z;
   float t=clamp((z-depthRange.x)/max(.001,depthRange.y-depthRange.x),0.,1.);
   result=vec4(vec3(.98-.86*t),coverage);
 }else if(pass==2){
   result=vec4(.5+.5*(mat3(viewMatrix)*n),coverage);
 }else{
   float diffuse=max(dot(n,normalize(vec3(-.45,.82,.55))),0.);
   float rim=1.-max(dot(normalize(cameraPosition-worldPoint),n),0.);
   result=vec4(vec3(.51,.54,.58)+.37*diffuse+.08*rim*rim,coverage);
 }
}`

export function outline(pixels: ImageData, colour = [102, 217, 255, 235], radius = 2) {
  const { width, height, data } = pixels
  const c = newCanvas(width, height),
    ctx = c.getContext('2d')!
  const out = ctx.createImageData(width, height)
  const dx = 4 * radius,
    dy = dx * width
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = (y * width + x) * 4 + 3
      if (data[a] < 128) continue
      if (
        x < radius ||
        y < radius ||
        x >= width - radius ||
        y >= height - radius ||
        data[a - dx] < 128 ||
        data[a + dx] < 128 ||
        data[a - dy] < 128 ||
        data[a + dy] < 128
      )
        out.data.set(colour, a - 3)
    }
  }
  ctx.putImageData(out, 0, 0)
  return c
}

export function hasAncestor(objects: ReadonlyMap<string, SceneObject>, id: string, ancestor: string) {
  let current = objects.get(id)
  for (let i = 0; current && i <= objects.size; i++) {
    if (current.id === ancestor) return true
    current = current.parent_id ? objects.get(current.parent_id) : undefined
  }
  return false
}
type Options = {
  target?: Target
  selected?: ReadonlySet<string>
  guide?: boolean
  keepObjects?: ReadonlySet<string>
  native?: (id: string) => T.Object3D | null
}

export function structure(
  scene: EvaluatedScene,
  cameraId: string,
  doc: Composition,
  side: number,
  opts: Options = {},
) {
  const { camera, width, height } = lensCamera(scene, cameraId, side)
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: false })
  const dispose = new Set<{ dispose: () => void }>()
  const own = <A extends { dispose: () => void }>(v: A) => {
    dispose.add(v)
    return v
  }
  const world = new T.Scene()
  const output = own(new T.WebGLRenderTarget(width, height))
  const objects = new Map(scene.objects.map((o) => [o.id, o]))
  const targets: Target[] = []
  const materials: T.ShaderMaterial[] = []
  const depthRange = new T.Vector2(Infinity, 0)
  try {
    const surfaces = sceneSurfaces(scene, doc, world, own, opts.native)
    const seen = new Map<string, number>()
    for (const s of surfaces) {
      const o = s.object
      const participating =
        s.entry.flags.visible &&
        (!opts.selected || opts.selected.has(o.id)) &&
        (!opts.target || hasAncestor(objects, o.id, opts.target.id))
      s.mesh.visible = participating || s.entry.flags.block
      if (!s.mesh.visible) continue
      let index = 0
      if (participating) {
        const target =
          opts.target ??
          (s.image || opts.keepObjects?.has(o.id)
            ? { id: o.id, name: o.name }
            : targetForScene(scene.objects, o.id)!)
        index = seen.get(target.id) ?? targets.push(target)
        seen.set(target.id, index)
        const g = s.mesh.geometry
        if (!g.boundingBox) g.computeBoundingBox()
        const box = g
          .boundingBox!.clone()
          .applyMatrix4(camera.matrixWorldInverse.clone().multiply(s.mesh.matrixWorld))
        // Large catch planes extend behind the lens. Keep most of the available
        // tonal range for objects near the camera's focus.
        if (box.max.z < -camera.near) {
          depthRange.x = Math.min(depthRange.x, -box.max.z)
          depthRange.y = Math.max(depthRange.y, -box.min.z)
        }
      }
      const id = new T.Vector3(index >> 16, (index >> 8) & 255, index & 255).multiplyScalar(1 / 255)
      const mat = own(
        new T.ShaderMaterial({
          vertexShader: vertex,
          fragmentShader: shader,
          glslVersion: T.GLSL3,
          side: T.DoubleSide,
          blending: T.NoBlending,
          uniforms: {
            id: { value: id },
            alpha: { value: s.beauty.opacity },
            imageMap: { value: s.image },
            hasImage: { value: !!s.image },
            depthRange: { value: depthRange },
            pass: { value: 0 },
          },
        }),
      )
      materials.push(mat)
      s.mesh.material = mat
    }
    if (!Number.isFinite(depthRange.x)) depthRange.set(camera.near, Math.max(10, camera.position.length() * 2))
    else depthRange.set(Math.max(camera.near, depthRange.x - 0.5), depthRange.y + 0.75)
    renderer.setRenderTarget(output)
    const bytes = new Uint8Array(width * height * 4)
    function capture(pass: number) {
      for (const material of materials) material.uniforms.pass.value = pass
      renderer.render(world, camera)
      renderer.readRenderTargetPixels(output, 0, 0, width, height, bytes)
      // Read the raw attachment to preserve IDs even in partially transparent pixels.
      const pixels = new ImageData(width, height)
      const stride = width * 4
      for (let y = 0; y < height; y++)
        pixels.data.set(bytes.subarray(y * stride, (y + 1) * stride), (height - 1 - y) * stride)
      return pixels
    }
    function jpeg(pass: number, background: string) {
      const c = newCanvas(width, height),
        ctx = c.getContext('2d')!
      ctx.putImageData(capture(pass), 0, 0)
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = background
      ctx.fillRect(0, 0, width, height)
      return c.toDataURL('image/jpeg', 0.93)
    }
    const pixels = capture(0)
    const picking =
      opts.guide && !opts.target
        ? { pixels: new ImageData(pixels.data.slice(), width, height), targets }
        : undefined
    const parts = visibleRegions(pixels.data, width, targets)
    const silhouetteCanvas = newCanvas(width, height)
    silhouetteCanvas.getContext('2d')!.putImageData(pixels, 0, 0)
    if (!parts.length) throw Error('所选物件没有可见区域，请检查入镜、遮挡和机位')
    return {
      parts,
      picking,
      silhouetteCanvas,
      depthDataUrl: jpeg(1, '#0c0d11'),
      normalDataUrl: opts.guide ? '' : jpeg(2, '#7c82f4'),
      contourDataUrl: opts.guide ? outline(pixels).toDataURL() : '',
      clayDataUrl: opts.guide ? jpeg(3, '#25272c') : '',
    }
  } finally {
    renderer.setRenderTarget(null)
    dispose.forEach((r) => r.dispose())
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
