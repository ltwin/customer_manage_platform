import { framePoseThumbnailCamera, withPoseThumbnailScene } from '../src/creative-scene/library/poseThumbnail.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { modelParts } from '../src/creative-scene/models/cache.ts'
import { parseModelGLB } from '../src/creative-scene/sandbox/gltf.ts'
import { inspect } from '../src/creative-scene/sandbox/inspect.ts'
import { staticGeometries } from '../src/creative-scene/rig/skin.ts'
import { Box3, Color, Group, Mesh, MeshStandardMaterial, Object3D, OrthographicCamera, PerspectiveCamera, Quaternion, Vector3 } from 'three'
import { builtinPose, builtinPoseCategories, builtinPoses, filterBuiltinPoses } from '../src/creative-scene/pose/builtin.ts'
import {
  checkPoseCompatibility, computePosePatch, extractPoseAsset, formatBuiltinPoseJSON,
  mergePoseAssetBones, removePoseAssetBones, type PoseAsset, type PoseTarget,
} from '../src/creative-scene/pose/library.ts'
import { mergePose, type PosePatch } from '../src/creative-scene/pose/stored.ts'
import { ApiError } from '../src/api/transport.ts'
import type { CommandReceipt, Scene, SceneDocument, SceneObject } from '../src/creative-scene/api.ts'
import { defaultHips, defaultPoseScope, type PoseCapture } from '../src/creative-scene/pose/capture.ts'
import { poseWriteAttempt, type PoseReplayEnvelope } from '../src/creative-scene/pose/api.ts'
import { blendSessionFailure, clampBlendFactor, poseFieldsDrifted, type BlendContext } from '../src/creative-scene/pose/shelfGesture.ts'
import { applyOps, contentUnit, withoutNoops, type WireOp } from '../src/creative-scene/state/apply.ts'
import {
  applyDraftDeltas, createEditorStore, diffDraftDeltas, emptyDraftHistory, evictedCoupledIDs, pendingPosePaths, pushDraftHistory, settleCoupledDraft,
  type DraftHistory, type EditorUI,
} from '../src/creative-scene/state/sceneStore.ts'
import { SceneSession, type FailureLike, type Transport } from '../src/creative-scene/state/sync.ts'
import { UndoStack } from '../src/creative-scene/state/undo.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { insertKeys, routeEdit } from '../src/creative-scene/timeline/keys.ts'
import { posableOf, pose, poseFromScene } from '../src/creative-scene/rig/pose.ts'
import { apply, prepare, turn } from '../src/creative-scene/rig/retarget.ts'

const fingerprint = 's1-0123456789abcdef'

function person(leg = 0.85, facing = new Quaternion(), arm = 0, omit: string[] = []) {
  const parent = new Group()
  const root = new Group()
  parent.add(root)
  const rig = new Group()
  rig.quaternion.copy(facing)
  root.add(rig)
  const mapping: Record<string, Object3D> = {}
  function joint(key: string, pos: number[], parent = rig) {
    const node = new Object3D()
    node.position.fromArray(pos)
    parent.add(node)
    if (!omit.includes(key)) mapping[key] = node
    return node
  }
  joint('hips', [0, leg, 0])
  joint('head', [0, leg + 0.7, 0])
  joint('leftFoot', [0.1, 0, 0])
  joint('rightFoot', [-0.1, leg * 0.1, 0])
  const left = joint('leftUpperArm', [0.2, leg + 0.5, 0])
  left.quaternion.copy(turn([0, 0, 1], arm))
  joint('leftLowerArm', [0.3, 0, 0], left)
  joint('rightUpperArm', [-0.2, leg + 0.5, 0])
  parent.rotation.set(0.3, 0.6, 1)
  parent.scale.set(2, 3, 4)
  root.rotation.set(1, 0.2, 0.4)
  root.scale.set(3, 5, 7)
  const prepared = prepare(root, mapping)!
  const nodes = new Map(Object.values(mapping).map((node, index) => [index, node]))
  const joints = [...nodes.keys()].map((node) => ({ node, parent: null, name: '' }))
  const target: PoseTarget = { rig: { prepared, mapping, instance: { nodes }, skeleton: { joints, fingerprint }, constrained: new Set() } }
  return { root, mapping, prepared, target }
}

const humanoid = (bones: PoseAsset['bones'], leg_length_m?: number): PoseAsset =>
  ({ rig_kind: 'humanoid', bones, leg_length_m })

function closeRotation(a: Quaternion, b: Quaternion) {
  const error = 2 * Math.acos(Math.min(1, Math.abs(a.clone().normalize().dot(b.clone().normalize()))))
  assert.ok(error * 180 / Math.PI < 1e-3, String(error))
}

test('rest leg length ignores root and parent transforms, follows facing and requires both mapped feet', () => {
  assert.equal(person().prepared.legLengthM, 0.85)
  assert.equal(person(1.234567, turn([1, 1, 1], 77)).prepared.legLengthM, 1.23457)
  const oneFoot = person(1, new Quaternion(), 0, ['leftFoot'])
  assert.equal(oneFoot.prepared.legLengthM, null)
  assert.equal(extractPoseAsset(oneFoot.target, { scope: 'all' })?.leg_length_m, undefined)
  assert.equal(person(1, new Quaternion(), 0, ['rightFoot']).prepared.legLengthM, null)
  assert.equal(person(1, new Quaternion(), 0, ['leftFoot', 'rightFoot']).prepared.legLengthM, null)
  assert.equal(person(0.049).prepared.legLengthM, null)
  assert.equal(person(5.001).prepared.legLengthM, null)
  assert.equal(person(0.05).prepared.legLengthM, 0.05)
  assert.equal(person(5).prepared.legLengthM, 5)
})

