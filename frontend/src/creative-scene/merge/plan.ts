import { Box3, Matrix4, Quaternion, Vector3 } from 'three'
import type { SceneObject, SceneTransform } from '../api.ts'
import { nextOrder } from '../editing.ts'
import type { ReplaceObjectsOp } from '../grouping.ts'
import type { Selection } from '../input/selection.ts'
import type { ModelParts, SceneModel } from '../models/cache.ts'
import { lockedIn, shownIn } from '../objects/shadowBudget.ts'
import { contentUnit, placementUnit, sameValue } from '../state/apply.ts'
import { localMatrix, localUnder, worldOf } from '../state/world.ts'

// Pre-bake validation, origin/parent calculation, shear-free surviving-child
// reparenting, and symmetric replace_objects construction for in-scene Join.
// Pure: no React, no network, no WebGPU.

export type MergeOriginMode = 'bottom-center' | 'active'

export type MergePlan = {
  /** Every object removed by the merge (expanded groups + selected geometry), in scene order. */
  included: readonly SceneObject[]
  /** Geometry objects baked into the merged GLB (`primitive` and non-skinned `model_instance`). */
  sources: readonly SceneObject[]
  /** Unselected objects whose direct parent is in `included`; reparented via `moves`. */
  survivors: readonly SceneObject[]
  /** Unselected ancestors of `included` and `survivors`, snapshotted to detect async transform/visibility/lock drift. */
  ancestors: readonly SceneObject[]
  /** Present when the active selection is one of `sources`, enabling the `active` origin mode. */
  activeSource: SceneObject | null
  /** Default display name shown in MergeDialog. */
  defaultName: string
  /** Units frozen by `session.baseline` across async bake + upload. */
  frozenUnits: string[]
  /** Source model revisions frozen by `session.baseline`. */
  frozenModels: Record<string, string>
}

const MAX_MERGE_SOURCES = 2000
const SHEAR_COS_EPS = 1e-4

const labelOf = (o: SceneObject) => o.name || o.id

const hasAnimation = (o: SceneObject) => !!o.animation && Object.keys(o.animation).length > 0
const hasTransformAnimation = (o: SceneObject) =>
  !!o.animation && Object.keys(o.animation).some((path) => path.startsWith('transform.'))

/**
 * `localUnder` plus pairwise upper-left 3×3 column orthogonality check matching
 * `sandbox/inspect.ts:512-518`, rejecting sheared parent-child transforms that
 * `Matrix4.decompose()` would otherwise silently approximate.
 */
export function localUnderNoShear(parentWorld: Matrix4, world: Matrix4): SceneTransform | null {
  if (parentWorld.determinant() === 0) return null
  const local = parentWorld.clone().invert().multiply(world)
  const e = local.elements
  const cols: [number, number, number][] = [
    [e[0], e[1], e[2]],
    [e[4], e[5], e[6]],
    [e[8], e[9], e[10]],
  ]
  const norm = (c: [number, number, number]) => Math.hypot(c[0], c[1], c[2])
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]] as const) {
    const a = cols[i]
    const b = cols[j]
    const na = norm(a)
    const nb = norm(b)
    if (na === 0 || nb === 0) return null
    const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    if (Math.abs(dot) > SHEAR_COS_EPS * na * nb) return null
  }
  return localUnder(parentWorld, world)
}

/**
 * Expands the current selection into a validated merge plan, or returns a user-facing
 * Chinese reason before any baking starts.
 *
 * Selected `group` objects expand recursively to include all descendants; selected
 * non-group objects include ONLY themselves (so selecting both parent mesh and child
 * mesh keeps both in `included` instead of treating the child as a survivor).
 */
