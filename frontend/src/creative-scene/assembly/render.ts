import * as THREE from 'three'
import type { SceneObject, SceneTransform } from '../api.ts'
import { primitiveGeometry } from '../builtins/geometry.ts'
import { aspectOf, verticalFov } from '../cameraOptics.ts'
import { drawnGeometries, keyOf, materialFor, release, retain } from '../materials/instances.ts'
import { onGeometry, resolvePart, resolveSlot } from '../materials/resolve.ts'
import {
  meshPart,
  stillMeshes,
  type ModelMeshPart,
  type ModelParts,
  type SceneModel,
} from '../models/cache.ts'
import { builtinSummaries } from '../models/catalog.ts'
import { applyBuiltinFaces } from '../models/faces.ts'
import { modelKey } from '../models/key.ts'
import { clay } from '../objects/look.ts'
import { spotConeGeometry } from '../objects/wireframe.ts'
import { posableOf, posedGeometries, poseFromScene } from '../rig/pose.ts'
import { cameraDefaults, lightDefaults, lightSize, volumeDefaults } from '../state/apply.ts'
import { worldOf } from '../state/world.ts'
import type { AssemblyObject } from './plan.ts'

// Shared layer-0 Three.js assembly scene builder (document space, Y up).
// Reused by offscreen 256x256 thumbnail generation (library/thumbnail.ts) and
// the lazy asset viewer 3D stage (preview/AssemblyPreview.tsx) so primitives,
// models, lights, cameras, volumes, empty groups, and unavailable-model
// placeholders look identical everywhere.

export type AssemblyLook = 'material' | 'clay'

export type RenderAssemblyNode = {
  id: string
  parentId: string | null
  kind: SceneObject['kind']
  order: number
  transform: SceneTransform
  visible: boolean
  primitive?: SceneObject['primitive']
  model?: SceneObject['model']
  material_slots?: SceneObject['material_slots']
  pose?: SceneObject['pose']
  light?: SceneObject['light']
  camera?: {
    focal_mm?: number
    sensor_mm?: number[]
    aspect?: string
    far?: number
    depth_of_field?: boolean
    f_stop?: number
    focus?: number
  }
  volume?: SceneObject['volume']
}

export type BuiltAssembly = {
  group: THREE.Group
  unavailableCount: number
  dispose: () => void
}

const noHints: ReadonlyMap<string, string | undefined> = new Map()
const clayDoubleMaterial = new THREE.MeshStandardMaterial({
  color: clay,
  roughness: 0.92,
  metalness: 0,
  side: THREE.DoubleSide,
})
const clayFrontMaterial = new THREE.MeshStandardMaterial({
  color: clay,
  roughness: 0.92,
  metalness: 0,
  side: THREE.FrontSide,
})

const placeholderFillMaterial = new THREE.MeshStandardMaterial({
  color: '#f59e0b',
  roughness: 0.65,
  metalness: 0,
  transparent: true,
  opacity: 0.22,
  depthWrite: false,
  side: THREE.DoubleSide,
})
const placeholderLineMaterial = new THREE.LineBasicMaterial({ color: '#f59e0b' })
const placeholderBoxGeometry = new THREE.BoxGeometry(0.6, 0.6, 0.6)
const placeholderEdgesGeometry = new THREE.EdgesGeometry(placeholderBoxGeometry)

const volumeBoxEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1))
const volumeSphereRings = /*@__PURE__*/ (() => {
  const n = 48
  const points: number[] = []
  for (const axis of [0, 1, 2]) {
    for (let i = 0; i < n; i++) {
      for (const k of [i, i + 1]) {
        const a = (k / n) * Math.PI * 2
        const c = 0.5 * Math.cos(a)
        const s = 0.5 * Math.sin(a)
        points.push(...(axis === 0 ? [c, s, 0] : axis === 1 ? [0, c, s] : [c, 0, s]))
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  return g
})()

const emptyCrossGeometry = /*@__PURE__*/ (() => {
  const r = 0.25
  const g = new THREE.BufferGeometry()
  g.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-r, 0, 0, r, 0, 0, 0, -r, 0, 0, r, 0, 0, 0, -r, 0, 0, r], 3),
  )
  return g
})()

const lightBulbGeometry = new THREE.SphereGeometry(0.15, 16, 10)
const dirBeamGeometry = new THREE.CylinderGeometry(0.02, 0.02, 0.5, 6)
const areaTickGeometry = new THREE.CylinderGeometry(0.01, 0.01, 0.4, 6)
const unitSquareGeometry = /*@__PURE__*/ (() => {
  const g = new THREE.BufferGeometry()
  g.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([1, 1, 0, -1, 1, 0, -1, -1, 0, 1, -1, 0, 1, 1, 0], 3),
  )
  return g
})()
const unitCircleGeometry = /*@__PURE__*/ (() => {
  const pts: number[] = []
  for (let i = 0; i <= 48; i++)
    pts.push(Math.cos((i / 48) * Math.PI * 2), Math.sin((i / 48) * Math.PI * 2), 0)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  return g
})()

