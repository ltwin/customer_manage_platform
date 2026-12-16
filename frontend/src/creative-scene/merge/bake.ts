import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  Vector3,
  type InterleavedBufferAttribute,
} from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import type { MergedModelGenerator, SceneObject } from '../api.ts'
import { primitiveGeometry } from '../builtins/geometry.ts'
import { renderMaterialThumbnail } from '../library/thumbnail.ts'
import { modelParts, type MeshConstants, type ModelParts, type SceneModel } from '../models/cache.ts'
import { applyBuiltinFaces, flipWinding } from '../models/faces.ts'
import { parseModelGLB } from '../sandbox/gltf.ts'
import { GLBError, inspect, type Manifest } from '../sandbox/inspect.ts'
import { worldOf } from '../state/world.ts'
import { computePivotWorld, type MergeOriginMode, type MergePlan } from './plan.ts'

// Browser-side static GLB baking for multi-object merge (M1):
// extracts primitive & model fragments (including face-material splits and origin/hint
// inheritance), bakes relative transforms with negative-determinant winding correction,
// de-normalizes vertex attributes, merges/disambiguates slots by appearance tier,
// exports via GLTFExporter, and runs sandbox/inspect budget validation before upload.

type MaterialSlots = NonNullable<SceneObject['material_slots']>
type MaterialSlot = MaterialSlots[string]

export type SourceModelData = {
  parts: ModelParts
  summary: SceneModel
}

export type BakedMerge = {
  glb: ArrayBuffer
  manifest: Manifest
  mount: MergedModelGenerator['mount']
  materialSlots: MaterialSlots
  sourceCount: number
  slotCount: number
  mixedUV: boolean
  pivotWorld: Matrix4
}

type RawFragment = {
  geometry: BufferGeometry
  ownsGeometry: boolean
  objectWorld: Matrix4
  slot: string | null
  hint: string | null
  origin?: { slot: string | null; hint: string | null }
  constants: MeshConstants
  assigned: MaterialSlots
  manifestHints: ReadonlyMap<string, string | undefined>
}

const MAX_SLOTS = 32
const MAX_SLOT_NAME_LEN = 64
const MAX_HINT_RUNES = 64
const GENERIC_SLOTS = new Set(['main', 'default'])

/** Equivalent defaults of an unassigned primitive (`materials/resolve.ts:primitiveDefault`). */
const PRIMITIVE_DEFAULT_CONSTANTS: MeshConstants = {
  color: '#d9d5cd',
  roughness: 0.92,
  metalness: 0,
  emissive: '#000000',
  emissiveIntensity: 1,
  vertexColors: false,
}

const LIMIT_MESSAGES: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/file is (\d+) bytes, limit (\d+)/, (m) => `合并后的模型体积为 ${mib(+m[1]!)} MiB，超过 ${mib(+m[2]!)} MiB 上限`],
  [/more than (\d+) triangles/, (m) => `合并后的模型超过 ${m[1]} 个三角形上限`],
  [/(\d+) nodes, limit (\d+)/, (m) => `合并后的模型有 ${m[1]} 个节点，最多 ${m[2]} 个`],
  [/more than (\d+) primitive instances/, (m) => `合并后的模型网格实例超过 ${m[1]} 个上限`],
  [/(\d+) material slots, limit (\d+)/, (m) => `合并后的材质槽数量为 ${m[1]} 个，最多 ${m[2]} 个`],
]

const mib = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10

function formatInspectError(e: GLBError): string {
  if (e.reason === 'limit') {
    for (const [re, say] of LIMIT_MESSAGES) {
      const m = re.exec(e.detail)
      if (m) return `${say(m)}，请减少参与合并的物件后再试`
    }
    return `合并后的模型超出资源上限（${e.detail}），请减少参与合并的物件后再试`
  }
  return `合并后的模型未通过校验（${e.reason}: ${e.detail}）`
}

/** Deterministic sorted-key JSON for appearance deduplication. */
export function canonicalJSON(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJSON(v)}`).join(',')}}`
}

const round4 = (n: number) => Math.round(n * 1e4) / 1e4

