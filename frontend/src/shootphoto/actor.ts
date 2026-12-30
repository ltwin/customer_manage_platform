import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { equipmentSlot, gearSource, propIDs, type Gear } from '../shootpose/props.ts'
import { sameValue } from '../creative-scene/state/apply.ts'
import { syncGrip } from '../shootbinding/grip.ts'
import { poseViewport } from '../shootbinding/version.ts'
import { gearAt } from '../shootcamera/session.ts'
import { nativeEquipment } from '../shootpose/layout.ts'
import { blankTake, type Take } from '../shootpose/frame.ts'
import { female, male, type BodyRig } from '../shootpose/body.ts'
import { lensIn, withObject } from './spatial.ts'
import type { Base, Draft } from './scene.ts'

// Preview, drag/drop and direct joint edits use the same actor-relative space.
// Read the raw pose, not the result of applying hand constraints to the mesh.
export function performer(b: Base, edit: Draft, snapshot: EvaluatedScene, actor: SceneObject) {
  const world = worldOf(snapshot.objects)
  const saved = edit.accessories?.[actor.id]
  const raw = snapshot.objects.find((o) => o.id === actor.id) ?? actor
  const root = world(actor.id)
  const shown = shownIn(snapshot.objects)
  const items = actor.id === b.actor.id ? edit.take.gear : saved?.gear
  const loose = new Map<string, Gear>()
  const staged = items?.map((g, i) => {
    const id = g[gearSource] ?? b.equipmentIDs?.get(equipmentSlot(actor.id, i + 1, propIDs[g.kind]))
    if (id && g.link?.mode === 'free') loose.set(id, g)
    return id && !g[gearSource] ? { ...g, [gearSource]: id } : g
  })
  const links = snapshot.objects.filter(
    (o) => shown(o.id) && (loose.has(o.id) || atFrame(o.bone_links, b.shot.frame)?.actor_id === actor.id),
  )
  const adjusted = links.some((o) => !!edit.placed?.[o.id])
  const readGear = () => gearAt(links, b.shot.frame, root.getMaxScaleOnAxis(), root, world, loose)
  const withoutOverrides = (next: Draft) => {
    const placed = { ...next.placed }
    for (const g of readGear()) if (g[gearSource]) delete placed[g[gearSource]]
    return { ...next, placed }
  }
  if (actor.id === b.actor.id) {
    const take = { ...edit.take, gear: adjusted ? readGear() : (staged ?? edit.take.gear) }
    return {
      take,
      update: (next: Take, rig: BodyRig) => {
        const calibrate = poseViewport && next.gear !== take.gear && next.gear.some((g) => !g.link)
        const value = { ...edit, take: calibrate ? syncGrip(rig, next) : next }
        return adjusted && next.gear !== take.gear ? withoutOverrides(value) : value
      },
    }
  }
  const take: Take = {
    ...blankTake(),
    body: actor.model?.builtin === male ? male : female,
    pose: raw.pose ?? {},
    gear: adjusted ? readGear() : (staged ?? readGear()),
    seat: saved?.seat,
    lens: lensIn(edit.take.lens, root.clone().invert().multiply(world(b.actor.id))),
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
      return adjusted && next.gear !== take.gear ? withoutOverrides(d) : d
    },
  }
}

// Edit what is on screen, but never bake a solver's unchanged joints back
// into animation channels. A released limb keeps its last visible pose.
export function authored(raw: Take, shown: Take, next: Take): Take {
  if (raw.pose === shown.pose || !Object.keys(next.pose).length) return next
  const nextTargets = new Set(next.gear.flatMap((g) => g.link?.targets?.map((t) => t.bone) ?? []))
  const freed = shown.gear.flatMap((g) => g.link?.targets ?? []).filter((t) => !nextTargets.has(t.bone))
  const pose = { ...next.pose }
  for (const [bone, value] of Object.entries(shown.pose)) {
    if (
      !sameValue(value, next.pose[bone]) ||
      freed.some((t) => bone.startsWith(t.bone.slice(0, -4)) && /(Hand|UpperArm|LowerArm)$/.test(bone))
    )
      continue
    if (raw.pose[bone]) pose[bone] = raw.pose[bone]
    else delete pose[bone]
  }
  return { ...next, pose }
}

export function applyChanges(b: Base, draft: Draft, objects: Map<string, SceneObject>) {
  let next = draft
  for (const o of objects.values()) {
    if (o.id === b.actor.id) next = { ...next, take: { ...next.take, pose: o.pose ?? {} } }
    else next = withObject(next, o)
  }
  return next
}