const cameraLineMaterial = new THREE.LineBasicMaterial({ color: '#64748b' })
const volumeLineMaterial = new THREE.LineBasicMaterial({ color: '#7a8796' })
const emptyCrossMaterial = new THREE.LineBasicMaterial({ color: '#7a8796' })

/** Converts a saved assembly payload's objects into shared render nodes. */
export function nodesFromAssemblyPayload(objects: readonly AssemblyObject[]): RenderAssemblyNode[] {
  return objects.map((o) => ({
    id: o.local_id,
    parentId: o.parent_local_id,
    kind: o.kind,
    order: o.order,
    transform: o.transform,
    visible: o.visible,
    primitive: o.primitive,
    model: o.model,
    material_slots: o.material_slots,
    pose: o.pose,
    light: o.light,
    camera: o.camera,
    volume: o.volume,
  }))
}

/**
 * Converts a live scene selection subtree into shared render nodes shifted by
 * `-origin`, preserving exact world orientation/scale of topmost objects that
 * may sit under unselected parents in the scene.
 */
export function nodesFromSceneSelection(
  allObjects: readonly SceneObject[],
  subtreeObjects: readonly SceneObject[],
  origin: readonly number[],
): RenderAssemblyNode[] {
  const inSubtree = new Set(subtreeObjects.map((o) => o.id))
  const world = worldOf(allObjects)
  const invOrigin = new THREE.Matrix4().makeTranslation(
    -(origin[0] ?? 0),
    -(origin[1] ?? 0),
    -(origin[2] ?? 0),
  )
  const pos = new THREE.Vector3()
  const quat = new THREE.Quaternion()
  const scale = new THREE.Vector3()

  return subtreeObjects.map((o) => {
    const parentIn = o.parent_id && inSubtree.has(o.parent_id) ? o.parent_id : null
    let transform = o.transform
    if (!parentIn) {
      const relative = invOrigin.clone().multiply(world(o.id))
      relative.decompose(pos, quat, scale)
      quat.normalize()
      transform = { position: pos.toArray(), rotation: quat.toArray(), scale: scale.toArray() }
    }
    return {
      id: o.id,
      parentId: parentIn,
      kind: o.kind,
      order: o.order,
      transform,
      visible: o.visible,
      primitive: o.primitive,
      model: o.model,
      material_slots: o.material_slots,
      pose: o.pose,
      light: o.light,
      camera: o.camera,
      volume: o.volume,
    }
  })
}

function addLightHelper(
  parent: THREE.Group,
  light: SceneObject['light'],
  disposables: { geo: THREE.BufferGeometry[]; mat: THREE.Material[] },
) {
  const color = light?.color ?? '#ffd8a8'
  const meshMat = new THREE.MeshBasicMaterial({ color })
  const lineMat = new THREE.LineBasicMaterial({ color })
  disposables.mat.push(meshMat, lineMat)

  parent.add(new THREE.Mesh(lightBulbGeometry, meshMat))
  if (light?.type === 'directional') {
    const beam = new THREE.Mesh(dirBeamGeometry, meshMat)
    beam.position.set(0, 0, -0.4)
    beam.rotation.set(Math.PI / 2, 0, 0)
    parent.add(beam)
  } else if (light?.type === 'spot') {
    const coneGeo = spotConeGeometry(light.angle ?? lightDefaults.angle, 0.6)
    disposables.geo.push(coneGeo)
    parent.add(new THREE.LineSegments(coneGeo, lineMat))
  } else if (light?.type === 'area') {
    const ellipse = (light.shape ?? lightDefaults.shape) === 'ellipse'
    const outline = new THREE.Line(ellipse ? unitCircleGeometry : unitSquareGeometry, lineMat)
    outline.scale.set((light.width ?? lightDefaults.width) / 2, (light.height ?? lightDefaults.height) / 2, 1)
    parent.add(outline)
    const tick = new THREE.Mesh(areaTickGeometry, meshMat)
    tick.position.set(0, 0, -0.2)
    tick.rotation.set(Math.PI / 2, 0, 0)
    parent.add(tick)
  }
  if (light && light.type !== 'directional' && lightSize(light) > 0) {
    const ring = new THREE.Line(unitCircleGeometry, lineMat)
    const r = lightSize(light)
    ring.scale.set(r, r, 1)
    parent.add(ring)
  }
}

