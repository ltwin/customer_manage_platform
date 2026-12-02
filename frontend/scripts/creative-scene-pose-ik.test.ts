import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Group, Quaternion, Vector3 } from 'three'
import type { Marker, SceneObject, SceneOperation } from '../src/creative-scene/api.ts'
import { parseModelGLB } from '../src/creative-scene/sandbox/gltf.ts'
import { instantiate, templateOf } from '../src/creative-scene/rig/template.ts'
import { pose, posable, poseFromScene, prepareTemplate } from '../src/creative-scene/rig/pose.ts'
import { quatIn } from '../src/creative-scene/rig/retarget.ts'
import { beginHips, beginIK, hipsValue, ikValues, solveTwoBone, twoBone } from '../src/creative-scene/pose/ik.ts'
import { keyPaths, withIK, type PoseMode } from '../src/creative-scene/pose/state.ts'
import { applyOps, type SceneState } from '../src/creative-scene/state/apply.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { insertKeys, routeEdit } from '../src/creative-scene/timeline/keys.ts'
import type { Evaluation } from '../src/creative-scene/transform/modal.ts'
import { characterGLB, characters } from './fixtures/rig/glb.ts'
import type { Skeleton } from '../src/creative-scene/rig/humanoid.ts'

// scene-pose-mode task 4.3: IK on hands and feet, the hips' move, and I
// taking the IK chain along (design「四肢 IK」, AC-3).

const vectors = JSON.parse(readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url), 'utf8')) as {
  skeletons: Record<string, Skeleton>
  cases: { name: string; rig: { humanoid: Record<string, number> } }[]
}

async function instanceOf(name: string) {
  const parsed = await parseModelGLB(characterGLB(characters[name], vectors.skeletons[name].joints[0].node))
  const t = templateOf(parsed.scene, parsed.nodes, parsed.identities)!
  const rig = { humanoid: vectors.cases.find((c) => c.name === `${name}: 穿刺①/素体检查的映射`)!.rig.humanoid }
  return posable(instantiate(t), rig, vectors.skeletons[name], prepareTemplate(t, rig))
}

