import type { Scene } from '../api.ts'
import { prune, pickableIn } from '../input/selection.ts'
import type { WorkspaceView } from '../viewState.ts'

// Keep the free observation camera separate from the shot's framing camera.
// This allow-list deliberately excludes the stage (GPU, scene, subscriptions)
// and the temporary animation handoff frame.
export type PhotoMemory = Omit<WorkspaceView, 'stage' | 'shotFrame'>
export function rememberWorkspace(view: WorkspaceView): PhotoMemory {
  const { camera, selection, actor, posing, bone, tool, device, guessed, contact } = view
  return structuredClone({ camera, selection, actor, posing, bone, tool, device, guessed, contact })
}

export function resumeWorkspace(memory: PhotoMemory, scene: Scene): PhotoMemory {
  // An assistant or another tab might have changed the scene in the meantime.
  const ok = pickableIn(scene.objects)
  const available = scene.objects.filter((o) => ok(o.id))
  const selection = prune(memory.selection, available)
  const actor = available.find((o) => o.id === memory.actor && o.model)?.id
  const posing = !!actor && selection.active === actor && memory.posing
  const contact = available.some((o) => o.id === memory.contact?.id) ? memory.contact : undefined
  return { ...memory, selection, actor, posing, bone: posing ? memory.bone : undefined, contact }
}
