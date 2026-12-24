import {
  commandScene,
  readScene,
  type SceneDocument,
  type SceneAnimation,
  type SceneObject,
} from '../creative-scene/api.ts'
import { currentAccount } from '../creative-canvas/editor/api.ts'
import { newPrimitive, newEmpty } from '../creative-scene/editing.ts'
import { solvePose, type SolvePoseRequest } from '../creative-scene/pose/solvePose.ts'
import { builtinPose } from '../creative-scene/pose/builtin.ts'

// Directions in the character's axes. The common background stays on the
// base scene. The three stills use stepped channels, not interpolated poses.
const direction: NonNullable<SolvePoseRequest['joints']>[] = [
  {
    chest: { yaw: -12, roll: -6, pitch: 8 },
    head: { yaw: -10, pitch: 6 },
    leftUpperArm: { raise: 34, abduct: 26 },
    leftLowerArm: { bend: 28 },
    rightUpperArm: { raise: -32, abduct: 18 },
    rightLowerArm: { bend: 15 },
  },
  {
    hips: { yaw: -51, roll: 5 },
    spine: { yaw: 9, roll: -3 },
    chest: { yaw: 11, roll: 6 },
    neck: { yaw: 25 },
    head: { yaw: 41, pitch: 6, roll: -7 },
    leftUpperArm: { raise: 34, abduct: 67 },
    leftLowerArm: { bend: 42 },
    rightUpperArm: { raise: -30, abduct: 44 },
    rightLowerArm: { bend: 17 },
  },
  {
    chest: { yaw: 9, roll: -4 },
    head: { yaw: -35, pitch: -9, roll: 4 },
    leftUpperArm: { raise: 55, abduct: 10 },
    leftLowerArm: { bend: 102 },
    rightUpperArm: { raise: 15, abduct: 14 },
    rightLowerArm: { bend: 55 },
  },
]
function track(values: number[][]) {
  return { keys: values.map((value, i) => ({ frame: i * 30, value, interp: 'constant' as const })) }
}

function copiedPose(id: string) {
  const source = builtinPose(id)!
  const bones = Object.fromEntries(
    Object.entries(source.bones).flatMap(([key, v]) =>
      v
        ? [
            [
              key,
              {
                ...(v.rotation ? { rotation: [...v.rotation] } : {}),
                ...(v.position ? { position: [...v.position] } : {}),
              },
            ],
          ]
        : [],
    ),
  )
  return { bones, leg_length_m: source.leg_length_m }
}
export async function direct(doc: SceneDocument) {
  const actor = doc.scene.objects.find((o) => o.name === '守灯人')!
  const poses = await Promise.all(
    ['walk_stride@1', 'look_back@1', 'natural_stand@1'].map((builtin_id, i) =>
      solvePose(doc.id, {
        object_id: actor.id,
        frozen_scene_revision: Number(doc.revision),
        base_pose: { mode: 'asset', builtin_id, reset_unlisted: true },
        resolved_asset: copiedPose(builtin_id),
        joints: direction[i],
        left_hand_pose: { preset: 'grip', strength: 0.88 },
        right_hand_pose: { preset: 'relax' },
      }),
    ),
  )
  const animation: SceneAnimation = {}
  for (const bone of new Set(poses.flatMap((p) => Object.keys(p.pose)))) {
    animation['pose.' + bone + '.rotation'] = track(
      poses.map((p) => p.pose[bone]?.rotation ?? [0, 0, 0, 1]),
    )
  }
  animation['pose.hips.position'] = track(poses.map((p) => p.pose.hips?.position ?? [0, 0, 0]))
  const lamp = newEmpty([0, 0, 0], doc.scene.objects)
  lamp.name = '铜灯 · 手部接触参考'
  lamp.animation = {
    'transform.position': track(
      poses.map((p) => {
        const [x, y, z] = p.landmarks!.leftHand!
        return [x, y - 0.04, z + 0.055]
      }),
    ),
  }
  const added: SceneObject[] = [lamp]
  function part(name: string, y: number, radius: number, height: number) {
    const o = newPrimitive('cylinder@1', [0, y, 0], added)
    o.parent_id = lamp.id
    o.name = name
    o.order = added.length
    o.primitive!.params = { radius_top: radius, radius_bottom: radius, height }
    added.push(o)
  }
  part('提柄', -0.16, 0.023, 0.19)
  part('灯盖', -0.18, 0.12, 0.04)
  part('灯身', -0.4, 0.093, 0.22)
  part('灯底', -0.43, 0.12, 0.035)
  return { added, animation }
}
export async function stage(doc: SceneDocument) {
  const { added, animation } = await direct(doc)
  const actor = doc.scene.objects.find((o) => o.name === '守灯人')!
  const content = 'object:' + actor.id + ':content'
  await commandScene(currentAccount()!, doc.id, crypto.randomUUID(), new Date().toISOString(), {
    expected: { objects: doc.unit_revs.objects, [content]: doc.unit_revs[content] },
    operations: [
      { op: 'add_objects', objects: added },
      {
        op: 'update_objects',
        updates: [
          {
            object_id: actor.id,
            animation: {
              set: Object.entries(animation).flatMap(([path, c]) => c.keys.map((k) => ({ path, ...k }))),
            },
          },
        ],
      },
    ],
  })
  return readScene(doc.id)
}
