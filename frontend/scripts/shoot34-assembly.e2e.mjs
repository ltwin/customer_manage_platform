import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
await testStudio(
  '组合跨场景收藏',
  async ({ fresh, ph, page, read, btn, click, enter, until, shot, ready }) => {
    const a = await fresh('V34 组合原件')
    const suffix = ' · ' + a.doc.slice(-6)
    const save = async (title) => {
      const box = page.getByRole('dialog', { name: '存入个人资产库' })
      await box.locator('[name=title]').fill(title + suffix)
      const response = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/from-scene-assembly'),
        { timeout: 40000 },
      )
      await box.getByRole('button', { name: '存入', exact: true }).click()
      const result = await (await response).json()
      assert.ok(result.asset_id)
      await box.waitFor({ state: 'detached', timeout: 40000 })
      return result.asset_id
    }
    const get = async (id) => (await read(id)).scene
    const list = async () =>
      page.evaluate(
        async () =>
          (await (await import('/src/creative-canvas/editor/api.ts')).read('/assets?kind=assembly')).items,
      )
    await enter()
    await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
    await ready()
    const original = await get(a.doc)
    await click('现场清单')
    await click('多选')
    await click('全选灯具')
    await shot('multiple')
    await click('存为组合 · 2')
    const lightsID = await save('近卫 · 主光与轮廓')
    await click('选中 场地 · 中型无影棚')
    await click('存为组合资产')
    const roomID = await save('近卫 · 空棚')
    const stored = (await list()).filter((r) => r.id === roomID || r.id === lightsID)
    const lights = stored.find((x) => x.assembly.object_count === 2 && x.assembly.has_lights)
    const room = stored.find((x) => x.assembly.object_count === 15 && !x.assembly.has_lights)
    assert.ok(lights && room)
    assert.ok(!room.content.payload.assembly.objects && !room.assembly_models)
    await click('返回画布')
    await ph.waitFor({ state: 'detached' })
    const b = await fresh('V34 组合复用')
    await enter()
    await page.locator('.ph-startup').getByText('保留当前场景').click()
    await ready()
    await click('场地')
    await click('我的组合')
    await click('预览放置 ' + room.title)
    await btn('确认放置').waitFor()
    await ready()
    await shot('preview')
    assert.equal((await get(b.doc)).objects.length, 1)
    await click('确认放置')
    await until(async () => (await get(b.doc)).objects.length === 17)
    const inst = (await get(b.doc)).objects.find((o) => o.kind === 'group')
    assert.ok(!original.objects.some((o) => o.id === inst.id))
    await click('转 90°')
    await until(
      async () => (await get(b.doc)).objects.find((o) => o.id === inst.id).transform.rotation[1] > 0.5,
    )
    assert.deepEqual(await get(a.doc), original)
    await ready()
    await click('灯具')
    await click('我的组合')
    await btn('预览放置 ' + lights.title).dragTo(ph.locator('.ph-map'), {
      targetPosition: { x: 155, y: 100 },
    })
    await until(async () => (await get(b.doc)).objects.filter((o) => o.light).length === 2)
    await ready()
    if (process.env.EXPO_DEMO === 'v36') {
      const installed = (await get(b.doc)).objects.filter((o) => o.light)
      assert.deepEqual(installed.map((o) => o.light.fixture?.modifier).sort(), ['octa', 'strip'])
    }
    await shot('placed')
    await click('现场清单')
    await click(process.env.EXPO_DEMO === 'v36' ? '选中 主灯' : '选中 柔光主灯')
    await click('−1 档')
    await ph.getByText('未拍摄', { exact: true }).waitFor()
    await shot('dimmed')
    await page.keyboard.press('Control+z')
    await ready()
    await click('选中 ' + lights.title)
    await click('移除组合')
    await click('确认移除')
    await until(async () => (await get(b.doc)).objects.length === 17)
    await ready()
    await page.keyboard.press('Control+z')
    await until(async () => (await get(b.doc)).objects.length === 20)
    await ready()
    await page.keyboard.press('Control+Shift+z')
    await until(async () => (await get(b.doc)).objects.length === 17)
    await ready()
    await click('通用模式')
    const editor = page.locator('.cc-scene-editor')
    await editor
      .locator('canvas')
      .first()
      .click({ position: { x: 22, y: 22 } })
    await page.keyboard.press('Shift+KeyA')
    await page.getByRole('menuitem', { name: '从资产库添加…' }).click()
    const panel = page.locator('.cc-scene-assets')
    await panel.getByRole('tab', { name: '组合', exact: true }).click()
    await panel.getByRole('option', { name: lights.title, exact: true }).dblclick()
    await until(async () => (await get(b.doc)).objects.length === 20)
    await shot('general')
    assert.deepEqual(await get(a.doc), original)
  },
)