function canonicalConstants(c: MeshConstants, hasColorAttr: boolean) {
  const emissive = c.emissive.toLowerCase()
  return {
    color: c.color.toLowerCase(),
    roughness: round4(c.roughness),
    metalness: round4(c.metalness),
    emissive,
    emissiveIntensity: emissive === '#000000' ? 1 : round4(c.emissiveIntensity),
    vertexColors: !!c.vertexColors && hasColorAttr,
  }
}

/**
 * Copies any BufferAttribute or InterleavedBufferAttribute into a non-interleaved
 * Float32BufferAttribute via `getComponent(i, c)`, properly de-normalizing
 * normalized Uint8/Uint16 attributes (e.g. COLOR_0) to [0, 1].
 */
function toFloat32Attribute(attr: BufferAttribute | InterleavedBufferAttribute): Float32BufferAttribute {
  const itemSize = attr.itemSize
  const out = new Float32Array(attr.count * itemSize)
  for (let i = 0; i < attr.count; i++) {
    const base = i * itemSize
    for (let c = 0; c < itemSize; c++) {
      out[base + c] = attr.getComponent(i, c)
    }
  }
  return new Float32BufferAttribute(out, itemSize)
}

function sanitizeAndTransformGeometry(src: BufferGeometry, relMatrix: Matrix4): { geometry: BufferGeometry; hasUV: boolean; hasColor: boolean } {
  const geo = new BufferGeometry()
  for (const name of ['position', 'normal', 'uv', 'color'] as const) {
    const attr = src.attributes[name] as BufferAttribute | InterleavedBufferAttribute | undefined
    if (attr) geo.setAttribute(name, toFloat32Attribute(attr))
  }
  if (src.index) {
    const idx = src.index
    const maxIndex = geo.attributes.position ? geo.attributes.position.count - 1 : 0
    // glTF 2.0 §3.7.3.1 reserves 0xFFFF for primitive restart in UNSIGNED_SHORT index buffers.
    if (maxIndex < 65535) {
      const arr = new Uint16Array(idx.count)
      for (let i = 0; i < idx.count; i++) arr[i] = idx.getX(i)
      geo.setIndex(new Uint16BufferAttribute(arr, 1))
    } else {
      const arr = new Uint32Array(idx.count)
      for (let i = 0; i < idx.count; i++) arr[i] = idx.getX(i)
      geo.setIndex(new Uint32BufferAttribute(arr, 1))
    }
  }
  geo.applyMatrix4(relMatrix)
  if (relMatrix.determinant() < 0) flipWinding(geo)
  if (!geo.attributes.normal) geo.computeVertexNormals()
  return { geometry: geo, hasUV: !!geo.attributes.uv, hasColor: !!geo.attributes.color }
}

function expandWorldBounds(bounds: Box3, geometry: BufferGeometry, worldMatrix: Matrix4) {
  const pos = geometry.attributes.position as BufferAttribute | InterleavedBufferAttribute | undefined
  if (!pos) return
  const v = new Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(worldMatrix)
    bounds.expandByPoint(v)
  }
}

function sanitizeSlotName(raw: string | null | undefined): string {
  const cleaned = (raw ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, MAX_SLOT_NAME_LEN)
  return cleaned || 'slot'
}

function claimUniqueSlotName(candidates: readonly (string | null | undefined)[], taken: Set<string>): string {
  const sanitized = candidates.map((c) => (c ? sanitizeSlotName(c) : '')).filter(Boolean)
  const preferred = sanitized.find((name) => !GENERIC_SLOTS.has(name)) ?? sanitized[0] ?? 'slot'
  if (!taken.has(preferred)) {
    taken.add(preferred)
    return preferred
  }
  for (let n = 2; ; n++) {
    const suffix = `_${n}`
    const candidate = `${preferred.slice(0, MAX_SLOT_NAME_LEN - suffix.length)}${suffix}`
    if (!taken.has(candidate)) {
      taken.add(candidate)
      return candidate
    }
  }
}

/**
 * Pure bake pipeline (no DOM/WebGPU thumbnail): extracts all source fragments,
 * resolves appearance-tiered slots, exports GLB, and validates via `inspect(glb)`.
 */
