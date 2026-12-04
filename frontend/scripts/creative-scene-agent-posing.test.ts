import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Quaternion, Vector3 } from 'three'
import type { EvaluatedScene, RunChange, Scene, SceneDocument, SceneObject } from '../src/creative-scene/api.ts'
import type { SceneModel } from '../src/creative-scene/models/cache.ts'
import { parseModelGLB } from '../src/creative-scene/sandbox/gltf.ts'
import { templateOf, type SkeletonTemplate } from '../src/creative-scene/rig/template.ts'
import { posableOf, pose, poseFromScene } from '../src/creative-scene/rig/pose.ts'
import type { Skeleton } from '../src/creative-scene/rig/humanoid.ts'
import { humanBones } from '../src/creative-scene/rig/bones.ts'
import { solveTwoBone, twoBone } from '../src/creative-scene/pose/ik.ts'
import {
  applySemanticBone,
  coreBones,
  handPoseToQ,
  handPresets,
  resolvePoseParts,
  upperArmRestBase,
  type HandPreset,
  type JointMode,
} from '../src/creative-scene/pose/semantic.ts'
import {
  parseSolvePoseRequest,
  solvePose,
  SolvePoseError,
  solvePoseOnScene,
  type SolvePosePayload,
  type SolvePoseRequest,
} from '../src/creative-scene/pose/solvePose.ts'
import { canonicalQuaternion } from '../src/creative-scene/pose/stored.ts'
import { cpuJobKinds, pageJobKinds, type CompletePayload, type Completion, type JobKind, type SceneJob } from '../src/creative-scene/host/jobs.ts'
import { SceneJobLauncher, type LauncherDeps, type PageRunner } from '../src/creative-scene/host/launcher.ts'
import { SceneExecutor, type ExecutorDeps } from '../src/creative-scene/host/executor.ts'
import type { Ticker } from '../src/creative-scene/host/ticker.ts'
import {
  extractRunEvidence,
  resolveEntryLocation,
  sceneWriteTools,
  type Detail,
} from '../src/creative-canvas/editor/agentScene.ts'
import type { AgentBlock, ToolTask } from '../src/creative-canvas/editor/agentBlocks.ts'
import { ApiError } from '../src/api/transport.ts'
import { characterGLB, characters, type Character } from './fixtures/rig/glb.ts'

// scene-agent-posing Task 5.3:
// semanticVectors.json, arm-down+raise L/R, hand_on_hip@1+0, fist_right@1 & pinch,
// head_look_at 4 edge cases, explicit pole_hint half-space side, A/T-pose 4-stage solve,
// GPU-less launcher claiming solve_pose, SceneExecutor solve_pose, and agentScene evidence.

const semanticVectors = JSON.parse(
  readFileSync(new URL('../src/creative-scene/pose/semanticVectors.json', import.meta.url), 'utf8'),
) as {
  arm_down_identity: { bone: string; angles: Record<string, number>; expected_q: number[]; t_arm_dir: number[]; expected_dir: number[] }[]
  t_pose_identity: { bone: string; angles: Record<string, number>; expected_q: number[]; t_arm_dir: number[]; expected_dir: number[] }[]
  arm_down_add_raise: { bone: string; base_q: number[]; angles: Record<string, number>; expected_q: number[]; t_arm_dir: number[]; expected_dir: number[] }[]
  t_pose_add_raise: { bone: string; base_q: number[]; angles: Record<string, number>; expected_q: number[]; t_arm_dir: number[]; expected_dir: number[] }[]
  hand_on_hip_add_zero: { bone: string; base_q: number[]; angles: Record<string, number>; expected_q: number[] }
  foot_eversion: { bone: string; angles: Record<string, number>; expected_q: number[]; expected_sole: number[] }[]
  eye_common_gaze: { angles: Record<string, number>; expected_q: number[] }
  mirror_pairs: { left: string; right: string; angles: Record<string, number> }[]
  rom_clamps: { bone: string; mode: JointMode; angles: Record<string, number>; axis: string; applied_deg: number }[]
  fist_right_calibration: Record<string, number[]>
}

const builtinPoses = JSON.parse(
  readFileSync(new URL('../src/creative-scene/builtinPoses.gen.json', import.meta.url), 'utf8'),
) as {
  poses: { id: string; leg_length_m?: number; bones: Record<string, { rotation?: number[]; position?: number[] }> }[]
}

const rigVectors = JSON.parse(
  readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url), 'utf8'),
) as {
  skeletons: Record<string, Skeleton>
  cases: { name: string; rig: { humanoid: Record<string, number> } }[]
}

type FixtureRig = {
  template: SkeletonTemplate
  rig: { humanoid: Record<string, number> }
  skeleton: Skeleton
  model: SceneModel
}

async function loadFixture(
  name: string,
  options: { aPoseArmDeg?: number; omitNeck?: boolean; omitFingers?: boolean } = {},
): Promise<FixtureRig> {
  const skeleton = rigVectors.skeletons[name]
  const baseHumanoid = { ...rigVectors.cases.find((c) => c.name === `${name}: 穿刺①/素体检查的映射`)!.rig.humanoid }
  const char: Character = structuredClone(characters[name])
  if (options.aPoseArmDeg) {
    // Tilt left/right upper arms downward from T-pose into a true A-pose rest skeleton.
    const rad = (options.aPoseArmDeg * Math.PI) / 180
    for (const [bone, sign] of [
      ['leftUpperArm', -1],
      ['rightUpperArm', 1],
    ] as const) {
      const idx = baseHumanoid[bone]
      const node = char.nodes[idx]
      const cur = new Quaternion(...((node.rotation ?? [0, 0, 0, 1]) as [number, number, number, number]))
      const tilt = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), sign * rad)
      // Pre-multiply in world/parent-aligned Z; verify prepareTemplate sees ~aPoseArmDeg correction.
      node.rotation = tilt.multiply(cur).normalize().toArray()
    }
  }
  if (options.omitNeck) delete baseHumanoid.neck
  if (options.omitFingers) {
    for (const k of Object.keys(baseHumanoid)) {
      if (/Thumb|Index|Middle|Ring|Little/.test(k)) delete baseHumanoid[k]
    }
  }
  const parsed = await parseModelGLB(characterGLB(char, skeleton.joints[0].node))
  const template = templateOf(parsed.scene, parsed.nodes, parsed.identities)!
  const rig = { humanoid: baseHumanoid }
  const model = {
    content_id: `ccnt_${name}`,
    usable: true,
    manifest: { bounds: { min: [-0.5, 0, -0.5], max: [0.5, 1.8, 0.5] }, anchors: [], skeleton },
    generator: null,
    name_hint: name,
    faces: null,
    rig,
  } as unknown as SceneModel
  return { template, rig, skeleton, model }
}

const nearArr = (a: readonly number[], b: readonly number[], eps = 1e-4, msg = '') => {
  assert.equal(a.length, b.length, `${msg}: length mismatch`)
  for (let i = 0; i < a.length; i++) {
    assert.ok(Math.abs(a[i] - b[i]) <= eps, `${msg}[${i}]: got ${a[i]} want ${b[i]} (eps=${eps})`)
  }
}

const nearQuat = (q: Quaternion, want: readonly number[], eps = 1e-5, msg = '') => {
  const got = canonicalQuaternion(q.toArray())
  const ref = canonicalQuaternion(want)
  nearArr(got, ref, eps, msg)
}

const nearVec = (a: Vector3, b: Vector3, eps = 1e-4, msg = '') => {
  assert.ok(a.distanceTo(b) <= eps, `${msg}: dist=${a.distanceTo(b)} (${a.toArray()} vs ${b.toArray()})`)
}

const quatAngleDeg = (a: Quaternion, b: Quaternion): number =>
  (2 * Math.acos(Math.min(1, Math.abs(a.clone().normalize().dot(b.clone().normalize())))) * 180) / Math.PI

const identityTransform = () => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })

function baseScene(objects: SceneObject[]): EvaluatedScene {
  return {
    environment: { sky: { kind: 'color', color: '#888888' }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'clay' },
    objects,
  } as EvaluatedScene
}

function modelObj(
  id: string,
  modelRev: string,
  extra: Partial<SceneObject> = {},
): SceneObject {
  return {
    id,
    kind: 'model_instance',
    name: id,
    parent_id: null,
    order: 0,
    transform: identityTransform(),
    visible: true,
    locked: false,
    model: { content_revision_id: modelRev },
    ...extra,
  } as SceneObject
}

// --- 1. Task 4.1: semanticVectors.json & semantic.ts -----------------------

