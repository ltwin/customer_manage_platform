import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3, Quaternion, Box3 } from 'three'
import { removeSpecks, contactPoints } from '../src/cg-composite-demo/composition/matte.ts'
import {
  createComposition,
  normal,
  catcher,
  blocker,
  isLit,
  entryFor,
  duplicateEntries,
  renderables,
  shadowSet,
  sceneForGeometry,
  type ElementImage,
} from '../src/cg-composite-demo/composition/document.ts'
import {
  drawSurface,
  changeDepth,
  imageObject,
  lightAt,
  aimLight,
  lightAngles,
  proxyFor,
  studioObjects,
  surface,
  toPosition,
  projectLight,
} from '../src/cg-composite-demo/composition/commands.ts'
import {
  elementGeometry,
  fitSupport,
  fittedPlane,
  intersectFloor,
  lensCamera,
  refitMask,
} from '../src/cg-composite-demo/composition/geometry.ts'
import { sceneLights, projections } from '../src/cg-composite-demo/composition/light.ts'
import { CompositionHistory } from '../src/cg-composite-demo/composition/history.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { supportAt } from '../src/cg-composite-demo/composition/surfaces.ts'
import { makeBlankSceneDoc } from '../src/cg-composite-demo/demoSceneData.ts'
import type { EvaluatedScene, SceneObject } from '../src/creative-scene/api.ts'

function blank(roll = 0) {
  const scene = makeBlankSceneDoc().doc.scene as EvaluatedScene
  const [lens, box, key, fill] = scene.objects
  lens.transform.rotation = new Quaternion()
    .setFromAxisAngle(new Vector3(0, 0, 1), (roll * Math.PI) / 180)
    .toArray()
  if (roll) Object.assign(lens.camera!, { photoCenter: { x: 0.48, y: 0.52 } })
  const { camera } = lensCamera(scene, lens.id, 1200)
  return { scene, camera, objects: scene.objects, box, key, fill }
}
function asset(): ElementImage {
  const canvas = (width: number, height: number) => ({ width, height }) as HTMLCanvasElement
  return {
    source: { id: 'p', title: '茶具', pixels: canvas(1200, 800) },
    pixels: canvas(240, 320),
    bounds: { x: 360, y: 350, width: 240, height: 320 },
  }
}

test('接影地面与布景命令只产生普通几何和原生灯，可混用且不覆盖原物件', () => {
  const { objects, camera } = blank()
  const doc = createComposition()
  const floor = surface(objects, 'ground')
  assert.equal(floor.object.primitive!.builtin, 'ground@1')
  assert.equal(floor.object.locked, false)
  assert.deepEqual(floor.entry!.flags, catcher)
  assert.deepEqual(surface(objects, 'pillar').entry!.flags, blocker)
  assert.equal(surface(objects, 'wall').entry!.flags.block, true)
  const additions = studioObjects(objects, camera, false)
  assert.equal(objects.length, 4)
  assert.equal(additions.length, 4)
  assert.ok(additions.slice(0, 2).every((item) => item.object.primitive && item.entry?.flags.visible))
  assert.ok(additions.slice(2).every((item) => item.object.kind === 'light' && item.object.light?.cast_shadow))
  assert.ok(!studioObjects(objects, camera, true).some((item) => item.object.primitive?.builtin === 'ground@1'))
  assert.deepEqual(entryFor(doc, objects[1].id).flags, normal)
})

test('倾斜、偏轴机位在原片上绘制墙体和匹配光向均使用同一组相机射线', () => {
  const { objects, camera } = blank(-17)
  const screen = (x: number, y: number, z: number) => {
    const n = new Vector3(x, y, z).project(camera)
    return { x: (n.x + 1) / 2, y: (1 - n.y) / 2 }
  }
  const wall = drawSurface(objects, camera, 'wall', [screen(-1, 0, -1), screen(1, 0, -1), screen(0, 1.5, -1)])
  const point = new Vector3(1, 0, 0).applyMatrix4(worldOf([...objects, wall.object])(wall.object.id))
  assert.ok(point.distanceTo(new Vector3(1, 0, -1)) < 1e-6)
  assert.ok(Math.abs(Number(wall.object.primitive!.params!.height) - 1.5) < 1e-6)
  const light = projectLight(camera, screen(0, 0, 0), screen(-1, 0, 0), 1)
  assert.ok(Math.abs(light.azimuth - 90) < 1e-6 && Math.abs(light.elevation - 45) < 1e-6)
  assert.throws(() => drawSurface(objects, camera, 'pillar', [screen(0, 1.1, 0)]), /地平线/)
})

