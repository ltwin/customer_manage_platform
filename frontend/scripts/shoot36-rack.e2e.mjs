import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
if (process.env.EXPO_DEMO !== 'v36') throw Error('限定 EXPO_DEMO=v36')
await testStudio(
  '摄影灯与控光附件',
  async ({ fresh, page, ph, click, btn, read, enter, ready, until, shot, writes, errors }) => {
    page.on('console', (msg) => {
      if (/validation error|error while parsing|exceeds.*limit|shader error/i.test(msg.text())) {
        console.log(msg.text().slice(0, 350))
        errors.push('WebGPU')
      }
    })
    const { doc } = await fresh('V36 组装影棚', true)
    await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
    await ready()
    const count = writes.length
    const before = (await read(doc)).scene.objects.filter((o) => o.light)
    const lamp = before[0],
      id = lamp.id
    const saved = async () => (await read(doc)).scene.objects.find((o) => o.id === id)
    const pick = async (name, value) => {
      const control = ph.getByRole('combobox', { name, exact: true })
      await control.click()
      await page.getByRole('option', { name: value, exact: true }).click()
    }
    const grid = (angle) =>
      ph.getByRole('group', { name: '蜂巢栅格' }).getByRole('button', { name: angle, exact: true })
    const select = () => ph.locator('[aria-label="顶视图选择 灯 1"] circle').first().click()
    const changed = async (key) => {
      await ph.locator('[data-fixture="' + key + '"]').waitFor()
      await ready()
    }
    const beam = () => ph.locator('.ph-plan path[data-beam]').first().getAttribute('data-beam')
    await select()
    await click('灯具')
    await page.locator('.fx-rack img').first().waitFor()
    assert.equal(await ph.locator('.fx-rack img').count(), 10)
    await ph.locator('.fx-rack img').evaluateAll((els) => Promise.all(els.map((img) => img.decode())))
    assert.ok(await ph.locator('.fx-rack img').evaluateAll((els) => els.every((img) => img.naturalWidth > 0)))
    await shot('lights')
    const angle = Number(await beam())
    await grid('40°').click()
    await ready()
    assert.ok(Number(await beam()) < angle)
    await click('红色片')
    await ready()
    await shot('red')
    await click('移除色片')
    await click('控光附件')
    await click('预览换装 八角柔光箱')
    await btn('确认换装').waitFor()
    assert.equal(await grid('40°').getAttribute('aria-pressed'), 'true')
    await click('取消预览')
    await click('预览换装 雷达罩')
    await btn('确认换装').waitFor()
    await ready()
    await shot('trial')
    assert.equal(writes.length, count)
    await click('取消预览')
    await changed('octa')
    assert.equal(await grid('40°').getAttribute('aria-pressed'), 'true')
    await btn('预览换装 雷达罩').dragTo(ph.locator('[aria-label="顶视图选择 灯 1"] circle').first())
    await changed('dish')
    await grid('25°').click()
    await ready()
    await shot('mount')
    await click('拍摄分镜')
    await until(async () => (await read(doc)).scene.timeline.markers[0])
    await ready()
    const snapshot = await page.evaluate(
      async ({ doc, id }) => {
        const { evaluateAt } = await import('/src/creative-scene/timeline/evaluate.ts')
        const d = await (await import('/src/creative-scene/api.ts')).readScene(doc)
        return evaluateAt(d.scene, 0).objects.find((o) => o.id === id)
      },
      { doc, id },
    )
    assert.equal(snapshot.light.fixture.modifier, 'dish')
    assert.equal(snapshot.light.fixture.grid, 25)
    assert.deepEqual(snapshot.transform, lamp.transform)
    assert.equal((await read(doc)).scene.objects.filter((o) => o.light).length, 2)
    await click('通用模式')
    const row = page.getByRole('tree', { name: '物件列表' }).getByText(lamp.name, { exact: true })
    await row.click()
    await page
      .getByRole('tablist', { name: '属性' })
      .getByRole('tab', { name: '物件数据', exact: true })
      .click()
    await page.locator('.cc-scene-light [data-fixture="dish"]').waitFor()
    await shot('general')
    await enter()
    await ready()
    await select()
    assert.ok(await page.locator('.cc-scene-editor').evaluate((el) => el.inert))
    await pick('摄影灯头', 'NOVA II 1×1')
    await pick('控光附件', '方形柔光箱')
    await changed('nova_box')
    await grid('配套').click()
    await ready()
    await ph.locator('.fx-more').click()
    await shot('photometry')
    const input = ph.getByLabel('IES 配光文件')
    const load = async (data) =>
      input.setInputFiles({ name: 'test.ies', mimeType: 'text/plain', buffer: Buffer.from(data) })
    await load('broken')
    await ph.getByText('没有找到 IES 的 TILT 声明').waitFor()
    assert.equal(await grid('配套').getAttribute('aria-pressed'), 'true')
    await load(
      'IESNA:LM-63-2002\n[LUMCAT] 本地单灯\nTILT=NONE\n1 1000 1 3 1 1 2 0 0 0\n1 1 10\n0 45 90\n0\n100 5 0',
    )
    await click('套用配光')
    await changed('custom')
    await shot('ies')
    await click('更新本镜')
    await until(async () => JSON.stringify((await saved()).animation).includes('本地单灯'))
    await ready()
    await select()
    await changed('custom')
    await ph.locator('.fx-more').click()
    await click('卸下器材，恢复普通面光')
    await btn('装配摄影灯').waitFor()
    await click('装配摄影灯')
    await changed('octa')
    for (const width of [1440, 1024, 850, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await page.waitForTimeout(400)
      const ranges = await ph.evaluate((el) => [
        el.scrollWidth - el.clientWidth,
        ...Array.from(el.querySelectorAll('.fx-panel,.fx-row,.fx-segments')).map(
          (e) => e.scrollWidth - e.clientWidth,
        ),
      ])
      console.log(width, ranges)
      await shot('width-' + width)
      assert.ok(Math.max(...ranges) < 3)
    }
    await page.setViewportSize({ width: 1440, height: 920 })
    await click('灯具')
    await click('预览放置 STORM 80c')
    await btn('确认放置').waitFor()
    await click('确认放置')
    await until(async () =>
      (await read(doc)).scene.objects.some((o) => o.light?.fixture?.head === 'storm80c'),
    )
    await ready()
    await shot('storm')
  },
)