test('semantic.ts covers all 25 core bones and matches semanticVectors.json (arm-down + raise L/R, T-pose, foot eversion, eye exception)', () => {
  assert.equal(coreBones.length, 25, '25 non-finger core standard bones')

  // Arm-down 0° identity (L/R)
  for (const v of semanticVectors.arm_down_identity) {
    const { quaternion, clamped } = applySemanticBone(v.bone, new Quaternion(), v.angles, 'set')
    assert.deepEqual(clamped, [])
    nearQuat(quaternion, v.expected_q, 1e-5, `arm-down ${v.bone}`)
    const dir = new Vector3(...v.t_arm_dir).applyQuaternion(quaternion)
    nearArr(dir.toArray(), v.expected_dir, 1e-5, `arm-down dir ${v.bone}`)
  }

  // T-pose identity (abduct = 90)
  for (const v of semanticVectors.t_pose_identity) {
    const { quaternion, clamped } = applySemanticBone(v.bone, new Quaternion(), v.angles, 'set')
    assert.deepEqual(clamped, [])
    nearQuat(quaternion, v.expected_q, 1e-5, `T-pose ${v.bone}`)
    const dir = new Vector3(...v.t_arm_dir).applyQuaternion(quaternion)
    nearArr(dir.toArray(), v.expected_dir, 1e-5, `T-pose dir ${v.bone}`)
  }

  // Flagship: arm-down + raise: 30 on BOTH left and right moves elbow forward to (0, -0.866, +0.5), matching set
  for (const v of semanticVectors.arm_down_add_raise) {
    const side = v.bone.startsWith('left') ? 'left' : 'right'
    const base = upperArmRestBase(side)
    nearQuat(base, v.base_q, 1e-5, `arm-down base ${v.bone}`)
    const addRes = applySemanticBone(v.bone, base, v.angles, 'add')
    const setRes = applySemanticBone(v.bone, new Quaternion(), v.angles, 'set')
    assert.deepEqual(addRes.clamped, [])
    nearQuat(addRes.quaternion, v.expected_q, 1e-5, `arm-down+raise add ${v.bone}`)
    nearQuat(setRes.quaternion, v.expected_q, 1e-5, `arm-down+raise set ${v.bone}`)
    const elbowDir = new Vector3(...v.t_arm_dir).applyQuaternion(addRes.quaternion)
    nearArr(elbowDir.toArray(), v.expected_dir, 1e-5, `arm-down+raise elbow dir ${v.bone}`)
    assert.ok(elbowDir.z > 0.49 && elbowDir.y < -0.86, `${v.bone} must move forward toward +Z, not spin in place`)
  }

  // T-pose + raise: 30 swings both arms forward toward +Z
  for (const v of semanticVectors.t_pose_add_raise) {
    const addRes = applySemanticBone(v.bone, new Quaternion(...v.base_q), v.angles, 'add')
    nearQuat(addRes.quaternion, v.expected_q, 1e-5, `T-pose+raise ${v.bone}`)
    const dir = new Vector3(...v.t_arm_dir).applyQuaternion(addRes.quaternion)
    nearArr(dir.toArray(), v.expected_dir, 1e-5, `T-pose+raise dir ${v.bone}`)
  }

  // Foot eversion R_z(s * roll): sole turns outward (+X left, -X right)
  for (const v of semanticVectors.foot_eversion) {
    const { quaternion, clamped } = applySemanticBone(v.bone, new Quaternion(), v.angles, 'set')
    assert.deepEqual(clamped, [])
    nearQuat(quaternion, v.expected_q, 1e-5, `foot eversion ${v.bone}`)
    const sole = new Vector3(0, -1, 0).applyQuaternion(quaternion)
    nearArr(sole.toArray(), v.expected_sole, 1e-5, `foot sole ${v.bone}`)
  }

  // Eyes documented mirror exception: shared common gaze yaw (+yaw looks left for both)
  const leftEye = applySemanticBone('leftEye', new Quaternion(), semanticVectors.eye_common_gaze.angles, 'set')
  const rightEye = applySemanticBone('rightEye', new Quaternion(), semanticVectors.eye_common_gaze.angles, 'set')
  nearQuat(leftEye.quaternion, semanticVectors.eye_common_gaze.expected_q, 1e-5, 'leftEye gaze')
  nearQuat(rightEye.quaternion, semanticVectors.eye_common_gaze.expected_q, 1e-5, 'rightEye gaze')
  assert.deepEqual(canonicalQuaternion(leftEye.quaternion.toArray()), canonicalQuaternion(rightEye.quaternion.toArray()))
})

test('hand_on_hip@1 + 0 is bit-identical and never decomposes arbitrary library rotations', () => {
  const builtinHip = builtinPoses.poses.find((p) => p.id === 'hand_on_hip@1')!
  const raw = builtinHip.bones.rightLowerArm.rotation!
  nearArr(raw, semanticVectors.hand_on_hip_add_zero.base_q, 1e-6, 'matches builtin poses.json')
  const baseQ = new Quaternion(raw[0], raw[1], raw[2], raw[3])
  const res = applySemanticBone('rightLowerArm', baseQ, { bend: 0, twist: 0 }, 'add')
  assert.deepEqual(res.clamped, [])
  assert.deepEqual(res.quaternion.toArray(), baseQ.toArray(), 'bit-identical return on zero delta')
})

test('all L/R paired limbs and all 6 hand presets satisfy exact (x, -y, -z, w) mirror homomorphism', () => {
  for (const pair of semanticVectors.mirror_pairs) {
    const l = canonicalQuaternion(applySemanticBone(pair.left, new Quaternion(), pair.angles, 'set').quaternion.toArray())
    const r = canonicalQuaternion(applySemanticBone(pair.right, new Quaternion(), pair.angles, 'set').quaternion.toArray())
    const mirroredL = canonicalQuaternion([l[0], -l[1], -l[2], l[3]])
    nearArr(r, mirroredL, 1e-5, `mirror ${pair.left} <-> ${pair.right}`)
  }

  for (const preset of handPresets) {
    const lHand = handPoseToQ('left', { preset })
    const rHand = handPoseToQ('right', { preset })
    assert.equal(Object.keys(lHand).length, 15, `${preset} left has 15 finger bones`)
    assert.equal(Object.keys(rHand).length, 15, `${preset} right has 15 finger bones`)
    for (const [lKey, lq] of Object.entries(lHand)) {
      const rKey = `right${lKey.slice(4)}`
      const rq = rHand[rKey]
      assert.ok(rq, `missing ${rKey}`)
      const lArr = canonicalQuaternion(lq.toArray())
      const rArr = canonicalQuaternion(rq.toArray())
      nearArr(rArr, canonicalQuaternion([lArr[0], -lArr[1], -lArr[2], lArr[3]]), 1e-5, `${preset} mirror ${lKey}`)
    }
  }
})

test('ROM clamps, wrist anti-pinch ±20°, and incremental hinge non-hyperextension', () => {
  for (const c of semanticVectors.rom_clamps) {
    const res = applySemanticBone(c.bone, new Quaternion(), c.angles, c.mode)
    assert.equal(res.clamped.length, 1, `${c.bone}.${c.axis} clamped`)
    assert.equal(res.clamped[0].bone, c.bone)
    assert.equal(res.clamped[0].axis, c.axis)
    assert.equal(res.clamped[0].applied_deg, c.applied_deg)
    assert.ok(res.clamped[0].reason.length > 0)
  }

  // Incremental hinge: straightening a 60°-bent knee by -20° reaches 40° cleanly; -80° clamps to 0° without hyperextension
  const knee60 = applySemanticBone('leftLowerLeg', new Quaternion(), { bend: 60 }, 'set').quaternion
  const straight40 = applySemanticBone('leftLowerLeg', knee60, { bend: -20 }, 'add')
  assert.deepEqual(straight40.clamped, [])
  nearQuat(straight40.quaternion, applySemanticBone('leftLowerLeg', new Quaternion(), { bend: 40 }, 'set').quaternion.toArray(), 1e-5, 'knee 60-20=40')

  const noHyper = applySemanticBone('leftLowerLeg', knee60, { bend: -80 }, 'add')
  assert.equal(noHyper.clamped.length, 1)
  assert.equal(noHyper.clamped[0].applied_deg, -60)
  nearQuat(noHyper.quaternion, [0, 0, 0, 1], 1e-5, 'knee never hyperextends past 0°')

  // P1-2: cumulative wrist ±20° hard cap on consecutive add (both pure roll and combined with flex/deviate)
  const hand20 = applySemanticBone('rightHand', new Quaternion(), { roll: 20 }, 'set')
  assert.deepEqual(hand20.clamped, [])
  const handAdd20 = applySemanticBone('rightHand', hand20.quaternion, { roll: 20 }, 'add')
  assert.equal(handAdd20.clamped.length, 1, 'second +20° roll add must be clamped')
  assert.equal(handAdd20.clamped[0].bone, 'rightHand')
  assert.equal(handAdd20.clamped[0].axis, 'roll')
  assert.equal(handAdd20.clamped[0].requested_deg, 20)
  assert.equal(handAdd20.clamped[0].applied_deg, 0)
  nearQuat(handAdd20.quaternion, hand20.quaternion.toArray(), 1e-5, 'combined wrist roll stays capped at 20°')

  // Combined with flex/deviate: set {flex: 45, deviate: 15, roll: 15} then add {roll: 15} -> roll clamps to 20° (+5°)
  const handFlex15 = applySemanticBone('leftHand', new Quaternion(), { flex: 45, deviate: 15, roll: 15 }, 'set')
  const handFlexAdd15 = applySemanticBone('leftHand', handFlex15.quaternion, { roll: 15 }, 'add')
  assert.equal(handFlexAdd15.clamped.length, 1)
  assert.equal(handFlexAdd15.clamped[0].applied_deg, 5)
  const handFlex20 = applySemanticBone('leftHand', new Quaternion(), { flex: 45, deviate: 15, roll: 20 }, 'set')
  nearQuat(handFlexAdd15.quaternion, handFlex20.quaternion.toArray(), 1e-4, 'flex+deviate preserved while roll clamps to 20°')

  // Negative cumulative cap & zero-delta identity
  const handNeg15 = applySemanticBone('rightHand', new Quaternion(), { roll: -15 }, 'set')
  const handNegAdd = applySemanticBone('rightHand', handNeg15.quaternion, { roll: -20 }, 'add')
  assert.equal(handNegAdd.clamped.length, 1)
  assert.equal(handNegAdd.clamped[0].applied_deg, -5)
  nearQuat(handNegAdd.quaternion, applySemanticBone('rightHand', new Quaternion(), { roll: -20 }, 'set').quaternion.toArray(), 1e-5, 'negative wrist roll capped at -20°')
  const zeroHandAdd = applySemanticBone('rightHand', hand20.quaternion, { roll: 0 }, 'add')
  assert.deepEqual(zeroHandAdd.clamped, [])
  assert.deepEqual(zeroHandAdd.quaternion.toArray(), hand20.quaternion.toArray(), 'zero delta remains bit-identical')
})

