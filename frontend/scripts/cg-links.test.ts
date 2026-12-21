import test from 'node:test'
import assert from 'node:assert/strict'
import { makeBlankSceneDoc } from '../src/cg-composite-demo/demoSceneData.ts'
import type { EvaluatedScene } from '../src/creative-scene/api.ts'
import { lensCamera } from '../src/cg-composite-demo/composition/geometry.ts'
import {
  asElement,
  createComposition,
  normal,
  type ElementImage,
} from '../src/cg-composite-demo/composition/document.ts'
import {
  canSync,
  eligible,
  inspectionKey,
  linkSummary,
  passGraph,
  planUpdates,
  type PassDescriptor,
} from '../src/cg-composite-demo/composition/passGraph.ts'
import { planDelivery, type PreviousPass } from '../src/cg-composite-demo/composition/delivery.ts'
import {
  keepNativeLayers,
  commitLinkedLayers,
  linkedLayers,
} from '../src/cg-composite-demo/composition/linkedLayers.ts'
import { assertContentWrite } from '../src/creative-image/state/contentPolicy.ts'
import { applyImageOps, type ImageOperation } from '../src/creative-image/state/apply.ts'
import { buildInverseOps } from '../src/creative-image/state/undo.ts'
import {
  activeCarriers,
  canReissue,
  contentType,
  planContentEdit,
  renderReplacement,
} from '../src/cg-composite-demo/composition/layerNodes.ts'
import type { ImageState } from '../src/creative-image/api.ts'
import type { ImageLayer } from '../src/creative-image/api.ts'
import type { VfxLayerCarrier } from '../src/cg-composite-demo/vfxTypes.ts'

