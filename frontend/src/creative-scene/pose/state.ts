// Pose mode (scene-pose-mode design「编辑器状态」): one model instance's
// bones selected by pose key (a standard bone or node:<index>), the last the
// active one. UI state only; it never reaches the document. Pure: no React,
// no three.js scene.

export type PoseMode = {
  objectID: string
  /** Selected pose keys, the last the active bone. */
  selected: readonly string[]
}

/** The active bone: the last selected, or null. */
export const activeBone = (pm: PoseMode): string | null => pm.selected.at(-1) ?? null

/**
 * A click in pose mode, Blender's way: a bone replaces the selection; with
 * Shift a bone not selected is added and made active, a selected one made
 * active, the active one taken out. A click on nothing clears, with Shift
 * keeps.
 */
export function clickBone(selected: readonly string[], key: string | null, shift: boolean): readonly string[] {
  if (key === null) return shift ? selected : []
  if (!shift) return [key]
  const rest = selected.filter((k) => k !== key)
  if (selected.at(-1) === key) return rest
  return [...rest, key]
}

/** A: every bone drawn, the active one kept active when it is among them. */
export function selectAllBones(selected: readonly string[], drawn: readonly string[]): readonly string[] {
  const active = selected.at(-1)
  return active && drawn.includes(active) ? [...drawn.filter((k) => k !== active), active] : [...drawn]
}