function addCameraHelper(
  parent: THREE.Group,
  cam: RenderAssemblyNode['camera'],
  disposables: { geo: THREE.BufferGeometry[] },
) {
  const merged = { ...cameraDefaults, ...cam }
  const ratio = aspectOf(merged.aspect)
  const length = 0.6
  const halfH = Math.tan((verticalFov(merged.focal_mm, merged.sensor_mm, ratio) * Math.PI) / 360) * length
  const halfW = halfH * ratio
  const corners = [
    [-halfW, -halfH, -length],
    [halfW, -halfH, -length],
    [halfW, halfH, -length],
    [-halfW, halfH, -length],
  ] as const
  const lines: number[] = []
  for (const c of corners) lines.push(0, 0, 0, c[0], c[1], c[2])
  for (let i = 0; i < 4; i++) {
    const a = corners[i]!
    const b = corners[(i + 1) % 4]!
    lines.push(a[0], a[1], a[2], b[0], b[1], b[2])
  }
  // Up-direction triangle on +Y edge.
  lines.push(
    -halfW * 0.4,
    halfH * 1.1,
    -length,
    0,
    halfH * 1.5,
    -length,
    0,
    halfH * 1.5,
    -length,
    halfW * 0.4,
    halfH * 1.1,
    -length,
  )
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3))
  disposables.geo.push(geo)
  parent.add(new THREE.LineSegments(geo, cameraLineMaterial))
}

function addUnavailablePlaceholder(parent: THREE.Group) {
  const holder = new THREE.Group()
  holder.position.set(0, 0.3, 0)
  holder.add(new THREE.Mesh(placeholderBoxGeometry, placeholderFillMaterial))
  holder.add(new THREE.LineSegments(placeholderEdgesGeometry, placeholderLineMaterial))
  parent.add(holder)
}

function modelMeshPartsForNode(
  node: RenderAssemblyNode,
  key: string,
  parts: ModelParts,
  summary: SceneModel,
  disposables: { geo: THREE.BufferGeometry[]; cleanups: (() => void)[] },
): ModelMeshPart[] {
  const hasPose = !!node.pose && Object.keys(node.pose).length > 0
  if (!hasPose || !parts.skeleton || !summary.manifest?.skeleton?.joints.length) {
    return stillMeshes(parts)
  }
  try {
    const instance = posableOf(parts.skeleton.template, summary.rig, summary.manifest.skeleton)
    const held = posedGeometries(
      instance,
      key,
      parts.skeleton.rest,
      poseFromScene(node.pose, instance.prepared),
    )
    disposables.cleanups.push(() => held.release())
    const out: ModelMeshPart[] = [...parts.meshes]
    for (const part of instance.instance.skinned) {
      const geo = held.geometries.get(part.id)
      if (geo) out.push(meshPart(geo, part.mesh.material))
    }
    const root = instance.instance.root
    const toRoot = root.matrixWorld.clone().invert()
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o instanceof THREE.SkinnedMesh) return
      const m = new THREE.Matrix4().multiplyMatrices(toRoot, o.matrixWorld)
      const geo = o.geometry.clone().applyMatrix4(m)
      disposables.geo.push(geo)
      out.push(meshPart(geo, o.material))
    })
    return out
  } catch {
    return stillMeshes(parts)
  }
}

/**
 * Builds a layer-0 document-space (Y up) THREE.Group for an assembly.
 * Call `dispose()` when the group is no longer rendered (on unmount or after
 * offscreen thumbnail capture) to release owned geometries, posed leases, and
 * shared slot material refcounts.
 */
