import * as T from 'three'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'
import type { SceneObject, EvaluatedScene } from '../../creative-scene/api.ts'
import { primitiveGeometry } from '../../creative-scene/builtins/geometry.ts'
import { modelCache, stillMeshes, type MeshConstants } from '../../creative-scene/models/cache.ts'
import { modelKey } from '../../creative-scene/models/key.ts'
import { resolveSlot } from '../../creative-scene/materials/resolve.ts'
import { worldOf } from '../../creative-scene/state/world.ts'
import { docToView } from '../../creative-scene/space.ts'
import type { Pt } from '../camera/match.ts'
import { elementGeometry } from './geometry.ts'
import { entryFor, renderables, type Composition } from './document.ts'
import type { Emitter } from './light.ts'
import type { Surface } from './lightingPass.ts'
import { activeRig, meshGeometry, buildMesh } from './proxy/geometry.ts'
import { volumeGeometry, linkedVolume } from './subject/volume.ts'

type Own = <A extends { dispose: () => void }>(value: A) => A
let initialized = false
export function attachEmitter(world: T.Scene, l: Emitter) {
  const s = l.spec
  if (s.type === 'directional' || s.type === 'spot') {
    const lamp =
      s.type === 'directional'
        ? new T.DirectionalLight(l.color, s.intensity)
        : new T.SpotLight(l.color, s.intensity, s.distance, s.angle, s.penumbra, s.decay)
    lamp.position.copy(l.at)
    lamp.target.position.copy(l.at).sub(l.axis)
    world.add(lamp, lamp.target)
    return lamp
  }
  if (s.type === 'area') {
    if (!initialized) {
      RectAreaLightUniformsLib.init()
      initialized = true
    }
    const lamp = new T.RectAreaLight(
      l.color,
      s.intensity * (s.shape === 'ellipse' ? Math.PI / 4 : 1),
      s.width,
      s.height,
    )
    lamp.position.copy(l.at)
    lamp.quaternion.copy(l.rotation)
    world.add(lamp)
    return lamp
  }
  const lamp = new T.PointLight(l.color, s.intensity, s.distance, s.decay)
  lamp.position.copy(l.at)
  world.add(lamp)
  return lamp
}

