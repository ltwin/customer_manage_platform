import { authoredObject } from '../creative-scene/rig/tracking.ts'
import type { TrackEdit } from '../creative-scene/rig/trackEdit.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import { relativeLens } from '../shootpose/frame.ts'
import { constraintStudio } from '../shootbinding/version.ts'
import { withObject } from './spatial.ts'
import { canMove, type Station } from './session.ts'

export function trackSubject(s: Station, owner = s.current): TrackEdit | undefined {
  const stage = s.memory.viewport?.stage
  if (!constraintStudio || !owner || !stage || (!owner.light && !owner.camera && !owner.tracking?.target))
    return
  const { edit, b, scene } = s
  return {
    stage,
    owner,
    objects: scene.objects,
    frame: b.shot.frame,
    subject: s.focus?.id,
    disabled: !canMove(s, owner),
    change(next: SceneObject, key) {
      if (!owner.camera || owner.id !== b.shot.camera_object_id) {
        s.set(withObject(edit, next), key)
        return
      }
      const previous = authoredObject(owner)
      const lens =
        next.transform !== previous.transform
          ? relativeLens(
              scene.objects.map((item) => (item === owner ? next : item)),
              next,
              b.actor,
            )
          : edit.take.lens
      if (!lens) return s.message('机位的父级需要等比缩放')
      const optics =
        next.camera && next.camera !== previous.camera
          ? {
              ...edit.optics,
              depth_of_field: next.camera.depth_of_field,
              focus: next.camera.focus,
              focus_object_id: next.camera.focus_object_id,
            }
          : edit.optics
      s.set({ ...edit, take: { ...edit.take, lens }, cameraTrack: next.tracking ?? {}, optics }, key)
    },
  }
}
