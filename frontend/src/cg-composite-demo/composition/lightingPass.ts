import * as T from 'three'
import type { SceneObject } from '../../creative-scene/api.ts'
import { shadowSet, isLit, type Composition, type Entry } from './document.ts'
import { projections, type Emitter } from './light.ts'
import { atlasFragment, vertex, lighting, screenVertex, transmission } from './shaders.ts'
import { mapTransform, normalInput } from './subject/normal.ts'

export type Surface = {
  object: SceneObject
  index: number
  mesh: T.Mesh<T.BufferGeometry, T.Material>
  entry: Entry
  image: T.Texture | null
  volume?: T.BufferGeometry
  beauty: T.Material
}
type Own = <A extends { dispose: () => void }>(value: A) => A
const uniforms = (values: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]))
export const surfaceInputs = (s: Surface) => ({ imageMap: s.image, hasImage: !!s.image, surfaceId: s.index })
export type Part = { lightId?: string; objectId?: string }
// Dropping the front object from an already rendered atlas would also drop
// the next caster behind it. Render the distinct shadow relationships once
// per emitter and restrict each accumulation to its intended receivers.
function shadowGroups(surfaces: Surface[], light: Emitter, doc: Composition) {
  const casters = shadowSet(surfaces, light.id)
  const restricted = new Map<string, Set<string>>()
  for (const id of casters) {
    const owner = doc.entries[id]?.proxyFor ?? id
    for (const receiver of doc.entries[owner]?.subject?.skipReceivers ?? []) {
      const excluded = restricted.get(receiver) ?? new Set<string>()
      excluded.add(id)
      restricted.set(receiver, excluded)
    }
  }
  if (!restricted.size || !light.spec.cast_shadow) return [{ casters, targets: null }]
  const groups = new Map<string, { casters: Set<string>; targets: Set<string> }>()
  for (const s of surfaces) {
    const id = s.object.id
    const skip = restricted.get(id)
    const key = skip ? JSON.stringify([...skip]) : ''
    let group = groups.get(key)
    if (!group) {
      group = { casters: skip ? new Set([...casters].filter((k) => !skip.has(k))) : casters, targets: new Set() }
      groups.set(key, group)
    }
    group.targets.add(id)
  }
  return [...groups.values()]
}
function fbo(w: number, h: number) {
  return new T.WebGLRenderTarget(w, h, {
    type: T.HalfFloatType,
    count: 3,
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
    generateMipmaps: false,
  })
}

