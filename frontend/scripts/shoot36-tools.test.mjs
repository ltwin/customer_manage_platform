import test from 'node:test'
import assert from 'node:assert/strict'
import { studioTool } from './studio-tools.mjs'
import { temporary } from '../src/shootphoto/grounds.ts'
import { fixtureAt } from '../src/shootphoto/spatial.ts'
import { kitFor } from '../src/creative-scene/fixtures/catalog.ts'
import { v } from '../src/shootpose/body.ts'

const make = () => {
  const one = fixtureAt('soft', v([-1, 2, 1]), v([0, 1.5, 0]))
  one.light.fixture = { ...kitFor('octa'), grid: 40 }
  const source = temporary().scene
  source.objects.push(one)
  source.timeline.markers = [0, 12].map((frame, i) => ({ frame, id: 'test' + i, name: 'shot' + i }))
  const args = { frame: 0, object_id: one.id }
  return {
    source,
    one,
    call: (patch, inspect, studio) =>
      studioTool({ source, inspect, studio, photometric: true, args: { ...args, ...patch } }),
  }
}
test('换雷达罩、蜂巢、色片和减档同一次写入，不碰灯位', () => {
  const { call, one } = make()
  const { report, operations } = call({ modifier: 'dish', grid: 25, gel: 'red', change_ev: -1 })
  assert.equal(report.object_id, one.id)
  assert.equal(report.scope, 'frame')
  assert.deepEqual(operations, [
    {
      op: 'update_objects',
      updates: [
        {
          object_id: one.id,
          light: { fixture: { head: 'studio', modifier: 'dish', grid: 25, gel: 'red' }, intensity: 21 },
        },
      ],
    },
  ])
  assert.equal(report.light.photometry, 'simulated')
  assert.deepEqual(report.light.face_cm, [55, 55])
  assert.deepEqual(report.light.compatible.grid, [0, 25, 40])
  assert.equal(one.light.fixture.modifier, 'octa')
})
test('给同灯取下栅格，不改其他状态。原灯无附件时拒绝猜测', () => {
  const { call, one } = make()
  assert.deepEqual(call({ head: 'flash' }).operations[0].updates[0].light.fixture, {
    ...one.light.fixture,
    head: 'flash',
  })
  const change = call({ grid: 0 }).operations[0].updates[0].light
  assert.deepEqual(change.fixture, { ...one.light.fixture, grid: 0 })
  assert.deepEqual(call({ modifier: 'none' }).report.light.fixture, undefined)
  assert.throws(() => call({ modifier: 'dish', grid: 50 }), /适配/)
  assert.throws(() => call({ modifier: 'nova_box' }), /灯头/)
  assert.throws(() => call({ modifier: 'dish', cloth: 2 }), /柔光布/)
  assert.throws(() => call({ modifier: 'octa', gel: '123' }), /色片/)
  assert.throws(() => call({ head: 'mist' }), /灯头/)
  one.light.fixture = undefined
  assert.throws(() => call({ grid: 40 }), /未装配/)
  assert.equal(call({ modifier: 'box' }).report.light.fixture.head, 'studio')
})
test('厂商 IES、新灯和手动试摆一致。禁止覆盖手调或隐式改全场', () => {
  const { call, one } = make()
  const patch = { head: 'nova', modifier: 'nova_box', grid: 1, cloth: 2 }
  const item = call(patch)
  assert.equal(item.report.light.photometry, 'manufacturer_ies')
  const created = call({ ...patch, fixture: 'lamp', object_id: undefined, aim_at: [0, 1.5, 0] })
  assert.equal(created.operations[0].objects[0].light.fixture.modifier, 'nova_box')
  const draft = {
    frame: 0,
    eye: [0, 1, 3],
    direction: [0, 0, -1],
    aspect: '4:5',
    focal_mm: 50,
    lights: [{ id: one.id, position: [1, 1, 1], fixture: patch, intensity: 18 }],
    pending_ids: [one.id],
  }
  assert.equal(call({}, true, draft).report.lights[0].fixture.grid, 1)
  assert.throws(() => call(patch, false, draft), /手动修改/)
  one.animation = { 'light.fixture': { keys: [{ frame: 0, interp: 'constant', value: one.light.fixture }] } }
  assert.throws(() => call({ ...patch, scope: 'scene' }), /动画/)
})
test('导入 IES 只读概要无原始样本或文件头，不误换灯头', () => {
  const { one, call } = make()
  one.light.fixture = {
    head: 'custom',
    modifier: 'custom',
    profile: { label: 'TEST.txt', peak_cd: 1, samples: Array(3367).fill(65535) },
  }
  const { report } = call({}, true)
  assert.equal(report.lights[0].photometry, 'imported_ies')
  assert.doesNotMatch(JSON.stringify(report), /samples|TEST.txt/)
  assert.doesNotMatch(JSON.stringify(call({ change_ev: -1 }).report), /samples|TEST.txt/)
  assert.throws(() => call({ modifier: 'strip' }), /灯头/)
})
