import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Quaternion, Vector3 } from 'three'
import type { Marker, SceneObject, SceneOperation } from '../src/creative-scene/api.ts'
import { parseModelGLB } from '../src/creative-scene/sandbox/gltf.ts'
import { instantiate, templateOf } from '../src/creative-scene/rig/template.ts'
import { pose, posable, poseFromScene, prepareTemplate, type Posable } from '../src/creative-scene/rig/pose.ts'
import { inRoot } from '../src/creative-scene/rig/retarget.ts'
import { copyBones, mirrorName, mismatch, pasteBones, pasteMirrored, type PoseTarget } from '../src/creative-scene/pose/clipboard.ts'
import { clearHipsOffset, clearRotations } from '../src/creative-scene/pose/clear.ts'
import { mergePose } from '../src/creative-scene/pose/stored.ts'
import { applyOps, type SceneState } from '../src/creative-scene/state/apply.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { deleteKeysAt, routeEdit } from '../src/creative-scene/timeline/keys.ts'
import { characterGLB, characters } from './fixtures/rig/glb.ts'
import type { Skeleton } from '../src/creative-scene/rig/humanoid.ts'

// scene-pose-mode task 4.4: copy, paste and mirrored paste of bones, Alt+R
// and Alt+G, and Alt+I on bones (design「复制、镜像粘贴与清除」, AC-4, AC-5).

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

const targetOf = (p: Posable): PoseTarget => ({ prepared: p.prepared, fingerprint: p.skeleton.fingerprint })
const turn = (x: number, y: number, z: number, angle: number) => new Quaternion().setFromAxisAngle(new Vector3(x, y, z).normalize(), angle).toArray() as number[]

/** Where bone b points, from its node to child's, in the model's standard space (its facing taken out). */
function pointing(p: Posable, b: string, child: string): Vector3 {
  const at = (k: string) => new Vector3().setFromMatrixPosition(inRoot(p.instance.root, p.mapping[k]!))
  return at(child).sub(at(b)).applyQuaternion(p.prepared!.facing.clone().invert()).normalize()
}

const chain: [string, string][] = [
  ['leftShoulder', 'leftUpperArm'],
  ['leftUpperArm', 'leftLowerArm'],
  ['leftLowerArm', 'leftHand'],
  ['leftUpperLeg', 'leftLowerLeg'],
  ['leftLowerLeg', 'leftFoot'],
]

test('mirrored paste: the left arm and leg copied land on the right, pointing as the left does in a mirror (bodies and Mixamo)', async () => {
  for (const name of ['ubc_female', 'ubc_male', 'xbot']) {
    const p = await instanceOf(name)
    const scene = {
      leftShoulder: { rotation: turn(0, 0, 1, 0.2) },
      leftUpperArm: { rotation: turn(0.3, 0.5, 1, 0.9) },
      leftLowerArm: { rotation: turn(0, 1, 0.2, -0.8) },
      leftUpperLeg: { rotation: turn(1, 0.2, 0.1, -0.6) },
      leftLowerLeg: { rotation: turn(1, 0, 0, 0.7) },
      hips: { position: [0.04, -0.05, 0.02] },
    }
    const c = copyBones(scene, Object.keys(scene), targetOf(p))!
    const r = pasteMirrored(c, targetOf(p))
    assert.ok(r && 'pose' in r)
    const pasted = r.pose
    assert.deepEqual(Object.keys(pasted).sort(), ['hips', 'rightLowerArm', 'rightLowerLeg', 'rightShoulder', 'rightUpperArm', 'rightUpperLeg'])
    assert.deepEqual(pasted.hips?.position, [-0.04, -0.05, 0.02], 'the hips across')
    pose(p, poseFromScene({ ...scene, ...pasted }, p.prepared))
    for (const [b, child] of chain) {
      const left = pointing(p, b, child)
      const right = pointing(p, mirrorName(b), mirrorName(child))
      const want = new Vector3(-left.x, left.y, left.z)
      assert.ok(right.distanceTo(want) < 2e-3, `${name} ${mirrorName(b)}: ${right.toArray()} vs ${want.toArray()}`)
    }
  }
})

test('the mirror goes through q_b = r_b · p_b: (x, −y, −z, w) between the sides, back by the target bone’s r', async () => {
  const p = await instanceOf('xbot')
  const q = turn(0.2, 0.7, -0.4, 1.1)
  const c = copyBones({ leftHand: { rotation: q } }, ['leftHand'], targetOf(p))!
  const out = (pasteMirrored(c, targetOf(p)) as { pose: Record<string, { rotation: number[] }> }).pose.rightHand.rotation
  const r = (b: string) => p.prepared!.restQ.get(b)!
  const qb = r('leftHand').clone().multiply(new Quaternion().fromArray(q))
  const want = r('rightHand').clone().invert().multiply(new Quaternion(qb.x, -qb.y, -qb.z, qb.w))
  assert.ok(Math.abs(Math.abs(new Quaternion().fromArray(out).dot(want)) - 1) < 1e-12)
  // A bone down the middle mirrors onto itself.
  assert.equal(mirrorName('spine'), 'spine')
  assert.equal(mirrorName('rightIndexDistal'), 'leftIndexDistal')
})