export function measureLights(
  renderer: T.WebGLRenderer,
  world: T.Scene,
  camera: T.PerspectiveCamera,
  surfaces: Surface[],
  lights: Emitter[],
  doc: Composition,
  ambient: T.Color,
  own: Own,
  final: boolean,
) {
  const { width, height } = renderer.domElement
  if (!renderer.extensions.has('EXT_color_buffer_float'))
    throw Error('此设备无法输出合成所需的浮点颜色，仍可使用普通 3D 视图')
  const total = own(fbo(width, height))
  let partial: ReturnType<typeof fbo> | undefined
  const screen = new T.Scene()
  const read = own(
    new T.ShaderMaterial({
      vertexShader: screenVertex,
      fragmentShader: transmission,
      glslVersion: T.GLSL3,
      depthTest: false,
      depthWrite: false,
      blending: T.NoBlending,
      uniforms: uniforms({
        totalLight: total.textures[0],
        totalLoss: total.textures[1],
        nearLoss: total.textures[2],
        partLoss: null,
        partNear: null,
        separate: false,
        contact: false,
        ambient,
        tint: new T.Color(doc.tint).convertLinearToSRGB(),
        strength: doc.strength,
      }),
    }),
  )
  const quad = new T.Mesh(own(new T.PlaneGeometry(2, 2)), read)
  quad.frustumCulled = false
  screen.add(quad)
  const logicalIds = new Map(surfaces.map((s) => [s.object.id, s.index]))
  const inputs = surfaces.map((s) => {
    // The proxy and the original plate describe one physical caster. When
    // the plate receives shadows, its own proxy must not black out the card.
    const owner = s.entry.proxyFor && logicalIds.get(s.entry.proxyFor)
    const values = { ...surfaceInputs(s), surfaceId: owner || s.index, opacity: s.beauty.opacity }
    const channel = s.entry.subject,
      map = normalInput(s.entry)
    const normalData = map ? own(new T.CanvasTexture(map)) : null
    if (normalData) normalData.colorSpace = T.NoColorSpace
    const uv =
      channel?.normal === 'map' && channel.map && s.entry.image
        ? mapTransform(s.entry.image.bounds, channel.map.bounds)
        : [0, 0, 1, 1]
    const slopes = new T.Vector2(channel?.flipX ? -1 : 1, channel?.flipY ? -1 : 1).multiplyScalar(
      channel?.relief ?? 1,
    )
    const write = own(
      new T.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: atlasFragment,
        // The closed, mask-derived mesh replaces only the light-facing
        // silhouette. It keeps the owner's ID, preventing double and self casts.
        uniforms: uniforms({ ...values, hasImage: !!s.image && !s.volume }),
        side: T.DoubleSide,
        glslVersion: T.GLSL3,
        blending: T.NoBlending,
      }),
    )
    const sum = own(
      new T.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: lighting,
        glslVersion: T.GLSL3,
        side: T.DoubleSide,
        depthWrite: false,
        blending: T.CustomBlending,
        blendEquation: T.AddEquation,
        blendSrc: T.OneFactor,
        blendDst: T.OneFactor,
        uniforms: uniforms({
          ...values,
          mapped: !!map,
          normalData,
          normalUV: new T.Vector4().fromArray(uv),
          slopes,
          lampWeight: 1,
          linked: false,
          passive: !s.entry.flags.visible && !s.entry.flags.block,
          receives: s.entry.flags.receive,
          samples: final ? 36 : 16,
          kind: 0,
          atlas: null,
          distances: null,
          useAtlas: false,
          projections: Array.from({ length: 6 }, () => new T.Matrix4()),
          lightColor: new T.Color(),
          lightPosition: new T.Vector3(),
          lightAxis: new T.Vector3(),
          falloff: 0,
          maxDistance: 0,
          coneCos: 0,
          innerCos: 1,
          area: 1,
          sourceSize: 0,
          nearZ: 0.01,
          farZ: 100,
          span: 1,
          resolution: 1,
          isolate: 0,
        }),
      }),
    )
    // An unlit image can still catch cast shadows without replacing
    // its original exposure. Once relit, only explicitly linked lamps apply.
    const onlyReceive = !!s.image && s.entry.flags.receive && !lights.some((l) => isLit(s.entry, l.id))
    return { surface: s, write, sum, onlyReceive, original: s.mesh.geometry }
  })
  // Keep at most one target of each layout. No per-light sampler or light-count limit.
  const targets = new Map<boolean, T.WebGLRenderTarget>()
  function targetFor(directional: boolean) {
    let target = targets.get(directional)
    if (target) return target
    const resolution = directional
      ? final
        ? Math.min(4096, Math.max(2048, width, height))
        : 1024
      : final
        ? 1024
        : 512
    const w = resolution * (directional ? 1 : 3),
      h = resolution * (directional ? 1 : 2)
    if (Math.max(w, h) > renderer.capabilities.maxTextureSize) throw Error('当前设备无法分配阴影贴图')
    target = own(
      new T.WebGLRenderTarget(w, h, {
        minFilter: T.NearestFilter,
        magFilter: T.NearestFilter,
        depthTexture: new T.DepthTexture(w, h, T.UnsignedIntType),
      }),
    )
    targets.set(directional, target)
    return target
  }
  const receive = (s: Surface) => s.entry.flags.visible || s.entry.flags.block || s.entry.flags.receive
  function calculate(destination: T.WebGLRenderTarget, part?: Part) {
    renderer.setRenderTarget(destination)
    renderer.clear()
    for (const { surface: s, sum } of inputs) {
      s.mesh.visible = receive(s)
      s.mesh.material = sum
      sum.uniforms.linked.value = false
      sum.depthWrite = true
      sum.colorWrite = false
    }
    renderer.render(world, camera)
    for (const light of lights) {
      if (part?.lightId && light.id !== part.lightId) continue
      const spec = light.spec
      if (spec.intensity <= 0) continue
      const directional = spec.type === 'directional'
      const shadow = spec.cast_shadow
      for (const { casters, targets: receivers } of shadowGroups(surfaces, light, doc)) {
        const box = new T.Box3()
        for (const { surface: s, write } of inputs) {
          s.mesh.material = write
          s.mesh.visible = shadow && casters.has(s.object.id)
          if (!s.mesh.visible) continue
          if (s.volume) s.mesh.geometry = s.volume
          const g = s.mesh.geometry
          if (!g.boundingBox) g.computeBoundingBox()
          box.union(g.boundingBox!.clone().applyMatrix4(s.mesh.matrixWorld))
        }
        const { cameras, matrices, near, far, span } = projections(light, box)
        const target = box.isEmpty() ? null : targetFor(directional)
        const resolution = target ? target.width / (directional ? 1 : 3) : 1
        if (target) {
          target.viewport.set(0, 0, target.width, target.height)
          renderer.setRenderTarget(target)
          renderer.clear()
          cameras.forEach((c, i) => {
            target.viewport.set((i % 3) * resolution, Math.floor(i / 3) * resolution, resolution, resolution)
            renderer.setRenderTarget(target)
            renderer.render(world, c)
          })
        }
        const shared = {
          atlas: target?.texture ?? null,
          distances: target?.depthTexture ?? null,
          useAtlas: !!target,
          projections: matrices,
          span,
          nearZ: near,
          farZ: far,
          resolution,
          lightPosition: light.at,
          lightColor: light.color.clone().multiplyScalar(spec.intensity),
          lightAxis: light.axis,
          kind: directional ? 0 : spec.type === 'point' ? 1 : spec.type === 'spot' ? 2 : 3,
          sourceSize: light.size,
          area: spec.width * spec.height * (spec.shape === 'ellipse' ? Math.PI / 4 : 1),
          maxDistance: spec.distance,
          falloff: spec.decay,
          coneCos: Math.cos(spec.angle),
          innerCos: Math.max(Math.cos(spec.angle) + 0.000001, Math.cos(spec.angle * (1 - spec.penumbra))),
          isolate: part?.objectId ? (logicalIds.get(part.objectId) ?? -1) : 0,
        }
        for (const { surface: s, sum, onlyReceive, original } of inputs) {
          s.mesh.geometry = original
          s.mesh.visible = receive(s) && (!receivers || receivers.has(s.object.id))
          s.mesh.material = sum
          sum.depthWrite = false
          sum.colorWrite = true
          for (const [key, value] of Object.entries(shared)) sum.uniforms[key].value = value
          sum.uniforms.linked.value = onlyReceive || isLit(s.entry, light.id)
          sum.uniforms.lampWeight.value = onlyReceive ? 1 : (s.entry.subject?.weights?.[light.id] ?? 1)
        }
        renderer.setRenderTarget(destination)
        renderer.render(world, camera)
      }
    }
    renderer.setRenderTarget(null)
  }
  calculate(total)
  function readMasks(capture: (scene: T.Scene) => HTMLCanvasElement, part?: Part) {
    if (part) {
      partial ??= own(fbo(width, height))
      calculate(partial, part)
      read.uniforms.partLoss.value = partial.textures[1]
      read.uniforms.partNear.value = partial.textures[2]
    }
    read.uniforms.separate.value = !!part
    read.uniforms.contact.value = false
    const shadow = capture(screen)
    read.uniforms.contact.value = true
    const contact = capture(screen)
    return { shadow, contact }
  }
  function illumination(lightId?: string) {
    if (!lightId) return total.textures[0]
    partial ??= own(fbo(width, height))
    calculate(partial, { lightId })
    return partial.textures[0]
  }
  return { readMasks, illumination }
}
