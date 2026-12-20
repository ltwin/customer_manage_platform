import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { BoxGeometry, PerspectiveCamera, PlaneGeometry, Vector3 } from 'three'
import { applyTool, withNormal } from '../src/cg-composite-demo/composition/subject/tools.ts'
import { silhouette } from '../src/cg-composite-demo/composition/subject/field.ts'
import {
  fitModel,
  mappedPoints,
  overlap,
  silhouetteOf,
} from '../src/cg-composite-demo/composition/proxy/match.ts'
import {
  withPart,
  buildMesh,
  activeRig,
  enableModel,
} from '../src/cg-composite-demo/composition/proxy/geometry.ts'
import { loadModel, type ModelAsset } from '../src/cg-composite-demo/composition/proxy/model.ts'
import { currentDraft, type Draft } from '../src/cg-composite-demo/composition/proxy/requests.ts'
import { registeredCard, lensCamera } from '../src/cg-composite-demo/composition/geometry.ts'
import {
  asElement,
  createComposition,
  shadowSet,
  duplicateEntries,
  type Entry,
  type ElementImage,
} from '../src/cg-composite-demo/composition/document.ts'
import { reviseSubject } from '../src/cg-composite-demo/composition/subject/normal.ts'
import { makeBlankSceneDoc } from '../src/cg-composite-demo/demoSceneData.ts'
import { passGraph } from '../src/cg-composite-demo/composition/passGraph.ts'
import type { EvaluatedScene } from '../src/creative-scene/api.ts'

function sample() {
  const cube = new BoxGeometry(1, 2, 3, 2, 2, 2)
  const asset: ModelAsset = {
    file: new Blob(),
    label: 'box',
    source: 'file',
    points: new Float32Array(cube.getAttribute('position').array),
    indices: new Uint32Array(cube.index!.array),
  }
  cube.dispose()
  const mask = silhouette(new Uint8ClampedArray(32 * 64 * 4).fill(255), 32, 64)
  const bounds = { x: 5, y: 10, width: 32, height: 64 }
  const image = { pixels: {}, bounds, source: { id: 'stamp' } } as ElementImage
  const base: Entry = { image, flags: asElement, role: 'element' }
  const part = fitModel(asset, mask, bounds)
  const entry = withPart(base, part, [0, 1, 8])
  return { asset, base, mask, bounds, image, part, entry, rig: entry.subject!.rig! }
}
test('停用再恢复模型保留原投影方式、部件、灯光和手工设置，替换模型不覆盖回退方式', () => {
  const { part, base } = sample()
  for (const mode of ['linked', 'card', 'volume', undefined] as const) {
    const original: Entry = {
      ...base,
      flags: { ...base.flags, cast: false },
      subject: { proxyMode: mode, shape: { depth: 0.5, roundness: 0.5, shift: 0.03, pins: [] }, gain: 1.23 },
      litBy: { key: true },
      castsFor: { fill: false },
    }
    const first = withPart(original, part, [0, 1, 3])
    const active = withPart(first, part, [0, 1, 3])
    const off = enableModel(active, false)
    assert.equal(activeRig(off), undefined)
    assert.equal(off.subject!.proxyMode, mode)
    assert.equal(off.flags, original.flags)
    assert.equal(off.subject?.shape, original.subject?.shape)
    assert.equal(off.litBy, original.litBy)
    assert.equal(off.castsFor, original.castsFor)
    assert.equal(enableModel(off, false), off)
    const restored = enableModel(off, true)
    assert.equal(activeRig(restored), activeRig(active))
    assert.deepEqual(restored, active)
    const change = applyTool(off, { name: 'set_shadow', args: { subject: 's', mode: 'card' } })
    const viaTool = applyTool(change, { name: 'set_shadow', args: { subject: 's', mode: 'mesh' } })
    assert.equal(enableModel(viaTool, false).subject!.proxyMode, 'card')
  }
  assert.throws(() => enableModel(base, true), /采用模型/)
})

