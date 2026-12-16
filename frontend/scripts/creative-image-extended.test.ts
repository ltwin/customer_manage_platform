import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultAdjustment, extendedAdjustment, isAdjustment, sameAdjustment } from '../src/creative-image/state/adjustment.ts'
import { parseColorCube } from '../src/creative-image/state/colorLookup.ts'
import { adjustmentKey, encodeAdjustment, gradientColor } from '../src/creative-image/engine/adjustment.ts'

test('all additional adjustments round trip and have a complete RGBA table', () => {
  for (const type of ['vibrance','exposure','selective_color','gradient_map','clarity_dehaze','grain',
    'photo_filter','black_white','channel_mixer','color_lookup','threshold','invert','posterize'] as const) {
    const a = defaultAdjustment(type)
    assert.ok(isAdjustment(JSON.parse(JSON.stringify(a))),type)
    assert.ok(extendedAdjustment(a))
    assert.ok(!isAdjustment({ ...a, settings: { ...a.settings, other: 1 } }))
    const table = encodeAdjustment(a)
    assert.ok(table.data.length > 0 && table.data.length % 4 === 0)
  }
  const old = defaultAdjustment('brightness_contrast')
  const next = { ...old, settings: { ...old.settings, temperature:24, tint:-10, saturation:30 } }
  assert.ok(!extendedAdjustment(old) && extendedAdjustment(next))
  assert.ok(isAdjustment(next))
  assert.ok(!sameAdjustment(old,next) && !sameAdjustment(next,old))
  assert.ok(!isAdjustment({ ...next, settings:{ ...next.settings,tint:101 } }))
  const h = defaultAdjustment('hue_saturation')
  assert.ok(isAdjustment({ ...h,settings:{ ...h.settings,colorize:[359,100,-100] } }))
  assert.ok(!isAdjustment({ ...h,settings:{ ...h.settings,colorize:[360,100,0] } }))
})

test('optional sharpness is an independent unsigned USM amount', () => {
  const a = defaultAdjustment('clarity_dehaze')
  assert.deepEqual(a.settings,{ clarity:0, dehaze:0 })
  assert.deepEqual([...encodeAdjustment(a).data],[100,100,0,0])
  for (const sharpness of [0,37,100]) {
    const b = { ...a, settings:{ clarity:21,dehaze:-42,sharpness } }
    assert.ok(isAdjustment(JSON.parse(JSON.stringify(b))))
    assert.deepEqual([...encodeAdjustment(b).data],[121,58,sharpness,0])
    const masked = { ...b, settings:{ ...b.settings,masking:100 } }
    assert.ok(isAdjustment(masked))
    assert.deepEqual([...encodeAdjustment(masked).data],[121,58,sharpness,100])
    assert.notEqual(adjustmentKey(b),adjustmentKey(masked))
  }
  for (const sharpness of [-1,101,0.5,null,'50']) {
    assert.ok(!isAdjustment({ ...a, settings:{ ...a.settings,sharpness } }))
    assert.ok(!isAdjustment({ ...a, settings:{ ...a.settings,masking:sharpness } }))
  }
})

test('gradient stops have strict positions, interpolate RGB and reverse without modifying the stops', () => {
  const a = defaultAdjustment('gradient_map')
  a.settings.stops = [[0,0],[50,0xff0000],[100,0xffffff]]
  assert.equal(gradientColor(a.settings.stops,25),0x800000)
  a.settings.reverse = true
  assert.deepEqual([...encodeAdjustment(a).data.slice(0,3)],[255,255,255])
  assert.equal(a.settings.stops[0][1],0)
  const inner: typeof a.settings.stops = [[15,0x102030],[85,0xeef0ff]]
  assert.ok(isAdjustment({ ...a, settings:{ ...a.settings,stops:inner } }))
  assert.equal(gradientColor(inner,0),0x102030)
  assert.equal(gradientColor(inner,100),0xeef0ff)
  for (const stops of [[[0,0],[0,0],[100,1]],[[-1,0],[100,1]],[[1,0],[101,1]],[[0,0],[100,0x1000000]]]) {
    assert.ok(!isAdjustment({ ...a, settings: { ...a.settings,stops } }))
  }
})

test('CUBE import resamples red-fastest, honors domain and rejects incomplete tables', () => {
  const text = 'TITLE "test"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1'
  const cube = parseColorCube(text)
  assert.equal(cube.length,4913)
  assert.equal(cube[16],0xff0000)
  assert.equal(cube[8*17],0x008000)
  assert.equal(cube[16*289],0x0000ff)
  assert.equal(parseColorCube('DOMAIN_MAX 2 1 1\n'+text)[16],0x800000)
  assert.throws(() => parseColorCube(text.slice(0,-6)))
  assert.throws(() => parseColorCube(text+'\n1 1 1'))
  assert.throws(() => parseColorCube(text.replace('0 1 1','NaN 1 1')))
})

test('lookup table cache separates the cube from strength and recognizes cloned documents', () => {
  const a = defaultAdjustment('color_lookup')
  a.settings.cube = Array(4913).fill(0x123456)
  const b = structuredClone(a)
  b.settings.strength = 40
  assert.notEqual(adjustmentKey(a),adjustmentKey(b))
  assert.equal(adjustmentKey(a,true),adjustmentKey(b,true))
  assert.deepEqual(encodeAdjustment(a),encodeAdjustment(b))
  const c = structuredClone(b)
  c.settings.cube[4912] = 0
  assert.notEqual(adjustmentKey(b,true),adjustmentKey(c,true))
  assert.ok(adjustmentKey(c).length < 64)
})

test('mixer gray output survives serialization without overwriting the red output', () => {
  const a = defaultAdjustment('channel_mixer')
  const color = encodeAdjustment(a)
  a.settings.gray = [10,20,70,0]
  assert.ok(isAdjustment(JSON.parse(JSON.stringify(a))))
  assert.deepEqual(encodeAdjustment(a),color)
  a.settings.monochrome = true
  assert.notDeepEqual(encodeAdjustment(a),color)
  for (const gray of [null,[1,2],[0,0,0,-201]]) {
    assert.ok(!isAdjustment({ ...a,settings:{ ...a.settings,gray } }))
  }
})
