import type { components } from '../../api/schema'
import type { SceneDocument, SceneObject, SceneTransform } from '../api.ts'
import { builtinSpec, paramNumber } from '../builtins/catalog.ts'
import { aspectOf, verticalFov } from '../cameraOptics.ts'
import { newObjectID } from '../ids.ts'
import type { SceneModel } from '../models/cache.ts'
import { builtinSummaries } from '../models/catalog.ts'
import { modelKey } from '../models/key.ts'
import type { Intent } from '../state/intents.ts'

// Pure assembly collection, bounds/origin calculation, and scene unpacking.
// Strictly zero `three` and zero React imports so canvas/library bundles stay
// completely free of 3D dependencies.

export type AssemblyBounds = components['schemas']['CreativeAssemblyBounds']
export type AssemblyPayload = components['schemas']['CreativeAssemblyPayload']
export type AssemblyObject = components['schemas']['CreativeAssemblyObject']
export type AssemblyMount = AssemblyPayload['mount']

export const MAX_ASSEMBLY_OBJECTS = 500

export type AssemblySaveInput = {
  frame?: number
  selected: readonly string[]
  active?: string | null
  objects: readonly SceneObject[]
  base: SceneDocument | null
  models: Readonly<Record<string, SceneModel>>
  /** Instances whose rebake after a parameter change is still running. */
  previews: Readonly<Record<string, string>>
  /** Unconfirmed edits: queued, and rejected or blocked ones still held. */
  unsaved: readonly Intent[]
}

export type AssemblyPlan = {
  /** Topmost selected IDs sent to POST /creative/assets/from-scene-assembly. */
  objectIDs: string[]
  /** Full expanded subtree objects in deterministic DFS order (for thumbnail rendering). */
  objects: SceneObject[]
  /** Expected unit revisions ("objects" + placement/content for every subtree object). */
  expectedUnits: Record<string, string>
  /** World-space origin in document space (Y up). */
  origin: [number, number, number]
  /** Assembly-local bounds after subtracting origin (min <= max, non-degenerate). */
  bounds: AssemblyBounds
  mount: AssemblyMount
  /** Default title for SaveModelDialog. */
  name: string
}

export type UnpackOptions = {
  name?: string
  transform?: SceneTransform
  parentID?: string | null
  order?: number
  makeID?: () => string
}

export type UnpackedAssembly = {
  rootID: string
  objects: SceneObject[]
  modelsToRemember: Record<string, SceneModel>
}

export const UNAVAILABLE_MODEL_PLACE_ERROR = '组合内含不可用模型，无法放入场景'

const placeholderPattern = /^local(-content)?:([^:]+):([a-z0-9_]{1,32})$/
const isPlaceholder = (id: string) => placeholderPattern.test(id)

const placementUnit = (id: string) => `object:${id}`
const contentUnit = (id: string) => `object:${id}:content`

const round5 = (n: number): number => {
  const v = Math.round(n * 1e5) / 1e5
  return Object.is(v, -0) ? 0 : v
}

/** 4x4 column-major matrix (same convention as Three.js Matrix4.elements). */
type Mat4 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function composeMat4(t: SceneTransform): Mat4 {
  const [px = 0, py = 0, pz = 0] = t.position
  const [qx = 0, qy = 0, qz = 0, qw = 1] = t.rotation
  const [sx = 1, sy = 1, sz = 1] = t.scale
  const qn = Math.hypot(qx, qy, qz, qw) || 1
  const x = qx / qn
  const y = qy / qn
  const z = qz / qn
  const w = qw / qn

  const x2 = x + x
  const y2 = y + y
  const z2 = z + z
  const xx = x * x2
  const xy = x * y2
  const xz = x * z2
  const yy = y * y2
  const yz = y * z2
  const zz = z * z2
  const wx = w * x2
  const wy = w * y2
  const wz = w * z2

  return [
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    px,
    py,
    pz,
    1,
  ]
}

function mulMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16)
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!
    const b1 = b[col * 4 + 1]!
    const b2 = b[col * 4 + 2]!
    const b3 = b[col * 4 + 3]!
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] = a[row]! * b0 + a[4 + row]! * b1 + a[8 + row]! * b2 + a[12 + row]! * b3
    }
  }
  return out as unknown as Mat4
}

