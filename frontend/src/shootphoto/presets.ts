import { syncGrip } from '../shootbinding/grip.ts'
import type { BodyRig } from '../shootpose/body.ts'
import { tryPose, whole, type Base, type Take } from '../shootpose/frame.ts'

// A guide bundles independent suggestions. Opting out of the weapon must
// never trigger the automatic refit used by the old pose-only audition.
export function presetTake(
  rig: BodyRig,
  take: Take,
  base: Base,
  framing: boolean,
  gear: boolean,
  reference?: BodyRig,
  part: import('../creative-scene/pose/semantic.ts').PosePart = 'all',
) {
  if (part !== 'all')
    return tryPose(rig, take, base, { ...whole, part, gear: false, framing: false }, reference)
  if (framing && !base.guide) throw Error('这条预设只有姿态，取消同时套用机位即可使用。')
  const t = tryPose(rig, take, base, { ...whole, gear, framing: false }, reference)
  return syncGrip(rig, framing && base.guide ? { ...t, lens: base.guide.lens } : t, gear && !!reference)
}
