import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Object3D } from 'three'
import { parseModelGLB } from '../src/creative-scene/sandbox/gltf.ts'
import { instantiate, templateOf } from '../src/creative-scene/rig/template.ts'
import { posable, prepareTemplate } from '../src/creative-scene/rig/pose.ts'
import { boneSegments, bonesOf, pickBone } from '../src/creative-scene/pose/pick.ts'
import { activeBone, clickBone, prunePoseMode, selectAllBones, type PoseMode } from '../src/creative-scene/pose/state.ts'
import { boneName } from '../src/creative-scene/pose/names.ts'
import { characterGLB, characters } from './fixtures/rig/glb.ts'
import type { Skeleton } from '../src/creative-scene/rig/humanoid.ts'

// scene-pose-mode task 4.1: pose mode's bones, which are drawn and how a
// click, Shift+click, A and Alt+A select them (design「姿态模式：骨骼的显示与拾取」).

test('a click selects one bone; Shift adds, makes active, takes the active one out; nothing clears', () => {
  assert.deepEqual(clickBone(['head'], 'leftHand', false), ['leftHand'])
  assert.deepEqual(clickBone(['head'], 'leftHand', true), ['head', 'leftHand'], 'added, active')
  assert.deepEqual(clickBone(['leftHand', 'head'], 'leftHand', true), ['head', 'leftHand'], 'a selected bone made active')
  assert.deepEqual(clickBone(['head', 'leftHand'], 'leftHand', true), ['head'], 'the active one taken out')
  assert.deepEqual(clickBone(['head'], null, false), [])
  assert.deepEqual(clickBone(['head'], null, true), ['head'])
  assert.equal(activeBone({ objectID: 'sobj_x', selected: ['head', 'spine'] }), 'spine')
  assert.equal(activeBone({ objectID: 'sobj_x', selected: [] }), null)
  assert.deepEqual(selectAllBones(['spine'], ['hips', 'spine', 'head']), ['hips', 'head', 'spine'], 'A keeps the active bone active')
  assert.deepEqual(selectAllBones([], ['hips', 'spine']), ['hips', 'spine'])
})

test('a click picks the nearest bone within 12 px on screen', () => {
  const bones = [
    { key: 'leftUpperArm', head: { x: 100, y: 100 }, tail: { x: 200, y: 100 } },
    { key: 'leftLowerArm', head: { x: 200, y: 100 }, tail: { x: 300, y: 100 } },
  ]
  assert.equal(pickBone(bones, { x: 150, y: 108 }), 'leftUpperArm')
  assert.equal(pickBone(bones, { x: 250, y: 95 }), 'leftLowerArm')
  assert.equal(pickBone(bones, { x: 150, y: 113 }), null, 'past 12 px')
  assert.equal(pickBone(bones, { x: 80, y: 100 }), null, 'beyond the head')
  assert.equal(pickBone(bones, { x: 203, y: 100 }), 'leftLowerArm', 'at a joint the nearer one')
})

const vectors = JSON.parse(readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url), 'utf8')) as {
  skeletons: Record<string, Skeleton>
  cases: { name: string; rig: { humanoid: Record<string, number> } }[]
}

async function instanceOf(name: string, humanoid: boolean) {
  const parsed = await parseModelGLB(characterGLB(characters[name], vectors.skeletons[name].joints[0].node))
  const t = templateOf(parsed.scene, parsed.nodes, parsed.identities)!
  const rig = humanoid ? { humanoid: vectors.cases.find((c) => c.name === `${name}: 穿刺①/素体检查的映射`)!.rig.humanoid } : undefined
  return posable(instantiate(t), rig, vectors.skeletons[name], prepareTemplate(t, rig))
}

