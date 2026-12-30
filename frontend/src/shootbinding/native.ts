import { resolveTracking } from '../creative-scene/rig/tracking.ts'
import {
  boneMatrix,
  atFrame,
  measure,
  resolveLink,
  setRig,
  space,
  palmSocket,
  sideOf,
  gripPose,
  v3,
  quat,
  type Socket,
  type Link,
  type Report,
} from '../creative-scene/rig/attachments.ts'
import { placeLink } from '../creative-scene/rig/editScope.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { type BindingRuntime } from '../creative-scene/rig/attachmentRuntime.ts'
import { posableOf, type Posable } from '../creative-scene/rig/pose.ts'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { modelCache, type SceneModel } from '../creative-scene/models/cache.ts'
import { builtinModel } from '../creative-scene/models/catalog.ts'
import { modelKey } from '../creative-scene/models/key.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { subtree, updateObject, type WireOp } from '../creative-scene/state/apply.ts'

// Use private skeletons. Solving a shot, a historical preview or an export
// must never mutate the scene editor's live skeleton or GPU resources.
const skeletons = new Map<string, Posable>()
export function prepareRig(key: string, model: SceneModel) {
  const template = modelCache.peek(key)?.skeleton?.template
  if (template && model.manifest?.skeleton && !skeletons.has(key))
    skeletons.set(key, posableOf(template, model.rig, model.manifest.skeleton))
}
export function actorRig(actor: SceneObject) {
  const key = modelKey(actor.model)
  return key ? skeletons.get(key) : undefined
}
export function registerRig(key: string, p: Posable) {
  skeletons.set(key, p)
}
export function context(objects: SceneObject[], actor: SceneObject, prop: SceneObject) {
  const rig = actorRig(actor)
  if (!rig) throw Error('正在读取骨架，请稍后再试')
  const world = worldOf(objects)
  setRig(rig, actor.pose ?? {})
  return space(rig, world(actor.id), world(prop.parent_id))
}
// These measurements belong to the solved frame, not the source asset.
// Keep the result weakly associated with the displayed snapshot so a panel
// and its overlay share world-space values (including scaled parent groups).
type LinkResult = { contacts: Report[]; error?: string }
const reports = new WeakMap<EvaluatedScene, ReadonlyMap<string, LinkResult>>()
export const contactsOf = (scene: EvaluatedScene, id: string) => reports.get(scene)?.get(id)?.contacts

export function evaluateLinks(scene: EvaluatedScene, frame: number) {
  const map = new Map(scene.objects.map((o) => [o.id, o]))
  const stats = new Map<string, LinkResult>()
  const pending = new Set<string>(),
    done = new Set<string>()
  const process = (o: SceneObject) => {
    if (done.has(o.id) || pending.has(o.id)) return
    pending.add(o.id)
    const key = atFrame(o.bone_links, frame)
    if (o.parent_id && map.has(o.parent_id)) process(map.get(o.parent_id)!)
    if (key) {
      const actor = map.get(key.actor_id ?? '')
      if (key.mode === 'free') {
        if (key.placement) map.set(o.id, { ...o, transform: key.placement })
      } else if (actor) {
        try {
          const s = context([...map.values()], actor, o)
          const result = resolveLink(s, actor.pose ?? {}, key, o.transform)
          map.set(o.id, { ...o, transform: result.transform })
          if (result.pose !== actor.pose) map.set(actor.id, { ...actor, pose: result.pose })
          stats.set(o.id, { contacts: result.contacts })
        } catch (e) {
          stats.set(o.id, { contacts: [], error: (e as Error).message })
        }
      } else stats.set(o.id, { contacts: [], error: '骨架已移除，请重新指定绑定' })
    }
    done.add(o.id)
    pending.delete(o.id)
  }
  // Contact solutions move arm bones. Resolve them before passively
  // attached sleeves, bracers, rings, etc. independent of outliner order.
  for (const o of scene.objects) if (atFrame(o.bone_links, frame)?.targets?.length) process(o)
  for (const o of scene.objects) if (o.bone_links?.length) process(o)
  const displayed = resolveTracking({ ...scene, objects: [...map.values()] }, (actor, bone) => {
    const rig = actorRig(actor)
    if (!rig) throw Error('正在准备目标骨架')
    setRig(rig, actor.pose ?? {})
    return v3([0, 0, 0]).setFromMatrixPosition(boneMatrix(rig, bone))
  })
  reports.set(displayed, stats)
  return { scene: displayed, stats }
}

