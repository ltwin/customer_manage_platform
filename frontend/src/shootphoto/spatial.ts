import { kitFor, studioLamp, type Kit } from '../creative-scene/fixtures/catalog.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { authoredObject, editTransform, hasTracking, trackingOf } from '../creative-scene/rig/tracking.ts'
import { constraintStudio, fixtureStudio, poseViewport } from '../shootbinding/version.ts'
import { localMatrix, localUnder } from '../creative-scene/state/world.ts'
import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three'
import type { SceneObject } from '../creative-scene/api.ts'
import { newModelInstance } from '../creative-scene/editing.ts'
import { builtinModel } from '../creative-scene/models/catalog.ts'
import { newObjectID } from '../creative-scene/ids.ts'
import { camera, type Lens } from '../shootpose/frame.ts'
import { angles, rad, v, xyz, male, female } from '../shootpose/body.ts'
import type { Base, Draft } from './scene.ts'

export type Aim = 'head' | 'chest' | 'hips'
export type EditScene = { b: Base; edit: Draft; set: (value: Draft, key?: string | symbol) => void }
export const position = (m: Matrix4) => new Vector3().setFromMatrixPosition(m)
export const facing = (m: Matrix4) => new Vector3(0, 0, -1).transformDirection(m)
export const toAngle = (r: number) => MathUtils.radToDeg(r)
export const eachLamp = (b: Base, d: Draft) =>
  [...b.base.lamps, ...d.lamps].map((o) => d.lighting[o.id] ?? o).filter((o) => o.visible)
export const protectedObject = (o: SceneObject) => !!(o.locked || o.parent_id || o.bone_links?.length)

