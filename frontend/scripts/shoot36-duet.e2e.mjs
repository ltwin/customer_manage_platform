import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import assert from 'node:assert/strict'

const url = process.argv[2]
if (
  process.env.EXPO_DEMO !== 'v36' ||
  !url?.startsWith(demoURL('v36') + '#/creative/canvases/') ||
  !url.includes('?rehearse=')
)
  throw Error('请传入 V36 双色轮廓光链接')
await testStudio(
  '双色轮廓与缩略图让出交互',
  async ({ page, ph, shot, ready, read, errors, click, until }) => {
    await page.route('**/commands', (r) => {
      errors.push('禁止修改试拍场景')
      return r.abort()
    })
    await page.goto(url)
    await ready()
    const id = url.split('?rehearse=')[1]
    const doc = await read(id)
    assert.equal(doc.scene.objects.filter((o) => o.light).length, 2)
    assert.equal(doc.scene.timeline.markers.length, 8)
    const strips = ph.locator('.ph-proof canvas[data-ready=true]')
    // Interrupt an active batch on a real pointer gesture. The contact sheet
    // should stop making captures without disabling the live camera.
    await page.evaluate(async () => {
      const entry = performance
        .getEntriesByType('resource')
        .find((t) => t.name.includes('/creative-scene/render/sceneRenderer.ts'))
      const { SceneRenderer } = await import(entry.name)
      const original = SceneRenderer.prototype.render
      const counts = (window.proofDraws = { camera: 0, background: 0 })
      SceneRenderer.prototype.render = function (...args) {
        const result = original.apply(this, args)
        if (result && args[1]?.quality === 'final') counts.background++
        if (result && this.gpu.renderer.domElement.dataset.live) counts.camera++
        return result
      }
    })
    await page.waitForFunction(() => window.proofDraws.background > 0, null, { timeout: 50000 })
    const handle = ph.locator('[aria-label="顶视图选择 灯 1"] circle').first()
    const prior = await handle.locator('..').getAttribute('transform')
    const box = await handle.boundingBox()
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 6, y + 4, { steps: 4 })
    await page.waitForTimeout(200)
    const before = await page.evaluate(() => ({ ...window.proofDraws }))
    const done = await strips.count()
    for (let i = 0; i < 26; i++) {
      await page.mouse.move(x + 6 + i, y + 4 + Math.floor(i / 2))
      if (i === 15) await page.waitForTimeout(1600)
    }
    const after = await page.evaluate(() => ({ ...window.proofDraws }))
    console.log('操作前后', before, after, '已有缩略图', done)
    assert.equal(after.background, before.background)
    assert.ok(after.camera > before.camera)
    assert.equal(await strips.count(), done)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await ready()
    await until(async () => (await handle.locator('..').getAttribute('transform')) === prior)
    await page.waitForFunction(
      () => document.querySelectorAll('.ph-proof canvas[data-ready=true]').length === 8,
      null,
      { timeout: 80000 },
    )
    const edge = await strips.evaluateAll((nodes) =>
      nodes.map((c) =>
        Array.from(
          c.getContext('2d').getImageData(Math.floor(0.704 * c.width), Math.floor(0.274 * c.height), 1, 1)
            .data,
        ).slice(0, 3),
      ),
    )
    console.log('各镜太阳穴 RGB', edge)
    for (const i of [2, 4, 6]) {
      assert.ok(edge[i][0] > edge[i][2] + 25)
      assert.ok(edge[i + 1][2] > edge[i + 1][0] + 25)
    }
    for (const n of [6, 7]) {
      const row = ph.locator('.ph-strip>button').nth(n)
      await row.click()
      await until(async () => (await row.getAttribute('aria-pressed')) === 'true')
      await ready()
      await handle.click()
      assert.equal(
        await ph
          .getByRole('button', { name: n === 6 ? '青色片' : '琥珀色片', exact: true })
          .getAttribute('aria-pressed'),
        'true',
      )
      await shot(n === 6 ? 'cool' : 'warm')
    }
    await click('对比')
    const compare = ph.locator('.ph-compare')
    await compare.getByRole('combobox', { name: '对比来源' }).selectOption(doc.scene.timeline.markers[6].id)
    await compare.locator('img').nth(1).waitFor({ timeout: 60000 })
    const frames = compare.locator('.v8-frame img')
    const sizes = () =>
      frames.evaluateAll((imgs) => imgs.map((i) => [i.width, i.height, i.naturalWidth, i.naturalHeight]))
    const [a, b] = await sizes()
    assert.deepEqual(a, b)
    await shot('duet')
    await click('滑动')
    const slider = compare.getByRole('slider', { name: '布光对比分界线' })
    await slider.press('ArrowRight')
    assert.equal(await slider.inputValue(), '51')
    const boxes = await frames.evaluateAll((imgs) =>
      imgs.map((i) => {
        const { x, y, width, height } = i.getBoundingClientRect()
        return [x, y, width, height]
      }),
    )
    assert.deepEqual(boxes[0], boxes[1])
    await shot('duet-split')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(350)
    assert.ok(await compare.evaluate((c) => c.scrollWidth <= c.clientWidth + 1))
    await shot('duet-small')
    await page.setViewportSize({ width: 1440, height: 920 })
    await click('并排')
    await click('关闭对比')
    assert.equal((await read(id)).revision, doc.revision)
  },
)
