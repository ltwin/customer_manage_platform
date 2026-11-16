import { poseChannel } from '../timeline/channels.ts'

// Pose mode (scene-pose-mode design「编辑器状态」): one model instance's
// bones selected by pose key (a standard bone or node:<index>), the last the
// active one. UI state only; it never reaches the document. Pure: no React,
// no three.js scene.

export type PoseMode = {
  objectID: string
  /** Selected pose keys, the last the active bone. */
  selected: readonly string[]
  /** Per end (hand, foot), the bones its last IK drag changed (design「按 I 时带上 IK 链」). */
  ik?: Readonly<Record<string, readonly string[]>>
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

/** pm with an IK drag of end confirmed, changing keys. */
export const withIK = (pm: PoseMode, end: string, keys: readonly string[]): PoseMode => ({ ...pm, ik: { ...pm.ik, [end]: keys } })

/**
 * What I keys in pose mode: the selected bones' rotations, the hips' offset
 * when they are selected, and the bones a selected end's IK changed that are
 * still changed and not keyed (pending: unkeyed or with a baseline). The IK
 * record is left as it is; a bone keyed since is no longer pending.
 */
export function keyPaths(pm: PoseMode, pending: (path: string) => boolean): string[] {
  const out = pm.selected.flatMap((k) => (k === 'hips' ? [poseChannel(k), poseChannel(k, true)] : [poseChannel(k)]))
  for (const end of pm.selected)
    for (const k of pm.ik?.[end] ?? []) {
      const path = poseChannel(k)
      if (pending(path) && !out.includes(path)) out.push(path)
    }
  return out
}