function reanchor(link: Link, old: SceneObject, next: SceneObject) {
  const get = (o: SceneObject) =>
    builtinModel(o.model?.builtin ?? '')?.manifest.anchors.find((a) => a.id === 'grip')?.position
  const before = get(old),
    after = get(next)
  if (link.mode === 'parent' || !before || !after) return link
  const remap = (s: Socket) => ({ ...s, point: s.point.map((x, i) => x + after[i] - before[i]) })
  let placement = link.placement
  if (placement) {
    const shift = v3(before)
      .sub(v3(after))
      .multiply(v3(placement.scale))
      .applyQuaternion(quat(placement.rotation))
    placement = { ...placement, position: v3(placement.position).add(shift).toArray() }
  }
  return { ...link, placement, driver: link.driver && remap(link.driver), targets: link.targets?.map(remap) }
}

// Map a calibrated grip to the other character's hand space. Preserve
// the artist's offset and blade roll relative to the original closed fist.
function remapHands(from: Posable, to: Posable) {
  const pairs = new Map<string, [Socket, Socket]>()
  return (slot: Socket) => {
    if (!['leftHand', 'rightHand'].includes(slot.bone)) return slot
    const side = sideOf(slot.bone)
    let pair = pairs.get(side)
    if (!pair) {
      try {
        const closed = gripPose({}, side)
        setRig(from, closed)
        setRig(to, closed)
        pair = [palmSocket(from, side), palmSocket(to, side)]
        pairs.set(side, pair)
      } catch {
        return slot
      } // The native editor can still use a wrist-only rig.
    }
    const [a, b] = pair
    const delta = quat(b.rotation).multiply(quat(a.rotation).invert())
    const position = v3(slot.position).sub(v3(a.position)).applyQuaternion(delta).add(v3(b.position))
    return {
      ...slot,
      position: position.toArray(),
      rotation: delta.multiply(quat(slot.rotation)).normalize().toArray(),
    }
  }
}