export function collectMergePlan(
  objects: readonly SceneObject[],
  selection: Selection,
  models: Readonly<Record<string, SceneModel | undefined>>,
  peekParts?: (revision: string) => ModelParts | null,
): MergePlan | { error: string } {
  if (!selection.selected.length) return { error: '请先选中至少 2 个可合并的几何物件' }
  const byID = new Map(objects.map((o) => [o.id, o]))
  const childrenByParent = new Map<string, SceneObject[]>()
  for (const o of objects) {
    if (o.parent_id !== null) {
      const list = childrenByParent.get(o.parent_id)
      if (list) list.push(o)
      else childrenByParent.set(o.parent_id, [o])
    }
  }

  const includedIDs = new Set<string>()
  const expandGroup = (id: string) => {
    if (includedIDs.has(id)) return
    includedIDs.add(id)
    for (const child of childrenByParent.get(id) ?? []) expandGroup(child.id)
  }
  for (const id of selection.selected) {
    const o = byID.get(id)
    if (!o) continue
    if (o.kind === 'group') expandGroup(o.id)
    else includedIDs.add(o.id)
  }

  const shown = shownIn(objects)
  const locked = lockedIn(objects)
  const included = objects.filter((o) => includedIDs.has(o.id))

  for (const o of included) {
    if (o.kind === 'light' || o.kind === 'camera' || o.kind === 'volume') {
      return { error: `不能合并「${labelOf(o)}」（灯光、摄像机或体积物件不支持静态合并）` }
    }
    if (!shown(o.id)) {
      return { error: `不能合并隐藏物件「${labelOf(o)}」，请先显示后再合并` }
    }
    if (locked(o.id)) {
      return { error: `不能合并锁定物件「${labelOf(o)}」，请先解锁后再合并` }
    }
    if (hasAnimation(o)) {
      return { error: `不能合并带关键帧动画的物件「${labelOf(o)}」` }
    }
    if (o.kind === 'model_instance') {
      if (o.model?.builtin) {
        return { error: `不能合并内置素体「${labelOf(o)}」（含骨骼蒙皮）` }
      }
      const rev = o.model?.content_revision_id
      const summary = rev ? models[rev] : undefined
      if (!rev || !summary?.usable) {
        return { error: `模型「${labelOf(o)}」不可用或尚未加载完成` }
      }
      const parts = peekParts?.(rev) ?? null
      if (summary.manifest?.skeleton || parts?.skeleton) {
        return { error: `不能合并带骨骼蒙皮的模型「${labelOf(o)}」` }
      }
    }
  }

  const sources = included.filter((o) => o.kind === 'primitive' || o.kind === 'model_instance')
  if (sources.length < 2) {
    return { error: '至少需要选中 2 个可合并的几何物件（基础体或非蒙皮模型）' }
  }
  if (sources.length > MAX_MERGE_SOURCES) {
    return { error: `一次最多合并 ${MAX_MERGE_SOURCES} 个几何物件` }
  }

  const survivors = objects.filter((o) => !includedIDs.has(o.id) && o.parent_id !== null && includedIDs.has(o.parent_id))
  for (const s of survivors) {
    if (hasAnimation(s)) {
      return { error: `未选中的子物件「${labelOf(s)}」带有关键帧动画，无法在合并后保持位置改挂` }
    }
  }

  const ancestorIDs = new Set<string>()
  for (const item of [...included, ...survivors]) {
    for (let p = item.parent_id, guard = 0; p !== null && guard < objects.length; guard++) {
      if (!includedIDs.has(p)) ancestorIDs.add(p)
      p = byID.get(p)?.parent_id ?? null
    }
  }
  const ancestors = objects.filter((o) => ancestorIDs.has(o.id))

  const topIncluded = included.filter((o) => o.parent_id === null || !includedIDs.has(o.parent_id))
  const parentCandidates = new Set(topIncluded.map((o) => o.parent_id ?? null))
  const commonParent = parentCandidates.size === 1 ? [...parentCandidates][0] : null
  if (commonParent === null) {
    const animatedAncestor = ancestors.find(hasTransformAnimation)
    if (animatedAncestor) {
      return { error: `参与合并的物件存在带变换动画的父级「${labelOf(animatedAncestor)}」，跨父级合并会导致其他帧位置跳变` }
    }
  }

  const activeObj = selection.active ? byID.get(selection.active) ?? null : null
  const activeSource = activeObj && sources.some((s) => s.id === activeObj.id) ? activeObj : null

  const singleSelectedGroup =
    selection.selected.length === 1 && byID.get(selection.selected[0])?.kind === 'group' ? byID.get(selection.selected[0])! : null
  const rawName = singleSelectedGroup?.name || activeSource?.name || sources.find((s) => s.name)?.name || '合并模型'
  const defaultName = Array.from(rawName).slice(0, 80).join('')

  const frozenUnits = [
    'objects',
    ...included.flatMap((o) => [placementUnit(o.id), contentUnit(o.id)]),
    ...survivors.map((s) => placementUnit(s.id)),
    ...ancestors.map((a) => placementUnit(a.id)),
  ]
  const frozenModels: Record<string, string> = {}
  for (const s of sources) {
    const rev = s.model?.content_revision_id
    if (rev) frozenModels[rev] = rev
  }

  return {
    included,
    sources,
    survivors,
    ancestors,
    activeSource,
    defaultName,
    frozenUnits,
    frozenModels,
  }
}

