// Read-only acceptance against the sample returned by shoot37-sample.mjs.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
const url = process.argv[2]
if (
  process.env.EXPO_DEMO !== 'v37' ||
  !url?.startsWith(demoURL('v37') + '#/creative/canvases/') ||
  !url.includes('?rehearse=')
)
  throw Error('请传入 V37 试灯样例链接')
await testStudio(
  '展馆双闪与三种画幅',
  async ({ page, ph, btn, click, ready, read, writes, shot, until, errors }) => {
    page.on('console', (msg) => {
      if (/gpuvalidationerror|un(?:captured|handled) webgpu|invalid shader|shader error/i.test(msg.text()))
        errors.push(msg.text().slice(0, 150))
    })
    await page.route('**/commands', (r) => {
      writes.push(r.request().url())
      return r.abort()
    })
    await page.goto(url)
    await ready()
    const docID = url.split('?rehearse=')[1]
    const before = await read(docID)
    const m = before.scene.timeline.markers
    assert.equal(m.length, 3)
    assert.equal(before.scene.objects.filter((o) => o.light).length, 2)
    const expected = await page.evaluate(async (id) => {
      const doc = await (await import('/src/creative-scene/api.ts')).readScene(id)
      const { onLocation, plate } = await import('/scripts/shoot37-set.mjs')
      const { loadBody, female } = await import('/src/shootpose/body.ts')
      const { evaluateAt } = await import('/src/creative-scene/timeline/evaluate.ts')
      const rig = await loadBody(female)
      const actual = await onLocation('realtime_gi')
      return doc.scene.timeline.markers.map((mark, i) => {
        const scene = evaluateAt(doc.scene, mark.frame)
        const [key, , reference] = actual[i]
        const cam = scene.objects.find((o) => o.id === mark.camera_object_id)
        const [, , estimate] = plate(scene, cam, rig, key, mark.name)
        return { estimate, reference }
      })
    }, docID)
    await click('测光表')
    const reading = ph.getByLabel('综合测光')
    const lamps = ph.locator('.ex-lamp')
    // No manual shot changes should be necessary to see the other two.
    const idle = Date.now()
    await page.waitForFunction(
      () => document.querySelectorAll('dialog.ph .ph-proof canvas[data-ready=true]').length === 3,
      null,
      { timeout: 75000 },
    )
    console.log('三镜缩略图待机补全', Date.now() - idle, 'ms')
    for (const [i, marker] of m.entries()) {
      const { estimate: a, reference: r } = expected[i]
      assert.ok(Math.abs(a.aperture - r.aperture) < 0.002)
      assert.equal(a.camera.aspect, r.camera.aspect)
      assert.deepEqual(
        a.lamps.map((l) => l.power),
        r.lamps.map((l) => l.power),
      )
      const b = btn('查看 ' + marker.name)
      if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click()
      await until(async () => (await b.getAttribute('aria-pressed')) === 'true', '切换分镜')
      await ready()
      if (!(await reading.count())) await click('测光表')
      await until(
        async () => (await reading.innerText()).includes('f/' + a.aperture.toFixed(1)),
        '相同测光表',
      )
      assert.equal(await lamps.count(), 2)
      await lamps.first().click()
      assert.equal(await ph.getByLabel('当前闪光功率').innerText(), a.lamps[0].power)
      await ready()
      const display = await reading.innerText()
      console.log(
        marker.name,
        display.split('\n').join(' '),
        a.lamps.map((l) => l.power),
      )
      await shot('studio-' + a.id)
      const pending = page.waitForEvent('download')
      await click('导出本镜灯位单')
      const file = await pending
      const text = readFileSync(await file.path(), 'utf8')
      assert.ok(text.includes(marker.name) && text.includes('AD400Pro') && text.includes('AD200'))
      assert.ok(text.includes('合计 f/' + a.aperture.toFixed(1)))
      assert.doesNotMatch(text, /sobj_|cwdoc_|<script|NaN|undefined/)
      if (process.env.QA_SHOTS) await file.saveAs(process.env.QA_SHOTS + '/' + a.id + '.html')
      if (i === 0) {
        const rail = ph.getByRole('slider', { name: '闪光档位', exact: true })
        const at = await rail.boundingBox()
        await page.mouse.move(at.x + at.width * 0.2, at.y + at.height / 2)
        await page.mouse.down()
        await page.mouse.move(at.x + at.width * 0.86, at.y + at.height / 2, { steps: 18 })
        await page.mouse.up()
        await ready()
        assert.notEqual(await reading.innerText(), display)
        await page.keyboard.press('Control+z')
        await until(async () => (await reading.innerText()) === display, '一次手调撤销')
        await ready()
      }
    }
    for (const [width, height] of [
      [1280, 750],
      [1080, 760],
      [850, 750],
    ]) {
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(300)
      const info = await ph.evaluate((root) =>
        Array.from(
          root.querySelectorAll(
            '.ph-plan>header,.ex-meter,.ex-line,.ex-read,.ph-monitor>.ph-line,.ph-cam-strip',
          ),
          (el) => ({ item: el.className, w: el.clientWidth, overflow: el.scrollWidth - el.clientWidth }),
        ),
      )
      console.log('横向溢出', width, JSON.stringify(info))
      assert.ok(await ph.locator('.ex-download svg').isVisible())
      await shot('meter-' + width)
      assert.ok(
        info.every((item) => item.overflow < 2),
        JSON.stringify(info),
      )
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(260)
    await shot('mobile-preview')
    const tiny = ph.locator('.ph-monitor>.ph-line').first()
    const fit = await tiny.evaluate((n) => n.scrollWidth - n.clientWidth)
    assert.ok(fit < 2, '窄屏取景溢出 ' + fit)
    const map = ph.locator('.ph-mini-toggle')
    if (await map.isVisible()) {
      await map.click()
      await page.waitForTimeout(200)
      assert.ok(await ph.locator('.ex-download svg').isVisible())
      await shot('mobile-meter')
      const overflow = await ph
        .locator('.ph-plan>header,.ex-meter,.ex-line,.ex-read')
        .evaluateAll((nodes) => nodes.map((n) => n.scrollWidth - n.clientWidth))
      console.log('窄屏测光', overflow)
      assert.ok(overflow.every((n) => n < 2))
    }
    await page.setViewportSize({ width: 1440, height: 920 })
    await page.reload()
    await ready()
    assert.equal((await read(docID)).revision, before.revision)
    assert.deepEqual(writes, [])
  },
)
