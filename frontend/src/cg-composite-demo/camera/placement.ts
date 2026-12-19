import { Vector3 } from 'three'
import type { EvaluatedScene, ObjectUpdate } from '../../creative-scene/api.ts'
import { sceneBounds } from '../../creative-scene/host/framing.ts'
import type { SceneModel } from '../../creative-scene/models/cache.ts'
import { localUnder, worldOf } from '../../creative-scene/state/world.ts'
import { lockedIn } from '../../creative-scene/objects/shadowBudget.ts'
import { groundAt, project, toCamera, type Lens, type Pt, type Size } from './match.ts'

export function footOf(scene: EvaluatedScene, models: Record<string, SceneModel>, id: string) {
  const members = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const o of scene.objects)
      if (o.parent_id && members.has(o.parent_id) && !members.has(o.id)) {
        members.add(o.id)
        grew = true
      }
  }
  const allowed = scene.objects.filter((o) => members.has(o.id))
  if (!allowed.some((o) => o.visible && (o.kind === 'primitive' || o.kind === 'model_instance'))) return null
  // Preserve the parent chain while excluding unrelated geometry.
  const parents = new Set<string>()
  for (
    let o = scene.objects.find((o) => o.id === id);
    o?.parent_id && !parents.has(o.parent_id);
    o = scene.objects.find((a) => a.id === o?.parent_id)
  )
    parents.add(o.parent_id)
  const box = sceneBounds(
    { ...scene, objects: scene.objects.filter((o) => members.has(o.id) || parents.has(o.id)) },
    models,
  )
  const mid = box.getCenter(new Vector3())
  return new Vector3(mid.x, box.min.z, -mid.y)
}
export function draftScene(
  scene: EvaluatedScene,
  id: string,
  lens: Lens,
  s: Size,
  prop?: { id: string; place: Pt; foot: Vector3 },
) {
  const o = scene.objects.find((o) => o.id === id)
  if (!o?.camera || o.parent_id || o.locked) return { error: '请使用未锁定的独立照片机位' }
  const camera = toCamera(lens, s, o)
  if (!camera) return { error: '地面原点应位于地平线下方，请移动橙色点或调整俯仰。' }
  const updates: ObjectUpdate[] = [camera]
  let error = ''
  if (prop) {
    const target = scene.objects.find((o) => o.id === prop.id)
    const next = groundAt(lens, s, prop.place)
    if (!target || lockedIn(scene.objects)(prop.id)) error = '物件不可移动，请先解锁'
    else if (!next || !project(lens, s, next)) error = '请将物件放在地平线以下'
    else {
      const world = worldOf(scene.objects)
      const matrix = world(prop.id)
      const delta = next.sub(prop.foot)
      const transform = localUnder(
        world(target.parent_id ?? null),
        matrix.setPosition(new Vector3().setFromMatrixPosition(matrix).add(delta)),
      )
      if (transform) updates.push({ object_id: prop.id, transform })
      else error = '无法在当前父级下移动物件'
    }
  }
  const objects = scene.objects.map((obj) => {
    const change = updates.find((u) => u.object_id === obj.id)
    if (!change) return obj
    return {
      ...obj,
      transform: change.transform ?? obj.transform,
      ...(change.camera && { camera: camera.camera }),
    }
  })
  return { updates, scene: { ...scene, objects }, error }
}