test('fist_right@1 calibration, pinch fingertip distance, omit-preset finger preservation, and 10-part filter table', async () => {
  const builtinFist = builtinPoses.poses.find((p) => p.id === 'fist_right@1')!
  const generatedFist = handPoseToQ('right', { preset: 'fist' })
  for (const [bone, expected] of Object.entries(semanticVectors.fist_right_calibration)) {
    nearQuat(generatedFist[bone], expected, 1e-5, `fist vector ${bone}`)
    const ref = new Quaternion(...builtinFist.bones[bone].rotation!).normalize()
    const diffDeg = quatAngleDeg(generatedFist[bone], ref)
    const maxDeg = bone === 'rightThumbProximal' ? 10.5 : 1.0
    assert.ok(diffDeg <= maxDeg, `${bone} calibration diff ${diffDeg.toFixed(2)}° > ${maxDeg}°`)
  }

  // Omit preset: ONLY named fingers are emitted
  const partial = handPoseToQ('left', { fingers: { index: { curl: 0.5 } } })
  assert.deepEqual(Object.keys(partial).sort(), ['leftIndexDistal', 'leftIndexIntermediate', 'leftIndexProximal'])

  // Pinch brings thumb & index tips significantly closer than open on a real fingered skeleton
  const female = await loadFixture('ubc_female')
  const p = posableOf(female.template, female.rig, female.skeleton)
  const tipDist = (preset: HandPreset) => {
    const q: Record<string, Quaternion> = Object.fromEntries([...p.prepared!.restQ].map(([k, v]) => [k, v.clone()]))
    Object.assign(q, handPoseToQ('right', { preset }))
    pose(p, { bones: q, hips: null, nodes: new Map() })
    const thumb = p.mapping.rightThumbDistal!.getWorldPosition(new Vector3())
    const index = p.mapping.rightIndexDistal!.getWorldPosition(new Vector3())
    return thumb.distanceTo(index)
  }
  const openDist = tipDist('open')
  const pinchDist = tipDist('pinch')
  assert.ok(pinchDist < openDist * 0.75, `pinch fingertip distance (${pinchDist.toFixed(4)}m) must be much closer than open (${openDist.toFixed(4)}m)`)

  // 10-part filter table: hips.position strictly in torso / lower / all (NOT upper); wrists in *_arm (NOT *_hand)
  assert.equal(resolvePoseParts(['torso']).hipsPosition, true)
  assert.equal(resolvePoseParts(['lower']).hipsPosition, true)
  assert.equal(resolvePoseParts(['all']).hipsPosition, true)
  assert.equal(resolvePoseParts(['upper']).hipsPosition, false)
  assert.equal(resolvePoseParts(['left_arm']).bones.has('leftHand'), true)
  assert.equal(resolvePoseParts(['left_hand']).bones.has('leftHand'), false)
  assert.equal(resolvePoseParts(['left_hand']).bones.size, 15)
  assert.equal(resolvePoseParts(['all']).bones.size, humanBones.length)
})

// --- 2. Task 4.2: IK poleDir & 4-stage solvePoseOnScene --------------------

test('explicit pole_hint places elbow/knee strictly in the poleDir half-space (both direct solveTwoBone and solvePoseOnScene)', async () => {
  // Direct unit check on solveTwoBone with explicit poleDir
  const S = new Vector3(0, 1.4, 0)
  const E = new Vector3(0.28, 1.4, -0.05)
  const W = new Vector3(0.56, 1.4, 0)
  const limb = twoBone(S, E, W, new Vector3(0, -1, 0))
  const target = new Vector3(0.35, 1.15, 0.25)
  const dir = target.clone().sub(S).normalize()

  for (const [label, pole] of [
    ['back (-Z)', new Vector3(0, 0, -1)],
    ['out (+X)', new Vector3(1, 0, 0)],
    ['up (+Y)', new Vector3(0, 1, 0)],
    ['down (-Y)', new Vector3(0, -1, 0)],
  ] as const) {
    const solved = solveTwoBone(limb, target, pole)
    nearVec(solved.end, target, 1e-6, `end reaches target (${label})`)
    assert.ok(Math.abs(solved.mid.distanceTo(S) - limb.upper) < 1e-6)
    assert.ok(Math.abs(solved.end.distanceTo(solved.mid) - limb.lower) < 1e-6)
    // Project pole orthogonal to dir and assert mid lies strictly in its positive half-space.
    const polePerp = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize()
    const midPerp = solved.mid.clone().sub(S)
    midPerp.addScaledVector(dir, -midPerp.dot(dir))
    assert.ok(midPerp.dot(polePerp) > 0.01, `${label}: elbow/mid must lie on +poleDir half-space, got dot=${midPerp.dot(polePerp)}`)
  }

  // End-to-end through solvePoseOnScene with enum & world-vector pole_hint on rightHand
  const female = await loadFixture('ubc_female')
  const heroID = 'sobj_hero00000000000001'
  const models = { ccrv_female: female.model }
  const scene = baseScene([modelObj(heroID, 'ccrv_female')])

  const evalElbowSide = (poleHint: 'back' | 'out' | 'up' | readonly [number, number, number], expectedDir: Vector3) => {
    const targetPos: [number, number, number] = [-0.22, 1.15, 0.22]
    const out = solvePoseOnScene({
      scene,
      models,
      template: female.template,
      sceneRevision: '1',
      request: {
        object_id: heroID,
        frozen_scene_revision: 1,
        base_pose: { mode: 'keep' },
        ik: [{ end: 'rightHand', position: targetPos, pole_hint: poleHint }],
      },
    })
    assert.equal(out.ik_results?.length, 1)
    assert.equal(out.ik_results![0].reached, true)
    assert.ok(out.ik_results![0].residual_m <= 0.01)

    // Replay the returned p_b patch onto a fresh Posable and verify the actual FK elbow position!
    const verify = posableOf(female.template, female.rig, female.skeleton)
    const appliedPose: Record<string, { rotation?: number[]; position?: number[] }> = {}
    for (const [k, v] of Object.entries(out.pose)) if (v) appliedPose[k] = v
    pose(verify, poseFromScene(appliedPose, verify.prepared))
    const shoulder = verify.mapping.rightUpperArm!.getWorldPosition(new Vector3())
    const elbow = verify.mapping.rightLowerArm!.getWorldPosition(new Vector3())
    const wrist = verify.mapping.rightHand!.getWorldPosition(new Vector3())
    nearVec(wrist, new Vector3(...targetPos), 0.01, `FK wrist matches target (${String(poleHint)})`)
    const reachDir = wrist.clone().sub(shoulder).normalize()
    const perpPole = expectedDir.clone().addScaledVector(reachDir, -expectedDir.dot(reachDir)).normalize()
    const elbowPerp = elbow.clone().sub(shoulder)
    elbowPerp.addScaledVector(reachDir, -elbowPerp.dot(reachDir))
    assert.ok(
      elbowPerp.dot(perpPole) > 0.02,
      `pole_hint=${JSON.stringify(poleHint)}: FK elbow must lie in poleDir half-space (dot=${elbowPerp.dot(perpPole)})`,
    )
  }

  evalElbowSide('back', new Vector3(0, 0, -1))
  evalElbowSide('out', new Vector3(-1, 0, 0))
  evalElbowSide('up', new Vector3(0, 1, 0))
  evalElbowSide([0, 0, -1], new Vector3(0, 0, -1))

  // Knee half-space assertion (leftFoot IK with pole_hint: 'forward' and 'out')
  for (const [hint, expectedDir] of [
    ['forward', new Vector3(0, 0, 1)],
    ['out', new Vector3(1, 0, 0)],
  ] as const) {
    const footTarget: [number, number, number] = [0.1, 0.28, 0.15]
    const footOut = solvePoseOnScene({
      scene,
      models,
      template: female.template,
      sceneRevision: '1',
      request: { object_id: heroID, frozen_scene_revision: 1, base_pose: { mode: 'keep' }, ik: [{ end: 'leftFoot', position: footTarget, pole_hint: hint }] },
    })
    assert.equal(footOut.ik_results![0].reached, true)
    const verify = posableOf(female.template, female.rig, female.skeleton)
    const appliedPose: Record<string, { rotation?: number[]; position?: number[] }> = {}
    for (const [k, v] of Object.entries(footOut.pose)) if (v) appliedPose[k] = v
    pose(verify, poseFromScene(appliedPose, verify.prepared))
    const hip = verify.mapping.leftUpperLeg!.getWorldPosition(new Vector3())
    const knee = verify.mapping.leftLowerLeg!.getWorldPosition(new Vector3())
    const ankle = verify.mapping.leftFoot!.getWorldPosition(new Vector3())
    const reachDir = ankle.clone().sub(hip).normalize()
    const perpPole = expectedDir.clone().addScaledVector(reachDir, -expectedDir.dot(reachDir)).normalize()
    const kneePerp = knee.clone().sub(hip)
    kneePerp.addScaledVector(reachDir, -kneePerp.dot(reachDir))
    assert.ok(kneePerp.dot(perpPole) > 0.02, `leftFoot pole_hint=${hint}: FK knee in poleDir half-space (dot=${kneePerp.dot(perpPole)})`)
  }

  // Out-of-reach IK reports reached: false and matches residual_m > 0.01
  const outOfReach = solvePoseOnScene({
    scene,
    models,
    template: female.template,
    sceneRevision: '1',
    request: { object_id: heroID, frozen_scene_revision: 1, base_pose: { mode: 'keep' }, ik: [{ end: 'rightHand', position: [-0.22, 1.05, 0.9] }] },
  })
  assert.equal(outOfReach.ik_results![0].reached, false)
  assert.ok(outOfReach.ik_results![0].residual_m > 0.01)
})

