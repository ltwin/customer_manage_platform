// One device, one browser, no generated pictures. V37 runs just the wrist control.
import { studio, write, range } from './shoot38-studio.mjs'
import assert from 'node:assert/strict'
await studio('P8-motion', async ({ page, open, ready, snap, keys, click, btn, shot, baseline }) => {
  await open()
  const machine = await page.evaluate(async () => {
    const dep = performance
      .getEntriesByType('resource')
      .find((t) => t.name.includes('/creative-scene/render/sceneRenderer.ts'))
    const { SceneRenderer } = await import(dep.name)
    const m = (window.track38 = { running: false })
    const tick = () => {
      if (m.running) m.frames.push(performance.now())
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    const info = console.info
    console.info = function (...args) {
      if (m.running && String(args[0]).includes('scene renderer')) m.devices++
      return info.apply(this, args)
    }
    const r = SceneRenderer.prototype,
      render = r.render
    r.render = function (...args) {
      const result = render.apply(this, args)
      if (result && m.running) {
        if (args[1].quality === 'final') m.offline++
        else if (this.gpu.renderer.domElement.dataset.live) m.camera.push(performance.now())
        else if (this.gpu.renderer.domElement.closest('.ph-stageview')) m.stage++
        else m.covered++
      }
      return result
    }
    const cc = CanvasRenderingContext2D.prototype,
      draw = cc.drawImage
    cc.drawImage = function (...a) {
      if (m.running) {
        if (this.canvas.closest('.pv-depth')) m.side++
        else if (this.canvas.closest('.ph-stageview')) m.stage++
      }
      return draw.apply(this, a)
    }
    const c = HTMLCanvasElement.prototype,
      encode = c.toDataURL
    c.toDataURL = function (...a) {
      if (m.running && a[0] === 'image/jpeg') m.jpeg++
      return encode.apply(this, a)
    }
    return {
      browser: navigator.userAgent,
      px: devicePixelRatio,
      gpu: window.probe38.device.current?.gpu?.kind,
    }
  })
  const controls = [
    ['腕部', '拖动右手'],
    ...(baseline
      ? []
      : [
          ['侧窗开启拖腕', '拖动右手'],
          ['侧窗调纵深', '侧视调整右手'],
          ['转动剑刃', '转动刃面'],
        ]),
  ]
  const results = []
  for (const [name, label] of controls) {
    if (name === '侧窗开启拖腕') await click('侧视')
    if (name === '转动剑刃') {
      await click('关闭侧视')
      await click('道具')
    }
    await ready()
    const st = await snap()
    const b = await btn(label).boundingBox()
    assert.ok(b, name)
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2
    await page.mouse.move(x, y)
    await page.waitForTimeout(350)
    await page.evaluate(() =>
      Object.assign(track38, {
        running: true,
        frames: [],
        camera: [],
        offline: 0,
        covered: 0,
        devices: 0,
        jpeg: 0,
        stage: 0,
        side: 0,
        start: performance.now(),
      }),
    )
    await page.mouse.down()
    for (let i = 0; i < 44; i++) {
      await page.mouse.move(x + Math.round(11 * Math.sin(i / 8)), y + Math.round(8 * Math.sin(i / 10)))
      if ([7, 20, 33].includes(i)) await page.waitForTimeout(255)
    }
    await page.mouse.up()
    await page.evaluate(() => (track38.end = performance.now()))
    await ready()
    const metrics = await page.evaluate(() => {
      const { start, end, frames, camera, covered, offline, devices, jpeg, stage, side } = track38
      const intervals = frames
        .slice(1)
        .map((t, i) => t - frames[i])
        .filter((_, i) => frames[i] < end)
        .sort((a, b) => a - b)
      const quality = document.querySelector('.ph-monitor canvas')?.dataset.quality
      return {
        drag: Math.round(end - start),
        frames: intervals.length,
        p95: Math.round(intervals[Math.floor(0.95 * intervals.length)]),
        max: Math.round(intervals.at(-1)),
        interactive: camera.filter((t) => t < end).length,
        stage,
        side,
        covered,
        offline,
        jpeg,
        devices,
        quality,
        settle: Math.round(performance.now() - end),
      }
    })
    results.push({ name, ...metrics })
    write('motion', { machine, results })
    console.log(name, JSON.stringify(metrics))
    assert.ok(metrics.interactive > 2)
    assert.equal(metrics.covered + metrics.jpeg + metrics.offline + metrics.devices, 0)
    assert.equal(metrics.quality, 'still')
    if (name.includes('侧窗')) assert.ok(metrics.side > 0)
    else assert.equal(metrics.side, 0)
    const after = await snap(name)
    const sword = st.holds[0].id
    const matrix = (g) => g.objects.find((o) => o.id === sword).world
    assert.ok(range(matrix(st), matrix(after)) > 0.0001)
    assert.equal(after.past, st.past + 1)
    const idle = () => page.evaluate(() => [track38.side, track38.camera.length, track38.stage])
    await page.waitForTimeout(240)
    const count = await idle()
    await page.waitForTimeout(380)
    assert.deepEqual(await idle(), count, '闲置后重复绘制')
    await page.evaluate(() => (track38.running = false))
    await shot(name)
    await keys('Control+z')
    await ready()
    assert.ok(range(matrix(st), matrix(await snap())) < 0.0001)
  }
})