test('先贴图、先模型或停用期间采用贴图都能混合，记住各来源的极值和校正', () => {
  const { base, part, entry, image, bounds } = sample()
  const map = { sourceId: image.source.id, label: 'NB3', kind: 'nb3' as const, pixels: image.pixels, bounds }
  const after = withNormal(entry, map, { flipX: true, flipY: false })
  assert.equal(activeRig(after)?.normals, 1)
  assert.equal(activeRig(withPart(withNormal(base, map), part, undefined))?.normals, 1)
  assert.equal(activeRig(enableModel(withNormal(enableModel(entry, false), map), true))?.normals, 1)
  const source = (e: Entry, source: 'map' | 'flat' | 'silhouette') =>
    applyTool(e, { name: 'set_normals', args: { subject: 's', source } })
  for (const normals of [0, 0.17, 1]) {
    const tuned = { ...after, subject: { ...after.subject, rig: { ...activeRig(after)!, normals } } }
    const flat = source(tuned, 'flat')
    assert.equal(activeRig(flat)?.normals, 1)
    assert.equal(flat.subject?.flipX, false)
    const restored = source(flat, 'map')
    assert.equal(activeRig(restored)?.normals, normals)
    assert.equal(restored.subject?.flipX, true)
    assert.equal(restored.subject?.map, map)
    const estimated = source(
      {
        ...restored,
        subject: { ...restored.subject, shape: { depth: 0.5, roundness: 1, shift: 0, pins: [] } },
      },
      'silhouette',
    )
    assert.equal(source(estimated, 'map').subject?.beforeMap, 'silhouette')
    const changed = reviseSubject(restored, { ...image, source: { ...image.source, id: 'replacement' } })
    assert.equal(changed.subject?.beforeMap, undefined)
    assert.equal(changed.subject?.blendBySource, undefined)
  }
})

test('同时准备模型和法线时，采用法线或暂停旧模型不会作废模型候选，修改部件仍需重新检查', () => {
  const { entry, part, rig, image, bounds } = sample()
  const draft: Draft = { image, before: rig, views: {}, status: 'candidate', candidate: part, message: '' }
  const e = withNormal(entry, {
    sourceId: image.source.id,
    kind: 'nb3',
    label: 'test',
    pixels: image.pixels,
    bounds,
  })
  assert.equal(currentDraft(draft, e), true)
  assert.equal(currentDraft(draft, enableModel(e, false)), true)
  assert.equal(
    currentDraft(draft, {
      ...e,
      subject: { ...e.subject, rig: { ...rig, parts: [{ ...part, pose: { ...part.pose, yaw: 45 } }] } },
    }),
    false,
  )
  assert.equal(activeRig(withPart(e, part, rig.eye))?.normals, 1)
})

