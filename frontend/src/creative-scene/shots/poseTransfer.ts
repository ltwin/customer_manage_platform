import type { EvaluatedScene, Scene, SceneObject } from '../api.ts'
import { applyBindings, bindingProblem } from '../rig/attachmentRuntime.ts'
import { localUnder, worldOf } from '../state/world.ts'
import { insertKeyTargets, routeEdit } from '../timeline/keys.ts'
import type { ShotChange, ViewCamera } from './address.ts'
import { photoEdits } from './photoEdits.ts'

type Initial = NonNullable<ShotChange['initial_operations']>
type Start = { initial_operations: Initial; view_camera: ViewCamera; frame: number }

// Reproduce the camera the photographer actually saw, including a camera
// parent or a tracking constraint. This operation never moves the old camera.
function viewAt(preview: EvaluatedScene, id: string, frame: number): ViewCamera {
  const resolved = applyBindings(preview, frame)
  const problem = bindingProblem(resolved)
  if (problem) throw Error(problem)
  const lens = resolved.objects.find((o) => o.id === id)?.camera
  if (!lens) throw Error('请确认预演机位')
  const world = worldOf(resolved.objects)
  const transform = localUnder(world(null), world(id))
  if (!transform) throw Error('相机父级缩放无法还原，请调整后继续')
  return { camera: lens, transform: { ...transform, scale: [1, 1, 1] } }
}

// Only existing channels need a value at the exposure frame. Use the normal
// key writer to keep their interpolation and never touch unrelated curves.
export function poseTransfer(
  scene: Scene,
  before: EvaluatedScene,
  preview: EvaluatedScene,
  cameraID: SceneObject['id'],
  frame: number,
): Start {
  const view_camera = viewAt(preview, cameraID, frame)
  const wanted = { ...preview, objects: preview.objects.filter((o) => o.id !== cameraID) }
  const changes = photoEdits(scene, before, wanted, frame).filter(
    (op) => op.op === 'update_objects' || op.op === 'add_objects',
  )
  const routed = routeEdit(scene, changes, {
    frame,
    scope: 'scene',
    autoKey: false,
    unkeyed: {},
    baseline: {},
  })
  const targets = Object.fromEntries(
    Object.entries(routed.unkeyed).map(([id, values]) => [id, Object.keys(values)]),
  )
  const keyed = insertKeyTargets(scene, targets, {
    frame,
    unkeyed: routed.unkeyed,
    baseline: routed.baseline,
  })
  if (Object.keys(keyed.unkeyed).length) throw Error('部分姿态通道未能记录，请检查角色和采样帧')
  const initial_operations: Initial = []
  for (const op of [...routed.ops, ...keyed.ops]) {
    if (op.op !== 'add_objects' && op.op !== 'update_objects') throw Error('预演只允许添加和调整物件')
    initial_operations.push(op)
  }
  return { initial_operations, view_camera, frame }
}
