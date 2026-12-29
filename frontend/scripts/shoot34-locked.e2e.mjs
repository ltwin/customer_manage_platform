import assert from 'node:assert/strict'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { testStudio } from './shoot34-harness.mjs'

await testStudio(
  '锁定人物仍能进场调灯和取景',
  async ({ fresh, page, ph, btn, click, ready, shot, read, until }) => {
    const { doc, url } = await fresh('V34 锁定的演员', true)
    await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
    await ready()
    const actor = (await read(doc)).scene.objects.find((o) => o.model?.builtin === 'body_female@1')
    assert.ok(actor)
    await click('返回画布')
    await ph.waitFor({ state: 'detached' })
    await page.evaluate(
      async ({ doc, id }) => {
        const { commandScene, readScene } = await import('/src/creative-scene/api.ts')
        const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
        const d = await readScene(doc),
          key = 'object:' + id
        await commandScene(currentAccount(), doc, crypto.randomUUID(), new Date().toISOString(), {
          expected: { [key]: d.unit_revs[key] },
          operations: [{ op: 'update_objects', updates: [{ object_id: id, locked: true }] }],
        })
      },
      { doc, id: actor.id },
    )
    const before = await read(doc)
    const locked = before.scene.objects.find((o) => o.id === actor.id)
    assert.equal(locked.locked, true)
    await page.goto(url + '?rehearse=' + doc)
    await ph.locator('.ph-stage canvas').waitFor()
    await ready()
    await click('摆姿')
    await ph.getByText(/人物已锁定。可继续布光/).waitFor()
    assert.ok(await btn('T-POSE').isDisabled())
    await shot('read-only')
    await click('布光')
    await click('−1 档')
    await ph.getByLabel('取景焦距', { exact: true }).selectOption('50')
    await click('拍摄分镜')
    const saved = await until(async () => {
      const s = (await read(doc)).scene
      return s.timeline.markers.length && s
    })
    assert.equal(saved.objects.filter((o) => o.model).length, 1)
    assert.deepEqual(
      saved.objects.find((o) => o.id === actor.id),
      locked,
    )
    assert.equal(saved.objects.find((o) => o.camera).camera.focal_mm, 50)
    // The default value remains 28. This take alone records the new output.
    assert.equal(saved.objects.find((o) => o.light?.shape === 'ellipse').light.intensity, 28)
    const atShot = evaluateChannelsAt(saved, saved.timeline.markers[0].frame)
    assert.equal(atShot.objects.find((o) => o.light?.shape === 'ellipse').light.intensity, 14)
    await ready()
    await shot('captured')
  },
)