function worldMatricesOf(objects: readonly SceneObject[]): (id: string | null) => Mat4 {
  const byID = new Map(objects.map((o) => [o.id, o]))
  const memo = new Map<string, Mat4>()
  const visiting = new Set<string>()
  const world = (id: string | null): Mat4 => {
    if (!id) return IDENTITY
    const hit = memo.get(id)
    if (hit) return hit
    const o = byID.get(id)
    if (!o || visiting.has(id)) return IDENTITY
    visiting.add(id)
    const m = mulMat4(world(o.parent_id ?? null), composeMat4(o.transform))
    visiting.delete(id)
    memo.set(id, m)
    return m
  }
  return world
}

type AABB = { min: [number, number, number]; max: [number, number, number] }

function emptyAABB(): AABB {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
}

function isEmptyAABB(b: AABB): boolean {
  return !Number.isFinite(b.min[0]) || !Number.isFinite(b.max[0])
}

function expandPoint(b: AABB, x: number, y: number, z: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
  if (x < b.min[0]) b.min[0] = x
  if (y < b.min[1]) b.min[1] = y
  if (z < b.min[2]) b.min[2] = z
  if (x > b.max[0]) b.max[0] = x
  if (y > b.max[1]) b.max[1] = y
  if (z > b.max[2]) b.max[2] = z
}

function expandTransformedAABB(target: AABB, local: AABB, m: Mat4) {
  if (isEmptyAABB(local)) return
  for (const x of [local.min[0], local.max[0]]) {
    for (const y of [local.min[1], local.max[1]]) {
      for (const z of [local.min[2], local.max[2]]) {
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12]
        const wy = m[1] * x + m[5] * y + m[9] * z + m[13]
        const wz = m[2] * x + m[6] * y + m[10] * z + m[14]
        expandPoint(target, wx, wy, wz)
      }
    }
  }
}

function primitiveLocalBounds(builtin: string, params: Record<string, unknown> | undefined): AABB {
  const spec = builtinSpec(builtin)
  if (!spec) return { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }
  const p = (k: string) => paramNumber(params, spec, k)
  switch (builtin) {
    case 'ground@1': {
      const h = p('size') / 2
      return { min: [-h, 0, -h], max: [h, 0, h] }
    }
    case 'box@1': {
      const hw = p('width') / 2
      const hd = p('depth') / 2
      return { min: [-hw, 0, -hd], max: [hw, p('height'), hd] }
    }
    case 'cylinder@1': {
      const r = Math.max(p('radius_top'), p('radius_bottom'))
      return { min: [-r, 0, -r], max: [r, p('height'), r] }
    }
    case 'sphere@1': {
      const r = p('radius')
      return { min: [-r, 0, -r], max: [r, 2 * r, r] }
    }
    case 'plane@1': {
      const hw = p('width') / 2
      return { min: [-hw, 0, 0], max: [hw, p('height'), 0] }
    }
    case 'stairs@1': {
      const count = Math.round(p('step_count'))
      const hw = p('width') / 2
      const hd = (count * p('step_depth')) / 2
      return { min: [-hw, 0, -hd], max: [hw, count * p('step_height'), hd] }
    }
    case 'arch@1': {
      const hw = p('width') / 2
      const hd = p('depth') / 2
      return { min: [-hw, 0, -hd], max: [hw, p('height'), hd] }
    }
    default:
      return { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }
  }
}

function lightLocalBounds(light: SceneObject['light']): AABB {
  const b = emptyAABB()
  const bulb = 0.15
  expandPoint(b, -bulb, -bulb, -bulb)
  expandPoint(b, bulb, bulb, bulb)
  if (!light) return b
  if (light.type === 'directional') {
    expandPoint(b, 0, 0, -0.65)
  } else if (light.type === 'spot') {
    const slant = 0.6
    const half = Math.min(Math.max((light.angle ?? Math.PI / 6) / 2, 0.01), Math.PI / 2 - 0.01)
    const r = Math.sin(half) * slant
    const len = Math.cos(half) * slant
    expandPoint(b, -r, -r, -len)
    expandPoint(b, r, r, 0)
  } else if (light.type === 'area') {
    const hw = (light.width ?? 1) / 2
    const hh = (light.height ?? 1) / 2
    expandPoint(b, -hw, -hh, -0.4)
    expandPoint(b, hw, hh, 0)
  }
  const radius =
    (light.type === 'point' || light.type === 'spot') &&
    typeof light.radius_m === 'number' &&
    light.radius_m > bulb
      ? light.radius_m
      : 0
  if (radius > 0) {
    expandPoint(b, -radius, -radius, -radius)
    expandPoint(b, radius, radius, radius)
  }
  return b
}