test('摆放取射线与实际地面的交点，拒绝平行及相机后方', () => {
  const eye = new Vector3(1, 2, 4)
  const hit = intersectFloor(eye, new Vector3(-1, -2, -5).normalize())!
  assert.ok(Math.hypot(hit.x, hit.z + 1) < 1e-8)
  assert.equal(intersectFloor(eye, new Vector3(0, 0, -1)), undefined)
  assert.equal(intersectFloor(eye, new Vector3(0, 1, -1)), undefined)
})

test('所有有效灯随父级变换，隐藏组同时停用灯和投影，点光、聚光与面光生成六面深度', () => {
  const { scene, objects, camera, key, box } = blank()
  const group: SceneObject = { ...box, id: 'parent', kind: 'group', primitive: undefined }
  const a = sceneLights(scene)[0].axis
  group.transform = {
    ...group.transform,
    rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2).toArray(),
  }
  objects.push(group)
  box.parent_id = key.parent_id = group.id
  const b = sceneLights(scene)[0].axis
  assert.ok(new Vector3(a.z, a.y, -a.x).distanceTo(b) < 1e-5)
  const direction = aimLight(objects, key, -45, 42)
  key.transform = direction.transform!
  assert.deepEqual(lightAngles(objects, key.id), { azimuth: -45, elevation: 42 })
  for (const type of ['spot', 'area'] as const) objects.push(lightAt(objects, camera, type).object)
  const lights = sceneLights(scene)
  assert.deepEqual(
    lights.map((l) => projections(l, new Box3()).cameras.length),
    [1, 6, 6, 6],
  )
  assert.deepEqual(renderables(objects), [box])
  group.visible = false
  assert.equal(renderables(objects).length, 0)
  assert.equal(sceneLights(scene).length, 3)
})

test('同源多元素各自关联任意数量的代理和灯，停用替代投影时恢复原轮廓', () => {
  const { scene, objects, camera, key, fill } = blank()
  const input = asset()
  const a = imageObject(objects, camera, input, false, 0, 2)
  const b = imageObject([...objects, a.object], camera, input, false, 1, 2)
  objects.push(a.object, b.object)
  assert.notEqual(a.object.id, b.object.id)
  assert.notEqual(a.object.name, b.object.name)
  assert.notDeepEqual(a.object.transform.position, b.object.transform.position)
  assert.equal(a.entry!.image!.source, b.entry!.image!.source)
  assert.equal(isLit(a.entry!, key.id), false)
  a.entry!.litBy = { [key.id]: true }
  assert.equal(isLit(a.entry!, key.id), true)
  assert.equal(isLit(b.entry!, key.id), false)
  const p = proxyFor(objects, a.object, 'box'),
    q = proxyFor(objects, a.object, 'pillar')
  objects.push(p.object, q.object)
  const doc = createComposition()
  for (const item of [a, b, p, q]) {
    doc.entries[item.object.id] = item.entry!
    if (item.entry!.proxyFor) item.entry!.castsFor = { [fill.id]: false }
  }
  const casters = (light: string) =>
    shadowSet(
      renderables(objects).map((object) => ({ object, entry: entryFor(doc, object.id) })),
      light,
    )
  assert.deepEqual([...casters(key.id)].slice(1), [b.object.id, p.object.id, q.object.id])
  assert.deepEqual([...casters(fill.id)].slice(1), [a.object.id, b.object.id])
  p.object.visible = q.object.visible = false
  assert.ok(casters(key.id).has(a.object.id))
  const moved = new Vector3(0.35, 0, -1)
  const root = new Vector3().fromArray(a.object.transform.position)
  a.object.transform = toPosition(objects, a.object, moved, root)
  assert.ok(new Vector3().setFromMatrixPosition(worldOf(objects)(p.object.id)).distanceTo(moved) < 1e-6)
  const duplicate = duplicateEntries(
    doc,
    new Map([
      [a.object.id, 'a2'],
      [p.object.id, 'p2'],
      [key.id, 'k2'],
    ]),
  )
  assert.equal(duplicate.entries.p2.proxyFor, 'a2')
  assert.equal(duplicate.entries.a2.litBy!.k2, true)
  assert.equal(doc.entries[p.object.id].proxyFor, a.object.id)
  const geometry = sceneForGeometry(scene, doc)
  assert.equal(geometry.objects.find((o) => o.id === a.object.id)!.kind, 'group')
  assert.equal(a.object.kind, 'primitive')
})

