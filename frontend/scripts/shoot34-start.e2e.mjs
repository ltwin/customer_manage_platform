import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'

await testStudio(
  '空画布直接进入摄影现场',
  async ({ fresh, page, ph, click, enter, ready, shot, read, writes }) => {
    const { doc, id } = await fresh('V34 新建摄影现场', true)
    const first = await read(doc)
    assert.ok(first.scene.objects.every((o) => o.primitive?.builtin === 'ground@1'))
    assert.equal(first.scene.timeline.markers.length, 0)
    assert.equal(writes.length, 1)
    await shot('setup')
    await page.locator('.ph-startup').getByText('保留当前场景', { exact: true }).click()
    await ready()
    await click('通用模式')
    await enter()
    await ready()
    assert.equal(await page.locator('.ph-startup').count(), 0)
    assert.deepEqual(await read(doc), first)
    await click('场地')
    assert.equal(await ph.locator('.ph-sites .ph-place').count(), 6)
    await shot('sites')
    await click('返回画布')
    await ph.waitFor({ state: 'detached' })
    const nodes = await page.evaluate(
      async (id) => (await (await import('/src/shootexpo/data.ts')).fetchCanvas(id)).nodes,
      id,
    )
    assert.equal(nodes.length, 1)
    assert.equal(nodes[0].metadata.type_key, 'core.scene')
    assert.equal(writes.length, 1)
  },
)
