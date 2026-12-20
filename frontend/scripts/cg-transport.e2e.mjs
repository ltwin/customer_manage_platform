import test from 'node:test'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { openDemo } from './cg-demo-browser.mjs'
test('实时 GI · 预览、分层回传与 2D 重新进入', async (t) => {
  const page = await openDemo(t)
  page.setDefaultTimeout(45000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 270))
  })
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click()
  const quality = async (engine) =>
    page
      .locator('.cx-frame[data-quality="' + engine + '"]')
      .first()
      .waitFor()
  const row = (name) =>
    page
      .locator('.cc-image-layer-row:not(.is-hidden-layer)')
      .filter({ has: page.getByText(name, { exact: true }) })
  const input = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 640
    c.height = 420
    const ctx = c.getContext('2d')
    ctx.fillStyle = '#564745'
    ctx.fillRect(0, 0, 640, 420)
    return c.toDataURL().split(',')[1]
  })
  await page
    .locator('.vf-start-main input[type=file]')
    .setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(input, 'base64') })
  await click('合成预览')
  await click('接影地面')
  await quality('workbench')
  await click('工作台', page.locator('.cx-outputs'))
  await click('实时 GI', page.locator('.cx-dropdown'))
  await quality('realtime_gi')
  assert.ok(
    await page.locator('.cx-engine > button').evaluate((el) => parseFloat(getComputedStyle(el).fontSize) > 0),
  )
  await click('实时 GI', page.locator('.cx-outputs'))
  await click('间接光', page.locator('.cx-dropdown'))
  await quality('realtime_gi')
  await click('合成', page.locator('.cx-line'))
  await click('分层回传 2D')
  await row('构图方块 · 间接光').waitFor()
  await row('构图方块 · 反射').waitFor()
  await row('投射影').waitFor()
  const download = async () => {
    await click('导出')
    const dialog = page.getByRole('dialog', { name: '导出图像文档' })
    await dialog.getByRole('radio', { name: 'PNG（无损）' }).click()
    const [file] = await Promise.all([page.waitForEvent('download'), click('下载到本机', dialog)])
    assert.match(file.suggestedFilename(), /\.png$/i)
    const bytes = await readFile(await file.path())
    assert.equal(bytes.readUInt32BE(16), 640)
    assert.equal(bytes.readUInt32BE(20), 420)
    return page.evaluate(async (src) => {
      const b = await createImageBitmap(await (await fetch('data:image/png;base64,' + src)).blob())
      const c = document.createElement('canvas')
      c.width = b.width
      c.height = b.height
      const ctx = c.getContext('2d')
      ctx.drawImage(b, 0, 0)
      const rgba = ctx.getImageData(0, 0, c.width, c.height).data
      let total = 0
      for (let i = 0; i < rgba.length; i += 4) total += rgba[i] + rgba[i + 1] + rgba[i + 2]
      return total
    }, bytes.toString('base64'))
  }
  const total = await download()
  await click('隐藏 构图方块 · 间接光')
  await page.getByRole('button', { name: '显示 构图方块 · 间接光', exact: true }).waitFor()
  assert.ok(total > (await download()))
  await click('显示 构图方块 · 间接光')
  await click('回场景', row('构图方块 · 间接光'))
  await page.locator('.cx-frame[data-rendered]').first().waitFor()
  await click('灯光', page.locator('.cx-tools'))
  await click('棚拍主光', page.locator('.cx-dropdown'))
  await page.locator('.cx-inspector').getByRole('slider', { name: '方位', exact: true }).fill('-48')
  await click('更新 2D 图层')
  await row('构图方块 · 间接光').waitFor()
  await click('回场景', row('构图方块'))
  await click('实时 GI', page.locator('.cx-outputs'))
  await click('工作台', page.locator('.cx-dropdown'))
  await quality('workbench')
  await click('分层回传 2D')
  await page.locator('.cc-image-layer-row.is-hidden-layer').filter({ hasText: '间接光' }).first().waitFor()
  assert.equal(await row('构图方块 · 反射').count(), 0)
  assert.deepEqual(errors, [])
})