test('extraction and application preserve normalized rotations and limb direction across different rest angles, size and facing', () => {
  const source = person(0.88, new Quaternion(), -25)
  const target = person(1.12, turn([0, 1, 0], 120), -46)
  const shown = { leftUpperArm: { rotation: turn([1, 2, 3], 71).toArray() } }
  const asset = extractPoseAsset({ ...source.target, pose: shown }, { scope: 'all' })
  assert.ok(asset)
  const patch = computePosePatch(asset, target.target, { t: 1 })
  const from = poseFromScene(shown, source.prepared)!
  const to = poseFromScene(mergePose(undefined, patch.patch), target.prepared)!
  closeRotation(from.bones!.leftUpperArm!, to.bones!.leftUpperArm!)
  for (const [character, q] of [[source, from], [target, to]] as const)
    apply(character.prepared, character.root, character.mapping, q.bones!)
  function worldDirection({ root, mapping, prepared }: typeof source) {
    // Align both characters to stage +Z as the editor does when placing a front-facing model.
    root.parent!.rotation.set(0, 0, 0)
    root.parent!.scale.setScalar(1)
    root.quaternion.copy(prepared.facing).invert()
    root.scale.setScalar(1)
    const at = mapping.leftUpperArm.getWorldPosition(new Vector3())
    return mapping.leftLowerArm.getWorldPosition(new Vector3()).sub(at).normalize()
  }
  assert.ok(worldDirection(source).distanceTo(worldDirection(target)) < 1e-5)
  const roundTrip = extractPoseAsset({ ...target.target, pose: mergePose(undefined, patch.patch) }, { scope: 'all' })!
  closeRotation(new Quaternion().fromArray(roundTrip.bones.leftUpperArm.rotation!), from.bones!.leftUpperArm!)
})

test('extraction distinguishes rotation and hips offset intent for all three scopes', () => {
  const { target } = person()
  const posed = { ...target, pose: { hips: { position: [0.03, 0, -0] } } }
  assert.deepEqual(extractPoseAsset(posed, { scope: 'selected', selectedBones: ['hips'] })?.bones, { hips: { rotation: [0, 0, 0, 1] } })
  assert.deepEqual(extractPoseAsset(posed, { scope: 'modified' })?.bones, { hips: { position: [0.03, 0, 0] } })
  assert.equal(extractPoseAsset(target, { scope: 'modified' }), null)
  assert.deepEqual(extractPoseAsset(target, { scope: 'all' })?.bones.hips, { rotation: [0, 0, 0, 1], position: [0, 0, 0] })
  assert.deepEqual(extractPoseAsset(posed, { scope: 'all' })?.bones.hips, { rotation: [0, 0, 0, 1], position: [0.03, 0, 0] })
  assert.equal(extractPoseAsset(posed, { scope: 'all', includeHipsPosition: false })?.bones.hips.position, undefined)
  assert.equal(extractPoseAsset(posed, { scope: 'modified', includeHipsPosition: false }), null)
})

test('capture defaults follow selection, edits, and full-body hips inclusion', () => {
  const target = person().target
  const capture: PoseCapture = {
    name: '角色', target, selectedBones: [], source: {}, render: async () => new Blob(),
  }
  assert.equal(defaultPoseScope(capture), 'all')
  assert.equal(defaultHips(capture, 'all'), true)
  assert.equal(defaultPoseScope({ ...capture, selectedBones: ['hips'] }), 'selected')
  assert.equal(defaultHips({ ...capture, selectedBones: ['hips'] }, 'selected'), false)
  const posed = { ...capture, target: { ...target, pose: { hips: { position: [0.04, 0, 0] } } } }
  assert.equal(defaultPoseScope(posed), 'modified')
  assert.equal(defaultHips(posed, 'modified'), true)
  assert.equal(defaultHips({ ...posed, selectedBones: ['leftUpperArm'] }, 'selected'), false)
  const robotRig = { ...target.rig!, prepared: null }
  assert.equal(defaultHips({ ...capture, target: { rig: robotRig } }, 'all'), false)
})

