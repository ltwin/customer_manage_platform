import assert from 'node:assert/strict'
import { withTrackingSet, close, aim } from './shoot40-studio.mjs'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'

// The middle take has neighbours on both sides. Keep the original rig,
// camera and adjacent takes intact when saving a different composition.
await withTrackingSet('scope', async (h) => {
  const { page, doc, visit, old, primary, lighting, field, probe, act, read, click, until, ready, shot } = h
  const snapshot = (data, index) => {
    const m = data.scene.timeline.markers[index]
    const objects = evaluateChannelsAt(data.scene, m.frame).objects
    const main = objects.find((o) => o.id === primary.id)
    const cam = objects.find((o) => o.id === m.camera_object_id)
    return {
      marker: m,
      camera: cam.tracking,
      lamp: main.tracking,
      position: main.transform.position,
      base: cam.transform,
    }
  }
  const before = [0, 1, 2].map((i) => snapshot(old, i))
  await visit(2)
  await lighting()
  await field('输入灯面旋转', 38)
  const light = await probe('middle')
  assert.equal(light.serialized.roll_deg, 38)
  aim(light)
  await click('更新本镜')
  await until(async () => (await read(doc)).revision !== old.revision)
  await ready()
  const saved = await read(doc)
  assert.deepEqual(snapshot(saved, 0), before[0])
  assert.deepEqual(snapshot(saved, 2), before[2])
  const current = snapshot(saved, 1)
  assert.equal(current.lamp.roll_deg, 38)
  assert.deepEqual(current.camera, before[1].camera)
  await click('机位')
  await act('构图右下')
  await field('输入荷兰角', -9)
  await click('存为备选')
  await until(async () => (await read(doc)).scene.timeline.markers.length === 4, '备选没有写入')
  await ready()
  const variant = await read(doc)
  const extra = snapshot(variant, 3)
  assert.deepEqual(
    [0, 1, 2].map((i) => snapshot(variant, i)),
    [before[0], current, before[2]],
  )
  assert.ok(extra.marker.frame > before[2].marker.frame)
  assert.equal(extra.marker.variant_of, current.marker.id)
  assert.equal(extra.marker.variant_kind, 'camera')
  assert.notEqual(extra.marker.camera_object_id, current.marker.camera_object_id)
  close(extra.camera.anchor, [2 / 3, 2 / 3])
  assert.equal(extra.camera.roll_deg, -9)
  assert.deepEqual(extra.camera.focus, current.camera.focus)
  assert.deepEqual(extra.lamp, current.lamp)
  close(extra.position, current.position)
  await page.reload()
  await ready()
  for (const i of [1, 4, 2, 3]) {
    await visit(i)
    const view = await probe('reload ' + i)
    aim(view)
    assert.equal(view.serialized.roll_deg, [null, 38, null, 38][i - 1] ?? undefined)
  }
  await shot('scoped')
  console.log(
    'timeline',
    variant.scene.timeline.markers.map((m) => m.frame),
    'fourth angle',
    extra.camera.roll_deg,
    'unchanged',
    (await read(doc)).revision === variant.revision,
  )
  assert.equal((await read(doc)).revision, variant.revision)
})
