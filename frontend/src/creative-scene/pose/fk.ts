import { Quaternion, Vector3, type Matrix4 } from 'three'
import type { Evaluation, Target } from '../transform/modal.ts'
import type { Posable, Posing } from '../rig/pose.ts'
import { axisInRoot, editStart, nodeOf, storedRotations, type EditStart } from '../rig/poseEdit.ts'
import { bonesOf } from './pick.ts'

// R on bones (design「FK」): each selected bone is one of transform/modal.ts's
// targets, the modal giving only the turn in the world; the turn comes into
// the root's space and the new rotations go back to stored values
// (rig/poseEdit.ts).

/** A bone edit under way: its instance, what it started from, its bones parents first. */
export type BoneEdit = { objectID: string; posable: Posable; start: EditStart; keys: readonly string[]; rootWorld: Matrix4 }

const unit = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]

/** The edit of the selected bones of p, posed in posing, and the modal's targets for them; null when none can turn. */
export function beginBoneEdit(objectID: string, p: Posable, posing: Posing | null, selected: readonly string[]): { edit: BoneEdit; targets: Target[] } | null {
  p.instance.root.updateWorldMatrix(true, true)
  const keys = bonesOf(p)
    .map((b) => b.key)
    .filter((k) => selected.includes(k))
  const targets = keys.flatMap((id) => {
    const n = nodeOf(p, id)
    return n ? [{ id, world: n.matrixWorld.clone(), parentWorld: n.parent?.matrixWorld.clone() ?? p.instance.root.matrixWorld.clone() }] : []
  })
  if (!targets.length) return null
  return { edit: { objectID, posable: p, start: editStart(p, posing, keys), keys, rootWorld: p.instance.root.matrixWorld.clone() }, targets }
}

/** The stored rotations the modal's evaluation gives the bones: a local axis is the bone's own in root space. */
export function boneValues(edit: BoneEdit, e: Evaluation): Record<string, number[]> {
  const c = e.state.constraint
  const turned = new Map<string, Quaternion>()
  edit.keys.forEach((key, i) => {
    const turn = e.turns?.[i]
    const w = edit.start.inRoot.get(key)
    if (!turn || !w) return
    const axis = c.kind === 'axis' && c.space === 'local' ? unit[c.axis].clone().applyQuaternion(w).normalize() : axisInRoot(edit.rootWorld, turn.axis)
    turned.set(key, new Quaternion().setFromAxisAngle(axis, turn.angle).multiply(w))
  })
  return storedRotations(edit.posable, edit.start, edit.keys, turned)
}
