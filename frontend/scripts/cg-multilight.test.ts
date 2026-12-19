import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkOrientation,
  recommendedAxes,
} from '../src/cg-composite-demo/composition/subject/orientation.ts'
import {
  applyTool,
  withNormal,
  editMask,
  setLamp,
} from '../src/cg-composite-demo/composition/subject/tools.ts'
import { reviseSubject } from '../src/cg-composite-demo/composition/subject/normal.ts'
import {
  asElement,
  createComposition,
  duplicateEntries,
  entryFor,
  type Entry,
  type ElementImage,
} from '../src/cg-composite-demo/composition/document.ts'
import { assignGroup, lightChannels, lampWeight } from '../src/cg-composite-demo/composition/lightGroups.ts'
import { planDelivery, type PreviousPass } from '../src/cg-composite-demo/composition/delivery.ts'

const image = {
  source: { id: 'source' },
  pixels: {},
  bounds: { x: 0, y: 0, width: 100, height: 100 },
} as ElementImage
const original: Entry = { image, role: 'element', flags: asElement }

function calibration(sx: number, sy: number, mixed = false) {
  const n = 96,
    rgba = new Uint8ClampedArray(4 * n * n)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (Math.hypot(x - 48, y - 48) > 41) continue
      const dx = (x - 48) / 41,
        dy = (48 - y) / 41
      rgba.set(
        [
          128 + 127 * sx * dx * (mixed && y < 48 ? -1 : 1),
          128 + 127 * sy * dy,
          128 + 127 * Math.sqrt(Math.max(0, 1 - sx * sx * dx * dx - sy * sy * dy * dy)),
          255,
        ],
        4 * (y * n + x),
      )
    }
  return checkOrientation(rgba, rgba, n, n)
}
test('轮廓校准按通道判定，平面和相互矛盾的边缘不擅自翻转', () => {
  for (const x of [1, -1])
    for (const y of [1, -1]) {
      const check = calibration(x, y)
      assert.equal(check.x.sign, x === 1 ? 'keep' : 'reverse')
      assert.equal(check.y.sign, y === 1 ? 'keep' : 'reverse')
      assert.deepEqual(recommendedAxes(check), { flipX: x < 0, flipY: y < 0 })
    }
  assert.equal(calibration(-1, 1, true).x.sign, 'unknown')
  assert.equal(calibration(0, 0).x.sign, 'unknown')
  assert.equal(calibration(0, 0).y.sign, 'unknown')
})
test('法线来源分开保存手调，重新采用图时不会覆盖本机轮廓方向', () => {
  const map = {
    pixels: image.pixels,
    label: 'map',
    sourceId: 'source',
    bounds: image.bounds,
    kind: 'nb3' as const,
    orientation: calibration(-1, 1),
  }
  const entry = withNormal(
    { ...original, subject: { shape: { depth: 0.3, shift: 0, pins: [], roundness: 1 } } },
    map,
  )
  const set = (e: Entry, source: 'silhouette' | 'map', flipX?: boolean, flipY?: boolean) =>
    applyTool(e, { name: 'set_normals', args: { subject: 'a', source, flipX, flipY } })
  assert.equal(entry.subject?.flipX, true)
  assert.equal(set(entry, 'silhouette').subject?.flipX, false)
  const manual = set(entry, 'map', false)
  const local = set(manual, 'silhouette', false, true)
  assert.equal(set(local, 'map').subject?.flipY, false)
  assert.equal(set(local, 'map').subject?.flipX, false)
  const redone = withNormal(local, map)
  assert.equal(redone.subject?.flipX, true)
  assert.equal(set(redone, 'silhouette').subject?.flipY, true)
  assert.equal(entry.subject?.map?.pixels, image.pixels)
})
test('逐灯保护随同源裁切重映射，复制对象重绑，替换素材清除旧保护', () => {
  const mark = { points: [{ x: 0.5, y: 0.4 }], radius: 0.1, erase: false }
  const painted = editMask(editMask(original, undefined, mark), 'key', mark)
  const crop = reviseSubject(painted, { ...image, bounds: { x: 25, y: 20, width: 50, height: 40 } })
  assert.equal(crop.subject?.lampMasks?.key[0].radius, 0.2)
  assert.deepEqual(crop.subject?.lampMasks?.key[0].points, [{ x: 0.5, y: 0.5 }])
  assert.equal(editMask(crop, 'key').subject?.exclude?.length, 1)
  const doc = createComposition()
  doc.entries.a = painted
  const dup = duplicateEntries(
    doc,
    new Map([
      ['a', 'b'],
      ['key', 'key2'],
    ]),
  )
  assert.equal(dup.entries.b.subject?.lampMasks?.key2.length, 1)
  assert.equal(painted.subject?.lampMasks?.key2, undefined)
  assert.equal(
    reviseSubject(painted, { ...image, source: { ...image.source, id: 'new' } }).subject?.lampMasks,
    undefined,
  )
})
test('灯组独占且可解散，未编组独立输出，几何和主体倍率独立', () => {
  const doc = createComposition()
  const lights = ['k', 'r', 'fill'].map((id) => ({ id, name: id }))
  doc.groups = assignGroup([], ['k', 'r'], 'one', '暖光')
  assert.deepEqual(
    lightChannels(doc, lights, 'group').map((x) => x.id),
    ['one', 'fill'],
  )
  doc.groups = assignGroup(doc.groups, ['r', 'fill'], 'two', '冷光')
  assert.deepEqual(
    lightChannels(doc, lights, 'group').map((x) => x.lights),
    [['k'], ['r', 'fill']],
  )
  assert.throws(() => assignGroup(doc.groups, ['k'], 'three', '冷光'))
  assert.equal(assignGroup(doc.groups, ['k'], '').length, 1)
  const box = setLamp(entryFor(doc, 'box'), 'k', { weight: 1.2 })
  assert.equal(lampWeight(box, 'k'), 1.2)
  assert.equal(lampWeight(original, 'k'), 1)
  assert.equal(lampWeight(setLamp(original, 'k', { weight: 0 }), 'k'), 0)
})
test('只换指定主体的一层，合并层、重叠、成员变化及手修有独立保护', () => {
  const pass: PreviousPass = {
    id: 'L1',
    objectId: 'a',
    name: '蓝',
    channelId: 'blue',
    members: ['blue'],
    key: 'illumination:a:blue',
    shadow: false,
    edited: false,
    locked: false,
  }
  const channels = [{ id: 'blue', name: '蓝', lights: ['blue'], grouped: false }]
  const plan = (layers: PreviousPass[]) =>
    planDelivery(layers, 'lights', channels, { channelId: 'blue', objectId: 'a' })
  const previous = [
    pass,
    { ...pass, id: 'L2', objectId: 'b', locked: true },
    { ...pass, id: 'L3', channelId: 'warm', members: ['warm'], edited: true },
  ]
  assert.deepEqual(plan(previous), { replace: [pass], edited: [], issue: '' })
  assert.match(plan([{ ...pass, channelId: undefined }]).issue, /合并/)
  assert.match(plan([{ ...pass, channelId: 'group' }]).issue, /分组/)
  assert.match(plan([{ ...pass, members: ['blue', 'green'] }]).issue, /成员/)
  assert.match(plan([{ ...pass, locked: true }]).issue, /锁定/)
  assert.equal(plan([{ ...pass, edited: true }]).edited.length, 1)
})
