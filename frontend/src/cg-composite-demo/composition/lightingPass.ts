import * as T from 'three'
import { activeRig } from './proxy/geometry.ts'
import { fusionPass, type SurfaceCache, type Diagnostic } from './proxy/fusion.ts'
import { meshPass, fringeTexture } from './proxy/light.ts'
import type { SceneObject } from '../../creative-scene/api.ts'
import { shadowSet, isLit, type Composition, type Entry } from './document.ts'
import { projections, type Emitter } from './light.ts'
import { atlasFragment, fringeFragment, vertex, lighting, screenVertex, transmission } from './shaders.ts'
import { lampWeight } from './lightGroups.ts'
import { readSilhouette, reliefField } from './subject/field.ts'
import { lightExclusion, mapTransform, normalInput } from './subject/normal.ts'

export type Surface = {
  object: SceneObject
  index: number
  mesh: T.Mesh<T.BufferGeometry, T.Material>
  entry: Entry
  image: T.Texture | null
  volume?: T.BufferGeometry
  proxy?: Partial<Record<'cast' | 'shade' | 'block', T.BufferGeometry>>
  cameraProfile?: T.Texture
  profile?: T.Texture
  meshFrame?: T.Vector4
  beauty: T.Material
  normalInputs?: T.ShaderMaterial['uniforms']
}
type Own = <A extends { dispose: () => void }>(value: A) => A
const uniforms = (values: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]))
export const surfaceInputs = (s: Surface) => ({
  imageMap: s.image,
  hasImage: !!s.image,
  surfaceId: s.index,
  meshProfile: s.profile ?? null,
  meshFrame: s.meshFrame ?? new T.Vector4(),
  hasProfile: !!s.profile,
  meshDepth: !!activeRig(s.entry)?.depth && !!s.cameraProfile,
  separateDepth: !!s.cameraProfile && s.profile !== s.cameraProfile,
  cameraProfile: s.cameraProfile ?? null,
})
export type Part = { lightId?: string; objectId?: string; groupId?: string; members?: string[] }