/**
 * Lightweight pre-bake check verifying that every surviving unselected child can be
 * reparented under the chosen origin mode without shear or out-of-range scale.
 * Depends only on orientation (upper-left 3×3) so it runs before any geometry baking.
 */
export function checkMergeSurvivorShear(
  objects: readonly SceneObject[],
  plan: MergePlan,
  originMode: MergeOriginMode,
): string | null {
  if (!plan.survivors.length) return null
  const world = worldOf(objects)
  const pivotBasis = new Matrix4()
  if (originMode === 'active' && plan.activeSource) {
    const pos = new Vector3()
    const rot = new Quaternion()
    const scale = new Vector3()
    world(plan.activeSource.id).decompose(pos, rot, scale)
    rot.normalize()
    pivotBasis.compose(new Vector3(), rot, new Vector3(1, 1, 1))
  }
  for (const s of plan.survivors) {
    const nextLocal = localUnderNoShear(pivotBasis, world(s.id))
    if (!nextLocal) {
      return `未选中的子物件「${labelOf(s)}」无法在保持位置的前提下改挂到合并模型下（存在剪切或缩放越界）`
    }
  }
  return null
}

/**
 * Computes the merged object's document-space pivot world matrix:
 * - `bottom-center`: translation to combined world AABB bottom-center, identity rotation & scale;
 * - `active`: active source's world position and rotation with unit scale.
 */
export function computePivotWorld(
  originMode: MergeOriginMode,
  combinedWorldBounds: Box3,
  activeWorldMatrix: Matrix4 | null,
): Matrix4 {
  if (originMode === 'active' && activeWorldMatrix) {
    const pos = new Vector3()
    const rot = new Quaternion()
    const scale = new Vector3()
    activeWorldMatrix.decompose(pos, rot, scale)
    rot.normalize()
    return new Matrix4().compose(pos, rot, new Vector3(1, 1, 1))
  }
  const cx = (combinedWorldBounds.min.x + combinedWorldBounds.max.x) / 2
  const minY = combinedWorldBounds.min.y
  const cz = (combinedWorldBounds.min.z + combinedWorldBounds.max.z) / 2
  return new Matrix4().makeTranslation(cx, minY, cz)
}

export type ReplacementBuild = {
  replaceOp: ReplaceObjectsOp
  inverseOp: ReplaceObjectsOp
  mergedObject: SceneObject
}

/**
 * Computes target parent, local transform, shear-free survivor moves, and the symmetric
 * forward/inverse `replace_objects` operations for a merge.
 */