test('原位遮挡与二次裁边保持源图像素位置，荷兰角亦然', () => {
  const { objects, camera } = blank(13)
  const a = imageObject(objects, camera, asset(), true)
  assert.deepEqual(a.entry!.flags, blocker)
  const image = a.entry!.image!
  const second = { ...image, bounds: { x: 390, y: 380, width: 160, height: 260 } }
  second.registration = refitMask(image, second, a.object)
  const m = worldOf([...objects, a.object])(a.object.id)
  for (const el of [image, second]) {
    const g = elementGeometry(a.object, el)
    const pos = g.getAttribute('position'),
      uv = g.getAttribute('uv'),
      r = el.bounds
    for (let i = 0; i < pos.count; i++) {
      const projected = new Vector3().fromBufferAttribute(pos, i).applyMatrix4(m).project(camera)
      const x = (projected.x + 1) * 600,
        y = (1 - projected.y) * 400
      assert.ok(Math.abs(x - r.x - uv.getX(i) * r.width) < 0.04)
      assert.ok(Math.abs(y - r.y - (1 - uv.getY(i)) * r.height) < 0.04)
    }
    g.dispose()
  }
})

test('原生变换与合成编辑共用撤销次序，新建物件和复制不丢失来源', () => {
  const history = new CompositionHistory(),
    before = createComposition()
  const after = { ...before, entries: { x: { role: 'surface' as const, flags: catcher } } }
  history.push(2, before, after, '接影')
  const duplicate = duplicateEntries(after, new Map([['x', 'y']]))
  assert.equal(history.precedes('undo', 3), false)
  assert.equal(history.precedes('undo', 1), true)
  const undone = history.turn('undo', duplicate)!.next
  assert.equal(undone.entries.x, undefined)
  assert.deepEqual(undone.entries.y.flags, catcher)
  assert.equal(history.precedes('redo', 3), true)
  assert.equal(history.precedes('redo', 1), false)
  assert.deepEqual(history.turn('redo', undone)!.next, duplicate)
  history.turn('undo', duplicate)
  history.branch()
  assert.equal(history.precedes('redo', undefined), false)
})

test('去孤点保留细发和独立道具，不跨行连接', () => {
  const data = new Uint8ClampedArray(8 * 6 * 4)
  for (const n of [0, 9, 18, 27, 7, 23, 31, 39, 47]) data[n * 4 + 3] = 130
  removeSpecks(data, 8, 6)
  assert.equal(data[7 * 4 + 3], 0)
  assert.equal(data[3], 130)
  assert.equal(data[27 * 4 + 3], 130)
  assert.equal(data[47 * 4 + 3], 130)
})

test('两点支撑沿原机位射线校正投影面，不改变屏幕轮廓', () => {
  const w = 120,
    h = 8,
    alpha = new Uint8ClampedArray(w * h * 4)
  for (let x = 15; x < 37; x++) alpha[4 * (w * 7 + x) + 3] = 255
  assert.equal(contactPoints(alpha, w, h, 100), undefined)
  for (let x = 72; x < 93; x++) alpha[4 * (w * 4 + x) + 3] = 255
  const supports = contactPoints(alpha, w, h, 100)!
  assert.deepEqual(
    supports.map((p) => p.y),
    [0, 0.03],
  )
  const eye = new Vector3(0, 1, 4),
    front = new Vector3(-0.24, 0, 0),
    behind = new Vector3(0.22, 0.05, 0)
  const fit = fittedPlane(eye, front, behind)!
  assert.ok(Math.abs(fit(front)!.y) < 1e-7 && Math.abs(fit(behind)!.y) < 1e-7)
  const head = new Vector3(0.16, 1.5, 0)
  assert.ok(fit(head)!.sub(eye).normalize().distanceTo(head.sub(eye).normalize()) < 1e-7)
  assert.equal(fittedPlane(eye, front, front), undefined)
})

