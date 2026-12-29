import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
await testStudio(
  '人工与远端的操作归属',
  async ({ fresh, ph, page, read, btn, click, enter, until, shot, ready }) => {
    const { doc } = await fresh('V34 交替编辑')
    await enter()
    await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
    await ready()
    await click('摆姿')
    const thumb = ph.locator('[aria-label="拖动右手"]')
    const coord = async () => {
      const b = await thumb.boundingBox()
      return b && [b.x + b.width / 2, b.y + b.height / 2]
    }
    const drag = async () => {
      const [x, y] = await coord()
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x - 43, y - 44, { steps: 8 })
      await page.mouse.up()
    }
    const close = (a, b) => a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1
    const home = await coord()
    await drag()
    const adjusted = await coord()
    assert.ok(!close(home, adjusted), '右手没有移动')
    await ph.getByText('未拍摄', { exact: true }).waitFor()
    const before = await read(doc)
    // This is a second writer through the real document command endpoint, not a mock LLM response.
    const remote = await page.evaluate(async (doc) => {
      const { commandScene, readScene } = await import('/src/creative-scene/api.ts')
      const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
      const { newObjectID } = await import('/src/creative-scene/ids.ts')
      const d = await readScene(doc)
      const item = {
        ...d.scene.objects.find((o) => o.light),
        order: 160,
        id: newObjectID(),
        name: '远端轮廓灯',
      }
      item.transform.position = [1.7, 2.1, -1.6]
      await commandScene(currentAccount(), doc, crypto.randomUUID(), new Date().toISOString(), {
        expected: { objects: d.unit_revs.objects },
        operations: [{ op: 'add_objects', objects: [item] }],
      })
      ;(await import('/src/creative-canvas/editor/canvasEvents.ts')).notifyCanvasInvalidate()
      return item.id
    }, doc)
    const remoteExists = async () => (await read(doc)).scene.objects.some((o) => o.id === remote)
    await until(
      async () => (await ph.locator('.ph-map [aria-label^="顶视图选择 灯"]').count()) === 3,
      '远端灯未出现',
    )
    await until(async () => close(adjusted, await coord()), '右手未保留')
    const focal = ph.getByLabel('取景焦距', { exact: true })
    const orig = await focal.inputValue()
    await focal.selectOption('85')
    await click('通用模式')
    await shot('general')
    await enter()
    await ready()
    assert.equal(await focal.inputValue(), '85')
    await click('摆姿')
    assert.ok(close(adjusted, await coord()), '切换后丢手调')
    await shot('together')
    await page.keyboard.press('Control+z')
    await until(async () => (await focal.inputValue()) === orig, '第一次撤销不对')
    assert.ok(close(adjusted, await coord()))
    assert.ok(await remoteExists())
    await page.keyboard.press('Control+z')
    await until(async () => close(home, await coord()), '第二次撤销不对')
    assert.ok(await remoteExists())
    const after = await read(doc)
    assert.equal(BigInt(after.revision), BigInt(before.revision) + 1n)
    assert.equal(after.scene.timeline.markers.length, 0)
    await shot('undo')
    await page.keyboard.press('Control+Shift+z')
    await until(async () => close(adjusted, await coord()), '不能重做右手')
    await page.keyboard.press('Control+Shift+z')
    await until(async () => (await focal.inputValue()) === '85', '不能重做机位')
    await click('道具库')
    await btn('预览放置 椅子').dblclick()
    await until(
      async () => (await read(doc)).scene.objects.some((o) => o.name === '椅子'),
      '手调后不能放道具',
    )
    await ready()
    assert.equal(await focal.inputValue(), '85')
    await page.keyboard.press('Control+z')
    await until(async () => !(await read(doc)).scene.objects.some((o) => o.name === '椅子'))
    await ready()
    assert.equal(await focal.inputValue(), '85')
    await click('拍摄分镜')
    const shotFrame = await until(async () => (await read(doc)).scene.timeline.markers[0])
    const saved = await read(doc)
    assert.equal(saved.scene.objects.find((o) => o.id === shotFrame.camera_object_id).camera.focal_mm, 85)
    assert.equal(saved.scene.objects.filter((o) => o.camera).length, 1)
    assert.ok(await remoteExists())
    await ready()
    await focal.selectOption('50')
    await click('通用模式')
    await enter()
    await ready()
    assert.equal(await focal.inputValue(), '50')
    await click('更新本镜')
    await until(async () => (await read(doc)).revision !== saved.revision)
    await ready()
    assert.equal(await focal.inputValue(), '50')
    await page.keyboard.press('Control+z')
    await until(async () => (await focal.inputValue()) === '85', '已更新分镜撤销失败')
  },
)
