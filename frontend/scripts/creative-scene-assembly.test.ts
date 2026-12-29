import assert from 'node:assert/strict'
import test from 'node:test'
import type { components } from '../src/api/schema'
import type { Asset } from '../src/creative-canvas/editor/api.ts'
import {
  assemblyPlacementNotice,
  hasAssemblyAsset,
  isCanvasAsset,
  isDownloadableAsset,
} from '../src/creative-canvas/editor/assetPlacement.ts'
import { placementBatch } from '../src/creative-canvas/assets/placement.ts'
import {
  assemblyRows,
  formatAssemblySummary,
} from '../src/creative-canvas/viewer/assemblyInfo.ts'
import type { SceneDocument, SceneObject } from '../src/creative-scene/api.ts'
import {
  collectAssemblyPlan,
  isAssemblySuggested,
  MAX_ASSEMBLY_OBJECTS,
  UNAVAILABLE_MODEL_PLACE_ERROR,
  unpackAssembly,
  type AssemblyPayload,
} from '../src/creative-scene/assembly/plan.ts'
import type { SceneModel } from '../src/creative-scene/models/cache.ts'
import { assemblyTarget, whenAssemblyShown } from '../src/creative-scene/saveModel.ts'
import type { Intent } from '../src/creative-scene/state/intents.ts'

const sobj = (n: number) => `sobj_${String(n).padStart(21, '0')}`

const makeObj = (n: number, extra: Partial<SceneObject> = {}): SceneObject =>
  ({
    id: sobj(n),
    kind: 'primitive',
    name: `物件${n}`,
    parent_id: null,
    order: n,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    visible: true,
    locked: false,
    material_slots: {},
    primitive: { builtin: 'box@1', params: { width: 1, height: 1, depth: 1 } },
    ...extra,
  }) as SceneObject

const baseFor = (objects: readonly SceneObject[], rev = '5'): SceneDocument => {
  const unit_revs: Record<string, string> = { objects: rev }
  for (const o of objects) {
    unit_revs[`object:${o.id}`] = rev
    unit_revs[`object:${o.id}:content`] = rev
  }
  return { unit_revs, scene: { objects } } as unknown as SceneDocument
}

const usableModel = (name = '灯架'): SceneModel => ({
  content_id: 'ccnt_m1',
  usable: true,
  manifest: {
    bounds: { min: [-0.2, 0, -0.2], max: [0.2, 1.5, 0.2] },
    triangles: 120,
    slots: [{ id: 'stone' }],
    parts: [],
    anchors: [],
  },
  generator: { language: 'imported', mount: 'floor' },
  name_hint: name,
  faces: null,
})

