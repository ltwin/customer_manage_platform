// Run in frontend with node scripts/creative-image-adjustment.e2e.mjs.
// I0 base.png rows plus transparent edges; these are internal references, not PS captures.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

// Independent natural spline for I0's four knots. Solve the two interior
// second derivatives with Cramer's rule; the endpoint moments are both zero.
function referenceCurve(x) {
  const xs = [0, 64, 128, 255]
  const ys = [0, 48, 176, 255]
  const a = 256, b = 64, d = 382
  const first = 6 * (2 - 48 / 64), second = 6 * (79 / 127 - 2)
  const det = a * d - b * b
  const m = [0, (first * d - second * b) / det, (second * a - first * b) / det, 0]
  const i = x < 64 ? 0 : x < 128 ? 1 : 2
  const span = xs[i + 1] - xs[i], v = (x - xs[i]) / span, u = 1 - v
  return Math.round(Math.min(255, Math.max(0, u * ys[i] + v * ys[i + 1] +
    ((u ** 3 - u) * m[i] + (v ** 3 - v) * m[i + 1]) * span ** 2 / 6)))
}
const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-image-adjustment',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['fflate'] },
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({
    ...(process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : { channel: 'chrome' }),
    headless: true,
    args: ['--enable-unsafe-webgpu', '--use-angle=metal'],
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/adjustment-test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<canvas width="1024" height="8"></canvas>' }),
  )
  await page.goto(new URL('adjustment-test', server.resolvedUrls.local[0]).href)
  const report = await page.evaluate(async ({curve, capture}) => {
    const { ImageCompositor } = await import('/src/creative-image/engine/compositor.ts')
    const { ImageGpuDevice } = await import('/src/creative-image/engine/device.ts')
    const { TileWorkerPool } = await import('/src/creative-image/workers/pool.ts')
    const gpu = new ImageGpuDevice()
    const { device } = await gpu.initialize('low')
    const messages = []
    device.addEventListener('uncapturederror', (e) => messages.push(e.error.message))
    const pool = new TileWorkerPool(1)
    const engine = new ImageCompositor({
      canvas: document.querySelector('canvas'),
      pool,
      gpu,
      accountID: 'adjustment-test',
      resolveTickets: () => {
        throw new Error('fixture requested an external tile')
      },
    })
    try {
      const bounds = { x: 0, y: 0, width: 1024, height: 8 }
      const empty = { x: 0, y: 0, width: 0, height: 0 }
      const manifests = new Map()
      const seed = (id, edge, sample, format = 'rgba8') => {
        const tiles = []
        for (let tx = 0; tx < bounds.width / edge; tx++) {
          const tile_id = id + '-' + tx
          const pixels = new Uint8Array(edge * bounds.height * (format === 'rgba8' ? 4 : 1))
          let i = 0
          for (let y = 0; y < bounds.height; y++) for (let x = 0; x < edge; x++) {
            const row = sample(tx * edge + x, y)
            pixels.set(row, i)
            i += row.length
          }
          engine.putLocalTilePixels(tile_id, pixels, edge, bounds.height, format)
          tiles.push({ tx, ty: 0, tile_id })
        }
        manifests.set(id, { bounds, tile_edge: edge, pixel_format: format, tiles })
      }
      const input = (column, y) => {
        const x = column % 256
        return [[x, x, x, 255], [x, x * 7 % 256, 255 - x, 255],
          [Math.min(255, x + 44), Math.floor(0.78 * x), Math.floor(0.66 * x), 255],
          [128, 128, 128, 255], [54, x, 80, x], [255, 0, x, 0], [255, x, 0, 128], [255, 255, 255, 255]][y]
      }
      seed('base', 512, input)
      const base = { id: 'base', kind: 'pixel', pixel_bounds: bounds, offset_x: 0, offset_y: 0, order: 0,
        parent_id: null, manifest_root_id: 'base', visible: true, opacity: 1, fill_opacity: 1, blend_mode: 'normal' }
      const identity = [[0, 0], [255, 255]]
      const curves = { rgb: identity, red: identity, green: identity, blue: identity }
      const layer = (type, settings, order = 1) => ({
        ...base, id: 'adjust-' + order, order, kind: 'adjustment', pixel_bounds: empty,
        manifest_root_id: undefined, adjustment: { type, settings, version: 1 },
      })
      const folded = layer('curves', { ...curves, rgb: [[0, 0], [64, 48], [128, 176], [255, 255]] })
      const inverse = layer('curves', { ...curves, rgb: [[0, 255], [255, 0]] })
      let revisionEpoch = 0
      const scene = (layers) => ({ revisionEpoch: ++revisionEpoch, canvasWidth: 1024, canvasHeight: 8, layers, manifests })
      const render = async (layers) => engine.readbackCompositedBand(scene(layers), 0, 8, 1024, 8)
      const check = (condition, label) => {
        if (!condition) throw new Error([label, ...messages].join('\n'))
      }
      const same = (a, b, label) => check(a.length === b.length && a.every((v, i) => b[i] === v), label)
      const compare = async (l, transform, tolerance = 0) => {
        const pixels = await render([base, l])
        for (let y = 0; y < 8; y++) for (let x = 0; x < 256; x++) {
          const src = input(x, y)
          const expected = src[3] === 0 ? src : [...transform(src), src[3]]
          for (let c = 0; c < 4; c++) {
            const v = pixels[(y * 1024 + x) * 4 + c]
            check(Math.abs(expected[c] - v) <= (c === 3 ? 0 : tolerance),
              l.adjustment.type + ' ' + [x, y, c, expected[c], v].join(','))
          }
        }
      }
      await compare(folded, p => p.slice(0, 3).map(x => curve[x]))
      await compare(inverse, p => p.slice(0, 3).map(x => 255 - x))
      await compare(layer('curves', { ...curves, blue: inverse.adjustment.settings.rgb }),
        ([r,g,b]) => [r,g,255-b])
      const { defaultAdjustment } = await import('/src/creative-image/state/adjustment.ts')
      for (const type of ['levels', 'curves', 'brightness_contrast', 'hue_saturation', 'color_balance']) {
        await compare(layer(type, defaultAdjustment(type).settings), p => p.slice(0, 3))
      }
      const levels = defaultAdjustment('levels').settings
      const tonal = layer('levels', { ...levels, rgb: [15, 120, 235, 0, 255] })
      const mapRgb = (f) => (p) => p.slice(0, 3).map(f)
      await compare(tonal, mapRgb(x => Math.round(255 * Math.pow(Math.min(1, Math.max(0, (x - 15) / 220)), 1/1.2))))
      await compare(layer('levels', { ...levels, green: [0, 10, 255, 255, 0] }),
        ([r,g,b]) => [r, Math.round(255 - 255 * Math.pow(g / 255, 10)), b])
      const bc = layer('brightness_contrast', { brightness: 12, contrast: 21 })
      await compare(bc, mapRgb(x => {
        const t = Math.pow(x / 255, Math.pow(2, -12 / 75))
        const value = 0.5 * Math.pow(2 * Math.min(t, 1 - t), Math.pow(2, 0.21))
        return Math.round(255 * (t < 0.5 ? value : 1 - value))
      }))
      const hue = defaultAdjustment('hue_saturation').settings
      // Scalar hue with explicit sector branches and hue-to-RGB interpolation.
      const hsl = (master, red) => ([r, g, b]) => {
        const max = Math.max(r,g,b), min = Math.min(r,g,b), d = max - min
        const l = (min + max) / 510
        const adjust = (v, t) => v + (t >= 0 ? 1-v : v) * Math.min(1, Math.max(-1, t / 100))
        if (!d) return [1,2,3].map(() => Math.round(255 * adjust(l, master[2])))
        const h = ((max === r ? (g-b)/d : max === g ? 2 + (b-r)/d : 4 + (r-g)/d) + 6) % 6
        const offsets = master.map((v, i) => v + red[i] * Math.max(0, 1-h, h-5))
        const sat = adjust(d / Math.min(max + min, 510 - max - min), offsets[1])
        const light = adjust(l, offsets[2])
        const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat
        const p = 2 * light - q
        return [2,0,4].map(c => {
          const t = (h + offsets[0]/60 + c + 12) % 6
          return Math.round(255 * (t < 1 ? p + (q-p)*t : t < 3 ? q : t < 4 ? p + (q-p)*(4-t) : p))
        })
      }
      for (const [master, reds] of [[[23,24,-5],[0,0,0]], [[-180,10,0],[180,100,65]]]) {
        await compare(layer('hue_saturation', { ...hue, master, reds }), hsl(master, reds), 1)
      }
      const balance = defaultAdjustment('color_balance').settings
      const midtones = [15,-10,20]
      const color = layer('color_balance', { ...balance, midtones })
      await compare(color, p => {
        const rgb = p.slice(0,3).map(x => x / 255)
        const luma = ([r,g,b]) => r*0.3 + g*0.59 + b*0.11
        const lum = luma(rgb)
        const weight = 1 - Math.abs(Math.min(...rgb) + Math.max(...rgb) - 1)
        const shifted = rgb.map((v,i) => v + weight * (midtones[i] - luma(midtones))/200)
        const low = Math.min(...shifted), high = Math.max(...shifted)
        return shifted.map(x => {
          if (low < 0) x = lum + (x-lum)*lum/(lum-low)
          if (high > 1) x = lum + (x-lum)*(1-lum)/(high-lum)
          return Math.round(x * 255)
        })
      }, 1)
      await compare(layer('color_balance', { ...balance, highlights: [100,0,-100], preserve_luminosity: false }),
        ([r,g,b]) => {
          const change = Math.max(0, Math.min(r,g,b) + Math.max(r,g,b) - 255)/2
          return [Math.min(255, r+change), g, Math.max(0, b-change)]
        }, 1)
      same(await render([base, inverse, {...inverse, id:'back', order:2}]), await render([base]), 'double inverse')
      const stack = [base, inverse, {...folded, id:'fold', order:2}]
      const composed = await render(stack)
      for (let i = 0; i < 256; i++) check(composed[4*i] === curve[255-i], 'immutable bindings ' + i)
      const group = { ...base, kind: 'group', manifest_root_id: undefined, id: 'group', order: 1, pixel_bounds: empty }
      const member = { ...inverse, parent_id:'group' }
      same(await render([base,group,member]), await render([base]), 'isolated group')
      same(await render([base,{...group, blend_mode:'pass_through'},member]), await render([base,inverse]), 'pass-through')
      const clipped = { ...inverse, clipped:true }
      const semi = { ...base, opacity:0.4 }
      const semiResult = await render([semi,clipped])
      check(semiResult[3] === 102 && semiResult[0] === 255, 'clip alpha applied twice')
      check(!(await render([{ ...semi,visible:false },clipped])).some(Boolean), 'hidden base')
      seed('coverage', 512, x => [x < 512 ? 255 : 0], 'r8')
      seed('small', 256, input)
      const mask = { enabled: true, density: 1, feather: 2, default_fill:'black', manifest_root_id:'coverage' }
      const masked = { ...folded, mask }
      const { PIXEL_BLEND_MODES } = await import('/src/creative-image/engine/blendModes.ts')
      for (const {id} of PIXEL_BLEND_MODES) {
        const top = { ...masked, blend_mode:id, opacity:0.7, fill_opacity:0.65 }
        const whole = await render([base, top])
        const tiled = scene([{ ...base, manifest_root_id:'small' }, top])
        const bands = new Uint8Array(whole.length)
        for (let y = 0; y < 8; y += 4) {
          bands.set(await engine.readbackCompositedBand(tiled,y,4,1024,8),y*4096)
        }
        same(bands, whole, 'tiled ' + id)
        for (let y = 0; y < 8; y++) for (let x = 0; x < 1024; x++) {
          check(whole[(y*1024+x)*4+3] === input(x,y)[3], 'alpha ' + id)
        }
      }
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      engine.setActiveLayer('adjust-1')
      engine.setScene(scene([base, folded]))
      await frame()
      const first = await engine.readbackViewportPyramidRgba(0)
      same(first.rgba, await render([base, folded]), 'viewport')
      const uploads = engine.getTelemetry().tilesUploadedCount
      engine.setScene(scene([base, masked]))
      await frame()
      const second = await engine.readbackViewportPyramidRgba(0)
      same(second.rgba, await render([base, masked]), 'mask invalidation')
      engine.setScene(scene([base, inverse]))
      await frame()
      const third = await engine.readbackViewportPyramidRgba(0)
      same(third.rgba, await render([base, inverse]), 'parameter invalidation')
      check(engine.getTelemetry().tilesUploadedCount === uploads, 'source reuploaded')
      check(await engine.pickLayerAt(30,1,new AbortController().signal) === 'base', 'adjustment intercepted pick')

      const rows = { red: new Uint32Array(256), green:new Uint32Array(256), blue:new Uint32Array(256) }
      for (let y = 0; y < 8; y++) for (let x = 0; x < 1024; x++) {
        const [r,g,b,a] = input(x,y)
        rows.red[r]+=a; rows.green[g]+=a; rows.blue[b]+=a
      }
      const histogram = await engine.readAdjustmentHistogram('adjust-1')
      for (const channel of Object.keys(rows)) same(histogram[channel], rows[channel], channel + ' weighted')
      engine.setScene(scene([base, folded]))
      check(await engine.readAdjustmentHistogram('adjust-1') === histogram, 'input cache reuse')
      engine.setScene(scene([base, group, member]))
      check(!(await engine.readAdjustmentHistogram('adjust-1')).rgb.some(Boolean), 'isolated histogram')
      engine.setScene(scene(stack))
      const stale = engine.readAdjustmentHistogram('fold')
      const live = engine.readAdjustmentHistogram('adjust-1')
      check(!await stale && !!await live, 'switch target')
      const changed = await engine.readAdjustmentHistogram('fold')
      same(changed.red, rows.red.slice().reverse(), 'lower adjustment')
      engine.setScene(scene([base,clipped]))
      same((await engine.readAdjustmentHistogram('adjust-1')).green, rows.green, 'clip histogram')
      // A live brush alters the viewport under the adjustment, never a strict read.
      const brush = { ...base, id: 'brush', order:1, pixel_bounds:empty, manifest_root_id:undefined }
      const upper = { ...inverse, order:2 }
      engine.setActiveLayer('brush')
      engine.setScene(scene([base,brush,upper]))
      const ink = device.createTexture({ size:[8,8],format:'rgba8unorm',
        usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING })
      device.queue.writeTexture({texture:ink},new Uint8Array(8*8*4).fill(255),{bytesPerRow:32},[8,8])
      engine.updateBrushPreview('stroke','brush',false,[{x:508,y:0,texture:ink}], {x:508,y:0,width:8,height:8})
      await frame()
      const liveBrush = (await engine.readbackViewportPyramidRgba(0)).rgba
      check(liveBrush[511*4] === 0 && liveBrush[512*4] === 0, 'brush crossed boundary')
      engine.clearBrushPreview('stroke')
      ink.destroy()
      engine.setActiveLayer('fold')
      for (const zoom of [1, 0.5, 0.25]) {
        engine.setCamera({zoom, panX:0, panY:0})
        engine.setScene(scene(stack))
        await frame()
        const a = await engine.readbackViewportPyramidRgba()
        engine.setScene(scene([base,masked,stack[2]]))
        await frame()
        const b = await engine.readbackViewportPyramidRgba()
        check(a.rgba.some((v,i) => b.rgba[i] !== v), 'lower adjustment did not change mip ' + zoom)
        engine.invalidateAll()
        engine.scheduleRender()
        await frame()
        const fresh = await engine.readbackViewportPyramidRgba()
        same(fresh.rgba,b.rgba,'lower mask invalidation mip ' + zoom)
      }
      engine.setCamera({zoom:1, panX:0, panY:0})
      engine.setScene(scene(stack))
      const expected = await render(stack)
      same((await engine.renderPreviewRGBA(scene(stack),1024)).rgba,expected,'preview')
      same((await engine.sampleArea(scene(stack), {x:511,y:1,width:2,height:1},
        new AbortController().signal)),expected.slice((1024+511)*4,(1024+513)*4),'strict pick')
      same(await render(stack), expected,'repeat readback')

      // The sampler should never fetch full-res m0 for a remote fit-to-screen layer.
      const wide = { ...bounds, width:2048 }
      const tiles = Array.from({length:4}, (_,tx) => ({tx,ty:0,tile_id:'remote-' + tx}))
      manifests.set('remote',{ bounds:wide, tile_edge:512, pixel_format:'rgba8', tiles })
      const requests = []
      const originalFetch = pool.fetchAndDecodeTile
      pool.fetchAndDecodeTile = async (_, options) => {
        requests.push(options.downsampleMip)
        return { width:256,height:4,format:'rgba8',pixels:new Uint8Array(256*4*4).fill(255),fromCleanCache:true }
      }
      // The viewport and background job share the same mip.
      engine.setCamera({zoom:0.5, panX:0, panY:0})
      engine.setScene({ ...scene([{ ...base, pixel_bounds:wide, manifest_root_id:'remote' },inverse]),
        canvasWidth:wide.width })
      const sampled = await engine.readAdjustmentHistogram('adjust-1')
      check(sampled.red[255] === 1024*4*255 && requests.every(m => m === 1), 'sampled mip')
      pool.fetchAndDecodeTile = originalFetch

      engine.setScene(scene(stack))
      const losing = engine.readAdjustmentHistogram('fold')
      gpu.simulateDeviceLossForTest()
      await device.lost
      check(await losing === null, 'device lost')
      const restored = await gpu.reconnect()
      restored.device.addEventListener('uncapturederror', e => messages.push(e.error.message))
      same((await engine.readAdjustmentHistogram('fold')).red,rows.red.slice().reverse(),'restored histogram')
      same(await render(stack),expected,'restored scene')
      await restored.device.queue.onSubmittedWorkDone()

      // Materialize the five full I0 inputs only when generating comparison files.
      const outputs = {}
      if (capture) {
        const size = { ...bounds, width: 256, height: 128 }
        const pixels = new Uint8Array(256 * 128 * 4)
        for (let y=0; y<128; y++) for (let x=0; x<256; x++) {
          pixels.set(input(x, Math.floor(y / 32)), (y * 256 + x) * 4)
        }
        engine.putLocalTilePixels('i0',pixels,256,128,'rgba8')
        const photo = { ...base, manifest_root_id:'i0', pixel_bounds:size }
        manifests.set('i0', { bounds:size, tile_edge:256, pixel_format:'rgba8', tiles:[{tx:0,ty:0,tile_id:'i0'}] })
        const samples = { Curves:folded, Levels:tonal, BrightnessContrast:bc, ColorBalance:color,
          HueSaturation:layer('hue_saturation', { ...hue, master:[23,24,-5] }) }
        for (const [id, item] of Object.entries(samples)) {
          const full = { ...scene([photo, item]), canvasWidth:256, canvasHeight:128 }
          const read = async () => {
            const data = new Uint8Array(256 * 128 * 4)
            for (const y of [0,64]) data.set(await engine.readbackCompositedBand(full,y,64,256,128), y*256*4)
            return data
          }
          const first = await read()
          same(first, await read(), id + ' repeated export')
          outputs[id] = Array.from(first)
        }
      }
      // A newly exposed layer thumbnail may reuse a cached tile during
      // preview, but an uncached source read must wait until the burst ends.
      engine.setActiveLayer('fold')
      engine.setScene(scene(stack))
      await frame()
      const coldReads = []
      pool.fetchAndDecodeTile = async (_, options) => {
        coldReads.push(options.cleanCache.tileID)
        return { width:1, height:1, format:'rgba8', pixels:new Uint8Array([1,2,3,255]), fromCleanCache:true }
      }
      engine.scheduleBrushRender()
      const missing = engine.readThumbnail('cold', new AbortController().signal)
      await Promise.resolve()
      await Promise.resolve()
      check(!coldReads.length, 'drag started a cold thumbnail')
      const result = await missing
      check(coldReads.length === 1 && result.pixels[0] === 1, 'thumbnail remained suspended')
      engine.scheduleBrushRender()
      check(await engine.readThumbnail('cold', new AbortController().signal) === result, 'thumbnail hit')
      const abort = new AbortController()
      const cancel = engine.readThumbnail('cancelled', abort.signal)
      abort.abort()
      check(await cancel.then(() => false, () => true) && coldReads.length === 1, 'cancelled thumbnail remained queued')
      pool.fetchAndDecodeTile = originalFetch
      // Isolate histogram traffic from viewport streaming. One sample in
      // every third of both axes on an uncached 8192² image, never 256 reads.
      engine.detachViewport()
      const large = { x:0, y:0, width:8192, height:8192 }
      manifests.set('large', { bounds:large, tile_edge:512, pixel_format:'rgba8',
        tiles:Array.from({length:256}, (_,i) => ({tx:i%16,ty:Math.floor(i/16),tile_id:'large-' + i})) })
      const seen = new Set()
      pool.fetchAndDecodeTile = async (_, options) => {
        const id = Number(options.cleanCache.tileID.split('-')[1])
        seen.add(id)
        check(options.downsampleMip === 2, 'large histogram fetched m0')
        const pixels = new Uint8Array(128*128*4).fill(255)
        for (let i=0; i<pixels.length; i+=4) pixels[i] = id
        return { width:128, height:128, format:'rgba8', pixels, fromCleanCache:true }
      }
      engine.setScene({ ...scene([{ ...base, pixel_bounds:large, manifest_root_id:'large' },inverse]),
        canvasWidth:8192, canvasHeight:8192 })
      const stratified = await engine.readAdjustmentHistogram('adjust-1')
      check(seen.size === 9, 'expected nine sampled tiles')
      for (const y of [2,8,13]) for (const x of [2,8,13]) {
        check(stratified.red[y*16+x] === 64*64*255, 'stratum ' + [x,y])
      }
      pool.fetchAndDecodeTile = originalFetch
      return { messages, telemetry: engine.getTelemetry().peakPoolBytes, outputs }
    } finally {
      engine.dispose()
      pool.dispose()
      gpu.dispose()
    }
  }, { curve: Array.from({ length: 256 }, (_, i) => referenceCurve(i)), capture: !!process.env.I4_OUTPUT })
  assert.deepEqual([...errors, ...report.messages], [])
  if (process.env.I4_OUTPUT) {
    const { png } = await import('../../.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/ps-reference-kit/png.mjs')
    mkdirSync(process.env.I4_OUTPUT, { recursive:true })
    for (const [id, data] of Object.entries(report.outputs)) {
      const bytes = png(256, 128, Buffer.from(data))
      writeFileSync(join(process.env.I4_OUTPUT, id + '.png'), bytes)
      console.log(id, createHash('sha256').update(bytes).digest('hex'))
    }
  }
  console.log('I4 WebGPU adjustment checks passed', report.telemetry)
} finally {
  await browser?.close()
  await server.close()
}
