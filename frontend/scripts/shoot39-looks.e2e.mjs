import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'

const link = process.argv[2]
assert.equal(process.env.EXPO_DEMO, 'v39')
assert.ok(link?.startsWith(demoURL('v39') + '#/creative/canvases/cccv_') && link.includes('?rehearse=cwdoc_'))
await testStudio('同一视口显示与监看隔离', async ({ page, ph, click, shot, enter, ready, writes }) => {
  await page.goto(link)
  await ready()
  await page.waitForFunction(
    () => [...document.querySelectorAll('.ph-strip .ph-proof canvas')].every((c) => c.dataset.ready === 'true'),
    null,
    { timeout: 60000 },
  )
  await page.evaluate(async () => {
    const url = performance
      .getEntriesByType('resource')
      .find((t) => t.name.includes('/creative-scene/render/sceneRenderer.ts')).name
    const { SceneRenderer } = await import(url)
    const p = SceneRenderer.prototype,
      r = p.render
    window.pictures = []
    window.firstSurface = document.querySelector('.ph-stageview canvas')
    p.render = function (c, f) {
      const ok = r.call(this, c, f)
      if (ok && this.gpu.renderer.domElement === window.firstSurface && !this.monitorView)
        pictures.push([
          f.engine,
          f.wireframe,
          !!this.probeStats?.drawn,
          f.shutterS,
          performance.now(),
          c.isOrthographicCamera,
        ])
      return ok
    }
  })
  const frames = []
  const monitor = ph.locator('.ph-monitor canvas[data-live]').first()
  const read = async (el, file) => {
    const buffer = await el.screenshot()
    if (process.env.QA_SHOTS) writeFileSync(process.env.QA_SHOTS + '/' + file + '.png', buffer)
    return page.evaluate(async (value) => {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + value)).blob())
      const a = document.createElement('canvas')
      a.width = a.height = 96
      const g = a.getContext('2d')
      g.drawImage(img, 0, 0, 96, 96)
      img.close()
      return Array.from(g.getImageData(0, 0, 96, 96).data).filter((_, i) => i % 4 !== 3)
    }, buffer.toString('base64'))
  }
  const diff = (a, b) => a.reduce((v, x, i) => v + Math.abs(x - b[i]), 0) / a.length
  const base = await read(monitor, 'initial')
  const show = async (label) => {
    await ph.getByRole('combobox', {name:'显示模式'}).click()
    const item = page.getByRole('option', { name: new RegExp('^' + label) })
    await item.click()
    await page.waitForFunction(
      (label) => document.querySelector('dialog.ph .ph-look button')?.textContent.includes(label),
      label,
    )
  }
  for (const [label, engine] of [
    ['工作台', 'workbench'],
    ['实时 GI', 'realtime_gi'],
    ['材质预览', 'workbench'],
    ['线框', 'workbench'],
    ['白模', 'workbench'],
  ]) {
    await page.evaluate(() => (window.pictures = []))
    await show(label)
    await page.waitForFunction(
      ([label, expected]) =>
        pictures.some(
          ([engine, wire, probes]) =>
            engine === expected && (label === '线框' ? wire : !wire) && (engine !== 'realtime_gi' || probes),
        ),
      [label, engine],
      { timeout: 35000 },
    )
    await page.waitForTimeout(450)
    await ready()
    await shot('photo-' + label)
    const frame = await read(ph.locator('.ph-stageview canvas').first(), 'main-' + label)
    const data = await read(monitor, 'camera-' + label)
    const error = diff(base, data)
    console.log('显示', label, await page.evaluate(() => pictures.at(-1)), '监看差', error)
    assert.ok(error <= 4, '辅助渲染污染监看')
    assert.ok(frame.some((x) => x > 25))
    frames.push(frame)
    await click('通用模式')
    await ph.waitFor({ state: 'detached' })
    const current = page.locator('.cc-scene-editor .cc-scene-shading button[aria-pressed=true]')
    await current.waitFor()
    assert.equal((await current.innerText()).trim(), label)
    await page.waitForTimeout(450)
    await shot('native-' + label)
    await enter()
    await ready()
    assert.ok(await page.evaluate(() => firstSurface === document.querySelector('.ph-stageview canvas')))
    assert.ok((await ph.getByRole('combobox', {name:'显示模式'}).innerText()).includes(label))
  }
  for (let i = 1; i < frames.length; i++) {
    const gap = diff(frames[i - 1], frames[i])
    console.log('相邻显示差', gap)
    assert.ok(gap > 0.1)
  }
  await show('实时 GI')
  await click('切换投影')
  await ph.getByText('正交视图按工作台显示', { exact: true }).waitFor()
  await click('切换投影')
  await page.waitForFunction(() => pictures.at(-1)?.[0] === 'realtime_gi' && !pictures.at(-1)[5], null, {
    timeout: 30000,
  })
  await show('白模')
  for (const width of [1440, 1080, 850, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 920 })
    await page.waitForTimeout(300)
    await ph.getByRole('combobox', {name:'显示模式'}).click()
    const pop = page.getByRole('listbox', {name: '显示模式'})
    const r = await pop.boundingBox()
    assert.ok(r && r.x >= 0 && r.x + r.width <= width + 1)
    await shot('menu-' + width)
    await page.keyboard.press('Escape')
  }
  assert.deepEqual(writes, [])
})
