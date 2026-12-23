// Small real-WebGPU regression suite. Run in frontend with node scripts/creative-image-coverage.e2e.mjs.
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import assert from 'node:assert/strict'

const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-image-coverage',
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
  await page.route('**/coverage-test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<canvas width="1024" height="8"></canvas>' }),
  )
  await page.goto(new URL('coverage-test', server.resolvedUrls.local[0]).href)
  const report = await page.evaluate(async () => {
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
      accountID: 'coverage-test',
      resolveTickets: () => {
        throw new Error('fixture requested an external tile')
      },
    })
    try {
      const bounds = { x: 0, y: 0, width: 1024, height: 8 }
      const manifests = new Map()
      const seed = (id, bytes, mask = false) => {
        const pixel_format = mask ? 'r8' : 'rgba8'
        const pixels = new Uint8Array(512 * 8 * bytes.length)
        for (let i = 0; i < pixels.length; i += bytes.length) pixels.set(bytes, i)
        engine.putLocalTilePixels(id, pixels, 512, 8, pixel_format)
        manifests.set(id, {
          bounds,
          tile_edge: 512,
          pixel_format,
          tiles: [0, 1].slice(0, mask ? 1 : 2).map((tx) => ({ tx, ty: 0, tile_id: id })),
        })
      }
      seed('red', [255, 0, 0, 128])
      seed('green', [0, 255, 0, 255])
      seed('blue', [0, 0, 255, 255])
      seed('black', [0], true)
      const mask = { enabled: true, density: 1, feather: 0, default_fill: 'white', manifest_root_id: 'black' }
      const layer = (id, order, attrs) => ({
        id,
        kind: 'pixel',
        pixel_bounds: bounds,
        offset_x: 0,
        offset_y: 0,
        order,
        parent_id: null,
        manifest_root_id: id,
        visible: true,
        opacity: 1,
        fill_opacity: 1,
        blend_mode: 'normal',
        ...attrs,
      })
      let revisionEpoch = 0
      // Compare actual 4x/8x cards across a tile seam, odd edges, alpha
      // and mask feather. Only the reference scene has its full-size bytes.
      const { downsampleR8ToMip, downsampleRgbaToMip } = await import('/src/creative-image/workers/mip.ts')
      const previewBounds = { x:0, y:0, width:1019, height:257 }
      const previewScene = async cached => {
        const roots = new Map()
        for (const format of ['rgba8','r8']) {
          const tiles = []
          for (let tx=0;tx<2;tx++) {
            const tileID = 'preview-' + cached + format + tx
            const width = tx ? 507 : 512
            const bytes = Uint8Array.from({ length:width*257*(format==='r8'?1:4) },
              (_,i)=>(i*233+(i>>2)+tx*37)&255)
            if (cached) {
              const ds = format==='r8'?downsampleR8ToMip:downsampleRgbaToMip
              const card = ds(bytes,width,257,2)
              pool.cacheViewportMip({accountID:'coverage-test',tileID,mip:2},card.pixels,card.width,card.height,format)
              // Same single worker. Wait for the previous write to finish.
              await pool.fetchAndDecodeTile(null,{ cleanCache:{accountID:'coverage-test',tileID},downsampleMip:2 })
            } else engine.putLocalTilePixels(tileID,bytes,width,257,format)
            tiles.push({tx,ty:0,tile_id:tileID})
          }
          roots.set(format,{bounds:previewBounds,tile_edge:512,pixel_format:format,tiles})
        }
        const layer0 = layer('rgba8',0,{pixel_bounds:previewBounds,
          mask:{ ...mask, manifest_root_id:'r8', feather:6, density:.82 }})
        return { revisionEpoch:++revisionEpoch,canvasWidth:1019,canvasHeight:257,layers:[layer0],manifests:roots }
      }
      const exact = await previewScene(false), compact = await previewScene(true)
      for (const edge of [250,120]) {
        const ref = await engine.renderPreviewRGBA(exact,edge)
        const got = await engine.renderPreviewRGBA(compact,edge)
        if (!ref.rgba.some(v=>v) || ref.rgba.length!==got.rgba.length || ref.rgba.some((v,i)=>v!==got.rgba[i]))
          throw new Error('Compact preview did not match original pixels at edge '+edge)
      }
      const exported = await engine.readbackCompositedBand(compact,0,63,250,63)
        .then(()=>true, e=>!String(e).includes('fixture requested an external tile'))
      if (exported) throw new Error('Exact export incorrectly read the compact preview')
      const render = async (layers) => {
        const scene = { revisionEpoch: ++revisionEpoch, canvasWidth: 1024, canvasHeight: 8, layers, manifests }
        engine.setScene(scene)
        const rgba = await engine.readbackCompositedBand(scene, 0, 8, 1024, 8)
        const pixel = (x) => [...rgba.slice((3072 + x) * 4, (3072 + x) * 4 + 4)]
        return { scene, rgba, pixel }
      }
      const pick = (x) => engine.pickLayerAt(x, 3, new AbortController().signal)
      const transparent = await render([
        layer('green', 0, { mask: { ...mask, manifest_root_id: undefined, default_fill: 'black', density: 0 } }),
      ])
      const base = layer('red', 0, { mask })
      const second = layer('green', 1, { clipped: true })
      const top = layer('blue', 2, { clipped: true })
      const clips = await render([base, second, top])
      const picks = [await pick(511), await pick(512)]
      const hidden = await render([{ ...base, visible: false }, second, top])
      const hiddenPick = await pick(512)
      const group = layer('group', 1, {
        kind: 'group',
        manifest_root_id: undefined,
        blend_mode: 'pass_through',
        mask: { ...mask, density: 0.5 },
      })
      const pass = await render([
        layer('green', 0),
        group,
        layer('blue', 0, { parent_id: 'group', blend_mode: 'multiply' }),
      ])
      const groupedClips = await render([
        layer('green', 0),
        { ...group, mask },
        layer('red', 0, { parent_id: 'group' }),
        top,
      ])
      const groupPicks = [await pick(511), await pick(512)]
      const shifted = await render([layer('green', 0, { offset_x: -2, mask })])
      const shiftedPicks = [await pick(509), await pick(510)]
      const feather = await render([layer('green', 0, { mask: { ...mask, feather: 1 } })])
      // The footprint crosses the 512 px boundary and needs feathered pixels from both sides.
      const area = await engine.sampleArea(feather.scene,
        { x: 510, y: 2, width: 5, height: 5 }, new AbortController().signal)
      const areaMatches = area.length === 100 && area.every((v, i) =>
        v === feather.rgba[((2 + Math.floor(i / 20)) * 1024 + 510) * 4 + i % 20])
      const bands = new Uint8Array(1024 * 8 * 4)
      for (let y = 0; y < 8; y++)
        bands.set(await engine.readbackCompositedBand(feather.scene, y, 1, 1024, 8), y * 1024 * 4)
      const picksBlur = [await pick(500), await pick(511)]
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const viewport = await engine.readbackViewportPyramidRgba(0)
      const transformed = await engine.commitMaskTransform(
        base,
        manifests.get('black'),
        { pivotX: 0, pivotY: 0, scaleX: 1, scaleY: 1, tx: 5, ty: -4, rotationRad: 0 },
        'white',
      )
      const extreme = await render([layer('green', 0, { mask: { ...mask, feather: 250 } })])
      const solid = {
        width: 3,
        height: 1,
        x: 0,
        y: 0,
        mask: false,
        opacity: 1,
        lockAlpha: true,
        color: '#ff0000',
        pixels: new Uint8Array([1, 2, 3, 0, 0, 0, 255, 128, 4, 5, 6, 255]),
        coverage: new Uint8Array([255, 128, 0]),
      }
      const half = await engine.colorTile({ ...solid, opacity: 0.5, lockAlpha: false })
      if (Math.abs(half[3] - 127.5) > 0.51 || half[11] !== 255 || half[8] !== 4)
        throw new Error('half-opacity fill or protected pixel changed')
      const locked = await engine.colorTile(solid)
      const inverted = await engine.colorTile({ ...solid, invert: true })
      const maskInverted = await engine.colorTile({
        ...solid, mask: true, invert: true, pixels: new Uint8Array([25, 255, 13]),
      })
      const twice = await engine.colorTile({
        ...solid, invert: true, coverage: new Uint8Array([255, 255, 255]),
        pixels: await engine.colorTile({ ...solid, invert: true, coverage: new Uint8Array([255, 255, 255]) }),
      })
      const normal = await engine.colorTile({ ...solid, lockAlpha: false })
      const gray = await engine.colorTile({ ...solid, mask: true, pixels: new Uint8Array([0, 255, 13]) })
      const gradient = {
        kind: 'linear',
        start: { x: -0.5, y: 0.5 },
        end: { x: 10.5, y: 0.5 },
        reverse: false,
        dither: true,
        colors: [
          { at: 0, color: '#000000' },
          { at: 0.5, color: '#ff0000' },
          { at: 1, color: '#ffffff' },
        ],
        alphas: [
          { at: 0, opacity: 1 },
          { at: 1, opacity: 1 },
        ],
      }
      const fill = (x, width, details = gradient) =>
        engine.colorTile({
          gradient: details,
          x,
          y: 0,
          width,
          height: 1,
          lockAlpha: false,
          mask: false,
          opacity: 1,
          pixels: new Uint8Array(width * 4),
          coverage: new Uint8Array(width).fill(255),
        })
      const row = await fill(-1, 12)
      const pieces = [...(await fill(-1, 5)), ...(await fill(4, 7))]
      const radial = await fill(-1, 12, { ...gradient, kind: 'radial', reverse: true })
      const alpha = await fill(5, 1, {
        ...gradient,
        dither: false,
        end: { x: 11.5, y: 0.5 },
        alphas: [
          { at: 0, opacity: 0 },
          { at: 1, opacity: 1 },
        ],
      })
      // A provisional brush face must be composited under its clips and mask,
      // but never appear in the strict sampler or an export.
      const strokeScene = await render([layer('green', 0), layer('red', 1, {
        manifest_root_id: undefined, pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
      }), layer('blue', 2, { clipped: true })])
      engine.setActiveLayer('red')
      engine.setCamera({ zoom: 1, panX: 0, panY: 0 })
      const tex = device.createTexture({ size: [8, 8], format: 'rgba8unorm',
        usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING })
      device.queue.writeTexture({ texture: tex }, new Uint8Array(8 * 8 * 4).fill(255), { bytesPerRow: 32 }, [8, 8])
      const region = { x: 508, y: 0, width: 8, height: 8 }
      const preview = async (x) => {
        await new Promise(requestAnimationFrame)
        const view = await engine.readbackViewportPyramidRgba()
        const i = ((3 - view.region.y) * view.width + x - view.region.x) * 4
        return [...view.rgba.slice(i, i + 4)]
      }
      engine.updateBrushPreview('test', 'red', false, [{ x: 508, y: 0, texture: tex }], region)
      const held = [await preview(511), await preview(512)]
      const sampled = await engine.sampleArea(strokeScene.scene,
        { x: 512, y: 3, width: 1, height: 1 }, new AbortController().signal)
      engine.clearBrushPreview('test')
      const cleared = await preview(511)
      const paintedMask = layer('green', 0, {mask:{...mask, manifest_root_id:undefined,default_fill:'black'}})
      await render([paintedMask])
      engine.updateBrushPreview('mask', 'green', true, [{ x: 508, y: 0, texture: tex }], region)
      const revealed = await preview(512)
      engine.clearBrushPreview('mask')
      const concealed = await preview(512)
      tex.destroy()
      const copy = await engine.readRawTile('black')
      copy.pixels[0] = 255
      return {
        areaMatches,
        stroke: {held, sampled: [...sampled], cleared, revealed, concealed},
        groupedClips: [groupedClips.pixel(511), groupedClips.pixel(512)],
        groupPicks,
        shifted: [shifted.pixel(509)[3], shifted.pixel(510)[3]],
        shiftedPicks,
        inverted: [...inverted], maskInverted: [...maskInverted], twice: [...twice],
        locked: [...locked],
        normal: [...normal],
        gray: [...gray],
        alpha: [...alpha],
        consistent: row.every((v, i) => v === pieces[i]),
        endpoints: [...row.slice(0, 4), ...row.slice(-4), ...radial.slice(0, 4), ...radial.slice(-4)],
        messages,
        transparent: transparent.pixel(0),
        left: clips.pixel(511),
        right: clips.pixel(512),
        picks,
        hidden: hidden.pixel(512)[3],
        hiddenPick,
        pass: [pass.pixel(511), pass.pixel(512)],
        blur: [feather.pixel(511)[3], feather.pixel(512)[3]],
        picksBlur,
        bandsMatch: bands.every((v, i) => v === feather.rgba[i]),
        viewportMatches: viewport?.rgba.length === bands.length && viewport.rgba.every((v, i) => v === bands[i]),
        transformed: [transformed.bounds, transformed.tiles.length, transformed.tiles[0]?.pixels.length],
        maxFeather: extreme.pixel(511)[3],
        raw: (await engine.readRawTile('black')).pixels[0],
      }
    } finally {
      engine.dispose()
      pool.dispose()
      gpu.dispose()
    }
  })
  console.log(report)
  assert.deepEqual([...errors, ...report.messages], [])
  assert.deepEqual(report.inverted, [1, 2, 3, 0, 128, 128, 127, 128, 4, 5, 6, 255])
  assert.deepEqual(report.maskInverted, [230, 127, 13])
  assert.deepEqual(report.twice, [1, 2, 3, 0, 0, 0, 255, 128, 4, 5, 6, 255])
  assert.deepEqual(report.transparent, [0, 255, 0, 255])
  assert.equal(report.left[3], 0)
  assert.deepEqual(report.right, [0, 0, 255, 128])
  assert.deepEqual(report.picks, [null, 'blue'])
  assert.equal(report.hidden, 0)
  assert.equal(report.hiddenPick, null)
  assert.deepEqual(report.pass, [
    [0, 128, 0, 255],
    [0, 0, 0, 255],
  ])
  assert.ok(report.blur[0] > 0 && report.blur[0] < 128 && report.blur[1] > 128 && report.blur[1] < 255)
  assert.ok(report.areaMatches)
  assert.deepEqual(report.stroke, {
    held: [[0,0,255,255],[0,0,255,255]], sampled: [0,255,0,255],
    cleared: [0,255,0,255], revealed: [0,255,0,255], concealed: [0,255,0,0],
  })
  assert.deepEqual(report.groupedClips, [
    [0, 255, 0, 255],
    [0, 127, 128, 255],
  ])
  assert.deepEqual(report.groupPicks, ['green', 'blue'])
  assert.deepEqual(report.shifted, [0, 255])
  assert.deepEqual(report.shiftedPicks, [null, 'green'])
  assert.deepEqual(report.picksBlur, [null, 'green'])
  assert.ok(report.bandsMatch && report.viewportMatches)
  assert.deepEqual(report.transformed, [{ x: 5, y: -4, width: 1024, height: 8 }, 1, 4096])
  assert.ok(report.maxFeather >= 250)
  assert.equal(report.raw, 0)
  assert.deepEqual(report.locked, [1, 2, 3, 0, 128, 0, 127, 128, 4, 5, 6, 255])
  assert.deepEqual(report.normal, [255, 0, 0, 255, 170, 0, 85, 192, 4, 5, 6, 255])
  assert.deepEqual(report.gray, [54, 154, 13])
  assert.deepEqual(report.alpha, [255, 0, 0, 128])
  assert.equal(report.consistent, true)
  // Optional AC-7 probe with 5 distinct source blocks from the frozen Orion fixture.
  // Only the receipt is simulated. Count encoding, hashing and durable OPFS writes.
  if (process.env.I2_OUTBOX_BENCH) {
    const file = await open(join(process.env.I0_PHOTO_CACHE_DIR, 'orion-8192x8192.rgba'), 'r')
    const pixels = Buffer.alloc(512 * 512 * 4 * 5)
    try {
      for (let y = 0; y < 512; y++) {
        const size = 512 * 5 * 4
        const row = await file.read(pixels, y * size, size, ((3584 + y) * 8192 + 2560) * 4)
        assert.equal(row.bytesRead, size)
      }
    } finally {
      await file.close()
    }
    await page.route('**/outbox-source', route => route.fulfill({ body: pixels }))
    await page.route('**/outbox-receipt', route => {
      const hashes = route.request().postDataJSON()
      assert.equal(new Set(hashes).size, 5)
      assert.ok(hashes.every(hash => /^[0-9a-f]{64}$/.test(hash)))
      return route.fulfill({ json: { accepted: hashes.length } })
    })
    const timing = await page.evaluate(async () => {
      const { TileWorkerPool } = await import('/src/creative-image/workers/pool.ts')
      const { ImageGpuDevice } = await import('/src/creative-image/engine/device.ts')
      const gpu = new ImageGpuDevice()
      const { budget } = await gpu.initialize('auto')
      const pool = new TileWorkerPool(budget.workerCount)
      const samples = []
      const src = new Uint8Array(await (await fetch('/outbox-source')).arrayBuffer())
      const blocks = Array.from({ length: 5 }, (_, i) => {
        const block = new Uint8Array(512 * 512 * 4)
        for (let y = 0; y < 512; y++) {
          const start = (y * 5 + i) * 512 * 4
          block.set(src.subarray(start, start + 512 * 4), y * 512 * 4)
        }
        return block
      })
      try {
        for (let n = 0; n < 21; n++) {
          const operationID = crypto.randomUUID()
          const start = performance.now()
          const hashes = await Promise.all(blocks.map(async (block, i) => {
            block[n * 4] ^= 255
            const { sha256 } = await pool.encodeTile(block, 512, 512, 'rgba8', {
              accountID: 'probe', documentID: 'fixture', tabSessionID: 'a', operationID, tileKey: i + '_0',
            })
            return sha256
          }))
          const ack = await fetch('/outbox-receipt', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(hashes),
          })
          if ((await ack.json()).accepted !== 5) throw new Error('missing simulated ACK')
          if (n > 0) samples.push(performance.now() - start)
          await pool.deleteOpfsOperation('probe', 'fixture', 'a', operationID)
        }
        return { workers: pool.workerCount, samples, p95: [...samples].sort((a, b) => a - b)[18] }
      } finally {
        pool.dispose()
        gpu.dispose()
      }
    })
    console.log('Five-block outbox', JSON.stringify(timing))
    assert.ok(timing.p95 <= 100, '5-block outbox exceeded 100 ms')
  }
  assert.deepEqual(report.endpoints, [0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255])
} finally {
  await browser?.close()
  await server.close()
}