test('zero blend writes nothing, shortest arc ignores quaternion sign, and half turns extrapolate deterministically', () => {
  const { target, prepared } = person()
  const input = { ...target, pose: { hips: { rotation: turn([0, 1, 0], 20).toArray(), position: [7, 0, 0] } } }
  const before = structuredClone(input.pose)
  const rest = prepared.restQ.get('hips')!.toArray()
  for (const sign of [1, -1]) {
    const goal = humanoid({ hips: { rotation: turn([0, 1, 0], 200).toArray().map((x) => sign * x) } })
    assert.deepEqual(computePosePatch(goal, input, { t: 0 }).patch, {})
    const blend = (t: number) => {
      const hips = computePosePatch(goal, input, { t }).patch.hips!
      assert.equal(hips.position, undefined)
      return new Quaternion().fromArray(hips.rotation!)
    }
    closeRotation(blend(0.5), turn([0, 1, 0], 110))
    closeRotation(blend(-2), turn([0, 1, 0], -340))
    closeRotation(blend(2), turn([0, 1, 0], 380))
  }
  const goal = humanoid({ hips: { rotation: turn([0, 1, 0], 80).toArray() } })
  closeRotation(new Quaternion().fromArray(computePosePatch(goal, input, { t: -2 }).patch.hips!.rotation!), turn([0, 1, 0], -100))
  closeRotation(new Quaternion().fromArray(computePosePatch(goal, input, { t: 2 }).patch.hips!.rotation!), turn([0, 1, 0], 140))
  assert.deepEqual(input.pose, before)
  assert.deepEqual(prepared.restQ.get('hips')!.toArray(), rest)
})

test('hips offsets scale with clamped ratios, mirror, and linearly extrapolate', () => {
  const scale = (targetLeg: number, sourceLeg?: number, t = 1) =>
    computePosePatch(humanoid({ hips: { position: [1, 2, 0] } }, sourceLeg),
      { ...person(targetLeg).target, pose: { hips: { position: [1, 0, 0] } } }, { t, mirror: true }).patch.hips
  assert.deepEqual(scale(5, 0.05), { position: [-5, 10, 0] })
  assert.deepEqual(scale(0.1, 5), { position: [-0.2, 0.4, 0] })
  assert.deepEqual(scale(1, undefined, -2), { position: [5, -4, 0] })
  assert.deepEqual(scale(1, 1, 2), { position: [-3, 4, 0] })
})

test('compatibility follows mirrored selection and reports constrained and unmapped leaves', () => {
  const { target } = person()
  const asset = humanoid({ leftUpperArm: { rotation: [0, 0.6, 0, 0.8] } })
  const selectedBones = ['rightUpperArm']
  assert.equal(checkPoseCompatibility(asset, target, { selectedBones }).compatible, false)
  assert.equal(checkPoseCompatibility(asset, target, { selectedBones, mirror: true }).affectedBones, 1)
  const patch = computePosePatch(asset, target, { t: 1, selectedBones, mirror: true })
  assert.deepEqual(patch.changedBones, selectedBones)
  closeRotation(new Quaternion().fromArray(patch.patch.rightUpperArm!.rotation!), new Quaternion(0, -0.6, 0, 0.8))
  const finger = humanoid({ leftIndexDistal: { rotation: [0, 0, 0, 1] } })
  const missing = computePosePatch(finger, target, { t: 1 })
  assert.deepEqual(missing.skippedUnmapped, ['leftIndexDistal'])
  assert.match(missing.noEffectReason!, /未映射/)
  const constrained = { rig: { ...target.rig!, constrained: new Set([4]) } }
  assert.deepEqual(computePosePatch(asset, constrained, { t: 1 }).skippedConstrained, ['leftUpperArm'])
  assert.equal(checkPoseCompatibility(humanoid({ upperChest: { rotation: [0, 0, 0, 1] } }), target).compatible, true)
  for (const flag of ['locked', 'hidden', 'loading']) {
    assert.equal(checkPoseCompatibility(asset, { ...target, [flag]: true }).compatible, false)
  }
  assert.equal(checkPoseCompatibility(asset, { rig: null, locked: true }).reason, '这个物件已锁定')
  assert.equal(checkPoseCompatibility(asset, { rig: null, hidden: true }).reason, '这个物件已隐藏')
  assert.equal(checkPoseCompatibility(asset, { rig: null }).reason, '这个物件没有可用骨架')
})

test('non-humanoid assets require every node to be a joint and the exact valid fingerprint', () => {
  const { target } = person()
  const rig = { ...target.rig!, prepared: null, skeleton: { fingerprint, joints: [{ node: 0, parent: null, name: '' }] } }
  const robot = { rig }
  const asset: PoseAsset = { rig_kind: 'skeleton', skeleton_fingerprint: fingerprint, bones: { 'node:0': { rotation: [0, 0, 0, 1] } } }
  assert.equal(checkPoseCompatibility(asset, robot).compatible, true)
  assert.deepEqual(extractPoseAsset(robot, { scope: 'all', includeHipsPosition: true }), asset)
  assert.equal(checkPoseCompatibility(asset, robot, { mirror: true }).compatible, false)
  for (const id of ['s1-0123456789abcdeF', 's1-ffffffffffffffff', '0123456789abcdef']) {
    assert.equal(checkPoseCompatibility({ ...asset, skeleton_fingerprint: id }, robot).compatible, false)
  }
  assert.ok(rig.instance.nodes.has(1))
  assert.equal(checkPoseCompatibility({ ...asset, bones: { ...asset.bones, 'node:1': asset.bones['node:0'] } }, robot).compatible, false)
})

