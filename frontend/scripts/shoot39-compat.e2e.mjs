import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import assert from 'node:assert/strict'
const link = process.argv[2]
assert.equal(process.env.EXPO_DEMO, 'v39')
assert.ok(link?.startsWith(demoURL('v39') + '#/creative/canvases/cccv_') && link.includes('?rehearse=cwdoc_'))
await testStudio(
  '兼容渲染切换',
  async ({ page, ph, shot, click, ready, enter, writes }) => {
    const devices = []
    page.on('console', (m) => {
      if (m.text().includes('scene renderer (')) devices.push(m.text())
      else if (m.type() === 'error' && m.text().length < 520) console.log(m.text().slice(0, 148))
    })
    await page.goto(link)
    await ready()
    await page.evaluate(() => {
      window.stableSurface = document.querySelector('.ph-stageview canvas')
      window.stableFilm = document.querySelector('.ph-monitor canvas[data-live]')
    })
    const check = async () => {
      const label = await ph.locator('.ph-monitor').innerText()
      console.log(
        label.split('\n').filter((v) => v.includes('GI')),
        devices,
      )
      assert.match(label, /兼容模式|设备不支持/)
      assert.ok(
        await page.evaluate(
          () =>
            stableSurface === document.querySelector('.ph-stageview canvas') &&
            stableFilm === document.querySelector('.ph-monitor canvas[data-live]'),
        ),
      )
    }
    await check()
    await shot('initial')
    for (let n = 0; n < 2; n++) {
      await click('通用模式')
      await ph.waitFor({ state: 'detached' })
      assert.ok(
        await page.evaluate(() => stableSurface === document.querySelector('.cc-scene-viewport canvas')),
      )
      await enter()
      await ready()
      await check()
    }
    assert.ok(devices.every((d) => d.includes('webgl2')))
    assert.equal(devices.filter((d) => d.includes('(viewport)')).length, 1)
    await shot('after')
    assert.deepEqual(writes, [])
  },
  async (page) => {
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }),
    )
  },
)
