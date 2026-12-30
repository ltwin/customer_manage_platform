import test from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4, Vector2, Vector3 } from 'three'
import { observation, toGeneral, fromGeneral } from '../src/shootphoto/observe.ts'
import { cycleConstraint, startModal, evaluate } from '../src/creative-scene/transform/modal.ts'
import { pointerAction, wheelInput } from '../src/creative-scene/input/navigation.ts'
import { rigidParent, transformView } from '../src/shootphoto/transforms.ts'
const lens = {
  yaw: -42,
  elevation: 13,
  roll: 0,
  target: [1.5, 1.1, -0.22],
  distance: 2.6,
  aspect: '4:5',
  mm: 50,
}
test('两种投影从工作视口到通用再回来，保留中心和相对缩放', () => {
  for (const ortho of [false, true]) {
    const back = fromGeneral(toGeneral(lens, ortho))
    for (const key of ['yaw', 'elevation', 'distance']) assert.ok(Math.abs(back[key] - lens[key]) < 1e-6)
    assert.deepEqual(back.target, lens.target)
    const c = observation({ ...lens, aspect: '5:4' }, ortho, 1.25)
    const view = transformView(c, 750, 600)
    const a = new Vector3(1.5, 0.22, 1.1)
    assert.ok(view.ray(view.toScreen(a)).distanceToPoint(a) < 1e-6)
    assert.ok(view.toScreen(a).distanceTo(new Vector2(375, 300)) < 1e-5)
  }
})
test('中键和 Alt 左键采用相同分派，触控板与鼠标共用显式偏好', () => {
  for (const [shiftKey, ctrlKey, action] of [
    [true, false, 'truck'],
    [false, false, 'rotate'],
    [false, true, 'dolly'],
  ]) {
    for (const [button, altKey] of [
      [0, true],
      [1, false],
    ])
      assert.equal(pointerAction({ button, altKey, shiftKey, ctrlKey }), action)
  }
  const e = { timeStamp: 100, deltaX: 3, deltaY: 2, deltaMode: 0 }
  assert.equal(wheelInput(e, [], 'mouse').action.kind, 'dolly')
  assert.equal(wheelInput(e, [], 'auto').action.kind, 'orbit')
  assert.equal(wheelInput({ ...e, shiftKey: true }, [], 'trackpad').action.kind, 'pan')
  assert.equal(wheelInput({ ...e, ctrlKey: true }, [], 'trackpad').action.kind, 'dolly')
})
test('物件变换拒绝旋转引入的剪切，保留等比父级', () => {
  assert.equal(rigidParent(new Matrix4().makeScale(2, 1, 2)), false)
  assert.equal(rigidParent(new Matrix4().makeRotationY(0.42).scale(new Vector3(2, 2, 2))), true)
  const view = transformView(observation(lens, false, 0.8), 400, 500)
  const target = { id: 'a', world: new Matrix4().makeRotationZ(Math.PI / 2), parentWorld: new Matrix4() }
  let m = startModal('grab', [target], new Vector2(0, 0), view)
  m = cycleConstraint(cycleConstraint(m, 0, false), 0, false)
  const delta = evaluate({ ...m, numeric: { index: 0, buffers: ['1'] } }, new Vector2(), {
    shift: false,
    snap: false,
  })
  assert.deepEqual(delta.results[0].position, [0, 1, 0])
  assert.equal(cycleConstraint(m, 0, false).constraint.kind, 'none')
})

test('局部锁面沿两个局部方向输入与吸附，多选各自使用所在空间', () => {
  const view = transformView(observation(lens, false, 0.8), 400, 500)
  const targets = [new Matrix4().makeRotationZ(Math.PI / 2), new Matrix4().makeRotationZ(-Math.PI / 2)].map(
    (world, i) => ({ id: String(i), world, parentWorld: new Matrix4() }),
  )
  const origin = new Vector2(180, 220)
  const m = cycleConstraint(cycleConstraint(startModal('grab', targets, origin, view), 0, true), 0, true)
  const r = evaluate({ ...m, numeric: { index: 0, buffers: ['1', '2'] } }, origin, {
    shift: false,
    snap: false,
  })
  assert.deepEqual(r.values, [1, 2])
  assert.ok(r.moves[0].distanceTo(new Vector3(-1, 0, 2)) < 1e-6)
  assert.ok(r.moves[1].distanceTo(new Vector3(1, 0, 2)) < 1e-6)
  const snapped = evaluate(m, new Vector2(90, 105), { shift: true, snap: true })
  for (const vec of snapped.moves) {
    assert.ok(Math.abs(vec.y) < 1e-6)
    assert.ok(vec.length() > 0.01)
    assert.ok(Math.abs(vec.x * 10 - Math.round(vec.x * 10)) < 1e-6)
  }
})
