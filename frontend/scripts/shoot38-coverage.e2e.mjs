import { studio, range } from './shoot38-studio.mjs'
import assert from 'node:assert/strict'

// A second camera shoots the same frame. The photographer can review both,
// but a pose change must be captured at a new time to preserve both originals.
await studio('P8-coverage', async (h) => {
  const { page, ph, open, ready, visit, click, snap, read, shot, until, drag } = h
  const { doc } = await open()
  const first = await snap('原先')
  const cameraB = await page.evaluate(async (doc) => {
    const { readScene, commandScene } = await import('/src/creative-scene/api.ts')
    const { newObjectID, newMarkerID } = await import('/src/creative-scene/ids.ts')
    const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
    const d = await readScene(doc)
    const m = d.scene.timeline.markers[0]
    const origin = d.scene.objects.find((o) => o.id === m.camera_object_id)
    const other = {
      ...origin,
      id: newObjectID(),
      name: '同帧机位B',
      order: 390,
      camera: { ...origin.camera, focal_mm: 55 },
    }
    const second = { id: newMarkerID(), camera_object_id: other.id, frame: m.frame, name: '同帧中景' }
    const operations = [
      { op: 'add_objects', objects: [other] },
      { op: 'set_timeline', timeline: { markers: [m, second] } },
    ]
    await commandScene(currentAccount(), doc, crypto.randomUUID(), new Date().toISOString(), {
      expected: { objects: d.unit_revs.objects, timeline: d.unit_revs.timeline },
      operations,
    })
    ;(await import('/src/creative-canvas/editor/canvasEvents.ts')).notifyCanvasInvalidate()
    return other.id
  }, doc)
  await until(() => page.evaluate(() => probe38.s.b.doc.scene.timeline.markers.length === 2))
  await ready()
  const second = await visit(2)
  assert.equal(second.marker.camera_object_id, cameraB)
  assert.equal(second.marker.frame, first.marker.frame)
  const focal = ph.getByLabel('取景焦距', { exact: true })
  assert.equal(await focal.inputValue(), '55')
  const raw = await read(doc)
  await click('摆姿')
  await click('聚焦人物')
  const edited = await drag((await snap()).xy.rightLowerArm, [0, -23], { tag: '备选前' })
  assert.ok(range(first.points.rightLowerArm, edited.points.rightLowerArm) > 0.005)
  const warning = await page.evaluate(async () => {
    const { restoreWarning } = await import('/src/creative-scene/state/workingFrame.ts')
    const { s } = probe38
    return [s.focus.id, s.scene.objects.find((o) => o.light).id].map((id) =>
      restoreWarning(s.b.doc.scene, edit38.projected.active, ['object:' + id + ':content']),
    )
  })
  console.log('同物件与独立物件撤回检查', warning)
  assert.ok(warning[0] && !warning[1])
  await click('更新本镜')
  await ph
    .getByText(/该帧没有独立分镜|同帧机位共享|同一帧有多个机位/)
    .first()
    .waitFor()
  assert.equal((await read(doc)).revision, raw.revision)
  await shot('same')
  await click('存为备选')
  await until(async () => (await read(doc)).scene.timeline.markers.length === 3)
  await ready()
  const next = await visit(3)
  assert.notEqual(next.marker.frame, second.marker.frame)
  assert.ok(range(next.points.rightLowerArm, edited.points.rightLowerArm) < 0.003)
  for (const [i, orig] of [first, second].entries()) {
    const current = await visit(i + 1)
    assert.equal(current.marker.id, orig.marker.id)
    assert.equal(current.marker.camera_object_id, orig.marker.camera_object_id)
    assert.ok(range(current.points.rightLowerArm, first.points.rightLowerArm) < 0.003)
    assert.ok(current.holds.every((t) => t.palm < 3))
  }
  await shot('two')
})
