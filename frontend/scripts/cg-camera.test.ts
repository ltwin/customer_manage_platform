import test from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Quaternion, Vector3 } from 'three'
import { applyDemoSceneOps, makeBlankSceneDoc } from '../src/cg-composite-demo/demoSceneData.ts'
import { agentAnswer } from '../src/cg-composite-demo/camera/visionBridge.ts'
import { edgeRoll, lensTags } from '../src/cg-composite-demo/camera/estimate.ts'
import {
  applyUnlocked,
  groundAt,
  horizonPoint,
  initGuides,
  localEstimate,
  pitchAt,
  project,
  readLens,
  rulerHeight,
  solveVP,
  toCamera,
  type Lens,
} from '../src/cg-composite-demo/camera/match.ts'
import { draftScene, footOf } from '../src/cg-composite-demo/camera/placement.ts'
import { cameraFraming } from '../src/creative-scene/host/framing.ts'
import { cameraViewFov } from '../src/creative-scene/cameraOptics.ts'
import { setPhotoCenter } from '../src/creative-scene/photoLens.ts'
import { positionToView } from '../src/creative-scene/space.ts'
import { DEMO_SCENE_OBJ as ids } from '../src/cg-composite-demo/demoIds.ts'
const s = { width: 1200, height: 800 }
const lens: Lens = {
  roll: 15,
  pitch: 2.5,
  yaw: -19,
  cx: 0.41,
  cy: 0.55,
  focal: 32,
  sensor: 36,
  altitude: 0.98,
  anchor: { x: 0.35, y: 0.83 },
}
function near(a: number, b: number, eps = 1e-6) {
  assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`)
}
test('机位与地面双向投影，支持横竖构图、荷兰角、偏裁和相机旋转', () => {
  for (const size of [s, { width: 800, height: 1200 }]) {
    for (const roll of [0, 15, -25, 42]) {
      const m = { ...lens, roll }
      const p = { x: 0.54, y: 0.92 }
      const foot = groundAt(m, size, p)!
      assert.ok(foot)
      const hit = project(m, size, foot)!
      near(hit.x, p.x)
      near(hit.y, p.y)
      near(pitchAt(m, size, horizonPoint(m, size, -150)), m.pitch)
      const top = project(m, size, foot.clone().add(new Vector3(0, 1.82, 0)))!
      near(rulerHeight(m, size, p, top, 1.82)!, m.altitude)
      const { doc } = makeBlankSceneDoc(size.width, size.height)
      const { scene } = draftScene(doc.scene, ids.cameraMain, m, size)
      assert.ok(scene)
      const read = readLens(scene.objects[0], size)
      near(read.anchor.x, m.anchor.x)
      near(read.anchor.y, m.anchor.y)
      near(read.roll, m.roll)
      const f = cameraFraming(scene, ids.cameraMain, 1200)
      if ('error' in f) throw Error(f.error)
      for (const [vw, vh] of [
        [size.width, size.height],
        [980, 721],
        [580, 840],
      ]) {
        const aspect = size.width / size.height
        const fill = vw === size.width ? 1 : 0.9
        const fy = fill * Math.min(1, vw / vh / aspect),
          fx = (fy * aspect * vh) / vw
        const cam = new PerspectiveCamera(cameraViewFov(f.fov, aspect, vw / vh, fill), vw / vh, f.near, f.far)
        cam.position.fromArray(f.position)
        cam.quaternion.copy(new Quaternion().fromArray(f.quaternion))
        setPhotoCenter(cam, f.photoCenter, fx, fy)
        cam.setViewOffset(vw, vh, 0.22, 0.14, vw, vh)
        cam.clearViewOffset()
        cam.updateMatrixWorld()
        const sample = new Vector3(...positionToView(foot.toArray())).project(cam)
        near((1 + sample.x / fx) / 2, p.x)
        near((1 - sample.y / fy) / 2, p.y)
        setPhotoCenter(cam)
        near(cam.projectionMatrix.elements[8], 0)
        near(cam.projectionMatrix.elements[9], 0)
      }
    }
  }
})
test('地平线上无有效接触点，辅助线平行时拒绝求解', () => {
  assert.equal(groundAt(lens, s, { x: 0.5, y: 0.12 }), null)
  const { doc } = makeBlankSceneDoc()
  assert.equal(toCamera({ ...lens, anchor: { x: 0.4, y: 0.1 } }, s, doc.scene.objects[0]), null)
  const lines = initGuides(lens, s)
  const fit = solveVP(lines, { ...lens, roll: 0, pitch: 0, focal: 70 }, s, {})!
  near(fit.yaw, lens.yaw)
  near(fit.roll, lens.roll)
  near(fit.focal, lens.focal)
  near(fit.pitch, lens.pitch)
  assert.equal(solveVP(lines, { ...lens, focal: 48 }, s, { focal: true })?.focal, 48)
  lines[1] = lines[0]
  assert.equal(solveVP(lines, lens, s, {}), null)
})
test('机位估计保留锁定参数，缺乏证据时不假造地平线', () => {
  assert.equal(edgeRoll(new Uint8ClampedArray(256 * 256 * 4), 256, 256), undefined)
  const e = localEstimate(
    lens,
    s,
    { equivalent: 28 },
    { angle: -18, people: [{ nose: { x: 0.45, y: 0.18 }, ankles: [{ x: 0.53, y: 0.8 }] }] },
  )
  assert.equal(e.lens.focal, 28)
  assert.ok(e.ruler)
  const applied = applyUnlocked(lens, e.lens, { roll: true, anchor: true })
  assert.equal(applied.roll, lens.roll)
  assert.deepEqual(applied.anchor, lens.anchor)
  assert.equal(applied.focal, 28)
  assert.ok(localEstimate(lens, s, {}, {}).notes.includes('倾角线索不足'))
})
test('EXIF 实际焦距与等效焦距分别读取，损坏的元数据安全跳过', () => {
  for (const le of [false, true]) {
    const b = new ArrayBuffer(128)
    new Uint8Array(b).set([255, 216, 255, 225, 0, 112, 69, 120, 105, 102, 0, 0])
    const v = new DataView(b, 12)
    const u = (i: number, n: number) => v.setUint16(i, n, le)
    const w = (i: number, n: number) => v.setUint32(i, n, le)
    u(0, le ? 0x4949 : 0x4d4d)
    u(2, 42)
    w(4, 8)
    u(8, 1)
    u(10, 0x8769)
    u(12, 4)
    w(14, 1)
    w(18, 30)
    u(30, 2)
    u(32, 0x920a)
    u(34, 5)
    w(36, 1)
    w(40, 80)
    w(80, 67)
    w(84, 10)
    u(44, 0xa405)
    u(46, 3)
    w(48, 1)
    u(52, 24)
    assert.deepEqual(lensTags(b), { focal: 6.7, equivalent: 24 })
    assert.deepEqual(lensTags(b.slice(0, 23)), {})
  }
})
test('点选落地以物件包围盒底部为准，机位和物件同一步撤销重做', () => {
  const { doc, revisions } = makeBlankSceneDoc()
  const foot = footOf(doc.scene, {}, ids.starter)!
  const place = { x: 0.71, y: 0.91 }
  const change = draftScene(doc.scene, ids.cameraMain, lens, s, { id: ids.starter, place, foot })
  assert.ok(change.updates)
  const done = applyDemoSceneOps(doc, [{ op: 'update_objects', updates: change.updates }], '2')
  const dropped = footOf(done.nextDoc.scene, {}, ids.starter)!
  near(dropped.y, 0)
  near(project(lens, s, dropped)!.x, place.x)
  near(project(lens, s, dropped)!.y, place.y)
  const undo = applyDemoSceneOps(
    done.nextDoc,
    [{ op: 'restore_units', from_revision: '1', units: done.changed_units }],
    '3',
    revisions,
  )
  assert.deepEqual(undo.nextDoc.scene, doc.scene)
  const redo = applyDemoSceneOps(
    undo.nextDoc,
    [{ op: 'restore_units', from_revision: '2', units: done.changed_units }],
    '4',
    [{ revision: '2', scene: done.nextDoc.scene }],
  )
  assert.deepEqual(redo.nextDoc.scene, done.nextDoc.scene)
})
test('助手只采纳有限范围内的数值和落点，响应不能修改场景中的任意字段', () => {
  const delta = {
    type: 'response.output_text.delta',
    delta: JSON.stringify({
      roll: -16.5,
      pitch: 90,
      place: { x: 0.61, y: 0.8 },
      camera: 'ignored',
      cy: 10,
      note: '查看脚点',
    }),
  }
  assert.deepEqual(agentAnswer('data: ' + JSON.stringify(delta) + '\n\ndata: [DONE]'), {
    roll: -16.5,
    place: { x: 0.61, y: 0.8 },
    note: '查看脚点',
  })
  assert.throws(() => agentAnswer('data: {"type":"response.failed"}'))
})

test('云端视觉需同站且明确确认，模拟流式返回只带允许的机位参数', async (t) => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const { visionBridge } = await import('../src/cg-composite-demo/camera/visionBridge.ts')
  const key = process.env.KRILL_AI_API_KEY
  process.env.KRILL_AI_API_KEY = 'fake-camera-test'
  const bridge = visionBridge('.', '')
  const server = createServer(async (req, res) => {
    await bridge.handle(req, res, req.url!)
  })
  const http = globalThis.fetch
  t.after(() => {
    globalThis.fetch = http
    if (key === undefined) delete process.env.KRILL_AI_API_KEY
    else process.env.KRILL_AI_API_KEY = key
    server.close()
    bridge.dispose()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const root = 'http://127.0.0.1:' + addr.port
  let calls = 0
  const image = 'data:image/jpeg;base64,/9j/AA=='
  globalThis.fetch = async (url, init) => {
    calls++
    assert.match(String(url), /\/codex\/responses$/)
    const payload = JSON.parse(String(init!.body))
    assert.equal(payload.store, false)
    assert.equal(payload.input[0].content[1].image_url, image)
    assert.match(payload.input[0].content[0].text, /低机位/)
    return new Response(
      'data: ' +
        JSON.stringify({
          type: 'response.completed',
          response: { output: [{ content: [{ text: '{"pitch":7,"altitude":0.5,"note":"参考地砖"}' }] }] },
        }) +
        '\n\n',
    )
  }
  const send = (origin: string, confirm: boolean) =>
    http(root + '/__cg-demo/camera/agent', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ image, confirm, request: '低机位' }),
    })
  assert.equal((await send('http://elsewhere.invalid', true)).status, 403)
  assert.equal((await send(root, false)).status, 403)
  assert.equal(calls, 0)
  assert.deepEqual(await (await send(root, true)).json(), { altitude: 0.5, pitch: 7, note: '参考地砖' })
  assert.equal(calls, 1)
})
