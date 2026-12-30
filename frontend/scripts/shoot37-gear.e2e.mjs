import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
if (!['v37', 'v38', 'v39'].includes(process.env.EXPO_DEMO)) throw Error('限定 V37、V38 或 V39 演示项目')
await testStudio(
  '实机档位与逐镜换装',
  async ({ fresh, page, ph, btn, click, read, until, ready, shot, enter }) => {
    const { doc, url } = await fresh('V37 三镜同灯', true)
    await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
    await ready()
    const initial = (await read(doc)).scene.objects.filter((o) => o.light)
    const id = initial[0].id
    const lamp = async () => ph.locator('[aria-label="顶视图选择 灯 1"] circle').first().click()
    const choose = async (name) => {
      await lamp()
      await ph.getByRole('combobox', { name: '控光附件' }).click()
      await page.getByRole('option', { name, exact: true }).click()
    }
    const get = async () => (await read(doc)).scene
    const uses = (scene) =>
      scene.timeline.markers.map((m) => {
        const item = evaluateChannelsAt(scene, m.frame).objects.find((o) => o.id === id)
        assert.deepEqual(item.transform, initial[0].transform)
        const f = item.light.fixture
        return [f.modifier, f.grid ?? 0, f.gel ?? 'clear', f.flash_thirds]
      })
    const take = async (name, n) => {
      await ph.getByLabel('新分镜名称').fill(name)
      await click('拍摄分镜')
      await until(async () => (await get()).timeline.markers.length === n, '拍下第 ' + n + ' 镜')
      await ready()
    }
    const go = async (name) => {
      const b = btn('查看 ' + name)
      await b.click()
      await until(async () => (await b.getAttribute('aria-pressed')) === 'true')
      await ready()
      await lamp()
    }

    assert.deepEqual(
      initial.map((o) => o.light.fixture.head),
      ['ad400pro', 'ad200'],
    )
    await lamp()
    const view = ph.getByLabel('预览光源')
    const speed = ph.getByLabel('取景快门')
    await view.selectOption('ambient')
    await ready()
    await shot('ambient')
    await view.selectOption('pulse')
    await ready()
    await shot('pulse')
    await speed.selectOption({ label: '1/500' })
    await ph.getByText(/超出 1\/200/).waitFor()
    await speed.selectOption({ label: '1/160' })
    await view.selectOption('mixed')
    await ready()
    await shot('start')
    await choose('高效标准罩')
    await take('硬光', 1)
    await choose('八角柔光箱 90 cm')
    await click('闪光增加三分之一档')
    await click('40°')
    await take('柔光', 2)
    const scene = await get()
    const expected = [
      ['reflector', 0, 'clear', -15],
      ['octa', 40, 'clear', -14],
    ]
    assert.deepEqual(uses(scene), expected)
    assert.equal(
      scene.objects.find((o) => o.id === scene.timeline.markers[0].camera_object_id).camera.exposure_mode,
      'photo',
    )
    await go('柔光')
    await shot('second')
    await click('通用模式')
    const editor = page.locator('.cc-scene-editor')
    await editor.getByRole('tree', { name: '物件列表' }).getByText(initial[0].name, { exact: true }).click()
    await editor
      .getByRole('tablist', { name: '属性' })
      .getByRole('tab', { name: '物件数据', exact: true })
      .click()
    const power = editor.getByLabel('当前闪光功率')
    assert.match(await power.innerText(), /⅓/)
    await editor.getByRole('button', { name: '闪光减少三分之一档' }).click()
    await until(async () => (await power.innerText()) === '1/32')
    await shot('general')
    await enter()
    await ready()
    await lamp()
    assert.equal(await ph.getByLabel('当前闪光功率').innerText(), '1/32')
    await page.keyboard.press('Control+z')
    await ready()
    await lamp()
    await until(async () => /⅓/.test(await ph.getByLabel('当前闪光功率').innerText()), '等待跨模式撤销写回')
    await ready()
    await page.goto(url + '?rehearse=' + doc)
    await page.reload()
    await ready()
    await go('硬光')
    await ph.locator('[data-fixture="reflector"]').waitFor()
    assert.deepEqual(uses(await get()), expected)
    await shot('roundtrip')
  },
)
