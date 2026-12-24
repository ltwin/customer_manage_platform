// Stdin contains only a frozen render request. The synthetic image fixture
// uses one 512px tile per face. The Go harness validates each staged tile.
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8'))
const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-image-live',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['fflate', 'react', 'react-dom/client', 'react/jsx-runtime'] },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal'] })
  const page = await browser.newPage()
  const base = server.resolvedUrls.local[0]
  const sandbox = new URL('../public/scene-sandbox/', import.meta.url)
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== new URL(base).origin) return route.abort()
    if (/^\/scene-sandbox\/sandbox\.[a-f0-9]+\.js$/.test(url.pathname)) {
      return route.fulfill({ contentType: 'text/javascript', body: readFileSync(new URL(url.pathname.split('/').pop(), sandbox)) })
    }
    if (url.pathname === '/fixture') return route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' })
    if (url.pathname === '/scene-sandbox/sandbox.html') return route.fulfill({
      contentType: 'text/html', body: readFileSync(new URL('sandbox.html', sandbox)),
      headers: { 'Content-Security-Policy': readFileSync(new URL('csp.txt', sandbox), 'utf8').trim().replaceAll('{origin}', url.origin) },
    })
    return route.continue()
  })
  await page.goto(base + 'fixture')
  const result = await page.evaluate(async input => {
    const { PaintFailure } = await import('/src/creative-scene/sandbox/paintFailure.ts')
    const { UsedBrushes } = await import('/src/creative-image/state/borrow.ts')
    const used = new UsedBrushes()
    const { paintImage } = await import('/src/creative-image/host/codePainting.ts')
    const { ImageGpuDevice } = await import('/src/creative-image/engine/device.ts')
    const { ImageCompositor } = await import('/src/creative-image/engine/compositor.ts')
    const { TileWorkerPool } = await import('/src/creative-image/workers/pool.ts')
    const gpu = new ImageGpuDevice()
    const { device } = await gpu.initialize('low')
    const pool = new TileWorkerPool(2)
    pool.bumpDeviceEpoch(gpu.deviceEpoch)
    const view = new ImageCompositor({ gpu, pool, accountID: 'isolated', canvas: document.querySelector('canvas'),
      resolveTickets: async () => new Map() })
    const faces = {}
    const stage = format => async (bounds, tiles) => {
      if (tiles.length !== 1) throw Error('expected one tile')
      const id = crypto.randomUUID()
      const blob = new Blob([tiles[0].pixels])
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.onerror = reject
        reader.readAsDataURL(blob)
      })
      faces[id] = { format, bounds, data }
      return id
    }
    try {
      const result = await paintImage({
        used, job: { input }, state: { canvas: { width: 512, height: 512 }, layers: [] },
        gpu: view, device, pool, signal: AbortSignal.timeout(15000), ready: async () => {},
        session: { pixelsForRead: async () => new Map(), stagePixels: stage('rgba8'), stageMask: stage('r8'),
          publish: async ops => ops },
      })
      return { ...result, faces, ...used.receipt() }
    } catch (error) {
      if (error instanceof PaintFailure) return { failure: { code: 'paint_' + error.reason,
        message: error.message, field: error.field, usage: error.usage } }
      throw error
    } finally { view.dispose(); pool.dispose(); gpu.dispose() }
  }, input)
  process.stdout.write(JSON.stringify(result))
} finally {
  await browser?.close()
  await server.close()
}