test('匹配长宽和朝向，姿态只影响同一主体实例，不动原始顶点', () => {
  const { part, mask, bounds, asset } = sample()
  const data = mappedPoints(part, bounds)
  const mapped = silhouetteOf([part], bounds, 32, 64)
  assert.equal(overlap(mask.solid, mapped), 1)
  const z = data.filter((_, i) => i % 3 === 2)
  assert.equal(Math.max(...z) - Math.min(...z), 3)
  const moved = mappedPoints({ ...part, pose: { ...part.pose, scale: 0.75, depth: 2, x: 0.23 } }, bounds)
  assert.notDeepEqual(moved, data)
  assert.ok(Math.abs(moved[2] - data[2] * 1.5) < 1e-5)
  assert.deepEqual(data, mappedPoints(part, bounds))
  assert.ok(asset.points.some((v) => v < 0))
})
test('绑定镜头有横滚与偏移，模型顶点反投影仍落在照片同一像素，且有真实厚度', () => {
  const { image, rig, part } = sample()
  const c = new PerspectiveCamera(47, 1.5, 0.01, 100)
  c.position.set(1, 2.2, 6)
  c.lookAt(0, 1, 0)
  c.rotateZ(0.19)
  c.setViewOffset(1000, 600, 25, -15, 1000, 600)
  c.updateMatrixWorld()
  const area = { x: 0.4, y: 0.36, width: 0.13, height: 0.35 }
  const card = registeredCard(c, area)
  const mesh = buildMesh(image, { ...rig, grounded: false, eye: c.position.toArray() }, card)
  const at = mesh.getAttribute('position')
  const uv = mappedPoints(part, image.bounds)
  assert.ok(mesh.boundingBox!.getSize(new Vector3()).z > 0.5)
  for (let i = 0; i < at.count; i++) {
    const p = new Vector3().fromBufferAttribute(at, i).project(c)
    assert.ok(Math.abs((p.x + 1) / 2 - area.x - uv[3 * i] * area.width) < 0.0001)
    assert.ok(Math.abs((1 - p.y) / 2 - area.y - uv[3 * i + 1] * area.height) < 0.0001)
  }
  card.dispose()
  mesh.dispose()
})
test('局部控制点只影响附近网格，修剪原素材时维持坐标，替换素材解除绑定', () => {
  const { entry, part, bounds, image } = sample()
  const original = mappedPoints(part, bounds)
  const pin = { x: 0.5, y: 0.5, dx: 0.1, dy: -0.1, dz: 0.2, radius: 0.16 }
  const warped = mappedPoints({ ...part, pins: [pin] }, bounds)
  assert.equal(warped[0], original[0])
  assert.ok(warped.some((x, i) => Math.abs(x - original[i]) > 0.09))
  const newBounds = { x: 10, y: 10, width: 24, height: 64 }
  const next = reviseSubject(entry, { ...image, bounds: newBounds })
  const rig = activeRig(next)!
  const values = mappedPoints(rig.parts[0], newBounds)
  assert.ok(Math.abs(values[0] * 24 + 10 - original[0] * 32 - 5) < 1e-5)
  assert.ok(Math.abs(values[2] * 24 - original[2] * 32) < 1e-5)
  const replaced = reviseSubject(entry, { ...image, source: { ...image.source, id: 'different' } })
  assert.equal(replaced.subject?.rig, undefined)
  assert.equal(replaced.subject?.proxyMode, 'card')
  assert.throws(() => applyTool(replaced, { name: 'set_shadow', args: { subject: 'id', mode: 'mesh' } }))
})
test('部件叠加、保留旧版和多主体不重复投平面影，关闭外影后保持网格和自身遮光', () => {
  const { entry, part, image } = sample()
  const second = withPart(entry, part, undefined, true)
  const next = withPart(second, part, undefined)
  assert.deepEqual(
    activeRig(next)!.parts.map((p) => p.enabled),
    [false, false, true],
  )
  const card = new PlaneGeometry(1, 2, 24, 24)
  const mesh = buildMesh(image, activeRig(second)!, card)
  assert.equal(mesh.index!.count, part.asset.indices.length * 2)
  card.dispose()
  mesh.dispose()
  const doc = duplicateEntries({ ...createComposition(), entries: { a: second } }, new Map([['a', 'b']]))
  const surfaces = [
    { entry: doc.entries.a, object: { id: 'a' } },
    { entry: doc.entries.b, object: { id: 'b' } },
    { entry: { ...entry, proxyFor: 'a' }, object: { id: 'attachment' } },
  ] as Parameters<typeof shadowSet>[0]
  assert.deepEqual([...shadowSet(surfaces, 'key')], ['a', 'b'])
  surfaces[0].entry = applyTool(second, { name: 'set_shadow', args: { subject: 'a', mode: 'off' } })
  assert.deepEqual([...shadowSet(surfaces, 'key')], ['b'])
  assert.equal(activeRig(surfaces[0].entry)?.occlusion, 0.75)
})
test('过期任务不覆盖改过的蒙版或代理，单纯调灯可继续采用', () => {
  const { entry, part, image, rig } = sample()
  const draft: Draft = { image, before: rig, views: {}, status: 'candidate', candidate: part, message: '' }
  assert.equal(currentDraft(draft, { ...entry, litBy: { other: true } }), true)
  assert.equal(currentDraft(draft, { ...entry, image: { ...image, pixels: {} as HTMLCanvasElement } }), false)
  assert.equal(currentDraft(draft, withPart(entry, part, undefined)), false)
})
test('DAG 忽略文件内容与停用的模型版本，网格投影和补光按实际输入失效', () => {
  const { entry, part, rig } = sample()
  const scene = makeBlankSceneDoc().doc.scene as EvaluatedScene
  const [cam, obj, lamp] = scene.objects
  lamp.light!.cast_shadow = true
  const frame = lensCamera(scene, cam.id, 400)
  function inputs(shape: typeof rig) {
    const e = { ...entry, litBy: { [lamp.id]: true }, subject: { ...entry.subject, rig: shape } }
    const graph = passGraph(scene, { ...createComposition(), entries: { [obj.id]: e } }, frame)
    const compute = (role: string) =>
      graph.inputs({ key: role + ':' + obj.id, objectId: obj.id, shadow: role === 'cast' }, 'combined')
    return { light: compute('illumination'), shadow: compute('cast'), image: compute('object') }
  }
  const base = inputs(rig)
  const muted = inputs({ ...rig, parts: [{ ...part, shade: false }] })
  assert.deepEqual(muted.shadow, base.shadow)
  assert.deepEqual(muted.image, base.image)
  assert.notDeepEqual(muted.light, base.light)
  const x = inputs({ ...rig, parts: [{ ...part, cast: false }] })
  assert.notDeepEqual(x.shadow, base.shadow)
  assert.deepEqual(x.light, base.light)
  assert.deepEqual(inputs({ ...rig, parts: [{ ...part, locked: true }] }), base)
  const changed = inputs({ ...rig, fusion: 'model', detail: 1.5, spatial: false })
  assert.deepEqual(changed.shadow, base.shadow)
  assert.deepEqual(changed.image, base.image)
  assert.notDeepEqual(changed.light, base.light)
  assert.deepEqual(base, inputs({ ...rig, parts: [...rig.parts, { ...part, enabled: false }] }))
  const shaded = inputs({ ...rig, occlusion: 0 })
  assert.notDeepEqual(base.light, shaded.light)
  assert.deepEqual(base.image, shaded.image)
  assert.deepEqual(base.shadow, shaded.shadow)
  assert.notDeepEqual(base.shadow, inputs({ ...rig, fringe: 0.8 }).shadow)
  assert.notDeepEqual(base.image, inputs({ ...rig, depth: false }).image)
  assert.ok(!JSON.stringify(base).includes('points'))
})
test('实测 GLB 通过项目解析器，非 GLB 或引用外部文件失败', async () => {
  const model = await readFile('public/cg-demo-assets/subject-bottle.glb')
  const decoder = {
    draco: () => {
      throw Error('unexpected')
    },
  }
  const asset = await loadModel(new Blob([model]), 'sample', 'sample', decoder)
  assert.equal(asset.indices.length, 261480)
  await assert.rejects(() => loadModel(new Blob(['not glb']), 'bad', 'file', decoder))
  const { readContainer, writeContainer } = await import('../src/creative-scene/import/parse.ts')
  const { json, bin } = readContainer(model)
  json.buffers![0].uri = 'https://example.invalid/mesh.bin'
  await assert.rejects(
    () => loadModel(new Blob([writeContainer(json, bin)]), 'remote', 'file', decoder),
    /外部/,
  )
})
test('倾斜道具自动纠正原片滚转，无须操纵机位或变更原件', () => {
  const shape = new BoxGeometry(0.2, 1, 0.06)
  const asset: ModelAsset = {
    label: 'prop',
    source: 'file',
    file: new Blob(),
    points: new Float32Array(shape.getAttribute('position').array),
    indices: new Uint32Array(shape.index!.array),
  }
  const w = 110,
    h = 187
  const data = new Uint8ClampedArray(w * h * 4)
  const angle = (Math.PI * 24) / 180
  for (let i = 0; i < w * h; i++) {
    const x = ((i % w) + 0.5 - w / 2) / 184,
      y = (Math.floor(i / w) + 0.5 - h / 2) / 184
    const localX = x * Math.cos(angle) + y * Math.sin(angle),
      localY = y * Math.cos(angle) - x * Math.sin(angle)
    if (Math.abs(localX) < 0.1 && Math.abs(localY) < 0.5) data[4 * i + 3] = 255
  }
  const mask = silhouette(data, w, h)
  const bounds = { x: 0, y: 0, width: w, height: h }
  const fitted = fitModel(asset, mask, bounds)
  const iou = overlap(mask.solid, silhouetteOf([fitted], bounds, w, h))
  assert.ok(iou > 0.93, '重合率 ' + iou)
  shape.dispose()
})
test('模型贴地把底部近边和后缘落在支撑面，悬空时保留自由深度', () => {
  const { base, part, image, rig } = sample()
  const plane = new PlaneGeometry(1, 2, 24, 24).translate(0, 1, 0)
  const seated = buildMesh(image, rig, plane)
  const hanging = { ...image, floating: true }
  const other = activeRig(withPart({ ...base, image: hanging }, part, rig.eye))!
  const free = buildMesh(hanging, other, plane)
  assert.equal(other.grounded, false)
  assert.ok(free.boundingBox!.min.y < 0)
  assert.equal(seated.boundingBox!.min.y, 0)
  const at = seated.getAttribute('position')
  const foot = new Set<number>()
  for (let i = 0; i < at.count; i++) if (Math.abs(at.getY(i)) < 1e-6) foot.add(at.getZ(i))
  assert.ok(foot.size > 1)
  assert.equal(Math.max(...foot), 0)
  for (const g of [seated, free, plane]) g.dispose()
})
test('网格投影缓存使用像素整边界，覆盖离轴物件，跨近裁剪面时保留全幅', async () => {
  const { profileBounds } = await import('../src/cg-composite-demo/composition/proxy/light.ts')
  const { Box3, Matrix4 } = await import('three')
  const cam = new PerspectiveCamera(50, 1.5, 0.1, 200)
  cam.setViewOffset(1200, 800, 65, -33, 1200, 800)
  cam.updateMatrixWorld()
  const box = new Box3(new Vector3(-0.3, -0.8, -0.4), new Vector3(0.3, 0.8, 0.4))
  const matrix = new Matrix4().makeTranslation(1, 0, -5)
  const result = profileBounds(box, matrix, cam, 1200, 800)!
  assert.ok(result.width * result.height < 1200 * 800 * 0.2)
  for (const z of [-0.4, 0.4])
    for (const x of [-0.3, 0.3])
      for (const y of [-0.8, 0.8]) {
        const v = new Vector3(x, y, z).applyMatrix4(matrix).project(cam)
        assert.ok((v.x + 1) * 600 >= result.x && (v.x + 1) * 600 <= result.x + result.width)
        assert.ok((v.y + 1) * 400 >= result.y && (v.y + 1) * 400 <= result.y + result.height)
      }
  const final = profileBounds(box, matrix, cam, 1200, 800, true)!
  assert.deepEqual([final.x, final.y], [0, 0])
  assert.equal(profileBounds(box, new Matrix4().makeTranslation(4, 0, 2), cam, 1200, 800), undefined)
  assert.deepEqual(profileBounds(box, new Matrix4(), cam, 1200, 800), {
    x: 0,
    y: 0,
    width: 1200,
    height: 800,
  })
})
test('同一绑定复用不可变顶点，重新匹配与独立销毁不改原几何', async () => {
  const { meshGeometry } = await import('../src/cg-composite-demo/composition/proxy/geometry.ts')
  const { rig, image } = sample()
  const o = makeBlankSceneDoc().doc.scene.objects[1]
  const first = meshGeometry(o, image, rig),
    other = meshGeometry(o, image, rig)
  const a = first.getAttribute('position'),
    b = other.getAttribute('position')
  assert.notEqual(a, b)
  assert.equal(a.array, b.array)
  first.dispose()
  const changed = meshGeometry(o, image, { ...rig, grounded: false })
  assert.notEqual(changed.getAttribute('position').array, a.array)
  assert.notDeepEqual(changed.getAttribute('position').array, b.array)
  other.dispose()
  changed.dispose()
})

