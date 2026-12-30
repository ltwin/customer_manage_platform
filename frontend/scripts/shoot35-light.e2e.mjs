import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'

if (!['v35', 'v36', 'v37'].includes(process.env.EXPO_DEMO)) throw Error('请使用 EXPO_DEMO=v35、v36 或 v37')
await testStudio('监看与曝光', async ({ page, ph, fresh, click, ready, shot }) => {
  await fresh('V35 暗棚试灯', true)
  await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
  const film = ph.locator('canvas[data-live]')
  const status = ph.locator('.ph-spec')
  const mapLamp = (n) =>
    ph
      .locator('[aria-label="顶视图选择 灯 ' + n + '"] circle')
      .first()
      .click()
  const measure = async (label, live = false) => {
    if (!live) await ready()
    const data = await film.screenshot()
    const rgb = await page.evaluate(async (base64) => {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + base64)).blob())
      const c = document.createElement('canvas')
      c.width = c.height = 64
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0, 64, 64)
      img.close()
      const a = ctx.getImageData(0, 0, 64, 64).data
      let sum = 0
      for (let i = 0; i < a.length; i += 4) sum += 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2]
      return Math.round((sum / 4096) * 10) / 10
    }, data.toString('base64'))
    console.log(
      label,
      rgb,
      await status.innerText(),
      await film.evaluate((c) => [c.width, c.height, c.dataset.quality]),
    )
    return rgb
  }
  const stop = async (up) => {
    if (process.env.EXPO_DEMO !== 'v37') return click(up ? '+1 档' : '−1 档')
    const power = ph.getByRole('slider', { name: '闪光档位', exact: true })
    const before = Number(await power.inputValue())
    for (let i = 0; i < 3; i++) await click(up ? '闪光增加三分之一档' : '闪光减少三分之一档')
    assert.equal(Number(await power.inputValue()), before + (up ? 3 : -3))
  }
  const both = await measure('双灯')
  assert.ok(both > 5)
  await shot('studio')
  await mapLamp(1)
  await click('单灯预览')
  const one = await measure('主灯')
  await stop(false)
  const low = await measure('暗调')
  assert.ok(low < one && one < both)
  await stop(true)
  await stop(true)
  const high = await measure('亮调')
  assert.ok(high > one)
  await click('单灯预览')
  await click('关灯')
  await mapLamp(2)
  await click('关灯')
  assert.ok((await measure('无光')) < 2)
  await click('开灯')
  await mapLamp(1)
  await click('开灯')
  await ready()
  const select = async (label) => {
    await ph.getByLabel('监看性能', { exact: true }).click()
    await page.getByRole('option', { name: label, exact: true }).click()
    await ready()
  }
  await select('流畅优先')
  await click('交换视口')
  await page.waitForTimeout(500)
  await ready()
  await shot('large')
  const box = await ph
    .getByRole('slider', { name: process.env.EXPO_DEMO === 'v37' ? '闪光档位' : '强度', exact: true })
    .boundingBox()
  const move = async (q) => page.mouse.move(box.x + box.width * q, box.y + box.height / 2, { steps: 5 })
  await move(0.18)
  await page.mouse.down()
  await page.waitForTimeout(250)
  const moving = await measure('拖动暗', true)
  await move(0.85)
  await page.waitForTimeout(270)
  const light = await measure('拖动亮', true)
  assert.ok(light > moving)
  await page.mouse.up()
  const still = await measure('停手')
  assert.ok(Math.abs(still - light) < Math.max(22, 0.22 * still))
  await select('画质优先')
  await click('直方图')
  await ph.locator('.ph-hist path[fill][d^="M0 40"]').waitFor()
  await shot('meter')
  await select('自动')
  await click('交换视口')
  await page.waitForTimeout(500)
  await ready()
  const thumb = ph.locator('[aria-label="顶视图选择 灯 1"]')
  const prev = await thumb.getAttribute('transform')
  const pos = await thumb.boundingBox()
  await page.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2)
  await page.mouse.down()
  await page.mouse.move(pos.x + 35, pos.y + 40, { steps: 6 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await ready()
  assert.equal(await thumb.getAttribute('transform'), prev)
})
