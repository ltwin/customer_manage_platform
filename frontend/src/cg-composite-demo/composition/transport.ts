import * as T from 'three'
import { texture, normalView, screenUV } from 'three/tsl'
import type { EvaluatedScene } from '../../creative-scene/api.ts'
import { cameraFraming, type Framing } from '../../creative-scene/host/framing.ts'
import { openShooter } from '../../creative-scene/host/render.ts'
import { makeMaterial } from '../../creative-scene/materials/instances.ts'
import { catalogMaterial } from '../../creative-scene/materials/resolve.ts'
import { principledID } from '../../creative-scene/materials/catalog.ts'
import { docToView } from '../../creative-scene/space.ts'
import { effectiveEngine } from '../../creative-scene/render/engines.ts'
import { newCanvas } from '../shotImages.ts'
import { type Composition, type Entry, isLit, sceneForGeometry } from './document.ts'
import type { Frame, Options, LayerFrame } from './renderer.ts'
import { type Emitter, SKY, sceneLights } from './light.ts'
import { lampWeight } from './lightGroups.ts'
import type { Surface } from './lightingPass.ts'
import { activeRig, buildMesh } from './proxy/geometry.ts'
import { buildVolume } from './subject/volume.ts'
import { defaultShape } from './subject/types.ts'
import { readSilhouette } from './subject/field.ts'
import { lightExclusion } from './subject/normal.ts'
import { surfaceInputs } from './lightingPass.ts'
import { input, normalFrame, profile, vertex } from './shaders.ts'

type Receiver = { id: string; name: string; index: number; entry: Entry }
type Route = { receivers: Receiver[]; intensities: Map<string, number> }
type Stage = {
  routes: Route[]
  photos: T.Group
  release: Set<{ dispose(): void }>
  ownership?: Uint8ClampedArray
  protection: Map<string, Uint8ClampedArray>
  gi: boolean
}
export function stageFor(scene: EvaluatedScene, options: Options): Stage | undefined {
  if (options.onlyShadows || options.target || options.diagnostic) return
  const gi =
    effectiveEngine(scene.render.engine, 'lit', !options.observer || 'fov' in options.observer.camera) ===
    'realtime_gi'
  if (options.observer && !('fov' in options.observer.camera)) return
  if (options.onlyLights && !gi) return
  return { routes: [], photos: new T.Group(), release: new Set(), protection: new Map(), gi }
}
export function releaseStage(stage: Stage) {
  stage.photos.removeFromParent()
  for (const item of stage.release) item.dispose()
}

// Traced hits use the same vertex colours as the native material table.
// Bake projection in the original binding, never from the moving viewer.
function photoSurface(s: Surface, stage: Stage, capture: (world: T.Scene) => HTMLCanvasElement) {
  const image = s.entry.image!
  const subject = s.entry.subject
  const rig = activeRig(s.entry)
  const parts = rig?.parts.filter((p) => p.enabled && p.shade !== false)
  const shape = subject?.proxyMode === 'volume' ? subject.shape : undefined
  const g =
    rig && parts?.length
      ? buildMesh(image, { ...rig, parts }, s.mesh.geometry, true)
      : buildVolume(
          readSilhouette(image.pixels),
          shape ?? { ...defaultShape, depth: 0.0001, roundness: 0 },
          s.mesh.geometry,
        )
  stage.release.add(g)
  const { width, height } = image.pixels
  const rgba = image.pixels.getContext('2d')!.getImageData(0, 0, width, height).data
  const uv = g.getAttribute('uv')
  const values = new Float32Array(uv.count * 3)
  const color = new T.Color()
  for (let i = 0; i < uv.count; i++) {
    const x = Math.min(width - 1, Math.max(0, Math.floor(uv.getX(i) * width)))
    const y = Math.min(height - 1, Math.max(0, Math.floor((1 - uv.getY(i)) * height)))
    const j = 4 * (y * width + x)
    color.setRGB(rgba[j] / 255, rgba[j + 1] / 255, rgba[j + 2] / 255, T.SRGBColorSpace).toArray(values, i * 3)
  }
  g.setAttribute('color', new T.BufferAttribute(values, 3))
  const slot = catalogMaterial(principledID, {
    color: '#ffffff',
    roughness: 0.74,
    metalness: 0,
    vertex_color: true,
  })!
  const material = makeMaterial(slot, true)
  stage.release.add(material)
  // Sample the resolved camera-facing normal exactly once. Applying the
  // original tangent map over the curved proxy would add its large forms twice.
  if (s.normalInputs) {
    const shader = new T.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader:
        input +
        profile +
        normalFrame +
        `
        uniform sampler2D joinedSurface;
        out vec4 result;
        void main(){
          coverage();
          vec3 n=worldNormal();
          if(shapeAtPixel().w>0.){
            vec3 v=texelFetch(joinedSurface,ivec2(gl_FragCoord.xy)-ivec2(meshFrame.xy),0).xyz;
            if(dot(v,v)>.01)n=normalize(v);
          }
          result=vec4(.5+.5*mat3(viewMatrix)*n,1.);
        }`,
      glslVersion: T.GLSL3,
      side: T.DoubleSide,
      uniforms: {
        ...s.normalInputs,
        ...Object.fromEntries(Object.entries(surfaceInputs(s)).map(([k, value]) => [k, { value }])),
      },
    })
    const card = new T.Mesh(s.mesh.geometry, shader)
    card.matrixAutoUpdate = false
    card.matrix.copy(s.mesh.matrixWorld)
    try {
      const tex = new T.CanvasTexture(capture(new T.Scene().add(card)))
      stage.release.add(tex)
      tex.flipY = false
      tex.generateMipmaps = false
      tex.minFilter = T.LinearFilter
      const resolved = texture(tex, screenUV)
      material.normalNode = resolved.a
        .greaterThan(0.5)
        .select(resolved.rgb.mul(2).sub(1).normalize(), normalView)
    } finally {
      shader.dispose()
    }
  }
  const mesh = new T.Mesh(g, material)
  mesh.userData.objectID = s.object.id
  mesh.matrixAutoUpdate = false
  mesh.matrix.copy(s.mesh.matrixWorld)
  stage.photos.add(mesh)
  return g
}