test('head_look_at covers all 4 edge cases: aligned, tilted torso, neckless model, and degenerate targets (behind / up / <1e-4m)', async () => {
  const female = await loadFixture('ubc_female')
  const neckless = await loadFixture('ubc_female', { omitNeck: true })
  const heroID = 'sobj_hero00000000000001'

  // Helper to measure actual FK head forward in world space after replaying p_b
  const measureHeadForward = (fx: FixtureRig, out: SolvePosePayload) => {
    const p = posableOf(fx.template, fx.rig, fx.skeleton)
    const scenePose: Record<string, { rotation?: number[]; position?: number[] }> = {}
    for (const [k, v] of Object.entries(out.pose)) if (v) scenePose[k] = v
    pose(p, poseFromScene(scenePose, p.prepared))
    const headPos = p.mapping.head!.getWorldPosition(new Vector3())
    const facing = p.prepared!.facing
    const gHead = facing
      .clone()
      .invert()
      .multiply(p.mapping.head!.getWorldQuaternion(new Quaternion()))
      .multiply(p.prepared!.tPose.get('head')!.clone().invert())
      .multiply(facing)
    const forward = new Vector3(0, 0, 1).applyQuaternion(facing.clone().multiply(gHead)).normalize()
    return { headPos, forward }
  }

  // Baseline head world position
  const restPosable = posableOf(female.template, female.rig, female.skeleton)
  pose(restPosable, null)
  const restHead = restPosable.mapping.head!.getWorldPosition(new Vector3())

  // Edge 1: Already aligned (+Z ahead)
  const aligned = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_f')]),
    models: { ccrv_f: female.model },
    template: female.template,
    sceneRevision: '1',
    request: {
      object_id: heroID,
      frozen_scene_revision: 1,
      base_pose: { mode: 'keep' },
      head_look_at: { position: [restHead.x, restHead.y, restHead.z + 3] },
    },
  })
  assert.equal(aligned.head_look_at_result?.clamped, false)
  assert.equal(aligned.head_look_at_result?.reached, true)
  assert.ok(Math.abs(aligned.head_look_at_result!.yaw_error_deg) <= 0.1)
  assert.ok(Math.abs(aligned.head_look_at_result!.pitch_error_deg) <= 0.1)

  // Edge 2: Tilted torso (spine pitch/yaw + chest roll) + oblique 3D world target
  const targetOblique = new Vector3(0.8, restHead.y - 0.35, 2.2)
  const tilted = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_f')]),
    models: { ccrv_f: female.model },
    template: female.template,
    sceneRevision: '2',
    request: {
      object_id: heroID,
      frozen_scene_revision: 2,
      base_pose: { mode: 'keep' },
      joints: { spine: { pitch: 20, yaw: 15 }, chest: { roll: 12 }, head: { yaw: -40 } },
      head_look_at: { position: [targetOblique.x, targetOblique.y, targetOblique.z] },
    },
  })
  assert.equal(tilted.head_look_at_result?.clamped, false)
  assert.equal(tilted.head_look_at_result?.reached, true)
  assert.ok(Math.abs(tilted.head_look_at_result!.yaw_error_deg) <= 0.2)
  assert.ok(Math.abs(tilted.head_look_at_result!.pitch_error_deg) <= 0.2)
  const { headPos: hpTilted, forward: fwdTilted } = measureHeadForward(female, tilted)
  const wantDir = targetOblique.clone().sub(hpTilted).normalize()
  assert.ok(fwdTilted.dot(wantDir) > 0.999, `tilted torso head forward must align with target, dot=${fwdTilted.dot(wantDir)}`)

  // Edge 3: Neckless model allocates 100% to head and stays accurate
  const targetLeft = new Vector3(1.2, restHead.y + 0.2, 2.0)
  const noNeck = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_nn')]),
    models: { ccrv_nn: neckless.model },
    template: neckless.template,
    sceneRevision: '3',
    request: {
      object_id: heroID,
      frozen_scene_revision: 3,
      base_pose: { mode: 'keep' },
      head_look_at: { position: [targetLeft.x, targetLeft.y, targetLeft.z] },
    },
  })
  assert.equal(noNeck.head_look_at_result?.clamped, false)
  assert.equal(noNeck.head_look_at_result?.reached, true)
  assert.equal(noNeck.pose.neck, undefined, 'neckless model does not write neck')
  assert.ok(noNeck.pose.head?.rotation, 'head absorbs 100% of rotation')
  const { headPos: hpNN, forward: fwdNN } = measureHeadForward(neckless, noNeck)
  assert.ok(fwdNN.dot(targetLeft.clone().sub(hpNN).normalize()) > 0.999)

  // Edge 4a: Straight behind (-Z) breaks tie deterministically to +180° (left) and clamps at 45°+55°=100°
  const behind = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_f')]),
    models: { ccrv_f: female.model },
    template: female.template,
    sceneRevision: '4',
    request: {
      object_id: heroID,
      frozen_scene_revision: 4,
      base_pose: { mode: 'keep' },
      head_look_at: { position: [restHead.x, restHead.y, restHead.z - 3] },
    },
  })
  assert.equal(behind.head_look_at_result?.clamped, true)
  assert.equal(behind.head_look_at_result?.reached, false)
  assert.ok(behind.head_look_at_result!.yaw_error_deg > 75 && behind.head_look_at_result!.yaw_error_deg < 85, `straight-behind residual ≈ +80°, got ${behind.head_look_at_result!.yaw_error_deg}`)

  // Edge 4b: Straight up (hypot(x,z) < 1e-6) sets yaw = 0 and clamps pitch
  const up = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_f')]),
    models: { ccrv_f: female.model },
    template: female.template,
    sceneRevision: '5',
    request: {
      object_id: heroID,
      frozen_scene_revision: 5,
      base_pose: { mode: 'keep' },
      head_look_at: { position: [restHead.x, restHead.y + 3, restHead.z] },
    },
  })
  assert.equal(up.head_look_at_result?.clamped, true)
  assert.ok(Math.abs(up.head_look_at_result!.yaw_error_deg) <= 0.1, 'straight up keeps yaw = 0')

  // Edge 4c: Target coincides with head (< 1e-4m): leaves neck/head untouched
  const coincide = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_f')]),
    models: { ccrv_f: female.model },
    template: female.template,
    sceneRevision: '6',
    request: {
      object_id: heroID,
      frozen_scene_revision: 6,
      base_pose: { mode: 'keep' },
      head_look_at: { position: [restHead.x, restHead.y, restHead.z] },
    },
  })
  assert.deepEqual(coincide.pose, {})
  assert.equal(coincide.head_look_at_result?.yaw_error_deg, 0)
  assert.equal(coincide.head_look_at_result?.pitch_error_deg, 0)
  assert.equal(coincide.head_look_at_result?.clamped, false)
  assert.equal(coincide.head_look_at_result?.reached, false)
})

