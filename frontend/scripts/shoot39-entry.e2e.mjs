// A real empty project. Measure the time from keeping the empty scene (not the time spent deciding).
import { testStudio } from './shoot34-harness.mjs'
import { instrument, measure } from './shoot39-timing.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const version = process.env.EXPO_DEMO
assert.ok(['v39', 'v40'].includes(version))
await testStudio(
  '空场首次进入',
  async ({ page, fresh, ready, enter, click, ph, writes, read, shot }) => {
    const { doc } = await fresh(version.toUpperCase() + ' 空场切换验证')
    const original = await read(doc)
    const count = writes.length
    assert.ok(!original.scene.objects.some(o => o.tracking || o.animation?.tracking))
    await page.waitForFunction(() =>
      __mm.events.some((e) => e[1] === 'draw' && e[2].startsWith('general') && e[3]),
    )
    await page.evaluate(() => (window.canvas39 = document.querySelector('.cc-scene-viewport canvas')))
    await enter()
    const choice = page.locator('.ph-startup').getByText('保留当前场景', { exact: true })
    await choice.waitFor()
    await choice.evaluate((el) =>
      el.addEventListener('click', () => (window.kept39 = performance.now()), { capture: true, once: true }),
    )
    await choice.click()
    await ready()
    const results = await page.evaluate(() => {
      const e = __mm.events.filter((v) => v[0] > kept39)
      const main = e.find((v) => v[1] === 'draw' && v[2].startsWith('general') && v[3])
      const monitor = e.find((v) => v[1] === 'draw' && v[2].startsWith('monitor') && v[3])
      const delta = (t) => Math.round(t - kept39)
      const ticks = __mm.ticks.filter((t) => t > kept39)
      return {
        first: main && delta(main[0]),
        monitor: monitor && delta(monitor[0]),
        ready: delta(performance.now()),
        mainScene: main?.[7],
        monitorScene: monitor?.[7],
        max: Math.round(Math.max(ticks[0] - kept39, ...ticks.slice(1).map((t, i) => t - ticks[i]))),
        ssr: e
          .filter((v) => v[1] === 'stage' && v[3] === 'SSRNode.SSR' && v[5] === 'setup' && v[6] === 'fragment')
          .map((v) => Math.round(v[4])),
        devices: e.filter((v) => v[1] === 'gpu').map((v) => v[2]),
      }
    })
    console.log(results)
    writeFileSync(process.env.QA_SHOTS + '/empty.json', JSON.stringify(results, null, 2))
    assert.ok(results.first > 0 && results.monitor > 0)
    assert.equal(results.mainScene, results.monitorScene)
    assert.deepEqual(results.devices, [])
    await shot('empty')
    await page.evaluate(() => (window.film39 = document.querySelector('.ph-monitor canvas[data-live]')))
    for (let i = 0; i < 3; i++) {
      await click('通用模式')
      await ph.waitFor({ state: 'detached' })
      assert.ok(
        await page.evaluate(() => window.canvas39 === document.querySelector('.cc-scene-viewport canvas')),
      )
      await enter()
      // The loaded editor must be operable without waiting for GI.
      await ph.locator('.ph-stageview canvas').waitFor()
      await ph.getByRole('button', { name: '布光', exact: true }).first().click()
      assert.equal(await ph.locator('.ph-startup').count(), 0)
      assert.equal(await ph.locator('.ct-dot').count(), 0)
      assert.ok(await page.evaluate(() => window.canvas39 === document.querySelector('.ph-stageview canvas')))
    }
    await ready()
    await shot('hot')
    assert.ok(
      await page.evaluate(() => window.film39 === document.querySelector('.ph-monitor canvas[data-live]')),
    )
    const timings = measure(await page.evaluate(() => __mm))
    writeFileSync(process.env.QA_SHOTS + '/summary.json', JSON.stringify(timings, null, 2))
    assert.equal((await read(doc)).revision, original.revision)
    assert.equal(writes.length, count)
  },
  instrument,
)
