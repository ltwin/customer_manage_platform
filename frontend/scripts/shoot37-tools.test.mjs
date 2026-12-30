import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { studioTool } from './studio-tools.mjs'
import { bench } from './shoot37-bench.mjs'
import { fixtureAt } from '../src/shootphoto/spatial.ts'
import { v } from '../src/shootpose/body.ts'
import { setupKey } from '../src/creative-scene/fixtures/flash.ts'

function trial() {
  const { capture, cam } = bench('realtime_gi')
  const key = fixtureAt('soft', v([0, 0, 2]), v([0, 0, 0]))
  key.light = {
    ...key.light,
    color: '#ffffff',
    fixture: { head: 'ad400pro', modifier: 'octa', flash_thirds: -15 },
  }
  const other = fixtureAt('strip', v([1, 0, -1]), v([0, 0, 0]))
  other.light.fixture = { head: 'ad200', modifier: 'strip', flash_thirds: -19 }
  const source = capture({ f_stop: 5.6 }, [key, other], 0.38, [])
  source.timeline = { fps: 24, markers: [{ frame: 0, id: 'first', name: '一', camera_object_id: cam.id }] }
  const call = (patch = {}, opts = {}) =>
    studioTool({
      source,
      args: { frame: 0, meter_at: [0, 0, 0], object_id: key.id, ...patch },
      photometric: true,
      metering: true,
      ...opts,
    })
  return { key, other, source, call, cam }
}
test('inspects original lighting and solves after fitting. No duplicate or manual edits', () => {
  const { call, key, source } = trial(),
    copy = structuredClone(source)
  const first = call({}, { inspect: true }).report.meter
  assert.ok(first.offset_ev < -0.5)
  const { report, operations } = call({ grid: 40, match_exposure: true })
  assert.ok(Math.abs(report.meter.offset_ev) < 0.1667)
  assert.equal(report.paths.join(','), 'light.fixture')
  assert.equal(operations.length, 1)
  assert.equal(operations[0].updates.length, 1)
  assert.equal(operations[0].updates[0].object_id, key.id)
  assert.ok(operations[0].updates[0].light.fixture.flash_thirds > -15)
  assert.deepEqual(source, copy)
  assert.throws(
    () => call({ match_exposure: true }, { studio: { draft: true, frame: 0, pending_ids: [key.id] } }),
    /手动/,
  )
  assert.throws(
    () => call({ match_exposure: true }, { studio: { draft: true, frame: 0, pending_ids: [] } }),
    /手调/,
  )
})
test('rated flash does not silently use scene intensity or unsupported powers', () => {
  const { call, other } = trial()
  assert.throws(() => call({ power: 45 }), /flash_thirds/)
  assert.throws(() => call({ flash_thirds: -25 }), /超出/)
  assert.throws(() => call({ flash_thirds: -16, change_ev: 1 }), /一种/)
  assert.throws(() => call({ flash_thirds: -15 }, { metering: false }), /不支持/)
  assert.throws(() => call({ object_id: other.id, match_exposure: true }), /受光/)
  assert.throws(() => call({ iso: 400 }), /摄影机/)
  assert.equal(call({ change_ev: 1 }).report.light.power, '1/16')
  assert.equal(call({ flash_thirds: 0 }).report.light.power, '1/1')
})
test('working scope is truthful about camera, ambient, HSS, unsupported and pending frames', () => {
  const { call, cam } = trial()
  assert.equal(call({ object_id: cam.id, shutter_s: 0.01, iso: 400 }).report.meter.iso, 400)
  assert.match(call({ object_id: cam.id, shutter_s: 1 / 500 }).report.meter.unavailable, /同步/)
  assert.throws(() => call({ ambient_iso: 400 }), /同时/)
  const ref = { ambient_iso: 400, ambient_f_stop: 2.8, ambient_shutter_s: 0.01 }
  assert.throws(() => call(ref), /分开/)
  const { source } = trial()
  const result = studioTool({
    source,
    photometric: true,
    metering: true,
    args: { ...ref, frame: 0, meter_at: [0, 0, 0] },
  })
  assert.equal(result.report.meter.ambient_lux, 490)
  assert.ok(Math.abs(result.operations[0].environment.ambient.intensity - 0.49) < 0.00001)
})
test('an exact accessory keeps personal readings, a fitting change expires them', () => {
  const { call, key } = trial()
  const k = key.light.fixture
  k.calibration = { setup: setupKey(k), distance_m: 2, flash_thirds: -12, f_stop: 4, iso: 100 }
  assert.equal(call({ flash_thirds: -9 }).operations[0].updates[0].light.fixture.calibration.f_stop, 4)
  const next = call({ grid: 40 })
  assert.equal(next.report.calibration_removed, true)
  assert.equal(next.operations[0].updates[0].light.fixture.calibration, undefined)
})
