import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Uint8BufferAttribute,
  Vector3,
} from 'three'
import type { CommandReceipt, EvaluatedScene, SceneDocument, SceneObject } from '../src/creative-scene/api.ts'
import { primitiveGeometry } from '../src/creative-scene/builtins/geometry.ts'
import { visibilityOp } from '../src/creative-scene/editing.ts'
import { faceEditBlock } from '../src/creative-scene/faceEdit/state.ts'
import { rebaseReparent, rebaseReplace, type ReplaceObjectsOp } from '../src/creative-scene/grouping.ts'
import { sceneBounds } from '../src/creative-scene/host/framing.ts'
import { invertSelection, pickableIn, selectAll, selectParent, type Selection } from '../src/creative-scene/input/selection.ts'
import { bakeMergeToGLB, type SourceModelData } from '../src/creative-scene/merge/bake.ts'
import { buildMergeReplacement, checkMergeSurvivorShear, collectMergePlan, localUnderNoShear, stillValidForMerge } from '../src/creative-scene/merge/plan.ts'
import { modesFor } from '../src/creative-scene/modes/modes.ts'
import { modelParts, type ModelParts, type SceneModel } from '../src/creative-scene/models/cache.ts'
import { topologyOf } from '../src/creative-scene/models/faces.ts'
import { isImported, isMerged, isStaticModel } from '../src/creative-scene/models/generator.ts'
import { lockedAncestorOf, lockedIn, shownIn } from '../src/creative-scene/objects/shadowBudget.ts'
import { softShadowsIn } from '../src/creative-scene/render/engines.ts'
import { expandByPieces } from '../src/creative-scene/render/pieces.ts'
import { parseModelGLB } from '../src/creative-scene/sandbox/gltf.ts'
import { inspect } from '../src/creative-scene/sandbox/inspect.ts'
import { applyOps, localRevision, withModelRevisions, type SceneState, type WireOp } from '../src/creative-scene/state/apply.ts'
import { changedUnits, mapModelIDs, removedUnits, touchedUnits, type Intent } from '../src/creative-scene/state/intents.ts'
import { tabAvailability } from '../src/creative-scene/state/sceneStore.ts'
import { SceneSession, type Clock, type FailureLike, type Transport } from '../src/creative-scene/state/sync.ts'
import { UndoStack } from '../src/creative-scene/state/undo.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { modelInfo, modelRows } from '../src/creative-canvas/viewer/modelInfo.ts'