export function buildAssemblyGroup(
  nodes: readonly RenderAssemblyNode[],
  models: Readonly<Record<string, SceneModel | undefined>>,
  loadedParts: ReadonlyMap<string, ModelParts>,
  look: AssemblyLook = 'material',
): BuiltAssembly {
  const root = new THREE.Group()
  const disposables = {
    geo: [] as THREE.BufferGeometry[],
    mat: [] as THREE.Material[],
    cleanups: [] as (() => void)[],
  }
  const retainedMaterialKeys: string[] = []
  let unavailableCount = 0

  const acquireSlotMaterial = (
    drawn: ReturnType<typeof onGeometry>,
    doubleSided: boolean,
  ): THREE.Material => {
    const k = keyOf(drawn, doubleSided)
    const mat = materialFor(k, drawn, doubleSided)
    retain(k)
    retainedMaterialKeys.push(k)
    return mat
  }

  const childrenOf = new Map<string | null, RenderAssemblyNode[]>()
  for (const n of nodes) {
    const list = childrenOf.get(n.parentId)
    if (list) list.push(n)
    else childrenOf.set(n.parentId, [n])
  }
  for (const list of childrenOf.values())
    list.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.id < b.id ? -1 : 1))

  const buildNode = (node: RenderAssemblyNode, parentGroup: THREE.Group) => {
    const g = new THREE.Group()
    g.name = node.id
    g.visible = node.visible
    g.position.set(
      node.transform.position[0] ?? 0,
      node.transform.position[1] ?? 0,
      node.transform.position[2] ?? 0,
    )
    g.quaternion
      .set(
        node.transform.rotation[0] ?? 0,
        node.transform.rotation[1] ?? 0,
        node.transform.rotation[2] ?? 0,
        node.transform.rotation[3] ?? 1,
      )
      .normalize()
    g.scale.set(node.transform.scale[0] ?? 1, node.transform.scale[1] ?? 1, node.transform.scale[2] ?? 1)
    parentGroup.add(g)

    const kids = childrenOf.get(node.id) ?? []

    if (node.kind === 'primitive' && node.primitive) {
      const geo = primitiveGeometry(node.primitive.builtin, node.primitive.params)
      if (geo) {
        disposables.geo.push(geo)
        const flat = node.primitive.builtin === 'ground@1' || node.primitive.builtin === 'plane@1'
        if (look === 'clay') {
          g.add(new THREE.Mesh(geo, flat ? clayDoubleMaterial : clayFrontMaterial))
        } else {
          const slots = node.material_slots ?? {}
          const faces = node.primitive.faces ?? null
          const pieces = faces ? applyBuiltinFaces(geo, faces).pieces : null
          if (pieces) {
            for (const p of pieces) {
              disposables.geo.push(p.geometry)
              const resolved = resolvePart(
                {
                  slot: p.slot,
                  hint: p.assigned ? (faces?.hints?.[p.slot] ?? null) : null,
                  constants: null,
                  ...(p.assigned ? { origin: { slot: 'main', hint: null } } : {}),
                },
                slots,
                noHints,
              ).material
              const drawn = onGeometry(resolved, 'uv' in p.geometry.attributes)
              const mat = acquireSlotMaterial(drawn, flat)
              for (const dg of drawnGeometries(p.geometry, drawn)) g.add(new THREE.Mesh(dg, mat))
            }
          } else {
            const resolved = resolveSlot('main', slots, null, null).material
            const drawn = onGeometry(resolved, 'uv' in geo.attributes)
            const mat = acquireSlotMaterial(drawn, flat)
            for (const dg of drawnGeometries(geo, drawn)) g.add(new THREE.Mesh(dg, mat))
          }
        }
      }
    } else if (node.kind === 'model_instance') {
      const key = modelKey(node.model)
      const summary = key ? (models[key] ?? builtinSummaries[key]) : undefined
      const parts = key ? loadedParts.get(key) : undefined
      if (!key || !summary?.usable || !parts) {
        unavailableCount++
        addUnavailablePlaceholder(g)
      } else {
        const hints = new Map((summary.manifest?.slots ?? []).map((s) => [s.id, s.hint]))
        const slots = node.material_slots ?? {}
        const meshParts = modelMeshPartsForNode(node, key, parts, summary, disposables)
        for (const m of meshParts) {
          if (look === 'clay') {
            g.add(new THREE.Mesh(m.geometry, clayDoubleMaterial))
          } else {
            const resolved = resolvePart(m, slots, hints).material
            const drawn = onGeometry(resolved, 'uv' in m.geometry.attributes)
            const mat = acquireSlotMaterial(drawn, true)
            for (const dg of drawnGeometries(m.geometry, drawn)) g.add(new THREE.Mesh(dg, mat))
          }
        }
      }
    } else if (node.kind === 'light') {
      addLightHelper(g, node.light, disposables)
    } else if (node.kind === 'camera') {
      addCameraHelper(g, node.camera, disposables)
    } else if (node.kind === 'volume') {
      const shape = node.volume?.shape ?? volumeDefaults.shape
      g.add(
        new THREE.LineSegments(shape === 'sphere' ? volumeSphereRings : volumeBoxEdges, volumeLineMaterial),
      )
    } else if (node.kind === 'group' && kids.length === 0) {
      g.add(new THREE.LineSegments(emptyCrossGeometry, emptyCrossMaterial))
    }

    for (const c of kids) buildNode(c, g)
  }

  for (const top of childrenOf.get(null) ?? []) buildNode(top, root)

  let disposed = false
  return {
    group: root,
    unavailableCount,
    dispose() {
      if (disposed) return
      disposed = true
      for (const fn of disposables.cleanups) fn()
      for (const k of retainedMaterialKeys) release(k)
      for (const g of disposables.geo) g.dispose()
      for (const m of disposables.mat) m.dispose()
    },
  }
}
