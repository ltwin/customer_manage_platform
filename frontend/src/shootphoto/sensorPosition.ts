import { Vector3 } from 'three'
import type { BodyRig } from '../shootpose/body.ts'

// The head joint is at the base of the skull. Place the flat meter in front
// of the mid-face and rotate this offset with the posing rig, not the camera.
export function sensorPosition(rig: BodyRig, target: 'head' | 'chest' | 'knees' | 'background') {
  if (target === 'knees') return rig.point('leftLowerLeg').lerp(rig.point('rightLowerLeg'), 0.5)
  if (target === 'chest') return rig.point('chest')
  const delta = rig.rotation('head')
  const rest = rig.rig.prepared?.tPose.get('head')
  if (rest) delta.multiply(rest.clone().invert())
  return rig.point('head').add(new Vector3(0, 0.085, 0.103).applyQuaternion(delta))
}
