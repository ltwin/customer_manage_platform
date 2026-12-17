// Local synthetic pixels, real workers and OPFS. Only staging HTTP is simulated.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-image-pixel-review',
  plugins: [{
    name: 'review-entry',
    resolveId(id) { if (id === '/review-entry.js') return id },
    load(id) {
      if (id === '/review-entry.js') return "import React from 'react'; import { createRoot } from 'react-dom/client'; export { React, createRoot }"
    },
  }],
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime',
    'react/jsx-dev-runtime', 'lucide-react', 'fflate', 'zustand', 'zustand/vanilla', 'react-router-dom', 'react-router'] },
})
let browser
try {
  await server.listen()
  browser = await chromium.launch(process.env.CHROME_EXECUTABLE_PATH ?
    { executablePath: process.env.CHROME_EXECUTABLE_PATH } : { channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } })
  page.setDefaultTimeout(10000)
  const errors = [], calls = []
  page.on('pageerror', e => { errors.push(e.message); console.log(e.message) })
  await page.route('**/fixture', route => route.fulfill({
    contentType: 'text/html', body: '<main class="cc-workspace"></main>',
  }))
  let hold = true
  const release = Promise.withResolvers()
  const uploaded = Promise.withResolvers()
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    const body = request.postDataJSON(), input = body.payload || body
    calls.push([path, input])
    if (path.endsWith('/uploads') || path.endsWith('/lookup')) return route.fulfill({
      json: { items: input.items.map(t => ({ status: 'ready', tile_id: 'tile-' + t.pixel_format })) },
    })
    if (path.endsWith('/image-manifests')) return route.fulfill({ json: { manifest_id: 'm-' + input.pixel_format } })
    if (path.endsWith('/image-inputs')) {
      if (hold) {
        await release.promise
        await route.fulfill({ json: { input_id: 'canceled' } }).catch(() => {})
        uploaded.resolve()
        return
      }
      return route.fulfill({ json: { input_id: 'region' } })
    }
    return route.abort()
  })
  await page.goto(new URL('fixture', server.resolvedUrls.local[0]).href)
  await page.evaluate(async () => {
    const { React, createRoot } = await import('/review-entry.js')
    const { setAuthenticated } = await import('/src/auth/session.ts')
    const { TileWorkerPool } = await import('/src/creative-image/workers/pool.ts')
    const { PixelReview } = await import('/src/creative-image/ui/PixelReview.tsx')
    await import('/src/creative-image/image.css')
    setAuthenticated({ access_token: 'qa', expires_in: 600, token_type: 'Bearer' }, { id: 'review' })
    const pool = new TileWorkerPool(1)
    const bounds = { width: 256, height: 192, x: -9, y: 2 }
    const manifests = new Map()
    for (const [tileID, color] of [['b', 20], ['h', 40], ['p', 60]]) {
      const data = new Uint8Array(bounds.width * bounds.height * 4).fill(color)
      const { wire } = await pool.encodeTile(data, bounds.width, bounds.height, 'rgba8')
      await pool.decodeTile(wire, { cleanCache: { accountID: 'review', tileID } })
      manifests.set(tileID, { pixel_format: 'rgba8', tile_edge: 512, bounds, tiles: [{ tx: 0, ty: 0, tile_id: tileID }] })
    }
    const root = createRoot(document.querySelector('main'))
    window.showReview = sessionID => root.render(sessionID && React.createElement(PixelReview, {
      binding: { document: 'doc', account: 'review', revision: '5', layerID: 'layer', face: 'image',
        canvasID: 'canvas', nodeID: 'node', sessionID },
      pixel: { format: 'rgba8', offset_x: 9, offset_y: -2, default: 0, historyComplete: true,
        base: 'b', proposal: 'p', head: 'h', intermediate: [], protections: [] },
      state: { canvas: { width: bounds.width, height: bounds.height }, layers: [{ id: 'layer' }] },
      tabID: 'tab', pool, manifests, camera: { zoom: 2, panX: 0, panY: 0 }, disabled: false,
      async onApply(result) { window.adopted = result; return true },
    }))
    window.showReview('first')
  })
  const surface = page.locator('.cc-pixel-review canvas[data-ready=true]')
  await surface.waitFor()
  const center = () => surface.evaluate(el => Array.from(el.getContext('2d').getImageData(el.width / 2, el.height / 2, 1, 1).data))
  const cyan = async () => {
    await page.waitForFunction(() => {
      const c = document.querySelector('canvas')
      return c && c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[1] > 180
    })
  }
  assert.ok((await center())[0] > 180)
  await page.context().setOffline(true)
  await surface.click({ position: { x: 480, y: 320 } })
  await cyan()
  await page.keyboard.press('Control+z')
  await page.getByRole('button', { name: '重做涂抹' }).click()
  await cyan()
  await page.evaluate(() => window.showReview(null))
  await surface.waitFor({ state: 'detached' })
  await page.evaluate(() => window.showReview('reopen'))
  await page.getByText('已恢复本页的涂抹草稿').waitFor()
  await cyan()
  assert.deepEqual(calls, [])
  await page.context().setOffline(false)
  // Cancel while the R8 grant is in flight. Completing a staged upload
  // alone must not cause a late decision or discard the local mask.
  const region = page.waitForRequest(r => new URL(r.url()).pathname.endsWith('/image-inputs'))
  await page.getByRole('button', { name: '应用合并' }).click()
  await region
  await page.evaluate(() => window.showReview(null))
  await surface.waitFor({ state: 'detached' })
  release.resolve()
  await uploaded.promise
  hold = false
  await page.evaluate(() => window.showReview('resume'))
  await page.getByText('已恢复本页的涂抹草稿').waitFor()
  await cyan()
  assert.equal(await page.evaluate(() => window.adopted), undefined)
  await page.getByRole('button', { name: '应用合并' }).click()
  await page.waitForFunction(() => !!window.adopted)
  assert.deepEqual(await page.evaluate(() => window.adopted), { candidate_root_id: 'm-rgba8', region_input_id: 'region' })
  const selection = calls.findLast(([path]) => path.endsWith('/image-inputs'))[1]
  assert.equal(selection.upload_id, 'm-r8')
  assert.equal(selection.session_id, 'resume')
  assert.equal(selection.usage, 'limited')
  assert.equal(selection.revision, '5')
  assert.equal(await page.evaluate(() => Object.keys(sessionStorage).some(k => k.startsWith('image-review-'))), false)
  assert.deepEqual(errors, [])
  console.log('PASS: pixel review offline edit, local undo/redo, remount, cancellation, RGBA and R8 staging')
} finally {
  await browser?.close()
  await server.close()
}
