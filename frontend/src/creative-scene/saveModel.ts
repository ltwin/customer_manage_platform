import type { components } from '../api/schema'
import type { SceneDocument, SceneObject } from './api.ts'
import { collectAssemblyPlan, type AssemblyBounds, type AssemblyMount, type AssemblyPlan, type AssemblySaveInput } from './assembly/plan.ts'
import type { SceneModel } from './models/cache.ts'
import type { Intent } from './state/intents.ts'

type MaterialSlot = NonNullable<SceneObject['material_slots']>[string]

// Saving a scene's code model, material slot, or assembly into the asset
// library: which version, and whether it can be saved now. The canvas page
// holds the dialog; it imports only these types/helpers, never three.js.

export type DocumentConflict = components['schemas']['CreativeDocumentConflict']

const placeholderPattern = /^local(-content)?:([^:]+):([a-z0-9_]{1,32})$/
const isPlaceholderRevision = (id: string) => placeholderPattern.test(id)

/** An asset the drawer hands the editor to place. */
export type LibraryAsset = components['schemas']['CreativeLibraryAsset']

/** The model version a save dialog froze when it opened. */
export type SaveTarget = {
  objectID: string
  contentRevisionID: string
  /** The object's content unit as the editor showed it: the request's expected_object_rev. */
  unitRev: string
  /** The instance's materials in that version: the asset keeps them, the thumbnail shows them. */
  materials: NonNullable<SceneObject['material_slots']>
  /** The dialog's default title. */
  name: string
}

/** A card thumbnail that could not be drawn for a reason the photographer can act on; the message says which textures. */
export class ThumbnailError extends Error {}

export type SaveModelRequest = {
  kind?: 'model'
  documentID: string
  shot?:{ shot_id:string;generation:number }
  target: SaveTarget
  /** Renders the target with its materials and stages the PNG; resolves to the upload's ID. */
  thumbnail(target: SaveTarget, signal: AbortSignal): Promise<string>
  /**
   * After a conflict: re-reads, waits until the editor shows the conflicted
   * unit(s) at their new revision and checks the object again.
   */
  refresh(conflicts: readonly DocumentConflict[], signal: AbortSignal): Promise<SaveTarget | { error: string }>
}

/** The slot a 「存为材质资产」 dialog froze when it opened. */
export type MaterialTarget = {
  objectID: string
  slotID: string
  /** The object's content unit as the editor showed it: the request's expected_object_rev. */
  unitRev: string
  /** The slot's assignment in that version: what the asset keeps and its ball shows. */
  slot: MaterialSlot
  /** The dialog's default title. */
  name: string
}

/** 存为材质资产 (C5c1 design「材质资产的存入与使用」): the same dialog and conflict handling as a model's. */
export type SaveMaterialRequest = {
  kind: 'material'
  documentID: string
  shot?:{ shot_id:string;generation:number }
  target: MaterialTarget
  /** Renders the slot on the material ball and stages the PNG; resolves to the upload's ID. */
  thumbnail(target: MaterialTarget, signal: AbortSignal): Promise<string>
  refresh(conflicts: readonly DocumentConflict[], signal: AbortSignal): Promise<MaterialTarget | { error: string }>
}

/** The selection subtree a 「存为组合资产」 dialog froze when it opened. */
export type AssemblyTarget = {
  frame?: number
  objectIDs: string[]
  objects: SceneObject[]
  expectedUnits: Record<string, string>
  origin: [number, number, number]
  bounds: AssemblyBounds
  mount: AssemblyMount
  name: string
}

/** 存为组合资产: shares SaveModelDialog and multi-unit conflict refresh. */
export type SaveAssemblyRequest = {
  kind: 'assembly'
  documentID: string
  shot?:{ shot_id:string;generation:number }
  target: AssemblyTarget
  thumbnail(target: AssemblyTarget, signal: AbortSignal): Promise<string>
  refresh(conflicts: readonly DocumentConflict[], signal: AbortSignal): Promise<AssemblyTarget | { error: string }>
}

export type SaveRequest = SaveModelRequest | SaveMaterialRequest | SaveAssemblyRequest

export type SaveInput = {
  selected: readonly string[]
  objects: readonly SceneObject[]
  base: SceneDocument | null
  models: Readonly<Record<string, SceneModel>>
  /** Instances whose rebake after a parameter change is still running. */
  previews: Readonly<Record<string, string>>
  /** Unconfirmed edits: queued, and rejected or blocked ones still held. */
  unsaved: readonly Intent[]
}

export const contentUnit = (id: string) => `object:${id}:content`