test('固定点按局部半径保护顶点，移除、换序、改画都不污染原始模型', async () => {
  const { putPin, pinSpace } = await import('../src/cg-composite-demo/composition/proxy/edit.ts')
  const { part, bounds } = sample()
  const original = mappedPoints(part, bounds)
  const anchor = { x: original[0], y: original[1], dx: 0, dy: 0, dz: 0, radius: 0.08, fixed: true }
  const mover = { ...anchor, dx: 0.08, dy: -0.05, dz: 0.12, radius: 0.45, fixed: false }
  const moving = putPin(part, 0, mover)
  const held = putPin(moving, 1, anchor)
  assert.notEqual(mappedPoints(moving, bounds)[0], original[0])
  assert.deepEqual(mappedPoints(held, bounds).slice(0, 3), original.slice(0, 3))
  assert.deepEqual(mappedPoints(held, bounds), mappedPoints({ ...held, pins: [anchor, mover] }, bounds))
  assert.deepEqual(mappedPoints(putPin(held, 1), bounds), mappedPoints(moving, bounds))
  assert.throws(() => putPin({ ...part, locked: true }, 0, mover), /锁定/)
  const other = { ...bounds, x: 9, y: 16, width: 25 }
  const pt = { x: 0.5, y: 0.5 }
  assert.deepEqual(pinSpace(pinSpace(pt, bounds, other), other, bounds), pt)
  assert.equal(part.pins.length, 0)
})
test('手工保护对统一助手生效，画笔跟随同源修剪，不影响兄弟实例或新素材', async () => {
  const { influence, setRig } = await import('../src/cg-composite-demo/composition/proxy/edit.ts')
  const { adjustProxy, paintInfluence } = await import('../src/cg-composite-demo/agent/proxyTools.ts')
  const { entry, image, part, rig } = sample()
  const e = { ...entry, subject: { ...entry.subject, normal: 'map' as const } }
  const held = setRig(e, { parts: [{ ...part, locked: true }] })
  assert.throws(() => adjustProxy(held, { part: 1, realign: true }, rig.eye), /锁定/)
  assert.throws(() => adjustProxy(held, { part: 1, depth: 1.25 }, rig.eye), /锁定/)
  assert.throws(() => withPart(held, part, rig.eye), /锁定/)
  assert.equal(withPart(held, part, rig.eye, true).subject!.rig!.parts.length, 2)
  assert.equal(adjustProxy(held, { fusion: 'model', detail: 2 }, rig.eye).subject!.rig!.detail, 2)
  const pin = [0.5, 0.5, 0, 0, 0, 0.21]
  const fixed = adjustProxy(e, { part: 1, pin, fixed: true }, rig.eye)
  assert.equal(fixed.subject!.rig!.parts[0].pins[0].fixed, true)
  assert.throws(
    () => adjustProxy(e, { part: 1, pin: [0.5, 0.5, 0.1, 0, 0, 0.1], fixed: true }, rig.eye),
    /位移/,
  )
  assert.equal(adjustProxy(fixed, { part: 1, removePin: 1 }, rig.eye).subject!.rig!.parts[0].pins.length, 0)
  const stroke = { points: [{ x: 0.5, y: 0.5 }], prefer: 'photo' as const, radius: 0.1, erase: false }
  const protectedEntry = influence(e, stroke, true)
  const args = { action: 'model', points: [[0.5, 0.6]], radius: 0.15 }
  assert.throws(() => paintInfluence(protectedEntry, args), /锁定/)
  assert.throws(() => paintInfluence(protectedEntry, { action: 'clear' }), /锁定/)
  const touched = paintInfluence(setRig(protectedEntry, { protectPaint: false }), args)
  assert.equal(touched.subject!.rig!.influence!.length, 2)
  const trimmed = reviseSubject(touched, { ...image, bounds: { ...image.bounds, width: 16 } })
  assert.deepEqual(trimmed.subject!.rig!.influence![0].points, [{ x: 1, y: 0.5 }])
  assert.equal(trimmed.subject!.rig!.influence![0].radius, 0.2)
  assert.equal(
    reviseSubject(touched, { ...image, source: { ...image.source, id: 'new' } }).subject!.rig,
    undefined,
  )
  assert.equal(entry.subject!.rig!.influence, undefined)
  assert.equal(protectedEntry.subject!.rig!.influence!.length, 1)
})

