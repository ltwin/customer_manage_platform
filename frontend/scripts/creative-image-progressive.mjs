import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

// Pause before the real media GET checks its last owner. Each request captures its
// own gate, including one cancelled by the browser while another selection opens.
let gate
function pauseOriginal() {
  gate = { started: Promise.withResolvers(), resume: Promise.withResolvers() }
  return gate
}

export async function forwardPlacementOriginal(req, res) {
  const current = gate
  current.started.resolve()
  try {
    await current.resume.promise
    if (res.destroyed) return
    if (current.transientFailure) { res.writeHead(503).end(); return }
    const target = new URL(req.url, process.env.I1_SOURCE_API)
    assert.equal(target.origin, process.env.I1_SOURCE_API)
    const upstream = await fetch(target, { redirect: 'error' })
    res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type'), 'Cache-Control': 'no-store' })
    const start = performance.now()
    let bytes = 0
    for await (const chunk of upstream.body) {
      if (res.destroyed) return
      bytes += chunk.length
      if (current.throttle) await delay(Math.max(0, bytes / 2500 - (performance.now() - start)))
      res.write(chunk)
    }
    res.end()
  } catch (err) {
    res.destroy(err)
  }
}

export async function runProgressivePlacement({ context, page, baseURL, editor, box, saved, fixtureDoc }) {
  const other = await context.newPage()
  await other.goto(baseURL + '/favicon.svg')
  const library = (path, payload) => other.evaluate(async ({ path, payload }) => {
    const id = crypto.randomUUID()
    const options = payload && { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
      body: JSON.stringify({ operation_id: id, client_created_at: new Date().toISOString(), payload }) }
    const res = await fetch('/api/v1/creative/' + path, options)
    if (!res.ok) throw new Error(path + ' ' + res.status + ' ' + await res.text())
    return res.json()
  }, { path, payload })
  const assets = (await library('assets?kind=image')).items
  const sole = assets.find((a) => a.title === '仅素材库')
  const shared = assets.find((a) => a.title === '节点也持有')
  assert.ok(sole && shared)
  const state = () => library('documents/' + fixtureDoc + '?image_render=affine-v1')
  const trash = (asset) => library('assets/' + asset.id + '/trash', { expected_revision: asset.revision })
  const empty = async () => {
    const bin = await library('assets?view=trash')
    assert.equal(bin.total_count, 1)
    await library('library/empty-trash', { expected_library_revision: bin.library_revision })
  }
  const bar = editor.locator('.cc-image-optionsbar')
  const image = editor.locator('.cc-image-placement img')
  const choose = async (tab, title) => {
    const loading = pauseOriginal()
    await bar.getByText('置入图片').click()
    await page.getByRole('tab', { name: tab }).click()
    const card = page.getByRole('dialog', { name: '置入图片' }).getByRole('option', { name: new RegExp(title) })
    await card.waitFor()
    const start = performance.now()
    await card.click()
    await page.waitForFunction(() => {
      const img = document.querySelector('.cc-image-placement img')
      return img?.complete && img.naturalWidth > 0
    })
    assert.equal(await image.evaluate((img) => img.naturalWidth), 1600)
    const visibleMs = Math.round(performance.now() - start)
    await loading.started.promise
    return { loading, start, visibleMs }
  }
  const previewExport = () => page.evaluate(async () => {
    const output = await window.__imageEditorDebug.runExport({ format: 'png', quality: 1, outputWidth: 1920, outputHeight: 863 })
    const digest = await crypto.subtle.digest('SHA-256', output.bytes)
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  })

  // Cancel while the original is paused. Its late response must not populate the next selection.
  const cancelled = await choose('资产库', sole.title)
  await editor.getByRole('button', { name: '取消置入' }).click()
  await editor.locator('.cc-image-empty-card').waitFor()
  const first = await choose('资产库', sole.title)
  cancelled.loading.resume.resolve()
  await trash(sole)
  assert.equal((await state()).revision, '1')
  first.loading.throttle = true
  first.loading.resume.resolve()
  await page.waitForFunction(() => document.querySelector('.cc-image-placement img')?.src.startsWith('blob:') ||
    document.querySelector('.cc-image-layer-row'))
  const originalMs = Math.round(performance.now() - first.start)
  await saved(2)
  const doc = await state()
  assert.deepEqual([doc.image.canvas.width, doc.image.canvas.height], [10109, 4542])
  const baseline = await previewExport()
  // Restore the same asset so a second selection can lose its last owner after preview.
  await library('assets/' + sole.id + '/restore', { expected_revision: '2' })
  const lost = await choose('资产库', sole.title)
  await trash({ ...sole, revision: '3' })
  await empty()
  lost.loading.resume.resolve()
  await editor.getByText('原图已不可用', { exact: true }).waitFor()
  assert.ok(await bar.getByText('确认变换').isDisabled())
  await page.keyboard.press('Enter')
  assert.equal((await state()).revision, '2')
  await editor.getByRole('button', { name: '取消置入' }).click()
  assert.equal(await previewExport(), baseline)

  // A real canvas node independently retains this second original across empty-trash.
  const node = await choose('画布节点', shared.title)
  const startBox = await box.boundingBox()
  const cx = startBox.x + startBox.width / 2, cy = startBox.y + startBox.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + 18, cy + 8)
  await page.mouse.up()
  assert.ok(Math.abs((await box.boundingBox()).x - startBox.x - 18) < 2)
  const draggableMs = Math.round(performance.now() - node.start)
  await bar.getByLabel('缩放百分比').fill('45')
  await bar.getByLabel('旋转角度').fill('13')
  const geometry = await box.boundingBox()
  assert.ok(await bar.getByText('确认变换').isDisabled())
  await trash(shared)
  await empty()
  node.loading.transientFailure = true
  node.loading.resume.resolve()
  await editor.getByRole('button', { name: '重新读取原图' }).waitFor()
  const retry = pauseOriginal()
  await editor.getByRole('button', { name: '重新读取原图' }).click()
  await retry.started.promise
  retry.resume.resolve()
  await page.waitForFunction(() => document.querySelector('.cc-image-placement img')?.src.startsWith('blob:'))
  assert.deepEqual(await box.boundingBox(), geometry)
  assert.equal(await bar.getByLabel('旋转角度').inputValue(), '13')
  await bar.getByText('确认变换').click()
  await saved(3)
  const layer = (await state()).image.layers[1]
  assert.equal(layer.transform_source.scale_x, .45)
  assert.ok(Math.abs(layer.transform_source.rotation_rad - 13 * Math.PI / 180) < 1e-8)
  const transformed = await previewExport()
  assert.notEqual(transformed, baseline)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
  await saved(3)
  await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
  assert.equal(await previewExport(), transformed)
  // Replace that layer with a direct-file placement, replay the same gesture and compare PNG bytes.
  await editor.locator('.cc-image-layer-row').filter({ hasText: shared.title }).click()
  await editor.getByRole('button', { name: '删除图层', exact: true }).click()
  await saved(4)
  assert.equal(await previewExport(), baseline)
  await bar.getByText('置入图片').click()
  await page.locator('.cc-image-dropzone input').setInputFiles(process.env.I1_IMPORT_PHOTO)
  await box.waitFor()
  const directBox = await box.boundingBox()
  const x = directBox.x + directBox.width / 2, y = directBox.y + directBox.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 18, y + 8)
  await page.mouse.up()
  await bar.getByLabel('缩放百分比').fill('45')
  await bar.getByLabel('旋转角度').fill('13')
  await bar.getByText('确认变换').click()
  await saved(5)
  assert.equal(await previewExport(), transformed)
  const direct = (await state()).image.layers[1]
  assert.deepEqual(direct.transform_source, layer.transform_source)
  assert.equal(direct.offset_x, layer.offset_x)
  assert.equal(direct.offset_y, layer.offset_y)
  await other.close()
  console.log('PASS progressive placement', { firstVisibleMs: first.visibleMs, originalMs,
    nodeVisibleMs: node.visibleMs, draggableMs, transformed })
}