export function buildMergeReplacement(params: {
  objects: readonly SceneObject[]
  plan: MergePlan
  pivotWorld: Matrix4
  mergedID: string
  modelRef: NonNullable<SceneObject['model']>
  name: string
  materialSlots: NonNullable<SceneObject['material_slots']>
}): ReplacementBuild | { error: string } {
  const { objects, plan, pivotWorld, mergedID, modelRef, name, materialSlots } = params
  const includedIDs = new Set(plan.included.map((o) => o.id))
  const world = worldOf(objects)

  const topIncluded = plan.included.filter((o) => o.parent_id === null || !includedIDs.has(o.parent_id))
  const parentCandidates = new Set(topIncluded.map((o) => o.parent_id ?? null))
  const common = parentCandidates.size === 1 ? [...parentCandidates][0] : null

  let targetParent: string | null = null
  let localTransform: SceneTransform | null = null
  if (common !== null) {
    const underCommon = localUnderNoShear(world(common), pivotWorld)
    if (underCommon) {
      targetParent = common
      localTransform = underCommon
    }
  }
  if (!localTransform) {
    targetParent = null
    localTransform = localUnderNoShear(new Matrix4(), pivotWorld)
  }
  if (!localTransform) {
    return { error: '合并后的物件位置或缩放超出场景范围，无法合并' }
  }

  const finalMergedWorld = world(targetParent).multiply(localMatrix(localTransform))

  const moves: NonNullable<ReplaceObjectsOp['moves']> = []
  const backMoves: NonNullable<ReplaceObjectsOp['moves']> = []
  for (let i = 0; i < plan.survivors.length; i++) {
    const s = plan.survivors[i]
    const nextLocal = localUnderNoShear(finalMergedWorld, world(s.id))
    if (!nextLocal) {
      return { error: `未选中的子物件「${labelOf(s)}」无法在保持位置的前提下改挂到合并模型下（存在剪切或缩放越界）` }
    }
    moves.push({ object_id: s.id, parent_id: mergedID, order: i, transform: nextLocal })
    backMoves.push({ object_id: s.id, parent_id: s.parent_id ?? null, order: s.order, transform: structuredClone(s.transform) })
  }

  const remaining = objects.filter((o) => !includedIDs.has(o.id))
  const takenOrders = new Set(remaining.filter((o) => (o.parent_id ?? null) === targetParent).map((o) => o.order))
  const preferredOrder = topIncluded.find((o) => (o.parent_id ?? null) === targetParent)?.order
  const order = preferredOrder !== undefined && !takenOrders.has(preferredOrder) ? preferredOrder : nextOrder(remaining, targetParent)

  const mergedObject: SceneObject = {
    id: mergedID,
    kind: 'model_instance',
    name: Array.from(name.trim() || '合并模型').slice(0, 80).join(''),
    parent_id: targetParent,
    order,
    transform: localTransform,
    visible: true,
    locked: false,
    model: { ...modelRef },
    material_slots: structuredClone(materialSlots),
  }

  const replaceOp: ReplaceObjectsOp = {
    op: 'replace_objects',
    add_objects: [mergedObject],
    remove_object_ids: plan.included.map((o) => o.id),
    ...(moves.length ? { moves } : {}),
  }
  const inverseOp: ReplaceObjectsOp = {
    op: 'replace_objects',
    add_objects: plan.included.map((o) => structuredClone(o)),
    remove_object_ids: [mergedID],
    ...(backMoves.length ? { moves: backMoves } : {}),
  }
  return { replaceOp, inverseOp, mergedObject }
}

/**
 * Checks after async baking/uploading that no source object or surviving child was
 * deleted or modified locally, and no new unselected child appeared under `included`.
 */
export function stillValidForMerge(currentObjects: readonly SceneObject[], plan: MergePlan): boolean {
  const byID = new Map(currentObjects.map((o) => [o.id, o]))
  const includedIDs = new Set(plan.included.map((o) => o.id))
  const survivorIDs = new Set(plan.survivors.map((o) => o.id))
  for (const prev of plan.included) {
    const cur = byID.get(prev.id)
    if (!cur || !sameValue(cur, prev)) return false
  }
  for (const prev of plan.survivors) {
    const cur = byID.get(prev.id)
    if (!cur || !sameValue(cur, prev)) return false
  }
  for (const prev of plan.ancestors) {
    const cur = byID.get(prev.id)
    if (!cur || !sameValue(cur, prev)) return false
  }
  for (const o of currentObjects) {
    if (!includedIDs.has(o.id) && o.parent_id !== null && includedIDs.has(o.parent_id) && !survivorIDs.has(o.id)) {
      return false
    }
  }
  return true
}
