import test from 'node:test'
import assert from 'node:assert/strict'
import { dispatchSceneKey, contextSelection } from '../src/creative-scene/input/commands.ts'
import { confirmedFrame, removalDependency, workingFrame } from '../src/creative-scene/state/workingFrame.ts'
function key(code, opts = {}) {
  return {
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    preventDefault() {
      this.prevented = true
    },
    stopPropagation() {},
    ...opts,
  }
}
for (const mac of [true, false]) {
  const mod = mac ? { metaKey: true } : { ctrlKey: true }
  const shift = { shiftKey: true },
    alt = { altKey: true }
  test('相同编辑命令 · ' + (mac ? 'macOS' : 'PC'), () => {
    for (const [action, code, mods] of [
      ['add-menu', 'KeyA', shift],
      ['duplicate', 'KeyD', shift],
      ['rename', 'F2'],
      ['delete-confirm', 'KeyX'],
      ['delete', mac ? 'Backspace' : 'Delete'],
      ['hide', 'KeyH'],
      ['reveal', 'KeyH', alt],
      ['hide-unselected', 'KeyH', shift],
      ['group', 'KeyG', mod],
      ['ungroup', 'KeyG', { ...mod, ...alt }],
      ['parent', 'KeyP', mod],
      ['clear-parent', 'KeyP', alt],
      ['select-parent', 'BracketLeft'],
      ['select-invert', 'KeyI', mod],
      ['merge-models', 'KeyJ', mod],
    ])
      for (const studio of [true, false]) {
        const actions = []
        for (const repeat of [false, true]) {
          const e = key(code, { ...mods, repeat })
          assert.ok(
            dispatchSceneKey(e, 'idle', mac, (a) => actions.push(a), studio),
            action,
          )
          assert.ok(e.prevented)
        }
        assert.deepEqual(actions, [action])
      }
  })
  test('输入、姿态、弹窗与变换 · ' + mac, () => {
    for (const studio of [false, true]) {
      for (const ctx of ['pose', 'boxselect', 'menu', 'preview', 'faceedit']) {
        for (const e of [key('Delete'), key('KeyX'), key('KeyA', { shiftKey: true })])
          assert.equal(dispatchSceneKey(e, ctx, mac, assert.fail, studio), false)
      }
      for (const opts of [
        { isComposing: true },
        { target: { isContentEditable: true } },
        ...['INPUT', 'TEXTAREA', 'SELECT'].map((tagName) => ({ target: { tagName } })),
      ])
        assert.equal(dispatchSceneKey(key('KeyX', opts), 'idle', mac, assert.fail, studio), false)
    }
    const sent = []
    for (const code of ['KeyX', 'Escape']) dispatchSceneKey(key(code), 'modal', mac, (a) => sent.push(a))
    assert.deepEqual(sent, ['axis-x', 'cancel'])
    assert.equal(dispatchSceneKey(key('KeyX'), 'modal', mac, assert.fail, true), false)
  })
}
test('右键集合内激活，集合外替换', () => {
  const s = { selected: ['a', 'b'], active: 'a' }
  assert.deepEqual(contextSelection(s, 'b'), { ...s, active: 'b' })
  assert.deepEqual(contextSelection(s, 'c'), { active: 'c', selected: ['c'] })
})

const adjusted = {
  frame: 12,
  values: { box: { 'transform.scale': [2, 2, 2] }, lamp: { 'light.intensity': 3 } },
  before: { box: { 'transform.scale': [1, 1, 1] }, lamp: { 'light.intensity': 1 } },
  links: { sword: { value: { actor_id: 'actor' } } },
  extra: [{ id: 'stand' }],
}
const kept = {
  ...adjusted,
  values: { lamp: adjusted.values.lamp },
  before: { lamp: adjusted.before.lamp },
  links: {},
}
test('删除子树只带走子树的手调，一步撤销合回，重做和重置无残留', () => {
  const w = workingFrame()
  const active = () => w.store.getState().active
  const ids = new Set(['group', 'box', 'sword'])
  assert.equal(removalDependency(adjusted, ids), undefined)
  w.record(adjusted, 1)
  w.detach('delete', ids, 2)
  w.settleRemoval('delete', 'saved')
  assert.deepEqual(active(), kept)
  assert.equal(w.store.getState().past.length, 1)
  w.settleRemoval('delete', 'undo')
  assert.deepEqual(active(), adjusted)
  const undo = {
    coupledID: 'delete',
    step: { kind: 'undo' },
    projection: { put: [{ id: 'box' }, { id: 'sword' }] },
  }
  assert.deepEqual(confirmedFrame(active(), [undo]), kept)
  assert.deepEqual(confirmedFrame(active(), []), adjusted)
  w.settleRemoval('delete', 'undoRejected')
  assert.deepEqual(active(), kept)
  w.settleRemoval('delete', 'undo')
  w.settleRemoval('delete', 'confirm')
  w.settleRemoval('delete', 'redo')
  assert.deepEqual(active(), kept)
  w.settleRemoval('delete', 'redoRejected')
  assert.deepEqual(active(), adjusted)
  w.clear()
  w.settleRemoval('delete', 'undo')
  assert.equal(active(), undefined)
})
test('删除写入失败时恢复原大小，保留后续调光并可单独撤销', () => {
  const w = workingFrame()
  w.record(adjusted, 1)
  w.detach('delete', new Set(['box', 'sword']), 2)
  w.record({ ...kept, values: { lamp: { 'light.intensity': 7 } } }, 3)
  w.settleRemoval('delete', 'rollback')
  const next = w.store.getState().active
  assert.deepEqual(next.values.box, adjusted.values.box)
  assert.equal(next.values.lamp['light.intensity'], 7)
  w.step('undo')
  assert.deepEqual(w.store.getState().active, adjusted)
  w.step('undo')
  assert.equal(w.store.getState().active, undefined)
})
test('保留下来的物件有未记录的持握、跟踪或对焦时，不能静默切断引用', () => {
  const gone = new Set(['actor'])
  assert.equal(removalDependency(adjusted, gone), '持握绑定')
  for (const paths of [
    { tracking: { target: { object_id: 'actor' } } },
    { tracking: { focus: { object_id: 'actor' } } },
    { 'camera.focus_object_id': 'actor' },
  ]) {
    const pending = { ...kept, values: { camera: paths } }
    assert.equal(removalDependency(pending, gone), '跟踪或对焦')
    assert.equal(removalDependency(pending, new Set(['actor', 'camera'])), undefined)
  }
})
