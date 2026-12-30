import { Matrix4, Vector3, Quaternion } from 'three'
import type { EvaluatedScene, SceneObject, SceneTransform } from '../api.ts'
import { editTransform, hasTracking } from './tracking.ts'
import { atFrame } from './relations.ts'
import {
  type Link,
  type Space,
  boneMatrix,
  wristTarget,
  reach,
  measure,
  space,
  setRig,
  report,
  follow,
} from './attachments.ts'
import type { Posable } from './pose.ts'
import { lockedIn } from '../objects/shadowBudget.ts'
import { localMatrix, worldOf } from '../state/world.ts'
import { builtinModel } from '../models/catalog.ts'
import { ikChains } from '../pose/ik.ts'
import { positionToView } from '../space.ts'

export type ContactSettings = {
  id: string
  frame: number
  center: 'primary' | 'support' | 'tip' | 'custom'
  point?: number[]
  offset?: boolean
}
export type LocalResult = { id: string; position: number[]; rotation: number[]; scale: number[] }
export function handSockets(link?: Link) {
  if (!link || link.mode === 'parent' || link.mode === 'free') return []
  return [...(link.driver ? [link.driver] : []), ...(link.targets ?? [])].filter(
    (p) => p.bone === 'rightHand' || p.bone === 'leftHand',
  )
}
export function tipOf(o: SceneObject) {
  const m = builtinModel(o.model?.builtin ?? '')?.manifest
  const tip = m?.anchors.find((a) => a.id === 'tip')
  if (tip) return tip.position
  const grip = m?.anchors.find((a) => a.id === 'grip')
  if (grip && m?.bounds) return [grip.position[0], m.bounds.max[1], grip.position[2]]
}
export function contactPoint(o: SceneObject, frame: number, pref?: ContactSettings) {
  const contacts = handSockets(atFrame(o.bone_links, frame))
  if (!contacts.length) return
  const mode = pref?.id === o.id && pref.frame === frame ? pref.center : 'primary'
  if (mode === 'support' && contacts[1]) return contacts[1].point
  if (mode === 'tip') return tipOf(o) ?? contacts[0].point
  if (mode === 'custom' && pref?.point) return pref.point
  return contacts[0].point
}
// The local point is in document model space. The pivot used by modal and
// axis transforms is world-space, in the editor's Z-up view basis.
export function contactPivot(objects: SceneObject[], id: string, frame: number, pref?: ContactSettings) {
  const o = objects.find((o) => o.id === id)
  const p = o && contactPoint(o, frame, pref)
  if (!p) return
  return new Vector3(
    ...positionToView(new Vector3().fromArray(p).applyMatrix4(worldOf(objects)(id)).toArray()),
  )
}

export function rigidParent(parent: Matrix4) {
  const a = new Vector3().setFromMatrixColumn(parent, 0),
    b = new Vector3().setFromMatrixColumn(parent, 1),
    c = new Vector3().setFromMatrixColumn(parent, 2)
  const l = Math.max(a.length(), b.length(), c.length())
  return (
    l > 0 &&
    parent.determinant() > 0 &&
    Math.max(Math.abs(a.length() - b.length()), Math.abs(a.length() - c.length())) < 1e-5 * l &&
    Math.max(Math.abs(a.dot(b)), Math.abs(a.dot(c)), Math.abs(b.dot(c))) < 1e-5 * l * l
  )
}
// Intersect the line traced by the support wrist with a sphere of arm
// reach. Slide only on a known shaft and never across the primary hand.
export function fitSupport(ctx: Space, o: SceneObject, k: Link, t: SceneTransform, keepPoint = false): Link {
  const [main, aux] = handSockets(k)
  if (
    !main ||
    !aux ||
    keepPoint ||
    main.point[1] === aux.point[1] ||
    (aux.grip_axis && aux.grip_axis !== 'y')
  )
    return k
  const anchors = builtinModel(o.model?.builtin ?? '')?.manifest.anchors
  const lo = anchors?.find((a) => a.id === 'grip_low')?.position[1],
    hi = anchors?.find((a) => a.id === 'grip_high')?.position[1]
  if (lo === undefined || hi === undefined) return k
  const [upper, lower] = ikChains[aux.bone]
  const at = (key: string) => new Vector3().setFromMatrixPosition(boneMatrix(ctx.rig, key))
  const root = at(upper),
    mid = at(lower)
  const span = root.distanceTo(mid) + mid.distanceTo(at(aux.bone)) - 0.00015
  const target = wristTarget(ctx, aux, t).wrist.sub(root)
  if (target.length() <= span + 0.0001) return k
  const axis = new Vector3().setFromMatrixColumn(
    ctx.actor.clone().invert().multiply(ctx.parent).multiply(localMatrix(t)),
    1,
  )
  const scale = axis.length()
  if (scale < 1e-6) return k
  const center = -axis.normalize().dot(target)
  const square = span * span - (target.lengthSq() - center * center)
  if (square < 0) return k
  const d = Math.sqrt(square)
  const earlier = aux.point[1] < main.point[1]
  const min = Math.max(
    lo + 0.026 / scale,
    earlier ? -Infinity : main.point[1] + 0.085 / scale,
    aux.point[1] + (center - d) / scale,
  )
  const max = Math.min(
    hi - 0.026 / scale,
    earlier ? main.point[1] - 0.085 / scale : Infinity,
    aux.point[1] + (center + d) / scale,
  )
  if (max < min) return k
  const point = [...aux.point]
  point[1] = Math.max(min, Math.min(point[1], max))
  return { ...k, targets: k.targets?.map((socket) => (socket === aux ? { ...aux, point } : socket)) }
}