// Same bounded front/back field as the fitted caster. The source image remains
// on its registered plane. Trace only additional light, never darken the plate.
function reliefTexture(entry: Entry) {
  const shape = entry.subject?.shape
  if (!entry.image || !shape || !entry.subject?.selfOcclusion) return null
  const field = readSilhouette(entry.image.pixels)
  const { front, back } = reliefField(field, shape)
  const pixels = new Float32Array(4 * front.length)
  for (let i = 0; i < front.length; i++) {
    pixels[i * 4] = front[i]
    pixels[i * 4 + 1] = back[i]
    pixels[i * 4 + 2] = field.solid[i]
  }
  const tex = new T.DataTexture(pixels, field.width, field.height, T.RGBAFormat, T.FloatType)
  tex.needsUpdate = true
  return tex
}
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
      group = {
        casters: skip ? new Set([...casters].filter((k) => !skip.has(k))) : casters,
        targets: new Set(),
      }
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
  camera: T.PerspectiveCamera | T.OrthographicCamera,
  surfaces: Surface[],
  lights: Emitter[],
  doc: Composition,
  ambient: T.Color,
  own: Own,
  final: boolean,
  cache: SurfaceCache,
  lightPass?: { objectId?: string },
  diagnostic?: Diagnostic,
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
  const geometry = surfaces.some((s) => activeRig(s.entry))
    ? meshPass(renderer, camera, own, final)
    : undefined
  const fusion = fusionPass(renderer, camera, own, cache, diagnostic)
  const logicalIds = new Map(surfaces.map((s) => [s.object.id, s.index]))
  const inputs = surfaces.map((s) => {
    // The proxy and the original plate describe one physical caster. When
    // the plate receives shadows, its own proxy must not black out the card.
    const owner = s.entry.proxyFor && logicalIds.get(s.entry.proxyFor)
    const rig = activeRig(s.entry)
    const compare =
      diagnostic?.id === s.object.id && (diagnostic.view === 'alignment' || diagnostic.view === 'shape')
    const worldFromClip = rig ? geometry?.register(s, compare) : undefined
    const values = { ...surfaceInputs(s), surfaceId: owner || s.index, opacity: s.beauty.opacity }
    // Keep all surfaces in the depth prepass for camera occlusion. A
    // targeted return needs no shading inputs for unrelated objects.
    const shaded = !lightPass || (!!s.image && (!lightPass.objectId || s.object.id === lightPass.objectId))
    const channel = s.entry.subject,
      map = shaded && normalInput(s.entry)
    const depthField = shaded && !rig && reliefTexture(s.entry)
    if (depthField) own(depthField)
    const masks = new Map<string, T.Texture>()
    if (s.entry.image && shaded)
      for (const light of lights) {
        const bitmap = lightExclusion(s.entry.image, channel?.lampMasks?.[light.id])
        if (bitmap) masks.set(light.id, own(new T.CanvasTexture(bitmap)))
      }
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
    let fringe: T.Mesh | undefined
    if (rig?.fringe && s.entry.image) {
      const edge = own(fringeTexture(s.entry.image, rig.parts))
      const mat = own(
        new T.ShaderMaterial({
          vertexShader: vertex,
          fragmentShader: fringeFragment,
          uniforms: uniforms({ ...values, imageMap: edge, opacity: rig.fringe }),
          side: T.DoubleSide,
          glslVersion: T.GLSL3,
          blending: T.NoBlending,
        }),
      )
      fringe = new T.Mesh(s.mesh.geometry, mat)
      fringe.matrixAutoUpdate = false
      fringe.matrix.copy(s.mesh.matrix)
      fringe.visible = false
      world.add(fringe)
    }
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
          hasLampMask: false,
          lampMask: null,
          depthField: depthField || null,
          selfOcclusion: depthField ? channel?.selfOcclusion : 0,
          worldFromClip: worldFromClip ?? new T.Matrix4(),
          joinedSurface: null,
          spatial: rig?.spatial !== false,
          throughEdge: rig?.transmission ?? 0,
          geometryShadow: 0,
          selfDepth: null,
          selfInfo: new T.Vector4(),
          selfMatrices: Array.from({ length: 6 }, () => new T.Matrix4()),
          recordSurface: false,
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
    if (diagnostic || shaded) sum.uniforms.joinedSurface.value = fusion.prepare(s, rig, sum.uniforms)
    if (s.image && (map || s.profile)) {
      s.normalInputs = Object.fromEntries(
        ['normalData', 'normalUV', 'slopes', 'mapped', 'joinedSurface'].map((k) => [k, sum.uniforms[k]]),
      )
    }
    // An unlit image can still catch cast shadows without replacing
    // its original exposure. Once relit, only explicitly linked lamps apply.
    const onlyReceive = !!s.image && s.entry.flags.receive && !lights.some((l) => isLit(s.entry, l.id))
    return { surface: s, shaded, write, sum, masks, onlyReceive, original: s.mesh.geometry, rig, fringe }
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
      // Write the camera-visible owner into the unused energy alpha channel.
      // Additive lamp passes keep this ID, including at cutout edges.
      sum.uniforms.recordSurface.value = true
      sum.blending = T.NoBlending
      sum.depthWrite = true
    }
    renderer.render(world, camera)
    for (const light of lights) {
      if (part?.members ? !part.members.includes(light.id) : part?.lightId && light.id !== part.lightId)
        continue
      const spec = light.spec
      if (spec.intensity <= 0) continue
      const directional = spec.type === 'directional'
      const shadow = !lightPass && spec.cast_shadow
      const groups = shadow
        ? shadowGroups(surfaces, light, doc)
        : [{ casters: new Set<string>(), targets: null }]
      for (const { casters, targets: receivers } of groups) {
        const box = new T.Box3()
        for (const { surface: s, write, fringe } of inputs) {
          s.mesh.material = write
          s.mesh.visible = shadow && casters.has(s.object.id)
          if (fringe) {
            fringe.visible = s.mesh.visible
            if (fringe.visible) {
              const g = fringe.geometry
              if (!g.boundingBox) g.computeBoundingBox()
              box.union(g.boundingBox!.clone().applyMatrix4(s.mesh.matrixWorld))
            }
          }
          if (!s.mesh.visible) continue
          if (s.volume) s.mesh.geometry = s.proxy?.cast ?? s.volume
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
        const isolated: { s: Surface; sum: T.ShaderMaterial }[] = []
        for (const { surface: s, shaded, sum, masks, onlyReceive, original, rig, fringe } of inputs) {
          if (fringe) fringe.visible = false
          s.mesh.geometry = original
          s.mesh.visible = shaded && receive(s) && (!receivers || receivers.has(s.object.id))
          s.mesh.material = sum
          sum.uniforms.recordSurface.value = false
          sum.blending = T.CustomBlending
          sum.depthWrite = false
          for (const [key, value] of Object.entries(shared)) sum.uniforms[key].value = value
          sum.uniforms.linked.value = onlyReceive || isLit(s.entry, light.id)
          sum.uniforms.lampWeight.value = onlyReceive ? 1 : lampWeight(s.entry, light.id)
          sum.uniforms.lampMask.value = masks.get(light.id) ?? null
          sum.uniforms.hasLampMask.value = !onlyReceive && masks.has(light.id)
          sum.uniforms.geometryShadow.value = 0
          if (
            s.mesh.visible &&
            s.profile &&
            s.proxy?.block &&
            rig?.occlusion &&
            !onlyReceive &&
            isLit(s.entry, light.id)
          ) {
            s.mesh.visible = false
            sum.uniforms.geometryShadow.value = rig.occlusion
            isolated.push({ s, sum })
          }
        }
        renderer.setRenderTarget(destination)
        renderer.render(world, camera)
        for (const { s, sum } of isolated) geometry!.self(s, light, sum, destination)
      }
    }
    renderer.setRenderTarget(null)
  }
  if (!lightPass && !diagnostic) calculate(total)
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
  function illumination(members?: string[]) {
    // Only the chosen light(s) are evaluated. No shadow pass or second
    // full-resolution target is needed when exporting additive layers alone.
    if (lightPass) {
      calculate(total, { members })
      return total.textures[0]
    }
    if (!members || members.length === lights.length) return total.textures[0]
    partial ??= own(fbo(width, height))
    calculate(partial, { members })
    return partial.textures[0]
  }
  return { readMasks, illumination, inspection: fusion.scene }
}