test('A-pose vs T-pose cross-body 4-stage solve (asset + semantic + offsetHips crouch + grip + head_look_at + parent-group anchor IK) and field-level hips patch', async () => {
  const tChar = await loadFixture('xbot')
  const aChar = await loadFixture('xbot', { aPoseArmDeg: 40 })
  // Confirm aChar really has ~40° A-pose arm correction in prepared.corrected
  const aPrep = posableOf(aChar.template, aChar.rig, aChar.skeleton).prepared!
  assert.ok((aPrep.corrected.leftUpperArm ?? 0) > 35, `expected A-pose correction > 35°, got ${aPrep.corrected.leftUpperArm}`)
  assert.ok((aPrep.corrected.rightUpperArm ?? 0) > 35, `expected A-pose correction > 35°, got ${aPrep.corrected.rightUpperArm}`)

  const lookBack = builtinPoses.poses.find((p) => p.id === 'look_back@1')!
  const heroID = 'sobj_hero00000000000001'
  const groupID = 'sobj_group0000000000001'
  const swordID = 'sobj_sword0000000000001'
  const camID = 'sobj_cam000000000000001'

  const swordModel = {
    content_id: 'ccnt_sword',
    usable: true,
    manifest: {
      bounds: { min: [-0.1, 0, -0.1], max: [0.1, 1.0, 0.1] },
      anchors: [{ id: 'grip', position: [0, 0.15, 0] }],
    },
    generator: null,
    name_hint: '长剑',
    faces: null,
  } as unknown as SceneModel

  const makeScene = (charRev: string): EvaluatedScene =>
    baseScene([
      modelObj(heroID, charRev),
      {
        id: groupID,
        kind: 'group',
        name: '武器组',
        parent_id: null,
        order: 1,
        transform: { position: [-0.25, 0.72, 0.22], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        visible: true,
        locked: false,
      } as SceneObject,
      modelObj(swordID, 'ccrv_sword', {
        parent_id: groupID,
        transform: { position: [0, 0.05, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      }),
      {
        id: camID,
        kind: 'camera',
        name: '主摄像机',
        parent_id: null,
        order: 2,
        transform: { position: [0.6, 1.3, 2.5], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        visible: true,
        locked: false,
        camera: { focal_mm: 50, sensor_mm: [36, 24], aspect: '3:2', near: 0.1, far: 100, label: '' },
      } as SceneObject,
    ])

  const req: SolvePoseRequest = {
    object_id: heroID,
    frozen_scene_revision: 14,
    base_pose: { mode: 'asset', builtin_id: 'look_back@1', blend: 0.85, reset_unlisted: true },
    resolved_asset: { bones: lookBack.bones, leg_length_m: lookBack.leg_length_m },
    joint_mode: 'set',
    joints: { leftUpperArm: { raise: 25, abduct: 15 } },
    hips_position: [0, -0.22, 0],
    right_hand_pose: { preset: 'grip', strength: 0.9 },
    head_look_at: { object_id: camID },
    ik: [{ end: 'rightHand', object_id: swordID, anchor: 'grip', pole_hint: 'back' }],
  }

  const outT = solvePoseOnScene({
    scene: makeScene('ccrv_t'),
    models: { ccrv_t: tChar.model, ccrv_sword: swordModel },
    template: tChar.template,
    request: req,
    sceneRevision: '14',
  })
  const outA = solvePoseOnScene({
    scene: makeScene('ccrv_a'),
    models: { ccrv_a: aChar.model, ccrv_sword: swordModel },
    template: aChar.template,
    request: req,
    sceneRevision: '14',
  })

  // Both T-pose and A-pose characters hit the exact same sword grip world target (-0.25, 0.92, 0.22)!
  for (const [label, out] of [
    ['T-pose', outT],
    ['A-pose', outA],
  ] as const) {
    assert.equal(out.ik_results?.length, 1, label)
    nearArr(out.ik_results![0].target_world_m, [-0.25, 0.92, 0.22], 1e-3, `${label} parent-group anchor world_m`)
    assert.equal(out.ik_results![0].reached, true, `${label} IK reached`)
    assert.ok(out.ik_results![0].residual_m <= 0.01, `${label} IK residual=${out.ik_results![0].residual_m}`)
    assert.equal(out.head_look_at_result?.reached, true, `${label} head_look_at reached`)
    assert.ok(out.landmarks?.hips && out.landmarks.hips[1] < 0.85, `${label} offsetHips crouch reflected in landmarks`)
  }

  // Left arm direction matches across T-pose and A-pose without 40° skew!
  const worldLeftArmDir = (fx: FixtureRig, out: SolvePosePayload) => {
    const p = posableOf(fx.template, fx.rig, fx.skeleton)
    const scenePose: Record<string, { rotation?: number[]; position?: number[] }> = {}
    for (const [k, v] of Object.entries(out.pose)) if (v) scenePose[k] = v
    pose(p, poseFromScene(scenePose, p.prepared))
    const s = p.mapping.leftUpperArm!.getWorldPosition(new Vector3())
    const e = p.mapping.leftLowerArm!.getWorldPosition(new Vector3())
    return e.sub(s).normalize()
  }
  const dirT = worldLeftArmDir(tChar, outT)
  const dirA = worldLeftArmDir(aChar, outA)
  assert.ok(dirT.dot(dirA) > 0.999, `A-pose vs T-pose leftUpperArm direction must match (dot=${dirT.dot(dirA)})`)

  // Untouched bone on A-pose stays at A-pose rest (not snapped to T-pose, not emitted in patch)
  const onlyLeft = solvePoseOnScene({
    scene: makeScene('ccrv_a'),
    models: { ccrv_a: aChar.model },
    template: aChar.template,
    sceneRevision: '15',
    request: { object_id: heroID, frozen_scene_revision: 15, base_pose: { mode: 'keep' }, joints: { leftUpperArm: { raise: 30 } } },
  })
  assert.deepEqual(Object.keys(onlyLeft.pose), ['leftUpperArm'], 'untouched A-pose rightUpperArm is never emitted')

  // Field-level hips patch semantics:
  // 1) Clearing ONLY hips.rotation while hips.position exists -> { rotation: [0,0,0,1] }, NEVER null
  const crouched = modelObj(heroID, 'ccrv_t', {
    pose: { hips: { rotation: [0, 0.258819, 0, 0.965926], position: [0, -0.2, 0] } },
  })
  const clearRotOnly = solvePoseOnScene({
    scene: baseScene([crouched]),
    models: { ccrv_t: tChar.model },
    template: tChar.template,
    sceneRevision: '16',
    request: { object_id: heroID, frozen_scene_revision: 16, base_pose: { mode: 'keep' }, joints: { hips: { pitch: 0, yaw: 0, roll: 0 } } },
  })
  assert.deepEqual(clearRotOnly.pose, { hips: { rotation: [0, 0, 0, 1] } })

  // 2) Clearing ONLY hips.position while hips.rotation exists -> { position: [0,0,0] }, NEVER null
  const clearPosOnly = solvePoseOnScene({
    scene: baseScene([crouched]),
    models: { ccrv_t: tChar.model },
    template: tChar.template,
    sceneRevision: '17',
    request: { object_id: heroID, frozen_scene_revision: 17, base_pose: { mode: 'keep' }, hips_position: [0, 0, 0] },
  })
  assert.deepEqual(clearPosOnly.pose, { hips: { position: [0, 0, 0] } })

  // 3) Clearing BOTH hips.rotation and hips.position -> hips: null
  const clearBoth = solvePoseOnScene({
    scene: baseScene([crouched]),
    models: { ccrv_t: tChar.model },
    template: tChar.template,
    sceneRevision: '18',
    request: { object_id: heroID, frozen_scene_revision: 18, base_pose: { mode: 'reset' } },
  })
  assert.deepEqual(clearBoth.pose, { hips: null })

  // 4) Empty diff (blend: 0, reset_unlisted: false) -> pose: {}
  const unchanged = solvePoseOnScene({
    scene: baseScene([crouched]),
    models: { ccrv_t: tChar.model },
    template: tChar.template,
    sceneRevision: '19',
    request: {
      object_id: heroID,
      frozen_scene_revision: 19,
      base_pose: { mode: 'asset', builtin_id: 'look_back@1', blend: 0, reset_unlisted: false },
      resolved_asset: { bones: lookBack.bones },
    },
  })
  assert.deepEqual(unchanged.pose, {})

  // 5) Post-mirror parts filtering: fist_right@1 mirrored with parts: ['left_hand'] writes left fingers only
  const fistRight = builtinPoses.poses.find((p) => p.id === 'fist_right@1')!
  const mirroredLeftHand = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_t')]),
    models: { ccrv_t: tChar.model },
    template: tChar.template,
    sceneRevision: '20',
    request: {
      object_id: heroID,
      frozen_scene_revision: 20,
      base_pose: { mode: 'asset', builtin_id: 'fist_right@1', mirror: true, parts: ['left_hand'] },
      resolved_asset: { bones: fistRight.bones },
    },
  })
  const keys = Object.keys(mirroredLeftHand.pose)
  assert.equal(keys.length, 15)
  assert.ok(keys.every((k) => k.startsWith('left')), 'post-mirror filter applies to left fingers')
})

test('solvePose respects omitted frame (base pose) vs explicit frame (evaluated keyframes) without loading prop GLBs', async () => {
  const female = await loadFixture('ubc_female')
  const heroID = 'sobj_hero00000000000001'
  const loadedKeys: string[] = []
  const sceneWithKey = {
    environment: { sky: { kind: 'color', color: '#888888' }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'clay' },
    timeline: { fps: 24, markers: [] },
    objects: [
      {
        ...modelObj(heroID, 'ccrv_female'),
        pose: { spine: { rotation: [0, 0, 0, 1] } },
        animation: {
          'pose.hips.position': { keys: [{ frame: 0, value: [0, -0.4, 0] }] },
        },
      },
    ],
  } as unknown as Scene
  const doc: SceneDocument = {
    id: 'cwdoc_1',
    title: '场景',
    type_key: 'scene',
    content_revision_id: 'ccrv_s1',
    revision: '10',
    unit_revs: {},
    trashed_at: null,
    created_at: '2026-12-03T00:00:00Z',
    updated_at: '2026-12-03T00:00:00Z',
    scene: sceneWithKey,
    models: { ccrv_female: female.model },
  } as SceneDocument

  const deps = {
    read: async () => doc,
    loadTemplate: async (key: string) => {
      loadedKeys.push(key)
      return female.template
    },
  }

  // Omitted frame reads base pose (hips offset = 0, NOT frame-0's -0.4)
  const baseOut = await solvePose('cwdoc_1', { object_id: heroID, frozen_scene_revision: 10, base_pose: { mode: 'keep' }, joints: { leftLowerArm: { bend: 30 } } }, deps)
  assert.deepEqual(loadedKeys, ['ccrv_female'])
  assert.ok(baseOut.landmarks!.hips![1] > 0.7, `base pose ignores frame-0 animation key (y=${baseOut.landmarks!.hips![1]})`)

  // Explicit frame: 0 evaluates frame-0 keyframe (hips offset = -0.4)
  const frameOut = await solvePose('cwdoc_1', { object_id: heroID, frame: 0, frozen_scene_revision: 10, base_pose: { mode: 'keep' }, joints: { leftLowerArm: { bend: 30 } } }, deps)
  assert.ok(frameOut.landmarks!.hips![1] < baseOut.landmarks!.hips![1] - 0.3, 'frame:0 evaluates hips keyframe')
})

test('P1-1: preserves node:<index> rotations when no standard bones exist in scene pose', async () => {
  const female = await loadFixture('ubc_female')
  const heroID = 'sobj_hero00000000000001'
  const leftArmNode = female.rig.humanoid.leftUpperArm
  const nodeRot = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.8).toArray()
  const charPose = { [`node:${leftArmNode}`]: { rotation: nodeRot } }

  // Viewport reference: pose(p, poseFromScene(charPose, p.prepared))
  const vp = posableOf(female.template, female.rig, female.skeleton)
  const vpInit = poseFromScene(charPose, vp.prepared)
  assert.equal(vpInit?.bones, null, 'only node:<index> present, no standard bones')
  pose(vp, vpInit)
  const vpLeftHand = vp.mapping.leftHand!.getWorldPosition(new Vector3())
  const restP = posableOf(female.template, female.rig, female.skeleton)
  pose(restP, null)
  const restLeftHand = restP.mapping.leftHand!.getWorldPosition(new Vector3())
  assert.ok(vpLeftHand.distanceTo(restLeftHand) > 0.1, 'node:<index> rotation actually moves leftHand')

  const out = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_f', { pose: charPose })]),
    models: { ccrv_f: female.model },
    template: female.template,
    sceneRevision: '10',
    request: {
      object_id: heroID,
      frozen_scene_revision: 10,
      base_pose: { mode: 'keep' },
      joint_mode: 'add',
      joints: { rightHand: { roll: 0 } },
    },
  })
  assert.deepEqual(out.pose, {}, 'zero-delta add produces empty patch')
  nearVec(new Vector3(...out.landmarks!.leftHand!), vpLeftHand, 1e-3, 'landmarks.leftHand matches viewport node:<index> pose')
})