function shot() {
  const scene = makeBlankSceneDoc().doc.scene as EvaluatedScene
  const [camera, box, key, fill] = scene.objects
  const doc = createComposition()
  const id = 'sample'
  scene.objects.push({ ...box, id })
  doc.entries[id] = {
    flags: asElement,
    role: 'element',
    image: { pixels: {}, source: { id: 'picture' } } as ElementImage,
    litBy: { [key.id]: true, [fill.id]: true },
  }
  doc.entries[box.id] = { flags: normal, role: 'geometry', litBy: { [fill.id]: false } }
  const graph = () => passGraph(scene, doc, lensCamera(scene, camera.id, 800))
  const before = graph()
  const pass = (input: PassDescriptor): PreviousPass => ({
    ...input,
    id: input.key,
    name: input.key,
    locked: false,
    edited: false,
    mode: 'live',
    receipt: { inputs: before.inputs(input, 'light'), split: 'light', digest: 'test' },
  })
  const body = pass({ key: 'object:' + id, objectId: id, shadow: false })
  const prop = pass({ key: 'object:' + box.id, objectId: box.id, shadow: false })
  const light = (lamp: string) =>
    pass({ key: 'illumination:' + id + ':' + lamp, objectId: id, shadow: false, channelId: lamp })
  const shade = pass({ key: 'cast:' + fill.id, channelId: fill.id, shadow: true })
  const main = light(key.id),
    rim = light(fill.id)
  const passes = [body, prop, main, rim, shade]
  const changes = () =>
    planUpdates(graph(), passes)
      .filter(canSync)
      .map((x) => x.pass.id)
  return { scene, camera, key, fill, box, doc, id, graph, body, prop, main, rim, shade, passes, changes }
}
test('GI · 换引擎需要重新分层，发光材质影响其他主体的间接光与反射，单灯直接光保持独立', () => {
  const { graph, box, id, main, prop, scene } = shot()
  scene.render.engine = 'realtime_gi'
  const previous = planUpdates(graph(), [prop, main])
  assert.ok(previous.every((p) => p.blocked?.includes('引擎')))
  const gi = graph()
  const list = ['indirect:', 'reflection:', 'illumination:'].map((prefix) => {
    const pass = prefix === 'illumination:' ? main : { ...main, key: prefix + id, channelId: undefined }
    return { ...pass, receipt: { ...pass.receipt!, inputs: gi.inputs(pass, 'light') } }
  })
  const pending = () =>
    planUpdates(graph(), list)
      .filter(canSync)
      .map((p) => p.pass.key)
  assert.deepEqual(pending(), [])
  box.material_slots = structuredClone(box.material_slots!)
  box.material_slots.main.params.emissive = '#ed3d18'
  assert.deepEqual(pending(), ['indirect:' + id, 'reflection:' + id])
  box.material_slots.main.params.opacity = 0.6
  assert.ok(pending().includes(main.id))
  const giOnly = planDelivery(list, 'lights', [])
  assert.equal(giOnly.replace.length, 3)
  const target = planDelivery(
    list,
    'lights',
    [{ id: main.channelId!, name: '主光', grouped: false, lights: [main.channelId!] }],
    { channelId: main.channelId },
  )
  assert.equal(target.issue, '')
  assert.deepEqual(target.replace, [list[2]])
})
test('关联 · 属性顺序、改名不失效，改灯只影响关联的几何和补光，阴影按总光归一', () => {
  const { key, fill, box, changes, prop, main, rim, shade } = shot()
  box.name = '新名字'
  box.primitive!.params = Object.fromEntries(Object.entries(box.primitive!.params ?? {}).reverse())
  assert.deepEqual(changes(), [])
  const old = key.light!.intensity
  key.light!.intensity = old + 1
  assert.deepEqual(changes(), [prop.id, main.id, shade.id])
  key.light!.intensity = old
  fill.light!.intensity += 0.4
  assert.deepEqual(changes(), [rim.id])
})
test('关联 · 历史图层按自己的输出档位分析，局部保护、灯组增益、镜头变化分别传播', () => {
  const { doc, id, key, changes, prop, main, shade, passes, camera } = shot()
  doc.entries[id].subject = {
    lampMasks: { [key.id]: [{ points: [{ x: 0.2, y: 0.5 }], erase: false, radius: 0.1 }] },
  }
  assert.deepEqual(changes(), [main.id])
  doc.groups = [{ id: 'g', name: '灯组', gain: 0.3, lights: [key.id] }]
  assert.deepEqual(changes(), [prop.id, main.id, shade.id])
  camera.transform.position[0] += 1
  assert.deepEqual(
    changes(),
    passes.map((p) => p.id),
  )
})
test('关联 · 锁定、手修和冻结受保护，源图层变化不阻止使用已提取快照', () => {
  const { doc, id, key, graph, passes, prop, main, rim, shade } = shot()
  key.light!.intensity += 1
  prop.locked = true
  main.protection = '像素已手修'
  shade.mode = 'frozen'
  const result = planUpdates(
    graph(),
    passes.filter((p) => p !== rim),
  )
  assert.equal(result.length, 4)
  assert.equal(result.filter(canSync).length, 0)
  assert.equal(result.find((r) => r.pass.id === prop.id)?.blocked, '图层已锁定')
  delete main.protection
  const source = doc.entries[id].image!.source
  source.fromLayer = 'layer'
  source.layerVersion = 'old'
  assert.ok(canSync(planUpdates(graph(), [main])[0]))
  assert.equal(source.layerVersion, 'old')
})
test('关联 · 原生撤销、重做后按像素版本找到来源，不把蒙版与不透明度当成像素改动', () => {
  const { main, rim } = shot()
  const layer: ImageLayer = {
    demo_node: { type: 'renderPass', source: 'old' },
    id: 'test',
    name: '产品',
    visible: true,
    opacity: 0.5,
    mask: { enabled: true },
    manifest_root_id: 'old',
  } as ImageLayer
  const meta: Record<string, VfxLayerCarrier> = {
    new: {
      kind: 'composite',
      pass: 'p',
      family: 'f',
      shadow: false,
      appearance: 'init',
      pixelRoot: 'new',
      receipt: main.receipt,
    },
    old: {
      kind: 'composite',
      pass: 'p',
      family: 'f',
      shadow: false,
      pixelRoot: 'old',
      receipt: rim.receipt,
    },
  }
  const read = () => linkedLayers([layer], activeCarriers([layer], meta), (a, b) => a === b)[0]
  assert.equal(read().receipt, rim.receipt)
  assert.equal(read().protection, undefined)
  layer.manifest_root_id = 'paint'
  assert.ok(read().protection)
  layer.demo_node = { type: 'renderPass', source: 'new' }
  layer.manifest_root_id = 'new'
  assert.equal(read().receipt, main.receipt)
  layer.offset_x = 20
  assert.equal(read().protection, undefined)
})

