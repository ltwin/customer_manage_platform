import type { Posable } from '../rig/pose.ts'
import { ikChains } from './ik.ts'
import { bonesOf } from './pick.ts'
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
  /** The model key the selection was made on, so a model swap clears stale IK records. */
  model?: string
  /** The skeleton fingerprint the selection was made on, so swapping non-humanoid skeletons drops old node:<index> keys. */
  fingerprint?: string
}

/** The rig fields of a model summary needed to keep poseMode's selection compatible after a model swap. */
export type PoseModelRig = {
  rig?: { humanoid?: Readonly<Record<string, number>> | null; constraints?: readonly { node: number }[] | null } | null
  manifest?: { skeleton?: { joints: readonly { node: number }[]; fingerprint: string } | null } | null
}

/**
 * Keeps poseMode's selected bones and IK records valid for model after a swap:
 * humanoid → humanoid keeps mapped bones present on the new model; humanoid ↔
 * non-humanoid or non-humanoid with a different skeleton fingerprint drops
 * incompatible keys; any model change clears stale IK records. Returns pm
 * unchanged when nothing needs updating.
 */
export function prunePoseMode(pm: PoseMode, modelKey: string | undefined, model: PoseModelRig | undefined): PoseMode {
  const skeleton = model?.manifest?.skeleton
  const fingerprint = skeleton?.fingerprint
  const humanoid = model?.rig?.humanoid
  const hasHumanoid = !!humanoid && Object.keys(humanoid).length > 0
  const constrained = new Set((model?.rig?.constraints ?? []).map((c) => c.node))
  const modelChanged = modelKey !== undefined && pm.model !== undefined && modelKey !== pm.model
  const fingerprintChanged = !hasHumanoid && !!pm.fingerprint && !!fingerprint && pm.fingerprint !== fingerprint

  let valid: Set<string> | null = null
  if (hasHumanoid) {
    valid = new Set(Object.entries(humanoid).filter(([, n]) => !constrained.has(n)).map(([b]) => b))
  } else if (skeleton) {
    valid = new Set(skeleton.joints.filter((j) => !constrained.has(j.node)).map((j) => `node:${j.node}`))
  }

  const nextSelected = fingerprintChanged
    ? []
    : valid
      ? pm.selected.filter((k) => valid.has(k))
      : pm.selected
  const selectedChanged = nextSelected.length !== pm.selected.length
  const dropIK = modelChanged || fingerprintChanged || selectedChanged
  const nextIK = dropIK ? undefined : pm.ik
  const nextModel = modelKey ?? pm.model
  const nextFingerprint = fingerprint ?? pm.fingerprint

  if (!selectedChanged && nextIK === pm.ik && nextModel === pm.model && nextFingerprint === pm.fingerprint) return pm
  return {
    objectID: pm.objectID,
    selected: selectedChanged ? nextSelected : pm.selected,
    ...(nextIK ? { ik: nextIK } : {}),
    ...(nextModel !== undefined ? { model: nextModel } : {}),
    ...(nextFingerprint !== undefined ? { fingerprint: nextFingerprint } : {}),
  }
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

/** Inversion keeps the active bone last whenever it is still eligible. */
export function invertBones(pm: PoseMode, editableKeys: readonly string[]): PoseMode {
  const selected = new Set(pm.selected)
  return { ...pm, selected: selectAllBones(pm.selected, editableKeys.filter((key) => !selected.has(key))) }
}

export type PoseCapabilities = {
  hasEditableBones: boolean
  canIK: boolean
  canHips: boolean
  canMirror: boolean
  ikReason?: string
  hipsReason?: string
  mirrorReason?: string
}

export function canIKFor(posable: Posable | undefined, end: string): boolean {
  const chain = ikChains[end]
  return !!posable?.prepared && !!chain && !!posable.mapping[end] && chain.every((key) => !!posable.mapping[key])
}

export function poseCapabilities(posable: Posable | undefined, hasCompatibleClipboard: boolean): PoseCapabilities {
  const canIK = Object.keys(ikChains).some((end) => canIKFor(posable, end))
  const canHips = !!posable?.prepared && !!posable.mapping.hips
  const canMirror = !!posable?.prepared && hasCompatibleClipboard
  return {
    hasEditableBones: !!posable && bonesOf(posable).length > 0,
    canIK,
    canHips,
    canMirror,
    ikReason: canIK ? undefined : '当前骨架缺少完整肢体 IK 链',
    hipsReason: canHips ? undefined : '当前骨架没有可编辑的标准骨盆',
    mirrorReason: canMirror ? undefined : posable?.prepared ? '剪贴板暂无可镜像姿态' : '镜像粘贴需要标准人形骨架',
  }
}