test('P1-3: head_look_at_result is measured in world space AFTER Stage 4 + constraints (non-uniform scale & arm-coupled head constraint)', async () => {
  const female = await loadFixture('ubc_female')
  const heroID = 'sobj_hero00000000000001'
  const restP = posableOf(female.template, female.rig, female.skeleton)
  pose(restP, null)
  const restHead = restP.mapping.head!.getWorldPosition(new Vector3())

  // (a) Non-uniform scale [2, 1, 1] looking straight backward: world-space X stretch changes clamped world yaw from 100° to ~95.04°,
  //     so world yaw_error_deg must be ~84.96° (not unscaled 80°).
  const scaledChar = modelObj(heroID, 'ccrv_f', {
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [2, 1, 1] },
  })
  const scaledOut = solvePoseOnScene({
    scene: baseScene([scaledChar]),
    models: { ccrv_f: female.model },
    template: female.template,
    sceneRevision: '21',
    request: {
      object_id: heroID,
      frozen_scene_revision: 21,
      base_pose: { mode: 'keep' },
      head_look_at: { position: [restHead.x * 2, restHead.y, restHead.z - 3] },
    },
  })
  assert.equal(scaledOut.head_look_at_result?.clamped, true)
  assert.equal(scaledOut.head_look_at_result?.reached, false)
  // Independently replay scaledOut.pose on a fresh [2,1,1]-scaled Posable and compare actual world forward error.
  const scaledTarget = new Vector3(restHead.x * 2, restHead.y, restHead.z - 3)
  const verifyScaled = posableOf(female.template, female.rig, female.skeleton)
  verifyScaled.instance.root.scale.set(2, 1, 1)
  verifyScaled.instance.root.updateMatrixWorld(true)
  const scaledPose: Record<string, { rotation?: number[]; position?: number[] }> = {}
  for (const [k, v] of Object.entries(scaledOut.pose)) if (v) scaledPose[k] = v
  pose(verifyScaled, poseFromScene(scaledPose, verifyScaled.prepared))
  const sHeadNode = verifyScaled.mapping.head!
  const sHeadPos = sHeadNode.getWorldPosition(new Vector3())
  const sHeadToLocal = verifyScaled.prepared!.tPose.get('head')!.clone().invert().multiply(verifyScaled.prepared!.facing)
  const sFwdWorld = new Vector3(0, 0, 1).applyQuaternion(sHeadToLocal).transformDirection(sHeadNode.matrixWorld)
  const sUpHint = new Vector3(0, 1, 0).applyQuaternion(sHeadToLocal).transformDirection(sHeadNode.matrixWorld)
  const sUpWorld = sUpHint.clone().addScaledVector(sFwdWorld, -sUpHint.dot(sFwdWorld)).normalize()
  const sLeftWorld = new Vector3().crossVectors(sUpWorld, sFwdWorld).normalize()
  const sV = scaledTarget.clone().sub(sHeadPos)
  const sActualYawErr = (Math.atan2(sV.dot(sLeftWorld), sV.dot(sFwdWorld)) * 180) / Math.PI
  const sActualPitchErr = (-Math.atan2(sV.dot(sUpWorld), Math.hypot(sV.dot(sLeftWorld), sV.dot(sFwdWorld))) * 180) / Math.PI
  assert.ok(scaledOut.head_look_at_result!.yaw_error_deg > 83, `non-uniform [2,1,1] world yaw error should exceed unscaled ~80°, got ${scaledOut.head_look_at_result!.yaw_error_deg}°`)
  assert.ok(
    Math.abs(scaledOut.head_look_at_result!.yaw_error_deg - sActualYawErr) <= 0.1,
    `non-uniform [2,1,1] world yaw error want ${sActualYawErr.toFixed(2)}°, got ${scaledOut.head_look_at_result!.yaw_error_deg}°`,
  )
  assert.ok(Math.abs(scaledOut.head_look_at_result!.pitch_error_deg - sActualPitchErr) <= 0.1)

  // (b) Head coupled to rightUpperArm via VRM rotation constraint: Stage 4 IK moves rightUpperArm, pulling head off target!
  const constrainedRig = {
    humanoid: female.rig.humanoid,
    constraints: [{ kind: 'rotation' as const, node: female.rig.humanoid.head, source: female.rig.humanoid.rightUpperArm, weight: 1 }],
  }
  const constrainedModel = { ...female.model, rig: constrainedRig } as unknown as SceneModel
  const lookTarget: [number, number, number] = [restHead.x, restHead.y, restHead.z + 3]
  const coupledOut = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_c')]),
    models: { ccrv_c: constrainedModel },
    template: female.template,
    sceneRevision: '22',
    request: {
      object_id: heroID,
      frozen_scene_revision: 22,
      base_pose: { mode: 'keep' },
      head_look_at: { position: lookTarget },
      ik: [{ end: 'rightHand', position: [-0.15, 1.35, 0.35], pole_hint: 'back' }],
    },
  })

  // Replay final pose onto fresh constrained Posable and measure actual world head forward
  const verify = posableOf(female.template, constrainedRig, female.skeleton)
  const appliedPose: Record<string, { rotation?: number[]; position?: number[] }> = {}
  for (const [k, v] of Object.entries(coupledOut.pose)) if (v) appliedPose[k] = v
  pose(verify, poseFromScene(appliedPose, verify.prepared))
  const headNode = verify.mapping.head!
  const headPos = headNode.getWorldPosition(new Vector3())
  const headToLocal = verify.prepared!.tPose.get('head')!.clone().invert().multiply(verify.prepared!.facing)
  const fwdWorld = new Vector3(0, 0, 1).applyQuaternion(headToLocal).transformDirection(headNode.matrixWorld)
  const upHint = new Vector3(0, 1, 0).applyQuaternion(headToLocal).transformDirection(headNode.matrixWorld)
  const upWorld = upHint.clone().addScaledVector(fwdWorld, -upHint.dot(fwdWorld)).normalize()
  const leftWorld = new Vector3().crossVectors(upWorld, fwdWorld).normalize()
  const vWorld = new Vector3(...lookTarget).sub(headPos)
  const vx = vWorld.dot(leftWorld)
  const vy = vWorld.dot(upWorld)
  const vz = vWorld.dot(fwdWorld)
  const actualYawErr = (Math.atan2(vx, vz) * 180) / Math.PI
  const actualPitchErr = (-Math.atan2(vy, Math.hypot(vx, vz)) * 180) / Math.PI
  assert.ok(Math.hypot(actualYawErr, actualPitchErr) > 5, `arm constraint must deflect head off target, got yaw=${actualYawErr}, pitch=${actualPitchErr}`)
  assert.equal(coupledOut.head_look_at_result?.reached, false, 'post-Stage-4 constrained head is no longer on target')
  assert.ok(Math.abs(coupledOut.head_look_at_result!.yaw_error_deg - actualYawErr) <= 0.15)
  assert.ok(Math.abs(coupledOut.head_look_at_result!.pitch_error_deg - actualPitchErr) <= 0.15)
})

