// G / R in posing operate on the active joint. The modal, numeric input,
// constraint axes and Z-up space are the same as in the general editor.
import { Matrix4, Quaternion, Vector3 } from 'three'
import { boneMatrix } from '../creative-scene/rig/attachments.ts'
import { axisInRoot } from '../creative-scene/rig/poseEdit.ts'
import { docToView } from '../creative-scene/space.ts'
import { boneName } from '../creative-scene/pose/names.ts'
import type { Evaluation, Mode, Target } from '../creative-scene/transform/modal.ts'
import { handles, type Handle } from '../shootpose/adjust.ts'
import { limbFor, holdEnd, pinnedMotion, placeEnd } from './bodyMotion.ts'
import type { Station } from './session.ts'

const basis = new Matrix4().makeRotationFromQuaternion(docToView)

export function jointTarget(s: Station) {
  const { rig, take, editJoints } = s.view
  if (
    !editJoints ||
    !s.part ||
    s.selection.selected.length !== 1 ||
    s.current?.id !== s.focus.id ||
    !rig.rig.mapping[s.part]
  )
    return
  rig.set(take.pose)
  const parentWorld = basis.clone().multiply(s.world(s.focus.id))
  return { id: s.part, parentWorld, world: parentWorld.clone().multiply(boneMatrix(rig.rig, s.part)) }
}

export function jointIssue(s: Station, mode: Mode) {
  if (mode === 'scale') return '关节不支持缩放，请先切到整个人物。'
  if (mode === 'grab' && !Object.hasOwn(handles, s.part)) return '移动请选手、脚或骨盆。当前部位可用 R 旋转。'
  const end = limbFor(s.part)
  if (!end) return
  const constraint = s.view.take.gear.find((g) => g.link?.targets?.some((k) => k.bone === end))
  if (constraint && (mode === 'rotate' || constraint.link?.mode === 'fixed'))
    return handles[end] + '跟随握点，请转动道具或先松开。'
  if (end !== s.part && holdEnd(s.view.take, s.pins, end))
    return handles[end] + '已固定。拖动菱形调整弯向，或先解除固定。'
}

export function transformJoint(s: Station, target: Target, result: Evaluation) {
  const { rig, take } = s.view
  const bone = target.id
  const issue = jointIssue(s, result.state.mode)
  if (issue) throw Error(issue)
  rig.set(take.pose)
  if (result.moves) {
    const goal = new Vector3()
      .setFromMatrixPosition(target.world)
      .add(result.moves[0])
      .applyMatrix4(target.parentWorld.clone().invert())
    return placeEnd(rig, take, s.pins, bone as Handle, goal)
  }
  const turn = result.turns?.[0]
  if (!turn) throw Error('请选择移动或旋转。')
  const axis = axisInRoot(target.parentWorld, turn.axis)
  const original = rig.rotation(bone)
  const apply = (weight: number) => {
    const rotation = new Quaternion().setFromAxisAngle(axis, turn.angle * weight).multiply(original)
    return rig.orient(take.pose, new Map([[bone, rotation]]))
  }
  // Rotating an extremity explicitly (e.g. the wrist) is a change of
  // orientation at the existing contact. Do not pin that orientation back.
  const pins = limbFor(bone) === bone ? { ...s.pins, [bone]: false } : s.pins
  return pinnedMotion(rig, take, pins, apply)
}

export const jointLabel = (target?: Target) => (target ? boneName(target.id) + ' · ' : '')
