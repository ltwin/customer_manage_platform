import type { ComponentType } from 'react'
import type { SceneModel } from '../models/cache.ts'
import type { EvaluatedScene, Scene, SceneObject, ObjectUpdate, Marker } from '../api.ts'
import type { LivePose } from '../pose/live.ts'
import type { WireOp } from '../state/apply.ts'

// Hosts with a rig evaluator can resolve contacts after ordinary channels.
// Keep GLB loading, Three, and UI out of the pure timeline module.
export type BindingRuntime = {
  panel?: ComponentType<BindingPanelProps>
  prepare?: (models: Record<string, SceneModel>) => Promise<boolean>
  evaluate: (scene: EvaluatedScene, frame: number) => EvaluatedScene
  edit?: (raw: Scene, shown: EvaluatedScene, frame: number, ops: WireOp[]) => WireOp[]
}
export type BindingPanelProps = {
  source: Scene
  objects: SceneObject[]
  selected?: string
  bones: readonly string[]
  frame: number
  disabled: boolean
  pending: boolean
  record: () => void
  markers: Marker[]
  visit: (m: Marker) => void
  models: Record<string, SceneModel>
  edit: (updates: ObjectUpdate[], label: string) => void
  select: (id: string, bone?: string) => void
}
export let bindings: BindingRuntime | undefined
export function provideBindings(runtime: BindingRuntime) {
  bindings = runtime
}
const stages = new WeakMap<EvaluatedScene, { scene: EvaluatedScene; frame: number }>()
export function applyBindings(scene: EvaluatedScene, frame: number) {
  if (!bindings || !scene.objects.some((o) => o.bone_links?.length)) return scene
  const result = bindings.evaluate(scene, frame)
  stages.set(result, { scene, frame })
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