function makeMaterial(o: SceneObject, slot: string | null, defaults?: MeshConstants, hint?: string | null) {
  const slots = o.material_slots ?? (o as { material?: typeof o.material_slots }).material
  const material = resolveSlot(slot, slots, hint, defaults ?? null).material
  const params = material.kind === 'unknown' ? {} : material.params
  const opacity = Number(params.opacity ?? 1)
  return new T.MeshStandardMaterial({
    color: String(params.color ?? defaults?.color ?? '#b0b5c1'),
    roughness: Number(params.roughness ?? 0.6),
    metalness: Number(params.metalness ?? 0.1),
    emissive: String(params.emissive ?? defaults?.emissive ?? '#000000'),
    emissiveIntensity: Number(params.emissive_intensity ?? defaults?.emissiveIntensity ?? 1),
    transparent: opacity < 1,
    opacity,
    side: T.DoubleSide,
    vertexColors: !!defaults?.vertexColors,
  })
}
// Posed mesh positions live on the GPU in the native editor. Use the editor's
// current skeleton and world transforms when drawing this frozen shot.
function posedMeshes(root: T.Object3D, o: SceneObject, own: Own) {
  const list: { g: T.BufferGeometry; matrix: T.Matrix4; slot: string | null }[] = []
  root.updateWorldMatrix(true, true)
  const basis = new T.Matrix4().makeRotationFromQuaternion(docToView.clone().invert())
  root.traverseVisible((node) => {
    if (!(node instanceof T.Mesh) || !('slot' in node.userData)) return
    let parent: T.Object3D | null = node
    while (parent && !parent.userData.objectID) parent = parent.parent
    if (parent?.userData.objectID !== o.id) return
    let g: T.BufferGeometry = node.geometry
    if (node instanceof T.SkinnedMesh) {
      g = own(g.clone())
      const attr = g.getAttribute('position')
      const pos = new T.Vector3()
      for (let i = 0; i < attr.count; i++) {
        node.getVertexPosition(i, pos)
        attr.setXYZ(i, pos.x, pos.y, pos.z)
      }
      g.computeVertexNormals()
      g.computeBoundingBox()
      g.computeBoundingSphere()
    }
    list.push({ g, matrix: basis.clone().multiply(node.matrixWorld), slot: node.userData.slot })
  })
  return list
}
export function sceneSurfaces(
  scene: EvaluatedScene,
  doc: Composition,
  world: T.Scene,
  own: Own,
  native?: (id: string) => T.Object3D | null,
) {
  const surfaces: Surface[] = []
  const matrix = worldOf(scene.objects)
  for (const [idx, object] of renderables(scene.objects).entries()) {
    const entry = entryFor(doc, object.id)
    if (!Object.values(entry.flags).some(Boolean)) continue
    const image = entry.image ? own(new T.CanvasTexture(entry.image.pixels)) : null
    if (image) image.colorSpace = T.SRGBColorSpace
    const add = (g: T.BufferGeometry, material: T.Material, m = matrix(object.id)) => {
      const mesh = new T.Mesh<T.BufferGeometry, T.Material>(g, own(material))
      mesh.matrixAutoUpdate = false
      mesh.matrix.copy(m)
      mesh.matrixWorld.copy(m)
      const shape = entry.subject?.proxyMode === 'volume' && entry.subject.shape
      const rig = activeRig(entry)
      const volume =
        rig && entry.image
          ? own(meshGeometry(object, entry.image, rig))
          : shape && entry.image
            ? own(volumeGeometry(object, entry.image, shape).clone())
            : undefined
      // The editor can keep a part visible in guides while bypassing just
      // its external shadow, shading geometry or camera/self occlusion.
      const groups = new Map<string, T.BufferGeometry>()
      function channel(key: 'cast' | 'shade' | 'block') {
        if (!rig || !entry.image || !volume) return volume
        if (!rig.parts.some((p) => p.enabled && p[key] === false)) return volume
        const parts = rig.parts.filter((p) => p.enabled && p[key] !== false)
        if (!parts.length) return
        const id = rig.parts.map((p) => (p.enabled && p[key] !== false ? '1' : '0')).join('')
        const existing = groups.get(id)
        if (existing) return existing
        const sub = own(buildMesh(entry.image, { ...rig, parts }, g))
        groups.set(id, sub)
        return sub
      }
      const proxy = rig
        ? { cast: channel('cast'), shade: channel('shade'), block: channel('block') }
        : undefined
      surfaces.push({ object, mesh, entry, image, index: idx + 1, beauty: material, volume, proxy })
      world.add(mesh)
    }
    if (entry.fittedProxy) {
      const owner = scene.objects.find((o) => o.id === entry.proxyFor)
      const reference = owner && doc.entries[owner.id]
      const shape = reference?.subject?.shape
      if (!owner || !reference?.image || !shape) continue
      add(
        own(linkedVolume(object, owner, reference.image, shape, entry.fittedProxy)),
        makeMaterial(object, 'main'),
      )
    } else if (entry.image) {
      add(
        own(elementGeometry(object, entry.image)),
        new T.MeshBasicMaterial({
          map: image,
          alphaTest: 0.003,
          side: T.DoubleSide,
          transparent: true,
          forceSinglePass: true,
        }),
      )
    } else if (object.primitive) {
      const g = primitiveGeometry(object.primitive.builtin, object.primitive.params)
      if (!g) throw Error('暂不支持此几何体 · ' + object.name)
      add(own(g), makeMaterial(object, 'main'))
    } else if (object.kind === 'model_instance') {
      const key = modelKey(object.model),
        parts = key && modelCache.peek(key)
      if (!parts) throw Error('正在加载模型 · ' + object.name)
      if (parts.skeleton && object.pose) {
        const node = native?.(object.id),
          posed = node ? posedMeshes(node, object, own) : []
        if (!posed.length) throw Error('请先在实体视图确认骨骼姿态 · ' + object.name)
        for (const piece of posed) add(piece.g, makeMaterial(object, piece.slot), piece.matrix)
      } else {
        for (const piece of stillMeshes(parts))
          add(piece.geometry, makeMaterial(object, piece.slot, piece.constants, piece.hint))
      }
    }
  }
  return surfaces
}

// Use actual upward-facing triangles so an object can sit on a tabletop,
// a step, or a transformed proxy. Exclude its own child geometry.
export function supportAt(
  scene: EvaluatedScene,
  doc: Composition,
  camera: T.PerspectiveCamera,
  point: Pt,
  id: string,
  native?: (id: string) => T.Object3D | null,
) {
  const world = new T.Scene()
  const owned = new Set<{ dispose: () => void }>()
  const own = <A extends { dispose: () => void }>(item: A) => {
    owned.add(item)
    return item
  }
  try {
    const surfaces = sceneSurfaces(scene, doc, world, own, native)
    const parents = new Map(scene.objects.map((o) => [o.id, o.parent_id]))
    const supports = surfaces.filter(({ object, image, entry }) => {
      if (image || entry.fittedProxy) return false
      let at: string | null | undefined = object.id
      while (at) {
        if (at === id) return false
        at = parents.get(at)
      }
      return true
    })
    const ray = new T.Raycaster()
    ray.setFromCamera(new T.Vector2(point.x * 2 - 1, 1 - point.y * 2), camera)
    for (const hit of ray.intersectObjects(
      supports.map((s) => s.mesh),
      false,
    )) {
      if (!hit.face) continue
      const normal = hit.face.normal
        .clone()
        .applyNormalMatrix(new T.Matrix3().getNormalMatrix(hit.object.matrixWorld))
      if (normal.y > 0.65 && normal.dot(ray.ray.direction) < 0) return hit.point
    }
  } finally {
    owned.forEach((item) => item.dispose())
  }
}
