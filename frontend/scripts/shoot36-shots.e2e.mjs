import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
if (process.env.EXPO_DEMO !== 'v36') throw Error('限定 V36 演示项目')
await testStudio('同灯逐镜换装', async ({ fresh, page, ph, btn, click, read, until, ready, shot, enter }) => {
  const { doc, url } = await fresh('V36 三镜同灯', true)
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
      return [f.modifier, f.grid ?? 0, f.gel ?? 'clear', item.light.intensity]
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
  await choose('标准罩')
  await take('硬光', 1)
  await choose('八角柔光箱')
  await take('柔光', 2)
  await choose('雷达罩')
  await click('25°')
  await click('红色片')
  await click('−1 档')
  await take('特写', 3)
  const first = await get()
  assert.equal(first.objects.filter((o) => o.light).length, 2)
  const before = [
    ['reflector', 0, 'clear', 28],
    ['octa', 0, 'clear', 28],
    ['dish', 25, 'red', 14],
  ]
  assert.deepEqual(uses(first), before)
  assert.ok(
    first.objects
      .find((o) => o.id === id)
      .animation['light.fixture'].keys.every((k) => k.interp === 'constant'),
  )
  await go('柔光')
  await click('40°')
  await click('更新本镜')
  const local = structuredClone(before)
  local[1][1] = 40
  await until(async () => uses(await get())[1][1] === 40, '更新本镜')
  await ready()
  assert.deepEqual(uses(await get()), local)
  await shot('second')
  // The generic editor adjusts the same marked light, in the same frame.
  await click('通用模式')
  const editor = page.locator('.cc-scene-editor')
  await editor.getByRole('tree', { name: '物件列表' }).getByText(initial[0].name, { exact: true }).click()
  await editor
    .getByRole('tablist', { name: '属性' })
    .getByRole('tab', { name: '物件数据', exact: true })
    .click()
  const gridAt = (angle) =>
    editor.getByRole('group', { name: '蜂巢栅格' }).getByRole('button', { name: angle, exact: true })
  await gridAt('40°').waitFor()
  assert.equal(await gridAt('40°').getAttribute('aria-pressed'), 'true')
  await gridAt('30°').click()
  await until(async () => (await gridAt('30°').getAttribute('aria-pressed')) === 'true')
  await enter()
  await ready()
  await lamp()
  await ph.getByRole('button', { name: '30°', exact: true, pressed: true }).waitFor()
  await shot('roundtrip')
  await page.keyboard.press('Control+z')
  await ready()
  await lamp()
  await ph.getByRole('button', { name: '40°', exact: true, pressed: true }).waitFor()
  await until(async () => uses(await get())[1][1] === 40)
  assert.deepEqual(uses(await get()), local)
  await page.goto(url + '?rehearse=' + doc)
  await page.reload()
  await ready()
  for (const [name, type] of [
    ['特写', 'dish'],
    ['硬光', 'reflector'],
    ['柔光', 'octa'],
  ]) {
    await go(name)
    await ph.locator('[data-fixture="' + type + '"]').waitFor()
    await shot(type)
  }
  assert.deepEqual(uses(await get()), local)
  await ph.locator('.fx-more').click()
  await click('全场沿用这套装配…')
  await ph.getByRole('group', { name: '同步装配' }).getByText('取消', { exact: true }).click()
  assert.deepEqual(uses(await get()), local)
  await click('全场沿用这套装配…')
  await click('同步到全部分镜')
  await until(async () => uses(await get()).every((row) => row[0] === 'octa' && row[1] === 40), '全场同步')
  await ready()
  const global = await get()
  assert.deepEqual(uses(global), [[...local[1]], [...local[1]], ['octa', 40, 'clear', 14]])
  await page.keyboard.press('Control+z')
  await until(async () => uses(await get())[0][0] === 'reflector', '全场换装撤销')
  await ready()
  assert.deepEqual(uses(await get()), local)
  await lamp()
  await click('50°')
  await click('存为备选')
  await until(async () => (await get()).timeline.markers.length === 4, '追加备选')
  const final = await get()
  assert.deepEqual(uses(final), [...local, ['octa', 50, 'clear', 28]])
  assert.equal(final.objects.filter((o) => o.light).length, 2)
  console.log('首组、单镜修改、全场同步、撤销与备选', before, local, uses(global), uses(final))
})
