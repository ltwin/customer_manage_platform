import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { syncGrip } from '../shootbinding/grip.ts'
import { gearAt } from '../shootcamera/session.ts'
import { nativeEquipment } from '../shootpose/layout.ts'
import { blankTake, type Take } from '../shootpose/frame.ts'
import { female, male, type BodyRig } from '../shootpose/body.ts'
import { lensIn, withObject } from './spatial.ts'
import type { Base, Draft } from './scene.ts'

// Preview, drag/drop and direct joint edits use the same actor-relative space.
// Read the raw pose, not the result of applying hand constraints to the mesh.
export function performer(b: Base, edit: Draft, snapshot: EvaluatedScene, actor: SceneObject) {
  if (actor.id === b.actor.id)
    return {
      take: edit.take,
      update: (take: Take, _rig: BodyRig) => ({ ...edit, take }),
    }
  const world = worldOf(snapshot.objects)
  const saved = edit.accessories?.[actor.id]
  const raw = snapshot.objects.find((o) => o.id === actor.id) ?? actor
  const root = world(actor.id)
  const shown = shownIn(b.base.state.objects)
  const links = b.base.state.objects.filter(
    (o) => shown(o.id) && atFrame(o.bone_links, b.shot.frame)?.actor_id === actor.id,
  )
  const take: Take = {
    ...blankTake(),
    body: actor.model?.builtin === male ? male : female,
    pose: raw.pose ?? {},
    gear: saved?.gear ?? gearAt(links, b.shot.frame, root.getMaxScaleOnAxis()),
    seat: saved?.seat,
    lens: lensIn(edit.take.lens, root.invert().multiply(world(b.actor.id))),
  }
  return {
    take,
    update(next: Take, rig: BodyRig) {
      const d = withObject(edit, { ...raw, pose: next.pose })
      if (next.gear !== take.gear || next.seat !== take.seat) {
        const kit = syncGrip(rig, next)
        d.accessories = {
          ...d.accessories,
          [actor.id]: { gear: kit.gear, seat: kit.seat, local: nativeEquipment(kit, rig, actor.id) },
        }
      }
      if (next.lens !== take.lens)
        d.take = {
          ...edit.take,
          lens: lensIn(next.lens, world(b.actor.id).invert().multiply(world(actor.id))),
        }
      return d
    },
  }
}