/** The instance turned 90° about Y and scaled (1, 2, 0.5), under a group turned 40° about Z. */
async function placed(name = 'ubc_female') {
  const p = await instanceOf(name)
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

const moved = (move: Vector3) => ({ moves: [move], results: [], values: [], state: {} }) as unknown as Evaluation
const near = (a: Vector3, b: Vector3, eps: number, what: string) => assert.ok(a.distanceTo(b) < eps, `${what}: ${a.toArray()} vs ${b.toArray()}`)

// An arm bent at the elbow, in the XY plane, bent toward −Y.
const S = new Vector3(0, 0, 0)
const E = new Vector3(0.3, -0.1, 0)
const W = new Vector3(0.55, 0, 0)
const limb = () => twoBone(S, E, W, new Vector3(1, 0, 0))

test('reachable: the end lands on the target, the bones keep their lengths, the elbow stays in the bend plane on its side', () => {
  const c = limb()
  const target = new Vector3(0.35, 0.25, 0.1)
  const s = solveTwoBone(c, target)
  near(s.end, target, 1e-9, 'end on target')
  assert.ok(Math.abs(s.mid.distanceTo(S) - c.upper) < 1e-9)
  assert.ok(Math.abs(s.end.distanceTo(s.mid) - c.lower) < 1e-9)
  // The bend plane is swing-transported from the initial reach direction to dir.
  const dir0 = W.clone().sub(S).normalize()
  const dir = target.clone().normalize()
  const n = c.normal.clone().applyQuaternion(new Quaternion().setFromUnitVectors(dir0, dir)).normalize()
  assert.ok(Math.abs(s.mid.clone().sub(S).dot(n)) < 1e-9, 'the elbow in the transported plane')
  assert.ok(s.mid.clone().sub(S).dot(dir.clone().cross(n)) > 0, 'on the side it bent to')
  // The turns take the old bones to the new.
  near(E.clone().sub(S).applyQuaternion(s.upper), s.mid.clone().sub(S), 1e-9, 'upper turn')
  near(W.clone().sub(E).applyQuaternion(s.lower), s.end.clone().sub(s.mid), 1e-9, 'lower turn')
  // A move within the plane leaves the plane alone: no twist on either bone.
  const inPlane = solveTwoBone(c, new Vector3(0.4, 0.1, 0))
  near(c.normal.clone().applyQuaternion(inPlane.upper), c.normal, 1e-9, 'upper untwisted')
  near(c.normal.clone().applyQuaternion(inPlane.lower), c.normal, 1e-9, 'lower untwisted')
})

test('crossing ±c.normal stays continuous without flipping the elbow', () => {
  // Unit-length upper and lower bones bent in XY (normal = +Z); crossing ±Z must not jump √3 ≈ 1.732.
  const root = new Vector3(0, 0, 0)
  const mid = new Vector3(0.5, -Math.sqrt(3) / 2, 0)
  const end = new Vector3(1, 0, 0)
  const unitLimb = twoBone(root, mid, end, new Vector3(1, 0, 0))
  for (const z of [1, -1]) {
    const a = solveTwoBone(unitLimb, new Vector3(0.001, 0, z))
    const b = solveTwoBone(unitLimb, new Vector3(-0.001, 0, z))
    assert.ok(a.mid.distanceTo(b.mid) < 0.01, `elbow flipped across z=${z}: jump=${a.mid.distanceTo(b.mid)}`)
    assert.ok(Math.abs(a.mid.distanceTo(root) - 1) < 1e-9)
    assert.ok(Math.abs(b.end.distanceTo(b.mid) - 1) < 1e-9)
    near(a.end, new Vector3(0.001, 0, z), 1e-9, `end a at z=${z}`)
    near(b.end, new Vector3(-0.001, 0, z), 1e-9, `end b at z=${z}`)
  }
})

test('out of reach the limb stretches toward the target, just short of straight; near straight it does not jump', () => {
  const c = limb()
  const far = new Vector3(0, 2, 0)
  const s = solveTwoBone(c, far)
  near(s.end, new Vector3(0, c.upper + c.lower - 1e-4, 0), 1e-9, 'stretched toward the target')
  let last: Vector3 | null = null
  for (let d = c.upper + c.lower - 0.002; d < c.upper + c.lower + 0.002; d += 0.0001) {
    const mid = solveTwoBone(c, new Vector3(0, d, 0)).mid
    assert.ok(Number.isFinite(mid.x + mid.y + mid.z))
    if (last) assert.ok(mid.distanceTo(last) < 0.01, `the elbow jumps at ${d}: ${last.toArray()} → ${mid.toArray()}`)
    last = mid
  }
  // The target on the shoulder: folded as far as it goes, still a number.
  const folded = solveTwoBone(c, S.clone())
  assert.ok([folded.mid, folded.end].every((v) => Number.isFinite(v.x + v.y + v.z)))
  assert.ok(Math.abs(folded.end.distanceTo(S) - (Math.abs(c.upper - c.lower) + 1e-4)) < 1e-9)
  // A straight arm bends about its fallback axis.
  const straight = twoBone(S, new Vector3(0.3, 0, 0), new Vector3(0.6, 0, 0), new Vector3(0, 0, 1))
  assert.ok(Math.abs(Math.abs(straight.normal.z) - 1) < 1e-9)
  const bent = solveTwoBone(straight, new Vector3(0.4, 0, 0))
  assert.ok(Math.abs(bent.mid.z) < 1e-9, 'bent in the plane across the fallback')
})

test('the hand dragged on a turned, grouped, unevenly scaled instance: it reaches the target, the shoulder stays, the hand turns with the forearm', async () => {
  for (const name of ['ubc_female', 'xbot', 'vrm1_twist']) await dragHand(name)
})

async function dragHand(name: string) {
  const p = await placed(name)
  const scene = { leftLowerArm: { rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.6).toArray() as number[] } }
  const posing = poseFromScene(scene, p.prepared)
  pose(p, posing)
  p.instance.root.updateWorldMatrix(true, true)
  const hand = p.mapping.leftHand!
  const shoulder = p.mapping.leftUpperArm!.getWorldPosition(new Vector3())
  const start = hand.getWorldPosition(new Vector3())
  const onForearm = quatIn(p.instance.root, p.mapping.leftLowerArm!).invert().multiply(quatIn(p.instance.root, hand))
  const begun = beginIK('sobj_x', p, posing, 'leftHand')!
  assert.deepEqual(begun.edit.keys, ['leftUpperArm', 'leftLowerArm'])
  // Toward the shoulder and a little up: within reach however the instance is scaled.
  const move = shoulder.clone().sub(start).multiplyScalar(0.3).add(new Vector3(0, 0.02, 0))
  const v = ikValues(begun.edit, moved(move))
  assert.deepEqual(Object.keys(v).sort(), ['leftLowerArm', 'leftUpperArm'], 'only the two bones of the limb')
  pose(p, poseFromScene({ leftUpperArm: { rotation: v.leftUpperArm }, leftLowerArm: { rotation: v.leftLowerArm } }, p.prepared))
  p.instance.root.updateWorldMatrix(true, true)
  near(hand.getWorldPosition(new Vector3()), start.clone().add(move), 1e-5, `${name}: the hand on the target`)
  near(p.mapping.leftUpperArm!.getWorldPosition(new Vector3()), shoulder, 1e-6, 'the shoulder stays')
  const now = quatIn(p.instance.root, p.mapping.leftLowerArm!).invert().multiply(quatIn(p.instance.root, hand))
  assert.ok(Math.abs(Math.abs(now.dot(onForearm)) - 1) < 1e-9, 'the hand keeps its rotation on the forearm')
  // No move writes what was there.
  const none = ikValues(begun.edit, moved(new Vector3()))
  const at = (x: number[] | undefined) => new Quaternion(...((x ?? [0, 0, 0, 1]) as [number, number, number, number]))
  assert.ok(Math.abs(Math.abs(at(none.leftLowerArm).dot(at(scene.leftLowerArm.rotation))) - 1) < 1e-9)
  assert.ok(Math.abs(Math.abs(at(none.leftUpperArm).w) - 1) < 1e-6)
  // A bone that is no hand or foot has no IK.
  assert.equal(beginIK('sobj_x', p, posing, 'leftUpperArm'), null)
}