test('paste: the clipboard’s bones that are selected, on the same keys; humanoid and node keys never mix, node keys only within one skeleton', async () => {
  const body = await instanceOf('ubc_female')
  const robot = await instanceOf('robot_expressive', false)
  const c = copyBones({ leftUpperArm: { rotation: turn(0, 0, 1, 0.5) } }, ['leftUpperArm', 'head'], targetOf(body))!
  assert.deepEqual(c.bones.head, { rotation: [0, 0, 0, 1] }, 'a bone at rest is copied at rest')
  assert.deepEqual(pasteBones(c, ['head', 'neck'], targetOf(body)), { pose: { head: { rotation: [0, 0, 0, 1] } } })
  assert.equal(pasteBones(c, ['neck'], targetOf(body)), null)
  assert.deepEqual(pasteBones(c, ['head'], targetOf(robot)), { error: mismatch })
  assert.deepEqual(pasteMirrored(c, targetOf(robot)), { error: mismatch })
  const n = copyBones({ 'node:3': { rotation: turn(1, 0, 0, 0.3) } }, ['node:3'], targetOf(robot))!
  assert.deepEqual(pasteBones(n, ['node:3'], targetOf(robot)), { pose: { 'node:3': n.bones['node:3'] } })
  assert.deepEqual(pasteBones(n, ['node:3'], { prepared: null, fingerprint: 'other' }), { error: mismatch })
  assert.deepEqual(pasteBones(n, ['leftUpperArm'], targetOf(body)), { error: mismatch })
  assert.deepEqual(pasteMirrored(n, targetOf(robot)), { error: '镜像粘贴只用于人形角色' })
})

// Alt+R, Alt+G and Alt+I on a body in three shots.
const her = `sobj_${'2'.padStart(21, '0')}`
const shot = (n: number, frame: number): Marker => ({ id: `smk_${String(n).padStart(21, '0')}`, name: '', frame, camera_object_id: `sobj_${'1'.padStart(21, '0')}` })
const tilted = [0.258819, 0, 0, 0.965926]
const body = (extra: Partial<SceneObject> = {}): SceneObject => ({
  id: her,
  kind: 'model_instance',
  name: '',
  parent_id: null,
  order: 2,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  visible: true,
  locked: false,
  model: { builtin: 'body_female@1' },
  ...extra,
})
const state = (o: SceneObject, markers: Marker[] = []): SceneState => ({
  title: '场景',
  scene: {
    environment: { sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'clay' },
    timeline: { fps: 24, markers },
    objects: [o],
  },
})
const write = (s: SceneState, patch: NonNullable<ReturnType<typeof clearRotations>>, autoKey: boolean, frame = 10) => {
  const r = routeEdit(s.scene, [{ op: 'update_objects', updates: [{ object_id: her, pose: patch }] }], { frame, autoKey, unkeyed: {}, baseline: {} })
  return { ...r, after: applyOps(s, r.ops as SceneOperation[]) }
}

test('Alt+R without channels: the bones go, the hips keep their offset', () => {
  const o = body({ pose: { head: { rotation: tilted }, hips: { rotation: tilted, position: [0, 0.1, 0] } } })
  const patch = clearRotations(o, ['head', 'hips'])!
  assert.deepEqual(patch, { head: null, hips: { rotation: [0, 0, 0, 1] } })
  assert.deepEqual(mergePose(o.pose, patch), { hips: { position: [0, 0.1, 0] } })
  assert.deepEqual(write(state(o), patch, false).after.scene.objects[0].pose, { hips: { position: [0, 0.1, 0] } })
  // Alt+G the same way round; the hips not selected, nothing to clear.
  assert.deepEqual(clearHipsOffset(o, ['hips']), { hips: { position: [0, 0, 0] } })
  assert.deepEqual(clearHipsOffset(body({ pose: { hips: { position: [0, 0.1, 0] } } }), ['hips']), { hips: null })
  assert.equal(clearHipsOffset(o, ['head']), null)
  assert.equal(clearRotations(o, []), null)
})

test('Alt+R on a bone with a channel: a key at rest at the frame with auto keying, else changed and not keyed', () => {
  const s = state(body(), [shot(1, 0), shot(2, 10), shot(3, 20)])
  const keyed = write(s, { head: { rotation: tilted } }, true).after
  const patch = clearRotations(keyed.scene.objects[0], ['head'])!
  assert.deepEqual(patch, { head: null })
  const auto = write(keyed, patch, true).after
  assert.equal(evaluateAt(auto.scene, 10).objects[0].pose?.head, undefined, 'at rest in shot 2')
  assert.ok(auto.scene.objects[0].animation?.['pose.head.rotation'], 'the channel stays')
  const off = write(keyed, patch, false)
  assert.deepEqual(off.ops, [], 'nothing written')
  assert.deepEqual(off.unkeyed[her]?.['pose.head.rotation'], [0, 0, 0, 1], 'changed, not keyed')
})

test('Alt+I on bones takes the selected bones’ keys at the frame only', () => {
  const o = body({
    animation: {
      'pose.head.rotation': { keys: [{ frame: 5, value: tilted, interpolation: 'linear' }, { frame: 15, value: tilted, interpolation: 'linear' }] },
      'pose.neck.rotation': { keys: [{ frame: 5, value: tilted, interpolation: 'linear' }, { frame: 15, value: tilted, interpolation: 'linear' }] },
    },
  } as Partial<SceneObject>)
  const ops = deleteKeysAt(state(o).scene, [her], 5, ['pose.head.rotation'])!
  assert.deepEqual(ops, [{ op: 'update_objects', updates: [{ object_id: her, animation: { delete: [{ path: 'pose.head.rotation', frame: 5 }] } }] }])
})