test('局部拆分不丢面，保留部件的修形方向与外部工作坐标', async () => {
  const { solidPart, trimPart, workGeometry, workPart, replacePart } = await import(
    '../src/cg-composite-demo/composition/proxy/repair.ts'
  )
  const { bounds, entry } = sample()
  const p = solidPart('cylinder', bounds, true)
  p.pins.push({ x: 0.51, y: 0.2, dx: 0.08, dy: 0.1, dz: -0.06, radius: 0.5 })
  p.pose.depth = 1.4
  p.pose.yaw = 21
  p.pose.y = -0.03
  const original = p.asset.indices.length
  const [first, second] = trimPart(p, bounds, (_x, y) => y < 0.42, true)
  assert.equal(first.asset.indices.length + second.asset.indices.length, original)
  assert.ok(first.asset.indices.length && second.asset.indices.length)
  assert.throws(() => trimPart(p, bounds, () => true), /整个部件/)
  const geometry = workGeometry(p, bounds)
  const restored = workPart(
    { ...p.asset, points: new Float32Array(geometry.getAttribute('position').array) },
    bounds,
  )
  const before = mappedPoints(p, bounds),
    after = mappedPoints(restored, bounds)
  assert.ok(after.every((v, i) => Math.abs(before[i] - v) < 1e-6))
  const both = withPart(entry, { ...p, shade: false }, undefined, true)
  const next = replacePart(both, 1, restored)
  assert.equal(next.subject!.rig!.parts[0], entry.subject!.rig!.parts[0])
  assert.equal(next.subject!.rig!.parts[1].shade, false)
  assert.equal(next.subject!.rig!.parts[2].enabled, false)
  geometry.dispose()
})

