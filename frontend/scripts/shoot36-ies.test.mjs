import test from 'node:test'
import assert from 'node:assert/strict'
import { readIes, candela, importIes } from '../src/creative-scene/fixtures/ies.ts'
import { distribution, ordinate } from '../src/creative-scene/fixtures/photometry.ts'
import { kitFor, modifiers, optics } from '../src/creative-scene/fixtures/catalog.ts'
const file = (planes, values) => `IESNA:LM-63-2002
[LUMCAT] Lamp
TILT=NONE
1 5000 2 3 ${planes.length} 1 2 0 0 0
1 1 10
0, 15, 90
${planes.join(' ')}
${values.join(' ')}`
const line = [100, 80, 0]
const close = (x, y, e = 1e-4) => assert.ok(Math.abs(x - y) < e, `${x} vs ${y}`)
test('LM-63 C · 倍数、非等距、象限与半空间', () => {
  const full = readIes(file([0], line))
  for (const p of [0, 90, 202, 360, -21]) close(candela(full, 7.5, p), 180)
  const q = readIes(file([0, 90], [...line, 100, 0, 0]))
  for (const p of [45, 135, 225, -45]) close(candela(q, 15, p), 80)
  const half = readIes(file([0, 180], [...line, 100, 0, 0]))
  close(candela(half, 15, -90), 80)
  const rotated = readIes(file([90, 270], [...line, 100, 0, 0]))
  close(candela(rotated, 15, 180), 80)
  close(candela(rotated, 15, 0), 80)
})
test('LM-63 C · 非对称分布、跨缝和量化', () => {
  const p = importIes(file([0, 90, 180, 270, 360], [...line, 100, 70, 0, 100, 10, 0, 100, 45, 0, ...line]))
  assert.equal(p.samples.length, 3367)
  assert.equal(p.label, 'Lamp')
  assert.equal(p.peak_cd, 200)
  const d = distribution({ head: 'custom', modifier: 'custom', profile: p })
  close(ordinate(d, 15, 0), 0.8)
  close(ordinate(d, 15, 90), 0.7)
  close(ordinate(d, 15, 180), 0.1)
  close(ordinate(d, 15, -90), 0.45)
  close(ordinate(d, 15, 360), 0.8)
})
test('拒绝截断、外部倾角、非法数值、非 C 型、空分布和坏角度', () => {
  const a = file([0], line)
  for (const input of [
    a.slice(0, -1),
    a.replace('NONE', 'path.ies'),
    a.replace('NONE', 'INCLUDE'),
    a.replace('1 2 0', '2 2 0'),
    a.replace('100', '0x01'),
    a.replace('100', 'NaN'),
    a.replace('100', '-2'),
    file([0, 100], [...line, ...line]),
    file([0], [0, 0, 0]),
    a.replace('15, 90', '90, 90'),
  ])
    assert.throws(() => importIes(input))
})
test('同灯头配件共用输出基准，保留厂商轴向强度差异', () => {
  const bare = distribution(kitFor('storm_bare')),
    dish = distribution(kitFor('storm_reflector'))
  close(ordinate(bare, 0), 1)
  close(ordinate(dish, 0), 15532.88 / 5751.83)
  close(ordinate(dish, 45), 19.01 / 5751.83)
  assert.ok(dish.halfPeak < bare.halfPeak)
  const box = kitFor('nova_box'),
    soft = distribution(box),
    grid = distribution({ ...box, grid: 1 })
  close(ordinate(grid, 0) / ordinate(soft, 0), 14734.26 / 16059.56)
  assert.ok(ordinate(grid, 45) < ordinate(soft, 45) * 0.1)
  assert.equal(distribution({ ...box, gel: 'red' }), soft)
})
test('预览已装附件保留同一灯具的布、蜂巢、灯头和色片', () => {
  const fitted = { ...kitFor('octa'), head: 'flash', grid: 40, cloth: 1, gel: 'cyan' }
  assert.deepEqual(kitFor('octa', fitted), fitted)
  assert.deepEqual(kitFor('dish', fitted), { head: 'flash', modifier: 'dish', gel: 'cyan' })
})
test('目录的全部组合有可用配光，网格和布不能共用缓存', () => {
  for (const id of modifiers.filter((id) => id !== 'custom')) {
    const m = optics[id]
    for (const grid of [0, ...m.grids])
      for (const cloth of m.cloth.length ? m.cloth : [undefined]) {
        const d = distribution({ ...kitFor(id), grid, cloth })
        assert.ok(d.lut.every((v) => Number.isFinite(v) && v >= 0))
        assert.ok(ordinate(d, 0) > 0)
        if (grid) assert.ok(ordinate(d, 40) < ordinate(distribution({ ...kitFor(id), cloth }), 40))
      }
  }
})

test('导入 IES 共用分页面，单灯换表与删除不影响邻灯，满页后继续分配', async () => {
  const { bindProfile, releaseProfile } =
    await import('../src/creative-scene/render/lightModel/photometry.ts')
  const make = (n) =>
    distribution({ head: 'custom', modifier: 'custom', profile: importIes(file([0], [100, n, 0])) })
  const bindings = Array.from({ length: 65 }, (_, i) => bindProfile(make(5 + i)))
  const first = bindings[0].map
  let drops = 0
  first.addEventListener('dispose', () => drops++)
  assert.ok(bindings.slice(0, 64).every((b) => b.map === first))
  assert.notEqual(bindings[64].map, first)
  const offset = (b) => Math.floor(b.index / 8) * 37 * first.image.width + (b.index % 8) * 91 + 15
  const at = (b) => b.map.image.data[offset(b)]
  const old = bindings[39],
    neighbor = bindings[40]
  const initial = at(neighbor),
    value = at(old)
  assert.equal(bindProfile(old.d, old), old)
  const next = bindProfile(make(97), old)
  assert.equal(next.map, first)
  assert.equal(next.index, old.index)
  releaseProfile(old)
  assert.ok(at(next) > value)
  assert.equal(at(neighbor), initial)
  releaseProfile(next)
  assert.equal(at(next), 0)
  assert.equal(drops, 0)
  bindings[39] = bindProfile(make(7))
  assert.equal(bindings[39].index, 39)
  assert.equal(at(neighbor), initial)
  bindings.forEach(releaseProfile)
  assert.equal(drops, 1)
})
