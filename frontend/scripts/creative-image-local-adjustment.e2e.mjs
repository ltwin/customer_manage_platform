// From frontend, pass the synthetic *.tiles.json produced by the Go trial.
// Use the editor's actual compositor, without a login, CDN, or model call.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const file = process.argv[2]
assert.ok(file?.endsWith('.tiles.json'), 'expected a synthetic *.tiles.json file')
const fixture = JSON.parse(readFileSync(file, 'utf8'))
const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-agent-adjustment',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['fflate', 'react', 'react-dom/client', 'react/jsx-runtime'] },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal'] })
  const page = await browser.newPage()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/fixture') {
      return route.fulfill({ contentType: 'text/html', body: '<canvas width="512" height="512"></canvas>' })
    }
    return route.continue()
  })
  await page.goto(origin + '/fixture')
  const { original, composite, report, observation } = await page.evaluate(async ({ layers, rgba, mask, faces, readJob }) => {
    const { ImageCompositor } = await import('/src/creative-image/engine/compositor.ts')
    const { ImageGpuDevice } = await import('/src/creative-image/engine/device.ts')
    const { toCompositorScene } = await import('/src/creative-image/engine/renderEdits.ts')
    const { TileWorkerPool } = await import('/src/creative-image/workers/pool.ts')
    const gpu = new ImageGpuDevice()
    const { device } = await gpu.initialize('low')
    const errors = []
    device.addEventListener('uncapturederror', e => errors.push(e.error.message))
    const pool = new TileWorkerPool(1)
    pool.bumpDeviceEpoch(gpu.deviceEpoch)
    const engine = new ImageCompositor({ canvas: document.querySelector('canvas'), pool, gpu,
      accountID: 'local-adjustment', resolveTickets: () => { throw Error('unexpected remote tile') } })
    try {
      const bounds = { x: 0, y: 0, width: 512, height: 512 }
      const manifests = new Map()
      function seed(id, format, data, area = bounds) {
        const tile = id + '-0'
        const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
        if (bytes.length !== area.width * area.height * (format === 'r8' ? 1 : 4)) throw Error('invalid test tile')
        engine.putLocalTilePixels(tile, bytes, area.width, area.height, format)
        manifests.set(id, { bounds: area, tile_edge: 512, pixel_format: format, tiles: [{ tx: 0, ty: 0, tile_id: tile }] })
        return bytes
      }
      const source = seed(layers[0].manifest_root_id, 'rgba8', rgba)
      for (const [id, face] of Object.entries(faces ?? {})) seed(id, face.Format, face.Data, face.Bounds)
      if (readJob?.kind === 'inspect_image') {
        const {gridReader, measureInspection} = await import('/src/creative-image/host/inspection.ts')
        const {width, height, rect, view, grid, measure} = readJob.input
        if (view !== 'composite' || width > 2048 || height > 2048) throw Error('expected a composite inspection')
        const scene = toCompositorScene({canvas:bounds, layers}, manifests, 1, null)
        const read = (w,h) => (top,rows) => engine.readbackCompositedBand(scene,top,rows,w,h,undefined,undefined,rect)
        const measurement = measure ? await measureInspection(rect,read(rect.width,rect.height),false) : undefined
        const rgba = await (grid ? gridReader(read(width,height),width,height) : read(width,height))(0,height)
        if (errors.length) throw Error(errors.join('\n'))
        return {observation:{data:encode(rgba,width,height),measurement}}
      }
      if (readJob) {
        const { edit } = await import('/src/creative-image/host/edit.ts')
        if (!readJob.input.operations.every(item => item.op === 'sample')) throw Error('expected a read-only sample batch')
        const observation = await edit({
          account:'local-adjustment', job:readJob, canvas:readJob.canvas_id, gpu:engine, device, pool,
          signal:AbortSignal.timeout(10000), state:{canvas:bounds, layers}, ready:async()=>{},
          session:{pixelsForRead:async()=>manifests, publish:async ops=>ops},
        })
        if (errors.length) throw Error(errors.join('\n'))
        return {observation}
      }
      const coverage = faces ? new Uint8Array(512 * 512) : seed(layers[1].mask.manifest_root_id, 'r8', mask)
      const render = async count => engine.readbackCompositedBand(
        toCompositorScene({ canvas: bounds, layers: layers.slice(0, count) }, manifests, count, null),
        0, 512, 512, 512,
      )
      const before = await render(1)
      const after = await render(layers.length)
      const stats = { protected: 0, protectedChanged: 0, feather: 0, featherChanged: 0,
        background: 0, brighter: 0, alphaChanged: 0, sourceMismatch: 0 }
      for (let i = 0; i < coverage.length; i++) {
        const j = 4 * i
        let changed = false
        let gain = 0
        for (let k = j; k < j + 4; k++) {
          if (before[k] !== source[k]) stats.sourceMismatch++
          if (before[k] !== after[k]) changed = true
          gain += after[k] - before[k]
        }
        if (after[j + 3] !== before[j + 3]) stats.alphaChanged++
        if (coverage[i] === 0) {
          stats.protected++
          if (changed) stats.protectedChanged++
        } else if (coverage[i] === 255) {
          stats.background++
          if (gain > 0) stats.brighter++
        } else {
          stats.feather++
          if (changed) stats.featherChanged++
        }
      }
      if (errors.length) throw Error(errors.join('\n'))
      function encode(bytes, width = 512, height = 512) {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bytes), width, height), 0, 0)
        return canvas.toDataURL().split(',')[1]
      }
      return { original: encode(before), composite: encode(after), report: stats }
    } finally { engine.dispose(); pool.dispose(); gpu.dispose() }
  }, fixture)
  if (fixture.readJob) {
    if (fixture.readJob.kind === 'inspect_image') assert.ok(observation.data)
    else {
      assert.deepEqual(observation.operations, [])
      assert.ok(observation.sample)
    }
    process.stdout.write(JSON.stringify(observation))
  } else {
    console.log(JSON.stringify(report))
    assert.equal(report.sourceMismatch, 0)
    assert.equal(report.alphaChanged, 0)
    if (fixture.faces) assert.ok(report.protectedChanged > 0, 'no visible paint')
    else {
      assert.ok(report.protected > 0 && report.protectedChanged === 0)
      assert.ok(report.feather > 0 && report.featherChanged > 0)
      assert.ok(report.background > 0 && report.brighter > 0)
    }
    for (const [name, image] of Object.entries({ original, composite })) {
      writeFileSync(file.replace(/\.tiles\.json$/, '.' + name + '.png'), Buffer.from(image, 'base64'), { mode: 0o600 })
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