test('荷兰角下放置在抬高的台面及每一级踏步，跳过正在移动的物件本身', () => {
  const { scene, objects, camera, box } = blank(12)
  const doc = createComposition()
  function hit(position: Vector3) {
    const pt = position.clone().project(camera)
    return supportAt(scene, doc, camera, { x: (pt.x + 1) / 2, y: (1 - pt.y) / 2 }, box.id)
  }
  assert.equal(hit(new Vector3()), undefined)
  const table = surface(objects, 'box', new Vector3(0, 0.05, 0), 0.3, { height: 0.56 })
  objects.push(table.object)
  doc.entries[table.object.id] = table.entry!
  const center = new Vector3(0.1, 0.61, 0.1)
  assert.ok(hit(center)!.distanceTo(center) < 1e-6)
  table.object.visible = false
  const stairs = surface(objects, 'stairs', new Vector3(), 0, { height: 0.6, depth: 1.6 })
  objects.push(stairs.object)
  doc.entries[stairs.object.id] = stairs.entry!
  for (let i = 0; i < 4; i++) {
    const p = new Vector3(0, (i + 1) * 0.15, 0.6 - i * 0.4)
    assert.ok(hit(p)!.distanceTo(p) < 1e-6)
  }
})

test('替换宽高比不同的素材等比缩放，重复修边不会累计拉伸', () => {
  const { objects, camera } = blank()
  const before = asset()
  const { object } = imageObject(objects, camera, before, false)
  const after = asset()
  after.source = { ...after.source, id: 'p2', pixels: { width: 500, height: 900 } as HTMLCanvasElement }
  after.bounds = { x: 0, y: 0, width: 500, height: 900 }
  after.registration = refitMask(before, after, object)
  for (const item of [after, { ...after, registration: refitMask(after, after, object) }]) {
    const geometry = elementGeometry(object, item)
    geometry.computeBoundingBox()
    const size = geometry.boundingBox!.getSize(new Vector3())
    assert.ok(Math.abs(size.x / size.y - 5 / 9) < 1e-5)
    geometry.dispose()
  }
})

test('两点支撑保留父级旋转、离地高度和原机位投影', () => {
  const { objects, camera } = blank()
  const { object, entry } = imageObject(objects, camera, asset(), false)
  const parent = {
    ...object,
    kind: 'group' as const,
    id: 'parent',
    primitive: undefined,
    transform: {
      ...object.transform,
      position: [0, 0.1, 0],
      rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.2).toArray(),
    },
  }
  object.parent_id = parent.id
  const world = worldOf([...objects, parent, object])(object.id)
  const original = entry!.image!
  const fitted = fitSupport(original, object, camera, world, [
    { x: 0.2, y: 0 },
    { x: 0.8, y: 0.025 },
  ])
  assert.ok(fitted)
  const before = elementGeometry(object, original)
  const after = elementGeometry(object, { ...original, fitted })
  const point = (g: typeof after, i: number) =>
    new Vector3().fromBufferAttribute(g.getAttribute('position'), i).applyMatrix4(world).project(camera)
  for (let i = 0; i < before.getAttribute('position').count; i++) {
    const p = point(before, i),
      q = point(after, i)
    assert.ok(Math.hypot(p.x - q.x, p.y - q.y) < 1e-6)
  }
  before.dispose()
  after.dispose()
})

test('高于地平线的吊牌可原位遮挡，移动深度保持偏轴斜构图和同组代理投影位置', () => {
  const { objects, camera } = blank(-18)
  const input = asset()
  input.bounds = { ...input.bounds, y: 18, height: 156 }
  input.pixels = { width: 240, height: 156 } as HTMLCanvasElement
  const { object, entry } = imageObject(objects, camera, input, true)
  assert.equal(entry!.image!.floating, true)
  assert.deepEqual(entry!.flags, blocker)
  objects.push(object)
  const child = proxyFor(objects, object, 'box', entry!.image)
  objects.push(child.object)
  const g = elementGeometry(object, entry!.image!)
  const first = new Vector3().fromBufferAttribute(g.getAttribute('position'), 0)
  for (const depth of [2.1, 5.8, 1.2]) {
    const before = worldOf(objects)
    const v = new Vector3(0.02, 0.03, 0.04)
    const projected = v.clone().applyMatrix4(before(child.object.id)).project(camera)
    object.transform = changeDepth(objects, object, camera, depth)!
    const world = worldOf(objects)
    const pt = first.clone().applyMatrix4(world(object.id))
    assert.ok(Math.abs(pt.clone().applyMatrix4(camera.matrixWorldInverse).z + depth) < 1e-5)
    pt.project(camera)
    assert.ok(Math.abs((pt.x + 1) * 600 - input.bounds.x) < 0.002)
    assert.ok(Math.abs((1 - pt.y) * 400 - input.bounds.y) < 0.002)
    const next = v.applyMatrix4(world(child.object.id)).project(camera)
    assert.ok(Math.hypot(next.x - projected.x, next.y - projected.y) < 0.00001)
  }
  assert.equal(changeDepth(objects, object, camera, -1), undefined)
  g.dispose()
})