test('merge uses the original leg basis, removal cannot empty the asset, and export writes a catalog entry', () => {
  const original = humanoid({ hips: { rotation: [0, 0, 0, 1], position: [0, 0, 0] }, spine: { rotation: [0, 0, 0, 1] } }, 0.8)
  const merged = mergePoseAssetBones(original, humanoid({ hips: { position: [1, 0, 0] } }, 0.4))
  assert.equal(merged.leg_length_m, 0.8)
  assert.deepEqual(merged.bones.hips, { ...original.bones.hips, position: [2, 0, 0] })
  assert.deepEqual(original.bones.hips.position, [0, 0, 0])
  assert.equal(removePoseAssetBones(merged, ['hips', 'spine']).error, '至少保留一根骨骼')
  assert.throws(() => mergePoseAssetBones(original, humanoid({ hips: { position: [0.2, 0, 0] } })), /腿长基准/)
  const removed = removePoseAssetBones(merged, ['spine']).pose!
  const meta = { id: 'example@1', label: '测试姿态', category: 'stand', tags: ['基础'], source: { author: 'Platform', license: 'CC0' } }
  assert.deepEqual(JSON.parse(formatBuiltinPoseJSON(removed, meta)), { ...meta, rig_kind: 'humanoid', leg_length_m: 0.8, bones: { hips: merged.bones.hips } })
})

test('catalog preserves the six originals and adds the complete Cosplay collection', () => {
  assert.equal(builtinPoses.length,109)
  assert.equal(filterBuiltinPoses('', 'cosplay').length,103)
  assert.ok(filterBuiltinPoses('来势 持剑', 'cosplay').some(p=>p.label==='迎锋'))
  assert.deepEqual(builtinPoses.slice(0,6).map((p) => p.id), ['natural_stand@1', 'hand_on_hip@1', 'look_back@1', 'walk_stride@1', 'seated_relaxed@1', 'fist_right@1'])
  assert.deepEqual(builtinPoseCategories.map((c) => c.id), ['stand', 'sit', 'action', 'hand', 'portrait', 'cosplay'])
  assert.deepEqual(filterBuiltinPoses('人像 回眸', 'portrait').map((p) => p.id), ['look_back@1'])
  assert.deepEqual(filterBuiltinPoses('relaxed', 'stand').map((p) => p.id), ['natural_stand@1'])
  assert.ok(Object.keys(builtinPose('fist_right@1')!.bones).every((key) => /^right(Thumb|Index|Middle|Ring|Little)/.test(key)))
})

test('square thumbnails preserve framed cameras and reframe tiny, clipped and behind-camera poses in both projections', () => {
  const box = new Box3(new Vector3(-0.2, -0.5, -0.1), new Vector3(0.2, 0.5, 0.1))
  const perspective = new PerspectiveCamera(50, 2, 0.2, 1000)
  const ortho = new OrthographicCamera(-2, 2, 1, -1, 0.2, 1000)
  for (const camera of [perspective, ortho]) {
    camera.position.set(0, 0, 2)
    const frozen = framePoseThumbnailCamera(box, camera)
    assert.notEqual(frozen, camera)
    assert.deepEqual(frozen.position.toArray(), camera.position.toArray())
    const scenarios = [
      new Vector3(0, 0, 3), // Behind the viewport camera.
      new Vector3(0, 0, 1.85), // Straddling the near clip plane.
      new Vector3(3, 0, 0), // Outside the square crop.
      new Vector3(0, 0, -10), // Too far away for a perspective viewport.
    ]
    for (const offset of scenarios) {
      const distant = box.clone().translate(offset)
      const framed = framePoseThumbnailCamera(distant, camera)
      closeRotation(framed.quaternion, camera.quaternion)
      const points = [distant.min, distant.max].map((point) => point.clone().project(framed))
      for (const point of points) assert.ok(Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1)
      if (offset.z !== -10 || camera === perspective)
        assert.ok(Math.abs((points[1].y - points[0].y) / 2 - 0.78) < 0.06)
    }
    assert.deepEqual(camera.position.toArray(), [0, 0, 2])
  }
})

test('white model rendering isolates the active instance and releases held geometry when drawing fails', async (t) => {
  const bytes = readFileSync(new URL('../../backend/internal/creativeglb/testdata/skinned-turned-root.glb', import.meta.url))
  const glb = Uint8Array.from(bytes).buffer
  const manifest = inspect(glb)
  const parts = modelParts(await parseModelGLB(glb))
  const template = parts.skeleton!.template
  const active = posableOf(template, undefined, manifest.skeleton)
  const joint = manifest.skeleton!.joints[0].node
  const key = `node:${joint}`
  const shown = { [key]: { rotation: turn([1, 0, 0], 30).toArray() } }
  pose(active, poseFromScene(shown, null))
  const activeBefore = active.instance.nodes.get(joint)!.quaternion.toArray()
  const materialBefore = active.instance.skinned[0].mesh.material
  const release = t.mock.method(staticGeometries, 'release')
  await assert.rejects(withPoseThumbnailScene({
    modelKey: 'pose-thumbnail-fixture',
    parts,
    manifest,
    evaluatedPose: { [key]: { rotation: turn([1, 0, 0], 75).toArray() } },
    boneKeys: [key],
  }, async (scene) => {
    assert.ok(scene.background instanceof Color)
    assert.equal(scene.background.getHexString(), '17181c')
    const meshes: Mesh[] = []
    scene.traverse((node) => { if (node instanceof Mesh) meshes.push(node) })
    assert.ok(meshes.length > 0)
    assert.ok(meshes.every((mesh) => mesh.material instanceof MeshStandardMaterial && mesh.material.color.getHexString() === 'd8dce2'))
    assert.deepEqual(active.instance.nodes.get(joint)!.quaternion.toArray(), activeBefore)
    throw new Error('draw failed')
  }), { message: 'draw failed' })
  assert.equal(release.mock.callCount(), template.skinned.length)
  assert.equal(active.instance.skinned[0].mesh.material, materialBefore)
  assert.deepEqual(active.instance.nodes.get(joint)!.quaternion.toArray(), activeBefore)
})

