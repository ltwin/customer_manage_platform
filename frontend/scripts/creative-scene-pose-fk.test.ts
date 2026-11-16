import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Group, Quaternion, Vector3 } from 'three'
import { parseModelGLB } from '../src/creative-scene/sandbox/gltf.ts'
import { instantiate, templateOf } from '../src/creative-scene/rig/template.ts'
import { pose, posable, poseFromScene, prepareTemplate, type Posable } from '../src/creative-scene/rig/pose.ts'
import { quatIn } from '../src/creative-scene/rig/retarget.ts'
import { editStart, nodeOf, storedRotations } from '../src/creative-scene/rig/poseEdit.ts'
import { beginBoneEdit, boneValues } from '../src/creative-scene/pose/fk.ts'
import { bonesOf } from '../src/creative-scene/pose/pick.ts'
import type { Evaluation } from '../src/creative-scene/transform/modal.ts'
import { characterGLB, characters } from './fixtures/rig/glb.ts'
import type { Skeleton } from '../src/creative-scene/rig/humanoid.ts'

// scene-pose-mode task 4.2: R on bones, the way back from a bone's new
// rotation to the stored value (design「FK」「反向换算」「验证」).

type ScenePose = Record<string, { rotation?: number[]; position?: number[] }>

const vectors = JSON.parse(readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url), 'utf8')) as {
  skeletons: Record<string, Skeleton>
  cases: { name: string; rig: { humanoid: Record<string, number> } }[]
}

async function instanceOf(name: string, humanoid = true) {
  const parsed = await parseModelGLB(characterGLB(characters[name], vectors.skeletons[name].joints[0].node))
  const t = templateOf(parsed.scene, parsed.nodes, parsed.identities)!
  const rig = humanoid ? { humanoid: vectors.cases.find((c) => c.name === `${name}: 穿刺①/素体检查的映射`)!.rig.humanoid } : undefined
  return posable(instantiate(t), rig, vectors.skeletons[name], prepareTemplate(t, rig))
}

/** A random rotation of up to 60°, the same every run. */
function randomTurns(seed: number) {
  let s = seed
  const next = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1
  return () => new Quaternion().setFromAxisAngle(new Vector3(next(), next(), next()).normalize(), next() * (Math.PI / 3)).toArray() as number[]
}

const sameRotation = (a: readonly number[], b: readonly number[], eps: number) => {
  const d = (s: number) => Math.max(...a.map((x, i) => Math.abs(x - s * b[i])))
  return Math.min(d(1), d(-1)) < eps
}

/** Puts a scene pose on p and returns the rotation in root space of every bone it draws. */
function posed(p: Posable, scene: ScenePose) {
  pose(p, poseFromScene(scene, p.prepared))
  return new Map(bonesOf(p).map((b) => [b.key, quatIn(p.instance.root, nodeOf(p, b.key)!)]))
}

test('forward and back are one another: random poses on a body, Mixamo and VRM come back within 1e-5', async () => {
  for (const name of ['ubc_female', 'xbot', 'vrm1_twist']) {
    const p = await instanceOf(name)
    const turn = randomTurns(name.length * 7919)
    const keys = bonesOf(p).map((b) => b.key)
    const scene: ScenePose = Object.fromEntries(keys.map((k) => [k, { rotation: turn() }]))
    const w = posed(p, scene)
    const start = editStart(p, poseFromScene(scene, p.prepared), keys)
    const back = storedRotations(p, start, keys, w)
    for (const k of keys) assert.ok(sameRotation(back[k], scene[k].rotation!, 1e-5), `${name} ${k}: ${back[k]} vs ${scene[k].rotation}`)
  }
})

test('node keys go back the same way', async () => {
  const p = await instanceOf('robot_expressive', false)
  const turn = randomTurns(42)
  const keys = bonesOf(p).map((b) => b.key)
  const scene: ScenePose = Object.fromEntries(keys.map((k) => [k, { rotation: turn() }]))
  const w = posed(p, scene)
  const back = storedRotations(p, editStart(p, poseFromScene(scene, null), keys), keys, w)
  for (const k of keys) assert.ok(sameRotation(back[k], scene[k].rotation!, 1e-5), `${k}`)
})

/** The modal's say on a turn: about a world axis, or the bone's own (local), by angle radians. */
const evaluation = (turns: { axis: Vector3; angle: number }[], local?: 0 | 1 | 2) =>
  ({ state: { constraint: local === undefined ? { kind: 'none' } : { kind: 'axis', axis: local, space: 'local' } }, turns, results: [], values: [] }) as unknown as Evaluation