test('贴地拆件只改变归属，保留原位置、隐藏面与兄弟部件的后续调整', async () => {
  const { solidPart, trimPart, cutRegion, replacePart, workGeometry, workPart } = await import(
    '../src/cg-composite-demo/composition/proxy/repair.ts'
  )
  const { setRig } = await import('../src/cg-composite-demo/composition/proxy/edit.ts')
  const { image, base, bounds } = sample()
  const p = solidPart('box', bounds, true)
  const entry = withPart(base, p, [0, 2, 5])
  const rig = activeRig(entry)!
  const card = new PlaneGeometry(1, 2).translate(0, 1, 0)
  const coords = (parts: typeof rig.parts) => {
    const mesh = buildMesh(image, { ...rig, parts }, card)
    const attr = mesh.getAttribute('position')
    const rows = new Set<string>()
    for (let i = 0; i < mesh.index!.count; i++) {
      const v = new Vector3().fromBufferAttribute(attr, mesh.index!.getX(i))
      rows.add(
        v
          .toArray()
          .map((x) => x.toFixed(5))
          .join(','),
      )
    }
    mesh.dispose()
    return rows
  }
  const split = trimPart(p, bounds, (_, y) => y < 0.5, true)
  assert.deepEqual(coords(split), coords([p]))
  const intact = coords([p])
  for (const v of coords([split[1]])) assert.ok(intact.has(v))
  const [trimmed] = trimPart(p, bounds, (x) => x < 0.12)
  const [body, cap] = trimPart(trimmed, bounds, (_, y) => y < 0.4, true)
  const moved = { ...cap, pose: { ...cap.pose, x: 0.2 } }
  const restored = activeRig(cutRegion(setRig(entry, { parts: [body, moved] }), 0, 'restore'))!
  assert.equal(restored.parts[1], moved)
  const faces = restored.parts.flatMap((q) => Array.from(q.asset.topology!.faces))
  assert.equal(faces.length, p.asset.indices.length / 3)
  assert.equal(new Set(faces).size, faces.length)
  const shifted = { ...p, pose: { ...p.pose, z: 0.2 } }
  const raw = workGeometry(shifted, bounds)
  const candidate = workPart(
    { ...p.asset, points: new Float32Array(raw.getAttribute('position').array) },
    bounds,
  )
  const result = activeRig(replacePart(setRig(entry, { parts: [shifted] }), 0, candidate))!
  assert.equal(result.parts[0].pose.z, 0.2)
  assert.deepEqual(coords(result.parts), coords([shifted]))
  raw.dispose()
  card.dispose()
})
test('助手控制点、位移和半径往返均使用修整后的裁片', async () => {
  const { adjustProxy, proxyContext } = await import('../src/cg-composite-demo/agent/proxyTools.ts')
  const { pinSpace } = await import('../src/cg-composite-demo/composition/proxy/edit.ts')
  const { image, entry, bounds, rig } = sample()
  const area = { ...bounds, x: bounds.x + 16, width: 16, height: 32 }
  const trimmed = reviseSubject(entry, { ...image, bounds: area })
  const args = { part: 1, pin: [0.5, 0.5, 0.1, -0.2, 0.25, 0.2] }
  const next = adjustProxy(trimmed, args, rig.eye)
  const stored = activeRig(next)!.parts[0].pins[0]
  assert.deepEqual(stored, {
    fixed: false,
    ...pinSpace({ x: 0.5, y: 0.5 }, area, bounds),
    dx: 0.05,
    dy: -0.1,
    dz: 0.125,
    radius: 0.1,
  })
  const ctx = proxyContext(next)!.parts![0]
  assert.equal(ctx.pinBounds, area)
  assert.deepEqual(ctx.pins[0], { fixed: false, x: 0.5, y: 0.5, dx: 0.1, dy: -0.2, dz: 0.25, radius: 0.2 })
})