const actorID = 'sobj_000000000000000000001'
const hipsRotation = 'pose.hips.rotation'
const armRotation = 'pose.leftUpperArm.rotation'
const hipsPosition = 'pose.hips.position'
const turnHips = { rotation: [0, 0.6, 0, 0.8] }
const turnArm = { rotation: [0.6, 0, 0, 0.8] }
const offset = [0.12, 0, 0]

function animatedActor(keyed: boolean): SceneObject {
  return {
    id: actorID, name: '角色', kind: 'model_instance', parent_id: null, order: 1,
    model: { builtin: 'body_female@1' }, visible: true, locked: false,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    pose: { hips: { position: offset } },
    ...(keyed && { animation: { [hipsRotation]: { keys: [{ frame: 0, value: [0, 0, 0, 1] }] } } }),
  }
}

function poseScene(keyed: boolean): Scene {
  return {
    environment: {
      sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, preset: 'clear' },
      ambient: { color: '#ffffff', intensity: 0.4 }, fog: null,
    },
    render: { mode: 'clay' },
    timeline: { fps: 24, markers: [{ id: 'shot_a', name: '', frame: 0, camera_object_id: '' }] },
    objects: [animatedActor(keyed)],
  }
}

function poseOp(pose: PosePatch): WireOp[] {
  return [{ op: 'update_objects', updates: [{ object_id: actorID, pose }] }]
}

function routePose(scene: Scene, state: EditorUI, pose: PosePatch) {
  const routed = routeEdit(scene, poseOp(pose), { ...state, poseBaseWithoutChannel: true })
  return { ...routed, ops: withoutNoops(routed.ops, { scene, title: '' }) }
}

function poseFields(scene: Scene) {
  return scene.objects.find((object) => object.id === actorID)?.pose
}

test('a rotation-only pose routes a keyed field to the draft and leaves the base pose and hip offset intact', () => {
  const scene = poseScene(true)
  const editor = createEditorStore('mouse').getState()
  const routed = routePose(scene, editor, { hips: turnHips })
  assert.deepEqual(routed.ops, [])
  assert.deepEqual(routed.unkeyed, { [actorID]: { [hipsRotation]: turnHips.rotation } })
  const after = { ...editor, unkeyed: routed.unkeyed, baseline: routed.baseline }
  const history = diffDraftDeltas(editor, after)
  const undone = { ...after, ...applyDraftDeltas(after, history, 'undo', scene) }
  const redone = { ...undone, ...applyDraftDeltas(undone, history, 'redo', scene) }
  assert.deepEqual(undone.unkeyed, {})
  assert.deepEqual(redone.unkeyed, routed.unkeyed)
  assert.deepEqual(poseFields(scene), { hips: { position: offset } })
  const state = { ...after, baseline: { [actorID]: { [armRotation]: [0, 0, 0, 1], visible: true } } }
  assert.deepEqual(pendingPosePaths(actorID, state), [hipsRotation, armRotation])
  const insert = insertKeys(scene, [actorID], state, pendingPosePaths(actorID, state)).ops
  const written = insert.flatMap((op) => op.op === 'update_objects' ?
    op.updates.flatMap((update) => update.animation?.set?.map(({ path }) => path) ?? []) : [])
  assert.ok(written.includes(hipsRotation))
  assert.ok(!written.includes(hipsPosition))
})

test('auto-key keys pose bones at current frame identically with 0 or N shots without mutating base or auto-anchoring', () => {
  const baseScene = poseScene(true)
  const zeroShotScene: Scene = { ...baseScene, timeline: { fps: 24, markers: [] } }
  const multiShotScene: Scene = {
    ...baseScene,
    timeline: {
      fps: 24,
      markers: [
        { id: 'shot_1', name: '1', frame: 0, camera_object_id: '' },
        { id: 'shot_2', name: '2', frame: 30, camera_object_id: '' },
        { id: 'shot_3', name: '3', frame: 60, camera_object_id: '' },
      ],
    },
  }
  const state = { ...createEditorStore('mouse').getState(), frame: 30, autoKey: true }
  const routed = routePose(multiShotScene, state, { hips: turnHips, leftUpperArm: turnArm })
  const routedZero = routePose(zeroShotScene, state, { hips: turnHips, leftUpperArm: turnArm })
  assert.deepEqual(routed.ops, routedZero.ops, '0-shot and N-shot auto-key emit identical ops')
  assert.equal(routed.unkeyed, state.unkeyed)
  const op = routed.ops[0]
  assert.equal(op.op, 'update_objects')
  const written = op.updates[0].animation?.set ?? []
  assert.deepEqual(written.map(({ path, frame }) => [path, frame]).sort(), [[hipsRotation, 30], [armRotation, 30]].sort())
  const applied = applyOps({ scene: multiShotScene, title: '' }, routed.ops).scene
  assert.equal(poseFields(applied)?.leftUpperArm, undefined, 'base pose stays untouched')
  assert.deepEqual(evaluateAt(applied, 30).objects[0].pose?.hips?.rotation, turnHips.rotation)
  assert.deepEqual(evaluateAt(applied, 30).objects[0].pose?.leftUpperArm?.rotation, turnArm.rotation)
  // hips already had an explicit key at frame 0, so frame 0 keeps rest; leftUpperArm has a single key at frame 30.
  assert.deepEqual(evaluateAt(applied, 0).objects[0].pose?.hips?.rotation ?? [0, 0, 0, 1], [0, 0, 0, 1])
  assert.deepEqual(applied.objects[0].animation?.[armRotation]?.keys.map((k) => k.frame), [30])
})

