// cd frontend && node scripts/creative-image-brush.e2e.mjs [ps-output-dir ps-repeated-sentinel-dir]
// Exercises the actual WGSL on small fixtures. No account or document store required.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const kit = '../.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/ps-reference-kit'
const { decode } = await import('../' + kit + '/png.mjs')
const cases = JSON.parse(await readFile(join(kit, 'cases.json'))).filter(c => c.type === 'stroke')
assert.equal(cases.length, 24)
const inputs = {}
const dir = await mkdtemp('node_modules/.brush-fixtures-')
try {
  execFileSync(process.execPath, [join(kit, 'generate-inputs.mjs'), dir])
  const hashes = JSON.parse(await readFile(join(kit, 'inputs.sha256.json')))
  for (const name of ['base', 'source']) {
    const file = await readFile(join(dir, name + '.png'))
    assert.equal(createHash('sha256').update(file).digest('hex'), hashes[name])
    inputs[name] = decode(file).data
  }
} finally {
  await rm(dir, { recursive: true })
}

const [referenceDir, repeatDir] = process.argv.slice(2)
const references = new Map()
if (referenceDir || repeatDir) {
  assert.ok(referenceDir && repeatDir, 'Provide both Photoshop output and independent sentinel repeat directories')
  assert.notEqual(await realpath(referenceDir), await realpath(repeatDir), 'Independent captures required')
  const loadCapture = async (dir, id) => {
    const png = await readFile(join(dir, id + '.png'))
    const { width, height, data } = decode(png)
    assert.deepEqual([width, height], [256, 128], id)
    assert.ok(!data.equals(inputs.base), 'Photoshop action did not change the base image: ' + id)
    return { sha256: createHash('sha256').update(png).digest('hex'), data }
  }
  for (const id of JSON.parse(await readFile(join(kit, 'sentinel-cases.json')))) {
    const first = await loadCapture(referenceDir, id)
    const second = await loadCapture(repeatDir, id)
    assert.ok(first.data.equals(second.data), 'Photoshop sentinel mismatch: ' + id)
    console.log('Repeatable Photoshop sentinel', id, first.sha256, second.sha256)
  }
  for (const c of cases) references.set(c.id, await loadCapture(referenceDir, c.id))
}

