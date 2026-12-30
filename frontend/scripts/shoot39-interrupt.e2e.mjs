// Interrupt a real first frame and a real saved-thumbnail job. Ensure
// reattachment has no stale output and starts no new primary renderer.
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import { instrument, measure } from './shoot39-timing.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const link = process.argv[2]
assert.equal(process.env.EXPO_DEMO, 'v39')
assert.ok(link?.startsWith(demoURL('v39') + '#/creative/canvases/cccv_') && link.includes('?rehearse=cwdoc_'))
await testStudio(
  '预热与后台任务打断',
  async ({ page, ph, click, enter, ready, shot, writes }) => {
    const stopped = []
    page.on('worker', (worker) => {
      if (!worker.url().includes('strip.worker')) return
      worker.on('close', () => stopped.push(Date.now()))
    })
    await page.goto(link)
    const native = async () => {
      await click('通用模式')
      await ph.waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.querySelector('.cc-scene-viewport canvas') === window.stage39)
    }
    const studio = async () => {
      await enter()
      await ph.locator('.ph-stageview canvas').waitFor()
      await page.waitForFunction(
        () =>
          document.querySelector('.ph-stageview canvas') === window.stage39 &&
          document.querySelector('.ph-monitor canvas[data-live]') === window.shot39,
      )
    }
    await page.waitForFunction(() =>
      __mm.events.some((e) => e[1] === 'draw' && e[2] === 'monitor-shared' && e[3]),
    )
    assert.equal(await ph.locator('.ph-monitor').getAttribute('aria-busy'), 'true')
    await page.evaluate(() => {
      window.stage39 = document.querySelector('.ph-stageview canvas')
      window.shot39 = document.querySelector('.ph-monitor canvas[data-live]')
    })
    await native()
    await studio()
    await ready()
    await page.waitForFunction(() => __mm.events.some((e) => e[1] === 'strip-start'), null, { timeout: 18000 })
    await native()
    await page.waitForFunction(() => __mm.events.some((e) => e[1] === 'strip-stop'), null, { timeout: 5000 })
    await page.waitForTimeout(440)
    await studio()
    const shots = ph.locator('.ph-strip button[aria-label^="查看"]')
    for (const idx of [1, 2, 0]) {
      await shots.nth(idx).click()
      await page.waitForFunction(
        (i) =>
          document.querySelectorAll('.ph-strip button[aria-label^="查看"]')[i]?.getAttribute('aria-pressed') ===
          'true',
        idx,
      )
      if (idx > 0) {
        await native()
        await studio()
        assert.equal(await shots.nth(idx).getAttribute('aria-pressed'), 'true')
      }
    }
    await ready()
    const role = ph.locator('.ph-monitor')
    assert.match(await role.innerText(), /38 mm/)
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.ph-strip .ph-proof canvas')].every((c) => c.dataset.ready === 'true'),
      null,
      { timeout: 50000 },
    )
    const mm = await page.evaluate(() => __mm)
    const rows = measure(mm)
    const actual = mm.events.filter((e) => e[1].startsWith('strip-') || e[1] === 'click')
    const data = { rows, actual, stopped: stopped.length }
    writeFileSync(process.env.QA_SHOTS + '/interrupt.json', JSON.stringify(data, null, 2))
    console.log(
      actual,
      rows.map(({ mode, first, monitor, hidden }) => [mode, first, monitor, hidden]),
    )
    assert.ok(stopped.length >= 1)
    assert.ok(rows.every((r) => !r.hidden && !r.created && !r.devices.length))
    assert.deepEqual(writes, [])
    await shot('returned')
  },
  async (page) => {
    await instrument(page)
    await page.addInitScript(() => {
      const Native = window.Worker
      window.Worker = class extends Native {
        constructor(url, opts) {
          super(url, opts)
          this.tile = String(url).includes('/strip.worker')
          if (this.tile) __mark('strip-start')
        }
        terminate() {
          if (this.tile) __mark('strip-stop')
          return super.terminate()
        }
      }
    })
  },
)
