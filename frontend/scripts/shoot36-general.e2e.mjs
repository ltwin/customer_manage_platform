import { testStudio } from './shoot34-harness.mjs'
import assert from 'node:assert/strict'
if (process.env.EXPO_DEMO !== 'v36') throw Error('使用独立 V36 项目')
await testStudio(
  '通用工作区创建、装配和卸下',
  async ({ page, fresh, until, read, enter, ph, ready, shot, click }) => {
    const { doc } = await fresh('V36 摄影灯')
    const stage = page.locator('.cc-scene-editor')
    const menu = async (name) => {
      await stage.focus()
      await page.keyboard.press('Shift+KeyA')
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    const lamps = async () => (await read(doc)).scene.objects.filter((o) => o.light)
    const pick = async (name, value) => {
      await stage.getByRole('combobox', { name, exact: true }).click()
      await page.getByRole('option', { name: value, exact: true }).click()
    }
    await stage.locator('canvas').first().waitFor()
    await menu('摄影灯')
    const original = await until(async () => (await lamps())[0])
    assert.equal(original.light.fixture.modifier, 'octa')
    const lamp = async () => (await lamps()).find((o) => o.id === original.id)
    await stage
      .getByRole('tablist', { name: '属性' })
      .getByRole('tab', { name: '物件数据', exact: true })
      .click()
    await pick('控光附件', '雷达罩')
    await until(async () => (await lamp()).light.fixture.modifier === 'dish')
    await stage.getByRole('button', { name: '25°', exact: true }).click()
    await until(async () => (await lamp()).light.fixture.grid === 25)
    await page.waitForTimeout(1200)
    await shot('clay')
    await pick('灯光类型', '面光源')
    await until(async () => (await lamp()).light.fixture.head === 'none')
    await stage.getByRole('button', { name: '装配摄影灯', exact: true }).click()
    await until(async () => (await lamp()).light.fixture.modifier === 'octa')
    await menu('面光源')
    const plain = await until(async () => (await lamps()).find((o) => o.id !== original.id))
    assert.equal(plain.light.fixture, undefined)
    await pick('灯光类型', '摄影灯')
    await until(
      async () => (await lamps()).find((o) => o.id === plain.id)?.light.fixture?.modifier === 'octa',
    )
    await page.keyboard.press('Control+z')
    await until(async () => !(await lamps()).find((o) => o.id === plain.id)?.light.fixture)
    await enter()
    const startup = page.locator('.ph-startup')
    if (await startup.isVisible()) await startup.getByText('保留当前场景', { exact: true }).click()
    await ready()
    await shot('photo')
    assert.equal((await lamps()).length, 2)
    await ph.locator('[aria-label="顶视图选择 灯 2"] circle').first().click()
    await ph.getByRole('button', { name: '装配摄影灯', exact: true }).waitFor()
    await click('通用模式')
    await page.getByRole('tree', { name: '物件列表' }).getByText(original.name, { exact: true }).click()
    await stage.getByRole('combobox', { name: '灯光类型' }).waitFor()
    await shot('returned')
  },
)