const pixels = (c: HTMLCanvasElement) => c.getContext('2d')!.getImageData(0, 0, c.width, c.height)
const idVertex =
  'out vec2 tex; void main(){ tex=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }'
const idFragment = `
in vec2 tex;
out vec4 result;
uniform vec3 code;
uniform bool photo;
uniform bool protect;
uniform sampler2D mask;
uniform sampler2D image;
void main(){
  float a=photo?texture(image,tex).a:1.;
  if(a<.004)discard;
  if(protect)a*=1.-texture(mask,tex).a;
  result=vec4(code*a,a);
}`
// Draw an ID mask at the identical projection. A foreground image can
// receive light but its proxy's RGB must never leak onto another layer.
export function registerStage(
  stage: Stage,
  surfaces: Surface[],
  lights: Emitter[],
  options: Options,
  capture: (world: T.Scene) => HTMLCanvasElement,
  own: <A extends { dispose(): void }>(a: A) => A,
) {
  const labels = new T.Scene()
  const routes = new Map<string, Route>()
  const seen = new Set<string>()
  for (const s of surfaces) {
    const { object: o, entry: e, index } = s
    if (e.fittedProxy || (!e.flags.visible && !e.flags.block)) continue
    const hidden = !e.flags.visible && !(s.image && e.image?.aligned && e.flags.block)
    const photo = !!s.image && stage.gi && !hidden
    const geo = photo ? photoSurface(s, stage, capture) : s.mesh.geometry
    const color = new T.Vector3(index & 255, (index >> 8) & 255, (index >> 16) & 255).divideScalar(255)
    const material = own(
      new T.ShaderMaterial({
        glslVersion: T.GLSL3,
        vertexShader: idVertex,
        fragmentShader: idFragment,
        side: T.DoubleSide,
        uniforms: {
          code: { value: color },
          photo: { value: false },
          protect: { value: false },
          mask: { value: null },
          image: { value: null },
        },
      }),
    )
    if (s.image && !photo) {
      material.uniforms.photo.value = true
      material.uniforms.image.value = s.image
    }
    const label = new T.Mesh(geo, material)
    label.matrixAutoUpdate = false
    label.matrix.copy(s.mesh.matrixWorld)
    labels.add(label)
    if (hidden || (s.image && !photo) || seen.has(o.id)) continue
    seen.add(o.id)
    const wants = (key: string) => !options.passKeys || options.passKeys.has(key + ':' + o.id)
    const direct = !s.image && !options.onlyLights && wants('object')
    const gi = stage.gi && (wants('indirect') || wants('reflection'))
    if (!direct && !gi) continue
    if (s.image && (e.subject?.muted || !lights.some((l) => isLit(e, l.id) && lampWeight(e, l.id) > 0)))
      continue
    if (s.image) {
      const exclusion = lightExclusion(e.image!, e.subject?.exclude)
      const stencil = own(material.clone())
      stencil.uniforms.photo.value = true
      stencil.uniforms.image.value = s.image
      if (exclusion) {
        stencil.uniforms.protect.value = true
        stencil.uniforms.mask.value = own(new T.CanvasTexture(exclusion))
      }
      const plane = new T.Mesh(s.mesh.geometry, stencil)
      plane.matrixAutoUpdate = false
      plane.matrix.copy(s.mesh.matrixWorld)
      stage.protection.set(o.id, pixels(capture(new T.Scene().add(plane))).data)
    }
    // Each distinct light linking / weighting gets its own integral.
    const intensities = new Map(
      lights.map((l) => [l.id, isLit(e, l.id) ? l.spec.intensity * lampWeight(e, l.id) : 0]),
    )
    const signature = JSON.stringify([...intensities])
    const route = routes.get(signature) ?? { receivers: [], intensities }
    route.receivers.push({ id: o.id, name: o.name, index, entry: e })
    routes.set(signature, route)
  }
  stage.routes = [...routes.values()]
  if (stage.routes.length) stage.ownership = pixels(capture(labels)).data
  stage.photos.quaternion.copy(docToView)
}