function cameraLocalBounds(cam: SceneObject['camera']): AABB {
  const focal = cam?.focal_mm ?? 35
  const sensor = cam?.sensor_mm?.length === 2 ? cam.sensor_mm : [36, 24]
  const ratio = aspectOf(cam?.aspect ?? '3:2')
  const length = 0.6
  const halfH = Math.tan((verticalFov(focal, sensor, ratio) * Math.PI) / 360) * length
  const halfW = halfH * ratio
  return { min: [-halfW, -halfH, -length], max: [halfW, halfH * 1.5, 0] }
}

function objectLocalBounds(
  o: SceneObject,
  models: Readonly<Record<string, SceneModel>>,
  hasChildren: boolean,
): AABB | null {
  if (o.kind === 'primitive' && o.primitive)
    return primitiveLocalBounds(o.primitive.builtin, o.primitive.params)
  if (o.kind === 'model_instance') {
    const key = modelKey(o.model)
    const summary = key ? (models[key] ?? builtinSummaries[key]) : undefined
    const mb = summary?.manifest?.bounds
    if (mb && mb.min.length === 3 && mb.max.length === 3) {
      return {
        min: [mb.min[0]!, mb.min[1]!, mb.min[2]!],
        max: [mb.max[0]!, mb.max[1]!, mb.max[2]!],
      }
    }
    return { min: [-0.3, 0, -0.3], max: [0.3, 0.6, 0.3] }
  }
  if (o.kind === 'volume') return { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }
  if (o.kind === 'light') return lightLocalBounds(o.light)
  if (o.kind === 'camera') return cameraLocalBounds(o.camera)
  if (o.kind === 'group' && !hasChildren) return { min: [-0.25, -0.25, -0.25], max: [0.25, 0.25, 0.25] }
  return null
}

