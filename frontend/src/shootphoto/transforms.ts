import type { SceneTransform } from '../creative-scene/api.ts'
import { contactPivot, rigidParent, moveLinked } from '../creative-scene/rig/contactTransform.ts'
import { editTransform, hasTracking } from '../creative-scene/rig/tracking.ts'
import { rawStage } from '../creative-scene/rig/attachmentRuntime.ts'
import { actorRig } from '../shootbinding/native.ts'
import { applyChanges } from './actor.ts'
export { rigidParent } from '../creative-scene/rig/contactTransform.ts'
import { Matrix4, Raycaster, Vector2, Vector3, type Camera } from 'three'
import { topmost } from '../creative-scene/input/selection.ts'
import { docToView, transformToDoc } from '../creative-scene/space.ts'
import { type Target, type View, type LocalTransform, type Mode } from '../creative-scene/transform/modal.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { relativeLens } from '../shootpose/frame.ts'
import { actorType } from './scene.ts'
import { canMove, type Station } from './session.ts'
import { lensIn, withObject } from './spatial.ts'

const basis = new Matrix4().makeRotationFromQuaternion(docToView)
const inverse = basis.clone().invert()
const inView = (m: Matrix4) => basis.clone().multiply(m).multiply(inverse)
export function transformView(camera: Camera, width: number, height: number): View {
  return {
    ray: (p) => {
      const ray = new Raycaster()
      ray.setFromCamera(new Vector2((2 * p.x) / width - 1, 1 - (2 * p.y) / height), camera)
      return ray.ray.applyMatrix4(basis)
    },
    toScreen: (v) => {
      const p = v.clone().applyMatrix4(inverse).project(camera)
      return new Vector2(((1 + p.x) * width) / 2, ((1 - p.y) * height) / 2)
    },
    toViewer: () => new Vector3(0, 0, 1).applyQuaternion(camera.quaternion).applyQuaternion(docToView),
  }
}
export function transformTargets(s: Station, ids: readonly string[]): Target[] {
  const result: Target[] = []
  for (const id of topmost(ids, s.scene.objects)) {
    const o = s.scene.objects.find((o) => o.id === id)
    if (!o || !canMove(s, o)) continue
    result.push({
      id,
      pivot: contactPivot(s.scene.objects, id, s.b.shot.frame, s.contact),
      world: inView(s.world(id)),
      parentWorld: inView(s.world(o.parent_id)),
    })
  }
  return result
}
// All targets are calculated from the press snapshot. Never transform a selected
// child a second time or overwrite the posed actor with the solved mesh.
export function transformDraft(
  s: Station,
  results: LocalTransform[],
  mode: Mode,
  notice?: (message: string) => void,
) {
  const { b, scene } = s
  let d = s.edit
  const targets = new Map<string, SceneTransform>(results.map((r) => [r.id, transformToDoc(r)]))
  for (const [id, transform] of targets) {
    const o = scene.objects.find((o) => o.id === id)
    if (!o || !canMove(s, o)) throw Error('物件已锁定或移除')
    if (mode === 'rotate' && !rigidParent(s.world(o.parent_id)))
      throw Error('父级含非等比缩放，旋转会产生剪切。请先统一父级缩放。')
    if (actorType(o) && Math.max(...transform.scale) - Math.min(...transform.scale) > 1e-5)
      throw Error('人物请使用等比缩放，保持肢体比例。')
    if (o.camera && mode === 'scale') throw Error('请用焦距调整取景大小。')
    const authored = hasTracking(o) ? editTransform(o, transform) : undefined
    if (authored) {
      targets.set(id, authored.transform)
      if (id === b.shot.camera_object_id) {
        d = {...d,cameraTrack:authored.tracking}
        continue
      }
      if (id !== b.actor.id) {
        d = withObject(d, authored)
        continue
      }
    }
    if (id === b.actor.id) {
      d = { ...d, placement: transform, offset: undefined, turn: undefined }
      continue
    }
    if (id === b.shot.camera_object_id) continue
    const link = atFrame(o.bone_links, b.shot.frame)
    if (link) continue
    const next = { ...o, transform }
    d = withObject(d, next)
    if (o.light) d.tracking = { ...d.tracking, [id]: 'free' }
  }
  const held = [...targets].filter(([id]) =>
    atFrame(scene.objects.find((o) => o.id === id)?.bone_links, b.shot.frame),
  )
  if (held.length) {
    const change = moveLinked(
      rawStage(scene)?.scene ?? scene,
      scene,
      b.shot.frame,
      [...targets].map(([id, t]) => ({ id, ...t })),
      actorRig,
      s.contact,
    )
    for (const [id] of targets)
      if (!held.some(([key]) => key === id) && !actorType(change.objects.get(id)!)) change.objects.delete(id)
    d = applyChanges(b, d, change.objects)
    if (change.warning) notice?.(change.warning)
  }
  const objects = (rawStage(scene)?.scene ?? scene).objects.map((o) => (targets.has(o.id) ? { ...o, transform: targets.get(o.id)! } : o))
  const world = worldOf(objects)
  const actor = objects.find((o) => o.id === b.actor.id)
  const camera = objects.find((o) => o.id === b.shot.camera_object_id)
  const actorMoved = !!actor && !world(actor.id).equals(s.world(actor.id))
  if (camera && !world(camera.id).equals(worldOf((rawStage(scene)?.scene ?? scene).objects)(camera.id))) {
    const lens = relativeLens(objects, camera, actor)
    if (!lens) throw Error('无法换算当前机位，请检查父级缩放。')
    d = { ...d, take: { ...d.take, lens } }
  } else if (actorMoved && !s.follow) {
    const root = world(b.actor.id)
    if (!rigidParent(root)) throw Error('人物的父级需要等比缩放。')
    d = { ...d, take: { ...d.take, lens: lensIn(d.take.lens, root.invert().multiply(s.world(b.actor.id))) } }
  }
  return d
}