function framing(scene: EvaluatedScene, id: string, options: Options): Framing {
  const base = cameraFraming(scene, id, options.side)
  if ('error' in base) throw Error(base.error)
  const view = options.observer
  if (!view) return base
  const { camera, width, height } = view
  if (!('fov' in camera)) throw Error('请切换到透视视角或照片机位')
  const q = camera.quaternion.clone().premultiply(docToView)
  const p = camera.position.clone().applyQuaternion(docToView)
  return {
    width,
    height,
    fov: camera.getEffectiveFOV(),
    near: camera.near,
    far: camera.far,
    position: [p.x, p.y, p.z],
    quaternion: [q.x, q.y, q.z, q.w],
  }
}
async function decode(blob: Blob) {
  const b = await createImageBitmap(blob)
  try {
    const c = newCanvas(b.width, b.height)
    c.getContext('2d')!.drawImage(b, 0, 0)
    return pixels(c).data
  } finally {
    b.close()
  }
}
type Plates = { direct: Uint8ClampedArray; diffuse?: Uint8ClampedArray; beauty?: Uint8ClampedArray }

// For a display-referred Screen layer L over B, C = B + (1-B)L.
// Derive L from cumulative AgX plates, not a linear RGB subtraction.
function screenStep(before: number, after: number) {
  return after <= before || before >= 255 ? 0 : (after - before) / (255 - before)
}
function applyPlates(frame: Frame, stage: Stage, receiver: Receiver, plates: Plates, options: Options) {
  const { id, name, index, entry } = receiver
  const { width, height } = frame
  const owners = stage.ownership!
  const mask = stage.protection.get(id)
  const base = !entry.image && frame.layers.find((l) => l.key === 'object:' + id)
  const body = base ? pixels(base.canvas) : undefined
  const gain = entry.image ? (entry.subject?.gain ?? 1) : 1
  const passes: LayerFrame[] = []
  const make = (key: string, title: string) => {
    if (!stage.gi || (options.passKeys && !options.passKeys.has(key + ':' + id))) return
    const canvas = newCanvas(width, height)
    passes.push({
      key: key + ':' + id,
      name: name + ' · ' + title,
      canvas,
      objectId: id,
      illumination: true,
      shadow: false,
    })
    return canvas.getContext('2d')!.createImageData(width, height)
  }
  const diffuse = make('indirect', '间接光')
  const reflection = make('reflection', '反射')
  const lightData = [diffuse, reflection]
  const { direct, beauty } = plates
  for (let i = 0; i < owners.length; i += 4) {
    if ((owners[i] | (owners[i + 1] << 8) | (owners[i + 2] << 16)) !== index || !direct[i + 3]) continue
    if (body && body.data[i + 3]) {
      body.data[i] = direct[i]
      body.data[i + 1] = direct[i + 1]
      body.data[i + 2] = direct[i + 2]
    }
    if (!plates.diffuse || !beauty || (!diffuse && !reflection)) continue
    const weight = (mask ? mask[i + 3] / 255 : direct[i + 3] / 255) * gain
    if (!weight) continue
    for (let k = i; k < i + 3; k++) {
      if (diffuse)
        diffuse.data[k] = 255 * (1 - Math.pow(1 - screenStep(direct[k], plates.diffuse[k]), weight))
      if (reflection)
        reflection.data[k] = 255 * (1 - Math.pow(1 - screenStep(plates.diffuse[k], beauty[k]), weight))
    }
    for (const pass of lightData) {
      if (!pass) continue
      const d = pass.data
      const alpha = Math.max(d[i], d[i + 1], d[i + 2])
      if (!alpha) continue
      d[i + 3] = alpha
      for (let k = i; k < i + 3; k++) d[k] = (255 * d[k]) / alpha
    }
  }
  if (base && body) base.canvas.getContext('2d')!.putImageData(body, 0, 0)
  for (const pass of passes) {
    pass.canvas
      .getContext('2d')!
      .putImageData(pass.key.startsWith('indirect:') ? diffuse! : reflection!, 0, 0)
    frame.layers.push(pass)
  }
}