test('a humanoid draws its mapped bones by standard name, each to its child on the chain', async () => {
  const p = await instanceOf('xbot', true)
  const bones = bonesOf(p)
  const byKey = new Map(bones.map((b) => [b.key, b]))
  assert.equal(bones[0].key, 'hips')
  assert.ok(bones.every((b) => !b.key.startsWith('node:')))
  assert.equal(byKey.get('hips')!.tail, p.mapping.spine, 'the hips run up the spine')
  assert.equal(byKey.get('leftHand')!.tail, p.mapping.leftMiddleProximal, 'a hand to its middle finger')
  assert.equal(byKey.get('head')!.tail, null, 'the head points on as the neck does')
  assert.equal(byKey.get('leftLowerArm')!.parent, 'leftUpperArm')
  assert.ok(bones.every((b) => b.parent === null || bones.findIndex((x) => x.key === b.parent) < bones.indexOf(b)), 'parents first')
  assert.equal(bonesOf(p), bones, 'worked out once')
  // A bone without a child is half its parent's length on.
  p.instance.root.updateWorldMatrix(true, true)
  const s = new Map(boneSegments(bones).map((b) => [b.key, b]))
  const head = s.get('head')!
  const neck = s.get('neck')!
  assert.ok(Math.abs(head.tail.distanceTo(head.head) - neck.tail.distanceTo(neck.head) / 2) < 1e-9)
  assert.equal(boneName('leftMiddleProximal'), '左中指近节')
})

test('another skeleton draws its joints as node keys, parents first', async () => {
  const p = await instanceOf('robot_expressive', false)
  const bones = bonesOf(p)
  assert.ok(bones.length > 10 && bones.every((b) => /^node:\d+$/.test(b.key)))
  assert.ok(bones.every((b) => b.parent === null || bones.findIndex((x) => x.key === b.parent) < bones.indexOf(b)))
  const neck = bones.find((b) => b.key === 'node:11')!
  assert.equal(neck.parent, 'node:10')
  assert.equal(neck.tail, p.instance.nodes.get(12))
  assert.ok(neck.head instanceof Object3D)
})

test('prunePoseMode keeps compatible bones on humanoid swap and drops stale bones on incompatible rig swap', () => {
  const female = {
    rig: { humanoid: { hips: 0, spine: 1, leftHand: 2, leftIndexProximal: 3 } },
    manifest: { skeleton: { joints: [{ node: 0 }, { node: 1 }, { node: 2 }, { node: 3 }], fingerprint: 'fp-female' } },
  }
  const male = {
    rig: { humanoid: { hips: 0, spine: 1, leftHand: 2 } },
    manifest: { skeleton: { joints: [{ node: 0 }, { node: 1 }, { node: 2 }], fingerprint: 'fp-male' } },
  }
  const robotA = {
    manifest: { skeleton: { joints: [{ node: 0 }, { node: 1 }, { node: 2 }], fingerprint: 'fp-robot-a' } },
  }
  const robotB = {
    manifest: { skeleton: { joints: [{ node: 0 }, { node: 1 }, { node: 2 }], fingerprint: 'fp-robot-b' } },
  }

  const pm: PoseMode = {
    objectID: 'sobj_x',
    selected: ['hips', 'leftHand', 'leftIndexProximal'],
    ik: { leftHand: ['leftUpperArm', 'leftLowerArm'] },
    model: 'builtin:female',
    fingerprint: 'fp-female',
  }
  assert.equal(prunePoseMode(pm, 'builtin:female', female), pm, 'unchanged model keeps reference')

  const toMale = prunePoseMode(pm, 'builtin:male', male)
  assert.deepEqual(toMale.selected, ['hips', 'leftHand'], 'keeps mapped bones present on male, drops unmapped finger')
  assert.equal(toMale.ik, undefined, 'clears stale IK record on model swap')

  const toRobot = prunePoseMode(pm, 'rev_robot_a', robotA)
  assert.deepEqual(toRobot.selected, [], 'humanoid → non-humanoid drops all humanoid bones')
  assert.equal(toRobot.ik, undefined)

  const onRobotA: PoseMode = { objectID: 'sobj_x', selected: ['node:1', 'node:2'], model: 'rev_robot_a', fingerprint: 'fp-robot-a' }
  const toRobotB = prunePoseMode(onRobotA, 'rev_robot_b', robotB)
  assert.deepEqual(toRobotB.selected, [], 'non-humanoid swap with different fingerprint drops node keys even when indices overlap')
})
