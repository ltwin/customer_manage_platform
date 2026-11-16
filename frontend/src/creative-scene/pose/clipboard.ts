import { Quaternion } from 'three'
import { isHumanBone } from '../rig/bones.ts'
import type { Prepared } from '../rig/retarget.ts'
import { restPosition, restRotation, type BonePose, type Pose, type PosePatch } from './stored.ts'

// Ctrl+C / Ctrl+V / Ctrl+Shift+V in pose mode (design「复制、镜像粘贴与清除」):
// the selected bones' values as shown, pasted onto the same keys, or
// mirrored onto the other side. The clipboard lives for the page and goes
// from one object to another; a humanoid's bones and a skeleton's node:
// keys never go into one another, node: keys only within one skeleton.

/** What was copied: each bone's stored values, the source's skeleton and, for a humanoid, its r_b. */
export type PoseClip = {
  bones: Readonly<Record<string, BonePose>>
  humanoid: boolean
  fingerprint: string
  /** The source's rest rotations in standard space (r_b), for the mirror (Epic 修订 v12). */
  restQ: ReadonlyMap<string, Quaternion> | null
}

/** The model a paste goes onto: whether it is a humanoid, its skeleton, its r_b. */
export type PoseTarget = { prepared: Prepared | null; fingerprint: string }

let clip: PoseClip | null = null

/** The clipboard now, for tests and the paste. */
export const poseClipboard = (): PoseClip | null => clip

/** Ctrl+C: the selected bones of shown (the object as the frame shows it), rest values spelled out. */
export function copyBones(shown: Pose | undefined, selected: readonly string[], from: PoseTarget): PoseClip | null {
  if (!selected.length) return null
  const bones: Record<string, BonePose> = {}
  for (const key of selected) {
    const b = shown?.[key]
    bones[key] = { rotation: [...(b?.rotation ?? restRotation)], ...(key === 'hips' ? { position: [...(b?.position ?? restPosition)] } : {}) }
  }
  clip = { bones, humanoid: !!from.prepared, fingerprint: from.fingerprint, restQ: from.prepared?.restQ ?? null }
  return clip
}

export const mismatch = '剪贴板的骨骼与这个角色对不上'

/** A paste: the bones it writes, or why it cannot; null when nothing is to paste. */
export type Pasted = { pose: PosePatch } | { error: string } | null

/** Whether c's bones can go onto target at all. */
function fits(c: PoseClip, target: PoseTarget): boolean {
  if (c.humanoid !== !!target.prepared) return false
  return c.humanoid || c.fingerprint === target.fingerprint
}

/** Ctrl+V: the clipboard's bones that are selected, onto the same keys; an error when the skeletons do not match, null when nothing is to paste. */
export function pasteBones(c: PoseClip | null, selected: readonly string[], target: PoseTarget): Pasted {
  if (!c) return null
  if (!fits(c, target)) return { error: mismatch }
  const out: PosePatch = {}
  for (const key of selected) if (c.bones[key]) out[key] = c.bones[key]
  return Object.keys(out).length ? { pose: out } : null
}

/** The other side's name of a standard bone; a bone down the middle is its own. */
export function mirrorName(key: string): string {
  if (key.startsWith('left')) return `right${key.slice(4)}`
  if (key.startsWith('right')) return `left${key.slice(5)}`
  return key
}

/** A rotation in standard space mirrored across its YZ plane (patterns: 标准人形骨骼): (x, −y, −z, w). */
const mirrored = (q: Quaternion) => new Quaternion(q.x, -q.y, -q.z, q.w)

/**
 * Ctrl+Shift+V, a humanoid's only: each copied bone onto its mirror, the
 * rotation through q_b = r_b · p_b of the source, mirrored, then back by the
 * target bone's r; the hips' offset (−x, y, z). The bones written need not
 * be selected, as Blender's paste to the other side.
 */
export function pasteMirrored(c: PoseClip | null, target: PoseTarget): Pasted {
  if (!c) return null
  if (!c.humanoid || !target.prepared || !c.restQ) return { error: c.humanoid ? mismatch : '镜像粘贴只用于人形角色' }
  const to = target.prepared.restQ
  const out: PosePatch = {}
  for (const [key, b] of Object.entries(c.bones)) {
    const other = mirrorName(key)
    if (!isHumanBone(key) || !isHumanBone(other)) continue
    const bone: BonePose = {}
    if (b.rotation) {
      const q = c.restQ.get(key)!.clone().multiply(new Quaternion().fromArray(b.rotation))
      bone.rotation = to.get(other)!.clone().invert().multiply(mirrored(q)).toArray() as number[]
    }
    if (b.position) bone.position = [-b.position[0], b.position[1], b.position[2]]
    out[other] = bone
  }
  return Object.keys(out).length ? { pose: out } : null
}