// Edits to a held prop adjust the offset in bone space. Releasing a prop
// stores where it was, even if the old pose changes in a later shot.
export const routeLinks: NonNullable<BindingRuntime['edit']> = (raw, shown, frame, ops, scope = 'shot') => {
  const byID = new Map(shown.objects.map((o) => [o.id, o]))
  return ops.flatMap<WireOp>((op) => {
    if (op.op === 'remove_objects') {
      const gone = subtree(raw.objects, op.object_ids)
      // Hold a distinct transform per shot/relationship, in the surviving
      // parent's space. Never bake the playhead pose into every frame.
      const snapshots = new Map<number, ReturnType<typeof evaluateLinks>>()
      const detach = (o: SceneObject) => {
        const keys = o.bone_links!
        const frames = new Set([
          ...keys.map((k) => k.frame),
          ...raw.timeline.markers.map((m) => m.frame),
          frame,
        ])
        const released: Link[] = []
        for (const at of [...frames].sort((a, b) => a - b)) {
          const step = atFrame(keys, at)
          if (!step) continue
          if (!gone.has(step.actor_id ?? '')) {
            if (step.frame === at) released.push(step)
            continue
          }
          let sample = snapshots.get(at)
          if (!sample) {
            sample = evaluateLinks(evaluateChannelsAt(raw, at), at)
            snapshots.set(at, sample)
          }
          const error = sample.stats.get(o.id)?.error
          if (error) throw Error(error)
          const placement = sample.scene.objects.find((x) => x.id === o.id)!.transform
          released.push({ frame: at, mode: 'free', placement })
        }
        return { object_id: o.id, bone_links: released }
      }
      const updates = raw.objects
        .filter((o) => !gone.has(o.id) && o.bone_links?.some((k) => gone.has(k.actor_id ?? '')))
        .map(detach)
      return updates.length ? [{ op: 'update_objects' as const, updates }, op] : [op]
    }
    if (op.op === 'set_instance_model') {
      const old = byID.get(op.object_id)
      if (old?.bone_links?.length) {
        const next = { ...old, model: op.model }
        const bone_links = old.bone_links.map((k) => reanchor(k, old, next))
        return [op, { op: 'update_objects' as const, updates: [{ object_id: old.id, bone_links }] }]
      }
      if (old) {
        const before = actorRig(old),
          after = actorRig({ ...old, model: op.model })
        if (before && after && before !== after) {
          const remap = remapHands(before, after)
          const updates = raw.objects
            .filter((o) => o.bone_links?.some((k) => k.actor_id === old.id))
            .map((o) => ({
              object_id: o.id,
              bone_links: o.bone_links!.map((k) =>
                k.actor_id === old.id && k.mode !== 'parent'
                  ? { ...k, driver: k.driver && remap(k.driver), targets: k.targets?.map(remap) }
                  : k,
              ),
            }))
          if (updates.length) return [op, { op: 'update_objects' as const, updates }]
        }
      }
    }
    if (op.op !== 'update_objects') return [op]
    if (!op.updates.some((u) => u.transform && !u.bone_links && byID.get(u.object_id)?.bone_links?.length))
      return [op]
    // A single drag may include both the performer and the tool. Calibrate
    // in the moved actor and parent frames so their translation counts once.
    const changed = new Map(op.updates.map((u) => [u.object_id, u]))
    const placed = shown.objects.map((o) => {
      const u = changed.get(o.id)
      return u ? updateObject(o, { object_id: o.id, transform: u.transform, pose: u.pose }) : o
    })
    return [
      {
        ...op,
        updates: op.updates.map((u) => {
          if (!u.transform || u.bone_links) return u
          const obj = byID.get(u.object_id),
            k = atFrame(obj?.bone_links, frame)
          if (!obj || !k) return u
          const actor = placed.find((o) => o.id === k.actor_id)
          if (k.driver && actor && actorRig(actor)) {
            const s = context(placed, actor, obj)
            const driver = measure(s, u.transform, k.driver.bone, k.driver.point)
            if (k.driver.grip_axis) driver.grip_axis = k.driver.grip_axis
            const { transform, ...rest } = u
            // The relationship owns translation and rotation. A scale edit
            // alone belongs to the object's native animation channels.
            const changedScale = transform.scale.some((v, i) => Math.abs(v - obj.transform.scale[i]) > 1e-6)
            const underlying = changedScale
              ? evaluateChannelsAt(raw, frame).objects.find((o) => o.id === obj.id)?.transform
              : undefined
            return {
              ...rest,
              ...(underlying ? { transform: { ...underlying, scale: transform.scale } } : {}),
              bone_links: placeLink(raw, obj, { ...k, frame, driver }, scope),
            }
          }
          if (k.driver) throw Error('骨架尚未就绪，无法调整跟随偏移')
          if (!k.placement) return u
          const { transform, ...rest } = u
          return { ...rest, bone_links: placeLink(raw, obj, { ...k, frame, placement: transform }, scope) }
        }),
      },
    ]
  })
}

export async function prepareActors(models: Record<string, SceneModel>) {
  const needed = Object.entries(models).filter(
    ([key, m]) => m.usable && m.manifest?.skeleton && !skeletons.has(key),
  )
  await Promise.all(
    needed.map(async ([key, model]) => {
      try {
        await modelCache.load(key, model.faces)
        prepareRig(key, model)
      } catch {
        /* native viewport shows its own missing-model notice */
      }
    }),
  )
  return needed.some(([key]) => skeletons.has(key))
}
