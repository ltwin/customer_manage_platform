import test from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, OrthographicCamera, Vector3 } from 'three'
import { applyViewCamera, createViewportSession } from '../src/creative-scene/viewportSession.ts'
import { docToView } from '../src/creative-scene/space.ts'
import { chooseLook, lookOf, looks } from '../src/creative-scene/lookOptions.ts'
import { ViewOutput } from '../src/creative-scene/render/canvasTarget.ts'

for (const perspective of [true, false]) {
  test('工作区共享投影和裁切，观察相机独立 · ' + (perspective ? '透视' : '正交'), () => {
    const from = perspective
      ? new PerspectiveCamera(37, 1.5, 0.3, 770)
      : new OrthographicCamera(-2, 3, 4, -1, 0.1, 110)
    const to = perspective ? new PerspectiveCamera() : new OrthographicCamera()
    from.position.set(2.1, 3.23, 5.37)
    from.lookAt(0.3, 1, 0)
    from.zoom = 1.2
    from.setViewOffset(1200, 800, 90, 120, 814, 604)
    if (perspective) {
      from.filmGauge = 52
      from.filmOffset = 2.4
    }
    from.updateProjectionMatrix()
    from.updateMatrixWorld()
    applyViewCamera(to, from)
    for (const p of [new Vector3(0.2, 1, 0.1), new Vector3(-0.5, 0.1, 1.8)]) {
      const a = p.clone().project(from)
      const b = p.clone().applyQuaternion(docToView).project(to)
      assert.ok(a.distanceTo(b) < 1e-8)
    }
    assert.notEqual(to.view, from.view)
    to.clearViewOffset()
    assert.equal(from.view.enabled, true)
    from.clearViewOffset()
    applyViewCamera(to, from)
    assert.equal(to.view.enabled, false)
  })
}
test('画面更新只通知活动视图，另一文档不会收到请求', () => {
  const a = createViewportSession({}),
    b = createViewportSession({})
  const v = {},
    w = {}
  let count = 0
  const stop = a.subscribeView(() => count++)
  a.present(v)
  a.present(v)
  b.present(w)
  assert.equal(count, 1)
  stop()
  a.present(w)
  assert.equal(count, 1)
  assert.equal(a.presented, w)
  assert.notEqual(a.device, b.device)
})
test('嵌套相机绘制失败也要恢复各自的输出目标', () => {
  const first = {},
    gpu = {
      renderer: {
        active: first,
        getCanvasTarget() {
          return this.active
        },
        setCanvasTarget(v) {
          this.active = v
        },
      },
    }
  const a = new ViewOutput({ width: 128, height: 256 }),
    b = new ViewOutput({ width: 200, height: 180 })
  try {
    a.run(gpu, () => {
      assert.equal(gpu.renderer.active, a.target)
      assert.throws(
        () =>
          b.run(gpu, () => {
            assert.equal(gpu.renderer.active, b.target)
            throw new Error('discard')
          }),
        /discard/,
      )
      assert.equal(gpu.renderer.active, a.target)
    })
    assert.equal(gpu.renderer.active, first)
  } finally {
    a.dispose()
    b.dispose()
  }
})
test('显示方式只写本地查看偏好，来回切换保留 GI 选择', () => {
  let view = { display: 'solid', viewEngine: 'workbench' }
  const ui = { setState: (next) => (view = { ...view, ...next }) }
  for (const { value } of looks) {
    chooseLook(ui, value)
    assert.equal(lookOf(view.display, view.viewEngine), value)
    assert.deepEqual(Object.keys(view), ['display', 'viewEngine'])
  }
  assert.equal(view.viewEngine, 'realtime_gi')
})