test('关联 · 组内关灯可以更新，跨组调整时原位更新避免重复叠光', () => {
  const { key, fill, graph, doc, main } = shot()
  doc.groups = [{ id: 'group', lights: [key.id, fill.id], name: '产品', gain: 1 }]
  const pass: PreviousPass = { ...main, channelId: 'group', members: [key.id, fill.id] }
  pass.receipt = { split: 'group', digest: 'test', inputs: graph().inputs(pass, 'group') }
  key.visible = false
  const item = () => planUpdates(graph(), [pass])[0]
  assert.equal(item().blocked, undefined)
  assert.ok(canSync(item()))
  doc.groups[0].lights = [fill.id]
  assert.equal(item().blocked, '灯组成员已变，请重新分层')
  assert.equal(canSync(item()), false)
})
test('单件渲染 · 检查本体、阴影像素及上层组锁，保留独立手修', () => {
  const ids = ['body', 'shadow']
  const layers = [
    { id: 'body', manifest_root_id: 'a' },
    { id: 'shadow', manifest_root_id: 'b', parent_id: 'g' },
    { id: 'g' },
  ] as ImageLayer[]
  const meta = {
    body: { kind: '3d-prop', pixelRoot: 'a' },
    shadow: { kind: '3d-shadow', pixelRoot: 'b', linkedSubjectLayerId: 'body' },
  } as Record<string, VfxLayerCarrier>
  const protect = () => keepNativeLayers(ids, layers, meta, (a, b) => a === b)
  assert.equal(protect(), false)
  layers[2].locked_all = true
  assert.equal(protect(), true)
  layers[2].locked_all = false
  layers[1].manifest_root_id = 'hand'
  assert.equal(protect(), true)
  layers[1].manifest_root_id = 'b'
  layers[0].offset_x = 4
  assert.equal(protect(), false)
  layers[1].demo_node = { type: 'raster', origin: 'shadow' }
  assert.equal(protect(), true)
})

test('场景变动与可写范围独立，撤销后重新依据输入判断是否需重新分层', () => {
  const { main } = shot()
  const before = main.receipt!.inputs
  const current = { ...before, 渲染引擎: 'realtime_gi' }
  const layer = {
    id: 'body',
    visible: true,
    manifest_root_id: 'a',
    demo_node: { type: 'renderPass', source: 'body' },
  } as ImageLayer
  const meta = {
    body: {
      kind: 'composite',
      family: 'f',
      pixelRoot: 'a',
      pass: 'test',
      shadow: false,
      receipt: { ...main.receipt!, inputs: { ...before, 渲染引擎: 'workbench' } },
    },
  } as Record<string, VfxLayerCarrier>
  const summary = () =>
    linkSummary(
      linkedLayers([layer], meta, (a, b) => a === b, {
        [inspectionKey('test', main.receipt!.split)]: current,
      }),
    )
  assert.deepEqual(summary(), { changed: 1, hidden: 0, needRebuild: true, ready: 0, all: 0 })
  current.渲染引擎 = 'workbench'
  assert.equal(summary().changed, 0)
  current.机位 = 'new'
  layer.locked_all = true
  assert.deepEqual(summary(), { changed: 1, hidden: 0, needRebuild: false, ready: 0, all: 0 })
  layer.locked_all = false
  assert.equal(summary().ready, 1)
})

test('重新分层后，显示旧版对比不会重复参与联动，撤销新版可恢复旧版关联', () => {
  const { main } = shot()
  const older = {
    id: 'older',
    name: '旧版',
    visible: true,
    manifest_root_id: 'a',
    demo_node: { type: 'renderPass', source: 'older', archived: true },
  } as ImageLayer
  const newer: ImageLayer = {
    ...older,
    id: 'newer',
    name: '新版',
    manifest_root_id: 'b',
    demo_node: { type: 'renderPass', source: 'newer' },
  }
  const m = {
    kind: 'composite' as const,
    pass: 'p',
    family: 'f',
    shadow: false,
    pixelRoot: 'a',
    receipt: main.receipt,
  }
  const meta = { older: m, newer: { ...m, pixelRoot: 'b' } }
  assert.deepEqual(
    linkedLayers([older, newer], meta, (a, b) => a === b).map((l) => l.id),
    ['newer'],
  )
  older.demo_node = { type: 'renderPass', source: 'older' }
  assert.deepEqual(
    linkedLayers([older], meta, (a, b) => a === b).map((l) => l.id),
    ['older'],
  )
})