/** What the selection can save, or the first reason it cannot (design「可存入判断」). */
export function saveTarget(input: SaveInput): SaveTarget | { error: string } {
  if (input.selected.length !== 1) return { error: '选一个模型' }
  const o = input.objects.find((x) => x.id === input.selected[0])
  if (!o) return { error: '这个物件已不在场景里' }
  if (o.kind === 'model_instance' && o.model?.builtin) return { error: '内置模型不能存入资产库' }
  const revision = o.kind === 'model_instance' ? o.model?.content_revision_id : undefined
  if (!revision) return { error: '只有模型能存入资产库' }
  if (isPlaceholderRevision(revision)) return { error: '模型还在生成' }
  if (input.previews[o.id]) return { error: '参数修改还在生成，稍后再存' }
  const summary = input.models[revision]
  if (!summary?.usable) return { error: '模型不可用' }
  const unit = contentUnit(o.id)
  const unitRev = input.base?.unit_revs[unit]
  if (!unitRev || input.unsaved.some((i) => unit in i.expected)) return { error: '正在保存，稍后再试' }
  return { objectID: o.id, contentRevisionID: revision, unitRev, materials: { ...o.material_slots }, name: summary.name_hint || o.name || '模型' }
}

/** What a slot can save as a material asset, or the first reason it cannot. */
export function materialTarget(input: Omit<SaveInput, 'selected' | 'models' | 'previews'>, objectID: string, slotID: string, label: (preset: string) => string): MaterialTarget | { error: string } {
  const o = input.objects.find((x) => x.id === objectID)
  if (!o) return { error: '这个物件已不在场景里' }
  const slot = o.material_slots?.[slotID]
  if (!slot) return { error: '先给这个槽位指定材质' }
  const unit = contentUnit(o.id)
  const unitRev = input.base?.unit_revs[unit]
  if (!unitRev || input.unsaved.some((i) => unit in i.expected)) return { error: '正在保存，稍后再试' }
  return { objectID: o.id, slotID, unitRev, slot: structuredClone(slot), name: `${o.name || '物件'} · ${label(slot.preset)}` }
}

/** What the selection can save as an assembly asset, or the first reason it cannot. */
export function assemblyTarget(input: AssemblySaveInput): AssemblyTarget | { error: string } {
  const plan: AssemblyPlan | { error: string } = collectAssemblyPlan(input)
  if ('error' in plan) return plan
  return {
    frame: input.frame,
    objectIDs: plan.objectIDs,
    objects: plan.objects,
    expectedUnits: plan.expectedUnits,
    origin: plan.origin,
    bounds: plan.bounds,
    mount: plan.mount,
    name: plan.name,
  }
}

type Watched = {
  getState(): { base: SceneDocument | null }
  subscribe(listener: () => void): () => void
}

/**
 * Resolves true once the session's snapshot shows the object's model at
 * currentRev or later, or without the object; false when aborted first.
 */
export function whenShown(store: Watched, objectID: string, currentRev: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const unit = contentUnit(objectID)
    const done = (shown: boolean) => {
      stop()
      signal.removeEventListener('abort', aborted)
      resolve(shown)
    }
    const aborted = () => done(false)
    const check = () => {
      const base = store.getState().base
      if (!base) return
      const gone = !base.scene.objects.some((o) => o.id === objectID)
      if (gone || Number(base.unit_revs[unit] ?? 0) >= Number(currentRev)) done(true)
    }
    const stop = store.subscribe(check)
    if (signal.aborted) return done(false)
    signal.addEventListener('abort', aborted)
    check()
  })
}

/**
 * Resolves true once the session's snapshot reflects every conflicted unit in
 * `conflicts`: each unit with a `current_rev` is at or past that revision, and
 * any unit whose `current_rev` is null has vanished from `base.unit_revs` (or
 * `objects` has advanced past its frozen expected revision).
 */
export function whenAssemblyShown(
  store: Watched,
  conflicts: readonly DocumentConflict[],
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (shown: boolean) => {
      stop()
      signal.removeEventListener('abort', aborted)
      resolve(shown)
    }
    const aborted = () => done(false)
    const check = () => {
      const base = store.getState().base
      if (!base) return
      if (!conflicts.length) return done(true)
      const allReady = conflicts.every((c) => {
        if (c.current_rev != null) {
          return Number(base.unit_revs[c.unit] ?? 0) >= Number(c.current_rev)
        }
        if (!(c.unit in base.unit_revs)) return true
        return c.expected_rev != null && Number(base.unit_revs['objects'] ?? 0) > Number(c.expected_rev)
      })
      if (allReady) done(true)
    }
    const stop = store.subscribe(check)
    if (signal.aborted) return done(false)
    signal.addEventListener('abort', aborted)
    check()
  })
}
