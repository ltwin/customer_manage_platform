import test from 'node:test'
import assert from 'node:assert/strict'
import type { SceneObject } from '../src/creative-scene/api.ts'
import type { SceneModel } from '../src/creative-scene/models/cache.ts'
import { closedWheel, modesFor, pointedMode, tapMs, wheelStep, type Mode, type Wheel, type WheelEvent } from '../src/creative-scene/modes/modes.ts'

// scene-pose-mode task 3.1: which modes the active object has, and Tab's
// wheel gesture (design「模式轮盘」, owner 2026-11-13).

const object = (kind: SceneObject['kind'], extra: Partial<SceneObject> = {}) => ({ id: 'sobj_1', kind, name: '', parent_id: null, order: 0, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: false, ...extra }) as SceneObject
const skeletal = { manifest: { skeleton: { joints: [], fingerprint: 's1-x' } } } as unknown as SceneModel
const plain = { manifest: {} } as unknown as SceneModel

test('the modes the active object has: the ones it lacks are not offered', () => {
  const imported = object('model_instance', { model: { content_revision_id: 'rev_1' } })
  for (const [o, model, want] of [
    [object('primitive', { primitive: { builtin: 'box@1', params: {} } }), undefined, ['object', 'edit']],
    [imported, plain, ['object', 'edit']],
    [imported, skeletal, ['object', 'pose']],
    [object('model_instance', { model: { builtin: 'body_female@1' } }), undefined, ['object', 'pose']],
    [object('light'), undefined, ['object']],
    [object('camera'), undefined, ['object']],
    [object('group'), undefined, ['object']],
    [object('volume'), undefined, ['object']],
    [object('primitive', { locked: true }), undefined, ['object']],
    [undefined, undefined, ['object']],
  ] as const)
    assert.deepEqual(modesFor(o, model), want, `${o?.kind ?? 'nothing'}${o?.locked ? ' locked' : ''}`)
})

const center = { x: 400, y: 300 }
const all: Mode[] = ['object', 'edit', 'pose']

test('pointing: a fixed direction per mode, nothing near the centre or where a mode is not shown', () => {
  assert.equal(pointedMode(center, { x: 300, y: 300 }, all), 'object', 'left')
  assert.equal(pointedMode(center, { x: 500, y: 310 }, all), 'edit', 'right')
  assert.equal(pointedMode(center, { x: 410, y: 200 }, all), 'pose', 'up')
  assert.equal(pointedMode(center, { x: 400, y: 400 }, all), null, 'down is free')
  assert.equal(pointedMode(center, { x: 415, y: 290 }, all), null, 'inside 24 px')
  assert.equal(pointedMode(center, { x: 500, y: 300 }, ['object', 'pose']), null, 'edit is not shown: its direction stays empty')
})

const run = (events: WheelEvent[], from: Wheel = closedWheel) => {
  let w = from
  const entered: (Mode | null)[] = []
  for (const e of events) {
    const r = wheelStep(w, e)
    w = r.wheel
    entered.push(r.enter)
  }
  return { wheel: w, entered: entered.filter((m) => m !== null) }
}
const down = (now = 0, modes: Mode[] = ['object', 'pose']): WheelEvent => ({ kind: 'tab-down', pointer: center, modes, now })

test('held: let go pointing at a mode enters it, pointing at nothing switches nothing', () => {
  const held = run([down(0), { kind: 'move', pointer: { x: 400, y: 200 } }, { kind: 'tab-up', now: tapMs + 50 }])
  assert.equal(held.wheel.phase, 'closed')
  assert.deepEqual(held.entered, ['pose'])
  const nowhere = run([down(0), { kind: 'move', pointer: { x: 405, y: 295 } }, { kind: 'tab-up', now: 600 }])
  assert.equal(nowhere.wheel.phase, 'closed')
  assert.deepEqual(nowhere.entered, [])
  // Pointing, then back to the centre before letting go: nothing.
  const back = run([down(0), { kind: 'move', pointer: { x: 400, y: 200 } }, { kind: 'move', pointer: center }, { kind: 'tab-up', now: 600 }])
  assert.deepEqual(back.entered, [])
  // Held Tab repeats keydown: that does not close it.
  assert.equal(run([down(0), down(40)]).wheel.phase, 'pressed')
})

test('tapped: the wheel stays lit until a click, Tab again or Esc', () => {
  const lit = run([down(0), { kind: 'tab-up', now: tapMs - 1 }])
  assert.equal(lit.wheel.phase, 'lit')
  assert.deepEqual(lit.entered, [])
  // Hovering only highlights; a click enters.
  const hover = run([{ kind: 'move', pointer: { x: 300, y: 300 } }], lit.wheel)
  assert.equal(hover.wheel.phase === 'lit' && hover.wheel.hover, 'object')
  assert.deepEqual(hover.entered, [])
  assert.deepEqual(run([{ kind: 'click', pointer: { x: 400, y: 190 } }], lit.wheel).entered, ['pose'])
  const missed = run([{ kind: 'click', pointer: { x: 400, y: 420 } }], lit.wheel)
  assert.equal(missed.wheel.phase, 'closed', 'a click on nothing closes it')
  assert.deepEqual(missed.entered, [])
  for (const e of [down(900), { kind: 'escape' } as const]) {
    const closed = run([e], lit.wheel)
    assert.equal(closed.wheel.phase, 'closed', e.kind)
    assert.deepEqual(closed.entered, [])
  }
  // Tab let go after the second press does not reopen it.
  assert.equal(run([down(900), { kind: 'tab-up', now: 950 }], lit.wheel).wheel.phase, 'closed')
})

test('losing focus while held lets go without a switch; a lit wheel stays', () => {
  const held = run([down(0), { kind: 'move', pointer: { x: 400, y: 200 } }, { kind: 'blur' }])
  assert.equal(held.wheel.phase, 'closed')
  assert.deepEqual(held.entered, [])
  const lit = run([down(0), { kind: 'tab-up', now: 10 }, { kind: 'blur' }])
  assert.equal(lit.wheel.phase, 'lit')
  assert.equal(run([{ kind: 'escape' }]).wheel, closedWheel, 'Esc on a closed wheel changes nothing')
  assert.equal(run([{ kind: 'click', pointer: center }], run([down(0)]).wheel).wheel.phase, 'pressed', 'a click while held is not a pick')
})
