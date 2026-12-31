import type { EvaluatedScene, ObjectUpdate, Scene, SceneObject, SceneOperation } from '../api.ts'
import { sameValue } from '../state/apply.ts'
import { baseFields } from '../timeline/keys.ts'
import { atFrame } from '../rig/relations.ts'
import { placeLink } from '../rig/editScope.ts'
import type { ViewCamera } from './address.ts'

// Compare two authored poses, never a solved viewport against the source.
// In particular the body rig normalises rotations on load. Those round trips
// must not turn into edits when all that moved was a light.
export function photoEdits(
  scene: Scene,
  before: EvaluatedScene,
  next: EvaluatedScene,
  frame: number,
  virtual?: string,
): SceneOperation[] {
  const previous = new Map(before.objects.map((o) => [o.id, o]))
  const stored = new Map(scene.objects.map((o) => [o.id, o]))
  const add: SceneObject[] = []
  const updates: ObjectUpdate[] = []
  let order = scene.objects.reduce((n, o) => Math.max(n, o.order + 1), 0)
  for (const o of next.objects) {
    const base = previous.get(o.id)
    const raw = stored.get(o.id)
    if (!raw) {
      if (o.id === virtual && base && !Object.keys(baseFields(base, o)).length) continue
      add.push({ ...o, order: order++ })
      continue
    }
    if (!base || base === o) continue
    const fields = baseFields(base, o)
    if (fields.transform && sameValue(base.transform, o.transform)) delete fields.transform
    const prev = atFrame(base.bone_links, frame),
      link = atFrame(o.bone_links, frame)
    if (!sameValue(link, prev))
      fields.bone_links = placeLink(scene, raw, { ...(link ?? { mode: 'free' }), frame }, 'scene')
    if (!sameValue(base.material_slots, o.material_slots)) fields.material_slots = o.material_slots ?? {}
    if (Object.keys(fields).length) updates.push({ object_id: o.id, ...fields })
  }
  const ops: SceneOperation[] = []
  if (add.length) ops.push({ op: 'add_objects', objects: add })
  if (updates.length) ops.push({ op: 'update_objects', updates })
  if (!sameValue(before.environment, next.environment))
    ops.push({ op: 'set_environment', environment: next.environment })
  if (!sameValue(before.render, next.render)) ops.push({ op: 'set_render', render: next.render })
  return ops
}

// Sensor size follows the camera contract. Fit the nearest representable
// aspect and keep the observed vertical field of view including zoom.
export function fromViewport(
  pose: Pick<SceneObject['transform'], 'position' | 'rotation'>,
  view: { viewWidth: number; viewHeight: number; zoom: number; ortho: boolean; fov?: number },
): ViewCamera {
  if (view.ortho || !view.fov) throw Error('正交视图没有透视焦距，请切到透视视图或选择摄像机')
  if (!(view.viewWidth > 0 && view.viewHeight > 0 && Number.isFinite(view.viewWidth + view.viewHeight)))
    throw Error('请等待视口就绪')
  const ratio = view.viewWidth / view.viewHeight
  let width = 1,
    height = 1
  for (let h = 1; h <= 32; h++) {
    const w = Math.max(1, Math.min(32, Math.round(h * ratio)))
    if (Math.abs(w / h - ratio) < Math.abs(width / height - ratio)) {
      width = w
      height = h
    }
  }
  const focal = (18 * view.zoom) / Math.tan((view.fov * Math.PI) / 360) / Math.max(1, width / height)
  if (!Number.isFinite(focal) || focal < 8 || focal > 800)
    throw Error('当前视角超出相机焦距范围，请调整缩放后拍摄')
  return {
    transform: { ...pose, scale: [1, 1, 1] },
    camera: { aspect: width === 7 && height === 3 ? '21:9' : width + ':' + height, focal_mm: focal },
  }
}