test('the hips follow the drag as far on screen as the pointer went, turned and scaled as the instance is', async () => {
  for (const name of ['ubc_female', 'xbot']) {
    const p = await placed(name)
    const posing = poseFromScene({ hips: { position: [0, 0.05, 0] } }, p.prepared)
    pose(p, posing)
    p.instance.root.updateWorldMatrix(true, true)
    const hips = p.mapping.hips!
    const start = hips.getWorldPosition(new Vector3())
    const begun = beginHips('sobj_x', p, posing)!
    const move = new Vector3(0.1, -0.03, 0.2)
    const offset = hipsValue(begun.edit, moved(move))
    pose(p, poseFromScene({ hips: { position: offset } }, p.prepared))
    p.instance.root.updateWorldMatrix(true, true)
    near(hips.getWorldPosition(new Vector3()), start.clone().add(move), 1e-6, `${name}: the hips moved by the drag`)
  }
})

// I after an IK drag with auto keying off (design「按 I 时带上 IK 链」).
const her = `sobj_${'2'.padStart(21, '0')}`
const shot = (n: number, frame: number): Marker => ({ id: `smk_${String(n).padStart(21, '0')}`, name: '', frame, camera_object_id: `sobj_${'1'.padStart(21, '0')}` })
const body: SceneObject = {
  id: her,
  kind: 'model_instance',
  name: '',
  parent_id: null,
  order: 2,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  visible: true,
  locked: false,
  model: { builtin: 'body_female@1' },
}
const state = (): SceneState => ({
  title: '场景',
  scene: {
    environment: { sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'clay' },
    timeline: { fps: 24, markers: [shot(1, 0), shot(2, 10), shot(3, 20)] },
    objects: [body],
  },
})

test('a hand dragged at frame 10 and keyed with I keys frame 10 only and restores base pose', () => {
  const s = state()
  const bent = { leftUpperArm: { rotation: [0, 0, 0.258819, 0.965926] }, leftLowerArm: { rotation: [0, 0.382683, 0, 0.92388] } }
  const ik = routeEdit(s.scene, [{ op: 'update_objects', updates: [{ object_id: her, pose: bent }] }], { frame: 10, autoKey: false, unkeyed: {}, baseline: {} })
  const dragged = applyOps(s, ik.ops as SceneOperation[])
  // The hand selected, the IK record of its drag kept.
  const pm: PoseMode = withIK({ objectID: her, selected: ['leftHand'] }, 'leftHand', Object.keys(bent))
  const pending = (path: string) => ik.baseline[her]?.[path] !== undefined || ik.unkeyed[her]?.[path] !== undefined
  const paths = keyPaths(pm, pending)
  assert.deepEqual(paths, ['pose.leftHand.rotation', 'pose.leftUpperArm.rotation', 'pose.leftLowerArm.rotation'])
  const keyed = insertKeys(dragged.scene, [her], { frame: 10, unkeyed: ik.unkeyed, baseline: ik.baseline }, paths)
  const after = applyOps(dragged, keyed.ops as SceneOperation[])
  const at = (f: number) => evaluateAt(after.scene, f).objects[0].pose ?? {}
  // Decoupled: I writes only frame 10 (zero auto-anchors at shots 0/20) and restores stored base pose to rest.
  assert.equal(after.scene.objects[0].pose, undefined, 'base pose restored to rest')
  for (const path of ['pose.leftUpperArm.rotation', 'pose.leftLowerArm.rotation']) {
    assert.deepEqual(after.scene.objects[0].animation?.[path]?.keys.map((k) => k.frame), [10], `${path} only keyed at frame 10`)
  }
  assert.deepEqual(at(10).leftUpperArm, bent.leftUpperArm)
  assert.deepEqual(at(10).leftLowerArm, bent.leftLowerArm)
  // Keyed now, the chain is no longer pending: a second I keys the hand alone.
  assert.deepEqual(keyPaths(pm, () => false), ['pose.leftHand.rotation'])
  // The hips selected key their offset too.
  assert.deepEqual(keyPaths({ objectID: her, selected: ['hips'] }, () => true), ['pose.hips.rotation', 'pose.hips.position'])
})