test('P1-4: hand gestures skip unmapped finger bones even when a descendant finger bone is mapped', async () => {
  const female = await loadFixture('ubc_female')
  const heroID = 'sobj_hero00000000000001'
  const partialHumanoid = { ...female.rig.humanoid }
  delete partialHumanoid.rightIndexIntermediate
  assert.ok(partialHumanoid.rightIndexProximal !== undefined && partialHumanoid.rightIndexDistal !== undefined)
  const partialModel = { ...female.model, rig: { humanoid: partialHumanoid } } as unknown as SceneModel

  const out = solvePoseOnScene({
    scene: baseScene([modelObj(heroID, 'ccrv_partial')]),
    models: { ccrv_partial: partialModel },
    template: female.template,
    sceneRevision: '23',
    request: {
      object_id: heroID,
      frozen_scene_revision: 23,
      base_pose: { mode: 'keep' },
      right_hand_pose: { fingers: { index: { curl: 1 } } },
    },
  })
  assert.ok(out.pose.rightIndexProximal?.rotation, 'mapped proximal written')
  assert.ok(out.pose.rightIndexDistal?.rotation, 'mapped distal written')
  assert.equal(out.pose.rightIndexIntermediate, undefined, 'unmapped intermediate finger bone MUST NOT be written')
})

test('P2-2: parseSolvePoseRequest strictly requires frozen_scene_revision and valid base_pose', () => {
  const valid = { object_id: 'sobj_hero', frozen_scene_revision: 14, base_pose: { mode: 'keep' } }
  assert.ok(parseSolvePoseRequest(valid))
  assert.equal(parseSolvePoseRequest({ object_id: 'sobj_hero', base_pose: { mode: 'keep' } }), null, 'missing frozen_scene_revision')
  assert.equal(parseSolvePoseRequest({ object_id: 'sobj_hero', frozen_scene_revision: -1, base_pose: { mode: 'keep' } }), null, 'negative frozen_scene_revision')
  assert.equal(parseSolvePoseRequest({ object_id: 'sobj_hero', frozen_scene_revision: 1.5, base_pose: { mode: 'keep' } }), null, 'non-integer frozen_scene_revision')
  assert.equal(parseSolvePoseRequest({ object_id: 'sobj_hero', frozen_scene_revision: 14 }), null, 'missing base_pose')
  assert.equal(parseSolvePoseRequest({ object_id: 'sobj_hero', frozen_scene_revision: 14, base_pose: { mode: 'bogus' } }), null, 'invalid base_pose.mode')
  assert.equal(parseSolvePoseRequest({ object_id: 'sobj_hero', frozen_scene_revision: 14, base_pose: { mode: 'asset' } }), null, 'asset without resolved_asset')
  assert.ok(
    parseSolvePoseRequest({
      object_id: 'sobj_hero',
      frozen_scene_revision: 14,
      base_pose: { mode: 'asset' },
      resolved_asset: { bones: {} },
    }),
  )
})

// --- 3. Task 4.3: GPU-less launcher.ts & SceneExecutor solve_pose ----------

const tick = () => new Promise((r) => setTimeout(r, 0))
const settle = async () => {
  for (let i = 0; i < 10; i++) await tick()
}

class FakeTicker implements Ticker {
  after = () => () => {}
  wait = () => new Promise<void>(() => {})
  every = (_ms: number, fn: () => void) => {
    this.beats.push(fn)
    return () => {
      this.stopped = true
    }
  }
  beats: (() => void)[] = []
  stopped = false
}

const makeJob = (
  id: string,
  kind: JobKind,
  request: Record<string, unknown> = { object_id: 'sobj_hero', frozen_scene_revision: 14, base_pose: { mode: 'keep' } },
): SceneJob => ({
  id,
  document_id: 'cwdoc_1',
  kind,
  request,
  attempt: 0,
  claim_token: 'tok_1',
  lease_until: '',
  deadline: '',
})

test('GPU-less launcher claims and runs pure-CPU solve_pose while leaving GPU jobs queued, and tablet ("none") claims nothing', async () => {
  const queue: SceneJob[] = [makeJob('csj_gpu', 'bake_model'), makeJob('csj_cpu', 'solve_pose')]
  const claimedKinds: JobKind[][] = []
  const ran: string[] = []
  const deps: LauncherDeps = {
    ticker: new FakeTicker(),
    probe: async () => false, // GPU probe failed
    recover: async () => false,
    load: async (): Promise<PageRunner> => ({
      run: async (job) => {
        ran.push(job.id)
      },
      dispose: () => {},
    }),
    api: {
      claim: async ({ kinds }) => {
        claimedKinds.push([...kinds])
        const idx = queue.findIndex((j) => kinds.includes(j.kind))
        return idx < 0 ? null : queue.splice(idx, 1)[0]
      },
      lease: async () => {},
      complete: async () => ({ job_id: 'x', state: 'failed', result: {} }),
    },
  }

  const launcher = new SceneJobLauncher(deps)
  launcher.start()
  await settle()

  assert.equal(launcher.store.getState().capable, false)
  assert.deepEqual(ran, ['csj_cpu'], 'pure-CPU solve_pose ran despite failed GPU probe')
  assert.deepEqual(queue.map((j) => j.id), ['csj_gpu'], 'GPU bake_model left untouched in queue')
  assert.ok(claimedKinds.length >= 2 && claimedKinds.every((ks) => ks.length === 1 && ks[0] === 'solve_pose'))

  // After deviceLost(), solve_pose still runs while GPU jobs wait for recovery
  const queue2: SceneJob[] = [makeJob('csj_render', 'render_view'), makeJob('csj_pose2', 'solve_pose')]
  const claimedKinds2: JobKind[][] = []
  const ran2: string[] = []
  let now = 0
  let canRecover = false
  const launcher2 = new SceneJobLauncher({
    ...deps,
    probe: async () => 'full',
    recover: async () => canRecover,
    now: () => now,
    load: async () => ({
      run: async (job) => {
        ran2.push(job.id)
      },
      dispose: () => {},
    }),
    api: {
      claim: async ({ kinds }) => {
        claimedKinds2.push([...kinds])
        const idx = queue2.findIndex((j) => kinds.includes(j.kind))
        return idx < 0 ? null : queue2.splice(idx, 1)[0]
      },
      lease: async () => {},
      complete: async () => ({ job_id: 'x', state: 'failed', result: {} }),
    },
  })
  launcher2.start()
  launcher2.deviceLost()
  await settle()
  assert.deepEqual(ran2, ['csj_pose2'])
  assert.deepEqual(queue2.map((j) => j.id), ['csj_render'])
  assert.ok(claimedKinds2.every((ks) => ks.length === 1 && ks[0] === 'solve_pose'))

  // Once recovered, GPU jobs resume with full pageJobKinds
  now = 20_000
  canRecover = true
  launcher2.poke()
  await settle()
  assert.deepEqual(ran2, ['csj_pose2', 'csj_render'])
  assert.deepEqual(claimedKinds2.at(-1), pageJobKinds)

  // Tablet / narrow window ('none') claims nothing at all
  const tabletClaims: JobKind[][] = []
  const tablet = new SceneJobLauncher({
    ...deps,
    probe: async () => 'none',
    api: {
      ...deps.api,
      claim: async ({ kinds }) => {
        tabletClaims.push([...kinds])
        return null
      },
    },
  })
  tablet.start()
  await settle()
  assert.equal(tabletClaims.length, 0)
  assert.equal(tablet.store.getState().capable, false)
  assert.deepEqual(cpuJobKinds, ['solve_pose'])
})

test('SceneExecutor runs solve_pose with zero uploads, maps SolvePoseError to solve_error, and aborts on lost lease', async () => {
  const completes: CompletePayload[] = []
  let uploads = 0
  let solveFn: (doc: string, req: SolvePoseRequest) => Promise<SolvePosePayload> = async () => ({
    scene_revision: '14',
    pose: { leftLowerArm: { rotation: [0, -0.258819, 0, 0.965926] } },
    clamped: [],
    landmarks: { hips: [0, 0.9, 0] },
  })
  let leaseErr: unknown = null
  const ticker = new FakeTicker()
  const deps: ExecutorDeps = {
    ticker,
    compile: async () => {
      throw new Error('unused')
    },
    thumbnail: async () => {
      throw new Error('unused')
    },
    upload: async () => {
      uploads++
      throw new Error('no uploads for solve_pose')
    },
    uploadExport: async () => {
      uploads++
      throw new Error('unused')
    },
    discard: async () => {},
    render: async () => {
      throw new Error('unused')
    },
    replaced: async () => null,
    exportImages: async () => {
      throw new Error('unused')
    },
    solvePose: (doc, req) => solveFn(doc, req),
    deviceLost: () => {},
    api: {
      claim: async () => null,
      lease: async () => {
        if (leaseErr) throw leaseErr
      },
      complete: async (_id, _op, _at, payload): Promise<Completion> => {
        completes.push(payload)
        return { job_id: 'csj_1', state: payload.outcome, result: {} }
      },
    },
  }

  // Success path
  const ok = await new SceneExecutor(deps).run(makeJob('csj_1', 'solve_pose'))
  assert.equal(ok.state, 'completed')
  assert.equal(uploads, 0)
  assert.equal(completes[0].outcome, 'succeeded')
  assert.equal(completes[0].solve_pose?.scene_revision, '14')

  // SolvePoseError maps to solve_error
  completes.length = 0
  solveFn = async () => {
    throw new SolvePoseError('骨架几何退化')
  }
  const fail = await new SceneExecutor(deps).run(makeJob('csj_2', 'solve_pose'))
  assert.equal(fail.state, 'completed')
  assert.deepEqual(completes[0].error, { code: 'solve_error', message: '骨架几何退化' })

  // Lost lease stops without reporting
  completes.length = 0
  let release!: (p: SolvePosePayload) => void
  solveFn = () => new Promise<SolvePosePayload>((r) => { release = r })
  const pending = new SceneExecutor(deps).run(makeJob('csj_3', 'solve_pose'))
  await tick()
  leaseErr = new ApiError(409, 'creative_state_conflict', '租约已失效')
  ticker.beats.at(-1)!()
  await tick()
  release({ scene_revision: '14', pose: {}, clamped: [] })
  assert.deepEqual(await pending, { state: 'lost' })
  assert.equal(completes.length, 0)
})