import {
  componentID,
  movedEntry,
  partMesh,
  duplicatePart,
} from '../src/cg-composite-demo/composition/proxy/component.ts'
import { registerPairs } from '../src/cg-composite-demo/composition/proxy/landmarks.ts'
import { normalEdges } from '../src/cg-composite-demo/composition/proxy/match.ts'
import { defaultFaces, quality } from '../src/cg-composite-demo/composition/proxy/cloud.ts'
import { adjustProxy } from '../src/cg-composite-demo/agent/proxyTools.ts'
test('代理变换绕部件中心，移动和转动保持真实尺度、原件和部件身份', () => {
  const { image, entry, part, rig } = sample()
  const o = makeBlankSceneDoc().doc.scene.objects[1]
  const owner = { ...o, primitive: { builtin: 'plane@1', params: { height: 2, width: 1 } } }
  const g = partMesh(owner, image, rig, part)
  const center = g.boundingBox!.getCenter(new Vector3())
  const id = componentID(o.id, part, 0)
  const next = movedEntry(entry, owner, {
    id,
    position: center
      .clone()
      .add(new Vector3(0.25, 0.2, -0.3))
      .toArray(),
    rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
    scale: [1, 1, 1],
  })
  const result = next.subject!.rig!
  const moved = partMesh(owner, image, result, result.parts[0])
  assert.equal(result.parts[0].asset, part.asset)
  assert.equal(result.parts[0].id, part.id)
  assert.equal(part.placement, undefined)
  const original = g.getAttribute('position'),
    out = moved.getAttribute('position')
  for (let i = 0; i < original.count; i++) {
    const expected = new Vector3()
      .fromBufferAttribute(original, i)
      .sub(center)
      .applyAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)
      .add(center)
      .add(new Vector3(0.25, 0.2, -0.3))
    assert.ok(expected.distanceTo(new Vector3().fromBufferAttribute(out, i)) < 0.00001)
  }
  const copy = duplicatePart(next, 0).subject!.rig!.parts[1]
  assert.notEqual(copy.id, part.id)
  assert.equal(copy.asset, part.asset)
  g.dispose()
  moved.dispose()
})
test('模型与照片内部对应点联立求解，同一轮廓的细节可单独移动，保留附近结构', () => {
  const { bounds, part, entry } = sample()
  const original = mappedPoints(part, bounds)
  const index = original.findIndex((v, i) => i % 3 === 0 && v === 0.5 && original[i + 1] === 0.5)
  assert.ok(index >= 0)
  const pairs: [number, number, number, number][] = [
    [0.5, 0.5, 0.55, 0.51],
    [0.65, 0.5, 0.65, 0.5],
  ]
  const next = registerPairs(part, bounds, pairs)
  const mapped = mappedPoints(next, bounds)
  assert.ok(Math.abs(mapped[index] - 0.55) < 0.00001)
  assert.ok(Math.abs(mapped[index + 1] - 0.51) < 0.00001)
  assert.equal(mapped[index + 2], original[index + 2])
  assert.equal(part.pins.length, 0)
  const updated = adjustProxy(entry, { part: 1, landmarks: pairs, version: 3 }, undefined)
  assert.deepEqual(updated.subject!.rig!.parts[0].pins, next.pins)
  assert.throws(() => registerPairs(part, bounds, [pairs[0], pairs[0]]))
  assert.throws(() => registerPairs({ ...part, locked: true }, bounds, pairs))
  assert.throws(() => registerPairs(part, bounds, [[1.1, 0, 0.1, 0.3]]))
})
test('平坦法线图不干预轮廓配准，Ultra 使用独立的几何质量档位', () => {
  const { mask } = sample()
  const data = new Uint8ClampedArray(mask.solid.length * 4).fill(255)
  assert.equal(normalEdges(data, mask), undefined)
  for (let i = 0; i < mask.solid.length; i++) if (i % mask.width > 12) data[i * 4] = 0
  assert.ok(normalEdges(data, mask))
  assert.equal(defaultFaces, 350000)
  assert.equal(quality(defaultFaces).ultra, false)
  assert.equal(quality(1000000).credits, 40)
  assert.equal(quality(2000000).ultra, true)
})

