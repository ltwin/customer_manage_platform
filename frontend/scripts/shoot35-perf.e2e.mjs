import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
if (!['v35', 'v36', 'v37', 'v38', 'v39'].includes(process.env.EXPO_DEMO) && process.env.QA_PHASE !== '0')
  throw Error('请使用 EXPO_DEMO=v35、v36、v37、v38 或 v39')
const phase = Number(process.env.QA_PHASE ?? 6)
await testStudio('GI 拖灯', async ({ page, fresh, ph, ready, click, enter, shot }) => {
  await page.addInitScript(() => {
    performance.setResourceTimingBufferSize(12000)
    const data = (window.metrics = { ticks: [], renders: [], long: [], devices: [], jpeg: 0 })
    const tick = () => {
      data.ticks.push(performance.now())
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    new PerformanceObserver((l) =>
      l.getEntries().forEach((x) => data.long.push([x.startTime, x.duration])),
    ).observe({ entryTypes: ['longtask'] })
    if (PerformanceObserver.supportedEntryTypes.includes('long-animation-frame'))
      new PerformanceObserver((l) =>
        l.getEntries().forEach((x) => {
          if (x.duration > 80)
            console.debug(
              'frame',
              Math.round(x.duration),
              JSON.stringify(
                x.scripts
                  .map((s) => [
                    s.invoker,
                    s.sourceURL?.split('/').at(-1),
                    s.sourceFunctionName,
                    s.sourceCharPosition,
                    Math.round(s.duration),
                  ])
                  .sort((a, b) => b[4] - a[4])
                  .slice(0, 4),
              ),
            )
        }),
      ).observe({ entryTypes: ['long-animation-frame'] })
    const info = console.info
    console.info = function (...a) {
      if (String(a[0]).includes('scene renderer')) data.devices.push(a[0])
      return info.apply(this, a)
    }
    const c = HTMLCanvasElement.prototype,
      encode = c.toDataURL
    c.toDataURL = function (...a) {
      if (a[0] === 'image/jpeg') data.jpeg++
      return encode.apply(this, a)
    }
  })
  await page.reload()
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  await fresh('V35 拖灯基线', true)
  await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
  await ready()
  console.log(
    await page.evaluate(async () => {
      const dep = performance
        .getEntriesByType('resource')
        .find((t) => t.name.includes('/creative-scene/render/sceneRenderer.ts'))
      const { SceneRenderer } = await import(dep.name)
      const render = SceneRenderer.prototype.render
      SceneRenderer.prototype.render = function (...args) {
        const t = performance.now()
        const r = render.apply(this, args)
        if (performance.now() - t > 50)
          metrics.heavy?.push([
            Math.round(t - metrics.start),
            Math.round(performance.now() - t),
            args[1].pixelRatio,
          ])
        if (this.gpu.renderer.domElement.dataset.live) window.liveGPU35 = this.gpu
        if (r)
          window.metrics.renders.push([
            performance.now(),
            args[1].quality === 'final'
              ? 'offline'
              : this.gpu.renderer.domElement.dataset.live
                ? 'camera'
                : this.gpu.renderer.domElement.closest('.ph-stageview')
                  ? 'stage'
                  : 'general',
            args[1].width,
          ])
        return r
      }
      return metrics.devices
    }),
  )
  await page.waitForTimeout(350)
  const lamp = ph.locator('[aria-label="顶视图选择 灯 1"] circle').first()
  const { x, y, width, height } = await lamp.boundingBox()
  const X = x + width / 2,
    Y = y + height / 2
  await page.mouse.move(X, Y)
  page.on('console', (msg) => {
    if (msg.text().startsWith('frame ')) console.log(msg.text())
  })
  const before = await lamp.locator('..').getAttribute('transform')
  await page.evaluate(() => {
    Object.assign(metrics, {
      ticks: [],
      renders: [],
      devices: [],
      long: [],
      heavy: [],
      jpeg: 0,
      start: performance.now(),
    })
  })
  await page.mouse.down()
  for (let i = 0; i < 44; i++) {
    await page.mouse.move(X + 2 + Math.round(14 * Math.sin(i / 8)), Y + Math.round(12 * Math.sin(i / 10)))
    if ([7, 20, 33].includes(i)) await page.waitForTimeout(255)
  }
  await page.mouse.up()
  await page.evaluate(() => {
    metrics.end = performance.now()
  })
  await ready()
  const stats = await page.evaluate(() => {
    const { start, end, ticks, renders, long, devices, jpeg } = metrics
    const deltas = ticks
      .slice(1)
      .map((x, i) => x - ticks[i])
      .filter((_, i) => ticks[i] < end)
      .sort((a, b) => a - b)
    const count = (k) => renders.filter((r) => r[1] === k)
    return {
      heavy: metrics.heavy,
      drag: Math.round(end - start),
      p95: Math.round(deltas[Math.floor(0.95 * deltas.length)]),
      max: Math.round(deltas.at(-1)),
      long: long.filter((r) => r[0] >= start && r[0] < end).length,
      devices,
      jpeg,
      background: count('general').length,
      interactive: count('camera').filter((r) => r[0] < end).length,
      offline: count('offline').length,
      settle: Math.round(performance.now() - end),
    }
  })
  console.log(JSON.stringify(stats))
  if (phase >= 1) assert.equal(stats.background, 0)
  if (phase >= 3) {
    assert.equal(stats.jpeg, 0)
    assert.equal(stats.offline, 0)
    assert.equal(stats.devices.length, 0)
    assert.ok(stats.interactive > 2)
  }
  if (phase >= 4) {
    await page.waitForTimeout(400)
    const n = await page.evaluate(() => metrics.renders.length)
    await page.waitForTimeout(420)
    assert.equal(await page.evaluate(() => metrics.renders.length), n)
  }
  await shot('monitor')
  if (phase >= 2) {
    await page.keyboard.press('Control+z')
    await page.waitForFunction(
      (t) => document.querySelector('[aria-label="顶视图选择 灯 1"]').getAttribute('transform') === t,
      before,
    )
  }
  if (phase >= 4) {
    await ready()
    assert.deepEqual(await page.evaluate(() => metrics.devices), [], '撤销重建了监看设备')
    await click('切换取景面板')
    await page.waitForTimeout(220)
    // V39 keeps rendering the visible main viewport while the monitor is hidden.
    const monitorCount = () => page.evaluate(() => metrics.renders.filter((r) => r[1] === 'camera').length)
    const count = await monitorCount()
    await ph
      .getByLabel(['v37', 'v38', 'v39'].includes(process.env.EXPO_DEMO) ? '闪光档位' : '强度', { exact: true })
      .press('ArrowRight')
    await page.waitForTimeout(330)
    assert.equal(await monitorCount(), count, '取景隐藏后应停画')
    await click('切换取景面板')
    await ready()
    const mode = ph.getByLabel('监看性能', { exact: true })
    await mode.click()
    await page.getByRole('option', { name: '流畅优先' }).click()
    await ready()
    // Exercise back-pressure deterministically without changing production thresholds.
    await page.evaluate(async () => {
      const gpu = window.liveGPU35
      const wait = gpu.settle.bind(gpu)
      gpu.settle = async () => {
        await wait()
        await new Promise((r) => setTimeout(r, 45))
      }
    })
    await ph
      .getByLabel(['v37', 'v38', 'v39'].includes(process.env.EXPO_DEMO) ? '闪光档位' : '强度', { exact: true })
      .press('ArrowRight')
    await ready()
    const pos = await lamp.boundingBox()
    await page.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2)
    await page.mouse.down()
    await page.mouse.move(pos.x + 40, pos.y + 35, { steps: 9 })
    await ph.locator('canvas[data-quality=direct]').waitFor()
    await page.mouse.up()
    await ready()
    await ph.locator('canvas[data-quality=still]').waitFor()
    console.log('撤销沿用设备、隐藏停画、慢设备降级及恢复通过')
  }
  await click('通用模式')
  await page.waitForFunction(() => metrics.renders.some((r) => r[1] === 'general'))
  await enter()
  await ready()
})
