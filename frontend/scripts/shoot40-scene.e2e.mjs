// Read back the actual V40 three-shot document. Only local evaluation.
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import assert from 'node:assert/strict'
const url = process.argv[2]
assert.equal(process.env.EXPO_DEMO, 'v40')
assert.ok(url.startsWith(demoURL('v40') + '#/creative/canvases/cccv_'))
await testStudio('V40 document', async ({ page, writes }) => {
  const results = await page.evaluate(async (id) => {
    const { readScene } = await import('/src/creative-scene/api.ts')
    const doc = await readScene(id)
    const { enter, materialize, freeze, capture } = await import('/src/shootphoto/scene.ts')
    const { evaluateAt } = await import('/src/creative-scene/timeline/evaluate.ts')
    const { trackingOf } = await import(
      performance
        .getEntriesByType('resource')
        .find((e) => new URL(e.name).pathname === '/src/creative-scene/rig/tracking.ts')?.name ??
        '/src/creative-scene/rig/tracking.ts'
    )
    const { cameraFraming } = await import('/src/creative-scene/host/framing.ts')
    const { worldOf } = await import('/src/creative-scene/state/world.ts')
    const { relativeLens, camera } = await import('/src/shootpose/frame.ts')
    const { incident } = await import('/src/creative-scene/fixtures/incident.ts')
    const results = []
    for (const m of doc.scene.timeline.markers) {
      const b = await enter(doc, m.frame, m.id)
      const original = evaluateAt(doc.scene, m.frame)
      const stage = materialize(b, b.initial)
      const changed = stage.objects.map((o) =>
        o.name === '主灯' ? { ...o, tracking: { ...o.tracking, roll_deg: 44 } } : o,
      )
      const variant = capture(b, { ...stage, objects: changed }, '试灯', true)
      const view = evaluateAt(freeze(b, stage).scene, m.frame)
      const eye = view.objects.find((o) => o.id === m.camera_object_id)
      const lamp = view.objects.find((o) => o.light && o.name === '主灯')
      const info = trackingOf(eye)
      if (!info?.point)
        throw Error(
          JSON.stringify({
            reason: info?.error,
            eye: eye.tracking,
            original: !!trackingOf(original.objects.find((o) => o.id === eye.id)),
            urls: performance
              .getEntriesByType('resource')
              .filter((e) => e.name.includes('/tracking.ts'))
              .map((e) => e.name),
          }),
        )
      const target = info.point.clone()
      const xy = target.clone().project(camera(relativeLens(view.objects, eye)))
      const measured = incident(view, eye.id, target)
      const project = cameraFraming(view, eye.id)
      const pa = worldOf(original.objects)(eye.id)
      const pb = worldOf(view.objects)(eye.id)
      results.push({
        frame: m.frame,
        lightVariant: variant.marker.variant_kind,
        error: info?.error || trackingOf(lamp)?.error,
        anchor: Math.hypot((xy.x + 1) / 2 - eye.tracking.anchor[0], (1 - xy.y) / 2 - eye.tracking.anchor[1]),
        reopen: Math.max(...pa.elements.map((n, i) => Math.abs(n - pb.elements[i]))),
        focused: eye.camera.focus,
        offset: trackingOf(lamp).point.distanceTo(target),
        fov: project.fov,
        meter: Object.keys(measured),
      })
    }
    return results
  }, url.split('?rehearse=')[1])
  console.log(JSON.stringify(results))
  assert.equal(results.length, 3)
  for (const r of results) {
    assert.equal(r.error, undefined)
    assert.equal(r.lightVariant, 'light')
    assert.ok(r.anchor < 0.0001 && r.reopen < 1e-5 && r.focused > 0.1 && r.offset > 0.04 && r.fov > 0)
  }
  assert.deepEqual(writes, [])
})