test('真实 GI · Tripo 代理与 NB3 法线的跨物件反弹光、反射和按需复算', async (t) => {
  const page = await openDemo(t)
  const errors = []
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 260))
  })
  const result = await page.evaluate(async () => {
    const load = (s) => import('/src/cg-composite-demo/' + s + '.ts')
    const { makeBlankSceneDoc } = await load('demoSceneData')
    const { createCompositor } = await load('composition/renderer')
    const { createComposition } = await load('composition/document')
    const { imageObject } = await load('composition/commands')
    const { source, elementImage } = await load('composition/media')
    const { lensCamera } = await load('composition/geometry')

    const scene = makeBlankSceneDoc().doc.scene
    const doc = createComposition()
    const {
      objects: [lens, box],
    } = scene
    const { camera } = lensCamera(scene, lens.id, 256)
    const comp = createCompositor()
    const run = async (extra = {}) => {
      const f = await comp.resolve(scene, lens.id, doc, { side: 256, layeredLight: true, ...extra })
      return f.layers.map(({ key, canvas: c }) => {
        const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
        let s = 0,
          n = 0,
          max = 0,
          g = 0,
          b = 0
        for (let k = 0; k < data.length; k += 4) {
          s += data[k] * data[k + 3]
          g += data[k + 1] * data[k + 3]
          b += data[k + 2] * data[k + 3]
          n += data[k + 3]
          max = Math.max(max, data[k + 3])
        }
        return [key, Math.round(s / 255), Math.round(g / 255), Math.round(b / 255), n, max]
      })
    }
    const a = await run()
    scene.render.engine = 'realtime_gi'
    const b = await run()
    const { asCanvas } = await load('shotImages')
    const { loadModel } = await load('composition/proxy/model')
    const { fitModel } = await load('composition/proxy/match')
    const { withPart, eyeFor } = await load('composition/proxy/geometry')
    const { readSilhouette } = await load('composition/subject/field')
    const { alignedNormal } = await load('composition/subject/normal')
    const element = elementImage(source(await asCanvas('/cg-demo-assets/subject-bottle.png'), 'bottle'))
    const { map } = alignedNormal(
      element,
      await asCanvas('/cg-demo-assets/subject-bottle-normal.png'),
      'nb3',
      'sample',
    )
    const model = await loadModel(
      await (await fetch('/cg-demo-assets/subject-bottle.glb')).blob(),
      'LUNE',
      'sample',
    )
    const part = fitModel(model, readSilhouette(element.pixels), element.bounds)
    const p = imageObject(scene.objects, camera, element, false)
    scene.objects.push(p.object)
    const card = p.object
    card.transform.position[0] = -0.55
    doc.entries[card.id] = {
      ...withPart(
        { ...p.entry, subject: { normal: 'map', map } },
        part,
        eyeFor(scene.objects, card.id, camera),
      ),
      litBy: Object.fromEntries(scene.objects.filter((o) => o.light).map((o) => [o.id, true])),
    }
    const c = await run({ final: true })
    box.material_slots.main.params.color = '#ff1900'
    box.material_slots.main.params.emissive = '#ff1900'
    box.material_slots.main.params.emissive_intensity = 3
    const d = await run({ final: true })
    const e = await run({
      final: true,
      passKeys: new Set(['indirect:' + card.id, 'reflection:' + card.id]),
      onlyLights: true,
    })
    comp.dispose()
    return { a, b, c, d, e, id: card.id }
  })
  const { a, b, c, d, e, id } = result
  const pass = (layers, k) => layers.find((l) => l[0] === k + ':' + id)
  assert.ok(!a.some((l) => l[0].startsWith('indirect:')))
  assert.ok(b.some((l) => l[0].startsWith('indirect:') && l[4] > 0))
  assert.deepEqual(pass(c, 'object'), pass(d, 'object'))
  assert.ok(pass(d, 'indirect')[1] > 2 * pass(c, 'indirect')[1])
  assert.ok(pass(d, 'reflection')[1] > pass(c, 'reflection')[1])
  assert.deepEqual(e, [pass(d, 'indirect'), pass(d, 'reflection')])
  assert.deepEqual(errors, [])
})