// Root space is shared by the orbit controls and the transferable camera.
// A photographer moving a person normally wants a stationary camera.
export function blocking(original: Matrix4, d: Pick<Draft, 'offset' | 'turn'>) {
  const base = position(original)
  return new Matrix4()
    .makeRotationY(rad(d.turn ?? 0))
    .multiply(new Matrix4().makeTranslation(-base.x, -base.y, -base.z))
    .premultiply(new Matrix4().makeTranslation(...xyz(base.add(v(d.offset ?? [0, 0, 0])))))
}
export function subject(b: Base, d: Draft) {
  if (d.placement) return b.base.view.world(b.actor.parent_id).multiply(localMatrix(d.placement))
  const m = b.base.view.world(b.actor.id)
  return blocking(m, d).multiply(m)
}
export function lensIn(lens: Lens, transform: Matrix4): Lens {
  const target = v(lens.target).applyMatrix4(transform)
  const world = transform.clone().multiply(camera(lens).matrixWorld)
  const q = new Quaternion(),
    eye = new Vector3(),
    scale = new Vector3()
  world.decompose(eye, q, scale)
  const e = new Euler().setFromQuaternion(q.normalize(), 'YXZ')
  return {
    ...lens,
    yaw: toAngle(e.y),
    elevation: -toAngle(e.x),
    roll: toAngle(e.z),
    distance: eye.distanceTo(target),
    target: xyz(target),
  }
}
export function moveActor(b: Base, d: Draft, patch: Pick<Draft, 'turn' | 'offset'>, follow: boolean) {
  const next = { ...d, ...patch }
  if (d.placement) {
    const base = b.base.view.world(b.actor.id)
    const now = subject(b, d)
    const turn = rad((patch.turn ?? d.turn ?? 0) - (d.turn ?? 0))
    const pos = patch.offset ? position(base).add(v(patch.offset)) : position(now)
    const matrix = new Matrix4().makeRotationY(turn).multiply(now).setPosition(pos)
    const local = localUnder(b.base.view.world(b.actor.parent_id), matrix)
    if (!local) throw Error('无法换算站位')
    next.placement = local
  }
  if (!follow) {
    const local = subject(b, next).invert().multiply(subject(b, d))
    next.take = { ...d.take, lens: lensIn(d.take.lens, local) }
  }
  return next
}
export function moveCamera(d: Draft, root: Matrix4, eye: Vector3, fixAim = true) {
  const lens = d.take.lens
  const local = eye.clone().applyMatrix4(root.clone().invert())
  if (!fixAim) {
    const shift = local.sub(camera(lens).position)
    return { ...d, take: { ...d.take, lens: { ...lens, target: xyz(v(lens.target).add(shift)) } } }
  }
  const delta = local.sub(v(lens.target))
  if (delta.length() < 0.08) return d
  return {
    ...d,
    take: {
      ...d.take,
      lens: {
        ...lens,
        yaw: toAngle(Math.atan2(delta.x, delta.z)),
        elevation: toAngle(Math.atan2(delta.y, Math.hypot(delta.x, delta.z))),
        distance: delta.length(),
      },
    },
  }
}
export function targetOf(b: Base, d: Draft, key: Aim) {
  if (!b.base.actor) {
    const first = Object.values(d.placed ?? {}).find(
      (o) => o.visible && (o.model?.builtin === female || o.model?.builtin === male),
    )
    if (!first) return new Vector3(0, 1.2, 0)
    const rig = b.rigs.get(first.model?.builtin === male ? male : female)!
    rig.set(first.pose ?? {})
    return rig.point(key).applyMatrix4(localMatrix(first.transform))
  }
  b.rig.set(d.take.pose)
  return b.rig.point(key).applyMatrix4(subject(b, d))
}
export function aimed(o: SceneObject, target: Vector3, parent?: Matrix4) {
  if (o.light?.type === 'point' || o.locked || o.bone_links?.length || (o.parent_id && !parent)) return o
  const localTarget = parent ? target.clone().applyMatrix4(parent.clone().invert()) : target
  const delta = v(o.transform.position).sub(localTarget)
  if (delta.lengthSq() < 0.000001) return o
  const rotation = angles([
    toAngle(Math.atan2(delta.x, delta.z)),
    -toAngle(Math.atan2(delta.y, Math.hypot(delta.x, delta.z))),
    0,
  ]).toArray()
  return { ...o, transform: { ...o.transform, rotation } }
}
export function withObject(d: Draft, o: SceneObject): Draft {
  if (o.light) return { ...d, lighting: { ...d.lighting, [o.id]: o } }
  return { ...d, placed: { ...d.placed, [o.id]: o } }
}
export function relocate(b: Base, d: Draft, o: SceneObject, at: Vector3, follow = false) {
  if (o.id === b.actor.id)
    return moveActor(b, d, { offset: xyz(at.clone().sub(position(b.base.view.world(o.id)))) }, follow)
  if (o.id === b.shot.camera_object_id) {
    const follow = trackingOf(o)?.follow
    const world = b.base.view.world(o.parent_id)
    const raw = follow ? at.clone().applyMatrix4(world.clone().invert()).applyMatrix4(follow.clone().invert()).applyMatrix4(world) : at
    // Dragging the camera in the plan is a translation, just like G.
    // In V40 only an explicit tracking relation should change its rotation.
    return moveCamera(d, subject(b, d), raw, !constraintStudio && !o.tracking?.mode)
  }
  const parent = (o.light || poseViewport) && o.parent_id ? b.base.view.world(o.parent_id) : undefined
  const link = atFrame(o.bone_links, b.shot.frame)
  if (
    o.locked ||
    (link && (!poseViewport || (link.mode !== 'fixed' && link.mode !== 'free'))) ||
    (o.parent_id && !parent)
  )
    return d
  const local = parent ? at.clone().applyMatrix4(parent.clone().invert()) : at
  const result = { ...o, transform: { ...o.transform, position: xyz(local) } }
  if (link)
    return withObject(d, {
      ...result,
      bone_links: [{ ...link, frame: b.shot.frame, placement: result.transform }],
    })
  if(hasTracking(o))return withObject(d,editTransform(o,result.transform))
  if(constraintStudio && o.light) return withObject(d,result)
  const aim = d.tracking?.[o.id]
  return withObject(
    d,
    o.light && aim !== 'free' ? aimed(result, targetOf(b, d, aim ?? 'head'), parent) : result,
  )
}
export function placeModel(d: Draft, id: string, at: Vector3) {
  const item = builtinModel(id)
  if (!item) throw Error('没有找到这个模型')
  return newModelInstance(
    { builtin: id },
    item.label,
    { position: xyz(at), rotation: [0, 0, 0, 1] },
    Object.values(d.placed ?? {}),
    item.materials,
  )
}
export const fixtures = {
  soft: ['八角柔光箱', '90 cm'],
  strip: ['条形柔光箱', '30 × 120'],
  box: ['矩形柔光箱', '60 × 90'],
  spot: ['聚光灯', '40°'],
  point: ['裸灯', '全向'],
  pair: ['冷暖双灯', '双色预设'],
} as const
export type Fixture = keyof typeof fixtures
export function makeLight(b: Base, d: Draft, kind: Exclude<Fixture, 'pair'>, drop?: Vector3) {
  const strip = kind === 'strip'
  const source = subject(b, d)
  const at = new Vector3(strip ? 1.4 : -1.35, strip ? 1.95 : 2.15, strip ? -1.3 : 1.25).applyMatrix4(source)
  if (drop) {
    at.x = drop.x
    at.z = drop.z
  }
  return fixtureAt(kind, at, targetOf(b, d, 'head'))
}
// The same dimensions, emitter shape, power and aiming convention are used
// when the agent places equipment via the local studio solver.
export function fixtureAt(kind: Exclude<Fixture, 'pair'>, at: Vector3, target: Vector3) {
  const strip = kind === 'strip'
  const item: SceneObject = {
    kind: 'light',
    id: newObjectID(),
    name: fixtures[kind][0],
    parent_id: null,
    visible: true,
    locked: false,
    order: 0,
    transform: { position: xyz(at), rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    light: {
      ...(kind === 'spot'
        ? { type: 'spot', angle: rad(20), penumbra: 0.42 }
        : kind === 'point'
          ? { type: 'point' }
          : {
              type: 'area',
              ...(fixtureStudio ? { fixture: kitFor(kind === 'soft' ? 'octa' : kind) } : {}),
              shape: kind === 'soft' ? 'ellipse' : 'rectangle',
              width: strip ? 0.3 : kind === 'box' ? 0.6 : 0.9,
              height: strip ? 1.2 : 0.9,
            }),
      color: '#fff4e8',
      intensity: strip ? 54 : kind === 'spot' ? 12 : kind === 'point' ? 5 : 42,
      cast_shadow: true,
    },
  }
  return aimed(item, target)
}
export function addFixture(b: Base, edit: Draft, kind: Fixture, drop?: Vector3, kit?: Kit) {
  const pair = kind === 'pair'
  const all = eachLamp(b, edit)
  const first = makeLight(b, edit, pair ? 'soft' : kind, drop)
  if (kit && !pair) {
    first.name = '摄影灯 ' + (all.length + 1)
    first.light = studioLamp(kit)
  }
  const items = [first]
  const lighting = { ...edit.lighting },
    recall = { ...edit.recall },
    tracking = { ...edit.tracking }
  if (pair) {
    const rim = makeLight(b, edit, 'strip')
    first.light!.color = '#72bbff'
    rim.light!.color = '#ff663c'
    items.push(rim)
    for (const o of all)
      if (!protectedObject(o) && o.light?.intensity) {
        recall[o.id] = o.light.intensity
        lighting[o.id] = { ...o, light: { ...o.light, intensity: 0 } }
      }
  } else if (!drop) {
    const base = position(subject(b, edit)),
      step = rad(32)
    const point = v(first.transform.position).sub(base)
    for (
      let i = 0;
      i < 10 && all.some((o) => v(o.transform.position).distanceTo(point.clone().add(base)) < 0.3);
      i++
    )
      point.applyAxisAngle(new Vector3(0, 1, 0), step)
    first.transform.position = xyz(point.add(base))
  }
  for (const o of items) if (o.light?.type !== 'point') {
    if (constraintStudio && (b.base.actor||b.added))
      o.tracking={mode:'upright',target:{object_id:b.actor.id,bone:'head'}}
    else if(!constraintStudio)tracking[o.id]='head'
  }
  return {
    id: first.id,
    draft: {
      ...edit,
      lighting,
      tracking,
      recall,
      lamps: [...edit.lamps, ...items],
    } as Draft,
  }
}
export const setPower = (d: Draft, o: SceneObject, n: number) => {
  const result = withObject(d, { ...authoredObject(o), light: { ...o.light!, intensity: n } })
  const previous = o.light?.intensity
  return !n && previous ? { ...result, recall: { ...d.recall, [o.id]: previous } } : result
}
export function turnObject(o: SceneObject, deg: number) {
  const t = o.transform
  return {
    ...o,
    transform: {
      ...t,
      rotation: new Quaternion()
        .setFromAxisAngle(new Vector3(0, 1, 0), rad(deg))
        .multiply(new Quaternion().fromArray(t.rotation))
        .toArray(),
    },
  }
}