// Node polyfill for GLTFExporter binary blob readback (matches creative-scene-import.test.ts).
;(globalThis as { FileReader?: unknown }).FileReader ??= class {
  result: ArrayBuffer | string | null = null
  onloadend: (() => void) | null = null
  readAsArrayBuffer(blob: Blob) {
    void blob.arrayBuffer().then((r) => {
      this.result = r
      this.onloadend?.()
    })
  }
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((r) => {
      this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(r).toString('base64')}`
      this.onloadend?.()
    })
  }
}

const sid = (n: number) => `sobj_${String(n).padStart(21, '0')}`
const identity = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }
const at = (x = 0, y = 0, z = 0) => ({ position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })

const obj = (n: number, kind: SceneObject['kind'], parent: string | null = null, order = n, extra: Partial<SceneObject> = {}): SceneObject => ({
  id: sid(n),
  kind,
  name: `物件${n}`,
  parent_id: parent,
  order,
  transform: identity,
  visible: true,
  locked: false,
  ...extra,
})

const box = (n: number, parent: string | null = null, order = n, extra: Partial<SceneObject> = {}) =>
  obj(n, 'primitive', parent, order, { primitive: { builtin: 'box@1', params: { width: 1, height: 1, depth: 1 } }, ...extra })

const group = (n: number, parent: string | null = null, order = n, extra: Partial<SceneObject> = {}) =>
  obj(n, 'group', parent, order, extra)

const lightObj = (n: number, parent: string | null = null, order = n, extra: Partial<SceneObject> = {}) =>
  obj(n, 'light', parent, order, {
    light: { type: 'spot', color: '#ffffff', intensity: 40, cast_shadow: true, distance: 10, decay: 2, angle: 0.4, penumbra: 0.2, radius_m: 0.2 },
    ...extra,
  })

const modelObj = (n: number, rev: string, parent: string | null = null, order = n, extra: Partial<SceneObject> = {}) =>
  obj(n, 'model_instance', parent, order, { model: { content_revision_id: rev }, material_slots: {}, ...extra })

const sceneState = (objects: SceneObject[]): SceneState => ({
  title: '场景',
  scene: {
    environment: { sky: { kind: 'color', color: '#111111' }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'lit', engine: 'workbench' },
    objects,
  },
})

const sel = (nums: number[], active = nums.at(-1)): Selection => ({
  selected: nums.map(sid),
  active: active !== undefined ? sid(active) : null,
})

const simpleManifest = { bounds: { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }, triangles: 12, slots: [{ id: 'body', hint: '漆面' }], parts: [], anchors: [] }

const mergedSummary = (count: number): SceneModel => ({
  content_id: 'ccnt_merged',
  usable: true,
  manifest: simpleManifest,
  generator: { language: 'merged', mount: 'floor' },
  name_hint: '桌子',
  faces: null,
  merge: { source_count: count },
})

const staticImportedSummary: SceneModel = {
  content_id: 'ccnt_imp',
  usable: true,
  manifest: simpleManifest,
  generator: { language: 'imported', mount: 'floor' },
  name_hint: '导入件',
  faces: null,
}

const codeSummary: SceneModel = {
  content_id: 'ccnt_code',
  usable: true,
  manifest: simpleManifest,
  generator: {
    language: 'three-module',
    contract_version: 1,
    lib_version: 1,
    code: 'export default 1',
    code_sha256: 'sha256-code',
    params_schema: {},
    params: {},
    mount: 'floor',
  },
  name_hint: '代码件',
  faces: null,
}

const skinnedSummary: SceneModel = {
  ...staticImportedSummary,
  manifest: {
    ...simpleManifest,
    skeleton: { joints: [{ node: 0, name: 'hips', parent: null }], fingerprint: 's1-abcdef0123456789' },
  },
}

// --- 1. Cascading visibility, cascading lock, selection, framing, softShadows, pieces ---

test('shownIn / lockedIn / lockedAncestorOf / pickableIn cascade uniformly across arbitrary parents', () => {
  const objects = [
    box(1, null, 0, { visible: false, name: '桌' }),
    box(2, sid(1), 0, { visible: true, name: '盘' }),
    box(3, sid(2), 0, { visible: true, name: '杯' }),
    box(4, null, 1, { locked: true, name: '锁桌' }),
    box(5, sid(4), 0, { locked: false, name: '锁盘' }),
    box(6, sid(5), 0, { locked: false, name: '锁杯' }),
    box(7, null, 2, { visible: true, locked: false, name: '自由件' }),
  ]
  const shown = shownIn(objects)
  const locked = lockedIn(objects)
  const pickable = pickableIn(objects)

  assert.equal(shown(sid(1)), false)
  assert.equal(shown(sid(2)), false)
  assert.equal(shown(sid(3)), false)
  assert.equal(shown(sid(4)), true)
  assert.equal(shown(sid(6)), true)

  assert.equal(locked(sid(4)), true)
  assert.equal(locked(sid(5)), true)
  assert.equal(locked(sid(6)), true)
  assert.equal(locked(sid(7)), false)
  assert.equal(lockedAncestorOf(objects, sid(4)), null, 'self is not an ancestor')
  assert.equal(lockedAncestorOf(objects, sid(6))?.id, sid(4))

  assert.equal(pickable(sid(3)), false, 'hidden ancestor blocks pick')
  assert.equal(pickable(sid(6)), false, 'locked ancestor blocks pick')
  assert.equal(pickable(sid(7)), true)

  assert.deepEqual(selectAll(objects, sel([])).selected, [sid(7)])
  assert.deepEqual(invertSelection(objects, sel([7])).selected, [])
  assert.deepEqual(invertSelection(objects, sel([])).selected, [sid(7)])

  // Mode / faceEdit / tabAvailability honor effective inherited locked & shown state.
  const riggedChild = modelObj(8, 'ccrv_rig', sid(4), 1)
  assert.deepEqual(modesFor(riggedChild, skinnedSummary, false), ['object', 'pose'])
  assert.deepEqual(modesFor(riggedChild, skinnedSummary, true), ['object'])
  assert.equal(tabAvailability(riggedChild, skinnedSummary, null, false).pose.enabled, true)
  assert.equal(tabAvailability(riggedChild, skinnedSummary, null, true).pose.enabled, false)
  assert.equal(faceEditBlock(objects[5], true, undefined, { shown: true, locked: true }), '物件已锁定，解锁后才能面编辑')
  assert.equal(faceEditBlock(objects[2], true, undefined, { shown: false, locked: false }), '物件已隐藏，显示后才能面编辑')
})

test('expandByPieces skips hidden subtrees; softShadowsIn & sceneBounds respect shownIn', () => {
  const root = new Group()
  root.visible = false
  const child = new Mesh(new BoxGeometry(2, 2, 2), new MeshStandardMaterial())
  child.visible = true
  child.position.set(10, 0, 0)
  root.add(child)
  const bounds = expandByPieces(new Box3(), root)
  assert.equal(bounds.isEmpty(), true, 'hidden parent skips child mesh bounds')
  child.geometry.dispose()
  ;(child.material as MeshStandardMaterial).dispose()

  const hiddenParent = box(1, null, 0, { visible: false, transform: at(20, 0, 0) })
  const childBox = box(2, sid(1), 0, { visible: true, transform: at(0, 0, 0) })
  const childLight = lightObj(3, sid(1), 1, { visible: true })
  const visibleBox = box(4, null, 1, { visible: true, transform: at(0, 0, 0) })
  const evalScene: EvaluatedScene = {
    environment: { sky: { kind: 'color', color: '#000000' }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'lit', engine: 'workbench' },
    objects: [hiddenParent, childBox, childLight, visibleBox],
  }
  assert.equal(softShadowsIn(evalScene), false, 'light under hidden parent does not enable soft shadows')
  const framed = sceneBounds(evalScene, {})
  assert.ok(framed.max.x < 5, `hidden subtree at x=20 must not expand framing bounds (got max.x=${framed.max.x})`)
})

test('Shift+H (hide-unselected) preserves all ancestors of selection and skips effectively locked objects', () => {
  const objects = [
    group(1, null, 0),
    box(2, sid(1), 0),
    box(3, sid(2), 0), // selected child
    box(4, null, 1), // unrelated unlocked -> hidden
    group(5, null, 2, { locked: true }),
    box(6, sid(5), 0), // unrelated under locked parent -> skipped
  ]
  const op = visibilityOp(objects, [sid(3)], 'hide-unselected')
  assert.ok(op && op.op === 'update_objects')
  assert.deepEqual(
    op.updates.map((u) => [u.object_id, u.visible]),
    [[sid(4), false]],
    'ancestors 1 & 2 stay visible; locked 5 & child 6 are untouched; unrelated 4 is hidden',
  )
})

test('selectParent promotes single/multi-select, deduplicates parents, allows hidden/locked parents, and no-ops at root', () => {
  const objects = [
    box(1, null, 0, { visible: false, locked: true }),
    box(2, sid(1), 0),
    box(3, sid(1), 1),
    box(4, null, 1),
  ]
  // Hidden & locked parent IS selectable via `[` so user can recover it.
  assert.deepEqual(selectParent(objects, sel([2])), { selected: [sid(1)], active: sid(1) })
  // Multi-select siblings deduplicate to single parent.
  assert.deepEqual(selectParent(objects, sel([2, 3], 3)), { selected: [sid(1)], active: sid(1) })
  // Mixed child + root promotes children that have a parent.
  assert.deepEqual(selectParent(objects, sel([2, 4], 2)), { selected: [sid(1)], active: sid(1) })
  // All-root selection is a no-op (reference preserved).
  const rootSel = sel([4])
  assert.equal(selectParent(objects, rootSel), rootSel)
})

// --- 2. Arbitrary parent grouping & rebaseReparent / rebaseReplace ---

test('rebaseReparent allows non-group parents and rejects concurrent cycles and missing parents', () => {
  const a = box(1, null, 0)
  const b = box(2, null, 1)
  const c = box(3, sid(2), 0)
  // Valid reparent under primitive b.
  const ok = rebaseReparent({ op: 'reparent_objects', moves: [{ object_id: sid(1), parent_id: sid(2), order: 0 }] }, [a, b, c])
  assert.ok(ok)
  assert.equal(ok.moves[0].order, 1, 'clashing order 0 rebased after c')
  // Concurrent cycle: op wants b -> a, while server now has a -> b (through c).
  const nowCycle = [box(1, sid(3), 0), b, c]
  assert.equal(rebaseReparent({ op: 'reparent_objects', moves: [{ object_id: sid(2), parent_id: sid(1), order: 0 }] }, nowCycle), null)
  // Missing parent refused.
  assert.equal(rebaseReparent({ op: 'reparent_objects', moves: [{ object_id: sid(1), parent_id: sid(99), order: 0 }] }, [a, b]), null)
})

test('rebaseReplace rebases added order and rejects orphans, ID collisions, missing removals, and cycles', () => {
  const base = [box(1, null, 0), box(2, null, 1), box(3, null, 2), lightObj(4, sid(1), 0)]
  const merged = modelObj(10, 'local:i1:merged', null, 2)
  const op: ReplaceObjectsOp = {
    op: 'replace_objects',
    add_objects: [merged],
    remove_object_ids: [sid(1), sid(2)],
    moves: [{ object_id: sid(4), parent_id: sid(10), order: 0, transform: identity }],
  }
  const rebased = rebaseReplace(op, base)
  assert.ok(rebased)
  assert.equal(rebased.add_objects[0].order, 3, 'order 2 clashed with box 3, rebased to 3')

  // Unselected new child under removed sid(1) -> orphan refused!
  assert.equal(rebaseReplace(op, [...base, box(5, sid(1), 1)]), null, 'unexpected orphan child rejects rebase')
  // Added ID already exists -> collision refused!
  assert.equal(rebaseReplace(op, [...base, modelObj(10, 'ccrv_other', null, 5)]), null, 'ID collision rejects rebase')
  // Removed object already gone -> refused!
  assert.equal(rebaseReplace(op, [box(1, null, 0), lightObj(4, sid(1), 0)]), null, 'missing removed object rejects rebase')
  // Surviving move creating cycle -> refused!
  const cyclic: ReplaceObjectsOp = {
    op: 'replace_objects',
    add_objects: [modelObj(10, 'local:i1:merged', sid(4), 0)],
    remove_object_ids: [sid(1), sid(2)],
    moves: [{ object_id: sid(4), parent_id: sid(10), order: 0, transform: identity }],
  }
  assert.equal(rebaseReplace(cyclic, base), null, 'cycle rejects rebase')
})

// --- 3. Merge planning & real GLTFExporter -> inspect(glb) round-trip ---

test('collectMergePlan expands groups, protects co-selected parent+child, and enforces all pre-bake rejections', () => {
  const grp = group(1, null, 0, { name: '灯具组' })
  const b1 = box(2, sid(1), 0, { name: '灯座' })
  const b2 = box(3, sid(2), 0, { name: '灯柱' })
  const lamp = lightObj(4, sid(2), 1, { name: '灯泡' })
  const models: Record<string, SceneModel> = { ccrv_ok: staticImportedSummary, ccrv_rig: skinnedSummary }

  // Selecting both parent mesh (2) and child mesh (3) keeps both in included, leaving only light (4) as survivor.
  const planCoSel = collectMergePlan([grp, b1, b2, lamp], sel([2, 3], 2), models)
  assert.ok(!('error' in planCoSel))
  assert.deepEqual(planCoSel.sources.map((o) => o.id), [sid(2), sid(3)])
  assert.deepEqual(planCoSel.survivors.map((o) => o.id), [sid(4)])
  assert.equal(planCoSel.activeSource?.id, sid(2))

  // Selecting group with a light inside is rejected.
  const errLightInGroup = collectMergePlan([grp, b1, b2, lamp], sel([1]), models)
  assert.ok('error' in errLightInGroup && /灯光/.test(errLightInGroup.error))

  // Selecting group containing only 2 geometry items succeeds and uses group's name as defaultName.
  const planGrp = collectMergePlan([grp, b1, b2], sel([1]), models)
  assert.ok(!('error' in planGrp))
  assert.equal(planGrp.defaultName, '灯具组')
  assert.deepEqual(planGrp.included.map((o) => o.id), [sid(1), sid(2), sid(3)])

  // Rejections: <2 sources, hidden ancestor, locked ancestor, builtin, skinned, animated source, animated survivor.
  assert.ok('error' in collectMergePlan([b1], sel([2]), models))
  assert.ok('error' in collectMergePlan([group(1, null, 0, { visible: false }), b1, b2], sel([2, 3]), models))
  assert.ok('error' in collectMergePlan([group(1, null, 0, { locked: true }), b1, b2], sel([2, 3]), models))
  assert.ok('error' in collectMergePlan([b1, obj(5, 'model_instance', null, 5, { model: { builtin: 'humanoid_f' } })], sel([2, 5]), models))
  assert.ok('error' in collectMergePlan([b1, modelObj(6, 'ccrv_rig')], sel([2, 6]), models))
  assert.ok('error' in collectMergePlan([b1, { ...b2, animation: { 'transform.position': [{ frame: 1, value: [0, 0, 0] }] } }], sel([2, 3]), models))
  assert.ok('error' in collectMergePlan([b1, b2, { ...lamp, animation: { 'light.intensity': [{ frame: 1, value: 10 }] } }], sel([2, 3]), models))
})

test('localUnderNoShear rejects sheared transforms and buildMergeReplacement blocks sheared survivor reparenting', () => {
  // Parent has non-uniform scale (2, 1, 1); child rotated 45 deg around Z in world -> local matrix under parent is sheared!
  const parentM = new Matrix4().makeScale(2, 1, 1)
  const rot45 = new Matrix4().makeRotationZ(Math.PI / 4)
  assert.equal(localUnderNoShear(parentM, rot45), null, 'sheared local matrix must be rejected')
  // Axis-aligned child under non-uniformly scaled parent has orthogonal columns -> accepted.
  assert.ok(localUnderNoShear(parentM, new Matrix4().makeTranslation(1, 2, 3)))

  // Survivor under a non-uniformly scaled rotated parent: world matrix of survivor is sheared relative to bottom-center pivot!
  const q45 = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 4)
  const parentScaled = box(1, null, 0, { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [2, 1, 1] } })
  const childBox = box(2, null, 1, { transform: at(3, 0, 0) })
  // Survivor has rotation 45deg under parentScaled -> its world matrix has non-orthogonal columns!
  const shearedLight = lightObj(3, sid(1), 0, { transform: { position: [0, 1, 0], rotation: [q45.x, q45.y, q45.z, q45.w], scale: [1, 1, 1] } })
  const plan = collectMergePlan([parentScaled, childBox, shearedLight], sel([1, 2]), {})
  assert.ok(!('error' in plan))
  const preShearErr = checkMergeSurvivorShear([parentScaled, childBox, shearedLight], plan, 'bottom-center')
  assert.ok(preShearErr && /剪切/.test(preShearErr), 'pre-bake shear check blocks before GLB export')
  const built = buildMergeReplacement({
    objects: [parentScaled, childBox, shearedLight],
    plan,
    pivotWorld: new Matrix4(),
    mergedID: sid(99),
    modelRef: { ref: 'merged' },
    name: '剪切测试',
    materialSlots: {},
  })
  assert.ok('error' in built && /剪切/.test(built.error), 'sheared survivor reparent must be rejected before upload')
})

test('bakeMergeToGLB exports valid inspect()-clean GLB with face splits, flipWinding, Uint8 COLOR_0 denorm, slot dedup, and dual origins', async () => {
  // Build a source model with 2 parts:
  // - Part A: mirrored instance (det < 0), normalized Uint8 COLOR_0, manifest hint, NO UV -> tests flipWinding + COLOR_0 denorm + mixedUV!
  // - Part B: explicit assigned slot matching a primitive's explicit slot -> tests appearance-tiered dedup across primitive + model!
  // - Long >64-char slot name -> tests <=64 char sanitization & disambiguation.
  const triGeoA = new BufferGeometry()
  triGeoA.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
  triGeoA.setAttribute('normal', new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
  triGeoA.setAttribute('color', new Uint8BufferAttribute(new Uint8Array([255, 128, 0, 255, 128, 0, 255, 128, 0]), 3, true))
  triGeoA.setIndex([0, 1, 2])

  const triGeoB = new BufferGeometry()
  triGeoB.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
  triGeoB.setAttribute('normal', new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
  triGeoB.setAttribute('uv', new Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2))
  triGeoB.setIndex([0, 1, 2])

  const longSlot = 'slot_' + 'a'.repeat(70)
  const parts: ModelParts = {
    meshes: [
      {
        geometry: triGeoA,
        slot: longSlot,
        hint: null, // manifestHints will provide a hint; also ensures null hint is never written to GLB
        constants: { color: '#ffffff', roughness: 0.5, metalness: 0.1, emissive: '#000000', emissiveIntensity: 0, vertexColors: true },
      },
      {
        geometry: triGeoB,
        slot: 'shared_mat',
        hint: null,
        constants: { color: '#222222', roughness: 0.8, metalness: 0, emissive: '#000000', emissiveIntensity: 1, vertexColors: false },
      },
    ],
  }
  const srcSummary: SceneModel = {
    content_id: 'ccnt_src',
    usable: true,
    manifest: {
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      triangles: 2,
      slots: [{ id: longSlot, hint: '金属壳' }, { id: 'shared_mat' }],
      parts: [],
      anchors: [],
    },
    generator: { language: 'imported', mount: 'floor' },
    faces: null,
  }

  const boxGeo = primitiveGeometry('box@1', { width: 1, height: 1, depth: 1 })!
  const boxTopology = topologyOf(boxGeo)
  boxGeo.dispose()

  const sharedPreset = { preset: 'stone@1', params: { roughness: 0.6 } }
  const facePreset = { preset: 'metal@1', params: { roughness: 0.2 } }
  const prim = box(1, null, 0, {
    name: '带分面方块',
    transform: at(2, 1, 0),
    primitive: {
      builtin: 'box@1',
      params: { width: 1, height: 1, depth: 1 },
      faces: { version: 1, meshes: [{ path: [['', 0]], primitive: 0, topology: boxTopology, assign: { trim: [[0, 2]] } }], hints: { trim: '高光边' } },
    },
    material_slots: { main: sharedPreset, trim: facePreset },
  })
  const mirroredModel = modelObj(2, 'ccrv_src', null, 1, {
    name: '镜像模型',
    transform: { position: [-2, 3, 0], rotation: [0, 0, 0, 1], scale: [-1, 1, 1] },
    material_slots: { shared_mat: sharedPreset },
  })
  const objects = [prim, mirroredModel]
  const plan = collectMergePlan(objects, sel([1, 2], 1), { ccrv_src: srcSummary }, () => parts)
  assert.ok(!('error' in plan))

  const getModelData = (): SourceModelData => ({ parts, summary: srcSummary })

  // 1) bottom-center mode
  const bakedBottom = await bakeMergeToGLB({ objects, plan, originMode: 'bottom-center', getModelData })
  assert.equal(bakedBottom.sourceCount, 2)
  assert.equal(bakedBottom.mount, 'floor')
  assert.equal(bakedBottom.mixedUV, true, 'box has UV while triGeoA has no UV')
  assert.ok(Math.abs(bakedBottom.manifest.bounds.min[1]) < 1e-4, `bottom-center minY should be 0, got ${bakedBottom.manifest.bounds.min[1]}`)
  // Expect 3 buckets total:
  // 1. sharedPreset (deduped across prim.main AND mirroredModel.shared_mat!)
  // 2. facePreset (prim.trim)
  // 3. unassigned longSlot (mirroredModel part A with manifest hint '金属壳')
  assert.equal(bakedBottom.slotCount, 3)
  assert.deepEqual(inspect(bakedBottom.glb), bakedBottom.manifest, 'baked GLB passes strict sandbox/inspect')
  assert.ok(bakedBottom.manifest.slots.every((s) => s.id.length <= 64), 'every slot id <= 64 chars')
  assert.ok(bakedBottom.manifest.slots.some((s) => s.hint === '金属壳'), 'manifest hint inherited')

  // Verify COLOR_0 was de-normalized to [0, 1] and winding was flipped on mirrored part!
  const parsed = await parseModelGLB(bakedBottom.glb)
  const reParts = modelParts(parsed)
  const colorPart = reParts.meshes.find((m) => !!m.geometry.attributes.color)
  assert.ok(colorPart, 'vertex color attribute preserved')
  const col = colorPart.geometry.attributes.color as BufferAttribute
  const r0 = col.getX(0)
  const g0 = col.getY(0)
  const b0 = col.getZ(0)
  assert.ok(r0 <= 1.001 && r0 >= 0.99 && g0 > 0.45 && g0 < 0.55 && b0 < 0.01, `COLOR_0 must be de-normalized to [0,1], got (${r0},${g0},${b0})`)
  // Verify flipped winding: original tri (0,0,0),(1,0,0),(0,1,0) mirrored on X becomes (-2,3,0),(-3,3,0),(-2,4,0).
  // Cross((p1-p0), (p2-p0)) without flip would be (-1,0,0)x(0,1,0) = (0,0,-1); with flipWinding it is (0,0,+1)!
  const pos = colorPart.geometry.attributes.position as BufferAttribute
  const idx = colorPart.geometry.index!
  const p0 = new Vector3().fromBufferAttribute(pos, idx.getX(0))
  const p1 = new Vector3().fromBufferAttribute(pos, idx.getX(1))
  const p2 = new Vector3().fromBufferAttribute(pos, idx.getX(2))
  const triNormalZ = new Vector3().subVectors(p1, p0).cross(new Vector3().subVectors(p2, p0)).z
  assert.ok(triNormalZ > 0, `negative-determinant mesh must have flipped winding (normal.z > 0), got ${triNormalZ}`)
  for (const m of reParts.meshes) m.geometry.dispose()

  // 2) active origin mode (prim at y=1, mirroredModel at y=3 -> pivotWorld at prim (2,1,0) -> local minY = 0 -> mount 'floor';
  //    if prim is elevated to y=5 while mirroredModel is at y=3, local minY = -2 -> mount 'free')
  const highObjects = [{ ...prim, transform: at(2, 5, 0) }, mirroredModel]
  const highPlan = collectMergePlan(highObjects, sel([1, 2], 1), { ccrv_src: srcSummary }, () => parts)
  assert.ok(!('error' in highPlan))
  const bakedActive = await bakeMergeToGLB({ objects: highObjects, plan: highPlan, originMode: 'active', getModelData })
  assert.equal(bakedActive.mount, 'free', 'active origin above combined minY produces mount=free')
  assert.ok(bakedActive.manifest.bounds.min[1] < -1.5, 'local bounds extend below active pivot')
  const pivotPos = new Vector3().setFromMatrixPosition(bakedActive.pivotWorld)
  assert.deepEqual([pivotPos.x, pivotPos.y, pivotPos.z], [2, 5, 0])

  triGeoA.dispose()
  triGeoB.dispose()
})

// --- 4. State machine: replace_objects, mapModelIDs, baseline 409, rebaseReplace, symmetric undo/redo ---

class FakeClock implements Clock {
  t = 0
  isOnline = true
  private timers: { at: number; fn: () => void; handle: number }[] = []
  private next = 1
  now() { return this.t }
  setTimeout(fn: () => void, ms: number) {
    const handle = this.next++
    this.timers.push({ at: this.t + ms, fn, handle })
    return handle
  }
  clearTimeout(handle: unknown) { this.timers = this.timers.filter((x) => x.handle !== handle) }
  online() { return this.isOnline }
  hidden() { return false }
}

type Sent = { intent: Intent; payload: { expected: Record<string, unknown>; operations: WireOp[] }; resolve(r: CommandReceipt): void; reject(e: FailureLike): void }

class FakeTransport implements Transport {
  doc: SceneDocument
  sent: Sent[] = []
  constructor(doc: SceneDocument) { this.doc = doc }
  read() { return Promise.resolve(structuredClone(this.doc)) }
  command(_id: string, intent: Intent, payload: unknown) {
    return new Promise<CommandReceipt>((resolve, reject) => {
      this.sent.push({ intent, payload: payload as Sent['payload'], resolve, reject })
    })
  }
  last() { return this.sent.at(-1)! }
}

const tick = () => new Promise((r) => setImmediate(r))

function makeDoc(objects: SceneObject[], revision = 3): SceneDocument {
  const s = sceneState(objects)
  const unit_revs: Record<string, string> = { meta: '1', environment: '1', render: '1', objects: String(revision) }
  for (const o of objects) {
    unit_revs[`object:${o.id}`] = String(revision)
    unit_revs[`object:${o.id}:content`] = String(revision)
  }
  return {
    id: 'cwdoc_1',
    type_key: 'scene',
    title: s.title,
    revision: String(revision),
    content_revision_id: 'ccrv_doc',
    unit_revs,
    trashed_at: null,
    created_at: '',
    updated_at: '',
    scene: s.scene,
    models: {},
  }
}

const okReceipt = (revision: number, changed: string[], extra: Partial<CommandReceipt> = {}): CommandReceipt => ({
  revision: String(revision),
  changed_units: changed,
  annotated_units: [],
  removed_units: [],
  reset_required: false,
  ...extra,
})

const conflictErr = (unit: string): FailureLike => ({
  status: 409,
  code: 'creative_document_conflict',
  message: '文档已被修改',
  details: { conflicts: [{ unit, expected_rev: '3', current_rev: '4' }] },
})

const commitMergedOp = (ref = 'merged'): WireOp => ({
  op: 'commit_model',
  ref,
  glb_upload_id: 'ccup_glb',
  thumbnail_upload_id: 'ccup_thumb',
  generator: { language: 'merged', mount: 'floor' },
  merge: { source_count: 2 },
  manifest: simpleManifest,
  name_hint: '合并模型',
})

test('applyOps, withModelRevisions, mapModelIDs, and unit helpers handle replace_objects including intent.inverse', () => {
  const objects = [box(1, null, 0), box(2, null, 1), lightObj(3, sid(1), 0)]
  const s0 = sceneState(objects)
  const merged = modelObj(10, localRevision('i1', 'merged'), null, 0)
  const replaceOp: ReplaceObjectsOp = {
    op: 'replace_objects',
    add_objects: [merged],
    remove_object_ids: [sid(1), sid(2)],
    moves: [{ object_id: sid(3), parent_id: sid(10), order: 0, transform: at(0, 2, 0) }],
  }
  const s1 = applyOps(s0, [replaceOp])
  assert.deepEqual(s1.scene.objects.map((o) => o.id), [sid(3), sid(10)])
  assert.equal(s1.scene.objects.find((o) => o.id === sid(3))?.parent_id, sid(10))

  // mapModelIDs maps placeholder inside BOTH ops and inverse!
  const fakeIntent: Intent = {
    id: 'i1',
    createdAt: '',
    ops: [commitMergedOp('merged'), { ...replaceOp, add_objects: [modelObj(10, { ref: 'merged' } as unknown as string)] }],
    expected: {},
    state: 'pending',
    label: '合并',
    inverse: { op: 'replace_objects', add_objects: [modelObj(1, localRevision('i0', 'src'))], remove_object_ids: [sid(10)] },
  }
  const mapped = mapModelIDs(fakeIntent, (m) => (m === localRevision('i0', 'src') ? 'ccrv_real_src' : m))
  assert.ok(mapped.inverse && mapped.inverse.op === 'replace_objects')
  assert.equal(mapped.inverse.add_objects[0].model?.content_revision_id, 'ccrv_real_src')

  const refReplaceOp: ReplaceObjectsOp = {
    op: 'replace_objects',
    add_objects: [obj(10, 'model_instance', null, 0, { model: { ref: 'merged' }, material_slots: {} })],
    remove_object_ids: [sid(1), sid(2)],
  }
  const resolved = withModelRevisions([refReplaceOp], (ref) => (ref === 'merged' ? 'ccrv_merged_1' : ref))
  assert.equal((resolved[0] as ReplaceObjectsOp).add_objects[0].model?.content_revision_id, 'ccrv_merged_1')

  // Unit accounting matches backend replaceObjectsOp.
  assert.deepEqual(
    touchedUnits(replaceOp, s0).sort(),
    [`object:${sid(1)}`, `object:${sid(1)}:content`, `object:${sid(2)}`, `object:${sid(2)}:content`, `object:${sid(3)}`, 'objects'].sort(),
  )
  const chg = changedUnits({ ...fakeIntent, ops: [replaceOp] }, s0)
  assert.ok(chg.includes('objects') && chg.includes(`object:${sid(10)}`) && chg.includes(`object:${sid(10)}:content`) && chg.includes(`object:${sid(3)}`))
  assert.deepEqual(
    removedUnits({ ...fakeIntent, ops: [replaceOp] }, s0).sort(),
    [`object:${sid(1)}`, `object:${sid(1)}:content`, `object:${sid(2)}`, `object:${sid(2)}:content`].sort(),
  )
})

test('SceneSession + UndoStack: merge confirms, survives concurrent read, 1-step symmetric undo & redo without commit_model', async () => {
  const objects = [box(1, null, 0), box(2, null, 1), lightObj(3, sid(1), 0)]
  const transport = new FakeTransport(makeDoc(objects, 3))
  const session = new SceneSession('cwdoc_1', transport, new FakeClock())
  await session.start()
  const undo = new UndoStack(session)

  const plan = collectMergePlan(objects, sel([1, 2]), {})
  assert.ok(!('error' in plan))
  const built = buildMergeReplacement({
    objects,
    plan,
    pivotWorld: new Matrix4(),
    mergedID: sid(10),
    modelRef: { ref: 'merged' },
    name: '合并件',
    materialSlots: {},
  })
  assert.ok(!('error' in built))

  const baseline = session.baseline(plan.frozenUnits, plan.frozenModels)
  const queued = session.edit([commitMergedOp('merged'), built.replaceOp], '合并 2 个物件', {
    baseline: baseline.id,
    inverse: built.inverseOp,
  })!
  session.dropBaseline(baseline.id)
  assert.ok(queued)

  // Confirm merge at rev 4 with real model revision.
  transport.doc = makeDoc(session.state.view!.scene.objects.map((o) => (o.id === sid(10) ? { ...o, model: { content_revision_id: 'ccrv_m1' } } : o)), 4)
  transport.last().resolve(
    okReceipt(4, ['objects', `object:${sid(10)}`, `object:${sid(10)}:content`, `object:${sid(3)}`], {
      removed_units: [`object:${sid(1)}`, `object:${sid(1)}:content`, `object:${sid(2)}`, `object:${sid(2)}:content`],
      models: { merged: { content_id: 'ccnt_m1', content_revision_id: 'ccrv_m1' } },
    }),
  )
  await tick()

  // Simulate an unrelated concurrent edit on server advancing doc to rev 5 before user hits Cmd+Z.
  // Regression check for UndoStack.valid (`removed >= after` instead of `removed > after`)!
  transport.doc = makeDoc([...transport.doc.scene.objects, box(99, null, 9)], 5)
  transport.doc.unit_revs[`object:${sid(10)}`] = '4'
  transport.doc.unit_revs[`object:${sid(10)}:content`] = '4'
  transport.doc.unit_revs[`object:${sid(3)}`] = '4'
  await session.read()

  // 1-step Undo: restores box 1, box 2, moves light 3 back under box 1, removes merged 10.
  assert.equal(undo.undo(), 'sent')
  const undoSent = transport.last()
  assert.equal(undoSent.payload.operations.length, 1)
  assert.equal(undoSent.payload.operations[0].op, 'replace_objects')
  const undoOp = undoSent.payload.operations[0] as ReplaceObjectsOp
  assert.deepEqual(undoOp.remove_object_ids, [sid(10)])
  assert.deepEqual(undoOp.add_objects.map((o) => o.id), [sid(1), sid(2)])
  assert.equal(undoOp.moves?.[0].parent_id, sid(1))

  transport.last().resolve(
    okReceipt(6, ['objects', `object:${sid(1)}`, `object:${sid(1)}:content`, `object:${sid(2)}`, `object:${sid(2)}:content`, `object:${sid(3)}`], {
      removed_units: [`object:${sid(10)}`, `object:${sid(10)}:content`],
    }),
  )
  await tick()
  assert.equal(session.state.view!.scene.objects.some((o) => o.id === sid(10)), false)
  assert.equal(session.state.view!.scene.objects.find((o) => o.id === sid(3))?.parent_id, sid(1))

  // 1-step Redo: re-applies replace_objects WITHOUT commit_model, using resolved 'ccrv_m1'!
  assert.equal(undo.redo(), 'sent')
  const redoSent = transport.last()
  assert.equal(redoSent.payload.operations.length, 1, 'redo must NOT include commit_model')
  assert.equal(redoSent.payload.operations[0].op, 'replace_objects')
  const redoOp = redoSent.payload.operations[0] as ReplaceObjectsOp
  assert.equal(redoOp.add_objects[0].model?.content_revision_id, 'ccrv_m1')
  assert.equal(redoOp.moves?.[0].parent_id, sid(10))

  // Verify world positions stayed exact through the full cycle.
  const worldAfterRedo = worldOf(session.state.view!.scene.objects)
  const worldBefore = worldOf(objects)
  assert.ok(worldAfterRedo(sid(3)).equals(worldBefore(sid(3))))
})

test('SceneSession conflict handling: objects-only 409 auto-rebases replace_objects; source-unit 409 and trash reapply turn invalid', async () => {
  const objects = [box(1, null, 0), box(2, null, 1)]
  const transport = new FakeTransport(makeDoc(objects, 3))
  const session = new SceneSession('cwdoc_1', transport, new FakeClock())
  await session.start()

  const plan = collectMergePlan(objects, sel([1, 2]), {})
  assert.ok(!('error' in plan))
  const built = buildMergeReplacement({
    objects,
    plan,
    pivotWorld: new Matrix4(),
    mergedID: sid(10),
    modelRef: { ref: 'merged' },
    name: '合并件',
    materialSlots: {},
  })
  assert.ok(!('error' in built))

  // Case A: unrelated object added at order 0 on server -> objects-only 409 auto-rebases order and retries!
  session.edit([commitMergedOp('merged'), built.replaceOp], '合并', { inverse: built.inverseOp })
  transport.doc = makeDoc([box(1, null, 1), box(2, null, 2), box(50, null, 0)], 4)
  transport.doc.unit_revs[`object:${sid(1)}`] = '3'
  transport.doc.unit_revs[`object:${sid(1)}:content`] = '3'
  transport.doc.unit_revs[`object:${sid(2)}`] = '3'
  transport.doc.unit_revs[`object:${sid(2)}:content`] = '3'
  transport.last().reject(conflictErr('objects'))
  await tick()
  await tick()
  assert.equal(transport.sent.length, 2, 'objects-only 409 auto-rebased and resent')
  const resentReplace = transport.last().payload.operations[1] as ReplaceObjectsOp
  assert.equal(resentReplace.add_objects[0].order, 1, 'clashing order 0 rebased after surviving root box 50 (order 0)')
  assert.equal(session.state.conflicts.length, 0)

  // Case B: source placement conflict (non-objects 409) -> rejected as kind='invalid', never auto-rebased or replayed!
  transport.last().reject(conflictErr(`object:${sid(1)}`))
  await tick()
  await tick()
  assert.equal(session.state.conflicts.length, 1)
  assert.equal(session.state.conflicts[0].kind, 'invalid')
  assert.match(session.state.conflicts[0].message, /参与合并的物件刚被修改/)
  const beforeReapply = transport.sent.length
  session.reapply(session.state.conflicts[0].id)
  assert.equal(transport.sent.length, beforeReapply, 'invalid replace_objects conflict cannot be replayed')
  session.discard(session.state.conflicts[0].id)

  // Case C: trash block followed by restore + reapply splits replace_objects into explicit invalid conflict (never silently dropped)!
  const built2 = buildMergeReplacement({
    objects: transport.doc.scene.objects,
    plan: collectMergePlan(transport.doc.scene.objects, sel([1, 2]), {}) as Exclude<ReturnType<typeof collectMergePlan>, { error: string }>,
    pivotWorld: new Matrix4(),
    mergedID: sid(11),
    modelRef: { ref: 'merged' },
    name: '合并件2',
    materialSlots: {},
  })
  assert.ok(!('error' in built2))
  transport.doc.trashed_at = '2026-12-09T00:00:00Z'
  session.edit([commitMergedOp('merged'), built2.replaceOp], '合并2', { inverse: built2.inverseOp })
  transport.last().reject({ status: 409, code: 'creative_state_conflict', message: 'trashed' })
  await tick()
  await tick()
  assert.equal(session.state.trashed, true)
  const trashGroup = session.state.conflicts.find((g) => g.kind === 'trash')!
  assert.ok(trashGroup)
  // Restore from trash and attempt reapply -> must emit an invalid conflict rather than silently dropping!
  transport.doc.trashed_at = null
  await session.read()
  session.reapply(trashGroup.id)
  assert.equal(session.state.conflicts.length, 1)
  assert.equal(session.state.conflicts[0].kind, 'invalid')
  assert.match(session.state.conflicts[0].message, /参与合并的物件刚被修改/)
})

test('stillValidForMerge detects local changes, ancestor drift, cross-parent animated ancestors, or newly added unselected children', () => {
  const anc = group(10, null, 0, { name: '外层架' })
  const objects = [anc, box(1, sid(10), 0), box(2, sid(10), 1)]
  const plan = collectMergePlan(objects, sel([1, 2]), {})
  assert.ok(!('error' in plan))
  assert.deepEqual(plan.ancestors.map((a) => a.id), [sid(10)])
  assert.equal(stillValidForMerge(objects, plan), true)
  assert.equal(stillValidForMerge([anc, box(1, sid(10), 0, { transform: at(1, 0, 0) }), box(2, sid(10), 1)], plan), false)
  // Unselected ancestor transform/visibility/lock change during async bake must invalidate merge!
  assert.equal(stillValidForMerge([group(10, null, 0, { name: '外层架', transform: at(2, 0, 0) }), box(1, sid(10), 0), box(2, sid(10), 1)], plan), false)
  assert.equal(stillValidForMerge([group(10, null, 0, { name: '外层架', locked: true }), box(1, sid(10), 0), box(2, sid(10), 1)], plan), false)
  assert.equal(stillValidForMerge([...objects, lightObj(3, sid(1), 0)], plan), false)

  // Cross-parent merge with a transform-animated unselected ancestor is rejected pre-bake.
  const animAnc = group(11, null, 0, { name: '动画父级', animation: { 'transform.position': [{ frame: 1, value: [0, 1, 0] }] } })
  const crossErr = collectMergePlan([animAnc, box(1, sid(11), 0), box(2, null, 1)], sel([1, 2]), {})
  assert.ok('error' in crossErr && /变换动画的父级/.test(crossErr.error))
})

test('bakeMergeToGLB drops userData.hint on previously unslotted (slot === null) meshes', async () => {
  const tri = new BufferGeometry()
  tri.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
  tri.setAttribute('normal', new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
  tri.setIndex([0, 1, 2])
  const unslottedParts: ModelParts = {
    meshes: [{ geometry: tri, slot: null, hint: 'should_be_ignored', constants: { color: '#abcdef', roughness: 0.7, metalness: 0, emissive: '#000000', emissiveIntensity: 1, vertexColors: false } }],
  }
  const summary: SceneModel = { content_id: 'ccnt_u', usable: true, manifest: { bounds: { min: [0, 0, 0], max: [1, 1, 0] }, triangles: 1, slots: [], parts: [], anchors: [] }, generator: { language: 'imported', mount: 'floor' }, faces: null }
  const objects = [box(1, null, 0), modelObj(2, 'ccrv_u', null, 1)]
  const plan = collectMergePlan(objects, sel([1, 2]), { ccrv_u: summary }, () => unslottedParts)
  assert.ok(!('error' in plan))
  const baked = await bakeMergeToGLB({ objects, plan, originMode: 'bottom-center', getModelData: () => ({ parts: unslottedParts, summary }) })
  assert.equal(baked.manifest.slots.some((s) => s.hint === 'should_be_ignored'), false, 'unslotted mesh must not acquire a hint preset after merge')
  tri.dispose()
})

// --- 5. Generator predicates & AssetInfoPanel/AssetInspector modelRows ---

test('generator helpers and modelInfo/modelRows format merged models cleanly', () => {
  assert.equal(isMerged(mergedSummary(3).generator), true)
  assert.equal(isStaticModel(mergedSummary(3).generator), true)
  assert.equal(isImported(mergedSummary(3).generator), false)
  assert.equal(isStaticModel(staticImportedSummary.generator), true)
  assert.equal(isStaticModel(codeSummary.generator), false)

  const infoWithCount = modelInfo({
    kind: 'model',
    payload: {
      model: {
        generator: { language: 'merged', mount: 'floor' },
        merge: { source_count: 4 },
        manifest: simpleManifest,
      },
    },
  } as Parameters<typeof modelInfo>[0])
  assert.ok(infoWithCount)
  assert.ok(modelRows(infoWithCount).some(([label, value]) => label === '来源' && value === '合并的模型（4 件）'))

  const infoNoCount = modelInfo({
    kind: 'model',
    payload: {
      model: {
        generator: { language: 'merged', mount: 'floor' },
        manifest: simpleManifest,
      },
    },
  } as Parameters<typeof modelInfo>[0])
  assert.ok(infoNoCount)
  assert.ok(modelRows(infoNoCount).some(([label, value]) => label === '来源' && value === '合并的模型'))
})