function compareSibling(a: SceneObject, b: SceneObject): number {
  return a.order !== b.order ? a.order - b.order : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Topmost selected objects (dropping any whose ancestor is also selected), ordered by DFS scene order. */
export function topmostSelected(selected: readonly string[], objects: readonly SceneObject[]): SceneObject[] {
  const byID = new Map(objects.map((o) => [o.id, o]))
  const chosen = new Set(selected.filter((id) => byID.has(id)))
  if (!chosen.size) return []
  const isTopmost = (id: string) => {
    let p = byID.get(id)?.parent_id ?? null
    for (let guard = 0; p && guard < objects.length; guard++) {
      if (chosen.has(p)) return false
      p = byID.get(p)?.parent_id ?? null
    }
    return true
  }
  // Order topmost IDs deterministically by DFS scene tree order.
  const children = new Map<string | null, SceneObject[]>()
  for (const o of objects) {
    const key = o.parent_id ?? null
    const list = children.get(key)
    if (list) list.push(o)
    else children.set(key, [o])
  }
  for (const list of children.values()) list.sort(compareSibling)
  const visited = new Set<string>()
  const out: SceneObject[] = []
  const walk = (parent: string | null) => {
    for (const o of children.get(parent) ?? []) {
      if (visited.has(o.id)) continue
      visited.add(o.id)
      if (chosen.has(o.id) && isTopmost(o.id)) out.push(o)
      walk(o.id)
    }
  }
  walk(null)
  // Fallback for any disconnected items.
  for (const id of chosen) {
    if (!visited.has(id) && isTopmost(id)) {
      const o = byID.get(id)
      if (o) out.push(o)
    }
  }
  return out
}

/** Whether the selection naturally qualifies as an assembly (multi-select, group, or parent with children). */
export function isAssemblySuggested(objects: readonly SceneObject[], selected: readonly string[]): boolean {
  if (selected.length >= 2) return true
  if (selected.length !== 1) return false
  const id = selected[0]!
  const target = objects.find((o) => o.id === id)
  if (!target) return false
  return target.kind === 'group' || objects.some((o) => o.parent_id === id)
}

/**
 * Collects the selected subtree, validates save preconditions, freezes expected
 * unit revisions, and computes the document-space default origin and local bounds.
 */
export function collectAssemblyPlan(input: AssemblySaveInput): AssemblyPlan | { error: string } {
  if (!input.selected.length) return { error: '请先选中要存为组合的物件' }
  const roots = topmostSelected(input.selected, input.objects)
  if (!roots.length) return { error: '选中的物件已不在场景里' }

  const children = new Map<string, SceneObject[]>()
  for (const o of input.objects) {
    if (!o.parent_id) continue
    const list = children.get(o.parent_id)
    if (list) list.push(o)
    else children.set(o.parent_id, [o])
  }
  for (const list of children.values()) list.sort(compareSibling)

  const expanded: SceneObject[] = []
  const seen = new Set<string>()
  const walk = (o: SceneObject) => {
    if (seen.has(o.id)) return
    seen.add(o.id)
    expanded.push(o)
    for (const c of children.get(o.id) ?? []) walk(c)
  }
  for (const r of roots) walk(r)

  if (expanded.length > MAX_ASSEMBLY_OBJECTS) return { error: `组合最多包含 ${MAX_ASSEMBLY_OBJECTS} 个物件` }

  const included = new Set(expanded.map((item) => item.id))
  for (const o of expanded) {
    const binding = o.bone_links?.findLast((link) => link.frame <= (input.frame ?? 0))
    if (binding?.actor_id && !included.has(binding.actor_id))
      return { error: '「' + o.name + '」有骨骼绑定，请同时选择对应人物。' }
    if (o.kind !== 'model_instance') continue
    if (o.model?.ref !== undefined) return { error: '组合内有模型还在生成，稍后再存' }
    const rev = o.model?.content_revision_id
    if (rev) {
      if (isPlaceholder(rev)) return { error: '组合内有模型还在生成，稍后再存' }
      if (input.previews[o.id]) return { error: '组合内有模型正在重算参数，稍后再存' }
      const summary = input.models[rev]
      if (!summary?.usable) return { error: '组合内有不可用模型，无法存入资产库' }
    }
  }

  const base = input.base
  const objectsRev = base?.unit_revs['objects']
  if (!base || !objectsRev) return { error: '正在保存，稍后再试' }
  const expectedUnits: Record<string, string> = { objects: objectsRev }
  const requiredUnits = ['objects']
  for (const o of expanded) {
    const pUnit = placementUnit(o.id)
    const cUnit = contentUnit(o.id)
    const pRev = base.unit_revs[pUnit]
    const cRev = base.unit_revs[cUnit]
    if (!pRev || !cRev) return { error: '正在保存，稍后再试' }
    expectedUnits[pUnit] = pRev
    expectedUnits[cUnit] = cRev
    requiredUnits.push(pUnit, cUnit)
  }
  if (input.unsaved.some((intent) => requiredUnits.some((u) => u in intent.expected))) {
    return { error: '正在保存，稍后再试' }
  }

  const world = worldMatricesOf(input.objects)
  const geomBox = emptyAABB()
  const fullBox = emptyAABB()
  let hasGeometry = false
  for (const o of expanded) {
    const hasKids = (children.get(o.id)?.length ?? 0) > 0
    const local = objectLocalBounds(o, input.models, hasKids)
    if (!local) continue
    const wm = world(o.id)
    expandTransformedAABB(fullBox, local, wm)
    if (o.kind === 'primitive' || o.kind === 'model_instance') {
      hasGeometry = true
      expandTransformedAABB(geomBox, local, wm)
    }
  }

  let origin: [number, number, number]
  if (hasGeometry && !isEmptyAABB(geomBox)) {
    origin = [
      round5((geomBox.min[0] + geomBox.max[0]) / 2),
      round5(geomBox.min[1]),
      round5((geomBox.min[2] + geomBox.max[2]) / 2),
    ]
  } else {
    // Pure non-geometry (lights / cameras / volumes / empty groups):
    // horizontal mean of topmost world positions grounded at y = 0 so working heights stay intact.
    let sx = 0
    let sz = 0
    for (const r of roots) {
      const m = world(r.id)
      sx += m[12]
      sz += m[14]
    }
    origin = [round5(sx / roots.length), 0, round5(sz / roots.length)]
  }

  // Keep the shooting mark. A long hall's bounding-box centre can be far
  // from the point where a performer should stand.
  if (roots.length === 1 && roots[0].kind === 'group' && roots[0].name.startsWith('场地 · ')) {
    const p = world(roots[0].id)
    origin = [round5(p[12]), round5(p[13]), round5(p[14])]
  }
  const localBox = emptyAABB()
  if (!isEmptyAABB(fullBox)) {
    expandPoint(localBox, fullBox.min[0] - origin[0], fullBox.min[1] - origin[1], fullBox.min[2] - origin[2])
    expandPoint(localBox, fullBox.max[0] - origin[0], fullBox.max[1] - origin[1], fullBox.max[2] - origin[2])
  }
  const span = !isEmptyAABB(localBox)
    ? Math.max(
        localBox.max[0] - localBox.min[0],
        localBox.max[1] - localBox.min[1],
        localBox.max[2] - localBox.min[2],
      )
    : 0
  let bounds: AssemblyBounds
  if (isEmptyAABB(localBox) || span < 1e-4) {
    const cx = isEmptyAABB(localBox) ? 0 : (localBox.min[0] + localBox.max[0]) / 2
    const cy = isEmptyAABB(localBox) ? 0 : (localBox.min[1] + localBox.max[1]) / 2
    const cz = isEmptyAABB(localBox) ? 0 : (localBox.min[2] + localBox.max[2]) / 2
    bounds = {
      min: [round5(cx - 0.25), round5(cy - 0.25), round5(cz - 0.25)],
      max: [round5(cx + 0.25), round5(cy + 0.25), round5(cz + 0.25)],
    }
  } else {
    bounds = {
      min: [round5(localBox.min[0]), round5(localBox.min[1]), round5(localBox.min[2])],
      max: [round5(localBox.max[0]), round5(localBox.max[1]), round5(localBox.max[2])],
    }
  }

  const activeObj = input.active ? roots.find((r) => r.id === input.active) : undefined
  const lead = (activeObj?.name || roots[0]?.name || '').trim()
  const name = roots.length === 1 ? lead || '组合' : lead ? `${lead} 组合` : `${expanded.length} 件组合`

  return {
    objectIDs: roots.map((r) => r.id),
    objects: expanded,
    expectedUnits,
    origin,
    bounds,
    mount: 'floor',
    name,
  }
}

/**
 * Unpacks an assembly asset into fresh SceneObjects under a newly created root
 * group, remapping parent_local_id and camera.focus_local_id to fresh sobj_ IDs.
 * Refuses before emitting any objects if any referenced model is unavailable.
 */
export function unpackAssembly(
  assembly: AssemblyPayload,
  assemblyModels: Readonly<Record<string, SceneModel>> | undefined,
  options: UnpackOptions = {},
): UnpackedAssembly | { error: string } {
  const modelsToRemember: Record<string, SceneModel> = {}
  for (const item of assembly.objects) {
    if (item.kind !== 'model_instance') continue
    const rev = item.model?.content_revision_id
    if (!rev) continue
    const summary = assemblyModels?.[rev]
    if (!summary?.usable) return { error: UNAVAILABLE_MODEL_PLACE_ERROR }
    modelsToRemember[rev] = summary
  }
  if (assemblyModels) {
    for (const summary of Object.values(assemblyModels)) {
      if (!summary?.usable) return { error: UNAVAILABLE_MODEL_PLACE_ERROR }
    }
  }

  const makeID = options.makeID ?? newObjectID
  const rootID = makeID()
  const localToScene = new Map<string, string>()
  for (const item of assembly.objects) localToScene.set(item.local_id, makeID())

  const root: SceneObject = {
    id: rootID,
    kind: 'group',
    name: (options.name?.trim() || '组合').slice(0, 80),
    parent_id: options.parentID ?? null,
    order: options.order ?? 0,
    transform: options.transform
      ? structuredClone(options.transform)
      : { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    visible: true,
    locked: false,
  }

  if (assembly.objects.some((o) => o.binding && !localToScene.has(o.binding.actor_local_id)))
    return { error: '组合内的骨骼目标已丢失' }
  const mapped: SceneObject[] = assembly.objects.map((item) => {
    const id = localToScene.get(item.local_id)!
    const parentID = item.parent_local_id ? (localToScene.get(item.parent_local_id) ?? rootID) : rootID
    const out: SceneObject = {
      id,
      kind: item.kind,
      name: item.name,
      parent_id: parentID,
      order: item.order,
      transform: structuredClone(item.transform),
      visible: item.visible,
      locked: item.locked,
    }
    if (item.primitive) out.primitive = structuredClone(item.primitive)
    if (item.model) out.model = structuredClone(item.model)
    if (item.material_slots && Object.keys(item.material_slots).length > 0) {
      out.material_slots = structuredClone(item.material_slots)
    }
    if (item.pose && Object.keys(item.pose).length > 0) out.pose = structuredClone(item.pose)
    if (item.light) out.light = structuredClone(item.light)
    if (item.volume) out.volume = structuredClone(item.volume)
    if (item.binding) {
      const { actor_local_id, ...relation } = item.binding
      out.bone_links = [
        { ...structuredClone(relation), actor_id: localToScene.get(actor_local_id), frame: 0 },
      ]
    }
    if (item.camera) {
      const { focus_local_id: focusLocal, ...camRest } = item.camera
      const mappedFocus = focusLocal ? (localToScene.get(focusLocal) ?? '') : ''
      out.camera = { ...structuredClone(camRest), focus_object_id: mappedFocus }
    }
    return out
  })

  return {
    rootID,
    objects: [root, ...mapped],
    modelsToRemember,
  }
}
