import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { Vector3 as V } from 'three'
import { projected } from '../src/creative-scene/fixtures/projected.ts'
import { incident, solvePower } from '../src/creative-scene/fixtures/incident.ts'
const p = new V()
const object = (id, x, y, z, extra = {}) => ({
  id,
  name: id,
  visible: true,
  locked: false,
  transform: { position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  ...extra,
})
const camera = object('camera', 0, 0, 5, {
  camera: { iso: 100, shutter_s: 1 / 200, f_stop: 5.6, exposure_mode: 'photo' },
})
const kit = { head: 'ad200', modifier: 'reflector', flash_thirds: -15 }
const lamp = (id = 'key', value = kit, d = 2) =>
  object(id, 0, 0, d, {
    light: { type: 'area', fixture: value, intensity: 1, color: '#ffffff', cast_shadow: true },
  })
const read = (objects = [lamp()], ambient = 0, cam = camera, aim) =>
  incident(
    {
      objects: [...objects, cam],
      environment: { sky: { kind: 'color' }, ambient: { color: '#ffffff', intensity: ambient } },
    },
    'camera',
    p,
    aim,
  )
const close = (a, b, tolerance = 0.01) => assert.ok(Math.abs(a - b) < tolerance, a + ' vs ' + b)

test('direct flash and mixed meter against the independent GN example, in linear exposure', () => {
  const result = read([lamp()], 4)
  close(result.rows[0].aperture, 60 / Math.sqrt(32) / 2)
  close(result.aperture, 6.0104)
  close(result.share, 0.7785)
  const slow = read([lamp()], 4, { ...camera, camera: { ...camera.camera, shutter_s: 0.01 } })
  close(slow.aperture, 6.6427)
  close(slow.offset - result.offset, 0.2886, 0.003)
  const pair = read([lamp(), lamp('fill', { ...kit, flash_thirds: -21 })])
  close(pair.ratio, 2)
  close(pair.share, 1)
  const solution = solvePower(result, 'key', kit)
  assert.equal(solution.step, -16)
  close(read([lamp('key', { ...kit, flash_thirds: solution.step })], 4).offset, solution.offset, 1e-7)
})
test('near field is finite, drops off more slowly than point light and reflects rotation and grid', () => {
  const face = { shape: 'ellipse', width: 2, height: 2 }
  const area = (d) => projected(face, new V(0, 0, d), new V(1, 0, 0), new V(0, 1, 0), new V(0, 0, 1))
  close(area(1), Math.PI / 2, 0.002)
  close(area(0.01), Math.PI, 0.002)
  const soft = { ...kit, modifier: 'octa' }
  const a = read([lamp('a', soft, 0.5)]),
    b = read([lamp('a', soft, 1)])
  assert.ok(a.total / b.total > 2 && a.total / b.total < 3.5)
  const off = (grid) =>
    read([{ ...lamp('key', { ...soft, grid }), transform: object('', 1.4, 0, 2).transform }])
  assert.ok(off(40).total < off(0).total / 3)
  const reversed = lamp()
  reversed.transform.rotation = [0, 1, 0, 0]
  assert.equal(read([reversed]).total, 0)
})
test('world transforms, off/hidden lamps, central flag, and behind-camera orientation', () => {
  const group = object('parent', 0, 0, 2)
  const o = { ...lamp(), parent_id: 'parent' }
  close(read([o, group]).total, read([lamp('key', kit, 4)]).total)
  assert.equal(read([o, { ...group, visible: false }]).rows.length, 0)
  const off = lamp()
  off.light.intensity = 0
  assert.equal(read([off]).total, 0)
  const flag = object('box', 0, -1, 1, {
    primitive: { builtin: 'box@1', params: { width: 1, height: 2, depth: 0.01 } },
  })
  const blocked = read([lamp(), flag])
  assert.equal(blocked.rows[0].occluded, true)
  assert.match(solvePower(blocked, 'key', kit).error, /受挡/)
  const rim = lamp('rim', kit, -2)
  rim.transform.rotation = [0, 1, 0, 0]
  assert.equal(read([rim]).total, 0)
  close(read([rim], 0, camera, 'rim').total, read().total)
})
test('power solve does not claim sync, reach, or available room where none exist', () => {
  const fast = { ...camera, camera: { ...camera.camera, shutter_s: 1 / 400 } }
  assert.match(solvePower(read([lamp()], 0, fast), 'key', kit).error, /1\/200/)
  assert.match(solvePower(read(), 'key', kit, 64).error, /全光/)
  assert.match(solvePower(read(), 'key', kit, 0.5).error, /最小档/)
  assert.match(solvePower(read([lamp()], 5), 'key', kit, 2).error, /其余光/)
  assert.ok(read([lamp()], 0, { ...camera, camera: { ...camera.camera, exposure_mode: 'ambient' } }).reason)
})

import { setupKey, matchingCalibration } from '../src/creative-scene/fixtures/flash.ts'
test('one-point calibration inverts the integrated aperture including grid or gel only once', () => {
  for (const base of [
    { ...kit, modifier: 'octa', grid: 40, cloth: 2 },
    { ...kit, head: 'ad400pro', modifier: 'deep120', gel: 'cyan' },
    { ...kit, modifier: 'h200' },
  ]) {
    const calibration = { setup: setupKey(base), distance_m: 1.2, iso: 100, f_stop: 4, flash_thirds: -12 }
    const ref = { ...base, calibration, flash_thirds: -12 }
    close(read([lamp('key', ref, 1.2)]).aperture, 4, 0.00001)
    close(read([lamp('key', { ...ref, flash_thirds: -9 }, 1.2)]).aperture, Math.sqrt(32), 0.00001)
    assert.equal(matchingCalibration({ ...ref, gel: 'red' }).calibration, undefined)
    assert.equal(matchingCalibration({ ...ref, flash_thirds: -18 }).calibration, calibration)
  }
})

import { ambientLevel } from '../src/creative-scene/fixtures/incident.ts'
test('ambient measurement solves the residual at the real shutter without counting a flash twice', () => {
  const ref = { iso: 400, seconds: 0.01, f: 2.8 }
  const base = read([lamp()], 0, {
    ...camera,
    camera: { ...camera.camera, shutter_s: 0.01, iso: 100, f_stop: 2.8 },
  })
  const fit = ambientLevel(base, ref)
  close(fit.level, 0.49)
  close(fit.offset, -2)
  const other = object('other', 0, 0, 2, {
    light: { type: 'point', distance: 0, intensity: 400, decay: 2, color: '#ffffff' },
  })
  close(ambientLevel(read([other, lamp()], 2), ref).level, 0.39)
  assert.match(ambientLevel(read([other]), { ...ref, iso: 6400 }).error, /常亮灯/)
  assert.match(ambientLevel(base, { ...ref, f: 80 }).error, /上限/)
  assert.match(ambientLevel(base, { ...ref, f: 0 }).error, /核对/)
})

import { apertureInput } from '../src/creative-scene/fixtures/flash.ts'
test('flat meter readings distinguish decimal aperture from tenths of a stop', () => {
  assert.equal(apertureInput('f/4 + 3'), 4 * 2 ** 0.15)
  assert.equal(apertureInput('5.6'), 5.6)
  assert.equal(apertureInput('2.8+0'), 2.8)
  for (const value of ['', '0', '2.8+10', '128+1', '-4', '1e2', '-0.5'])
    assert.equal(apertureInput(value), null)
})

import { fieldSheet } from '../src/shootphoto/fieldSheet.ts'
test('field notes use world positions, include tested power, and escape personal titles', () => {
  const left = { ...lamp('sobj_private'), name: '灯头 & 罩', parent_id: 'stand' }
  const stand = object('stand', -2, 0, 0)
  const scene = {
    objects: [camera, left, stand],
    environment: { sky: { kind: 'color' }, ambient: { color: '#ffffff', intensity: 0.49 } },
  }
  const m = incident(scene, camera.id, p)
  const out = fieldSheet(scene, camera.id, '<试拍>', '面部', m)
  assert.match(out, /左 45° · 2.83 m/)
  assert.match(out, /灯头 &amp; 罩/)
  assert.match(out, /&lt;试拍&gt;/)
  assert.match(out, /1\/32/)
  assert.doesNotMatch(out, /sobj_private|<试拍>|NaN|undefined|<script/)
})