const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-image-brush',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true },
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
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/brush-test', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  for (const name of Object.keys(inputs)) {
    await page.route('**/' + name, route => route.fulfill({ body: inputs[name] }))
  }
  for (const [id, output] of references) {
    await page.route('**/reference/' + id, route => route.fulfill({ body: output.data }))
  }
  await page.goto(new URL('brush-test', server.resolvedUrls.local[0]).href)
  const report = await page.evaluate(async ({ cases, compare }) => {
    const { BrushEngine, brushTileBytes, BRUSH_STROKE_BYTES } = await import('/src/creative-image/engine/brush.ts')
    const adapter = await navigator.gpu?.requestAdapter()
    if (!adapter) throw new Error('WebGPU required for brush tests')
    const device = await adapter.requestDevice()
    const messages = []
    device.addEventListener('uncapturederror', event => messages.push(event.error.message))
    const engine = new BrushEngine(device)
    function check(ok, label) {
      if (!ok) throw new Error([label, ...messages].join('\n'))
    }
    function equal(a, b, label) {
      check(a.length === b.length, label + ' length')
      const error = a.findIndex((v, i) => v !== b[i])
      check(error === -1, label + ' byte ' + error + ': ' + a[error] + ' vs ' + b[error])
    }
    const point = (x, y = 0, pressure = 1) => ({ x: x + 0.5, y: y + 0.5, pressure })
    const start = (settings = {}, options = {}) => engine.start({
      tool: 'brush', color: '#ff0000', mask: false, lockAlpha: false, ...options,
      settings: {
        size: 8, hardness: 100, opacity: 100, flow: 100, spacing: 25, smoothing: 0,
        pressureSize: false, pressureOpacity: false, exposure: 10, range: 'midtones', protectTones: true,
        ...settings,
      },
    })
    const tile = (width, height = 1, x = 0, y = 0) =>
      ({ width, height, x, y, pixels: new Uint8Array(width * height * 4) })
    async function draw(input, path, settings, options) {
      const s = start(settings, options)
      try {
        s.addTile('t', input)
        s.draw(path, true)
        return await s.read('t')
      } finally {
        s.dispose()
      }
    }

    // Exact, independently predictable values for taps, dwell, full and partial steps.
    const tap = point(2)
    const once = await draw(tile(5), [tap, tap, tap], { size: 2, flow: 50 })
    equal(once.filter((_, i) => i % 4 === 3), [0, 64, 128, 64, 0], 'single AA dab, stationary input')
    const tail = await draw(tile(20), [point(0), point(17)], { size: 8, spacing: 100, flow: 50 })
    check(tail[3] === 128 && tail[8 * 4 + 3] === 128 && tail[17 * 4 + 3] === 191, 'first, spaced and last dabs')
    const exact = await draw(tile(13), [point(0), point(12)], { size: 3, spacing: 40, flow: 50 })
    check(Math.abs(exact[12 * 4 + 3] - 178.5) <= 0.5, 'exact decimal step must not double-stamp the tail')
    const pressure = [point(4, 0, 0.8), point(5, 0, 0.1), point(4, 0, 0.1)]
    const limited = await draw(tile(10), pressure, { opacity: 50, pressureOpacity: true })
    check(limited[4 * 4 + 3] === 102, 'low pressure cannot erase earlier coverage')
    const small = await draw(tile(10), [point(4, 0, 0.25)], { pressureSize: true })
    check(small[4 * 4 + 3] === 255 && small[6 * 4 + 3] === 0, 'pressure controls diameter independently')
    const rising = await draw(tile(10), [point(0, 0, 0.25), point(8, 0, 0.75)],
      { spacing: 100, pressureSize: true, pressureOpacity: true })
    // Diameters 2, 3, 4.5 and 6. The terminal dab has half weight at x=5.
    equal([0, 2, 5, 8].map(x => rising[x * 4 + 3]), [64, 96, 167, 191], 'local pressure spacing')
    const subpixel = await draw(tile(2, 2), [{ x: 1, y: 1, pressure: 1 }], { size: 1, hardness: 0 })
    check(subpixel[3] > 0 && subpixel[3] === subpixel[15], '1px soft tap on a pixel corner')
    const soft = await draw(tile(10), [point(4)], { hardness: 0 })
    check(soft[4 * 4 + 3] === 255 && soft[6 * 4 + 3] === 128 && soft[8 * 4 + 3] === 0, 'soft round')
    const rgba = { ...tile(3), pixels: new Uint8Array([3, 5, 7, 0, 4, 6, 8, 128, 9, 11, 13, 255]),
      coverage: new Uint8Array([255, 128, 0]) }
    equal(await draw(rgba, [tap]), [255, 0, 0, 255, 172, 2, 3, 192, 9, 11, 13, 255],
      'straight alpha compositing through a feathered selection')
    equal(await draw(rgba, [tap], {}, { lockAlpha: true }),
      [3, 5, 7, 0, 130, 3, 4, 128, 9, 11, 13, 255], 'locked alpha and feathered selection')
    equal(await draw(rgba, [tap], {}, { tool: 'eraser' }),
      [3, 5, 7, 0, 4, 6, 8, 64, 9, 11, 13, 255], 'eraser preserves straight RGB')
    // edit_image_doc accepts integer percentages. A value of 1 must not
    // silently become a full erasure, including under a feathered selection.
    for (const opacity of [1, 50, 100]) {
      const pixels = new Uint8Array([3, 5, 7, 255, 4, 6, 8, 255, 9, 11, 13, 255])
      const actual = await draw({ ...rgba, pixels }, [tap], { opacity }, { tool: 'eraser' })
      for (const [i, coverage] of [255, 128, 0].entries()) {
        const expected = 255 - coverage * opacity / 100
        check(Math.abs(actual[4 * i + 3] - expected) <= 0.51, 'eraser percent ' + opacity)
      }
    }
    const mask = { ...rgba, pixels: new Uint8Array([20, 32, 64]) }
    equal(await draw(mask, [tap], {}, { mask: true }), [54, 43, 64], 'R8 foreground luminance')
    equal(await draw(mask, [tap], {}, { mask: true, tool: 'eraser', color: '#ffffff' }),
      [255, 144, 64], 'R8 background eraser')
    const maskLight = await draw(mask, [tap], { range: 'shadows', exposure: 50 }, { mask: true, tool: 'dodge' })
    check(maskLight[0] > 20 && maskLight[1] > 32 && maskLight[2] === 64, 'R8 dodge with selection')

    // The same samples cross negative document origins, seams, a backtrack and a partial tail.
    const path = [point(-38, 6, 0.3), point(229, 36, 0.9), point(441, -1, 0.2),
      point(193, 20, 0.8), point(599, 37, 1)]
    const settings = { size: 43, hardness: 35, flow: 13, opacity: 68, pressureSize: true,
      pressureOpacity: true, spacing: 17 }
    const whole = tile(593, 49, -21, -4)
    const reference = await draw(whole, path, settings)
    check(reference.some(v => v > 0), 'blank reference')
    for (const edge of [256, 512]) {
      const s = start(settings)
      const result = new Uint8Array(reference.length)
      for (let offset = 0; offset < whole.width; offset += edge) {
        const block = tile(Math.min(edge, whole.width - offset), whole.height, whole.x + offset, whole.y)
        s.addTile(String(offset), block)
        // Simulate delayed arrival of a precise source after some points have already passed.
        if (!offset) {
          s.draw(path.slice(0, 1), false, [point(52, 16)])
          s.draw(path.slice(1, 3), false)
        }
      }
      s.draw(path.slice(3, 4), false, [point(24, 0)])
      s.draw(path.slice(4), false)
      s.draw([], true)
      for (let offset = 0; offset < whole.width; offset += edge) {
        const data = await s.read(String(offset))
        const row = Math.min(edge, whole.width - offset) * 4
        for (let y = 0; y < whole.height; y++)
          result.set(data.subarray(y * row, (y + 1) * row), (y * whole.width + offset) * 4)
      }
      equal(result, reference, 'frame and tile split ' + edge)
      s.dispose()
    }

    const recovered = start(settings)
    recovered.addTile('a', whole)
    recovered.draw(path.slice(0, 2), false, [point(1, 2)])
    const realOnly = recovered.read('a')
    const compact = recovered.retireTile('a')
    const compactCheck = start(settings)
    compactCheck.addTile('retired', { ...whole, pixels: new Uint8Array(), sourceTexture: compact })
    equal(await compactCheck.read('retired'), await realOnly, 'compacting must not bake prediction')
    compactCheck.dispose()
    compact.destroy()
    recovered.draw(path.slice(2, 3), false)
    recovered.addTile('a', whole)
    recovered.draw(path.slice(3), true)
    equal(await recovered.read('a'), reference, 'evicted accumulator, return stroke')
    recovered.removeTile('a')
    recovered.addTile('a', whole)
    equal(await recovered.read('a'), reference, 'late source after pointerup')
    recovered.dispose()

    const long = Array.from({ length: 601 }, (_, i) => point(i * 5))
    const many = await draw(tile(3001), long, { size: 1 })
    check(many.every((a, i) => i % 4 !== 3 || a === 255), 'multiple input batches, no truncated path')
    equal(await draw(tile(3001), [long[0], long.at(-1)], { size: 1 }), many,
      'single segment spanning three stamp buffers')
    const decimal = { size: 7, hardness: 47, spacing: 17, flow: 57 }
    const wide = [point(-3000), point(-1000, -2), point(3000, 3)]
    const split = start(decimal)
    split.addTile('t', tile(3001, 8))
    split.draw(wide.slice(0, 2), false)
    split.draw(wide.slice(2), true)
    equal(await split.read('t'), await draw(tile(3001, 8), wide, decimal), 'fractional spacing across stamp buffers')
    split.dispose()
    const preview = start()
    preview.addTile('a', tile(40))
    preview.draw([point(1)], false, [point(35)])
    const sample = async (texture, x) => {
      const buffer = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
      const encoder = device.createCommandEncoder()
      encoder.copyTextureToBuffer({ texture, origin: [x, 0] }, { buffer }, [1, 1])
      device.queue.submit([encoder.finish()])
      await buffer.mapAsync(GPUMapMode.READ)
      const bytes = new Uint8Array(buffer.getMappedRange()).slice()
      buffer.destroy()
      return bytes
    }
    const texture = preview.texture('a')
    check((await sample(texture, 35))[3] === 255, 'predicted preview missing')
    check((await preview.read('a'))[35 * 4 + 3] === 0, 'prediction leaked into readback')
    preview.draw([point(6)], true)
    check((await sample(texture, 35))[3] === 0, 'predicted tail not restored')
    const prior = preview.read('a')
    const next = start({ opacity: 50 }, { tool: 'eraser' })
    next.addTile('a', { ...tile(40), pixels: new Uint8Array(), sourceTexture: texture })
    next.draw([point(6)], true)
    check((await next.read('a'))[6 * 4 + 3] === 128 && (await prior)[6 * 4 + 3] === 255, 'GPU handoff isolation')
    next.dispose()
    preview.dispose()

    const base = { ...tile(256, 128), pixels: new Uint8Array(await (await fetch('/base')).arrayBuffer()) }
    const source = { ...base, pixels: new Uint8Array(await (await fetch('/source')).arrayBuffer()) }
    const responses = {}
    const differences = {}
    async function compareSkin(id, skin) {
      const ps = new Uint8Array(await (await fetch('/reference/' + id)).arrayBuffer())
      check(ps.length === skin.length, id + ' wrong reference size')
      const max = [0, 0, 0, 0]
      const over = [0, 0, 0]
      const bias = [0, 0, 0, 0]
      let changed = 0
      for (let i = 0; i < skin.length; i += 4) {
        let peak = 0
        for (let c = 0; c < 4; c++) {
          const delta = skin[i + c] - ps[i + c]
          bias[c] += delta
          max[c] = Math.max(max[c], Math.abs(delta))
          peak = Math.max(peak, Math.abs(delta))
        }
        if (peak) changed++
        for (let j = 0; j < 3; j++) if (peak > 2 ** j) over[j]++
      }
      differences[id] = { max, changed, pixelsOver1_2_4: over,
        meanSignedErrorOnChangedPixels: bias.map(sum => sum / Math.max(1, changed)) }
    }
    for (const c of cases) {
      const tool = c.tool.toLowerCase()
      const config = { size: c.diameter, hardness: c.hardness, spacing: c.spacing, range: c.range.toLowerCase(),
        exposure: c.exposure, protectTones: c.protectTones }
      const points = c.path.map(([x, y]) => point(x, y))
      const skin = await draw(base, points, config, { tool })
      if (compare) await compareSkin(c.id, skin)
      const gray = await draw(base, points.map(p => ({ ...p, y: 16.5 })), config, { tool })
      const edge = await draw(source, points.map(p => ({ ...p, y: 48.5 })), config, { tool })
      for (const [bytes, input] of [[skin, base], [gray, base], [edge, source]]) {
        check(bytes.every((v, i) => i % 4 !== 3 || v === input.pixels[i]), c.id + ' alpha')
        check(bytes.some((v, i) => v !== input.pixels[i]), c.id + ' no visible change')
      }
      const mid = (16 * 256 + 128) * 4
      const delta = gray[mid] - 128
      check(tool === 'dodge' ? delta > 0 : delta < 0, c.id + ' neutral direction')
      check(gray[mid] === gray[mid + 1] && gray[mid] === gray[mid + 2], c.id + ' gray neutrality')
      responses[c.id] = [32, 128, 215].map(x => gray[(16 * 256 + x) * 4] - x)
      if (c.protectTones) {
        const plain = await draw(base, points, { ...config, protectTones: false }, { tool })
        check(plain.some((v, i) => v !== skin[i]), c.id + ' protect tones switch')
      }
    }
    for (const tool of ['dodge', 'burn']) {
      const [dark, mid, light] = ['Shadows', 'Midtones', 'Highlights'].map(range => {
        const id = (tool === 'dodge' ? 'Dodge-' : 'Burn-') + range
        const high = responses[id + '-50-1'].map(Math.abs)
        const low = responses[id + '-15-1'].map(Math.abs)
        check(high[1] > low[1], id + ' exposure progression')
        return high
      })
      check(dark[0] > mid[0] && mid[1] > dark[1] && mid[1] > light[1] && light[2] > mid[2],
        tool + ' tonal ranges')
      equal(await draw(base, [point(128, 16)], { exposure: 0 }, { tool }), base.pixels, tool + ' zero exposure')
      const changed = await draw(rgba, [tap], {}, { tool })
      check(changed.every((v, i) => (i >= 4 && i < 7) || v === rgba.pixels[i]),
        tool + ' transparent RGB, alpha and selection')
    }
    // Queue-completion timings only. A fresh accumulator prevents repeated
    // sweeps from saturating and hiding work in the last samples.
    const dense = { size: 512, spacing: 1, flow: 20, hardness: 0 }
    const block = tile(512, 512)
    const timings = []
    for (let i = 0; i < 9; i++) {
      const big = start(dense)
      big.addTile('b', block)
      check(big.bytes === BRUSH_STROKE_BYTES + brushTileBytes(512, 512), 'tile memory accounting')
      await device.queue.onSubmittedWorkDone()
      const before = performance.now()
      big.draw([point(0, 256), point(511, 256)], true)
      await device.queue.onSubmittedWorkDone()
      if (i > 0) timings.push(performance.now() - before)
      check((await big.read('b'))[(256 * 512 + 256) * 4 + 3] > 0, 'dense 512px stroke')
      big.dispose()
      check(big.bytes === 0, 'GPU resources retained after dispose')
    }
    const overflow = await draw(block, [point(-5400, 256), point(511, 256)], dense)
    check(overflow[(256 * 512 + 511) * 4 + 3] > 0, 'dense stroke resumed beyond 1024 stamps')
    await device.queue.onSubmittedWorkDone()
    device.destroy()
    return { messages, responses, timings, adapter: adapter.info.vendor, differences }
  }, { cases, compare: references.size > 0 })
  assert.deepEqual(errors, [])
  assert.deepEqual(report.messages, [])
  console.log('WebGPU brush regression passed', JSON.stringify(report))
  if (references.size) {
    console.log('Reference PNG SHA-256', Object.fromEntries([...references].map(([id, ref]) => [id, ref.sha256])))
    console.log('Raw Photoshop deltas only. No tolerance applied. Physical pen not tested.')
  } else {
    console.log('I0 internal consistency only. Photoshop 2026 calibration and physical pen not tested.')
  }
} finally {
  await browser?.close()
  await server.close()
}