async function poseSession(scene: Scene) {
  const requests: { resolve(value: CommandReceipt): void; reject(reason: FailureLike): void }[] = []
  const unit = contentUnit(actorID)
  const doc: SceneDocument = {
    id: 'scene_poses', type_key: 'scene', title: '', scene, models: {}, images: {}, revision: '1',
    unit_revs: { timeline: '1', objects: '1', [unit]: '1' },
    content_revision_id: 'rev_1', trashed_at: null, created_at: '', updated_at: '',
  }
  const transport: Transport = {
    read: async () => doc,
    command: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
  }
  const session = new SceneSession(doc.id, transport, {
    now: () => 0, setTimeout: () => null, clearTimeout: () => {}, online: () => true, hidden: () => false,
  })
  await session.start()
  const undo = new UndoStack(session)
  let editor = createEditorStore('mouse').getState()
  let history: DraftHistory = emptyDraftHistory()
  undo.onCoupledStep((id, event) => {
    const result = settleCoupledDraft(history, id, event, editor, session.state.view!.scene)
    history = result.history
    editor = { ...editor, ...result.patch }
  })
  return {
    session, undo, requests,
    get editor() { return editor },
    get history() { return history },
    apply(pose: PosePatch, coupledID?: string, limit = 60) {
      const routed = routePose(session.state.view!.scene, editor, pose)
      const order = coupledID ? undo.allocateOrder() : undefined
      if (coupledID) {
        const after = { ...editor, unkeyed: routed.unkeyed, baseline: routed.baseline }
        const prev = history
        history = pushDraftHistory(prev, '套用姿态', order!, diffDraftDeltas(editor, after, true), limit, coupledID)
        for (const evicted of evictedCoupledIDs(prev, history)) undo.forgetCoupled(evicted)
        editor = after
      }
      return session.edit(routed.ops, '套用姿态', { ...(coupledID && { id: coupledID, coupledID, historyOrder: order }) })
    },
    editAnotherDraft(value = 0.6, limit = 60) {
      const next = { ...editor, unkeyed: { ...editor.unkeyed, [actorID]: { ...editor.unkeyed[actorID], [hipsPosition]: [value, 0, 0] } } }
      const prev = history
      history = pushDraftHistory(prev, '另外一处修改', undo.allocateOrder(), diffDraftDeltas(editor, next), limit)
      for (const evicted of evictedCoupledIDs(prev, history)) undo.forgetCoupled(evicted)
      undo.clearRedo()
      editor = next
    },
    async confirm(revision: number) {
      requests.at(-1)!.resolve({ revision: String(revision), changed_units: [unit], annotated_units: [], removed_units: [], reset_required: false })
      await new Promise((resolve) => setImmediate(resolve))
    },
    currentPose: () => poseFields(session.state.view!.scene),
  }
}

test('a pose with no channels has one server undo and one redo', async () => {
  const rig = await poseSession(poseScene(false))
  assert.ok(rig.apply({ hips: turnHips }))
  await rig.confirm(2)
  assert.deepEqual(rig.currentPose(), { hips: { ...turnHips, position: offset } })
  assert.equal(rig.undo.undo(), 'sent')
  assert.deepEqual(rig.currentPose(), { hips: { position: offset } })
  await rig.confirm(3)
  assert.equal(rig.undo.redo(), 'sent')
  await rig.confirm(4)
  assert.deepEqual(rig.currentPose(), { hips: { ...turnHips, position: offset } })
  assert.deepEqual(rig.editor.unkeyed, {})
})

test('one mixed pose undo and redo move both halves with one coordinated order', async () => {
  const rig = await poseSession(poseScene(true))
  assert.ok(rig.apply({ hips: turnHips, leftUpperArm: turnArm }, 'mixed'))
  assert.equal(rig.history.undo[0].coupledID, 'mixed')
  assert.equal(rig.history.undo[0].order, rig.undo.latestUndoOrder())
  await rig.confirm(2)
  assert.deepEqual(rig.currentPose(), { hips: { position: offset }, leftUpperArm: turnArm })
  assert.deepEqual(rig.editor.unkeyed[actorID], { [hipsRotation]: turnHips.rotation })
  assert.equal(rig.undo.undo(), 'sent')
  assert.deepEqual(rig.currentPose(), { hips: { position: offset } })
  assert.deepEqual(rig.editor.unkeyed, {})
  assert.deepEqual(rig.editor.baseline, {})
  await rig.confirm(3)
  assert.equal(rig.history.redo[0].order, rig.undo.earliestRedoOrder())
  assert.equal(rig.undo.redo(), 'sent')
  await rig.confirm(4)
  assert.deepEqual(rig.currentPose(), { hips: { position: offset }, leftUpperArm: turnArm })
  assert.deepEqual(rig.editor.unkeyed[actorID], { [hipsRotation]: turnHips.rotation })
})

