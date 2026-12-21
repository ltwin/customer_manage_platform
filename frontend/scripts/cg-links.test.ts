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
  passGraph,
  planUpdates,
  type PassDescriptor,
} from '../src/cg-composite-demo/composition/passGraph.ts'
import { planDelivery, type PreviousPass } from '../src/cg-composite-demo/composition/delivery.ts'
import {
  keepNativeLayers,
  linkSummary,
  linkedLayers,
} from '../src/cg-composite-demo/composition/linkedLayers.ts'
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
test('关联 · 锁定、手修、冻结和独立受保护，源图层变化不阻止使用已提取快照', () => {
  const { doc, id, key, graph, passes, prop, main, rim, shade } = shot()
  key.light!.intensity += 1
  prop.locked = true
  main.protection = '像素已手修'
  rim.mode = 'independent'
  shade.mode = 'frozen'
  const result = planUpdates(graph(), passes)
  assert.equal(result.length, 4)
  assert.equal(result.filter(canSync).length, 0)
  assert.equal(result.find((r) => r.pass === prop)?.blocked, '图层已锁定')
  delete main.protection
  const source = doc.entries[id].image!.source
  source.fromLayer = 'layer'
  source.layerVersion = 'old'
  assert.ok(canSync(planUpdates(graph(), [main])[0]))
  assert.equal(source.layerVersion, 'old')
})
test('关联 · 原生撤销、重做后按像素版本找到来源，不把蒙版与不透明度当成像素改动', () => {
  const { main, rim } = shot()
  const layer = {
    id: 'test',
    name: '产品',
    visible: true,
    opacity: 0.5,
    mask: { enabled: true },
    manifest_root_id: 'old',
  } as ImageLayer
  const meta: Record<string, VfxLayerCarrier> = {
    test: {
      kind: 'composite',
      pass: 'p',
      family: 'f',
      shadow: false,
      appearance: 'init',
      pixelRoot: 'new',
      receipt: main.receipt,
      versions: [{ root: 'old', receipt: rim.receipt! }],
    },
  }
  const read = () => linkedLayers([layer], meta, (a, b) => a === b)[0]
  assert.equal(read().receipt, rim.receipt)
  assert.equal(read().protection, undefined)
  layer.manifest_root_id = 'paint'
  assert.ok(read().protection)
  layer.manifest_root_id = 'new'
  assert.equal(read().receipt, main.receipt)
  layer.offset_x = 20
  assert.ok(read().protection)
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
  assert.equal(protect(), true)
})

test('场景变动与可写范围独立，撤销后重新依据输入判断是否需重新分层', () => {
  const { main } = shot()
  const before = main.receipt!.inputs
  const current = { ...before, 渲染引擎: 'realtime_gi' }
  const layer = { id: 'body', visible: true, manifest_root_id: 'a' } as ImageLayer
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
  const summary = () => linkSummary(linkedLayers([layer], meta, (a, b) => a === b, { body: current }))
  assert.deepEqual(summary(), { changed: 1, needRebuild: true, ready: 0 })
  current.渲染引擎 = 'workbench'
  assert.equal(summary().changed, 0)
  current.机位 = 'new'
  layer.locked_all = true
  assert.deepEqual(summary(), { changed: 1, needRebuild: false, ready: 0 })
  layer.locked_all = false
  assert.equal(summary().ready, 1)
})

test('重新分层后，显示旧版对比不会重复参与联动，撤销新版可恢复旧版关联', () => {
  const { main } = shot()
  const older = { id: 'older', name: '旧版', visible: true, manifest_root_id: 'a' } as ImageLayer
  const newer = { ...older, id: 'newer', name: '新版', manifest_root_id: 'b' }
  const m = {
    kind: 'composite' as const,
    pass: 'p',
    family: 'f',
    shadow: false,
    pixelRoot: 'a',
    receipt: main.receipt,
  }
  const meta = { older: { ...m, replacedBy: ['newer'] }, newer: { ...m, pixelRoot: 'b' } }
  assert.deepEqual(
    linkedLayers([older, newer], meta, (a, b) => a === b).map((l) => l.id),
    ['newer'],
  )
  assert.deepEqual(
    linkedLayers([older], meta, (a, b) => a === b).map((l) => l.id),
    ['older'],
  )
})