export type Manipulation = { objects: Map<string, SceneObject>; warning?: string }
// Two exclusive drivers. A fixed object sets arm goals, a following object
// changes the driving arm and lets the existing relationship solve the prop.
// Only an explicit offset edit or a passive attachment recalibrates the link.
export function moveLinked(
  raw: EvaluatedScene,
  shown: EvaluatedScene,
  frame: number,
  results: LocalResult[],
  rigOf: (o: SceneObject) => Posable | undefined,
  settings?: ContactSettings,
): Manipulation {
  const locked = lockedIn(shown.objects)
  const changes = new Map<string, SceneObject>()
  const wanted = new Map(results.map(({ id, ...transform }) => [id, transform]))
  const objects = shown.objects.map((o) => (wanted.has(o.id) ? { ...o, transform: wanted.get(o.id)! } : o))
  const world = worldOf(objects)
  let warning: string | undefined
  for (const [id, transform] of wanted) {
    const base = raw.objects.find((o) => o.id === id)
    const o = shown.objects.find((o) => o.id === id)
    if (!o || !base || locked(id)) throw Error('物件已移除或锁定。')
    const k = atFrame(base.bone_links, frame)
    if (hasTracking(o) && (!k || k.mode === 'free')) {
      changes.set(id, editTransform(o, transform))
      continue
    }
    if (!k) {
      changes.set(id, { ...(changes.get(id) ?? base), transform })
      continue
    }
    const actor = objects.find((a) => a.id === k.actor_id)
    if (actor && locked(actor.id)) throw Error('持有人或父级已锁定。')
    if (!k.driver) {
      let key = k
      if (actor && k.mode === 'fixed' && k.targets?.length) {
        const rig = rigOf(actor)
        if (!rig) throw Error('绑定的骨架尚未就绪。')
        setRig(rig, actor.pose ?? {})
        key = fitSupport(
          space(rig, world(actor.id), world(o.parent_id)),
          o,
          k,
          transform,
          settings?.id === id && settings.center === 'support',
        )
      }
      changes.set(id, { ...base, transform, bone_links: [{ ...key, frame, placement: transform }] })
      continue
    }
    const rig = actor && rigOf(actor)
    if (!rig || !actor) throw Error('绑定的骨架尚未就绪。')
    const root = world(actor.id),
      parent = world(o.parent_id)
    if (!rigidParent(root) || !rigidParent(parent)) throw Error('绑定的父级存在剪切或非等比缩放。')
    const ctx = space(rig, root, parent)
    const driver = k.driver
    setRig(rig, actor.pose ?? {})
    if (
      k.mode === 'parent' ||
      !handSockets(k).length ||
      (settings?.id === id && settings.frame === frame && settings.offset)
    ) {
      const offset = measure(ctx, transform, driver.bone, driver.point)
      const link = { ...k, frame, driver: { ...driver, ...offset } }
      changes.set(id, {
        ...base,
        transform: { ...base.transform, scale: transform.scale },
        bone_links: [link],
      })
      continue
    }
    const pose = reach(ctx, actor.pose ?? {}, driver, transform)
    const user = changes.get(actor.id) ?? raw.objects.find((a) => a.id === actor.id)!
    const next = { ...user.pose }
    for (const key of [...ikChains[driver.bone], driver.bone]) {
      if (pose[key]) next[key] = pose[key]
      else delete next[key]
    }
    const missing = report(ctx, driver, transform).error
    if (missing > 0.003)
      warning = '超出臂展 ' + (missing * 100).toFixed(1) + ' cm，已停在可达处。请移近道具或调整站位。'
    changes.set(actor.id, { ...user, transform: wanted.get(actor.id) ?? user.transform, pose: next })
    // Do not write the evaluated transform into the raw animation tracks.
    const slid = fitSupport(
      ctx,
      o,
      k,
      follow(ctx, driver, transform),
      settings?.id === id && settings.center === 'support',
    )
    if (slid !== k || transform.scale.some((x, i) => Math.abs(x - o.transform.scale[i]) > 1e-6)) {
      changes.set(id, {
        ...base,
        transform: { ...base.transform, scale: transform.scale },
        ...(slid !== k ? { bone_links: [{ ...slid, frame }] } : {}),
      })
    }
  }
  return { objects: changes, warning }
}
export function around(t: SceneTransform, point: number[], delta: Matrix4): SceneTransform {
  const m = localMatrix(t)
  const p = new Vector3().fromArray(point).applyMatrix4(m)
  const next = new Matrix4()
    .makeTranslation(p.x, p.y, p.z)
    .multiply(delta)
    .multiply(new Matrix4().makeTranslation(-p.x, -p.y, -p.z))
    .multiply(m)
  const q = new Quaternion().setFromRotationMatrix(next.clone().extractRotation(next))
  return {
    ...t,
    position: new Vector3().setFromMatrixPosition(next).toArray(),
    rotation: q.normalize().toArray(),
  }
}