// --- 4. Task 4.4: agentScene.ts foreground & background evidence -----------

test('agentScene.ts handles pose_character foreground, background terminal task.result, unchanged, conflict, and global base edits', () => {
  assert.equal(sceneWriteTools.has('pose_character'), true)
  const doc = 'cwdoc_pose_doc'
  const hero = 'sobj_femaleHero0000000001'
  const at = '2026-12-03T08:15:00Z'
  const markers = [{ id: 'smk_1', name: '镜头 1', frame: 24, camera_object_id: 'sobj_cam' }]
  const entry: RunChange = { target: { kind: 'object', object_id: hero }, name: '女素体', change: 'modified', restore: null, blocked: null }

  const makeBlock = (id: string, task?: ToolTask): AgentBlock => ({
    id,
    run_id: 'car_1',
    ordinal: '1',
    revision: '2',
    payload_version: 1,
    hidden: false,
    type: 'tool',
    state: 'succeeded',
    started_at: at,
    finished_at: at,
    payload: { tool_key: 'pose_character', ...(task ? { task } : {}) },
  })
  const makeDetail = (id: string, args: Detail['arguments'], result: unknown): Detail => ({
    block_id: id,
    step_id: `step_${id}`,
    tool_key: 'pose_character',
    arguments: { document_id: doc, object_id: hero, ...args },
    result: JSON.stringify(result),
  })

  // 1) Foreground pose_character at frame 24 -> L1 jump-to-frame + bone focus
  const fgBlock = makeBlock('b_fg')
  const fgDetail = makeDetail('b_fg', { frame: 24 }, {
    status: 'succeeded',
    written_revision: 15,
    object_id: hero,
    frame: 24,
    applied_bones: ['head', 'neck', 'rightLowerArm', 'rightUpperArm'],
  })
  const fgEv = extractRunEvidence([fgBlock], new Map([['b_fg', fgDetail]]), doc, ['15'])
  const fgLoc = resolveEntryLocation(entry, fgEv, markers)
  assert.equal(fgLoc.level, 'L1')
  assert.equal(fgLoc.autoFrame, 24)
  assert.deepEqual(fgLoc.bones, ['head', 'neck', 'rightLowerArm', 'rightUpperArm'])
  assert.equal(fgLoc.touchedData, true)

  // 2) Background terminal task.result (detail still holds running placeholder) -> L1 jump-to-frame + bone focus
  const bgTask: ToolTask = {
    handle: 'cctask_pose',
    revision: '2',
    state: 'succeeded',
    mode: 'background',
    run_id: 'car_1',
    tool_key: 'pose_character',
    tool_step_id: 'b_bg',
    finished_at: at,
    result: {
      written_revision: 16,
      object_id: hero,
      frame: 24,
      applied_bones: ['leftUpperArm', 'rightHand'],
    },
  }
  const bgBlock = makeBlock('b_bg', bgTask)
  const bgDetail = makeDetail('b_bg', { frame: 24 }, { task_handle: bgTask.handle, state: 'running' })
  const bgEv = extractRunEvidence([bgBlock], new Map([['b_bg', bgDetail]]), doc, ['16'])
  const bgLoc = resolveEntryLocation(entry, bgEv, markers)
  assert.equal(bgLoc.level, 'L1')
  assert.equal(bgLoc.autoFrame, 24)
  assert.deepEqual(bgLoc.bones, ['leftUpperArm', 'rightHand'])

  // 3) Background non-terminal states yield zero evidence
  for (const state of ['running', 'failed', 'cancelled', 'expired'] as const) {
    const nonTerm = makeBlock('b_bg', { ...bgTask, state })
    assert.equal(extractRunEvidence([nonTerm], new Map([['b_bg', bgDetail]]), doc, ['16']).size, 0, state)
  }

  // 4) unchanged: true (no written_revision) is skipped cleanly without marking sibling evidence incomplete
  const unchangedBlock = makeBlock('b_noop')
  const unchangedDetail = makeDetail('b_noop', { frame: 24 }, {
    status: 'succeeded',
    unchanged: true,
    object_id: hero,
    frame: 24,
    applied_bones: [],
  })
  const mixedEv = extractRunEvidence([unchangedBlock, fgBlock], new Map([['b_noop', unchangedDetail], ['b_fg', fgDetail]]), doc, ['15'])
  assert.equal(mixedEv.get(hero)?.incomplete, false)
  assert.equal(resolveEntryLocation(entry, mixedEv, markers).level, 'L1')

  // 5) Base-pose edit (omitted frame) resolves to L2 with bone list & exact hips.position path only
  const baseBlock = makeBlock('b_base')
  const baseDetail = makeDetail('b_base', { hips_position: [0, -0.2, 0] }, {
    status: 'succeeded',
    written_revision: 17,
    object_id: hero,
    applied_bones: ['hips'],
  })
  const baseEv = extractRunEvidence([baseBlock], new Map([['b_base', baseDetail]]), doc, ['17'])
  const baseLoc = resolveEntryLocation(entry, baseEv, markers)
  assert.equal(baseLoc.level, 'L2')
  assert.equal(baseLoc.autoFrame, null)
  assert.deepEqual(baseLoc.bones, ['hips'])
  assert.deepEqual(baseLoc.paths, ['pose.hips.position'])

  // 6) P2-1 accurate L1 hips channel path cases (position-only, rotation-only, ambiguous asset/reset/both)
  const hipsPosBlock = makeBlock('b_hips_pos')
  const hipsPosDetail = makeDetail('b_hips_pos', { frame: 24, hips_position: [0, -0.2, 0] }, {
    status: 'succeeded',
    written_revision: 19,
    object_id: hero,
    frame: 24,
    applied_bones: ['hips'],
  })
  const hipsPosLoc = resolveEntryLocation(entry, extractRunEvidence([hipsPosBlock], new Map([['b_hips_pos', hipsPosDetail]]), doc, ['19']), markers)
  assert.equal(hipsPosLoc.level, 'L1')
  assert.equal(hipsPosLoc.autoFrame, 24)
  assert.deepEqual(hipsPosLoc.paths, ['pose.hips.position'])
  assert.deepEqual(hipsPosLoc.bones, ['hips'])

  const hipsRotBlock = makeBlock('b_hips_rot')
  const hipsRotDetail = makeDetail('b_hips_rot', { frame: 24, joints: { hips: { yaw: 20 } } }, {
    status: 'succeeded',
    written_revision: 20,
    object_id: hero,
    frame: 24,
    applied_bones: ['hips'],
  })
  const hipsRotLoc = resolveEntryLocation(entry, extractRunEvidence([hipsRotBlock], new Map([['b_hips_rot', hipsRotDetail]]), doc, ['20']), markers)
  assert.equal(hipsRotLoc.level, 'L1')
  assert.equal(hipsRotLoc.autoFrame, 24)
  assert.deepEqual(hipsRotLoc.paths, ['pose.hips.rotation'])
  assert.deepEqual(hipsRotLoc.bones, ['hips'])

  // Ambiguous: base_pose asset + applied_bones ['hips', 'leftUpperArm'] omits pose.hips.* while preserving both bones
  const hipsAssetBlock = makeBlock('b_hips_asset')
  const hipsAssetDetail = makeDetail(
    'b_hips_asset',
    { frame: 24, base_pose: { mode: 'asset', builtin_id: 'seated_relaxed@1' } },
    { status: 'succeeded', written_revision: 21, object_id: hero, frame: 24, applied_bones: ['hips', 'leftUpperArm'] },
  )
  const hipsAssetLoc = resolveEntryLocation(entry, extractRunEvidence([hipsAssetBlock], new Map([['b_hips_asset', hipsAssetDetail]]), doc, ['21']), markers)
  assert.equal(hipsAssetLoc.level, 'L1')
  assert.equal(hipsAssetLoc.autoFrame, 24)
  assert.deepEqual(hipsAssetLoc.paths, ['pose.leftUpperArm.rotation'])
  assert.deepEqual(hipsAssetLoc.bones, ['hips', 'leftUpperArm'])

  // Ambiguous: both hips_position and joints.hips -> omits pose.hips.* while keeping bones: ['hips'] and L1
  const hipsBothBlock = makeBlock('b_hips_both')
  const hipsBothDetail = makeDetail(
    'b_hips_both',
    { frame: 24, hips_position: [0, -0.1, 0], joints: { hips: { yaw: 15 } } },
    { status: 'succeeded', written_revision: 22, object_id: hero, frame: 24, applied_bones: ['hips'] },
  )
  const hipsBothLoc = resolveEntryLocation(entry, extractRunEvidence([hipsBothBlock], new Map([['b_hips_both', hipsBothDetail]]), doc, ['22']), markers)
  assert.equal(hipsBothLoc.level, 'L1')
  assert.equal(hipsBothLoc.autoFrame, 24)
  assert.deepEqual(hipsBothLoc.paths, [])
  assert.deepEqual(hipsBothLoc.bones, ['hips'])

  // 7) Conflict receipt is ignored
  const conflictBlock = makeBlock('b_conf')
  const conflictDetail = makeDetail('b_conf', { frame: 24 }, { status: 'conflict', revision: 18 })
  assert.equal(extractRunEvidence([conflictBlock], new Map([['b_conf', conflictDetail]]), doc, ['18']).size, 0)
})
