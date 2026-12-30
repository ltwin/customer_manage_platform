import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import { instrument } from './shoot39-timing.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const link = process.argv[2]
const out = process.env.QA_SHOTS
const inline = !!process.env.QA_INLINE_STRIP
assert.equal(process.env.EXPO_DEMO, 'v39')
assert.ok(link?.startsWith(demoURL('v39') + '#/creative/canvases/cccv_') && link.includes('?rehearse=cwdoc_'))
await testStudio(
  '离屏分镜条',
  async ({ page, ph, shot, click, ready, writes }) => {
    page.on('console', (m) => {
      if (m.text().includes('分镜条') || m.text().includes('scene renderer (') || m.type() === 'error')
        console.log(m.type(), m.text().slice(0, 600))
    })
    await page.goto(link)
    await ready()
    const readyAt = await page.evaluate(() => performance.now())
    await page.waitForFunction(
      () => {
        const c = [...document.querySelectorAll('.ph-strip .ph-proof canvas')]
        return c.length === 3 && c.every((a) => a.dataset.ready === 'true')
      },
      null,
      { timeout: 60000 },
    )
    const data = await page.evaluate(() => ({
      ...__mm,
      now: performance.now(),
      list: [...document.querySelectorAll('.ph-strip .ph-proof canvas')].map((c) => [
        c.dataset.via,
        c.width,
        c.height,
        c.toDataURL(),
      ]),
    }))
    const tiles = data.list.map(([via, w, h], i) => {
      writeFileSync(out + '/tile-' + i + '.png', Buffer.from(data.list[i][3].split(',')[1], 'base64'))
      return [via, w, h]
    })
    delete data.list
    const elapsed = Math.round(data.now - readyAt)
    const peak = Math.round(
      Math.max(0, ...data.ticks.slice(1).map((t, i) => (data.ticks[i] > readyAt ? t - data.ticks[i] : 0))),
    )
    const devices = data.events.filter((e) => e[1] === 'gpu').map((e) => e[2])
    console.log({ tiles, elapsed, peak, devices })
    writeFileSync(out + '/timing.json', JSON.stringify(data))
    writeFileSync(out + '/strip.json', JSON.stringify({ tiles, elapsed, peak, devices }))
    await shot('finished')
    if (!inline) {
      assert.equal(tiles.filter((t) => t[0] === 'worker').length, 2)
      assert.equal(devices.filter((t) => t.startsWith('offscreen')).length, 0)
    }
    await click('返回画布')
    await ph.waitFor({ state: 'detached' })
    await page.waitForFunction(
      () => document.querySelectorAll('.sr-scene-contact .v8-frame img').length >= 3,
      null,
      { timeout: 50000 },
    )
    await shot('card')
    assert.deepEqual(writes, [])
  },
  async (page) => {
    await instrument(page)
    if (inline)
      await page.addInitScript(() => {
        const NativeWorker = window.Worker
        window.Worker = class extends NativeWorker {
          constructor(url, options) {
            if (String(url).includes('/strip.worker')) throw new Error('分镜条回退验证')
            super(url, options)
          }
        }
      })
  },
)
