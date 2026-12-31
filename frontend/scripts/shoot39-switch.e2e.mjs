// Repeat a read-only workspace switch on the V38 or V39 local sample.
// Timing hooks affect only this test browser. They observe production rendering, not a mock.
import { instrument, measure, initial, report } from './shoot39-timing.mjs'
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const { EXPO_DEMO: version, QA_SHOTS: out } = process.env
const url = process.argv[2]
assert.ok(
  ['v38', 'v39', 'v40', 'v41','v42'].includes(version) &&
    url?.startsWith(demoURL(version) + '#/creative/canvases/cccv_') &&
    url.includes('?rehearse=cwdoc_'),
)
const phase = Number(process.env.QA_STAGE ?? 7)
const rounds = Number(process.env.QA_ROUNDS ?? 6)
await testStudio(
  '双向切换',
  async ({ page, ph, ready, click, enter, writes, shot }) => {
    page.on('console', (e) => {
      if (e.type() === 'error' || (e.type() === 'warning' && /shader|WebGPU|texture/i.test(e.text())))
        console.log(e.type(), e.text().slice(0, 180))
    })
    await page.goto(url)
    await ready()
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.ph-strip .ph-proof canvas')].every((c) => c.dataset.ready === 'true'),
      null,
      { timeout: 60000 },
    )
    await page.waitForTimeout(550)
    const cold = initial(await page.evaluate(() => __mm))
    if (out) writeFileSync(out + '/first.json', JSON.stringify(cold, null, 2))
    console.log('首次打开', cold)
    if (process.env.QA_ENGINE) {
      await ph.getByRole('combobox', { name: '显示模式' }).click()
      await page.getByRole('option', { name: new RegExp('^' + process.env.QA_ENGINE) }).click()
      await page.waitForFunction(
        () =>
          __mm.events.some(
            (e) => e[1] === 'draw' && e[2].startsWith('general') && e[3] && e[9]?.includes('+probes'),
          ),
        null,
        { timeout: 35000 },
      )
      await page.waitForTimeout(1900)
    }
    const info = () =>
      page.evaluate(() => ({
        main: __id(document.querySelector('.cc-scene-viewport canvas')),
        monitor: __id(document.querySelector('.ph-monitor canvas[data-live]')),
        clay: __id(document.querySelector('.ph-stageview canvas')),
        dpr: devicePixelRatio,
      }))
    const start = await info()
    console.log(
      '浏览器 V8 堆上限 MiB',
      await page.evaluate(() => Math.round(performance.memory.jsHeapSizeLimit / 2 ** 20)),
    )
    console.log('初始', start)
    await shot('before')
    for (let i = 0; i < rounds; i++) {
      await click('通用模式')
      await ph.waitFor({ state: 'detached' })
      await page.waitForFunction(
        () =>
          __mm.events.some(
            (e) => e[0] > __mm.clicks.at(-1)[0] && e[1] === 'draw' && e[2]?.startsWith('general') && e[3],
          ),
        null,
        { timeout: 23000 },
      )
      await page.waitForTimeout(i === 0 ? Number(process.env.QA_FIRST_IDLE ?? 8000) : 500)
      if (!i) await shot('general')
      await enter()
      await ready()
      await page.waitForTimeout(450)
      const back = await info()
      const stats = await page.evaluate(() => __mm)
      const rows = measure(stats)
      const last = rows.at(-1)
      if (out) {
        writeFileSync(out + '/timing.json', JSON.stringify(stats))
        writeFileSync(out + '/summary.json', JSON.stringify(rows, null, 2))
      }
      console.log(JSON.stringify(rows.slice(-2)))
      assert.equal(start.main, back.main)
      if (phase === 0) {
        assert.notEqual(start.monitor, back.monitor)
        assert.ok(last.devices.some((r) => r.startsWith('monitor')))
      } else {
        assert.equal(start.monitor, back.monitor)
        assert.equal(last.devices.length, 0)
        assert.equal(rows.at(-2).hidden, 0)
      }
      if (phase >= 2) {
        assert.equal(back.main, back.clay)
        assert.equal(last.scene, rows.at(-2).scene)
        assert.ok(last.first !== null)
      }
      if (phase >= 5) {
        assert.ok(last.monitor > 0 && last.ready >= last.monitor)
        assert.equal(last.scene, last.preview)
        assert.notEqual(last.camera, last.monitorCamera)
      }
      assert.deepEqual(writes, [])
    }
    const rows = measure(await page.evaluate(() => __mm))
    const total = report(rows)
    if (out) writeFileSync(out + '/stats.json', JSON.stringify(total, null, 2))
    if (phase >= 7) {
      assert.equal(total.devices.length + total.hidden + total.ssr.length, 0)
      assert.equal(new Set(rows.map((r) => r.camera)).size, 1)
      assert.equal(new Set(rows.map((r) => r.scene)).size, 1)
      assert.equal(new Set(rows.filter((r) => r.mode === 'P').map((r) => r.monitorCamera)).size, 1)
      assert.ok(rows.every((r) => !r.created))
      for (const key of ['general', 'photo']) {
        const m = total[key]
        assert.ok(m.main <= 250 && m.longest < 1000, JSON.stringify(m))
        if (m.rounds >= 6) {
          const steady = m.memory.slice(1)
          for (const i of [0, 1])
            assert.ok(steady.at(-1)[i] <= steady[0][i] + 2, '持续增长 ' + key + JSON.stringify(steady))
        }
      }
    }
    await shot('return')
  },
  instrument,
)