test('collectAssemblyPlan expands topmost subtree, computes geometry bottom-center origin, and freezes units', () => {
  const grp = makeObj(1, {
    kind: 'group',
    name: '茶几套件',
    primitive: undefined,
    transform: { position: [2, 0, -1], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  })
  const box = makeObj(2, {
    parent_id: grp.id,
    order: 0,
    name: '桌板',
    transform: { position: [0, 0.5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    primitive: { builtin: 'box@1', params: { width: 2, height: 0.2, depth: 1 } },
  })
  const mod = makeObj(3, {
    kind: 'model_instance',
    parent_id: grp.id,
    order: 1,
    name: '立柱',
    primitive: undefined,
    model: { content_revision_id: 'ccrv_m1' },
    transform: { position: [0.5, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  })
  const objects = [grp, box, mod]
  // Selecting both group and its descendant deduplicates to topmost [grp].
  const plan = collectAssemblyPlan({
    selected: [mod.id, grp.id],
    active: grp.id,
    objects,
    base: baseFor(objects, '7'),
    models: { ccrv_m1: usableModel() },
    previews: {},
    unsaved: [],
  })
  assert.ok(!('error' in plan))
  assert.deepEqual(plan.objectIDs, [grp.id])
  assert.deepEqual(
    plan.objects.map((o) => o.id),
    [grp.id, box.id, mod.id],
  )
  assert.equal(plan.name, '茶几套件')
  assert.equal(plan.mount, 'floor')
  // Geometry world X spans [1, 3] (box at 2±1, mod at 2.5±0.2), Y spans [0, 1.5], Z spans [-1.5, -0.5]
  assert.deepEqual(plan.origin, [2, 0, -1])
  assert.deepEqual(plan.bounds.min, [-1, 0, -0.5])
  assert.deepEqual(plan.bounds.max, [1, 1.5, 0.5])
  assert.equal(plan.expectedUnits['objects'], '7')
  assert.equal(plan.expectedUnits[`object:${mod.id}`], '7')
  assert.equal(plan.expectedUnits[`object:${mod.id}:content`], '7')
  assert.equal(isAssemblySuggested(objects, [grp.id]), true)
  assert.equal(isAssemblySuggested(objects, [box.id]), false)
})

test('collectAssemblyPlan grounds pure non-geometry assemblies at [cx, 0, cz] to preserve light/camera height', () => {
  const lightA = makeObj(10, {
    kind: 'light',
    name: '主灯',
    primitive: undefined,
    transform: { position: [2, 2.4, 1], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    light: { type: 'point', color: '#ffd8a8', intensity: 20 },
  })
  const lightB = makeObj(11, {
    kind: 'light',
    name: '辅灯',
    primitive: undefined,
    transform: { position: [4, 1.8, -1], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    light: { type: 'area', color: '#ffffff', intensity: 10, width: 1, height: 1 },
  })
  const objects = [lightA, lightB]
  const plan = assemblyTarget({
    selected: [lightA.id, lightB.id],
    objects,
    base: baseFor(objects, '3'),
    models: {},
    previews: {},
    unsaved: [],
  })
  assert.ok(!('error' in plan))
  assert.deepEqual(plan.origin, [3, 0, 0])
  assert.ok(plan.bounds.min[1]! > 1.0, 'light height above y=0 is preserved in local bounds')
  assert.ok(plan.bounds.max[1]! >= 2.55)
})

test('collectAssemblyPlan enforces preconditions: placeholder, retuning, unavailable model, unsaved units, and 500 limit', () => {
  const mod = makeObj(1, {
    kind: 'model_instance',
    primitive: undefined,
    model: { content_revision_id: 'local:intent1:m' },
  })
  const base = baseFor([mod], '2')
  assert.deepEqual(
    collectAssemblyPlan({ selected: [mod.id], objects: [mod], base, models: {}, previews: {}, unsaved: [] }),
    { error: '组合内有模型还在生成，稍后再存' },
  )

  const settled = makeObj(1, {
    kind: 'model_instance',
    primitive: undefined,
    model: { content_revision_id: 'ccrv_m1' },
  })
  assert.deepEqual(
    collectAssemblyPlan({
      selected: [settled.id],
      objects: [settled],
      base: baseFor([settled], '2'),
      models: { ccrv_m1: usableModel() },
      previews: { [settled.id]: 'local:retune:m' },
      unsaved: [],
    }),
    { error: '组合内有模型正在重算参数，稍后再存' },
  )
  assert.deepEqual(
    collectAssemblyPlan({
      selected: [settled.id],
      objects: [settled],
      base: baseFor([settled], '2'),
      models: { ccrv_m1: { ...usableModel(), usable: false } },
      previews: {},
      unsaved: [],
    }),
    { error: '组合内有不可用模型，无法存入资产库' },
  )
  assert.deepEqual(
    collectAssemblyPlan({
      selected: [settled.id],
      objects: [settled],
      base: baseFor([settled], '2'),
      models: { ccrv_m1: usableModel() },
      previews: {},
      unsaved: [{ id: 'i1', expected: { [`object:${settled.id}`]: '2' } } as unknown as Intent],
    }),
    { error: '正在保存，稍后再试' },
  )

  const tooMany = Array.from({ length: MAX_ASSEMBLY_OBJECTS + 1 }, (_, i) => makeObj(i + 1))
  assert.deepEqual(
    collectAssemblyPlan({
      selected: tooMany.map((o) => o.id),
      objects: tooMany,
      base: baseFor(tooMany, '1'),
      models: {},
      previews: {},
      unsaved: [],
    }),
    { error: `组合最多包含 ${MAX_ASSEMBLY_OBJECTS} 个物件` },
  )
})

test('whenAssemblyShown waits until every conflicted unit advances or vanished unit disappears', async () => {
  const listeners = new Set<() => void>()
  let state: { base: SceneDocument | null } = { base: null }
  const store = {
    getState: () => state,
    subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)),
  }
  const emit = (unit_revs: Record<string, string>) => {
    state = { base: { unit_revs, scene: { objects: [] } } as unknown as SceneDocument }
    for (const l of [...listeners]) l()
  }

  let resolved: boolean | undefined
  void whenAssemblyShown(
    store,
    [
      { unit: 'objects', expected_rev: '3', current_rev: '4' },
      { unit: `object:${sobj(1)}:content`, expected_rev: '2', current_rev: '5' },
      { unit: `object:${sobj(2)}`, expected_rev: '2', current_rev: null },
    ],
    new AbortController().signal,
  ).then((v) => (resolved = v))

  emit({ objects: '4', [`object:${sobj(1)}:content`]: '4', [`object:${sobj(2)}`]: '2' })
  await Promise.resolve()
  assert.equal(resolved, undefined, 'content unit not yet at 5')

  emit({ objects: '4', [`object:${sobj(1)}:content`]: '5' })
  await Promise.resolve()
  assert.equal(resolved, true)
  assert.equal(listeners.size, 0)
})

test('unpackAssembly remaps parent_local_id and camera focus_local_id, and blocks unavailable models', () => {
  const assembly: AssemblyPayload = {
    mount: 'floor',
    bounds: { min: [-0.5, 0, -0.5], max: [0.5, 1.5, 0.5] },
    content_hash: 'sha256-' + 'a'.repeat(64),
    objects: [
      {
        local_id: 'o_0',
        parent_local_id: null,
        kind: 'model_instance',
        name: '灯架',
        order: 0,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        visible: true,
        locked: false,
        model: { content_revision_id: 'ccrv_m1' },
      },
      {
        local_id: 'o_1',
        parent_local_id: 'o_0',
        kind: 'camera',
        name: '特写镜头',
        order: 0,
        transform: { position: [0, 1, 2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        visible: true,
        locked: false,
        camera: { focal_mm: 50, focus_local_id: 'o_0' },
      },
      {
        local_id: 'o_2',
        parent_local_id: null,
        kind: 'camera',
        name: '自由镜头',
        order: 1,
        transform: { position: [1, 1, 2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        visible: true,
        locked: false,
        camera: { focal_mm: 35, focus_local_id: '' },
      },
    ],
  }

  // Unavailable model blocks placement before emitting any objects.
  assert.deepEqual(
    unpackAssembly(assembly, { ccrv_m1: { ...usableModel(), usable: false } }),
    { error: UNAVAILABLE_MODEL_PLACE_ERROR },
  )
  assert.deepEqual(unpackAssembly(assembly, {}), { error: UNAVAILABLE_MODEL_PLACE_ERROR })

  let seq = 100
  const unpacked = unpackAssembly(
    assembly,
    { ccrv_m1: usableModel('复古灯架') },
    {
      name: '复古落地灯套件',
      transform: { position: [3, 0, -2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      order: 4,
      makeID: () => sobj(seq++),
    },
  )
  assert.ok(!('error' in unpacked))
  assert.equal(unpacked.rootID, sobj(100))
  assert.equal(unpacked.objects.length, 4)
  const [root, lamp, camIn, camFree] = unpacked.objects
  assert.equal(root!.kind, 'group')
  assert.equal(root!.name, '复古落地灯套件')
  assert.equal(root!.order, 4)
  assert.deepEqual(root!.transform.position, [3, 0, -2])
  assert.equal(lamp!.parent_id, root!.id)
  assert.equal(camIn!.parent_id, lamp!.id)
  assert.equal(camIn!.camera?.focus_object_id, lamp!.id)
  assert.equal('focus_local_id' in (camIn!.camera ?? {}), false)
  assert.equal(camFree!.camera?.focus_object_id, '')
  assert.equal(unpacked.modelsToRemember['ccrv_m1']?.name_hint, '复古灯架')
})

test('assemblyRows formats preview brief, unavailable model warning, and 2D canvas isolation', () => {
  const brief: components['schemas']['CreativeAssemblyBrief'] = {
    mount: 'floor',
    bounds: { min: [-0.6, 0, -0.4], max: [0.6, 1.8, 0.4] },
    size_m: [1.2, 1.8, 0.8],
    object_count: 4,
    kind_counts: { model_instance: 2, primitive: 1, light: 1 },
    model_count: 2,
    has_lights: true,
    has_cameras: false,
    has_volumes: false,
    source: { document_id: 'cwdoc_src', revision: '9', root_count: 1 },
  }
  const asset: Asset = {
    id: 'ccas_asm',
    kind: 'assembly',
    title: '落地灯组合',
    description: '',
    rating: null,
    revision: '1',
    content_id: 'ccnt_asm',
    content_revision_id: 'ccrv_asm',
    palette: [],
    is_favorite: false,
    unavailable: false,
    created_at: '2026-12-10T00:00:00Z',
    deleted_at: null,
    purge_after: null,
    group_ids: [],
    tag_ids: [],
    assembly: brief,
    assembly_models: {
      ccrv_ok: usableModel('灯座'),
      ccrv_bad: { content_id: 'ccnt_bad', usable: false, manifest: null, generator: null, name_hint: null, faces: null },
    },
  }
  const rows = Object.fromEntries(assemblyRows(asset))
  assert.equal(rows['物件数'], 4)
  assert.equal(rows['组成'], '2 模型 · 1 基础体 · 1 灯光')
  assert.equal(rows['尺寸'], '1.20 × 1.80 × 0.80 m')
  assert.equal(rows['安放方式'], '贴地')
  assert.equal(rows['引用模型'], '2 个')
  assert.equal(rows['可用状态'], '含 1 个不可用模型，无法完整放入场景')
  assert.equal(rows['来源场景'], 'cwdoc_src')
  assert.match(formatAssemblySummary(brief), /4 件.*2 模型.*1\.20 × 1\.80 × 0\.80 m/)

  // 2D canvas isolation and non-downloadable status.
  const image: Asset = { ...asset, id: 'ccas_img', kind: 'image', assembly: undefined, assembly_models: undefined }
  assert.equal(assemblyPlacementNotice, '组合资产只能放进 3D 场景')
  assert.equal(hasAssemblyAsset([image, asset]), true)
  assert.equal(isCanvasAsset(asset), false)
  assert.equal(isDownloadableAsset(asset), false)
  assert.equal(isDownloadableAsset(image), true)
  for (const selection of [[asset], [image, asset]]) {
    assert.throws(() => placementBatch(selection, [], '1', ['node'], 'change'), {
      message: assemblyPlacementNotice,
    })
  }
})