const render: ImageLayer = {
  id: 'render',
  kind: 'pixel',
  name: '玻璃',
  demo_node: { type: 'renderPass', source: 'scene-output' },
  manifest_root_id: 'root',
  pixel_bounds: { x: 0, y: 0, width: 240, height: 160 },
  parent_id: null,
  order: 4,
  offset_x: 12,
  offset_y: 9,
  opacity: 0.65,
  blend_mode: 'multiply',
  visible: true,
  color_tag: 'blue',
  locked_all: false,
  locked_position: false,
  fill_opacity: 1,
  mask: { enabled: true, density: 1, default_fill: 'white', feather: 0 },
}
test('写入权限 · 所有渲染缓存拒绝直接改画、重绘和合并，允许蒙版和非破坏变换', () => {
  const pixels = renderReplacement(render, 'replacement', render.pixel_bounds)
  const mask: ImageOperation = { op: 'set_mask_pixels', id: render.id, manifest_root_id: 'mask' }
  assert.throws(() => assertContentWrite([render], [mask, pixels]), /栅格化/)
  assert.throws(() => assertContentWrite([render], [pixels], 'transform'), /栅格化/)
  assert.throws(
    () => assertContentWrite([render], [{ op: 'merge_layers', ids: [render.id], layer: render }]),
    /栅格化/,
  )
  assert.throws(
    () =>
      assertContentWrite(
        [render],
        [{ op: 'repaint_layer', id: render.id, params: {}, manifest_root_id: 'x' }],
      ),
    /栅格化/,
  )
  assert.doesNotThrow(() =>
    assertContentWrite([render], [mask, { op: 'update_layers', layers: [{ id: render.id, opacity: 0.1 }] }]),
  )
  assert.doesNotThrow(() => assertContentWrite([render], [pixels], 'render'))
  const affine = {
    ...render,
    transform_source: {
      pixel_bounds: render.pixel_bounds,
      manifest_root_id: 'root',
      rotation_rad: 0.2,
      scale_x: 0.9,
      scale_y: 0.9,
    },
  }
  const result = renderReplacement(affine, 'new', render.pixel_bounds)
  assert.equal(result.op, 'set_layer_pixels')
  assert.deepEqual(result.transform_source, { ...affine.transform_source, manifest_root_id: 'new' })
  assert.throws(() => renderReplacement(affine, 'new', { width: 2, height: 2 }), /尺寸/)
})
test('节点 · 复制保留链接，栅格化只保留来源，撤销一次恢复关联和图层属性', () => {
  const { main } = shot()
  const registry = {
    'scene-output': {
      kind: 'composite' as const,
      pass: 'object',
      family: 'a',
      shadow: false,
      pixelRoot: 'root',
      receipt: main.receipt,
    },
  }
  const state = {
    schema_version: 1,
    layers: [render],
    canvas: { width: 240, height: 160, ppi: 72 },
  } as ImageState
  const rows = (ls: ImageLayer[]) => linkedLayers(ls, activeCarriers(ls, registry), (a, b) => a === b)
  const dup = applyImageOps(state, [
    { op: 'duplicate_layers', layers: [{ source_id: 'render', id: 'dup', order: 9, parent_id: null }] },
  ])
  assert.equal(rows(dup.layers).length, 2)
  for (const action of ['paint', 'clip', 'rasterize', 'copy'] as const) {
    const { ops, id } = planContentEdit(dup.layers, 'dup', action, 'new')
    const next = applyImageOps(dup, ops)
    const target = next.layers.find((l) => l.id === id)!
    assert.equal(contentType(target), 'raster')
    assert.deepEqual(next.layers[0], render)
    assert.equal(rows(next.layers).length, action === 'rasterize' ? 1 : 2)
    if (action === 'paint' || action === 'clip') {
      assert.equal(target.clipped, action === 'clip')
      assert.equal(target.manifest_root_id, undefined)
    } else {
      assert.equal(target.id, action === 'copy' ? 'new' : 'dup')
      assert.equal(canReissue(target, registry), true)
      assert.equal(target.manifest_root_id, render.manifest_root_id)
      assert.deepEqual(target.mask, render.mask)
      assert.throws(
        () => assertContentWrite([target], [renderReplacement(target, 'new', render.pixel_bounds)], 'render'),
        /解除/,
      )
    }
    const inverse = buildInverseOps(dup, ops)!
    assert.deepEqual(applyImageOps(next, inverse.inverseOps), dup)
  }
})
test('节点 · 父组上锁拒绝栅格化，复制剪贴基底保留原剪贴栈', () => {
  const locked = { ...render, id: 'g', kind: 'group' as const, locked_all: true }
  assert.throws(
    () => planContentEdit([locked, { ...render, parent_id: 'g' }], render.id, 'rasterize', 'new'),
    /锁定/,
  )
  const ls = [render, { ...render, id: 'clip', order: 9, clipped: true }]
  const copy = planContentEdit(ls, render.id, 'copy', 'new')
  assert.equal(copy.hidden, true)
  assert.equal(copy.ops.length, 1)
  const op = copy.ops[0]
  assert.equal(op.op, 'add_layers')
  assert.equal(op.layers[0].visible, false)
  assert.ok(op.layers[0].order > ls[1].order)
})