/** The instance turned 90° about Y and scaled (1, 2, 0.5), under a group turned 40° about Z. */
async function placed() {
  const p = await instanceOf('ubc_female')
  const group = new Group()
  group.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), (40 * Math.PI) / 180)
  const holder = new Group()
  holder.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)
  holder.scale.set(1, 2, 0.5)
  group.add(holder)
  holder.add(p.instance.root)
  group.updateMatrixWorld(true)
  return p
}

test('a turned, grouped, unevenly scaled instance: no turn stores nothing new; 30° about its own axis turns the bone 30° on its parent', async () => {
  const p = await placed()
  const scene: ScenePose = { leftUpperArm: { rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.4).toArray() as number[] } }
  pose(p, poseFromScene(scene, p.prepared))
  const begun = beginBoneEdit('sobj_x', p, poseFromScene(scene, p.prepared), ['leftUpperArm'])!
  const none = boneValues(begun.edit, evaluation([{ axis: new Vector3(0, 1, 0), angle: 0 }]))
  // Within the stored decimals (6): the matrices round-trip to about 1e-7.
  assert.ok(sameRotation(none.leftUpperArm, scene.leftUpperArm.rotation!, 1e-6), `a zero turn writes the same value: ${none.leftUpperArm} vs ${scene.leftUpperArm.rotation}`)

  const arm = p.mapping.leftUpperArm!
  const before = quatIn(p.instance.root, arm)
  const parentBefore = quatIn(p.instance.root, arm.parent!)
  const turned = boneValues(begun.edit, evaluation([{ axis: new Vector3(1, 0, 0), angle: Math.PI / 6 }], 0))
  pose(p, poseFromScene({ leftUpperArm: { rotation: turned.leftUpperArm } }, p.prepared))
  const after = quatIn(p.instance.root, arm)
  assert.ok(sameRotation(parentBefore.toArray(), quatIn(p.instance.root, arm.parent!).toArray(), 1e-9), 'the parent stays')
  const delta = after.clone().multiply(before.clone().invert())
  assert.ok(Math.abs(2 * Math.acos(Math.min(1, Math.abs(delta.w))) - Math.PI / 6) < 1e-6, 'turned 30°')
  // About the bone's own X axis in root space.
  const axis = new Vector3(delta.x, delta.y, delta.z).normalize()
  assert.ok(Math.abs(Math.abs(axis.dot(new Vector3(1, 0, 0).applyQuaternion(before))) - 1) < 1e-6, 'about its own X')
})

test('a turn about a world axis comes into the root by the root’s transpose: world X on an instance turned 90° about Y is its Z', async () => {
  const p = await instanceOf('ubc_female')
  const holder = new Group()
  holder.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)
  holder.scale.set(1, 2, 0.5)
  holder.add(p.instance.root)
  holder.updateMatrixWorld(true)
  pose(p, null)
  const arm = p.mapping.leftUpperArm!
  const before = quatIn(p.instance.root, arm)
  const begun = beginBoneEdit('sobj_x', p, null, ['leftUpperArm'])!
  const v = boneValues(begun.edit, evaluation([{ axis: new Vector3(1, 0, 0), angle: Math.PI / 6 }]))
  pose(p, poseFromScene({ leftUpperArm: { rotation: v.leftUpperArm } }, p.prepared))
  const delta = quatIn(p.instance.root, arm).multiply(before.clone().invert())
  const axis = new Vector3(delta.x, delta.y, delta.z).normalize()
  assert.ok(Math.abs(Math.abs(axis.z) - 1) < 1e-6, `about root Z, not ${axis.toArray()}`)
})

test('a parent and child turned together: the child stays put on the parent, as in Blender', async () => {
  const p = await instanceOf('xbot')
  pose(p, null)
  const upper = p.mapping.leftUpperArm!
  const lower = p.mapping.leftLowerArm!
  const onParent = quatIn(p.instance.root, upper).invert().multiply(quatIn(p.instance.root, lower))
  const begun = beginBoneEdit('sobj_x', p, null, ['leftLowerArm', 'leftUpperArm'])!
  assert.deepEqual(begun.edit.keys, ['leftUpperArm', 'leftLowerArm'], 'parents first')
  const turn = { axis: new Vector3(0, 0, 1), angle: 0.7 }
  const v = boneValues(begun.edit, evaluation([turn, turn]))
  pose(p, poseFromScene({ leftUpperArm: { rotation: v.leftUpperArm }, leftLowerArm: { rotation: v.leftLowerArm } }, p.prepared))
  const now = quatIn(p.instance.root, upper).invert().multiply(quatIn(p.instance.root, lower))
  assert.ok(sameRotation(now.toArray(), onParent.toArray(), 1e-6), 'the lower arm keeps its bend')
  assert.ok(sameRotation(v.leftLowerArm, [0, 0, 0, 1], 1e-6), 'the child stored at rest')
})
