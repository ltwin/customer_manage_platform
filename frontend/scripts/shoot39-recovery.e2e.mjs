// Actual isolated browser and viewport loss hook. The hook drives Three's device-lost path.
// No project save for the working pose.
import { studio, write, range } from './shoot38-studio.mjs'
import assert from 'node:assert/strict'
assert.equal(process.env.EXPO_DEMO, 'v39')
await studio(
  'V39-设备恢复',
  async ({ page, ph, open, ready, shot, drag, keys, snap, click, enter, writes }) => {
    const timings = []
    const remember = async (label) => {
      const d = await page.evaluate(() => ({
        stage: document.querySelector('.ph-stageview canvas')?.width,
        film: document.querySelector('.ph-monitor canvas[data-live]')?.width,
        gpu: [...hooks39.live].map((x) => [x.role, x.programs]),
        status: document
          .querySelector('.ph-monitor')
          ?.innerText?.split('\n')
          .filter((x) => x.includes('GI')),
        time: performance.now(),
      }))
      console.log(label, d)
      timings.push({ label, ...d })
      write('gpu', timings)
      assert.equal(d.gpu.filter((v) => v[0] === 'viewport').length, 1)
      assert.ok(d.stage > 300 && d.film > 100 && d.status.some((x) => x.includes('实时 GI')))
      await shot(label)
    }
    const ids = await open(false)
    const base = await snap('原始')
    const initialWrites = writes.length
    await drag(base.xy.rightHand, [-30, -41])
    await ready()
    const changed = await snap('抬腕')
    assert.ok(range(base.points.rightHand, changed.points.rightHand) > 0.01)
    await page.evaluate(async () => {
      const url = performance
        .getEntriesByType('resource')
        .find((e) => e.name.includes('/creative-scene/render/gpu.ts')).name
      window.hooks39 = (await import(url)).gpuTestHooks
      window.main39 = document.querySelector('.ph-stageview canvas')
      window.film39 = document.querySelector('.ph-monitor canvas[data-live]')
    })
    await remember('before')
    const n = await page.evaluate(() => hooks39.loseDevice('viewport'))
    assert.equal(n, 1)
    await page.waitForFunction(
      () => {
        const a = document.querySelector('.ph-stageview canvas')
        const b = document.querySelector('.ph-monitor canvas[data-live]')
        return a && a !== main39 && b && b !== film39
      },
      null,
      { timeout: 20000 },
    )
    await ready()
    await page.waitForFunction(() => [...hooks39.live].filter((x) => x.role === 'viewport').length === 1)
    const restored = await snap('恢复')
    await remember('rebuilt')
    assert.ok(range(changed.points.rightHand, restored.points.rightHand) < 0.0001)
    assert.ok(range(changed.cam, restored.cam) < 0.0001)
    assert.equal(changed.past, restored.past)
    assert.ok(range(changed.xy.rightHand, restored.xy.rightHand) <= 2)
    await click('通用模式')
    await ph.waitFor({ state: 'detached' })
    await enter()
    await ready()
    await remember('back')
    assert.ok(range(changed.points.rightHand, (await snap()).points.rightHand) < 0.0001)
    await keys('Control+z')
    await ready()
    assert.ok(range(base.points.rightHand, (await snap()).points.rightHand) < 0.0001)
    assert.equal(writes.length, initialWrites)
    await click('返回画布')
    await ph.waitFor({ state: 'detached' })
    await page.waitForFunction(() => ![...hooks39.live].some((x) => x.role === 'viewport'), null, {
      timeout: 20000,
    })
    console.log('返回画布释放主设备', ids.doc)
  },
)
