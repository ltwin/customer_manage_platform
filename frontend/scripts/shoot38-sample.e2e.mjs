// Open a seeded demonstration through its public link without instrumentation
// or document edits. Pass the sample link printed by shoot38-sample.mjs.
import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
const link = process.argv[2]
assert.ok(['v38', 'v39', 'v40'].includes(process.env.EXPO_DEMO))
assert.ok(link?.startsWith(demoURL(process.env.EXPO_DEMO) + '#/creative/canvases/cccv_') && link.includes('?rehearse=cwdoc_'))
await testStudio('直达三镜', async ({ page, ph, btn, ready, click, read, shot, writes }) => {
  const id = link.split('?rehearse=')[1]
  await page.goto(link)
  await ready()
  const source = await read(id)
  const markers = source.scene.timeline.markers
  assert.equal(markers.length, 3)
  assert.equal(new Set(markers.map((m) => m.camera_object_id)).size, 3)
  const items = ph.locator('.ph-strip button[aria-label^="查看"]')
  await items.first().waitFor()
  assert.equal(await items.count(), 3)
  if (process.env.EXPO_DEMO === 'v40') {
    assert.equal(await btn('站位').getAttribute('aria-pressed'), 'true')
    assert.equal(await btn('拖动右手').count(), 0)
    await click('摆姿')
    await click('聚焦人物')
  }
  assert.equal(await btn('摆姿').getAttribute('aria-pressed'), 'true')
  const began = Date.now()
  const proof = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.ph-strip .ph-proof canvas')].map((c) => ({
        saved: c.dataset.ready,
        preview: c.dataset.composition,
        width: c.width,
        height: c.height,
      })),
    )
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.ph-strip .ph-proof canvas')].every(
      (c) => c.dataset.ready === 'true' || c.dataset.composition === 'clay',
    ),
  )
  const early = await proof()
  console.log('三镜构图就绪', Date.now() - began, early)
  assert.ok(
    early.length === 3 &&
      early[0].height > early[0].width &&
      early[1].width > early[1].height &&
      early[2].height > early[2].width,
  )
  await shot('open')
  const centre = await btn('拖动右手').boundingBox()
  await page.mouse.move(centre.x + centre.width / 2, centre.y + centre.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(1800)
  assert.deepEqual(await proof(), early, '按下期间不应启动离屏细化')
  await page.mouse.up()
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.ph-strip .ph-proof canvas')].every(
        (c) => c.dataset.ready === 'true' && !c.dataset.composition,
      ),
    null,
    { timeout: 40000 },
  )
  await shot('settled')
  console.log('三镜真实布光就绪', Date.now() - began)

  for (const i of [0, 1, 2, 0]) {
    const el = items.nth(i)
    await el.click()
    await page.waitForFunction(
      (i) =>
        document.querySelectorAll('.ph-strip button[aria-label^="查看"]')[i]?.getAttribute('aria-pressed') ===
        'true',
      i,
    )
    await ready()
    await page.waitForTimeout(450)
    await shot('frame-' + i)
    const monitor = ph.locator('.ph-monitor canvas[data-live]').first()
    assert.equal(await monitor.getAttribute('data-quality'), 'still')
    if (process.env.QA_SHOTS)
      await monitor.screenshot({ path: process.env.QA_SHOTS + '/camera-' + i + '.png' })
    console.log(
      i,
      markers[i].name,
      await ph.getByLabel('取景焦距', { exact: true }).inputValue(),
      await ph.locator('.gr-alert').count(),
    )
  }
  const elbow = btn('拖动右肘')
  await elbow.click()
  assert.equal(await elbow.getAttribute('aria-pressed'), 'true')
  await click('侧视')
  await btn('侧视调整右手').waitFor()
  await shot('elbow')
  await click('关闭侧视')
  await click('道具')
  await btn('拖动道具末端').waitFor()
  await shot('gear')
  await click('通用模式')
  await ph.waitFor({ state: 'detached' })
  await page.locator('.cc-scene-viewport canvas').first().waitFor()
  await page.waitForTimeout(1400)
  await shot('general')
  await page.locator('.cc-scene-editor').getByRole('button', { name: '摄影师模式', exact: true }).click()
  await ready()
  assert.equal((await read(id)).revision, source.revision)
  assert.deepEqual(writes, [])
})
