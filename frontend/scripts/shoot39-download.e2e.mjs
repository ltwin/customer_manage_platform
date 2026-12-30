// Read-only downloads from the standard V39/V40 convention sample.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'

const url = process.argv[2]
const folder = process.env.QA_SHOTS
const version = process.env.EXPO_DEMO
assert.ok(['v39', 'v40'].includes(version))
assert.ok(url?.startsWith(demoURL(version) + '#/creative/canvases/cccv_') && url.includes('?rehearse=cwdoc_'))

await testStudio('三镜灯位单与视口 PNG', async ({ page, ph, click, ready, read, writes, until, enter }) => {
  const id = url.split('?rehearse=')[1]
  await page.goto(url)
  await ready()
  const saved = await read(id)
  const markers = saved.scene.timeline.markers
  assert.equal(markers.length, 3)
  const cards = ph.locator('.ph-strip button[aria-label^="查看"]')
  const meter = ph.getByLabel('综合测光')
  for (const [i, marker] of markers.entries()) {
    const item = cards.nth(i)
    if ((await item.getAttribute('aria-pressed')) !== 'true') await item.click()
    await until(async () => (await item.getAttribute('aria-pressed')) === 'true', '当前镜头未就绪')
    await ready()
    if (!(await meter.count())) await click('测光表')
    await meter.waitFor()
    const f = (await meter.innerText()).match(/f\/\d+(?:\.\d+)?/)?.[0]
    assert.ok(f)
    const pending = page.waitForEvent('download')
    await click('导出本镜灯位单')
    const download = await pending
    const html = readFileSync(await download.path(), 'utf8')
    for (const key of [marker.name, 'AD400Pro', 'AD200', '合计 ' + f])
      assert.ok(html.includes(key), '本镜灯位单缺少 ' + key)
    if (version === 'v40') {
      for (const term of ['取景跟踪', '照向', '画幅左起', '对焦', '沿主体轴向']) assert.ok(html.includes(term), term)
    }
    assert.doesNotMatch(html, /sobj_|cwdoc_|<script|NaN|undefined/)
    if (folder) await download.saveAs(folder + '/shot-' + (i + 1) + '.html')
    console.log(marker.name, f, '灯位单一致')
  }

  await click('通用模式')
  await ph.waitFor({ state: 'detached' })
  const editor = page.locator('.cc-scene-editor')
  const trigger = editor.getByRole('button', { name: '视口截图', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '视口截图', exact: true })
  const image = dialog.getByRole('img', { name: '当前 3D 视口截图' })
  const result = await image.evaluate(async (img) => {
    await img.decode()
    const scratch = document.createElement('canvas')
    scratch.width = 128
    scratch.height = 72
    const ctx = scratch.getContext('2d')
    ctx.drawImage(img, 0, 0, scratch.width, scratch.height)
    const pixels = ctx.getImageData(0, 0, scratch.width, scratch.height)
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      colors: new Set(new Uint32Array(pixels.data.buffer)).size,
    }
  })
  assert.ok(result.colors > 20)
  const [w, h] = await editor
    .locator('.cc-shared-viewport canvas')
    .first()
    .evaluate((c) => [c.width, c.height])
  assert.deepEqual([result.width, result.height], [w, h])
  const pending = page.waitForEvent('download')
  await dialog.getByRole('link', { name: '下载 PNG' }).click()
  const download = await pending
  const png = readFileSync(await download.path())
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [w, h])
  if (folder) await download.saveAs(folder + '/view.png')
  console.log('视口截图', result, png.length)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await enter()
  await ready()
  assert.equal(await cards.nth(2).getAttribute('aria-pressed'), 'true')
  assert.deepEqual(writes, [])
  assert.equal((await read(id)).revision, saved.revision)
})