test('局部修形随代理整体移动，多次变换后重置保留原来控制点', async () => {
  const { entry, image, part, rig } = sample()
  const { resetPlacement } = await import('../src/cg-composite-demo/composition/proxy/component.ts')
  const o = {
    ...makeBlankSceneDoc().doc.scene.objects[1],
    primitive: { builtin: 'plane@1', params: { width: 1, height: 2 } },
  }
  const pin = { x: 0.5, y: 0.5, dx: 0.11, dy: 0.04, dz: 0.06, radius: 0.2 }
  const sculpt = { ...part, pins: [pin] }
  const source = { ...entry, subject: { ...entry.subject, rig: { ...rig, parts: [sculpt] } } }
  function shift(e: Entry, dx: number) {
    const r = e.subject!.rig!,
      p = r.parts[0]
    const before = partMesh(o, image, r, p)
    const position = before
      .boundingBox!.getCenter(new Vector3())
      .add(new Vector3(dx, 0, 0))
      .toArray()
    const next = movedEntry(e, o, {
      id: componentID(o.id, p, 0),
      position,
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
    })
    const nr = next.subject!.rig!,
      after = partMesh(o, image, nr, nr.parts[0])
    const a = before.getAttribute('position'),
      b = after.getAttribute('position')
    for (let i = 0; i < a.count; i++) assert.ok(Math.abs(a.getX(i) + dx - b.getX(i)) < 0.00001)
    before.dispose()
    after.dispose()
    return next
  }
  const moved = shift(shift(source, 0.36), -0.11)
  const old = resetPlacement(moved.subject!.rig!.parts[0])
  assert.deepEqual(old.pins, [pin])
  assert.deepEqual(mappedPoints(old, image.bounds), mappedPoints(sculpt, image.bounds))
})
