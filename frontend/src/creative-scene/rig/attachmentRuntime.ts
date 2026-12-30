import { hasTracking, resolveTracking, trackRefs } from './tracking.ts'
import type { EditScope } from './editScope.ts'
import type { ComponentType } from 'react'
import { summaryOf } from '../models/catalog.ts'
import { modelKey } from '../models/key.ts'
import type { SceneModel } from '../models/cache.ts'
import type { EvaluatedScene, Scene, SceneObject, ObjectUpdate } from '../api.ts'
import type { Relations } from './relations.ts'
import type { LivePose } from '../pose/live.ts'
import type { WireOp } from '../state/apply.ts'

// Hosts with a rig evaluator can resolve contacts after ordinary channels.
// Keep GLB loading, Three, and UI out of the pure timeline module.
export type BindingRuntime = {
  scope?: boolean
  panel?: ComponentType<BindingPanelProps>
  label?: (bone: string) => string
  rigOf?: (object: SceneObject) => import('./pose.ts').Posable | undefined
  hasRig?: (object: SceneObject) => boolean
  release?: (
    source: Scene,
    objects: SceneObject[],
    frame: number,
    actor: SceneObject,
    child: SceneObject,
    scope?: EditScope,
  ) => ObjectUpdate[]
  prepare?: (models: Record<string, SceneModel>) => Promise<boolean>
  evaluate: (scene: EvaluatedScene, frame: number) => EvaluatedScene
  edit?: (raw: Scene, shown: EvaluatedScene, frame: number, ops: WireOp[], scope?: EditScope) => WireOp[]
}
export type RelationRequest = { actorID?: string; bone?: string; setup?: boolean }
export type BindingPanelProps = {
  grip?: {
    value?: import('./contactTransform.ts').ContactSettings
    change: (value: import('./contactTransform.ts').ContactSettings) => void
  }
  scope?: EditScope
  source: Scene
  objects: SceneObject[]
  object: SceneObject
  relations: Relations
  request?: RelationRequest
  poseBone?: string
  frame: number
  disabled: boolean
  pending: boolean
  record: () => void
  open: (id: string, request?: RelationRequest) => void
  setParent: (parent: string | null) => void
  models: Record<string, SceneModel>
  edit: (updates: ObjectUpdate[], label: string) => void
  select: (id: string, bone?: string) => void
}
export let bindings: BindingRuntime | undefined
export function provideBindings(runtime: BindingRuntime) {
  bindings = runtime
}
// Document models contain account assets. Resolve built-ins locally, but only
// for actors actually driving something in this snapshot.
export async function prepareAttached<
  T extends { scene: Pick<Scene, 'objects'>; models?: Record<string, SceneModel> },
>(doc: T) {
  if (!bindings?.prepare) return doc
  const actors = new Set(doc.scene.objects.flatMap((o) => o.bone_links?.map((k) => k.actor_id) ?? []))
  for (const o of doc.scene.objects) {
    for (const p of trackRefs(o)) if (p.bone) actors.add(p.object_id)
  }
  const needed: Record<string, SceneModel> = {}
  for (const o of doc.scene.objects) {
    if (!actors.has(o.id)) continue
    const key = modelKey(o.model),
      model = summaryOf(doc.models ?? {}, o.model)
    if (key && model) needed[key] = model
  }
  if (Object.keys(needed).length) await bindings.prepare(needed)
  return doc
}
const unresolved = new WeakMap<EvaluatedScene, string>()
export const bindingProblem = (scene: EvaluatedScene) => unresolved.get(scene)
export function unresolvedFrame(scene: EvaluatedScene, reason: string) {
  unresolved.set(scene, reason)
  return scene
}
const stages = new WeakMap<EvaluatedScene, { scene: EvaluatedScene; frame: number }>()
export function applyBindings(scene: EvaluatedScene, frame: number) {
  const source = rawStage(scene)?.scene ?? scene
  const links = source.objects.some((o) => o.bone_links?.length)
  if (!links && !source.objects.some(hasTracking)) return source
  const result = bindings
    ? bindings.evaluate(source, frame)
    : links ? unresolvedFrame({ ...source }, '此查看器未加载骨架求解器，当前仅显示动画通道。')
    : resolveTracking(source)
  stages.set(result, { scene: source, frame })
  return result
}
export const rawStage = (scene: EvaluatedScene) => stages.get(scene)
export function posePreview(scene: EvaluatedScene, live: LivePose | null) {
  if (!live || !bindings) return scene
  const raw = rawStage(scene)
  if (!raw) return scene
  const objects = raw.scene.objects.map((o) => {
    if (o.id !== live.objectID) return o
    const pose = { ...o.pose }
    for (const [k, b] of Object.entries(live.pose)) pose[k] = { ...pose[k], ...b }
    return { ...o, pose }
  })
  return applyBindings({ ...raw.scene, objects }, raw.frame)
}
