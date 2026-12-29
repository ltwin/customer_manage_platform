import assert from 'node:assert/strict'
import test from 'node:test'
import {
  framePatch,
  frameConflict,
  workingFrame,
  projectedChannels,
  restoreWarning,
} from '../src/creative-scene/state/workingFrame.ts'
import { temporary } from '../src/shootphoto/grounds.ts'
import { lightRigForShot, lightRigCounts } from '../src/shootphoto/shotScope.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { groupedSite, removableSet } from '../src/shootphoto/sites.ts'
import { unpackAssembly } from '../src/creative-scene/assembly/plan.ts'
import { demoPage, demoRedirect } from '../src/shootdemo/entry.ts'
test('V34 端口独立；展开的会场支持定位，保护锁定内容和外部焦点', () => {
  assert.equal(demoPage('/v34.html'), 'v34')
  assert.equal(demoRedirect('v33', '/v34'), 'http://127.0.0.1:8814/v34.html')
  const set = groupedSite('hall')
  assert.ok(set.slice(1).every((o) => o.parent_id === set[0].id))
  assert.equal(removableSet(set, set[0].id), '')
  assert.match(removableSet([...set, { camera: { focus_object_id: set[1].id } }], set[0].id), /对焦/)
  set[1].locked = true
  assert.match(removableSet(set, set[0].id), /锁定/)
})
test('组合解包同时改写对焦和握持目标，原件不可变', () => {
  const source = {
    objects: [
      { local_id: 'a', kind: 'model_instance', name: '演员' },
      { local_id: 'b', kind: 'camera', camera: { focus_local_id: 'a' } },
      {
        local_id: 'c',
        kind: 'primitive',
        binding: { mode: 'parent', actor_local_id: 'a', driver: { bone: 'leftHand' } },
      },
    ],
  }
  const result = unpackAssembly(source, undefined)
  assert.equal(result.objects[1].id, result.objects[2].camera.focus_object_id)
  assert.equal(result.objects[1].id, result.objects[3].bone_links[0].actor_id)
  assert.equal(source.objects[2].binding.actor_local_id, 'a')
  assert.notEqual(unpackAssembly(source, undefined).objects[1].id, result.objects[1].id)
})
test('手调只保留编辑路径，远端加灯不进撤销链，冲突限于同目标', () => {
  const s = temporary().scene
  const lamp = {
    ...s.objects[0],
    kind: 'light',
    primitive: undefined,
    name: '主光',
    light: { type: 'point', intensity: 2, color: '#002255' },
  }
  s.objects = [lamp]
  const change = (n) => ({ ...s, objects: [{ ...lamp, light: { ...lamp.light, intensity: n } }] })
  const h = workingFrame()
  const k = Symbol('gesture')
  h.record(framePatch(0, s, change(3)), 1, k)
  h.record(framePatch(0, s, change(4)), 2, k)
  assert.equal(h.store.getState().past.length, 1)
  const edit = h.store.getState().active
  const remote = {
    ...s,
    objects: [{ ...lamp, light: { ...lamp.light, color: '#553322' } }, ...groupedSite('glass')],
  }
  assert.equal(frameConflict(remote, edit), '')
  const projection = projectedChannels(remote, edit)
  assert.deepEqual(projection.objects[0].light, { ...remote.objects[0].light, intensity: 4 })
  assert.equal(projection.objects.length, remote.objects.length)
  assert.match(frameConflict(change(5), edit), /主光/)
  assert.match(restoreWarning(remote, edit, ['object:' + lamp.id + ':content']), /主光/)
  assert.equal(restoreWarning(remote, edit, ['object:' + remote.objects[1].id]), '')
  h.step('undo')
  assert.equal(h.store.getState().active, undefined)
  h.step('redo')
  assert.equal(h.store.getState().active, edit)
  h.clear()
  assert.equal(h.store.getState().past.length, 0)
})

test('跨端冲突选择只处理重叠字段，保留其他手调和历史', () => {
  const original = temporary().scene
  const object = original.objects[0]
  const stage = (x, visible = true, locked = false) => ({
    ...original,
    objects: [{ ...object, locked, visible, transform: { ...object.transform, position: [x, 0, 0] } }],
  })
  for (const keep of [false, true]) {
    const work = workingFrame()
    work.record(framePatch(0, stage(0), stage(1)), 1)
    work.record(framePatch(0, stage(0), stage(1, false)), 2)
    const latest = stage(2)
    work.resolve(latest, keep)
    const now = work.store.getState()
    assert.deepEqual(projectedChannels(latest, now.active).objects[0].transform.position, [
      keep ? 1 : 2,
      0,
      0,
    ])
    assert.equal(projectedChannels(latest, now.active).objects[0].visible, false)
    assert.equal(frameConflict(latest, now.active), '')
    assert.equal(now.past.length, keep ? 2 : 1)
    work.step('undo')
    if (keep) work.step('undo')
    assert.equal(work.store.getState().active, undefined)
    work.step('redo')
    assert.equal(frameConflict(latest, work.store.getState().active), '')
  }
  const h = workingFrame()
  h.record(framePatch(0, stage(0), stage(1)), 1)
  h.resolve(stage(2, true, true), true)
  assert.match(frameConflict(stage(2, true, true), h.store.getState().active), /锁定/)
  h.resolve(stage(2, true, true), false)
  assert.equal(h.store.getState().active, undefined)
})

test('只有纯灯组响应本镜范围，保留组内熄灭的灯和非灯光组合', () => {
  assert.equal(lightRigCounts({ light: 2, group: 1 }), true)
  assert.equal(lightRigCounts({ light: 2, model_instance: 1 }), false)
  assert.equal(lightRigCounts({ group: 1 }), false)
  const stage = temporary().scene
  const group = groupedSite('studio_medium')[0]
  const lamp = {
    ...group,
    kind: 'light',
    id: 'a',
    parent_id: group.id,
    light: { type: 'area', intensity: 9 },
  }
  const set = [group, lamp, { ...lamp, id: 'b', visible: false }]
  const markers = [{ frame: 0 }, { frame: 20 }, { frame: 20 }, { frame: 40 }]
  const objects = lightRigForShot(set, markers, 20)
  assert.notEqual(objects, set)
  assert.equal(set[1].animation, undefined)
  assert.equal(objects[2], set[2])
  for (const { frame } of markers) {
    const view = evaluateChannelsAt({ ...stage, objects }, frame)
    assert.equal(view.objects[1].visible, frame === 20)
    assert.equal(view.objects[2].visible, false)
  }
  const mixed = [...set, ...stage.objects]
  assert.equal(lightRigForShot(mixed, markers, 20), mixed)
  assert.throws(() => lightRigForShot(set, markers, 19), /分镜/)
})