test('隐藏及其上级开关只决定批量范围，切换显示即重算，单层不绕过锁或分层保护', () => {
  const { main, graph, key } = shot()
  const meta = {
    'scene-output': {
      kind: 'composite' as const,
      family: 'f',
      pass: main.key,
      pixelRoot: 'root',
      shadow: false,
      objectId: main.objectId,
      lightId: key.id,
      receipt: main.receipt,
    },
  }
  key.light!.intensity *= 2
  const inputs = graph().inputs(main, 'light')
  const inspection = { [inspectionKey(main.key, 'light')]: inputs }
  const group: ImageLayer = {
    ...render,
    demo_node: undefined,
    kind: 'group',
    id: 'g',
    order: 10,
    visible: false,
  }
  const clipped = { ...render, id: 'clipped', clipped: true, order: 6 }
  const layers = [{ ...render, visible: false }, clipped, group, { ...render, id: 'child', parent_id: 'g' }]
  const rows = () => linkedLayers(layers, activeCarriers(layers, meta), (a, b) => a === b, inspection)
  const pending = rows()
  assert.deepEqual(linkSummary(pending), { changed: 3, hidden: 3, ready: 0, all: 3, needRebuild: false })
  assert.deepEqual(pending.map((p) => p.hidden).sort(), ['clip', 'group', 'layer'])
  assert.equal(planDelivery(pending, 'all', []).replace.length, 0)
  const items = planUpdates(graph(), pending)
  assert.equal(items.filter(canSync).length, 0)
  assert.equal(items.filter((i) => eligible(i.pass, 'all')).length, 3)
  assert.equal(items.filter((i) => eligible(i.pass, { layer: 'child' })).length, 1)
  const child = pending.find((p) => p.id === 'child')!
  const frozen = { ...child, mode: 'frozen' as const }
  assert.ok(!eligible(frozen, 'all') && eligible(frozen, { layer: 'child' }))
  for (const stop of [{ locked: true }, { issue: '重新分层' }, { protection: '手绘' }]) {
    assert.ok(!eligible({ ...child, ...stop }, { layer: 'child' }))
    assert.ok(!eligible({ ...child, ...stop }, 'all'))
  }
  layers[0].visible = true
  assert.deepEqual(linkSummary(rows()), { changed: 3, hidden: 1, ready: 2, all: 3, needRebuild: false })
  const incompatible = {
    ...child,
    pending: ['渲染引擎'],
    issue: '请重新分层',
    receipt: { ...main.receipt!, inputs: { 渲染引擎: 'old' } },
  }
  assert.equal(linkSummary([...rows().filter((p) => !p.hidden), incompatible]).ready, 2)
  group.visible = true
  assert.equal(linkSummary(rows()).ready, 3)
  assert.equal(planDelivery(rows(), 'all', []).replace.length, 3)
})

test('同源副本像素相同时，确认最新只影响选定层，其他隐藏或冻结副本仍有待更新提示', async () => {
  const { main } = shot()
  const registry = {
    'scene-output': {
      kind: 'composite' as const,
      family: 'f',
      pass: main.key,
      pixelRoot: 'root',
      shadow: false,
      receipt: main.receipt,
    },
  }
  const layers = [render, { ...render, id: 'copy', visible: false }]
  const checked = { ...main.receipt!, inputs: { ...main.receipt!.inputs, 机位: 'new' } }
  const result = {
    revision: 'r',
    layers: [],
    replace: [],
    onlyShadows: false,
    document: createComposition(),
    sync: { skipped: 1, checked: 1, unchanged: [{ id: render.id, receipt: checked }] },
  }
  const session = {
    snapshot: () => ({ projected: { layers }, base: { revision: 'r' } }),
    samePixelRoot: (a: string, b: string) => a === b,
  } as unknown as Parameters<typeof commitLinkedLayers>[1]
  const { updated, ids } = await commitLinkedLayers(
    result,
    session,
    activeCarriers(layers, registry),
    async () => {
      throw Error('不应写入像素')
    },
  )
  assert.deepEqual(ids, [])
  const rows = linkedLayers(layers, activeCarriers(layers, { ...registry, ...updated }), (a, b) => a === b, {
    [inspectionKey(main.key, 'light')]: checked.inputs,
  })
  assert.deepEqual(linkSummary(rows), { changed: 1, hidden: 1, ready: 0, all: 1, needRebuild: false })
})