export async function bakeMergeToGLB(params: {
  objects: readonly SceneObject[]
  plan: MergePlan
  originMode: MergeOriginMode
  getModelData: (o: SceneObject) => SourceModelData
}): Promise<BakedMerge> {
  const { objects, plan, originMode, getModelData } = params
  const world = worldOf(objects)
  const noHints: ReadonlyMap<string, string | undefined> = new Map()
  const rawFragments: RawFragment[] = []

  try {
    for (const o of plan.sources) {
      const objectWorld = world(o.id)
      const assigned: MaterialSlots = o.material_slots ?? {}
      if (o.kind === 'primitive' && o.primitive) {
        const baseGeo = primitiveGeometry(o.primitive.builtin, o.primitive.params)
        if (!baseGeo) throw new Error(`基础体「${o.name || o.id}」的几何生成失败`)
        const faces = o.primitive.faces ?? null
        const pieces = applyBuiltinFaces(baseGeo, faces).pieces
        if (pieces) {
          baseGeo.dispose()
          for (const p of pieces) {
            rawFragments.push({
              geometry: p.geometry,
              ownsGeometry: true,
              objectWorld,
              slot: p.slot,
              hint: p.assigned ? (faces?.hints?.[p.slot] ?? null) : null,
              origin: p.assigned ? { slot: 'main', hint: null } : undefined,
              constants: PRIMITIVE_DEFAULT_CONSTANTS,
              assigned,
              manifestHints: noHints,
            })
          }
        } else {
          rawFragments.push({
            geometry: baseGeo,
            ownsGeometry: true,
            objectWorld,
            slot: 'main',
            hint: null,
            constants: PRIMITIVE_DEFAULT_CONSTANTS,
            assigned,
            manifestHints: noHints,
          })
        }
      } else if (o.kind === 'model_instance') {
        const { parts, summary } = getModelData(o)
        if (summary.manifest?.skeleton || parts.skeleton) {
          throw new Error(`不能合并带骨骼蒙皮的模型「${o.name || o.id}」`)
        }
        const manifestHints = new Map((summary.manifest?.slots ?? []).map((s) => [s.id, s.hint]))
        for (const part of parts.meshes) {
          rawFragments.push({
            geometry: part.geometry,
            ownsGeometry: false,
            objectWorld,
            slot: part.slot,
            hint: part.hint,
            origin: part.origin,
            constants: part.constants,
            assigned,
            manifestHints,
          })
        }
      }
    }

    if (!rawFragments.length) {
      throw new Error('选中的物件不包含可合并的网格几何')
    }

    const combinedBounds = new Box3()
    for (const f of rawFragments) expandWorldBounds(combinedBounds, f.geometry, f.objectWorld)
    if (combinedBounds.isEmpty()) {
      throw new Error('选中的物件不包含有效的顶点几何')
    }

    const activeWorld = plan.activeSource ? world(plan.activeSource.id) : null
    const pivotWorld = computePivotWorld(originMode, combinedBounds, activeWorld)
    const invPivot = pivotWorld.clone().invert()

    type SlotBucket = {
      key: string
      assignedSlot?: MaterialSlot
      hint: string | null
      constants: ReturnType<typeof canonicalConstants>
      candidates: (string | null | undefined)[]
    }
    const buckets = new Map<string, SlotBucket>()
    const prepared: { geometry: BufferGeometry; bucketKey: string; hasUV: boolean }[] = []

    try {
      for (const f of rawFragments) {
        const relMatrix = invPivot.clone().multiply(f.objectWorld)
        const { geometry, hasUV, hasColor } = sanitizeAndTransformGeometry(f.geometry, relMatrix)
        const hintOf = (slot: string | null, own: string | null) => (slot !== null ? f.manifestHints.get(slot) : undefined) ?? own
        const directAssigned = f.slot !== null ? f.assigned[f.slot] : undefined
        const useOwn = !f.origin || directAssigned !== undefined
        const effectiveSlot = useOwn ? directAssigned : (f.origin?.slot ? f.assigned[f.origin.slot] : undefined)
        const preferredName = useOwn ? f.slot : f.origin!.slot
        // Unslotted GLB meshes (`slot === null`) ignore `hint` before merge (`materials/resolve.ts:88`);
        // keep `effectiveHint` null so merging does not unexpectedly trigger a hint preset.
        const effectiveHint =
          preferredName === null
            ? null
            : (useOwn ? hintOf(f.slot, f.hint) : hintOf(f.origin!.slot, f.origin!.hint)) ?? null
        const constants = canonicalConstants(f.constants, hasColor)
        const bucketKey =
          effectiveSlot !== undefined
            ? canonicalJSON(['assigned', effectiveSlot])
            : canonicalJSON(['unassigned', effectiveHint, constants])

        let bucket = buckets.get(bucketKey)
        if (!bucket) {
          bucket = { key: bucketKey, assignedSlot: effectiveSlot, hint: effectiveHint, constants, candidates: [] }
          buckets.set(bucketKey, bucket)
        }
        bucket.candidates.push(preferredName)
        prepared.push({ geometry, bucketKey, hasUV })
      }

      if (buckets.size > MAX_SLOTS) {
        throw new Error(`合并后的材质槽共 ${buckets.size} 个，超过 ${MAX_SLOTS} 个上限，请先统一部分材质后再合并`)
      }

      const taken = new Set<string>()
      const slotIDByKey = new Map<string, string>()
      const materialByKey = new Map<string, MeshStandardMaterial>()
      const mergedMaterialSlots: MaterialSlots = {}

      for (const bucket of buckets.values()) {
        const slotID = claimUniqueSlotName(bucket.candidates, taken)
        slotIDByKey.set(bucket.key, slotID)
        if (bucket.assignedSlot !== undefined) {
          mergedMaterialSlots[slotID] = structuredClone(bucket.assignedSlot)
        }
        const c = bucket.constants
        const mat = new MeshStandardMaterial({
          name: `slot:${slotID}`,
          color: new Color(c.color),
          roughness: c.roughness,
          metalness: c.metalness,
          emissive: new Color(c.emissive),
          emissiveIntensity: c.emissive === '#000000' ? 1 : c.emissiveIntensity,
          vertexColors: c.vertexColors,
        })
        if (typeof bucket.hint === 'string' && bucket.hint.length > 0) {
          mat.userData.hint = Array.from(bucket.hint).slice(0, MAX_HINT_RUNES).join('')
        }
        materialByKey.set(bucket.key, mat)
      }

      const group = new Group()
      group.name = 'merged'
      let hasAnyUV = false
      let hasAnyNoUV = false
      for (let i = 0; i < prepared.length; i++) {
        const item = prepared[i]
        if (item.hasUV) hasAnyUV = true
        else hasAnyNoUV = true
        const mesh = new Mesh(item.geometry, materialByKey.get(item.bucketKey)!)
        mesh.name = `part_${i}`
        group.add(mesh)
      }

      let glb: ArrayBuffer
      try {
        glb = (await new GLTFExporter().parseAsync(group, { binary: true })) as ArrayBuffer
      } finally {
        for (const mat of materialByKey.values()) mat.dispose()
      }

      let manifest: Manifest
      try {
        manifest = inspect(glb)
      } catch (e) {
        if (e instanceof GLBError) throw new Error(formatInspectError(e))
        throw e
      }

      const mount: MergedModelGenerator['mount'] =
        originMode === 'bottom-center' ? 'floor' : Math.abs(manifest.bounds.min[1]) <= 1e-3 ? 'floor' : 'free'

      return {
        glb,
        manifest,
        mount,
        materialSlots: mergedMaterialSlots,
        sourceCount: plan.sources.length,
        slotCount: buckets.size,
        mixedUV: hasAnyUV && hasAnyNoUV,
        pivotWorld,
      }
    } finally {
      for (const p of prepared) p.geometry.dispose()
    }
  } finally {
    for (const f of rawFragments) if (f.ownsGeometry) f.geometry.dispose()
  }
}

/** Renders the 256×256 PNG thumbnail of a freshly baked merged GLB with its resolved slots. */
export async function renderMergedThumbnail(glb: ArrayBuffer, manifest: Manifest, materialSlots: MaterialSlots): Promise<Blob> {
  const parsed = await parseModelGLB(glb)
  const parts = modelParts(parsed)
  try {
    return await renderMaterialThumbnail(parts, manifest, materialSlots)
  } finally {
    for (const m of parts.meshes) m.geometry.dispose()
  }
}
