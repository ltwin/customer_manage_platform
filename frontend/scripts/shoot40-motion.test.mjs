import { createElement, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useStation } from '../src/shootphoto/useStation.ts'
import { blankTake } from '../src/shootpose/frame.ts'
import { relocate, subject } from '../src/shootphoto/spatial.ts'
import { jointTarget } from '../src/shootphoto/jointTransform.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { ViewOutput, installCanvasHold } from '../src/creative-scene/render/canvasTarget.ts'
import { equipmentSize } from '../src/creative-scene/fixtures/equipment.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { resolveTracking } from '../src/creative-scene/rig/tracking.ts'

test('监看推进不能让只画覆盖层的空帧替换主视口，反向也一样', () => {
  const main = {}
  const monitor = new ViewOutput({ width: 200, height: 150 })
  let target = main
  let offscreen = null
  const writes = []
  const renderer = {
    getCanvasTarget: () => target,
    setCanvasTarget: (v) => (target = v),
    getRenderTarget: () => offscreen,
    clear: () => writes.push('clear'),
    render: (scene) => writes.push(scene),
  }
  const frames = installCanvasHold(renderer)
  try {
    frames.advance()
    frames.hold()
    monitor.run({ renderer }, () => {
      frames.advance()
      renderer.render('camera')
    })
    renderer.clear(false, true, false)
    renderer.render('HUD')
    offscreen = {}
    renderer.render('shadow')
    offscreen = null
    assert.deepEqual(writes, ['camera', 'shadow'])
    monitor.run({ renderer }, () => frames.hold())
    frames.advance()
    renderer.render('main')
    monitor.run({ renderer }, () => {
      renderer.render('HUD')
      frames.advance()
      renderer.render('resumed')
    })
    assert.deepEqual(writes, ['camera', 'shadow', 'main', 'resumed'])
  } finally {
    monitor.dispose()
  }
})

test('连续拖动跟踪灯只更新方向与站位，实际缩放才重建灯具', () => {
  const object = (id, x, y, z) => ({
    id,
    parent_id: null,
    transform: { position: [x, y, z], scale: [1, 1, 1], rotation: [0, 0, 0, 1] },
  })
  const person = object('actor', 0, 0, 0)
  for (const mode of ['upright', 'damped']) {
    let last
    let changes = 0
    for (let i = 0; i <= 120; i++) {
      const lamp = {
        ...object('light', -1.8 + i / 40, 2.1, 1.4),
        light: { type: 'area' },
        tracking: { mode, target: { object_id: 'actor', bone: 'head' } },
      }
      const scene = resolveTracking({ objects: [person, lamp] }, () => new Vector3(0, 1.6, 0))
      const world = worldOf(scene.objects)('light')
      const dims = equipmentSize(0.9, 0.9, world)
      if (last && (last.w !== dims.w || last.h !== dims.h)) changes++
      last = dims
      assert.ok(Math.abs(dims.w - 0.9) < 1e-8)
      assert.ok(Math.abs(dims.h - 0.9) < 1e-8)
    }
    console.log(mode, '120 次位移，灯具尺寸键变化', changes)
    assert.equal(changes, 0)
  }
  const scaled = object('light', 0, 0, 0)
  scaled.transform.scale = [1.2, 0.8, 1]
  assert.deepEqual(equipmentSize(0.9, 0.9, worldOf([scaled])('light')), { w: 1.08, h: 0.72 })
})

test('人物初选、跨人切换、选灯后重选均回站位，摆姿仅显式开启', () => {
  const take = blankTake()
  const actor = {
    id: 'model', model: { builtin: take.body }, visible: true, parent_id: null,
    transform: { position: [0.1, 0, 1], scale: [1, 1, 1], rotation: [0, 0, 0, 1] },
  }
  const second = { ...actor, id: 'other' }
  const lamp = { ...actor, id: 'lamp', model: undefined, light: { type: 'area', intensity: 1 } }
  const state = { objects: [actor, second, lamp] }
  const b = {
    actor, base: { state, view: { world: worldOf(state.objects) } }, ready: [actor, second],
    rigs: new Map([[take.body, {}]]), shot: { frame: 0, id: 'shot' }, hasMarker: true,
  }
  const edit = { take }
  const memory = { viewport: { selection: { active: actor.id, selected: [actor.id] } }, picked: actor.id }
  const steps = [
    ['person', 'model', s => s.open('pose')],
    ['pose', 'model', s => s.setPart('head')],
    ['pose', 'model', s => s.select(second.id)],
    ['person', 'other', s => s.toggle()],
    ['pose', 'other', s => s.select(lamp.id)],
    ['light', 'lamp', s => s.select(actor.id)],
    ['person', 'model', s => s.open('pose')],
    ['pose', 'model', s => s.view.setHandle('rightHand')],
    ['pose', 'model', s => s.setPart('')],
    ['person', 'model'],
  ]
  function Case() {
    const [i, next] = useState(0)
    const s = useStation({ b, edit, memory, personTab: 'person', isolate: () => {} })
    const [tab, id, action] = steps[i]
    assert.equal(s.tab, tab)
    assert.equal(s.current.id, id)
    assert.equal(s.view.editJoints, tab === 'pose')
    if (i === 2) assert.equal(s.part, 'head')
    if (i === 8) assert.equal(s.part, 'rightHand')
    if (tab === 'person') {
      assert.equal(s.part, '')
      assert.equal(jointTarget(s), undefined)
    }
    if (action) {
      action(s)
      next(i + 1)
    }
    return String(i)
  }
  assert.equal(renderToStaticMarkup(createElement(Case)), String(steps.length - 1))
  const destination = new Vector3(1.2, 0, 0.7)
  const shifted = relocate(b, edit, actor, destination)
  assert.deepEqual(shifted.take.pose, take.pose)
  assert.ok(new Vector3().setFromMatrixPosition(subject(b, shifted)).distanceTo(destination) < 1e-9)
})
