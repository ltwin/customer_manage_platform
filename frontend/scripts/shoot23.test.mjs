import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { packCamera } from '../../docs/prototypes/creative-workspace/v23/pack.mjs'
import { slate, lens } from './shoot14-fixtures.mjs'
import { compose } from './shot-series.mjs'
import { rehearse } from './shot-auditions.mjs'
import { develop, setup, simulate, monitor } from '../src/shootcamera/session.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { exposureLabel } from '../src/shootdemo/facts.ts'
import { start, record, backward, forward } from '../src/shootpose/history.ts'

test('分镜直达预演，专用 Skill 不再要求先画人体草图或重建角色', () => {
  const p = mkdtempSync(join(tmpdir(), 'camera-'))
  try {
    packCamera(p)
    const read = (name) => readFileSync(join(p, name + '.v1/SKILL.md'), 'utf8')
    for (const name of ['cosplay-shoot-planning', 'shoot-direction', 'shoot-previs']) {
      const md = read(name)
      assert.match(md, /等待人点选、调整和保存/)
      assert.doesNotMatch(md, /构图确定之前不试摆|优先 present_visual/)
    }
    assert.match(read('shoot-lighting'), /lamps/)
    assert.match(read('shoot-lighting'), /实时 GI/)
    assert.doesNotMatch(read('shoot-previs'), /先调研造型|设定图正侧背/)
  } finally {
    rmSync(p, { recursive: true, force: true })
  }
})
test('曝光读数只来自取景时的参数', () => {
  assert.equal(exposureLabel(), '')
  assert.equal(exposureLabel({ aperture: 2.8, shutter: 1 / 160, iso: 200 }), 'f/2.8 · 1/160 s · ISO 200')
  assert.equal(exposureLabel({ shutter: 0, iso: undefined }), '')
})
const models = existsSync(
  new URL('../../var/v9/builtin/models/' + builtinModel('body_female@1').glb.name, import.meta.url),
)
const rigTest = (name, fn) => test(name, { skip: !models && process.env.SHOOT_REQUIRE_MODELS !== '1' }, fn)
function fixture(count = 1) {
  const base = { id: 'example', revision: '1', scene: slate(), title: '试摆', models: {} }
  const actor = { id: 'a', at: [0, 0, 0], pose_id: 'natural_stand@1', joints: { chest: { yaw: 1 } } }
  const shots = Array.from({ length: count }, (_, i) => ({
    name: '听到声音' + i,
    intent: '转身',
    adaptation: '肩向后转',
    actors: [actor],
    camera: lens(45 + i),
    alternatives: [{ name: '侧面', actors: [{ ...actor, yaw: 42, at: [-0.2, 0, 0] }] }],
  }))
  const data = rehearse(
    {
      target: base.scene,
      preview: true,
      study: 'trial',
      studio: true,
      bindings: [{ id: 'a', node_id: 'card', revision_id: 'rev' }],
      design: { place: 'hall', cast: [{ id: 'a', name: '演员', model: 'female' }], shots },
    },
    compose,
  )
  const doc = simulate(base, data.operations)
  const groups = shots.map((_, i) => data.report.markers.slice(i * 2, i * 2 + 2))
  return { doc, trial: { base, study: 'trial', groups }, marker: groups[0][1] }
}
rigTest('选 B 改手后撤销、重做、采纳，只写入一个机位，原试摆与角色卡不变', () => {
  const src = fixture(),
    id = src.marker
  const before = structuredClone(src.doc)
  const { initial } = setup(src.doc, id)
  const manual = structuredClone(initial)
  manual.take.pose.leftHand = { rotation: [0, 0, 0.6, 0.8] }
  const log = backward(record(start(initial), manual))
  assert.equal(log.now, initial)
  const batch = develop(src, [{ id, edit: forward(log).now }])
  const doc = simulate(batch.origin, batch.operations)
  assert.deepEqual(src.doc, before)
  assert.equal(doc.scene.timeline.markers.length, 1)
  assert.equal(doc.scene.objects.filter((x) => x.camera).length, 1)
  const fixed = setup(doc, id)
  assert.deepEqual(fixed.initial.take.pose.leftHand, manual.take.pose.leftHand)
  assert.deepEqual(fixed.initial.take.lens, initial.take.lens)
  assert.equal(fixed.view.m.cast_refs[0].revision_id, 'rev')
  const light = {
    from: id,
    shots: [
      {
        name: '试灯',
        light: {
          sky: false,
          ambient: 0.18,
          ev: -1,
          lamps: [
            {
              name: '左后',
              tint: '#ffffff',
              power: 23,
              width: 1,
              height: 1,
              at: [-1, 2, -1],
              to: [0, 1.4, 0],
            },
          ],
        },
      },
    ],
  }
  const lit = compose({ target: doc.scene, design: light, studio: true })
  const after = simulate(doc, lit.operations)
  const chosen = setup(after, lit.report.shots[0].marker.id)
  assert.deepEqual(chosen.actor.pose, fixed.actor.pose)
  assert.deepEqual(chosen.view.camera.transform, fixed.view.camera.transform)
  assert.equal(chosen.state.environment.sky.color, '#000000')
  assert.equal(chosen.state.render.engine, 'realtime_gi')
  assert.equal(chosen.lamps.length, 1)
  assert.equal(setup(after, id).lamps.length, 0)
  const mod = { ...chosen.initial, ev: -2.1, power: { [chosen.lamps[0].id]: 35 } }
  const preview = monitor(after, chosen, mod)
  const branch = develop({ doc: after, marker: chosen.view.m.id }, [{ id: chosen.view.m.id, edit: mod }])
  const saved = simulate(after, branch.operations)
  const result = setup(saved, branch.markers[0].id)
  assert.equal(result.state.render.exposure_ev, preview.scene.render.exposure_ev)
  assert.equal(result.lamps[0].light.intensity, 35)
  assert.equal(setup(saved, chosen.view.m.id).lamps[0].light.intensity, 23)
})
rigTest('多镜试摆不能少选或跨组选择，保留每镜的相机与构图', () => {
  const src = fixture(2)
  const [[a, b], [c]] = src.trial.groups
  assert.throws(() => develop(src, [{ id: a }]), /每一镜/)
  assert.throws(() => develop(src, [{ id: a }, { id: b }]), /每一镜/)
  const batch = develop(src, [{ id: b }, { id: c }])
  const doc = simulate(batch.origin, batch.operations)
  assert.equal(doc.scene.objects.filter((o) => o.camera).length, 2)
  assert.deepEqual(
    doc.scene.timeline.markers.map((m) => m.id),
    [b, c],
  )
  for (const id of [b, c]) {
    const adopted = setup(doc, id),
      initial = setup(src.doc, id)
    assert.deepEqual(adopted.initial.take.lens, initial.initial.take.lens)
    assert.deepEqual(adopted.actor.transform, initial.actor.transform)
  }
})