// Serialise offscreen devices across the camera monitor, viewport and export.
// An obsolete preview releases its device before a new job starts.
let tail = Promise.resolve()
export function schedule<T>(run: () => Promise<T>) {
  const job = tail.then(run)
  tail = job.then(
    () => {},
    () => {},
  )
  return job
}
export async function resolveStage(
  stage: Stage,
  frame: Frame,
  scene: EvaluatedScene,
  id: string,
  doc: Composition,
  options: Options,
) {
  const { signal, progress } = options
  if (!stage.routes.length) return frame
  const lens = framing(scene, id, options)
  const geometry = sceneForGeometry(scene, doc)
  const label = stage.gi ? '实时 GI' : '工作台'
  for (const [i, route] of stage.routes.entries()) {
    signal?.throwIfAborted()
    const prefix = label + (stage.routes.length > 1 ? ' · ' + (i + 1) + '/' + stage.routes.length : '')
    progress?.(prefix + ' · 准备材质')
    const shot = {
      ...geometry,
      objects: geometry.objects.map((o) =>
        o.light
          ? { ...o, light: { ...o.light, intensity: route.intensities.get(o.id) ?? 0, cast_shadow: false } }
          : o,
      ),
    }
    // Projection and contact are authored independently in this document.
    // Keep the material pass unshadowed to avoid multiplying a shadow twice.
    const shooter = await openShooter(shot, options.models ?? {}, 'lit', (world) => {
      world.add(stage.photos)
      world.traverse((o) => {
        if (o instanceof T.Light) {
          o.castShadow = false
          if (o instanceof T.DirectionalLight && scene.environment.sky.kind !== 'color') {
            let parent: T.Object3D | null = o
            while (parent && !parent.userData.objectID) parent = parent.parent
            if (
              !parent &&
              (scene.environment.sky.kind === 'procedural' || scene.environment.sky.kind === 'physical')
            ) {
              const sun = sceneLights(scene).find((l) => l.id === SKY)?.spec.intensity
              if (sun) o.intensity *= (route.intensities.get(SKY) ?? 0) / sun
            }
          }
        }
      })
    })
    try {
      signal?.throwIfAborted()
      if (stage.gi && !shooter.world)
        throw Error('当前设备无法完成世界空间 GI。请检查 WebGPU，或明确选择工作台后重试。')
      let split: { diffuse: Blob; direct: Blob } | undefined
      const beauty = await shooter.shoot(lens, {
        kind: 'lit',
        type: 'image/png',
        transparent: true,
        use: stage.gi && !options.final ? 'view' : 'export',
        signal,
        onLightPlates: stage.gi
          ? (p) => {
              split = p
            }
          : undefined,
        onFrame: (done, total) => progress?.(prefix + ' · ' + Math.round((100 * done) / total) + '%'),
      })
      await shooter.confirm()
      signal?.throwIfAborted()
      if (stage.gi && (!split || shooter.sharedTraceFallback || shooter.finalGatherFallback))
        throw Error('世界空间 GI 未完整收敛，已保留原图层，请重试或切换工作台')
      const plates: Plates = split
        ? {
            direct: await decode(split.direct),
            diffuse: await decode(split.diffuse),
            beauty: await decode(beauty),
          }
        : { direct: await decode(beauty) }
      for (const r of route.receivers) {
        signal?.throwIfAborted()
        applyPlates(frame, stage, r, plates, options)
      }
    } finally {
      stage.photos.removeFromParent()
      shooter.close()
    }
  }
  return frame
}