test('a refused server write rolls back its draft and baseline and creates no undo half-step', async () => {
  const rig = await poseSession(poseScene(true))
  rig.apply({ hips: turnHips, leftUpperArm: turnArm }, 'refused')
  rig.requests[0].reject({ status: 400, code: 'validation_failed', message: '无法套用姿态' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(rig.currentPose(), { hips: { position: offset } })
  assert.deepEqual(rig.editor.unkeyed, {})
  assert.deepEqual(rig.editor.baseline, {})
  assert.deepEqual(rig.history, { undo: [], redo: [] })
  assert.equal(rig.undo.latestUndoOrder(), null)
})

test('an unsent cancelled pose rolls back its paired draft without sending the base edit', async () => {
  const rig = await poseSession(poseScene(true))
  rig.session.setDragging(true)
  // Hold the first write in flight so the coupled write stays unsent.
  assert.ok(rig.session.edit([{ op: 'set_timeline', timeline: { fps: 25 } }], '变更帧率'))
  const pending = rig.apply({ hips: turnHips, leftUpperArm: turnArm }, 'cancelled')
  assert.ok(pending)
  assert.equal(rig.undo.undo(), 'cancelled')
  assert.equal(rig.requests.length, 1)
  assert.deepEqual(rig.editor.unkeyed, {})
  assert.deepEqual(rig.history.undo, [])
})

test('a refused coupled undo restores the draft and keeps both halves available to undo again', async () => {
  const rig = await poseSession(poseScene(true))
  rig.apply({ hips: turnHips, leftUpperArm: turnArm }, 'undo-refused')
  await rig.confirm(2)
  assert.equal(rig.undo.undo(), 'sent')
  rig.editAnotherDraft()
  rig.requests[1].reject({ status: 400, code: 'validation_failed', message: '无法恢复姿态' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(rig.currentPose(), { hips: { position: offset }, leftUpperArm: turnArm })
  assert.deepEqual(rig.editor.unkeyed[actorID], { [hipsRotation]: turnHips.rotation, [hipsPosition]: [0.6, 0, 0] })
  assert.equal(rig.history.undo[0].order, rig.undo.latestUndoOrder())
  assert.equal(rig.history.undo.at(-1)?.label, '另外一处修改')
})

test('pose write attempts replay the exact identity and stage ID until an explicit 409 upload refusal', async () => {
  const staged: boolean[] = []
  const sent: PoseReplayEnvelope[] = []
  const attempt = poseWriteAttempt(async (body) => {
    sent.push(body)
    if (sent.length === 1) throw new TypeError('连接中断')
    if (sent.length === 2) throw new ApiError(503, 'internal', '请求结果未知')
    if (sent.length === 3) throw new ApiError(409, 'creative_upload_unavailable', '暂存已过期')
    return 'ok'
  }, async (renew) => {
    staged.push(renew)
    return `upload-${staged.length}`
  })
  await assert.rejects(attempt.run(), /连接中断/)
  await assert.rejects(attempt.run(), /请求结果未知/)
  assert.deepEqual(staged, [false])
  assert.equal(await attempt.run(), 'ok')
  assert.strictEqual(sent[0], sent[1])
  assert.strictEqual(sent[1], sent[2])
  assert.notEqual(sent[3].operationId, sent[0].operationId)
  assert.notEqual(sent[3].clientCreatedAt, sent[0].clientCreatedAt)
  assert.equal(sent[3].thumbnailUploadId, 'upload-2')
  assert.deepEqual(staged, [false, true])
})

test('pose write attempts do not freeze on stage failure and preserve replay envelope on 401/403 after unknown outcome', async () => {
  const stageFail = poseWriteAttempt(async () => 'never', async () => { throw new Error('渲染失败') })
  await assert.rejects(stageFail.run(), /渲染失败/)
  assert.equal(stageFail.pendingReplay, false)
  assert.equal(stageFail.refused, false)
  assert.equal(stageFail.stagedThumbnail, undefined)

  const refused = poseWriteAttempt(async () => { throw new ApiError(400, 'validation_failed', '名称不合法') }, async () => 'staged-1')
  await assert.rejects(refused.run(), /名称不合法/)
  assert.equal(refused.refused, true)
  assert.equal(refused.pendingReplay, false)
  assert.equal(refused.stagedThumbnail, 'staged-1')

  const seen: PoseReplayEnvelope[] = []
  const authAfterTimeout = poseWriteAttempt(async (env) => {
    seen.push(env)
    if (seen.length === 1) throw new TypeError('连接中断')
    if (seen.length === 2) throw new ApiError(401, 'unauthorized', '登录已过期')
    return 'replayed'
  }, async () => 'staged-2')
  await assert.rejects(authAfterTimeout.run(), /连接中断/)
  assert.equal(authAfterTimeout.pendingReplay, true)
  await assert.rejects(authAfterTimeout.run(), /登录已过期/)
  assert.equal(authAfterTimeout.refused, false)
  assert.equal(authAfterTimeout.pendingReplay, true)
  assert.equal(await authAfterTimeout.run(), 'replayed')
  assert.strictEqual(seen[0], seen[1])
  assert.strictEqual(seen[1], seen[2])
})

test('blend session detects concurrent remote drift on affected bones while allowing unrelated edits', () => {
  const { target } = person()
  const asset = humanoid({ leftUpperArm: { rotation: turn([0, 0, 1], 45).toArray() } })
  const baseContext = (pose?: PoseTarget['pose']): BlendContext => ({
    documentID: 'doc_1', objectID: actorID, modelKey: 'builtin:body_female@1',
    frame: 0, selectedBones: [], autoKey: false,
    target: { ...target, pose },
  })
  const frozen = baseContext({ leftUpperArm: { rotation: [0, 0, 0, 1] } })
  // Unrelated bone edit (head) does not invalidate an arm blend.
  assert.equal(blendSessionFailure(asset, frozen, baseContext({ head: { rotation: [0, 0.6, 0, 0.8] } }), { blocked: false, mirror: false }), null)
  // Remote edit to the affected arm triggers drift cancellation.
  assert.equal(blendSessionFailure(asset, frozen, baseContext({ leftUpperArm: { rotation: [0, 0.6, 0, 0.8] } }), { blocked: false, mirror: false }), 'drift')
  // Mirrored blend checks the mirrored target bone (rightUpperArm) instead.
  assert.equal(blendSessionFailure(asset, frozen, baseContext({ leftUpperArm: { rotation: [0, 0.6, 0, 0.8] } }), { blocked: false, mirror: true }), null)
  assert.equal(blendSessionFailure(asset, frozen, baseContext({ rightUpperArm: { rotation: [0, 0.6, 0, 0.8] } }), { blocked: false, mirror: true }), 'drift')
  // Frame change triggers context cancellation.
  assert.equal(blendSessionFailure(asset, frozen, { ...frozen, frame: 30 }, { blocked: false, mirror: false }), 'context')
  assert.equal(clampBlendFactor(1.4, false), 1)
  assert.equal(clampBlendFactor(-0.5, false), 0)
  assert.equal(clampBlendFactor(-2.5, true), -2)
  assert.equal(clampBlendFactor(2.4, true), 2)
  assert.equal(poseFieldsDrifted({ leftUpperArm: { rotation: [0, 0.6, 0, 0.8] } }, undefined, undefined), false)
})

test('coupled history cap eviction keeps unconfirmed rollback intact and forgets evicted confirmed server steps', async () => {
  // Unconfirmed write evicted by subsequent local drafts still rolls back cleanly on server refusal.
  const unconfirmed = await poseSession(poseScene(true))
  unconfirmed.apply({ hips: turnHips, leftUpperArm: turnArm }, 'evict-unconfirmed', 2)
  unconfirmed.editAnotherDraft(0.2, 2)
  unconfirmed.editAnotherDraft(0.4, 2)
  assert.equal(unconfirmed.history.undo.some((step) => step.coupledID === 'evict-unconfirmed'), false)
  unconfirmed.requests[0].reject({ status: 400, code: 'validation_failed', message: '拒绝' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(unconfirmed.editor.unkeyed[actorID]?.[hipsRotation], undefined)
  assert.deepEqual(unconfirmed.editor.unkeyed[actorID]?.[hipsPosition], [0.4, 0, 0])

  // Confirmed coupled step evicted by cap drops its server half too so undo cannot split them.
  const confirmed = await poseSession(poseScene(true))
  confirmed.apply({ hips: turnHips, leftUpperArm: turnArm }, 'evict-confirmed', 2)
  await confirmed.confirm(2)
  confirmed.editAnotherDraft(0.2, 2)
  confirmed.editAnotherDraft(0.4, 2)
  assert.equal(confirmed.undo.latestUndoOrder(), null)
  assert.equal(confirmed.undo.undo(), 'empty')
})

test('rejecting an invalidated in-flight coupled redo rolls back its draft without resurrecting cleared redo history', async () => {
  const rig = await poseSession(poseScene(true))
  rig.apply({ hips: turnHips, leftUpperArm: turnArm }, 'redo-invalidated')
  await rig.confirm(2)
  assert.equal(rig.undo.undo(), 'sent')
  await rig.confirm(3)
  assert.equal(rig.undo.redo(), 'sent')
  assert.deepEqual(rig.editor.unkeyed[actorID], { [hipsRotation]: turnHips.rotation })
  // A new edit invalidates the redo branch while the coupled redo is still in flight.
  rig.editAnotherDraft(0.7)
  assert.equal(rig.undo.canRedo, false)
  assert.equal(rig.history.redo.length, 0)
  // Server rejects the stale in-flight redo.
  rig.requests[2].reject({ status: 409, code: 'conflict', message: '冲突' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(rig.undo.canRedo, false)
  assert.equal(rig.history.redo.length, 0)
  assert.equal(rig.editor.unkeyed[actorID]?.[hipsRotation], undefined)
  assert.deepEqual(rig.editor.unkeyed[actorID]?.[hipsPosition], [0.7, 0, 0])
})
