// Production-bundle & real-GPU E2E acceptance suite for I1 (image-document-shell).
// Serves built assets from the real Go `webui-sync` server (`CREATIVE_EDITOR_URL`,
// e.g. http://127.0.0.1:<port>) so JS chunks, ES Module Workers, and WASM codecs
// are verified end-to-end with zero dev-server shortcuts, while a real loopback
// HTTP tile server delivers unique LTI1-encoded tiles for multi-tile benchmarks
// and Low-tier 256 MiB > 192 MiB striped export verification.
import assert from 'node:assert/strict'
import { limitedImportUpload, measureClientEncoding, sampleImportMemory, verifyImportPixels } from './creative-image-import-bench.mjs'
import { forwardPlacementOriginal, runProgressivePlacement } from './creative-image-progressive.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'
import { chromium } from 'playwright'
import { crc32 } from '../src/creative-image/workers/lti1.ts'
import { StreamingPngEncoder } from '../src/creative-image/workers/pngCodec.ts'
import { LTI1_HEADER_SIZE, LTI1_MAGIC, LTI1_VERSION } from '../src/creative-image/workers/protocol.ts'

// Fast native zlib LTI1 encoder (100% valid LTI1 v1 24B LE header + CRC-32 + RFC 1950 zlib stream)
// using Node's native C++ zlib at level 0 (stored blocks with Adler-32; ~0.25ms/tile for 5,000+ tile benchmarks).
function encodeLti1NativeFast(pixels, width, height, format = 'rgba8', level = 0) {
  const compressed = deflateSync(pixels, { level })
  const wire = Buffer.allocUnsafe(LTI1_HEADER_SIZE + compressed.byteLength)
  wire[0] = LTI1_MAGIC[0]
  wire[1] = LTI1_MAGIC[1]
  wire[2] = LTI1_MAGIC[2]
  wire[3] = LTI1_MAGIC[3]
  wire[4] = LTI1_VERSION
  wire[5] = format === 'rgba8' ? 1 : 2
  wire[6] = 1
  wire[7] = 0
  wire.writeUInt16LE(width, 8)
  wire.writeUInt16LE(height, 10)
  wire.writeUInt32LE(pixels.byteLength, 12)
  wire.writeUInt32LE(compressed.byteLength, 16)
  wire.writeUInt32LE(crc32(wire.subarray(0, 20)), 20)
  compressed.copy(wire, LTI1_HEADER_SIZE)
  return wire
}

const collaboration = process.env.I5_BENCH
const baseURL = process.env.CREATIVE_EDITOR_URL ?? 'http://127.0.0.1:18080'
const screenshotDir = process.env.SCREENSHOT_DIR ?? ''
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

async function layerMenuItem(editor, name) {
  const menu = editor.locator('[data-layer-menu]')
  if (!await menu.count()) await editor.getByRole('button', { name:'图层操作', exact:true }).click()
  return menu.getByRole('menuitem', { name, exact:true })
}

async function commitNumber(field, value) {
  await field.fill(String(value))
  await field.press('Enter')
}

async function shot(page, name) {
  if (!screenshotDir) return
  await page.screenshot({ path: join(screenshotDir, name), fullPage: false })
}

// Run on the first saved layer at fit zoom. None of the previews may write a revision.
async function checkEditGestures(page, frame) {
  const bar = page.locator('.cc-image-optionsbar')
  const button = (name) => bar.getByRole('button', { name, exact: true })
  const transform = page.locator('.cc-image-transform-box')
  const crop = page.locator('.cc-image-crop-box')
  const canvas = page.locator('.cc-image-canvas-frame')
  const near = (a, b) => assert.ok(Math.abs(a - b) < 2, `${a} should be near ${b}`)
  const centre = (b) => [b.x + b.width / 2, b.y + b.height / 2]
  const drag = async ([x, y], dx, dy, modifier) => {
    if (modifier) await page.keyboard.down(modifier)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 5 })
    await page.mouse.up()
    if (modifier) await page.keyboard.up(modifier)
  }
  const point = async (box, h) => centre(await box.locator(`[data-handle="${h}"]`).boundingBox())
  await page.keyboard.press('Shift+t')
  await transform.waitFor()
  assert.equal(await transform.locator('[data-handle]').count(), 8)
  await drag(await point(transform, 'nw'), 100, 75)
  const scaled = await transform.boundingBox()
  near(scaled.width, frame.width - 100)
  near(scaled.height, frame.height - 75)
  near(scaled.x + scaled.width, frame.x + frame.width)
  near(scaled.y + scaled.height, frame.y + frame.height)
  await drag(await point(transform, 'e'), -40, 10, 'Shift')
  const stretched = await transform.boundingBox()
  near(stretched.height, scaled.height)
  near(stretched.width, scaled.width - 40)
  await drag(await point(transform, 's'), 0, -40, 'Alt')
  const centred = await transform.boundingBox()
  near(centred.height, stretched.height - 80)
  centre(centred).forEach((n, i) => near(n, centre(stretched)[i]))
  await button('重置变换').click()
  const [ex, ey] = await point(transform, 'e')
  await page.mouse.move(ex, ey)
  await page.mouse.down()
  await page.mouse.move(ex - 80, ey)
  near((await transform.boundingBox()).height, frame.height - 60)
  await page.keyboard.down('Shift')
  near((await transform.boundingBox()).height, frame.height)
  await page.keyboard.down('Alt')
  near((await transform.boundingBox()).width, frame.width - 160)
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await page.keyboard.up('Shift')
  await button('重置变换').click()
  const [cx, cy] = centre(frame)
  const r = frame.height / 2 + 20
  await drag([cx, cy - r], r * 0.52, r * 0.14, 'Shift')
  assert.equal(await bar.getByLabel('旋转角度').inputValue(), '30')
  await shot(page, 'gestures-rotate.png')

  // Moving and rotating the layer must not leave the cursor centred on the
  // canvas or apply the layer angle twice. Read the actual hit target's CSS.
  await bar.getByLabel('缩放百分比').fill('45')
  await drag([cx, cy], 85, -46)
  const [mx, my] = centre(await transform.boundingBox())
  const radius = Math.hypot(frame.width, frame.height) * 0.225 + 25
  const hoverAngle = async (angle) => {
    const rad = angle * Math.PI / 180
    const x = Math.round(mx + radius * Math.sin(rad))
    const y = Math.round(my - radius * Math.cos(rad))
    await page.mouse.move(x, y)
    await page.waitForFunction(({ x, y, angle }) => {
      const cursor = getComputedStyle(document.elementFromPoint(x, y)).cursor
      return decodeURIComponent(cursor).includes(`rotate(${angle} 14 14)`)
    }, { x, y, angle }, { timeout: 2000 })
  }
  for (const angle of [0, 45, 90, 135, 180, 225, 270, 315]) await hoverAngle(angle)
  await hoverAngle(0)
  await page.mouse.down()
  await hoverAngle(90)
  await page.mouse.up()
  await page.mouse.move(mx, my)
  assert.equal(await transform.evaluate((el) => getComputedStyle(el).cursor), 'move')
  await button('重置变换').click()
  await page.keyboard.press('Shift+ArrowRight')
  near((await transform.boundingBox()).x, frame.x + 10 * frame.width / 1600)
  await button('保持宽高比').click()
  await bar.getByLabel('高度百分比').fill('65')
  near((await transform.boundingBox()).width, frame.width)
  await button('保持宽高比').click()
  await bar.getByLabel('缩放百分比').fill('1')
  const small = await transform.boundingBox()
  await drag(centre(small), -20, 10)
  near((await transform.boundingBox()).x, small.x - 20)
  await bar.getByLabel('旋转角度').fill('-12.5')
  await page.keyboard.press('Escape')
  await transform.waitFor({ state: 'detached' })

  await page.keyboard.press('c')
  await crop.waitFor()
  assert.equal(await crop.locator('[data-handle]').count(), 8)
  await drag([cx - 200, cy - 130], 400, 260)
  const drawn = await crop.boundingBox()
  near(drawn.width, 400)
  near(drawn.height, 260)
  await drag(centre(drawn), 35, -18)
  const fixed = await crop.boundingBox()
  near(fixed.x, drawn.x)
  near(fixed.y, drawn.y)
  near((await canvas.boundingBox()).x, frame.x + 35)
  near((await canvas.boundingBox()).y, frame.y - 18)
  await drag(await point(crop, 'n'), 0, 30)
  near((await crop.boundingBox()).height, drawn.height - 30)
  await page.keyboard.press('o')
  for (const guide of ['grid', 'diagonal', 'golden', 'none', 'thirds']) {
    assert.equal(await crop.locator('.cc-image-crop-grid').count(), guide === 'none' ? 0 : 1)
    if (guide !== 'none') assert.equal(await crop.locator('.cc-image-crop-grid').getAttribute('data-guide'), guide)
    if (guide !== 'thirds') await page.keyboard.press('o')
  }
  await button('重置裁切').click()
  near((await canvas.boundingBox()).x, frame.x)
  await bar.getByLabel('比例宽度').fill('7')
  await bar.getByLabel('比例高度').fill('5')
  const custom = await crop.boundingBox()
  near(custom.height, custom.width * 5 / 7)
  await button('清除').click()
  assert.equal(await bar.getByLabel('比例宽度').inputValue(), '')
  near((await crop.boundingBox()).height, custom.height)
  await button('重置裁切').click()
  await bar.getByLabel('裁切比例').click()
  await page.getByRole('option', { name: '16:9', exact: true }).click()
  await drag(await point(crop, 'sw'), 80, -45)
  const wide = await crop.boundingBox()
  near(wide.height, wide.width * 9 / 16)
  await shot(page, 'gestures-crop.png')
  await button('交换宽高').click()
  const portrait = await crop.boundingBox()
  near(portrait.width, wide.height)
  near(portrait.height, wide.width)
  await button('交换宽高').click()
  near((await crop.boundingBox()).y, wide.y)
  await page.keyboard.press('Escape')
  await crop.waitFor({ state: 'detached' })
  near((await canvas.boundingBox()).y, frame.y)
}

// ── Real Loopback HTTP Tile & Coarse Preview Server (unique LTI1 per tile) ──
const tileWireCache = new Map()
const coarsePreviewPng = (() => {
  const w = 320
  const h = 214
  const rgba = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      rgba[i] = (32 + ((x * 180) / w)) | 0
      rgba[i + 1] = (44 + ((y * 140) / h)) | 0
      rgba[i + 2] = (72 + (((x + y) * 90) / (w + h))) | 0
      rgba[i + 3] = 255
    }
  }
  const enc = new StreamingPngEncoder(w, h, 4 * 1024 * 1024, 1)
  enc.pushStrip(rgba, h)
  return Buffer.from(enc.finish())
})()

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '../..')
const i0FixturesDir = join(
  repoRoot,
  '.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/fixtures',
)
const realPhotosMeta = JSON.parse(readFileSync(join(i0FixturesDir, 'real-photos.json'), 'utf8'))
const fronalpstockMeta = realPhotosMeta.samples.find((s) => s.name === 'fronalpstock')
const orionMeta = realPhotosMeta.samples.find((s) => s.name === 'orion')
assert.ok(fronalpstockMeta && orionMeta, 'real-photos.json must contain fronalpstock and orion samples')

const EXPECTED_FRONALPSTOCK_9504_SHA = fronalpstockMeta.targets['9504x6336']
const EXPECTED_ORION_8192_SHA = orionMeta.targets['8192x8192']

async function ensureI0FrozenPhotoCache() {
  const candidates = [
    process.env.I0_PHOTO_CACHE_DIR,
    join(repoRoot, '.stitch/cache/i0-photos'),
    join(tmpdir(), 'creative-image-i0-photos'),
  ].filter(Boolean)
  const requiredFiles = ['fronalpstock-9504x6336.rgba', 'orion-8192x8192.rgba']
  for (const dir of candidates) {
    if (requiredFiles.every((f) => existsSync(join(dir, f)))) {
      return dir
    }
  }
  if (collaboration) throw new Error('I5 仅允许本机缓存的 I0 样片，请设置 I0_PHOTO_CACHE_DIR')
  const cacheDir = process.env.I0_PHOTO_CACHE_DIR || join(tmpdir(), 'creative-image-i0-photos')
  mkdirSync(cacheDir, { recursive: true })
  for (const sample of [fronalpstockMeta, orionMeta]) {
    const jpgPath = join(cacheDir, `${sample.name}.jpg`)
    if (!existsSync(jpgPath)) {
      const res = await fetch(sample.download)
      if (!res.ok) {
        throw new Error(`Failed to download I0 photo ${sample.name} (${res.status})`)
      }
      const bytes = Buffer.from(await res.arrayBuffer())
      const gotSha = createHash('sha256').update(bytes).digest('hex')
      assert.equal(gotSha, sample.sha256, `Downloaded ${sample.name}.jpg SHA-256 mismatch`)
      writeFileSync(jpgPath, bytes)
    }
  }
  execFileSync('python3', [join(i0FixturesDir, 'photos.py'), cacheDir, '--raw'], { stdio: 'inherit' })
  for (const f of requiredFiles) {
    assert.ok(existsSync(join(cacheDir, f)), `Missing generated I0 frozen RGBA fixture: ${f}`)
  }
  return cacheDir
}

// I1_IMPORT_ONLY=1 runs the small synthetic drag/drop suite without downloading I0 originals.
const importOnly = process.env.I1_IMPORT_ONLY === '1'
const i0PhotoCacheDir = importOnly ? '' : await ensureI0FrozenPhotoCache()
const i0RawPhotos = importOnly ? {} : {
  '60mp': {
    name: 'fronalpstock',
    width: 9504,
    height: 6336,
    expectedSha256: EXPECTED_FRONALPSTOCK_9504_SHA,
    path: join(i0PhotoCacheDir, 'fronalpstock-9504x6336.rgba'),
    fd: openSync(join(i0PhotoCacheDir, 'fronalpstock-9504x6336.rgba'), 'r'),
  },
  '67mp': {
    name: 'orion',
    width: 8192,
    height: 8192,
    expectedSha256: EXPECTED_ORION_8192_SHA,
    path: join(i0PhotoCacheDir, 'orion-8192x8192.rgba'),
    fd: openSync(join(i0PhotoCacheDir, 'orion-8192x8192.rgba'), 'r'),
  },
}

function readI0TileRgba(tag, layer, tx, ty, w, h) {
  const src = i0RawPhotos[tag]
  const px = Buffer.allocUnsafe(w * h * 4)
  if (layer === 1) {
    // Matches I0 fixtures/generate.mjs: layer 1 is neutral 50% gray (soft_light)
    px.fill(Buffer.from([128, 128, 128, 255]))
    return px
  }
  const left = tx * 512
  const top = ty * 512
  const shiftX = (layer * 11) % src.width
  const shiftY = (layer * 7) % src.height
  for (let y = 0; y < h; y++) {
    const sy = (top + y + shiftY) % src.height
    let x = 0
    while (x < w) {
      const sx = (left + x + shiftX) % src.width
      const runPx = Math.min(w - x, src.width - sx)
      const bytes = runPx * 4
      const dstOff = (y * w + x) * 4
      const fileOff = (sy * src.width + sx) * 4
      const n = readSync(src.fd, px, dstOff, bytes, fileOff)
      if (n !== bytes) {
        throw new Error(`Short read from ${src.path}: expected ${bytes}, got ${n}`)
      }
      x += runPx
    }
  }
  return px
}

// Reconstruct and verify BOTH frozen I0 base-layer (layer 0) RGBA8 images row-by-row
// through the EXACT tile reader serving HTTP tiles, asserting SHA-256 matches real-photos.json!
function verifyFrozenI0BaseLayerHash(tag) {
  const src = i0RawPhotos[tag]
  const expectedBytes = src.width * src.height * 4
  assert.equal(statSync(src.path).size, expectedBytes, `${src.name} raw RGBA file size mismatch`)
  const edge = 512
  const tilesX = Math.ceil(src.width / edge)
  const tilesY = Math.ceil(src.height / edge)
  const hash = createHash('sha256')
  for (let ty = 0; ty < tilesY; ty++) {
    const th = Math.min(edge, src.height - ty * edge)
    const rowBand = Buffer.allocUnsafe(src.width * th * 4)
    for (let tx = 0; tx < tilesX; tx++) {
      const tw = Math.min(edge, src.width - tx * edge)
      const tilePx = readI0TileRgba(tag, 0, tx, ty, tw, th)
      for (let r = 0; r < th; r++) {
        tilePx.copy(rowBand, (r * src.width + tx * edge) * 4, r * tw * 4, (r + 1) * tw * 4)
      }
    }
    hash.update(rowBand)
  }
  const actualSha256 = hash.digest('hex')
  assert.equal(
    actualSha256,
    src.expectedSha256,
    `Frozen I0 photo ${src.name} (${src.width}x${src.height}) RGBA8 SHA-256 mismatch: got ${actualSha256}, expected ${src.expectedSha256}`,
  )
  return {
    sample: src.name,
    dimensions: `${src.width}x${src.height}`,
    sha256: actualSha256,
    expectedSha256: src.expectedSha256,
    matched: true,
  }
}

const frozenPhotoHashes = importOnly ? {} : {
  fronalpstock_9504x6336: verifyFrozenI0BaseLayerHash('60mp'),
  orion_8192x8192: verifyFrozenI0BaseLayerHash('67mp'),
}
if (!importOnly) console.error(
  `[R2-7] Verified frozen I0 RGBA8 SHA-256: fronalpstock(9504x6336)=${frozenPhotoHashes.fronalpstock_9504x6336.sha256} orion(8192x8192)=${frozenPhotoHashes.orion_8192x8192.sha256}`,
)

function generateUniqueTileLti1(tileID) {
  const cached = tileWireCache.get(tileID)
  if (cached) return cached

  const maskTile = /^i2_mask_(\d+)_(\d+)x(\d+)$/.exec(tileID)
  if(maskTile){
    const [,layer,w,h]=maskTile.map(Number)
    const px=new Uint8Array(w*h)
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)px[y*w+x]=255-((x+y+layer*7)&63)
    const wire=encodeLti1NativeFast(px,w,h,'r8')
    tileWireCache.set(tileID,wire)
    return wire
  }

  // Case 1: B5 Low-tier 8192x8192 256-unique-tile fixture (256 MiB > 192 MiB cap)
  const lowMatch = /^lowtier_u_(\d+)_(\d+)$/.exec(tileID)
  if (lowMatch) {
    const tx = Number(lowMatch[1])
    const ty = Number(lowMatch[2])
    const edge = 512
    const px = new Uint8Array(edge * edge * 4)
    for (let ly = 0; ly < edge; ly++) {
      for (let lx = 0; lx < edge; lx++) {
        const i = (ly * edge + lx) * 4
        px[i] = (tx * 13 + lx) & 255
        px[i + 1] = (ty * 17 + ly) & 255
        px[i + 2] = ((tx ^ ty) * 23 + ((lx ^ ly) & 63)) & 255
        px[i + 3] = 255
      }
    }
    const wire = encodeLti1NativeFast(px, edge, edge, 'rgba8')
    if (tileWireCache.size < 320) tileWireCache.set(tileID, wire)
    return wire
  }

  // Case 1b: R2-4 Low-tier 8192x8192 x 20 unique pixel layers (5,120 distinct tiles)
  const r24Match = /^r24_l(\d+)_(\d+)_(\d+)$/.exec(tileID)
  if (r24Match) {
    const layer = Number(r24Match[1])
    const edge = 512
    const px = Buffer.allocUnsafe(edge * edge * 4)
    px.fill(Buffer.from([40 + layer * 9, 80 + layer * 6, 140 + layer * 4, 255]))
    // Compress solid RGBA tiles on wire (still decodes to full 1 MiB RGBA8 texture in GPU pool!)
    const wire = encodeLti1NativeFast(px, edge, edge, 'rgba8', 1)
    if (tileWireCache.size < 320) tileWireCache.set(tileID, wire)
    return wire
  }

  // Case 1b-wide: R2-4 Low-tier 20000x5000 single layer with 400 unique-content 512-edge tiles (>192 MiB!)
  const r24WideMatch = /^r24_wide_(\d+)_(\d+)_(\d+)x(\d+)$/.exec(tileID)
  if (r24WideMatch) {
    const tx = Number(r24WideMatch[1])
    const ty = Number(r24WideMatch[2])
    const w = Number(r24WideMatch[3])
    const h = Number(r24WideMatch[4])
    const px = Buffer.allocUnsafe(w * h * 4)
    // Distinct content per (tx, ty) tile while keeping R=48, G=160, A=255 invariant for exact verification!
    px.fill(Buffer.from([48, 160, 180 + ((tx * 7 + ty * 13) % 60), 255]))
    px[2] = (tx + ty * 40) & 255
    const wire = encodeLti1NativeFast(px, w, h, 'rgba8', 1)
    if (tileWireCache.size < 320) tileWireCache.set(tileID, wire)
    return wire
  }

  // Case 1c: R2-5 delayed 50ms tile fixture for parallel failure unpin test
  if (tileID === 'r25_delayed_50ms_tile') {
    const px = Buffer.allocUnsafe(64 * 64 * 4)
    px.fill(Buffer.from([0, 200, 120, 255]))
    const wire = encodeLti1NativeFast(px, 64, 64, 'rgba8')
    tileWireCache.set(tileID, wire)
    return wire
  }

  // Case 2: R2-7 Frozen I0 real-photo multi-tile fixtures (Fronalpstock 9504x6336 & Orion 8192x8192)
  const i0Match = /^i0_(60mp|67mp)_l(\d+)_(\d+)_(\d+)_(\d+)x(\d+)$/.exec(tileID)
  if (i0Match) {
    const tag = i0Match[1]
    const layer = Number(i0Match[2])
    const tx = Number(i0Match[3])
    const ty = Number(i0Match[4])
    const w = Number(i0Match[5])
    const h = Number(i0Match[6])
    const px = readI0TileRgba(tag, layer, tx, ty, w, h)
    const wire = encodeLti1NativeFast(px, w, h, 'rgba8')
    if (tileWireCache.size < 2500) tileWireCache.set(tileID, wire)
    return wire
  }

  // Case 3: Uploaded tile bytes stored dynamically by the editor
  return null
}

const dynamicTileBytes = new Map()
const localEditing = importOnly && process.env.I1_LOCAL_EDIT === '1'
const hold = Promise.withResolvers()
const received = Promise.withResolvers()
const measureCache = importOnly && process.env.I1_PIXEL_CACHE === '1'
let paused = localEditing || measureCache
const importStress = importOnly && process.env.I1_IMPORT_STRESS === '1'
const putAttempts = new Map()
let failPutID
let firstPutAt
let lastPutAt
const moveReopen = process.env.I2_MOVE_REOPEN === '1'
const traffic = { tickets: 0, ids: 0, reads: 0, publishes: 0 }
let holdPreviewRead
const tileServer = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', '*')
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (process.env.I1_PROGRESSIVE === '1' && /^\/api\/v1\/creative\/media\/[^/]+\/original$/.test(url.pathname)) {
    void forwardPlacementOriginal(req, res)
    return
  }
  if (url.pathname === '/preview/coarse.png') {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=600' })
    res.end(coarsePreviewPng)
    return
  }
  if (url.pathname.startsWith('/upload-part/')) {
    const key = decodeURIComponent(url.pathname.slice('/upload-part/'.length))
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const tile = importOnly && key.startsWith('tile_')
      if (tile) {
        firstPutAt ??= performance.now()
        putAttempts.set(key, (putAttempts.get(key) ?? 0) + 1)
        if (key === failPutID) {
          res.writeHead(503)
          res.end()
          return
        }
      }
      const finish = () => {
        if (tile) lastPutAt = performance.now()
        dynamicTileBytes.set(key, Buffer.concat(chunks))
        res.writeHead(200)
        res.end()
      }
      if (tile && paused) {
        received.resolve()
        void hold.promise.then(finish)
      } else if (tile && importStress) setTimeout(finish, key === 'tile_1' ? 200 : 15)
      else finish()
    })
    return
  }
  if (url.pathname.startsWith('/tiles/')) {
    if (moveReopen || process.env.I2_THUMBNAIL_IMPORT === '1') traffic.reads++
    const tileID = decodeURIComponent(url.pathname.slice('/tiles/'.length))
    if (holdPreviewRead && tileID.startsWith('i0_67mp_l0_')) {
      const probe = holdPreviewRead
      holdPreviewRead = undefined
      const fallback = setTimeout(() => {
        res.writeHead(503)
        res.end()
      }, 5000)
      res.on('close', () => {
        clearTimeout(fallback)
        probe.closed.resolve(!res.writableEnded)
      })
      probe.started.resolve()
      return
    }
    if (tileID === 'missing_tile_must_abort') {
      res.writeHead(404, { 'Cache-Control': 'no-store' })
      res.end('missing tile')
      return
    }
    if (tileID === 'r25_delayed_50ms_tile') {
      setTimeout(() => {
        const wire = generateUniqueTileLti1(tileID)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'no-store',
        })
        res.end(wire)
      }, 55)
      return
    }
    const wire = dynamicTileBytes.get(tileID) ?? generateUniqueTileLti1(tileID)
    if (!wire) {
      res.writeHead(404, { 'Cache-Control': 'no-store' })
      res.end('unknown tile')
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'private, max-age=600',
    })
    res.end(wire)
    return
  }
  res.writeHead(404)
  res.end()
})

await new Promise((resolve) => tileServer.listen(0, '127.0.0.1', resolve))
const tilePort = tileServer.address().port
const tileBaseURL = `http://127.0.0.1:${tilePort}`

function buildI0FixtureDoc(id, title, tag, canvasWidth, canvasHeight, layerCount) {
  const edge = 512
  const tilesX = Math.ceil(canvasWidth / edge)
  const tilesY = Math.ceil(canvasHeight / edge)
  const blendCycle = ['normal', 'soft_light', 'multiply', 'screen', 'overlay']
  const layers = []
  const manifests = {}
  const unitRevs = { canvas: '1', layers: '2' }

  for (let l = 0; l < layerCount; l++) {
    const layerID = `lyr_${tag}_${String(l).padStart(14, '0')}`.slice(0, 25)
    const rootID = `m2_${tag}_${String(l).padStart(56, '0')}`.slice(0, 67)
    const slots = []
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const tw = Math.min(edge, canvasWidth - tx * edge)
        const th = Math.min(edge, canvasHeight - ty * edge)
        slots.push({ tx, ty, tile_id: `i0_${tag}_l${l}_${tx}_${ty}_${tw}x${th}` })
      }
    }
    manifests[rootID] = {
      tile_edge: edge,
      pixel_format: 'rgba8',
      bounds: { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
      tiles: slots,
    }
    layers.push({
      id: layerID,
      kind: 'pixel',
      name: l === 0 ? '底图' : l === 1 ? '柔光中性灰' : `图层 ${l + 1}`,
      parent_id: null,
      order: (l + 1) * 100,
      visible: true,
      color_tag: 'none',
      blend_mode: blendCycle[l % blendCycle.length],
      opacity: l === 0 ? 1 : 0.72,
      fill_opacity: 1,
      locked_position: l === 0,
      locked_all: false,
      offset_x: 0,
      offset_y: 0,
      pixel_bounds: { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
      manifest_root_id: rootID,
    })
    if (collaboration || process.env.I2_MASK_BENCH === '1' || process.env.I4_BENCH) {
      const maskID=`i2_${rootID}`
      manifests[maskID]={
        ...manifests[rootID],pixel_format:'r8',
        tiles:slots.map(({tx,ty})=>({tx,ty,tile_id:`i2_mask_${l}_${Math.min(edge,canvasWidth-tx*edge)}x${Math.min(edge,canvasHeight-ty*edge)}`})),
      }
      layers.at(-1).mask={enabled:true,density:.75,feather:0,default_fill:'white',manifest_root_id:maskID}
      unitRevs[`layer:${layerID}:mask`]='2'
    }
    unitRevs[`layer:${layerID}`] = '2'
    unitRevs[`layer:${layerID}:pixels`] = '2'
  }

  if (process.env.I4_BENCH) {
    const points = [[0, 0], [255, 255]]
    const levels = [0, 100, 255, 0, 255]
    const zero = [0, 0, 0]
    const adjustments = [
      ['curves', { rgb: [[0,0], [128,128], [255,255]], red: points, green: points, blue: points }],
      ['levels', { rgb: [15,120,235,0,255], red: levels, green: levels, blue: levels }],
      ['hue_saturation', { master: [23,24,-5], reds:zero, yellows:zero, greens:zero, cyans:zero, blues:zero, magentas:zero }],
      ['brightness_contrast', { brightness:12, contrast:21 }],
      ['color_balance', { shadows:zero, midtones:[15,-10,20], highlights:zero, preserve_luminosity:true }],
    ]
    for (const [i, [type, settings]] of adjustments.entries()) {
      const adjustmentID = 'lyr_' + tag + '_adj_' + String(i).padStart(12, '0')
      const mask = { ...layers[i].mask, feather: i === 1 ? 2 : 0 }
      layers.push({ ...layers[2], id: adjustmentID, order: (layers.length + 1) * 100,
        kind: 'adjustment', name: type, opacity:1, blend_mode:'normal', manifest_root_id:undefined,
        pixel_bounds:{ x:0, y:0, width:0, height:0 }, mask, adjustment:{ type, version:1, settings } })
      unitRevs['layer:' + adjustmentID] = '2'
      unitRevs['layer:' + adjustmentID + ':mask'] = '2'
    }
  }

  return {
    doc: {
      id,
      title,
      type_key: 'layered_image',
      content_revision_id: `ccrv_${tag}_2`,
      revision: '2',
      unit_revs: unitRevs,
      trashed_at: null,
      created_at: '2026-12-08T10:00:00Z',
      updated_at: '2026-12-08T10:00:00Z',
      image: {
        schema_version: 1,
        canvas: { width: canvasWidth, height: canvasHeight, ppi: 72, color_space: 'srgb8' },
        layers,
      },
    },
    manifests,
    uniqueTileCount: tilesX * tilesY * layerCount,
  }
}

const fixture60 = buildI0FixtureDoc('doc_bench_60mp', 'I0 60MP 10层样片', '60mp', 9504, 6336, 10)
const fixture67 = buildI0FixtureDoc('doc_bench_67mp', 'I0 67MP 20层样片', '67mp', 8192, 8192, moveReopen ? 4 : 20)

const launchArgs = ['--enable-unsafe-webgpu', '--use-angle=metal']
const browser = await (async () => {
  if (process.env.CHROME_EXECUTABLE_PATH) {
    return chromium.launch({
      executablePath: process.env.CHROME_EXECUTABLE_PATH,
      headless: true,
      args: launchArgs,
    })
  }
  try {
    return await chromium.launch({ channel: 'chromium', headless: true, args: launchArgs })
  } catch {
    return chromium.launch({ channel: 'chrome', headless: true, args: launchArgs })
  }
})()

const pageErrors = []
const consoleErrors = []
const report = {
  browserVersion: browser.version(),
  userAgent: '',
  gpuAdapter: null,
  safariAutomationStatus:
    'Blocked by host macOS Safari 27.2 (21625.2.8.18.4) "Allow remote automation" disabled setting; not bypassed or fabricated.',
  checks: {},
}

// Exercise the React wheel/input handlers too. The direct compositor benchmark
// bypasses scene synchronization, so it cannot detect per-event invalidation.
async function measureEditorInteraction(page, tag) {
  await page.locator(`.react-flow__node[data-id="node_bench_${tag}"]`).evaluate((el) => {
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
  const center = async () => {
    await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom: 2, panX: 0, panY: 0 }))
    await settle()
  }
  const settle = async () => {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await page.waitForFunction(() => {
      const t = window.__imageEditorDebug.getTelemetry()
      return t.previewMode === 'hd' && t.inFlightTiles === 0 && t.activeMip === 0
    })
  }
  const canvas = page.locator('.cc-image-viewport canvas').first()
  const hash = async () => createHash('sha256').update(await canvas.screenshot()).digest('hex')
  const sweep = async (kind) => {
    const stats = await page.evaluate(async (mode) => {
      const viewport = document.querySelector('.cc-image-viewport')
      const rect = viewport.getBoundingClientRect()
      const input = document.querySelector('input[aria-label="旋转角度"]')
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      const counters = { presents: 0, full: 0, partial: 0, textures: 0 }
      const proto = GPUDevice.prototype
      const encode = proto.createCommandEncoder
      const texture = proto.createTexture
      proto.createCommandEncoder = function (desc) {
        if (desc?.label === 'viewport-present') counters.presents++
        if (desc?.label?.startsWith('viewport-recomposite-')) counters.full++
        if (desc?.label?.startsWith('viewport-dirty-')) counters.partial++
        return encode.call(this, desc)
      }
      proto.createTexture = function (desc) {
        counters.textures++
        return texture.call(this, desc)
      }
      const frame = () => new Promise((r) => requestAnimationFrame(r))
      const telemetry = () => window.__imageEditorDebug.getTelemetry()
      const before = telemetry()
      const times = []
      const costs = []
      try {
        let prev = await frame()
        for (let i = 1; i <= 60; i++) {
          if (mode === 'rotate') {
            setValue.call(input, String(i))
            input.dispatchEvent(new Event('input', { bubbles: true }))
          } else {
            viewport.dispatchEvent(new WheelEvent('wheel', {
              bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2, ctrlKey: mode === 'zoom',
              deltaX: mode === 'pan' ? 3 : 0, deltaY: mode === 'pan' ? 2 : -3,
            }))
          }
          const now = await frame()
          times.push(now - prev)
          costs.push(telemetry().lastFrameMs)
          prev = now
        }
        await frame()
        await frame()
      } finally {
        proto.createCommandEncoder = encode
        proto.createTexture = texture
      }
      const t = telemetry()
      const p95 = (a) => a.sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1]
      return { ...counters, fps: 60000 / times.reduce((a, b) => a + b), rafP95: p95(times),
        submitP95: p95(costs), peakBytes: t.peakPoolBytes, limitBytes: t.poolLimitBytes,
        belowHits: t.belowCacheHits - before.belowCacheHits, uploads: t.tilesUploadedCount - before.tilesUploadedCount }
    }, kind)
    console.log(tag, kind, JSON.stringify(stats))
    assert.ok(stats.presents >= 54, 'less than 90% of the gesture produced a presentation')
    assert.ok(stats.peakBytes <= stats.limitBytes)
    await settle()
    return stats
  }
  await center()
  const original = await hash()
  const pan = await sweep('pan')
  const panned = await hash()
  assert.notEqual(panned, original)
  await center()
  const zoom = await sweep('zoom')
  const zoomed = await hash()
  assert.notEqual(zoomed, original)
  await center()
  await page.getByRole('button', { name: '自由变换', exact: true }).click()
  await page.getByLabel('旋转角度', { exact: true }).first().waitFor()
  const rotate = await sweep('rotate')
  const rotated = await hash()
  assert.notEqual(rotated, original)
  console.log(tag, 'screens', { panned, zoomed, rotated })
  // At 20% layer scale the viewport stays at mip 0, but zooming from
  // 200% to 400% must switch the transformed source from mip 1 to mip 0.
  await page.getByLabel('缩放百分比', { exact: true }).first().fill('20')
  await settle()
  await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom: 4, panX: 0, panY: 0 }))
  await settle()
  const scaled = await hash()
  await page.evaluate(() => window.__imageEditorDebug.setPreference('auto'))
  await settle()
  assert.equal(await hash(), scaled, 'zoomed transform differs from a fresh composite')
  await center()
  await page.locator('.cc-image-editor').getByRole('button', { name: '取消 (Esc)', exact: true }).click()
  await page.locator('.cc-image-transform-box').waitFor({ state: 'detached' })
  await settle()
  console.log(tag, 'restored', original)
  assert.equal(await hash(), original)
  assert.ok(pan.full <= 2 && zoom.full <= 2, 'warm camera events invalidated the viewport')
  assert.ok(rotate.belowHits > rotate.presents / 2, 'rotation recomposited the lower stack')
  // Force a cold pan outside the cached region, then compare the result
  // against a fresh composite with the low-memory budget and no prefetch.
  await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom: 2, panX: 2500, panY: -1400 }))
  await settle()
  const far = await hash()
  assert.notEqual(far, original)
  await page.evaluate(() => window.__imageEditorDebug.setPreference('low'))
  await settle()
  assert.equal(await hash(), far)
  await center()
  assert.equal(await hash(), original)
  const low = await page.evaluate(() => window.__imageEditorDebug.getTelemetry())
  assert.equal(low.tier, 'low')
  assert.ok(low.poolBytes <= low.poolLimitBytes)
  console.log(tag, 'low tier return', low.poolBytes)
  await page.evaluate(() => window.__imageEditorDebug.setPreference('auto'))
  await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
  await page.locator('.cc-image-editor').waitFor({ state: 'detached' })
}

async function runSuite() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })

  // Shared mock canvas + strict-OpenAPI document store attached at context level so
  // both Tab 1 (primary) and Tab 2 (B4 two-tab OPFS isolation) talk to the same API.
  // Optional loopback Go fixture keeps the full image path real while the
  // parent workspace continues to use the deterministic canvas fixture.
  const api = process.env.I1_SOURCE_API
  const fixtureDoc = process.env.I1_SOURCE_DOC
  if (api) assert.match(api, /^http:\/\/127\.0\.0\.1:\d+$/)
  const reliability = api && process.env.I1_RELIABILITY === '1'
  const importBench = api && process.env.I1_IMPORT_BENCH === '1'
  const limitedUpload = importBench ? limitedImportUpload(2_500_000) : null
  const commandBodies = []
  const sourcePosts = []
  const sourceMode = process.env.I1_SOURCE_MODE ?? 'original'
  const transformPartHashes = []
  let tileBytes = 0, tileUploads = 0
  const canvasDoc = {
    id: 'qa',
    project_id: 'qa-proj',
    project_name: '图像工作台验收',
    project_revision: '1',
    revision: '1',
    topology_revision: '1',
    archived: false,
    nodes: [
      {
        id: 'node_img_doc',
        parent_id: null,
        created_at: '2026-12-08T10:00:00Z',
        metadata: {
          type_key: 'core.layered_image',
          type_version: 1,
          title: '暗房精修样片',
          intent: '',
          x: 120,
          y: 120,
          width: 260,
          height: 200,
          z_order: 0,
        },
        data: {
          schema_version: 1,
          config: {},
          content_id: null,
          content_revision_id: null,
          selected_version_id: null,
          document_id: fixtureDoc ?? 'doc_img_1',
        },
        status: {
          content_state: 'ready',
          generation_state: 'idle',
          active_execution_id: null,
          latest_execution_id: null,
          apply_state: null,
          error: null,
          status_revision: '1',
        },
        prompt: null,
        capabilities: { actions: ['move', 'resize', 'rename', 'duplicate', 'remove', 'maximize'], prompt_mode: 'unavailable', disabled_reason: null },
        document_summary: { image: { width: 1920, height: 1080, layer_count: 0 } },
        placement_revision: '1',
        data_revision: '1',
      },
      {
        id: 'node_bench_60mp',
        parent_id: null,
        created_at: '2026-12-08T10:00:01Z',
        metadata: {
          type_key: 'core.layered_image',
          type_version: 1,
          title: 'I0 60MP 10层样片',
          intent: '',
          x: 440,
          y: 120,
          width: 260,
          height: 200,
          z_order: 1,
        },
        data: {
          schema_version: 1,
          config: {},
          content_id: null,
          content_revision_id: null,
          selected_version_id: null,
          document_id: 'doc_bench_60mp',
        },
        status: {
          content_state: 'ready',
          generation_state: 'idle',
          active_execution_id: null,
          latest_execution_id: null,
          apply_state: null,
          error: null,
          status_revision: '1',
        },
        prompt: null,
        capabilities: { actions: ['move', 'resize', 'rename', 'duplicate', 'remove', 'maximize'], prompt_mode: 'unavailable', disabled_reason: null },
        document_summary: {
          image: { width: 9504, height: 6336, layer_count: 10, preview_content_revision_id: 'prev_60mp' },
        },
        placement_revision: '1',
        data_revision: '1',
      },
      {
        id: 'node_bench_67mp',
        parent_id: null,
        created_at: '2026-12-08T10:00:02Z',
        metadata: {
          type_key: 'core.layered_image',
          type_version: 1,
          title: 'I0 67MP 20层样片',
          intent: '',
          x: 760,
          y: 120,
          width: 260,
          height: 200,
          z_order: 2,
        },
        data: {
          schema_version: 1,
          config: {},
          content_id: null,
          content_revision_id: null,
          selected_version_id: null,
          document_id: 'doc_bench_67mp',
        },
        status: {
          content_state: 'ready',
          generation_state: 'idle',
          active_execution_id: null,
          latest_execution_id: null,
          apply_state: null,
          error: null,
          status_revision: '1',
        },
        prompt: null,
        capabilities: { actions: ['move', 'resize', 'rename', 'duplicate', 'remove', 'maximize'], prompt_mode: 'unavailable', disabled_reason: null },
        document_summary: {
          image: { width: 8192, height: 8192, layer_count: 20, preview_content_revision_id: 'prev_67mp', ...(moveReopen ? { preview_revision: '2' } : {}) },
        },
        placement_revision: '1',
        data_revision: '1',
      },
    ],
    edges: [],
    node_inputs: [],
    changes: [],
    object_states: [],
  }

  const progressive = process.env.I1_PROGRESSIVE === '1'
  if (progressive) {
    assert.ok(api && process.env.I1_PLACEMENT_CANVAS)
    const response = await fetch(api + '/api/v1/creative/canvases/' + process.env.I1_PLACEMENT_CANVAS, {
      headers: { authorization: 'Bearer ' + process.env.I1_SOURCE_TEST_TOKEN },
    })
    assert.equal(response.status, 200)
    const nodes = (await response.json()).nodes.filter((node) => node.metadata.type_key === 'core.image')
    assert.equal(nodes.length, 1)
    canvasDoc.nodes.push(...nodes)
  }

  let failNextCompletion = false
  let firstLookupAt
  let firstAuthorizeAt
  let lastCompleteAt
  const lookupSizes = []
  const authorizationSizes = []
  const pendingKeys = new Map()
  const mergeHistory = new Map()
  let docRevision = 1
  let rejectOversize = false
  let penReceipt
  const maskRace = process.env.I2_CONCURRENCY ? {
    first: Promise.withResolvers(), release: Promise.withResolvers(), conflicts: 0, writes: 0,
  } : null
  const docState = {
    schema_version: 1,
    canvas: { width: 1920, height: 1080, ppi: 72, color_space: 'srgb8' },
    layers: [],
  }
  const unitRevs = { canvas: '1', layers: '1' }
  const tileStore = new Map()
  const tileDimsByID = new Map()
  const manifestStore = new Map(Object.entries({ ...fixture60.manifests, ...fixture67.manifests }))
  const bench = collaboration && (await import('./creative-image-collaboration.mjs')).fixture(
    collaboration, collaboration === '60mp' ? fixture60 : fixture67, manifestStore, canvasDoc)
  const canvasCommandPosts = []
  let strictCommandValidations = 0
  let tileSeq = 1
  let manifestSeq = 1
  let uploadSeq = 1
  const uploadSessions = new Map()

  await context.addInitScript(() => {
    const origFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/canvases/qa/events')) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(': heartbeat\n\n'))
              window.addEventListener('qa:canvas-invalidate', () => {
                controller.enqueue(new TextEncoder().encode('event: invalidate\ndata: {}\n\n'))
              }, { signal: init?.signal })
              init?.signal?.addEventListener(
                'abort',
                () => controller.error(new DOMException('Aborted', 'AbortError')),
                { once: true },
              )
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      return origFetch(input, init)
    }
  })

  await context.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const json = (value, status = 200) => route.fulfill({ status, json: value })

    if (bench) {
      const value = bench.handle(path, req)
      if (value !== undefined) return json(value)
    }
    if (progressive && url.origin === tileBaseURL) return route.continue()
    if (progressive && (path.includes('/creative/assets') || path.endsWith('/library/empty-trash') ||
        path.includes('/creative/media/') || (path.endsWith('/media-access-tickets') &&
          !req.postDataJSON().content_revision_id.startsWith('prev_')))) {
      const res = await route.fetch({ url: api + path + url.search, maxRedirects: 0,
        headers: { ...req.headers(), authorization: 'Bearer ' + process.env.I1_SOURCE_TEST_TOKEN } })
      if (path.endsWith('/media-access-tickets') && req.postDataJSON().role === 'original' && res.ok()) {
        const ticket = await res.json()
        return json({ ...ticket, url: tileBaseURL + ticket.url })
      }
      return route.fulfill({ response: res })
    }
    if (api && (path.endsWith('/media-parts') || path.includes('/image-tiles/') || path.includes('/image-manifests') ||
        (path.includes('/documents/' + fixtureDoc) && !path.endsWith('/image-preview')))) {
      const source = path.endsWith('/image-import')
      if (path.endsWith('/media-parts')) {
        const bytes = req.postDataBuffer()
        tileBytes += bytes.length
        if (process.env.I1_COMPACT_PIXELS === '1') transformPartHashes.push(createHash('sha256').update(bytes).digest('hex'))
        tileUploads++
      }
      if (source && sourceMode === 'mismatch') url.searchParams.set('pixel_digest', '0'.repeat(64))
      const start = performance.now()
      if (limitedUpload && (source || path.endsWith('/media-parts'))) {
        const res = await limitedUpload(req, api + path + url.search, process.env.I1_SOURCE_TEST_TOKEN)
        const body = await res.text()
        if (source) sourcePosts.push({ status: JSON.parse(body).status, digest: url.searchParams.get('pixel_digest'),
          ms: Math.round(performance.now() - start), bytes: req.postDataBuffer()?.length ?? 0 })
        return route.fulfill({ status: res.status, contentType: res.headers.get('content-type') ?? 'text/plain', body })
      }
      // Stream the original to the real loopback HTTP handler at 20 Mbit/s.
      // Playwright route.fetch itself bypasses browser network emulation.
      if (source && reliability) {
        const bytes = req.postDataBuffer()
        async function* throttled() {
          const chunk = 125000
          for (let i = 0; i < bytes.length; i += chunk) {
            await new Promise((resolve) => setTimeout(resolve, 50))
            yield bytes.subarray(i, i + chunk)
          }
        }
        const res = await fetch(api + path + url.search, {
          redirect: 'error', method: 'POST', body: throttled(), duplex: 'half',
          headers: { authorization: 'Bearer ' + process.env.I1_SOURCE_TEST_TOKEN,
            'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length) },
        })
        const result = await res.json()
        sourcePosts.push({ status: result.status, bytes: bytes.length, ms: Math.round(performance.now() - start) })
        return json(result, res.status)
      }
      const res = await route.fetch({
        url: api + path + url.search, maxRedirects: 0,
        headers: { ...req.headers(), authorization: 'Bearer ' + process.env.I1_SOURCE_TEST_TOKEN },
      })
      if (reliability && path.endsWith('/commands')) {
        commandBodies.push(req.postData())
        if (commandBodies.length === 1) {
          assert.ok(res.ok(), 'drop only an already committed receipt')
          return route.abort('connectionreset')
        }
      }
      if (!res.ok()) console.log('Image API error', path, res.status(), await res.text())
      if (source) {
        const result = await res.json()
        sourcePosts.push({ status: result.status, digest: url.searchParams.get('pixel_digest'),
          ms: Math.round(performance.now() - start), bytes: req.postDataBuffer()?.length ?? 0 })
        console.log('Source response', sourcePosts.at(-1))
      }
      if (path.endsWith('/image-tiles/lookup')) {
        lookupSizes.push(req.postDataJSON().items.length)
        if (sourceMode === 'tiles') return json({ items: (await res.json()).items })
      }
      return route.fulfill({ response: res })
    }

    if (path.endsWith('/auth/refresh')) {
      return json({ access_token: 'qa-e2e', token_type: 'Bearer', expires_in: 600 })
    }
    if (path.endsWith('/me')) {
      return json({
        id: 'acc_e2e_1',
        email: 'photographer@example.test',
        created_at: '2026-01-01T00:00:00Z',
        timezone: 'Asia/Shanghai',
      })
    }
    if (path.endsWith('/generation/catalog')) {
      return json({ models: [], disabled_reason: '' })
    }
    if (path.endsWith('/agent/catalog') || path.includes('/agent/')) {
      return json({ items: [], models: [], skills: [], conversations: [], limits: { image_preview_count: 8 } })
    }
    if (path.endsWith('/library-settings')) {
      return json({ revision: '1', view_mode: 'grid', sort: 'updated_desc', thumbnail_size: 'medium' })
    }
    if (path.endsWith('/media-capabilities')) {
      return json({
        formats: [
          { kind: 'image', mime: 'image/png', extensions: ['.png'] },
          { kind: 'image', mime: 'image/jpeg', extensions: ['.jpg', '.jpeg'] },
          { kind: 'image', mime: 'image/webp', extensions: ['.webp'] },
        ],
        image_max_bytes: 50 * 1024 * 1024,
        image_export_max_bytes: 320 * 1024 * 1024,
        av_max_bytes: 100 * 1024 * 1024,
        batch_limit: 10,
      })
    }
    if (path.includes('/media-access-tickets') || path.includes('/media-tickets')) {
      return json({ url: `${tileBaseURL}/preview/coarse.png`, expires_at: '2099-01-01T00:00:00Z' })
    }
    if (path.endsWith('/canvases/qa')) {
      return json(canvasDoc)
    }
    if (path.endsWith('/canvases/qa/commands')) {
      canvasCommandPosts.push(req.postDataJSON())
      return json({
        change_id: 'ch_canvas_1',
        result_revision: canvasDoc.revision,
        result_topology_revision: canvasDoc.topology_revision,
        object_results: [],
        created_ids: [],
      })
    }
    if (path.endsWith('/documents/doc_bench_60mp')) {
      return json(fixture60.doc)
    }
    if (path.endsWith('/documents/doc_bench_67mp')) {
      return json(fixture67.doc)
    }
    if (path.endsWith('/documents/doc_img_1')) {
      return json({
        id: 'doc_img_1',
        title: '暗房精修样片',
        type_key: 'layered_image',
        content_revision_id: `rev_${docRevision}`,
        revision: String(docRevision),
        unit_revs: unitRevs,
        trashed_at: null,
        created_at: '2026-12-08T10:00:00Z',
        updated_at: '2026-12-08T10:00:00Z',
        image: docState,
      })
    }
    if (path.endsWith('/documents/doc_img_1/image-inputs')) {
      const { payload, operation_id } = req.postDataJSON()
      assert.equal(payload.kind, 'evidence')
      assert.ok(payload.read_revision && payload.coverage && !('sample_revision' in payload))
      return json({ input_id: 'input_' + operation_id, expires_at: new Date(Date.now() + 1800000).toISOString() })
    }
    if (path.endsWith('/documents/doc_img_1/commands')) {
      if (rejectOversize) {
        rejectOversize = false
        return json({ error: { code:'creative_size_limit', message:'文档超过大小上限' } },413)
      }
      const body = req.postDataJSON()
      const payload = body?.payload
      // Mirror Go creativedocument.decodeCommand DisallowUnknownFields strictly!
      const allowedKeys = new Set(['expected', 'expected_revision', 'operations'])
      for (const k of Object.keys(payload ?? {})) {
        if (!allowedKeys.has(k)) {
          return json({ code: 'validation_failed', message: `unknown field ${k}` }, 400)
        }
      }
      if (!Array.isArray(payload?.operations) || payload.operations.length === 0) {
        return json({ code: 'validation_failed', message: 'missing operations' }, 400)
      }
      if (localEditing) {
        assert.ok(!JSON.stringify(payload.operations).includes('local-'), 'local root sent to server')
        for (const [unit, expected] of Object.entries(payload.expected)) {
          assert.equal(unitRevs[unit], expected, 'stale expected revision for ' + unit)
        }
      }
      if (penReceipt && ['set_layer_pixels','set_mask_pixels'].includes(payload.operations[0].op)) {
        const { started, release } = penReceipt
        penReceipt = undefined
        started.resolve()
        await release.promise
      }
      if (maskRace && payload.operations[0].op === 'set_mask_pixels') {
        const op = payload.operations[0]
        if (++maskRace.writes === 1) {
          maskRace.first.resolve(op.manifest_root_id)
          await maskRace.release.promise
        }
        const unit = `layer:${op.id}:mask`
        if (payload.expected?.[unit] !== unitRevs[unit]) {
          maskRace.conflicts++
          return json({ error: { code: 'creative_document_conflict', message: '蒙版版本已变化' } }, 409)
        }
      }
      strictCommandValidations += 1
      const ops = payload.operations
      docRevision += 1
      const revStr = String(docRevision)
      const changed = []
      const removed = []
      for (const op of ops) {
        for (const pos of (op.op === 'reparent_layers' ? op.layers : op.placements) ?? []) {
          const target = docState.layers.find((l) => l.id === pos.id)
          assert.ok(target && !target.locked_all && !target.locked_position)
          Object.assign(target, pos)
          changed.push('layers')
        }
        if (op.op === 'add_layers' || op.op === 'duplicate_layers') {
          for (const item of op.layers) {
            const { source_id, ...values } = item
            const layer = source_id ? { ...structuredClone(docState.layers.find((l) => l.id === source_id)), ...values } : item
            docState.layers.push(layer)
            changed.push('layers', `layer:${layer.id}`)
            if (layer.kind === 'pixel') changed.push(`layer:${layer.id}:pixels`)
            if (layer.mask) changed.push(`layer:${layer.id}:mask`)
          }
        } else if (op.op === 'update_layers') {
          for (const patch of op.layers) {
            const target = docState.layers.find((l) => l.id === patch.id)
            if (target) {
              const { mask_properties, ...props } = patch
              if (mask_properties) Object.assign(target.mask, mask_properties)
              if (props.clipped !== undefined && target.clipped !== props.clipped) changed.push('layers')
              Object.assign(target, props)
            }
            changed.push(`layer:${patch.id}`)
          }
        } else if (op.op === 'set_layer_mask') {
          const target = docState.layers.find((l) => l.id === op.id)
          if (Boolean(target.mask) !== Boolean(op.mask)) changed.push('layers')
          target.mask = op.mask ?? undefined
          changed.push(`layer:${op.id}`)
          ;(op.mask ? changed : removed).push(`layer:${op.id}:mask`)
        } else if (op.op === 'set_mask_pixels') {
          const target = docState.layers.find((l) => l.id === op.id)
          target.mask.manifest_root_id = op.manifest_root_id || undefined
          changed.push(`layer:${op.id}:mask`)
        } else if (op.op === 'set_layer_pixels') {
          const target = docState.layers.find((l) => l.id === op.id)
          if (target) {
            target.manifest_root_id = op.manifest_root_id || undefined
            target.pixel_bounds = op.pixel_bounds
            target.transform_source = op.transform_source
          }
          changed.push(`layer:${op.id}:pixels`)
        } else if (op.op === 'merge_layers') {
          if (process.env.I4_MERGE) mergeHistory.set(String(docRevision - 1), structuredClone(docState.layers))
          const gone = new Set(op.ids)
          docState.layers = docState.layers.filter((l) => !gone.has(l.id))
          docState.layers.push(op.layer)
          changed.push('layers', `layer:${op.layer.id}`, `layer:${op.layer.id}:pixels`)
          for (const id of op.ids) {
            removed.push(...Object.keys(unitRevs).filter(u => u === 'layer:' + id || u.startsWith('layer:' + id + ':')))
          }
        } else if (op.op === 'restore_units' && process.env.I4_MERGE) {
          assert.deepEqual(op.units, ['layers'])
          const previous = mergeHistory.get(op.from_revision)
          const current = new Map(docState.layers.map(l => [l.id,l]))
          changed.push('layers')
          for (const l of previous) {
            if (current.has(l.id)) continue
            changed.push('layer:' + l.id)
            if (l.kind === 'pixel') changed.push('layer:' + l.id + ':pixels')
            if (l.mask) changed.push('layer:' + l.id + ':mask')
          }
          for (const id of current.keys()) {
            if (!previous.some(l => l.id === id)) removed.push('layer:' + id, 'layer:' + id + ':pixels')
          }
          docState.layers = previous.map(l => current.get(l.id) ?? l)
        } else if (op.op === 'remove_layers') {
          const gone = new Set(op.ids)
          docState.layers = docState.layers.filter((l) => !gone.has(l.id))
          changed.push('layers')
          for (const id of op.ids) {
            removed.push(...Object.keys(unitRevs).filter((u) => u === `layer:${id}` || u.startsWith(`layer:${id}:`)))
          }
        } else if (op.op === 'resize_canvas') {
          docState.canvas = op.canvas
          changed.push('canvas')
          const sx = op.shift_x ?? 0
          const sy = op.shift_y ?? 0
          if (sx !== 0 || sy !== 0) {
            for (const l of docState.layers) {
              if (l.kind === 'pixel') {
                l.offset_x += sx
                l.offset_y += sy
                changed.push(`layer:${l.id}`)
              }
            }
          }
        }
      }
      for (const u of changed) unitRevs[u] = revStr
      for (const u of removed) delete unitRevs[u]
      return json({
        revision: revStr,
        changed_units: [...new Set(changed)],
        annotated_units: [],
        removed_units: removed,
        reset_required: false,
      })
    }
    if (process.env.I4_ADJUSTMENTS && path.endsWith('/documents/doc_img_1/revisions/' + docRevision)) {
      const units = url.searchParams.get('units')
      const layer = docState.layers.at(-1)
      assert.equal(units, 'layer:' + layer.id)
      assert.equal(url.searchParams.get('image_render'), 'adjustments-v2')
      return json({ revision: String(docRevision), unit_revs: unitRevs, title: '暗房精修样片',
        view: { image_units: { [units]: layer } } })
    }
    if (path.endsWith('/revisions')) {
      const items = []
      for (let r = docRevision; r >= 1; r--) {
        items.push({
          revision: String(r),
          title: '暗房精修样片',
          actor_kind: 'photographer',
          run_id: null,
          restored_from: null,
          changed_units: process.env.I4_ADJUSTMENTS && (r === 20 || r === 21) ? ['layer:' + docState.layers.at(-1).id]
            : r === 1 ? ['canvas', 'layers'] : ['layers'],
          annotated_units: [],
          removed_units: [],
          created_at: `2026-12-08T10:${String(Math.min(59, r * 12)).padStart(2, '0')}:00Z`,
        })
      }
      return json({ items, next_cursor: null })
    }
    if (path.endsWith('/image-tiles/lookup')) {
      firstLookupAt ??= performance.now()
      const items = req.postDataJSON()?.items ?? []
      lookupSizes.push(items.length)
      return json({
        items: items.map((it) => {
          const key = `${it.tile_hash}:${it.pixel_format}:${it.width}x${it.height}`
          const id = tileStore.get(key)
          return id ? { status: 'ready', tile_id: id } : { status: 'missing' }
        }),
      })
    }
    if ((importOnly || bench) && path.endsWith('/image-tiles/uploads/complete')) {
      if (failNextCompletion) {
        failNextCompletion = false
        pendingKeys.clear()
        return json({ items: [] })
      }
      const ids = req.postDataJSON().payload.upload_ids
      if (ids.some((id) => !dynamicTileBytes.has(id))) return json({ message: 'missing PUT' }, 400)
      for (const id of ids) {
        const key = pendingKeys.get(id)
        if (!key) return json({ message: 'missing authorization' }, 400)
        if (importStress) {
          const bytes = dynamicTileBytes.get(id)
          const raw = inflateSync(bytes.subarray(LTI1_HEADER_SIZE))
          assert.equal(createHash('sha256').update(raw).digest('hex'), key.split(':')[0])
        }
        tileStore.set(key, id)
        pendingKeys.delete(id)
      }
      lastCompleteAt = performance.now()
      return json({ items: ids.map((id) => ({ status: 'ready', tile_id: id })) })
    }
    if (path.endsWith('/image-tiles/uploads')) {
      const items = req.postDataJSON()?.payload?.items ?? []
      firstAuthorizeAt ??= performance.now()
      authorizationSizes.push(items.length)
      if (importStress && authorizationSizes.length === 2) failPutID = `tile_${tileSeq + 1}`
      return json({
        items: items.map((it) => {
          const key = `${it.tile_hash}:${it.pixel_format}:${it.width}x${it.height}`
          const id = `tile_${tileSeq++}`
          if (importOnly || bench) pendingKeys.set(id, key)
          else tileStore.set(key, id)
          tileDimsByID.set(id, { width: it.width, height: it.height, format: it.pixel_format })
          if (importOnly || bench) return {
            status: 'uploading', upload_id: id,
            part: { url: `${tileBaseURL}/upload-part/${id}`, method: 'PUT', headers: {} },
          }
          return {
            status: 'ready',
            tile_id: id,
          }
        }),
      })
    }
    if (path.endsWith('/image-tiles/read-tickets')) {
      const ids = req.postDataJSON()?.tile_ids ?? []
      if (moveReopen) {
        traffic.tickets++
        traffic.ids += ids.length
      }
      return json({
        items: ids.map((tile_id) => ({
          tile_id,
          url: `${tileBaseURL}/tiles/${encodeURIComponent(tile_id)}`,
          expires_at: '2099-01-01T00:00:00Z',
        })),
      })
    }
    if (path.endsWith('/image-manifests')) {
      const body = req.postDataJSON()
      const edge = body.tile_edge ?? 512
      const bounds = body.bounds
      const format = body.pixel_format ?? 'rgba8'
      // Mirror backend manifests.go:181 slot coordinate & tile dimension validation strictly!
      for (const s of body.put ?? []) {
        const dims = tileDimsByID.get(s.tile_id)
        if (s.tx < 0 || s.ty < 0 || s.tx > Math.floor((bounds.width - 1) / edge) || s.ty > Math.floor((bounds.height - 1) / edge)) {
          return json({ code: 'validation_failed', message: `tile coordinate (${s.tx},${s.ty}) out of bounds for edge=${edge}` }, 400)
        }
        const expW = Math.min(edge, bounds.width - s.tx * edge)
        const expH = Math.min(edge, bounds.height - s.ty * edge)
        if (dims && (dims.format !== format || dims.width !== expW || dims.height !== expH)) {
          return json({ code: 'validation_failed', message: `tile ${s.tile_id} dims ${dims.width}x${dims.height} != expected ${expW}x${expH} for edge=${edge}` }, 400)
        }
      }
      const manifestID = `m2_${String(manifestSeq++).padStart(64, '0')}`
      manifestStore.set(manifestID, {
        tile_edge: edge,
        pixel_format: format,
        bounds,
        tiles: body.put ?? [],
      })
      return json({ manifest_id: manifestID })
    }
    if (path.endsWith('/creative/uploads') && req.method() === 'POST') {
      const id = `upl_preview_${uploadSeq++}`
      const rec = {
        id,
        revision: '1',
        state: 'uploading',
        part_size: 8 * 1024 * 1024,
        part_count: 1,
        publication: null,
      }
      uploadSessions.set(id, rec)
      return json(rec)
    }
    const uploadPartMatch = path.match(/\/creative\/uploads\/([^/]+)\/part-authorizations$/)
    if (uploadPartMatch) {
      const id = decodeURIComponent(uploadPartMatch[1])
      return json({
        parts: [{ part_number: 1, method: 'PUT', url: `${tileBaseURL}/upload-part/${encodeURIComponent(id)}`, headers: {} }],
      })
    }
    const uploadCompleteMatch = path.match(/\/creative\/uploads\/([^/]+)\/complete$/)
    if (uploadCompleteMatch) {
      const id = decodeURIComponent(uploadCompleteMatch[1])
      const rec = uploadSessions.get(id) ?? { id, revision: '1', part_size: 8 * 1024 * 1024, part_count: 1 }
      rec.state = 'ready'
      rec.revision = '2'
      rec.publication = { kind: 'candidate', id: `cand_${id}`, revision: '1', content_revision_id: `ccrv_${id}` }
      uploadSessions.set(id, rec)
      return json(rec)
    }
    const uploadGetMatch = path.match(/\/creative\/uploads\/([^/]+)$/)
    if (uploadGetMatch && req.method() === 'GET') {
      const id = decodeURIComponent(uploadGetMatch[1])
      return json(uploadSessions.get(id) ?? { id, revision: '1', state: 'ready', part_size: 8 * 1024 * 1024, part_count: 1 })
    }
    if (path.endsWith('/image-preview') || path.endsWith('/preview')) {
      if (moveReopen) traffic.publishes++
      const body = req.postDataJSON()
      return json({
        current_rendered_revision: body?.payload?.rendered_revision ?? String(docRevision),
        preview_content_revision_id: 'ccrv_prev_1',
      })
    }
    if (path.endsWith('/image-manifests/batch-get')) {
      const ids = req.postDataJSON()?.manifest_ids ?? []
      const manifests = {}
      for (const id of ids) {
        if (manifestStore.has(id)) manifests[id] = manifestStore.get(id)
      }
      return json({ manifests })
    }
    return json({ items: [], next_cursor: '', total_count: 0, library_revision: '1', hierarchy_revision: '1' })
  })

  const page = await context.newPage()
  if ((process.env.I3_BENCH || process.env.I4_BENCH) && process.env.I3_TIER) {
    // Reproduce each editor budget on the same GPU. The standard tier is
    // auto-selected on a six-core host. Only the reported count is emulated.
    await page.addInitScript(tier => {
      if (tier === 'standard') Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 6 })
      if (tier === 'low' && location.protocol === 'http:') localStorage.setItem('creative-image-perf-mode:v1', 'low')
    }, process.env.I3_TIER)
  }
  if (process.env.I2_SHORTCUTS && process.env.I2_WINDOWS) {
    // Exercise Windows labels on a Mac CI host. OS-reserved chords still need native QA.
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Win32' }))
  }
  if (bench) await bench.instrument(page)
  page.setDefaultTimeout(importBench ? 120_000 : 30_000)
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (progressive && msg.location().url.startsWith(tileBaseURL + '/api/v1/creative/media/') &&
        /404|503/.test(msg.text())) return
    if (process.env.I4_EXTENDED && msg.location().url.split('?')[0].endsWith('/commands') && msg.text().includes('413')) return
    if (maskRace && msg.location().url.split('?')[0].endsWith('/commands') && msg.text().includes('409')) return
    if (reliability && msg.location().url.split('?')[0].endsWith('/commands') && /409|ERR_CONNECTION_RESET/.test(msg.text())) return
    if (importStress && msg.location().url === `${tileBaseURL}/upload-part/${failPutID}` && msg.text().includes('503')) return
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  // Track all static asset requests to verify lazy-loading & real WASM MIME types.
  const coldAssetUrls = []
  const allWasmResponses = []
  let editorOpened = false
  page.on('request', (req) => {
    if (!editorOpened) coldAssetUrls.push(req.url())
  })
  page.on('response', (res) => {
    const url = res.url()
    if (url.includes('.wasm')) {
      allWasmResponses.push({
        url,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? '',
      })
    }
  })

  // ── 1. Cold canvas navigation: assert ZERO creative-image engine/Worker/WASM loaded ──
  await page.goto(`${baseURL}/creative/canvases/qa`, { waitUntil: 'networkidle' })
  await page.locator('.react-flow__node[data-id="node_img_doc"]').waitFor()
  await page.waitForTimeout(300)

  const leakedCold = coldAssetUrls.filter((u) =>
    /ImageEditor|creative-image|tileWorker|exportWorker|mozjpeg|webp_enc|\.wasm/i.test(u),
  )
  assert.equal(leakedCold.length, 0, `Idle canvas leaked creative-image assets: ${leakedCold.join(', ')}`)
  report.checks.coldCanvasZeroImageAssets = { passed: true, requestCount: coldAssetUrls.length, leaked: 0 }

  // ── 2. Open Layered Image Editor lazily ──
  editorOpened = true
  if (bench) {
    await bench.run(page, brushBench, { ...report.checks.coldCanvasZeroImageAssets, frozenPhotoHashes, version: browser.version() })
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
    return
  }
  if (moveReopen) return runMoveReopen(page, canvasDoc)
  if (process.env.I2_THUMBNAIL_BENCH === '1') return runThumbnailBenchmark(page)
  if ((process.env.I3_BENCH || process.env.I4_BENCH) && process.env.I3_TIER) {
    if (process.env.I4_BENCH) {
      assert.ok(['low','standard','high'].includes(process.env.I3_TIER))
      assert.ok(!process.env.I4_PHOTO || ['60mp','67mp'].includes(process.env.I4_PHOTO))
      if (process.env.I4_PREVIEW_READY) {
        for (const node of canvasDoc.nodes) {
          if (node.id.startsWith('node_bench_')) node.document_summary.image.preview_revision = '2'
        }
        await page.reload({ waitUntil:'domcontentloaded' })
      }
      if (!process.env.I4_HD) await page.setViewportSize({ width:1024, height:768 })
      for (const tag of ['node_bench_60mp','node_bench_67mp']) {
        if (!process.env.I4_PHOTO || tag.endsWith(process.env.I4_PHOTO)) await adjustmentBench(page, tag)
      }
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      return
    }
    // Isolate the brush working set under each budget. The full cold open,
    // pan / zoom / HD and hot reopen gates run separately on the reference host.
    const timings = []
    for (const tag of ['node_bench_60mp', 'node_bench_67mp']) {
      await page.locator(`.react-flow__node[data-id="${tag}"]`).evaluate(el => {
        el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      })
      await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
      await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom: 1, panX: 0, panY: 0 }))
      try {
        await page.waitForFunction(() => {
          const tel = window.__imageEditorDebug.getTelemetry()
          return tel?.activeMip === 0 && tel.previewMode === 'hd' && tel.residentTiles > 0 && tel.inFlightTiles === 0
        }, undefined, { timeout: 30_000 })
      } catch (error) {
        const state = await page.evaluate(() => window.__imageEditorDebug.getTelemetry())
        console.error('Failed to reach 100% detail', tag, JSON.stringify(state), pageErrors, consoleErrors)
        throw error
      }
      const capture = async suffix => {
        await page.mouse.move(3, 3)
        const png = await page.locator('.cc-image-viewport canvas').first().screenshot()
        if (screenshotDir) writeFileSync(join(screenshotDir, tag + '-' + suffix + '.png'), png)
        return createHash('sha256').update(png).digest('hex')
      }
      await page.keyboard.press('b')
      const initial = await capture('ready')
      timings.push(...await brushBench(page, tag))
      await page.keyboard.press('b')
      const final = await capture('restored')
      console.log('I3 viewport', tag, initial, final)
      assert.equal(final, initial, 'switching layers and cancelling must restore the entire viewport')
      await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
      await page.locator('.cc-image-editor').waitFor({ state: 'detached' })
    }
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
    assertBrushTimings(timings)
    return
  }
  if (process.env.I1_BENCH_ONLY === '1') return runViewportBenchmarks(page)
  if (process.env.I1_INTERACTION === '1') {
    for (const tag of ['60mp', '67mp']) await measureEditorInteraction(page, tag)
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
    return
  }
  await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
  await page.locator('.cc-image-editor').waitFor()
  await page.waitForFunction(() => Boolean(window.__imageEditorDebug && window.__imageEditorDebug.getGpuMode() !== 'initializing'))

  const envInfo = await page.evaluate(async () => {
    const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null
    return {
      ua: navigator.userAgent,
      gpuMode: window.__imageEditorDebug.getGpuMode(),
      adapter: adapter
        ? {
            vendor: adapter.info?.vendor ?? '',
            architecture: adapter.info?.architecture ?? '',
            maxTextureDimension2D: adapter.limits.maxTextureDimension2D,
            maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
            maxBufferSize: adapter.limits.maxBufferSize,
          }
        : null,
    }
  })
  report.userAgent = envInfo.ua
  report.gpuAdapter = envInfo.adapter
  assert.equal(envInfo.gpuMode, 'webgpu', 'Expected real WebGPU adapter on macOS Chrome Metal')

  // Verify State A: 0-layer empty guide + disabled primary export button + no I5 agent button
  await page.locator('.cc-image-empty-card').waitFor()
  const emptyCheck = await page.evaluate(() => {
    const exportBtn = document.querySelector('.cc-image-topbar .btn-primary')
    const emptyCard = document.querySelector('.cc-image-empty-card')
    const railButtons = [...document.querySelectorAll('.cc-image-toolrail .cc-image-tool-btn')].map((el) =>
      el.getAttribute('aria-label'),
    )
    const nativeSelects = document.querySelectorAll('.cc-image-editor select').length
    return {
      exportDisabled: Boolean(exportBtn?.hasAttribute('disabled')),
      emptyText: emptyCard?.textContent ?? '',
      railButtons,
      nativeSelects,
    }
  })
  assert.equal(emptyCheck.exportDisabled, true)
  assert.match(emptyCheck.emptyText, /置入图片/)
  assert.match(emptyCheck.emptyText, /新建空白图层/)
  assert.match(emptyCheck.emptyText, /让助手起草底图/)
  assert.deepEqual(emptyCheck.railButtons, [
    '移动图层',
    '自由变换',
    '矩形选框',
    '套索',
    '裁切 / 画布尺寸',
    '吸管',
    '画笔',
    '橡皮擦',
    '油漆桶',
    '减淡',
    '抓手（空格临时平移）',
    '缩放视图',
  ])
  assert.equal(emptyCheck.nativeSelects, 0)
  await shot(page, '04-empty-guide.png')

  if (importOnly) {
    const editor = page.locator('.cc-image-editor')
    const viewport = page.locator('.cc-image-viewport')
    const box = page.locator('.cc-image-transform-box')
    const saved = async (revision) => {
      await page.waitForFunction((r) => window.__imageEditorDebug?.getSessionRevision() === String(r), revision)
      await page.locator('.cc-image-placement').waitFor({ state: 'detached' })
    }
    if (process.env.I4_EMPTY) {
      const button = name => editor.getByRole('button', { name, exact:true })
      const add = async name => {
        await button('新建调整图层').click()
        await editor.getByRole('menuitem', { name, exact:true }).click()
      }
      await add('亮度/对比度')
      await saved(2)
      const [empty] = docState.layers
      assert.equal(empty.kind, 'adjustment')
      assert.equal(empty.mask.default_fill, 'white')
      assert.ok(await (await layerMenuItem(editor, '创建剪贴蒙版')).isDisabled())
      await page.keyboard.press('Escape')
      await button('新建图层组').click()
      await saved(3)
      const group = docState.layers.at(-1)
      await add('色相/饱和度')
      await saved(4)
      assert.equal(docState.layers.at(-1).parent_id, group.id)
      await button('全部锁定').click()
      await saved(5)
      assert.ok(await editor.getByLabel('饱和度', {exact:true}).isDisabled())
      assert.ok(await (await layerMenuItem(editor, '向下合并')).isDisabled())
      await page.keyboard.press('Escape')
      await page.keyboard.press('b')
      const rect = await editor.locator('.cc-image-canvas-frame').boundingBox()
      await page.mouse.click(rect.x + rect.width/2, rect.y + rect.height/2)
      await editor.getByText('请选中蒙版缩略图或像素图层再绘制').waitFor()
      assert.equal(docRevision, 5)
      assert.deepEqual(pageErrors, [])
      console.log('I4 empty, group, locks and parameter target passed')
      return
    }
    if (progressive) {
      await runProgressivePlacement({ context, page, baseURL, editor, box, saved, fixtureDoc })
      if (process.env.I1_IMPORT_PHOTO?.endsWith('.png')) {
        assert.deepEqual(sourcePosts.map(({ bytes, status }) => ({ bytes, status })), [{ bytes: 0, status: 'ready' }])
        assert.equal(tileUploads, 0)
      }
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      return
    }
    const drop = async (w, h, target = viewport) => {
      const result = await target.evaluate(async (element, [width, height]) => {
        const transfer = new DataTransfer()
        if (width) {
          const canvas = new OffscreenCanvas(width, height)
          const ctx = canvas.getContext('2d')
          const gradient = ctx.createLinearGradient(0, 0, width, height)
          gradient.addColorStop(0, '#046674')
          gradient.addColorStop(1, '#d9a658')
          ctx.fillStyle = gradient
          ctx.fillRect(0, 0, width, height)
          const blob = await canvas.convertToBlob()
          transfer.items.add(new File([blob], '山色.png', { type: blob.type }))
        } else {
          transfer.items.add(new File(['no'], 'notes.txt', { type: 'text/plain' }))
        }
        return ['dragover', 'drop'].map((type) => !element.dispatchEvent(
          new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }),
        ))
      }, [w, h])
      assert.deepEqual(result, [true, true], 'Both dragover and drop must suppress browser navigation')
    }
    assert.doesNotMatch(await editor.innerText(), /1920 × 1080/)
    await drop(0, 0)
    await page.getByText('请使用 PNG、JPEG 或 WebP 图片').waitFor()
    assert.equal(docRevision, 1)
    if (localEditing) {
      const buttons = (name) => editor.getByRole('button', { name, exact: true })
      const bar = editor.locator('.cc-image-optionsbar')
      const rows = editor.locator('.cc-image-layer-row')
      const waitLayers = (n) => page.waitForFunction((count) =>
        document.querySelectorAll('.cc-image-layer-row').length === count &&
        !document.querySelector('.cc-image-optionsbar[inert]'), n)
      const checkpoint = () => page.waitForFunction(() => window.__imageEditorDebug?.getSessionSummary()?.draftDurable)
      let renderSeq = 0
      const render = async () => {
        await page.waitForFunction(() => window.__imageEditorDebug?.getTelemetry()?.previewMode === 'hd')
        await page.mouse.move(5, 5)
        await shot(page, 'edit-' + (++renderSeq) + '.png')
        const image = await viewport.locator('canvas').first().screenshot()
        return createHash('sha256').update(image).digest('hex')
      }
      const exportHash = () => page.evaluate(async () => {
        const result = await window.__imageEditorDebug.runExport({ format: 'png', quality: 1,
          outputWidth: 768, outputHeight: 576 })
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', result.bytes)),
          (n) => n.toString(16).padStart(2, '0')).join('')
      })
      const reopen = async () => {
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
      }
      await drop(768, 576)
      await waitLayers(1)
      await Promise.race([received.promise, new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('first tile PUT never started')), 15000)
        timer.unref()
      })])
      const pausedAt = performance.now()
      await checkpoint()
      console.log('PUT paused, first layer editable')
      if (process.env.I1_COMPACT_PIXELS === '1') {
        const images = new Map()
        for (const [scale, angle] of [[75, 12], [50, -9], [25, 18]]) {
          await buttons('自由变换').click()
          await bar.getByLabel('缩放百分比').fill(String(scale))
          await bar.getByLabel('旋转角度').fill(String(angle))
          await bar.getByText('确认变换').click()
          await bar.getByLabel('偏移 X').waitFor()
          await checkpoint()
          images.set(scale, await render())
        }
        assert.equal(new Set(images.values()).size, 3)
        assert.equal(await page.evaluate(() => window.__imageEditorDebug.getSessionSummary().renderedTransforms), 0)
        assert.equal(strictCommandValidations, 0)
        await buttons('性能与快捷键设置').click()
        await buttons('释放可重新读取的像素缓存').click()
        await buttons('完成').click()
        const usage = () => page.evaluate(() => window.__imageEditorDebug.getSessionSummary().pixelUsage)
        assert.equal((await usage()).resident, 0)
        if (process.env.I1_DEFERRED_RESTORE === '1') {
          await reopen()
          await waitLayers(1)
          await checkpoint()
          await buttons('关闭提示').click()
          assert.equal(await render(), images.get(25), 'recipe-only journal restores the final viewport')
          assert.ok(await buttons('撤销本人操作').isDisabled())
          assert.equal(await page.evaluate(() => window.__imageEditorDebug.getSessionSummary().renderedTransforms), 0)
          await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
          await editor.waitFor({ state: 'detached' })
          paused = false
          hold.resolve()
          const deadline = Date.now() + 20000
          while (docRevision < 3 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
          assert.equal(docRevision, 3, 'detached editor must finish the pending render and save')
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await saved(3)
          assert.equal(await render(), images.get(25), 'restored recipe publishes identical pixels')
          assert.deepEqual(pageErrors, [])
          assert.deepEqual(consoleErrors, [])
          console.log('PASS reload before first render, exact viewport and detached publication')
          return
        }
        paused = false
        hold.resolve()
        await saved(3)
        assert.equal(strictCommandValidations, 2)
        assert.equal(manifestSeq - 1, 1, 'parameterized layers only store the original raster')
        const initialTiles = tileSeq - 1
        const source = docState.layers[0].transform_source.manifest_root_id
        const check = async (scale) => {
          const layer = docState.layers[0]
          assert.equal(layer.transform_source.scale_x, scale / 100)
          assert.equal(layer.transform_source.manifest_root_id, source)
          assert.equal(await render(), images.get(scale), 'pixel parity at ' + scale + '%')
        }
        await check(25)
        const finalExport = await exportHash()
        assert.equal(finalExport, '7b3aa6ae1adaa6faba58b1025d1a6e0d314c39d9c3edcef09e9beb46a9041b22',
          'rotated parameter layer exports exactly the PNG from the baked-render fixture')
        // All four gestures must be possible before the first debounce fires.
        for (const action of ['撤销本人操作', '撤销本人操作', '重做', '重做']) {
          await buttons(action).click()
        }
        assert.equal(strictCommandValidations, 2)
        assert.equal((await editor.locator('.cc-image-save-pill').innerText()).trim(), '已保存')
        assert.equal(tileSeq - 1, initialTiles)
        await check(25)
        for (const [rev, scale] of [[4, 50], [5, 75]]) {
          await buttons('撤销本人操作').click()
          await saved(rev)
          await check(scale)
        }
        assert.equal(manifestSeq - 1, 1)
        const afterUndo = tileSeq - 1
        for (const [rev, scale] of [[6, 50], [7, 25]]) {
          await buttons('重做').click()
          await saved(rev)
          await check(scale)
        }
        assert.equal(manifestSeq - 1, 1)
        assert.equal(tileSeq - 1, afterUndo)
        await reopen()
        await saved(7)
        await check(25)
        assert.equal(await exportHash(), finalExport, 'PNG export survives reopening')
        if (process.env.I1_OFFLINE_SOURCE === '1') {
          // Start with a new editor session, confirmed server IDs, and no GPU
          // residency. Exercise both a complete and an incomplete offline cache.
          const names = manifestStore.get(source).tiles.map((tile) => tile.tile_id + '.lti1')
          await page.waitForFunction(async (names) => {
            try {
              const root = await navigator.storage.getDirectory()
              const clean = await (await root.getDirectoryHandle('creative-image')).getDirectoryHandle('clean')
              for await (const account of clean.values()) {
                if (account.kind !== 'directory') continue
                for (const name of names) if (!(await (await account.getFileHandle(name)).getFile()).size) return false
                return true
              }
            } catch { return false }
          }, names)
          let sourceRequests = 0
          const countRequest = (req) => { if (/image-tiles\/read-tickets|\/tiles\//.test(req.url())) sourceRequests++ }
          page.on('request', countRequest)
          await page.evaluate(() => {
            Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
            window.dispatchEvent(new Event('offline'))
            window.__imageEditorDebug.evictGpuTiles()
          })
          assert.equal(await exportHash(), finalExport, 'offline source renders from cached tiles')
          await page.evaluate(async (name) => {
            const root = await navigator.storage.getDirectory()
            const clean = await (await root.getDirectoryHandle('creative-image')).getDirectoryHandle('clean')
            for await (const account of clean.values()) if (account.kind === 'directory') await account.removeEntry(name)
            window.__imageEditorDebug.evictGpuTiles()
          }, names[0])
          await assert.rejects(exportHash(), /原图分块尚未缓存/)
          assert.equal(sourceRequests, 0)
          page.off('request', countRequest)
          await page.evaluate(() => { delete navigator.onLine; window.dispatchEvent(new Event('online')) })
          assert.equal(await exportHash(), finalExport, 'reconnect repairs missing source and retries exact export')
        }
        assert.ok(await buttons('撤销本人操作').isDisabled())
        const beforeOnline = strictCommandValidations
        for (const scale of [70, 65, 60]) {
          await buttons('自由变换').click()
          await bar.getByLabel('缩放百分比').fill(String(scale))
          await bar.getByText('确认变换').click()
          await bar.getByLabel('偏移 X').waitFor()
        }
        assert.equal(strictCommandValidations, beforeOnline)
        assert.equal(await page.evaluate(() => window.__imageEditorDebug.getSessionSummary().renderedTransforms), 0)
        await saved(8)
        assert.equal(strictCommandValidations, beforeOnline + 1)
        assert.equal(docState.layers[0].transform_source.scale_x, 0.60)
        assert.equal(tileSeq - 1, initialTiles, 'online transformations must not publish new pixel blocks')
        assert.equal(manifestSeq - 1, 1)
        assert.equal(await page.evaluate(() => window.__imageEditorDebug.getSessionSummary().renderedTransforms), 0)
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS compact pixels, cold undo, redo, reopen', { initialTiles, afterUndo, images, finalExport })
        return
      }
      if (process.env.I1_COMPACT_MOVES === '1') {
        const offset = bar.getByLabel('偏移 X')
        for (let i = 1; i <= 100; i++) await commitNumber(offset, i)
        await checkpoint()
        assert.equal(strictCommandValidations, 0)
        await buttons('撤销本人操作').click()
        assert.equal(await offset.inputValue(), '99')
        await buttons('重做').click()
        assert.equal(await offset.inputValue(), '100')
        await checkpoint()
        paused = false
        hold.resolve()
        await saved(3)
        assert.equal((await editor.locator('.cc-image-save-pill').innerText()).trim(), '已保存')
        assert.equal(strictCommandValidations, 2)
        assert.equal(docState.layers[0].offset_x, 100)
        for (const x of [99, 98]) {
          await buttons('撤销本人操作').click()
          assert.equal(await offset.inputValue(), String(x))
        }
        assert.equal(strictCommandValidations, 2)
        await saved(4)
        assert.equal(docState.layers[0].offset_x, 98)
        for (const x of [101, 102, 103, 104]) await commitNumber(offset, x)
        await checkpoint()
        assert.equal((await editor.locator('.cc-image-save-pill').innerText()).trim(), '已存本机')
        assert.equal(strictCommandValidations, 3)
        await saved(5)
        assert.equal(docState.layers[0].offset_x, 104)
        assert.equal(strictCommandValidations, 4)
        await reopen()
        await saved(5)
        await waitLayers(1)
        assert.equal(await offset.inputValue(), '104')
        assert.ok(await buttons('撤销本人操作').isDisabled())
        assert.ok(await buttons('重做').isDisabled())
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS 100 moves, two immediate undos, four online edits, reopen at X=104 with empty history')
        return
      }
      await buttons('性能与快捷键设置').click()
      await buttons('释放可重新读取的像素缓存').click()
      assert.ok(await buttons('释放可重新读取的像素缓存').isDisabled())
      await buttons('完成').click()
      await commitNumber(bar.getByLabel('偏移 X'), 8)
      await buttons('自由变换').click()
      await bar.getByLabel('缩放百分比').fill('90')
      await bar.getByLabel('旋转角度').fill('15')
      await bar.getByText('确认变换').click()
      await bar.getByLabel('偏移 X').waitFor()
      await drop(260, 150)
      await box.waitFor()
      await page.keyboard.press('Enter')
      await waitLayers(2)
      await buttons('裁切 / 画布尺寸').click()
      await bar.getByLabel('裁切比例').click()
      await page.getByRole('option', { name: '宽 × 高 × 分辨率' }).click()
      await bar.getByLabel('裁切宽度').fill('640')
      await bar.getByLabel('裁切高度').fill('480')
      await bar.getByLabel('删除裁剪的像素').check()
      await bar.getByText('应用裁切').click()
      await bar.getByLabel('偏移 X').waitFor()
      await buttons('裁切 / 画布尺寸').click()
      await bar.getByLabel('裁切比例').click()
      await page.getByRole('option', { name: '宽 × 高 × 分辨率' }).click()
      await bar.getByLabel('裁切宽度').fill('600')
      await bar.getByLabel('删除裁剪的像素').uncheck()
      await bar.getByText('应用裁切').click()
      await bar.getByLabel('偏移 X').waitFor()
      await buttons('撤销本人操作').click()
      await rows.first().click()
      await rows.last().click({ modifiers: ['Shift'] })
      await (await layerMenuItem(editor, '合并所选图层')).click()
      await waitLayers(1)
      await buttons('撤销本人操作').click()
      await waitLayers(2)
      await buttons('重做').click()
      await waitLayers(1)
      await (await layerMenuItem(editor, '新建图层…')).click()
      const dialog = page.getByRole('dialog', { name: '新建图层' })
      await dialog.getByLabel('混合模式').click()
      await page.getByRole('option', { name: '叠加', exact: true }).click()
      await dialog.getByRole('checkbox').check()
      await dialog.getByRole('button', { name: '创建图层' }).click()
      await waitLayers(2)
      await checkpoint()
      assert.equal(docRevision, 1, 'commands cannot overtake the blocked upload')
      assert.ok(await editor.locator('.cc-image-topbar .btn-primary').isDisabled())
      await shot(page, 'local-edit-before-sync.png')
      const before = await render()
      console.log('Transform, second placement, crop, merge, undo, redo and neutral fill completed locally')
      await reopen()
      await waitLayers(2)
      await checkpoint()
      await buttons('关闭提示').click()
      assert.ok(await buttons('撤销本人操作').isDisabled())
      assert.ok(await buttons('重做').isDisabled())
      assert.equal(await render(), before, 'reloaded OPFS draft must render identically')
      assert.equal(docRevision, 1)
      if (process.env.I1_RECOVER_TABS === '1') {
        const open = async () => {
          const tab = await context.newPage()
          tab.on('pageerror', (error) => pageErrors.push(error.message))
          await tab.goto(`${baseURL}/creative/canvases/qa`, { waitUntil: 'domcontentloaded' })
          await tab.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await tab.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu' &&
            !document.querySelector('.cc-image-save-pill')?.textContent?.includes('加载中'))
          return tab
        }
        const dialogFor = (tab) => tab.getByRole('dialog', { name: '恢复本机草稿' })
        const active = await open()
        assert.equal(await dialogFor(active).count(), 0, 'a live original must not offer a draft')
        await active.close()
        await page.close()
        const keeper = await open()
        await dialogFor(keeper).getByText('放弃草稿').click()
        await dialogFor(keeper).getByText('取消').click()
        await dialogFor(keeper).getByText('保留本机副本', { exact: true }).click()
        await keeper.close()
        const a = await open(), b = await open()
        await dialogFor(a).waitFor()
        await dialogFor(b).waitFor()
        assert.equal(await dialogFor(a).locator('img').evaluate((img) => img.naturalWidth > 0), true)
        await shot(a, 'recover-tab.png')
        await Promise.all([a, b].map((tab) => dialogFor(tab).getByText('恢复草稿', { exact: true }).click()))
        await Promise.race([a, b].map((tab) => tab.waitForFunction(() => window.__imageEditorDebug?.getSessionSummary()?.draftDurable)))
        const winner = await dialogFor(a).count() ? b : a
        const loser = winner === a ? b : a
        await dialogFor(loser).getByText('草稿已由其他标签页接管').waitFor()
        await loser.close()
        await winner.getByRole('button', { name: '关闭提示' }).click()
        const check = async () => {
          await winner.waitForFunction(() => window.__imageEditorDebug?.getTelemetry()?.previewMode === 'hd')
          await winner.mouse.move(5, 5)
          const pixels = await winner.locator('.cc-image-viewport canvas').first().screenshot()
          assert.equal(createHash('sha256').update(pixels).digest('hex'), before)
        }
        await check()
        assert.equal(docRevision, 1)
        paused = false
        hold.resolve()
        await winner.locator('.cc-image-save-pill').filter({ hasText: '已保存' }).waitFor()
        assert.equal(docRevision, 8)
        await check()
        await winner.close()
        const clean = await open()
        assert.equal(await dialogFor(clean).count(), 0)
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS closed-tab recovery, keep, race, cleanup and canvas parity', { docRevision, before })
        return
      }
      const remaining = Number(process.env.I1_HOLD_MS ?? 0) - (performance.now() - pausedAt)
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
      assert.equal(docRevision, 1)
      console.log('PUT held for', Math.round(performance.now() - pausedAt), 'ms')
      paused = false
      hold.resolve()
      await editor.locator('.cc-image-save-pill').filter({ hasText: '已保存' }).waitFor()
      assert.equal(docState.layers.length, 2)
      assert.equal(docState.layers[1].blend_mode, 'overlay')
      assert.deepEqual([docState.canvas.width, docState.canvas.height], [640, 480])
      assert.ok(docState.layers.every((l) => manifestStore.has(l.manifest_root_id)))
      assert.ok(await buttons('撤销本人操作').isDisabled(), 'recovered ACKs must not recreate history')
      assert.equal(await render(), before, 'late receipts must not change the visible pixels')
      await reopen()
      await waitLayers(2)
      assert.equal(await render(), before, 'confirmed document must reopen identically')
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      console.log('PASS local editing and recovery', { docRevision, before })
      return
    }
    if (process.env.I1_IMPORT_PHOTO) {
      await page.locator('.cc-image-empty-card .btn-primary').click()
      if (importBench) await page.evaluate(measureClientEncoding)
      const stopMemory = importBench && await sampleImportMemory(browser)
      const start = performance.now()
      await page.locator('.cc-image-dropzone input').setInputFiles(process.env.I1_IMPORT_PHOTO)
      await page.locator('.cc-image-placement img').waitFor()
      await page.locator('.cc-image-placement img').evaluate(async (img) => {
        await img.decode()
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      const visibleMs = Math.round(performance.now() - start)
      await page.waitForFunction(() =>
        document.querySelector('.cc-image-layer-row') && !document.querySelector('.cc-image-placement') &&
        !document.querySelector('.cc-image-optionsbar[inert]') && !document.querySelector('.cc-image-layers[inert]'))
      const editableMs = Math.round(performance.now() - start)
      if (reliability && process.env.I1_COMPACT_PIXELS === '1') {
        const bar = editor.locator('.cc-image-optionsbar')
        const buttons = (name) => editor.getByRole('button', { name, exact: true })
        const current = async () => {
          const result = await context.request.get(api + '/api/v1/creative/documents/' + fixtureDoc + '?image_render=affine-v1', {
            headers: { authorization: 'Bearer ' + process.env.I1_SOURCE_TEST_TOKEN },
          })
          assert.equal(result.status(), 200)
          return (await result.json()).image.layers[0]
        }
        const confirmTimes = []
        for (const [scale, angle] of [[13, -12], [8, 23], [4, 17]]) {
          await buttons('自由变换').click()
          await bar.getByLabel('缩放百分比').fill(String(scale))
          await bar.getByLabel('旋转角度').fill(String(angle))
          const confirmMs = await bar.getByText('确认变换').evaluate((button) => new Promise((resolve, reject) => {
            const options = button.closest('.cc-image-optionsbar')
            const started = performance.now()
            const observer = new MutationObserver(() => {
              if (!options.querySelector('[aria-label="偏移 X"]')) return
              observer.disconnect()
              clearTimeout(timeout)
              resolve(performance.now() - started)
            })
            const timeout = setTimeout(() => {
              observer.disconnect()
              reject(new Error('confirmation did not return to move controls'))
            }, 15000)
            observer.observe(options, { childList: true, subtree: true })
            button.click()
          }))
          confirmTimes.push(Math.round(confirmMs))
        }
        console.log('Confirm to move controls (ms)', confirmTimes)
        assert.equal(commandBodies.length, 0, 'all transforms must precede the original ACK')
        await saved(3)
        assert.equal(commandBodies.length, 3)
        assert.equal(commandBodies[0], commandBodies[1])
        const final = await current()
        assert.equal(final.transform_source.scale_x, 0.04)
        assert.equal(tileUploads, 0, 'no display tile should be published')
        assert.equal(final.manifest_root_id, final.transform_source.manifest_root_id)
        assert.ok(final.transform_source.sampling)
        const rendered = () => page.evaluate(() => window.__imageEditorDebug.getSessionSummary().renderedTransforms)
        assert.equal(await rendered(), 0, 'parameter saves do not render a full pixel result')
        const first = { tileUploads, tileBytes }
        for (const action of ['撤销本人操作', '撤销本人操作', '重做', '重做']) {
          await buttons(action).click()
        }
        assert.equal((await editor.locator('.cc-image-save-pill').innerText()).trim(), '已保存')
        assert.equal(commandBodies.length, 3)
        assert.equal(tileUploads, 0)
        assert.equal(await rendered(), 0, 'rapid undo and redo back to baseline require no full render')
        const roots = new Map([[0.04, final.manifest_root_id]])
        for (const [rev, scale] of [[4, 0.08], [5, 0.13]]) {
          await buttons('撤销本人操作').click()
          await saved(rev)
          const layer = await current()
          assert.equal(layer.transform_source.scale_x, scale)
          assert.equal(layer.transform_source.manifest_root_id, final.transform_source.manifest_root_id)
          roots.set(scale, layer.manifest_root_id)
        }
        const uploads = tileUploads
        for (const [rev, scale] of [[6, 0.08], [7, 0.04]]) {
          await buttons('重做').click()
          await saved(rev)
          assert.equal((await current()).manifest_root_id, roots.get(scale))
        }
        assert.equal(tileUploads, uploads)
        assert.equal(sourcePosts.length, 1)
        assert.deepEqual(await current(), final)
        const digest = () => page.evaluate(async () => {
          const result = await window.__imageEditorDebug.runExport({format: 'png', quality: 1, outputWidth: 1920, outputHeight: 863})
          return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', result.bytes))).join(',')
        })
        const exported = await digest()
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await saved(7)
        assert.equal(await digest(), exported, 'fresh editor reconstructs the same export from cloud parameters')
        assert.ok(await buttons('撤销本人操作').isDisabled())
        assert.equal(await rendered(), 0, 'undo and redo only publish parameters')
        const onlineTimes = []
        const priorCommands = commandBodies.length
        for (const [rev, scale, angle] of [[8, 85, 15], [9, 95, -18]]) {
          await buttons('自由变换').click()
          await bar.getByLabel('缩放百分比').fill(String(scale))
          await bar.getByLabel('旋转角度').fill(String(angle))
          const start = performance.now()
          await bar.getByText('确认变换').click()
          await saved(rev)
          onlineTimes.push(Math.round(performance.now() - start))
          const savedLayer = await current()
          assert.equal(savedLayer.manifest_root_id, final.manifest_root_id)
          assert.equal(savedLayer.transform_source.scale_x, scale / 100)
        }
        assert.equal(commandBodies.length, priorCommands + 2)
        assert.equal(tileUploads, 0)
        console.log('Online transform confirm to cloud receipt (ms)', onlineTimes)
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        const partsDigest = createHash('sha256').update(transformPartHashes.sort().join('')).digest('hex')
        console.log('PASS real compact pixels, lost ACK, undo and redo', { first, tileUploads, tileBytes, partsDigest, sourcePosts })
        return
      }
      if (reliability && process.env.I1_COMPACT_MOVES === '1') {
        const x = editor.locator('.cc-image-optionsbar').getByLabel('偏移 X')
        for (let i = 1; i <= 100; i++) await commitNumber(x, i)
        assert.equal(commandBodies.length, 0, 'moves must precede the throttled upload ACK')
        await saved(3)
        assert.equal(commandBodies.length, 3)
        assert.equal(commandBodies[0], commandBodies[1], 'lost receipt must replay exactly')
        const ops = JSON.parse(commandBodies[2]).payload.operations
        assert.equal(ops.length, 1)
        assert.equal(ops[0].op, 'update_layers')
        assert.equal(ops[0].layers[0].offset_x, 100)
        for (const value of [99, 98]) {
          await editor.getByRole('button', { name: '撤销本人操作' }).click()
          assert.equal(await x.inputValue(), String(value))
        }
        assert.equal(commandBodies.length, 3)
        await saved(4)
        for (let value = 97; value >= 88; value--) await commitNumber(x, value)
        assert.equal(commandBodies.length, 4)
        await saved(5)
        assert.equal(commandBodies.length, 5)
        assert.equal(JSON.parse(commandBodies[4]).payload.operations[0].layers[0].offset_x, 88)
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await saved(5)
        assert.equal(await x.inputValue(), '88')
        assert.ok(await editor.getByRole('button', { name: '撤销本人操作' }).isDisabled())
        assert.ok(await editor.getByRole('button', { name: '重做', exact: true }).isDisabled())
        assert.equal(sourcePosts.length, 1)
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS real import, dropped ACK, one patch for 100 moves, one for two undos, one for 10 online edits, reopen', { sourcePosts })
        return
      }
      if (api) {
        await saved(2)
        const savedMs = Math.round(performance.now() - start)
        if (stopMemory) {
          console.log('IMPORT_BENCH', JSON.stringify({ visibleMs, editableMs, savedMs, sourcePosts, tileBytes,
            tileUploads, browser: browser.version(), memory: await stopMemory(), encoding: await page.evaluate(() => window.readImportEncoding()) }))
        }
        const hd = async () => {
          await page.waitForFunction(() => window.__imageEditorDebug?.getTelemetry()?.previewMode === 'hd')
          await page.mouse.move(5, 5)
          return createHash('sha256').update(await viewport.locator('canvas').first().screenshot()).digest('hex')
        }
        const before = await hd()
        const originals = ['tiles', 'ineligible'].includes(sourceMode) ? 0 : 1
        assert.equal(sourcePosts.length, originals)
        if (originals) {
          assert.equal(sourcePosts[0].status, sourceMode === 'mismatch' ? 'fallback' : 'ready')
          assert.equal(sourcePosts[0].bytes, statSync(process.env.I1_IMPORT_PHOTO).size)
        }
        assert.equal(tileUploads === 0, sourceMode === 'original')
        const coldUploads = tileUploads
        await shot(page, 'source-photo.png')
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await saved(2)
        assert.equal(await hd(), before, 'reopened server tiles must render identically')
        if (importBench) {
          const response = await context.request.get(api + '/api/v1/creative/documents/' + fixtureDoc, {
            headers: { authorization: 'Bearer ' + process.env.I1_SOURCE_TEST_TOKEN },
          })
          assert.ok(response.ok())
          const { image } = await response.json()
          if (process.env.I1_PIXEL_REFERENCE) {
            await verifyImportPixels(api, image, process.env.I1_PIXEL_REFERENCE, process.env.I1_SOURCE_TEST_TOKEN)
          }
          const { width, height } = image.canvas
          const previewWidth = Math.min(width, 1920)
          const exported = await page.evaluate(async (sizes) => {
            const hashes = []
            for (const [outputWidth, outputHeight] of sizes) {
              const out = await window.__imageEditorDebug.runExport({ format: 'png', quality: 1, outputWidth, outputHeight })
              const digest = await crypto.subtle.digest('SHA-256', out.bytes)
              hashes.push(Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''))
            }
            return hashes
          }, [[previewWidth, Math.round(height * previewWidth / width)], [width, height]])
          console.log('REOPENED_PNG', JSON.stringify(exported))
        }
        if (reliability) {
          assert.equal(commandBodies.length, 2)
          assert.equal(commandBodies[0], commandBodies[1], 'same key, timestamp, expected versions and pixels')
          assert.ok(sourcePosts[0].ms >= 5800)
          console.log('Limited import and lost ACK', { visibleMs, editableMs, savedMs, sourcePosts })
          const other = await context.newPage()
          other.on('pageerror', (e) => pageErrors.push(e.message))
          await other.goto(`${baseURL}/creative/canvases/qa`, { waitUntil: 'domcontentloaded' })
          await other.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await other.waitForFunction(() => window.__imageEditorDebug?.getSessionRevision() === '2')
          const x = (tab) => tab.locator('.cc-image-optionsbar').getByLabel('偏移 X')
          const cdp = await context.newCDPSession(page)
          await cdp.send('Network.enable')
          const network = async (offline) => {
            await cdp.send('Network.emulateNetworkConditions', {
              offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
            })
            await page.waitForFunction((expected) => navigator.onLine === expected, !offline)
          }
          await page.bringToFront()
          await network(true)
          await commitNumber(x(page), 17)
          await editor.getByText('离线编辑', { exact: true }).waitFor()
          await page.waitForFunction(() => window.__imageEditorDebug?.getSessionSummary()?.draftDurable)
          await drop(260, 150)
          await box.waitFor()
          await page.keyboard.press('Enter')
          await page.waitForFunction(() => document.querySelectorAll('.cc-image-layer-row').length === 2)
          await editor.getByText('离线编辑', { exact: true }).waitFor()
          await page.waitForFunction(() => window.__imageEditorDebug?.getSessionSummary()?.draftDurable)
          assert.equal(commandBodies.length, 2)
          await other.bringToFront()
          await commitNumber(x(other), 41)
          await other.waitForFunction(() => window.__imageEditorDebug?.getSessionRevision() === '3')
          await other.waitForFunction(() => window.__imageEditorDebug?.getTelemetry()?.previewMode === 'hd')
          await other.mouse.move(5, 5)
          const otherCanvas = other.locator('.cc-image-viewport canvas').first()
          const remoteHash = createHash('sha256').update(await otherCanvas.screenshot()).digest('hex')
          await page.bringToFront()
          await network(false)
          const handle = editor.getByRole('button', { name: '处理冲突' })
          await handle.click()
          const dialog = page.getByRole('dialog', { name: '处理版本冲突' })
          await dialog.getByText('放弃本机改动').click()
          await page.getByRole('dialog', { name: '放弃本机未同步的编辑？' }).getByText('取消').click()
          await shot(page, 'conflict.png')
          await dialog.getByText('返回编辑').click()
          const sent = commandBodies.length
          await page.reload({ waitUntil: 'domcontentloaded' })
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await handle.click()
          assert.equal(commandBodies.length, sent, 'a known conflict must not replay on reload')
          await dialog.getByText('另存为图层组').click()
          await saved(4)
          const read = async () => {
            const res = await context.request.get(api + '/api/v1/creative/documents/' + fixtureDoc + '?image_render=affine-v1', {
              headers: { authorization: 'Bearer ' + process.env.I1_SOURCE_TEST_TOKEN },
            })
            assert.equal(res.status(), 200)
            return (await res.json()).image
          }
          const image = await read()
          const [remote, group, local, added] = image.layers
          assert.equal(image.layers.length, 4)
          assert.equal(remote.offset_x, 41)
          assert.equal(group.kind, 'group')
          assert.equal(group.visible, false)
          assert.equal(group.name, '未合并的改动')
          assert.equal(local.offset_x, 17)
          assert.equal(local.manifest_root_id, remote.manifest_root_id)
          assert.equal(local.parent_id, group.id)
          assert.equal(added.parent_id, group.id)
          assert.ok(added.manifest_root_id)
          assert.equal(commandBodies.length, 5)
          assert.equal(sourcePosts.length, 1)
          await other.close()
          // The confirmation banner consumes viewport height. Compare the
          // same camera and surface before copying, after, and after reload.
          const viewportHeight = () => viewport.evaluate((el) => el.clientHeight)
          const withNotice = await viewportHeight()
          await editor.getByRole('button', { name: '关闭提示' }).click()
          await shot(page, 'conflict-saved.png')
          const afterNotice = await viewportHeight()
          assert.ok(afterNotice > withNotice)
          const cloud = await hd()
          console.log('Cloud comparison', { withNotice, afterNotice, remoteHash, cloud })
          await page.reload({ waitUntil: 'domcontentloaded' })
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await saved(4)
          assert.equal(await viewportHeight(), afterNotice)
          assert.equal(await hd(), cloud)
          await shot(page, 'conflict-reopened.png')
          assert.equal(cloud, remoteHash, 'hidden group must preserve the other tab’s image')
          assert.deepEqual(await read(), image)
          assert.deepEqual(pageErrors, [])
          assert.deepEqual(consoleErrors, [])
          console.log('PASS offline edits, real two-tab 409, conflict recovery, copy and reopen',
            { cloud, tileUploads, tileBytes, browser: browser.version() })
          return
        }
        if (process.env.I1_TRANSFORM_SOURCE === '1') {
          const readLayer = async () => {
            const res = await context.request.get(api + '/api/v1/creative/documents/' + fixtureDoc + '?image_render=affine-v1', {
              headers: { authorization: 'Bearer ' + process.env.I1_SOURCE_TEST_TOKEN },
            })
            assert.equal(res.status(), 200)
            return (await res.json()).image.layers[0]
          }
          const bar = editor.locator('.cc-image-optionsbar')
          const enter = async () => {
            await editor.getByRole('button', { name: '自由变换', exact: true }).click()
            await box.waitFor()
          }
          const confirm = async (rev) => {
            await bar.getByText('确认变换').click()
            await saved(rev)
            await box.waitFor({ state: 'detached' })
          }
          const reopen = async (rev) => {
            await page.reload({ waitUntil: 'domcontentloaded' })
            await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
            await saved(rev)
          }
          const initial = await readLayer()
          await enter()
          await bar.getByLabel('缩放百分比').fill('4')
          await bar.getByLabel('旋转角度').fill('17')
          await confirm(3)
          const small = await readLayer()
          assert.equal(small.transform_source.manifest_root_id, initial.manifest_root_id)
          assert.equal(small.transform_source.scale_x, 0.04)
          assert.equal(small.manifest_root_id, initial.manifest_root_id)
          assert.ok(small.transform_source.sampling)
          assert.ok(small.pixel_bounds.width < 512)
          const shrunk = await hd()
          assert.notEqual(shrunk, before)
          await reopen(3)
          assert.equal(await hd(), shrunk)
          await enter()
          assert.equal(await bar.getByLabel('缩放百分比').inputValue(), '4')
          assert.equal(await bar.getByLabel('旋转角度').inputValue(), '17')
          await bar.getByLabel('缩放百分比').fill('13')
          await bar.getByLabel('旋转角度').fill('-12')
          await confirm(4)
          assert.equal((await readLayer()).transform_source.manifest_root_id, initial.manifest_root_id)
          await enter()
          await bar.getByLabel('缩放百分比').fill('4')
          await bar.getByLabel('旋转角度').fill('17')
          await confirm(5)
          const repeated = await readLayer()
          assert.deepEqual(repeated.pixel_bounds, small.pixel_bounds)
          assert.equal(repeated.manifest_root_id, small.manifest_root_id, 'same transform must reproduce the same pixels')
          const uploads = tileUploads
          await enter()
          await bar.getByText('原始大小').click()
          await shot(page, 'transform-original.png')
          await confirm(6)
          const restored = await readLayer()
          assert.deepEqual(restored, initial)
          await shot(page, 'transform-restored.png')
          assert.equal(restored.transform_source, undefined)
          assert.equal(await hd(), before)
          await editor.getByRole('button', { name: '撤销本人操作' }).click()
          await saved(7)
          assert.deepEqual((await readLayer()).transform_source, small.transform_source)
          await editor.getByRole('button', { name: '重做', exact: true }).click()
          await saved(8)
          await reopen(8)
          assert.equal(await hd(), before)
          assert.equal(tileUploads, uploads)
          assert.equal(sourcePosts.length, originals)
          assert.deepEqual(pageErrors, [])
          assert.deepEqual(consoleErrors, [])
          console.log('PASS reversible source', { before, shrunk, small: small.pixel_bounds, tileUploads, tileBytes })
          return
        }
        await page.locator('.cc-image-optionsbar').getByText('置入图片').click()
        await page.locator('.cc-image-dropzone input').setInputFiles(process.env.I1_IMPORT_PHOTO)
        await box.waitFor()
        const warm = performance.now()
        await page.keyboard.press('Enter')
        await saved(3)
        assert.equal(sourcePosts.length, originals, 'repeat import sent the original twice')
        assert.equal(tileUploads, coldUploads)
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS source import', { visibleMs, editableMs, savedMs, lookupSizes, before,
          warmMs: Math.round(performance.now() - warm), sourceMode, tileUploads, tileBytes })
        return
      }
      if (measureCache) {
        const durable = () => page.waitForFunction(() => window.__imageEditorDebug?.getSessionSummary()?.draftDurable)
        const usage = () => page.evaluate(() => window.__imageEditorDebug.getSessionSummary().pixelUsage)
        await durable()
        const first = await usage()
        await page.locator('.cc-image-optionsbar').getByText('置入图片').click()
        await page.locator('.cc-image-dropzone input').setInputFiles(process.env.I1_IMPORT_PHOTO)
        await box.waitFor()
        await page.keyboard.press('Enter')
        await page.waitForFunction(() => document.querySelectorAll('.cc-image-layer-row').length === 2)
        await durable()
        const twice = await usage()
        assert.equal(twice.logical, first.logical * 2)
        assert.equal(twice.unique, first.unique)
        assert.equal(twice.bytes, first.bytes)
        assert.equal(twice.resident, first.resident)
        const files = () => page.evaluate(async () => {
          let blocks = 0, bytes = 0
          const walk = async (dir) => {
            for await (const [name, entry] of dir.entries()) {
              if (entry.kind === 'directory') await walk(entry)
              else if (name.startsWith('block-')) {
                blocks++
                bytes += (await entry.getFile()).size
              }
            }
          }
          const root = await navigator.storage.getDirectory()
          await walk(await (await root.getDirectoryHandle('creative-image')).getDirectoryHandle('draft-v1'))
          return { blocks, bytes }
        })
        const disk = await files()
        assert.equal(disk.bytes, first.unique)
        await editor.getByRole('button', { name: '性能与快捷键设置' }).click()
        await shot(page, 'photo-cache.png')
        await editor.getByText('释放可重新读取的像素缓存').click()
        const after = await usage()
        assert.equal(after.resident, 0)
        await editor.getByRole('button', { name: '完成', exact: true }).click()
        paused = false
        hold.resolve()
        await saved(3)
        await page.waitForFunction(() => window.__imageEditorDebug.getSessionSummary().pixelUsage.bytes === 0)
        assert.deepEqual(await files(), { blocks: 0, bytes: 0 })
        assert.equal(docState.layers.length, 2)
        assert.deepEqual(manifestStore.get(docState.layers[0].manifest_root_id).tiles,
          manifestStore.get(docState.layers[1].manifest_root_id).tiles)
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS shared photo and cold cache', { first, twice, disk, after })
        return
      }
      await saved(2)
      const savedMs = Math.round(performance.now() - start)
      assert.equal(docState.layers.length, 1)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      const elapsed = (t) => Math.round(t - start)
      const slots = manifestStore.get(docState.layers[0].manifest_root_id).tiles
      const fingerprint = createHash('sha256')
      for (const { tx, ty, tile_id } of slots) {
        fingerprint.update(`${tx},${ty}:`).update(dynamicTileBytes.get(tile_id))
      }
      await page.waitForFunction(() => window.__imageEditorDebug.getTelemetry()?.previewMode === 'hd')
      console.log('Photo import', { visibleMs, editableMs, beforeLookupMs: elapsed(firstLookupAt),
        firstAuthorizeMs: elapsed(firstAuthorizeAt), firstPutMs: elapsed(firstPutAt), lastPutMs: elapsed(lastPutAt),
        lastCompleteMs: elapsed(lastCompleteAt), savedMs, lookupSizes, authorizationSizes,
        canvas: docState.canvas, tiles: tileSeq - 1, fingerprint: fingerprint.digest('hex'),
        bytes: [...dynamicTileBytes].filter(([key]) => key.startsWith('tile_')).reduce((n, [, bytes]) => n + bytes.length, 0) })
      await shot(page, 'import-photo.png')
      if (process.env.I2_THUMBNAIL_IMPORT === '1') {
        const thumb = editor.locator('.cc-image-layer-thumb.is-pixels canvas[data-ready="true"]')
        const image = () => thumb.evaluate((c) => ({ source: c.dataset.source, pixels: c.toDataURL() }))
        const imported = await image()
        assert.equal(imported.source, 'memory')
        const beforeReload = traffic.reads
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        const reopened = await image()
        assert.equal(reopened.pixels, imported.pixels)
        assert.notEqual(reopened.source, 'render')
        await page.waitForFunction(() => window.__imageEditorDebug?.getTelemetry()?.previewMode === 'hd')
        const reads = traffic.reads - beforeReload
        console.log('First fitted view after import and reload', { reads, tiles: slots.length })
        assert.equal(reads, 0, 'the newly published fitted tiles should already be cached')
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS import, whole-page reload and identical cached thumbnail', imported.source, reopened.source)
        return
      }
      const coldSeq = tileSeq
      await page.locator('.cc-image-optionsbar').getByText('置入图片').click()
      await page.locator('.cc-image-dropzone input').setInputFiles(process.env.I1_IMPORT_PHOTO)
      await box.waitFor()
      const warm = performance.now()
      await page.keyboard.press('Enter')
      await saved(3)
      assert.equal(tileSeq, coldSeq, 'warm photo must not request another upload')
      assert.deepEqual(manifestStore.get(docState.layers[1].manifest_root_id).tiles, slots)
      console.log('Warm photo from confirm', { savedMs: Math.round(performance.now() - warm) })
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      return
    }
    if (importStress) {
      const placeGrid = async (variant) => viewport.evaluate(async (element, changed) => {
        const canvas = new OffscreenCanvas(4096, 4608)
        const ctx = canvas.getContext('2d')
        for (let i = 0; i < 72; i++) {
          ctx.fillStyle = `rgb(${i * 3}, ${changed && i % 8 === 0 ? 170 : 80}, 195)`
          ctx.fillRect((i % 8) * 512, Math.floor(i / 8) * 512, 512, 512)
        }
        const transfer = new DataTransfer()
        transfer.items.add(new File([await canvas.convertToBlob()], 'grid.png', { type: 'image/png' }))
        element.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
      }, variant)
      await placeGrid(false)
      await editor.getByRole('button', { name: '立即重试' }).waitFor()
      assert.equal(putAttempts.get(failPutID), 3, 'one failed PUT exhausts its two retries')
      assert.equal(docRevision, 1)
      assert.equal(manifestSeq, 1, 'an incomplete import must not create a manifest')
      assert.equal(authorizationSizes.length, 2, 'never authorize a prefetched batch after failure')
      const settled = tileStore.size
      assert.ok(settled > 0 && settled < 72)
      const beforeRetry = tileSeq
      // Allow the automatic timer to resume without a click.
      await saved(2)
      assert.equal(tileSeq - beforeRetry, 72 - settled, 'retry must reuse settled tiles')
      assert.equal(putAttempts.get('tile_1'), 1, 'the initial slow PUT must not be repeated')
      const first = manifestStore.get(docState.layers[0].manifest_root_id).tiles
      assert.equal(first.length, 72)
      assert.equal(new Set(first.map((s) => s.tile_id)).size, 72)
      const beforeMixed = tileSeq
      await placeGrid(true)
      await box.waitFor()
      await page.keyboard.press('Enter')
      await saved(3)
      assert.equal(tileSeq - beforeMixed, 9, 'only changed tiles should be uploaded')
      const second = manifestStore.get(docState.layers[1].manifest_root_id).tiles
      assert.equal(second.length, 72)
      second.forEach(({ tx, ty, tile_id }, i) => {
        assert.equal(ty * 8 + tx, i)
        assert.equal(tile_id === first[i].tile_id, i % 8 !== 0)
      })
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      console.log('PASS import: slow PUT, failed batch, retry, mixed cache hits', { settled, lookupSizes, authorizationSizes })
      return
    }
    failNextCompletion = true
    const bigBrush = process.env.I3_BRUSH === '1' && process.env.I3_CONTINUITY === 'large'
    const importSize = bigBrush ? [8000,6000] : [1600,1200]
    await drop(...importSize)
    await editor.getByRole('button', { name: '重试保存' }).waitFor()
    assert.equal(docRevision, 1, 'failed completion must not commit the provisional canvas')
    await editor.getByRole('button', { name: '重试保存' }).click()
    await saved(2)
    assert.deepEqual([docState.canvas.width, docState.canvas.height], importSize)
    assert.equal(docState.layers.length, 1)
    assert.equal(docState.layers[0].offset_x, 0)
    assert.equal(docState.layers[0].offset_y, 0)
    assert.equal(strictCommandValidations, 1)
    assert.ok(dynamicTileBytes.size > 0)
    const sent = tileSeq
    const frame = await page.locator('.cc-image-canvas-frame').boundingBox()
    const vp = await viewport.boundingBox()
    assert.ok(frame.width <= vp.width && frame.height <= vp.height)
    await shot(page, 'import-first.png')
    if (process.env.I4_EXTENDED) {
      const props = editor.locator('.cc-adjustment')
      const button = name => editor.getByRole('button', { name, exact:true })
      const settings = () => docState.layers.at(-1).adjustment.settings
      let rev = 2
      const create = async name => {
        await button('新建调整图层').click()
        const menu = editor.locator('[data-adjustment-menu]')
        assert.equal(await menu.getByRole('menuitem').count(),18)
        if (rev === 2) await shot(page,'adjustment-menu.png')
        await menu.getByRole('menuitem',{ name,exact:true }).click()
        await saved(++rev)
        assert.equal(docState.layers.at(-1).name,name)
        assert.ok(await props.evaluate(el => el.scrollWidth <= el.clientWidth + 1),name)
      }
      const change = async (name,n) => {
        await commitNumber(props.getByLabel(name,{ exact:true }),n)
        await saved(++rev)
      }
      await create('亮度/对比度')
      await change('色温',32)
      await button('重置色温').click()
      await saved(++rev)
      assert.deepEqual(settings(),{ brightness:0,contrast:0 })
      await change('色温',32)
      await change('色调',-12)
      await change('饱和度',44)
      assert.deepEqual(settings(),{ brightness:0,contrast:0,temperature:32,tint:-12,saturation:44 })
      await shot(page,'white-balance.png')
      await create('颜色与自然饱和度')
      await change('自然饱和度',49)
      await create('清晰度/去雾')
      const clarityRange = props.getByRole('slider',{ name:'清晰度滑条', exact:true })
      await clarityRange.click({ position:{x:18,y:7} })
      await saved(++rev)
      const adjusted = settings().clarity
      assert.notEqual(adjusted,0)
      assert.ok(await clarityRange.evaluate(el => document.activeElement===el))
      await page.keyboard.press('Control+z')
      await saved(++rev)
      assert.equal(settings().clarity,0)
      await page.keyboard.press('Control+Shift+z')
      await saved(++rev)
      assert.equal(settings().clarity,adjusted)
      await clarityRange.press('ArrowRight')
      await saved(++rev)
      assert.equal(settings().clarity,adjusted+1)
      await page.keyboard.press('Meta+z')
      await saved(++rev)
      assert.equal(settings().clarity,adjusted)
      await props.getByLabel('清晰度',{exact:true}).focus()
      await page.keyboard.press('Meta+Shift+z')
      await saved(++rev)
      assert.equal(settings().clarity,adjusted+1)
      await change('清晰度',38)
      await change('去雾',27)
      const sharpness = props.getByRole('slider',{ name:'锐度滑条', exact:true })
      assert.equal(await sharpness.inputValue(),'0')
      await sharpness.press('End')
      await saved(++rev)
      assert.deepEqual(settings(),{ clarity:38,dehaze:27,sharpness:100 })
      await page.keyboard.press('Control+z')
      await saved(++rev)
      assert.deepEqual(settings(),{ clarity:38,dehaze:27 })
      await page.keyboard.press('Control+Shift+z')
      await saved(++rev)
      assert.equal(await sharpness.inputValue(),'100')
      await button('重置锐度').click()
      await saved(++rev)
      assert.deepEqual(settings(),{ clarity:38,dehaze:27 })
      await change('锐度',65)
      const masking = props.getByRole('slider',{ name:'锐化蒙版滑条', exact:true })
      const box = await masking.boundingBox()
      const moveMask = f => page.mouse.move(box.x + box.width*f,box.y + box.height/2)
      // The imported gradient is smooth and colored. High masking should
      // give black in the center, including when Alt changes mid-gesture.
      const checkPreview = async (black) => {
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
        const bytes = await page.screenshot({clip:{ x:Math.floor(frame.x+frame.width/2),
          y:Math.floor(frame.y+frame.height/2),width:4,height:4 }})
        const rgb = await page.evaluate(async bytes => {
          const image = await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:'image/png'}))
          const ctx = new OffscreenCanvas(4,4).getContext('2d')
          ctx.drawImage(image,0,0)
          image.close()
          return [...ctx.getImageData(0,0,1,1).data.slice(0,3)]
        },[...bytes])
        assert.ok(black ? Math.max(...rgb)<8 : Math.max(...rgb)-Math.min(...rgb)>10,'mask preview '+[black,...rgb])
      }
      await page.keyboard.down('Alt')
      await moveMask(0.1)
      await page.mouse.down()
      await moveMask(0.8)
      await checkPreview(true)
      await page.keyboard.up('Alt')
      await checkPreview(false)
      await page.keyboard.down('Alt')
      await checkPreview(true)
      assert.equal(docRevision,rev)
      await page.mouse.up()
      await checkPreview(false)
      await page.keyboard.up('Alt')
      await saved(++rev)
      const maskAmount = settings().masking
      assert.ok(maskAmount > 70 && maskAmount < 90)
      assert.equal(settings().sharpness,65)
      await moveMask(0.8)
      await page.mouse.down()
      await page.keyboard.down('Alt')
      await moveMask(0.5)
      await checkPreview(true)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await page.keyboard.up('Alt')
      await checkPreview(false)
      assert.equal(docRevision,rev)
      assert.equal(await masking.inputValue(),String(maskAmount))
      await shot(page,'sharpness.png')
      const sharpID = docState.layers.at(-1).id
      await create('色相/饱和度')
      await props.getByLabel('着色').check()
      await saved(++rev)
      await change('色相',270)
      assert.equal(settings().colorize[0],270)
      await props.getByLabel('着色').uncheck()
      await saved(++rev)
      assert.deepEqual(settings().master,[0,0,0])
      assert.equal(settings().colorize,undefined)
      await create('可选颜色')
      await props.getByRole('combobox',{ name:'可选颜色范围' }).click()
      await page.getByRole('option',{ name:'中性色',exact:true }).click()
      await change('青色',23)
      await props.getByLabel('绝对').check()
      await saved(++rev)
      assert.equal(settings().neutrals[0],23)
      assert.ok(settings().absolute)
      await shot(page,'selective.png')
      await create('渐变映射')
      const dragStop = async (i,percent) => {
        const bar = await props.locator('.cc-gradient-map').boundingBox()
        const stop = await button('色标 '+i).boundingBox()
        await page.mouse.move(stop.x+6,stop.y+6)
        await page.mouse.down()
        await page.mouse.move(bar.x+bar.width*percent/100,stop.y+6,{steps:6})
        await page.mouse.up()
        await saved(++rev)
        assert.equal(settings().stops[i-1][0],percent)
      }
      await dragStop(1,15)
      await dragStop(2,85)
      await shot(page,'gradient-ends.png')
      await page.keyboard.press('Control+z')
      await saved(++rev)
      assert.deepEqual(settings().stops.map(([x])=>x),[15,100])
      await page.keyboard.press('Control+Shift+z')
      await saved(++rev)
      assert.deepEqual(settings().stops.map(([x])=>x),[15,85])
      await change('位置',100)
      await dragStop(1,0)
      await button('添加色标').click()
      await saved(++rev)
      const handle = await button('色标 2').boundingBox()
      await page.mouse.move(handle.x+6,handle.y+6)
      await page.mouse.down()
      await page.mouse.move(handle.x+42,handle.y+6,{ steps:4 })
      await page.keyboard.press('Control+z')
      await page.keyboard.press('Meta+z')
      await page.keyboard.press('b')
      assert.ok(await button('色标 2').evaluate(el => el.hasAttribute('data-adjustment-drag')))
      await page.keyboard.press('Escape')
      await page.mouse.up()
      assert.equal(await props.locator('[data-adjustment-drag]').count(),0)
      assert.equal(settings().stops[1][0],50)
      assert.equal(docRevision,rev)
      await page.mouse.move(handle.x+6,handle.y+6)
      await page.mouse.down()
      await page.mouse.move(handle.x+44,handle.y+6,{ steps:8 })
      await page.mouse.up()
      await saved(++rev)
      assert.ok(settings().stops[1][0]>55)
      await props.getByLabel('反向').check()
      await saved(++rev)
      await shot(page,'gradient-map.png')
      await button('删除色标').click()
      await saved(++rev)
      assert.equal(settings().stops.length,2)
      await button('撤销本人操作').click()
      await saved(++rev)
      assert.equal(settings().stops.length,3)
      await button('重做').click()
      await saved(++rev)
      assert.equal(settings().stops.length,2)
      await create('曝光度')
      await change('曝光度',1.25)
      assert.equal(settings().exposure,125)
      await create('照片滤镜')
      const swatch = props.locator('input[type=color]')
      const original = settings().color
      const inputColors = async (confirm) => swatch.evaluate((el,confirm) => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set
        for (const hex of ['#123456','#112233','#012345','#aabbcc','#777777']) {
          set.call(el,hex)
          el.dispatchEvent(new Event('input',{bubbles:true}))
        }
        if (confirm) el.dispatchEvent(new Event('change',{bubbles:true}))
      },confirm)
      await inputColors(false)
      await page.keyboard.press('Escape')
      assert.equal(settings().color,original)
      assert.equal(await swatch.inputValue(),'#ec8a00')
      await inputColors(true)
      await saved(++rev)
      assert.equal(settings().color,0x777777)
      await button('撤销本人操作').click()
      await saved(++rev)
      assert.equal(settings().color,original)
      await change('浓度',50)
      await create('黑白')
      await change('红色',52)
      await create('通道混合器')
      await change('蓝色',-50)
      const mono = props.getByLabel('单色',{exact:true})
      await mono.check()
      await saved(++rev)
      await change('蓝色',72)
      await mono.uncheck()
      await saved(++rev)
      assert.equal(settings().red[2],-50)
      assert.equal(settings().gray[2],72)
      await create('颗粒')
      await change('数量',20)
      await create('反相')
      await create('阈值')
      await change('阈值',50)
      await create('色调分离')
      await change('色阶',8)
      await create('颜色查找')
      await props.locator('input[type=file]').setInputFiles({ name:'test.cube',mimeType:'text/plain',
        buffer:Buffer.from('LUT_3D_SIZE 2\n0 0 0\n0 1 0\n1 0 0\n1 1 0\n0 0 1\n0 1 1\n1 0 1\n1 1 1') })
      await saved(++rev)
      assert.equal(settings().cube.length,4913)
      assert.equal(settings().cube[16],0x00ff00)
      await change('强度',45)
      rejectOversize = true
      await commitNumber(props.getByLabel('强度',{ exact:true }),80)
      await button('处理超限').click()
      const dialog = page.getByRole('dialog',{ name:'处理保存超限' })
      await dialog.waitFor()
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth+1))
      await shot(page,'size-recovery.png')
      await dialog.getByRole('button',{ name:'撤回超限操作' }).click()
      await dialog.waitFor({state:'detached'})
      assert.equal(docRevision,rev)
      assert.equal(settings().strength,45)
      await button('撤销本人操作').click()
      await saved(++rev)
      assert.equal(settings().strength,100)
      await change('强度',60)
      assert.equal(settings().strength,60)
      assert.equal(tileSeq,sent)
      assert.deepEqual(pageErrors,[])
      assert.deepEqual(consoleErrors,[])
      while (docState.layers.length < 23) await create('反相')
      const hint = editor.locator('.cc-image-capacity-note')
      assert.equal((await hint.innerText()).trim(),'图层较多，编辑时可能会变慢。')
      assert.ok(await hint.evaluate(el => el.getBoundingClientRect().height < 35))
      await shot(page,'layer-hint.png')
      await page.reload({waitUntil:'domcontentloaded'})
      await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
      await saved(rev)
      await editor.locator('[data-layer-id="'+sharpID+'"] .cc-image-layer-text').click()
      assert.equal(await masking.inputValue(),String(maskAmount))
      assert.equal(await sharpness.inputValue(),'65')
      assert.deepEqual(pageErrors,[])
      assert.deepEqual(consoleErrors,[])
      console.log('PASS I4 extended adjustments',rev)
      return
    }
    if (process.env.I4_FOCUS) {
      const list = editor.locator('.cc-image-layer-list')
      const row = id => list.locator('[data-layer-id="' + id + '"]')
      const selected = () => list.locator('[aria-selected=true]').evaluateAll(rows => rows.map(r => r.dataset.layerId))
      const offset = () => list.evaluate(el => el.scrollTop)
      const press = async (key, revision) => {
        await page.keyboard.press(key)
        await saved(revision)
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      }
      for (let revision = 3; revision <= 19; revision++) await press('n', revision)
      const middle = docState.layers[7].id
      await row(middle).locator('.cc-image-layer-text').click()
      await list.evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2 })
      const scroll = await offset()
      assert.ok(scroll > 0)
      await press('Shift+j', 20)
      const copy = docState.layers.at(-1).id
      assert.deepEqual(await selected(), [copy])
      await press('Control+z', 21)
      assert.deepEqual(await selected(), [middle], 'undo duplicate should return to source')
      assert.ok(Math.abs(await offset() - scroll) < 2)
      await press('Control+Shift+z', 22)
      assert.deepEqual(await selected(), [copy])
      await editor.getByRole('button', { name:'删除图层', exact:true }).click()
      await saved(23)
      assert.deepEqual(await selected(), [middle])
      await press('Meta+z', 24)
      assert.deepEqual(await selected(), [copy])
      await press('Meta+Shift+z', 25)
      assert.deepEqual(await selected(), [middle])
      await editor.getByRole('button', { name:'添加图层蒙版', exact:true }).click()
      await saved(26)
      const mask = row(middle).locator('.cc-image-mask-thumb')
      assert.equal(await mask.getAttribute('aria-pressed'), 'true')
      await press('n', 27)
      const added = docState.layers.at(-1).id
      await press('Control+z', 28)
      assert.deepEqual(await selected(), [middle])
      assert.equal(await mask.getAttribute('aria-pressed'), 'true')
      await press('Control+Shift+z', 29)
      assert.deepEqual(await selected(), [added])
      await row(middle).locator('.cc-image-layer-text').click({ modifiers:['Shift'] })
      await press('Control+g', 30)
      const group = docState.layers.at(-1).id
      await press('Control+z', 31)
      assert.deepEqual(await selected(), [added, middle])
      await press('Control+Shift+z', 32)
      assert.deepEqual(await selected(), [group])
      await row(middle).locator('.cc-image-layer-text').click()
      await press('Control+z', 33)
      assert.deepEqual(await selected(), [middle], 'manual selection must win')
      await press('Control+Shift+z', 34)
      assert.deepEqual(await selected(), [middle])
      await row(middle).locator('.cc-image-eye').click()
      await saved(35)
      await list.evaluate(el => { el.scrollTop = el.scrollHeight })
      const bottom = await offset()
      await press('Control+z', 36)
      assert.equal(await offset(), bottom, 'no scroll on undo of a property')
      await press('Control+Shift+z', 37)
      assert.equal(await offset(), bottom, 'no scroll on redo of a property')
      assert.deepEqual(await selected(), [middle])
      assert.deepEqual(pageErrors, [])
      console.log('PASS layer focus: duplicate, delete, mask, group, manual focus and viewport', { scroll, bottom })
      return
    }
    if (process.env.I4_MERGE) {
      const button = name => editor.getByRole('button', { name, exact:true })
      await page.keyboard.press('v')
      await commitNumber(editor.locator('.cc-image-optionsbar').getByLabel('偏移 X'), 10)
      await saved(3)
      await button('新建调整图层').click()
      await editor.getByRole('menuitem', {name:'亮度/对比度'}).click()
      await saved(4)
      await commitNumber(editor.locator('.cc-adjustment').getByLabel('亮度', {exact:true}), 110)
      await saved(5)
      await editor.getByRole('combobox', { name:'图层混合模式' }).click()
      await page.getByRole('option', { name:'溶解', exact:true }).click()
      await saved(6)
      await commitNumber(editor.locator('.cc-image-layer-controls').getByLabel('不透明度', {exact:true}), 50)
      await saved(7)
      await page.keyboard.press('h')
      await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom:1, panX:0, panY:0 }))
      const proof = async name => {
        await page.mouse.move(2, 2)
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
        await page.waitForFunction(() => window.__imageEditorDebug.getTelemetry().previewMode === 'hd')
        const bytes = await page.screenshot({ clip:{ x:Math.floor(vp.x + vp.width/2 - 80),
          y:Math.floor(vp.y + vp.height/2 - 80), width:160, height:160 } })
        if (screenshotDir) writeFileSync(join(screenshotDir, name + '.png'), bytes)
        return createHash('sha256').update(bytes).digest('hex')
      }
      assert.equal(docState.layers[0].offset_x, 10)
      assert.equal(docState.layers[1].blend_mode, 'dissolve')
      const before = await proof('before')
      await (await layerMenuItem(editor, '向下合并')).click()
      await saved(8)
      assert.equal(docState.layers.length, 1)
      assert.equal(docState.layers[0].offset_x, 10)
      assert.equal(await proof('after'), before, 'dissolve lost document-space origin on merge')
      const original = structuredClone(docState.layers[0])
      const brightness = async (rev, value) => {
        await button('新建调整图层').click()
        await editor.getByRole('menuitem', {name:'亮度/对比度'}).click()
        await saved(rev)
        await commitNumber(editor.locator('.cc-adjustment').getByLabel('亮度', {exact:true}), value)
        await saved(rev + 1)
      }
      await page.keyboard.press('Shift+j')
      await saved(9)
      await brightness(10, -45)
      const first = await proof('non-bottom')
      assert.notEqual(first, before)
      await (await layerMenuItem(editor, '向下合并')).click()
      await saved(12)
      assert.equal(docState.layers.length, 2)
      assert.deepEqual(docState.layers[0], original)
      assert.equal(await proof('non-bottom-result'), first)
      const row = id => editor.locator('[data-layer-id="' + id + '"]')
      await row(docState.layers.at(-1).id).locator('.cc-image-eye').click()
      await saved(13)
      const hidden = structuredClone(docState.layers.at(-1))
      assert.equal(hidden.visible, false)
      await brightness(14, -70)
      const withHidden = structuredClone(docState.layers)
      assert.ok(await (await layerMenuItem(editor, '向下合并')).isDisabled())
      await page.keyboard.press('Escape')
      const reference = await proof('skip-hidden')
      for (const mode of ['selected', 'menu', 'shortcut']) {
        if (mode === 'selected') {
          await row(original.id).locator('.cc-image-layer-text').click({modifiers:['Shift']})
          await row(hidden.id).locator('.cc-image-layer-text').click({modifiers:['Shift']})
          assert.equal(await editor.locator('.cc-image-layer-row[aria-selected=true]').count(), 3)
          await (await layerMenuItem(editor, '合并所选图层')).click()
        } else if (mode === 'menu') {
          await button('图层操作').click()
          await editor.getByRole('menuitem', {name:'合并可见图层'}).click()
        } else await page.keyboard.press('Control+Shift+e')
        const rev = { selected:16, menu:18, shortcut:20 }[mode]
        await saved(rev)
        assert.equal(docState.layers.length, 2)
        assert.deepEqual(docState.layers.find(l => l.id === hidden.id), hidden)
        assert.equal(await proof('skip-hidden-' + mode), reference)
        if (mode !== 'shortcut') {
          await button('撤销本人操作').click()
          await saved(rev + 1)
          assert.deepEqual(docState.layers, withHidden)
        }
      }
      await page.reload({waitUntil:'domcontentloaded'})
      await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
      await saved(20)
      await row(hidden.id).locator('.cc-image-eye').click()
      await saved(21)
      assert.equal(docState.layers.find(l => l.id === hidden.id).visible, true)
      const visibleID = docState.layers.find(l => l.id !== hidden.id).id
      await row(visibleID).locator('.cc-image-layer-text').click()
      await row(hidden.id).locator('.cc-image-layer-text').click({ modifiers:['Shift'] })
      await page.keyboard.press('Control+g')
      await saved(22)
      const group = docState.layers.find(l => l.kind === 'group')
      await row(hidden.id).locator('.cc-image-eye').click()
      await saved(23)
      await row(visibleID).locator('.cc-image-layer-text').click()
      await brightness(24, 40)
      await page.keyboard.press('h')
      await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom:1, panX:0, panY:0 }))
      const grouped = await proof('group')
      await page.keyboard.press('Meta+Shift+e')
      await saved(26)
      assert.equal(docState.layers.length, 3)
      assert.equal(docState.layers.find(l => l.id === hidden.id).parent_id, group.id)
      assert.equal(docState.layers.find(l => l.id === hidden.id).visible, false)
      assert.equal(docState.layers.at(-1).parent_id, null)
      assert.equal(await proof('group-result'), grouped)
      assert.deepEqual(pageErrors, [])
      console.log('PASS I4 dissolve, non-bottom adjustment, hidden selected, merge visible, undo, reopen and group', before)
      return
    }
    if (process.env.I4_ADJUSTMENTS) {
      const button = name => editor.getByRole('button', { name, exact: true })
      const create = async (name) => {
        await button('新建调整图层').click()
        await editor.getByRole('menuitem', { name, exact: true }).click()
      }
      const target = () => docState.layers.at(-1)
      const original = docState.layers[0].manifest_root_id
      const ants = editor.locator('.cc-image-ants[data-max-coverage="255"]')
      const props = editor.locator('.cc-adjustment')
      const { keyboard, mouse } = page
      await keyboard.press('m')
      await mouse.move(frame.x + frame.width * .2, frame.y + frame.height * .25)
      await mouse.down()
      await mouse.move(frame.x + frame.width * .8, frame.y + frame.height * .75, { steps: 5 })
      await mouse.up()
      await ants.waitFor()
      await create('曲线')
      await saved(3)
      assert.equal(target().adjustment.type, 'curves')
      assert.equal(target().mask.default_fill, 'black')
      assert.ok(manifestStore.has(target().mask.manifest_root_id))
      await ants.waitFor({ state: 'detached' })
      await button('撤销本人操作').click()
      await saved(4)
      await ants.waitFor()
      assert.equal(docState.layers.length, 1)
      await button('重做').click()
      await saved(5)
      await ants.waitFor({ state: 'detached' })
      await button('曲线属性').click()
      await props.locator('[data-histogram=ready]').waitFor()
      const graph = props.locator('.cc-curve-plot')
      await graph.click({ position: { x: 55, y: 42 } })
      await saved(6)
      assert.equal(target().adjustment.settings.rgb.length, 3)
      await keyboard.press('Shift+ArrowUp')
      await saved(7)
      await keyboard.press('Delete')
      await saved(8)
      assert.equal(target().adjustment.settings.rgb.length, 2)
      const divider = editor.getByRole('separator', { name: '调整属性与图层上下比例' })
      const body = editor.locator('.cc-image-props-body')
      const dividerY = async () => (await divider.boundingBox()).y
      const checkPanelFits = async () => {
        const overflow = await body.evaluate(el => el.scrollHeight - el.clientHeight)
        assert.ok(overflow <= 1, 'default properties panel overflow ' + overflow)
      }
      const resizePanel = async delta => {
        const { x, y, width, height } = await divider.boundingBox()
        await mouse.move(x + width / 2, y + height / 2)
        await mouse.down()
        await mouse.move(x + width / 2, y + height / 2 + delta, { steps: 5 })
        await mouse.up()
        const moved = await dividerY() - y
        assert.ok(Math.abs(moved - delta) <= 1, 'panel moved ' + moved + ' for ' + delta + 'px')
      }
      await resizePanel(-90)
      const compactY = await dividerY()
      await body.hover()
      await mouse.wheel(0, 450)
      await page.waitForFunction(() => document.querySelector('.cc-image-props-body').scrollTop > 0)
      await button('图层蒙版缩略图').click()
      await editor.locator('.cc-image-props h3').getByText('图层蒙版').waitFor()
      assert.equal(await dividerY(), compactY)
      await button('曲线属性').click()
      assert.equal(await dividerY(), compactY)
      assert.equal(await body.evaluate(el => el.scrollTop), 0)
      await resizePanel(90)
      const ratio = await page.evaluate(() => JSON.parse(localStorage.getItem('creative-image-layout:v1')).propsRatio)
      assert.ok(Math.abs(ratio - .42) < .002)

      await button('剪贴到下方图层').click()
      await saved(9)
      assert.ok(target().clipped)
      const before = tileSeq
      for (const width of [1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 768 })
        await props.waitFor()
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
        assert.ok((await viewport.boundingBox()).width >= 520)
        const sizes = await props.evaluate(el => [el.scrollWidth, el.clientWidth])
        assert.ok(sizes[0] <= sizes[1] + 1, 'horizontal overflow ' + sizes)
        const panel = editor.locator('.cc-image-props')
        const measure = await panel.evaluateHandle(el => {
          const sizes = new Set()
          let id
          const step = () => {
            const box = el.getBoundingClientRect()
            sizes.add([box.left, box.top, box.width, box.height, el.scrollHeight].join(','))
            id = requestAnimationFrame(step)
          }
          step()
          return () => { cancelAnimationFrame(id); return [...sizes] }
        })
        await props.getByRole('combobox', { name: '调整通道' }).click()
        await page.getByRole('option', { name: '红', exact: true }).click()
        await props.locator('[data-channel="red"]').waitFor()
        await props.getByRole('combobox', { name: '调整通道' }).click()
        await page.getByRole('option', { name: 'RGB', exact: true }).click()
        await props.locator('[data-channel="rgb"]').waitFor()
        assert.equal((await measure.evaluate(stop => stop())).length, 1)
        await measure.dispose()
        await checkPanelFits()
        await shot(page, 'curves-' + width + '.png')
      }
      const stableY = await dividerY()
      await create('色阶')
      await saved(10)
      assert.equal(await dividerY(), stableY)
      assert.equal(target().mask.default_fill, 'white')
      const gamma = props.getByLabel('输入灰点', { exact: true })
      await gamma.fill('1.3')
      // Wait until the preview has visibly moved the middle handle. The input
      // must compare with the original value even after the next display frame.
      await page.waitForFunction(() => parseFloat(document.querySelector('.cc-levels [data-index="1"]').style.left) < 48)
      assert.equal(docRevision, 10)
      await gamma.press('Enter')
      await saved(11)
      assert.equal(target().adjustment.settings.rgb[1], 130)
      await checkPanelFits()
      await shot(page, 'levels.png')
      await create('色相/饱和度')
      await saved(12)
      const hue = props.getByLabel('色相', { exact: true })
      await hue.fill('45')
      await hue.blur()
      await saved(13)
      assert.equal(target().adjustment.settings.master[0], 45)
      await create('色彩平衡')
      await saved(14)
      assert.equal(await dividerY(), stableY)
      const tracks = await props.getByRole('slider').evaluateAll(nodes =>
        nodes.map(el => getComputedStyle(el).backgroundImage))
      assert.equal(new Set(tracks).size, 3)
      assert.ok(tracks.every(track => track.includes('linear-gradient')))
      await checkPanelFits()
      await shot(page, 'color-balance.png')
      const balance = props.getByLabel('青色 / 红色滑条')
      const track = await balance.boundingBox()
      await mouse.move(track.x + track.width / 2, track.y + track.height / 2)
      await mouse.down()
      await mouse.move(track.x + track.width * .85, track.y + track.height / 2, { steps: 4 })
      assert.ok(Number(await balance.inputValue()) > 0)
      await keyboard.press('Escape')
      await mouse.up()
      assert.equal(await balance.inputValue(), '0')
      assert.equal(docRevision, 14)
      await props.getByLabel('保持明度').click()
      await saved(15)
      assert.equal(target().adjustment.settings.preserve_luminosity, false)
      await create('亮度/对比度')
      await saved(16)
      const slider = await props.getByLabel('亮度滑条').boundingBox()
      for (const cancel of [true, false]) {
        await mouse.move(slider.x + slider.width / 2, slider.y + 4)
        await mouse.down()
        await mouse.move(slider.x + slider.width * .8, slider.y + 4, { steps: 12 })
        assert.equal(docRevision, 16)
        if (cancel) await keyboard.press('Escape')
        await mouse.up()
      }
      await saved(17)
      assert.ok(target().adjustment.settings.brightness > 0)
      await button('按住对比').hover()
      await mouse.down()
      await mouse.up()
      await button('重置调整').click()
      await saved(18)
      assert.equal(target().adjustment.settings.brightness, 0)
      assert.equal(tileSeq, before)
      assert.equal(docState.layers[0].manifest_root_id, original)
      // A held input, a label drag and the curve graph must share the same
      // cancellation semantics. A cancelled preview cannot leave a local edit.
      const value = props.getByLabel('亮度', { exact: true })
      await value.fill('65')
      await value.press('Escape')
      assert.equal(await value.inputValue(), '0')
      const label = await props.locator('[data-value="亮度"] .cc-value-name').boundingBox()
      await mouse.move(label.x + 4, label.y + 4)
      await mouse.down()
      await mouse.move(label.x + 29, label.y + 4, { steps: 4 })
      await mouse.up()
      await saved(19)
      assert.equal(target().adjustment.settings.brightness, 25)
      const selected = target().id
      const second = await context.newPage()
      try {
        second.on('pageerror', e => pageErrors.push(e.message))
        await second.goto(baseURL + '/creative/canvases/qa', { waitUntil: 'domcontentloaded' })
        await second.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await second.waitForFunction(() => window.__imageEditorDebug?.getSessionRevision() === '19')
        await second.getByRole('button', { name: '亮度/对比度属性', exact: true }).click()
        const field = second.locator('.cc-adjustment').getByLabel('亮度', { exact: true })
        assert.equal(await field.inputValue(), '25')
        await commitNumber(field, 31)
        await second.waitForFunction(() => window.__imageEditorDebug?.getSessionRevision() === '20')
        assert.equal(target().id, selected)
        assert.equal(target().adjustment.settings.brightness, 31)
        await page.bringToFront()
        await page.evaluate(() => window.dispatchEvent(new Event('qa:canvas-invalidate')))
        await saved(20)
        assert.equal(await value.inputValue(), '31')
        // Do not move focus away from the photographer's active drag.
        await mouse.move(label.x + 4, label.y + 4)
        await mouse.down()
        await mouse.move(label.x + 19, label.y + 4, { steps: 4 })
        assert.equal(await value.inputValue(), '46')
        await second.getByRole('button', { name: '全部锁定', exact:true }).evaluate(el => el.click())
        await second.waitForFunction(() => window.__imageEditorDebug?.getSessionRevision() === '21')
        await page.evaluate(() => window.dispatchEvent(new Event('qa:canvas-invalidate')))
        await saved(21)
        await mouse.up()
        assert.equal(target().adjustment.settings.brightness, 31)
        await button('另建调整层').click()
        await saved(22)
        assert.equal(target().adjustment.settings.brightness, 46)
        assert.notEqual(target().id, selected)
        // Switching immediately from a typed number to another slider owns
        // two independent history steps, even if the first ACK hasn't arrived.
        await value.fill('52')
        const contrast = await props.getByLabel('对比度滑条').boundingBox()
        await mouse.click(contrast.x + contrast.width * .8, contrast.y + 6)
        await saved(24)
        assert.equal(target().adjustment.settings.brightness, 52)
        assert.ok(target().adjustment.settings.contrast > 0)
        await button('撤销本人操作').click()
        await saved(25)
        assert.deepEqual(target().adjustment.settings, { brightness:52, contrast:0 })
      } finally { await second.close() }
      // Type and start scrubbing the same control in one event, before
      // the next animation frame can publish the typed preview.
      const brightnessLabel = props.locator('[data-value="亮度"] .cc-value-name')
      await value.focus()
      await brightnessLabel.evaluate(el => {
        el.addEventListener('pointerdown', () => {
          const field = el.parentElement.querySelector('input[type=number]')
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '24')
          field.dispatchEvent(new Event('input', { bubbles: true }))
        }, { capture: true, once: true })
      })
      const scrub = await brightnessLabel.boundingBox()
      await mouse.move(scrub.x + 5, scrub.y + 5)
      await mouse.down()
      await mouse.move(scrub.x + 33, scrub.y + 5)
      await mouse.up()
      await saved(27)
      assert.equal(target().adjustment.settings.brightness, 52)
      await button('撤销本人操作').click()
      await saved(28)
      assert.equal(target().adjustment.settings.brightness, 24)
      await create('色阶')
      await saved(29)
      const gray = props.getByRole('slider', { name: '输入灰点手柄' })
      await gray.press('ArrowRight')
      await saved(30)
      assert.equal(target().adjustment.settings.rgb[1], 99)
      assert.ok(await gray.evaluate(el => parseFloat(el.style.left) > 50))
      const handle = await gray.boundingBox()
      await mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
      await mouse.down()
      await mouse.move(handle.x + handle.width / 2 + 15, handle.y + handle.height / 2, { steps: 4 })
      await keyboard.press('ArrowLeft')
      await mouse.up()
      await saved(31)
      assert.ok(target().adjustment.settings.rgb[1] < 99)
      await button('撤销本人操作').click()
      await saved(32)
      assert.equal(target().adjustment.settings.rgb[1], 99)
      await keyboard.press('n')
      await saved(33)
      const lower = target().id
      await keyboard.press('n')
      await saved(34)
      const baseID = target().id
      await create('曲线')
      await saved(35)
      await button('剪贴到下方图层').click()
      await saved(36)
      await editor.locator(`[data-layer-id="${baseID}"] .cc-image-layer-text`).click()
      const clipReason = /改变上方调整图层的剪贴基底.*先释放/
      assert.match(await (await layerMenuItem(editor, '创建剪贴蒙版')).getAttribute('title'), clipReason)
      await keyboard.press('Escape')
      await keyboard.down('Alt')
      const edge = editor.locator(`[data-layer-id="${lower}"] .cc-image-clip-edge`)
      assert.match(await edge.getAttribute('title'), clipReason)
      await edge.click()
      await keyboard.up('Alt')
      await editor.getByText(clipReason).waitFor()
      assert.equal(docRevision, 36)
      assert.equal(tileSeq, before)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      report.checks.adjustments = { revisions: docRevision, parameterUploads: tileSeq - before }
      console.log('I4 adjustments', report.checks.adjustments)
      return
    }
    if (process.env.I3_BRUSH === '1') {
      const { keyboard: kb, mouse } = page
      const bar = editor.locator('.cc-image-optionsbar')
      const tip = bar.getByRole('button', { name: '笔尖设置' })
      const point = (x, y) => [frame.x + frame.width * x, frame.y + frame.height * y]
      const center = point(0.5, 0.5)
      const root = () => docState.layers[0].manifest_root_id
      const original = root()
      const persistedPixel = (manifestID, x, y) => {
        const {tiles, bounds, tile_edge: edge, pixel_format} = manifestStore.get(manifestID)
        const u=x-bounds.x, v=y-bounds.y, tx=Math.floor(u/edge), ty=Math.floor(v/edge)
        const slot = tiles.find(t=>t.tx===tx && t.ty===ty)
        assert.ok(slot, 'missing slot at '+[tx,ty].join())
        const pixels = inflateSync(dynamicTileBytes.get(slot.tile_id).subarray(LTI1_HEADER_SIZE))
        const size = pixel_format==='r8' ? 1 : 4
        const idx = ((v % edge)*Math.min(edge,bounds.width-tx*edge) + (u%edge))*size
        return [...pixels.subarray(idx,idx+size)]
      }
      const waitIdle = async () => {
        await page.waitForFunction(() => {
          const s = window.__imageEditorDebug?.getSessionSummary()
          return s?.statusKind === 'idle' && !s.pendingStrokes
        }, undefined, {timeout:8000})
      }
      await kb.press('b')
      await tip.waitFor({ timeout: 3000 })
      if (process.env.I3_CONTINUITY) {
        const run = process.env.I3_CONTINUITY
        const checkReopen = async () => {
          const hash=()=>page.evaluate(async()=>{
            const {bytes}=await window.__imageEditorDebug.runExport({format:'png',quality:1,outputWidth:1600,outputHeight:1200})
            return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
          })
          const before=await hash()
          await page.reload({waitUntil:'domcontentloaded'})
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await page.waitForFunction(()=>window.__imageEditorDebug?.getGpuMode()==='webgpu')
          await saved(docRevision)
          // The session revision can be ready before the editor binds its first scene.
          await page.waitForFunction(() => window.__imageEditorDebug?.getTelemetry()?.previewMode === 'hd'
            && document.querySelector('.cc-image-layer-row[data-layer-id]'))
          assert.deepEqual(await hash(),before)
        }
        const start = async (y) => {
          await mouse.move(...point(.18, y))
          await mouse.down()
          await mouse.move(...point(.81, y), { steps: 7 })
        }
        if (run === 'toolbar') {
          // A one-pixel button translation can summon two scrollbars on systems
          // with non-overlay scrollbars. Observe the pressed frame too.
          const check = async (button, popup) => {
            await button.hover()
            const monitor = await button.evaluateHandle(trigger => {
              const elements = [trigger, trigger.closest('.cc-brush-options,.cc-fill-options,.cc-image-crop-settings'),
                trigger.closest('.cc-image-optionsbar'), document.querySelector('.cc-image-viewport')].filter(Boolean)
              const measure = () => elements.map(el => {
                const {x,y,width,height} = el.getBoundingClientRect()
                return [x,y,width,height,el.clientWidth,el.clientHeight,el.scrollWidth,el.scrollHeight]
              })
              const initial = JSON.stringify(measure())
              let changed = null, frame
              const record = () => {
                const next = measure()
                if (initial !== JSON.stringify(next)) changed ??= { initial:JSON.parse(initial), next }
                frame = requestAnimationFrame(record)
              }
              record()
              return () => { cancelAnimationFrame(frame); return changed }
            })
            await mouse.down()
            await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
            await mouse.up()
            await popup.waitFor({timeout:2000})
            await kb.press('Escape')
            await popup.waitFor({state:'detached',timeout:2000})
            await page.evaluate(() => new Promise(done => requestAnimationFrame(done)))
            assert.equal(await monitor.evaluate(stop => stop()), null, await button.getAttribute('aria-label'))
            await monitor.dispose()
          }
          await check(tip,page.getByRole('dialog',{name:'笔尖设置'}))
          await check(bar.locator('[data-value="流量"] .cc-value-trigger'),bar.getByRole('slider',{name:'流量滑条'}))
          for (const [key,label] of [['i','取样大小'],['i','取样来源'],['o','明暗工具'],['c','裁切比例']]) {
            await kb.press(key)
            await check(bar.getByRole('combobox',{name:label}),page.getByRole('listbox',{name:label}))
          }
          assert.equal(docRevision,2)
        } else if (run === 'layout') {
          for (const width of [1440, 1024, 680]) {
            await page.setViewportSize({width, height:760})
            for (const k of ['i','b','o','g','Shift+g','c']) {
              await kb.press(k)
              await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
              const dims = await bar.evaluate(el => [el, ...el.querySelectorAll('.cc-image-crop-settings,.cc-brush-options,.cc-fill-options')].map(e=>[e.clientWidth, e.scrollWidth]))
              assert.ok(dims.every(([w, scroll]) => scroll <= w+1), JSON.stringify({width,k,dims}))
              if (k==='i' || k==='c') await shot(page,'bar-'+width+'-'+k+'.png')
              if (k==='c') await kb.press('Escape')
            }
          }
        } else if (run === 'eyedropper') {
          const ring = viewport.locator('.cc-sample-ring')
          const source = () => editor.locator('.cc-fill-swatch.is-foreground input').inputValue()
          const cursor = () => viewport.evaluate(el => getComputedStyle(el).cursor)
          const waitColor = async () => {
            await page.waitForFunction(() => !!document.querySelector('.cc-sample-ring')?.dataset.color, undefined, {timeout:3000})
            return ring.getAttribute('data-color')
          }
          await tip.click()
          const panel = page.getByRole('dialog',{name:'笔尖设置'})
          await panel.getByRole('button',{name:'硬边圆'}).click()
          await panel.getByRole('spinbutton',{name:'大小'}).fill('20')
          await kb.press('Enter')
          await kb.press('Escape')
          // A small black dot straddles a tile boundary. Area sampling must
          // include both the dot and its surroundings at native resolution.
          await panel.waitFor({state:'detached',timeout:1500})
          const at = point(512/1600, .5)
          await mouse.click(...at)
          await waitIdle()
          await kb.press('i')
          await mouse.move(...at)
          assert.deepEqual(persistedPixel(root(),512,600), [0,0,0,255])
          const eye = await cursor()
          assert.match(eye, /image\/svg/)
          assert.equal(await ring.count(),0,'hover should leave the image clear')
          const toggle = bar.getByRole('checkbox',{name:'显示取样环'})
          assert.equal(await toggle.isChecked(),true)
          await mouse.down()
          assert.equal(await waitColor(), '#000000')
          const {width,height} = await ring.boundingBox()
          assert.equal(width,height)
          assert.ok(width < 56)
          await mouse.up()
          assert.equal(await ring.count(),0)
          await bar.getByLabel('取样大小').click()
          await page.getByRole('option',{name:'101 × 101 平均'}).click()
          await mouse.move(...at)
          assert.equal(await ring.count(),0)
          await mouse.down()
          const mean = await waitColor()
          assert.notEqual(mean, '#000000')
          assert.equal(await source(), '#000000', 'preview must not commit foreground')
          await mouse.move(...point(.75,.5))
          await page.waitForFunction(v => {
            const color = document.querySelector('.cc-sample-ring')?.dataset.color
            return color && color !== v
          }, mean, {timeout:2000})
          const picked = await waitColor()
          await shot(page,'eyedropper.png')
          await mouse.up()
          assert.equal(await ring.count(),0)
          await page.waitForFunction(v => document.querySelector('.cc-fill-swatch.is-foreground input').value === v, picked)
          await toggle.uncheck()
          await mouse.move(...at)
          await mouse.down()
          await page.waitForFunction(v => document.querySelector('.cc-brush-color:last-child[title="'+v+'"]'),mean)
          assert.equal(await ring.count(),0)
          await mouse.up()
          await page.waitForFunction(v => document.querySelector('.cc-fill-swatch.is-foreground input').value === v, mean)
          await toggle.check()
          await mouse.move(...point(.75,.5))
          await kb.press('b')
          await viewport.locator('.cc-brush-ring').waitFor({timeout:2000})
          assert.equal(await cursor(),'none')
          await kb.down('Alt')
          assert.equal(await cursor(),eye)
          assert.equal(await ring.count(),0)
          await mouse.down()
          assert.equal(await waitColor(),picked)
          await kb.press('Escape')
          await mouse.up()
          assert.equal(await ring.count(),0)
          assert.equal(await source(),mean)
          await kb.up('Alt')
          assert.equal(await cursor(),'none')
          // Hide the ring on release even if the final GPU read is delayed.
          await kb.press('i')
          await mouse.move(...at)
          await mouse.down()
          assert.equal(await waitColor(),mean)
          await page.evaluate(() => {
            const map = GPUBuffer.prototype.mapAsync
            GPUBuffer.prototype.mapAsync = async function(...args) {
              GPUBuffer.prototype.mapAsync = map
              const ready = map.apply(this,args)
              await new Promise(done => { window.resumeSample = done })
              await ready
            }
          })
          await mouse.move(...point(.75,.5))
          await page.waitForFunction(() => !!window.resumeSample,undefined,{timeout:2500})
          await mouse.up()
          assert.equal(await ring.count(),0)
          assert.equal(await source(),mean)
          await page.evaluate(() => window.resumeSample())
          await page.waitForFunction(v => document.querySelector('.cc-fill-swatch.is-foreground input').value === v,picked)
          assert.equal(await ring.count(),0)
          await kb.press('g')
          const bucket = await cursor()
          await kb.press('Shift+g')
          const gradient = await cursor()
          assert.match(bucket,/image\/svg/)
          assert.match(gradient,/image\/svg/)
          assert.equal(new Set([eye,bucket,gradient]).size,3)
          // Native cursors aren't part of a page screenshot. Check the actual
          // browser-resolved resource for each tool, including SVG decoding.
          await page.evaluate(async urls => {
            for (const url of urls) {
              const img = new Image()
              img.src = url.match(/url\("([^"]+)"\)/)[1]
              await img.decode()
              if (img.naturalWidth !== 28 || img.naturalHeight !== 28) throw new Error('cursor size')
            }
          },[eye,bucket,gradient])
          await kb.down('Space')
          assert.equal(await cursor(),'grab')
          await kb.up('Space')
          assert.equal(docRevision,3)
        } else if (run === 'preview') {
          // Keep a document-property drag active across a real pen ACK.
          // Compare the same image region, excluding cursor and status UI.
          const image = async () => {
            await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
            const bytes = await page.screenshot({clip:{x:center[0]-20,y:center[1]-20,width:40,height:40}})
            return createHash('sha256').update(bytes).digest('hex')
          }
          for (const mask of [false,true]) {
            if (mask) {
              const revision = docRevision
              await editor.getByRole('button',{name:'添加图层蒙版',exact:true}).click()
              await saved(revision+1)
              await editor.getByRole('button',{name:'图层蒙版缩略图',exact:true}).click()
            }
            const gate = Promise.withResolvers()
            const started = Promise.withResolvers()
            penReceipt = { started, release: gate }
            try {
              await mouse.click(...center)
              await mouse.move(5,5)
              await Promise.race([started.promise,page.waitForTimeout(4500).then(()=>{throw new Error('missing pen ACK')})])
              const normal = await image()
              const name = editor.locator(mask ? '[data-value="蒙版浓度"] .cc-value-name'
                : '.cc-image-layer-controls [data-value="不透明度"] .cc-value-name')
              const b = await name.boundingBox({timeout:2000})
              await mouse.move(b.x+5,b.y+b.height/2)
              await mouse.down()
              await mouse.move(b.x-55,b.y+b.height/2,{steps:4})
              const preview = await image()
              gate.resolve()
              await waitIdle()
              assert.notEqual(preview,normal,'no preview for '+(mask ? 'mask' : 'layer'))
              assert.equal(await image(),preview,'ACK dropped the preview')
              await kb.press('Escape')
              await mouse.up()
              assert.equal(await image(),normal,'Escape did not cancel preview')
            } finally {
              gate.resolve()
            }
          }
        } else if (run === 'sample-error') {
          await kb.press('i')
          const ring = viewport.locator('.cc-sample-ring')
          const swatch = editor.locator('.cc-fill-swatch.is-foreground input')
          const originalColor = await swatch.inputValue()
          await mouse.move(...point(.2,.5))
          await mouse.down()
          await ring.waitFor({timeout:2500})
          await page.evaluate(() => {
            const map = GPUBuffer.prototype.mapAsync
            GPUBuffer.prototype.mapAsync = async function(...args) {
              GPUBuffer.prototype.mapAsync = map
              await map.apply(this,args)
              this.unmap()
              throw new Error('test sample read failure')
            }
          })
          await mouse.move(...point(.6,.5))
          await ring.waitFor({state:'detached',timeout:2500})
          await mouse.up()
          assert.equal(await swatch.inputValue(),originalColor)
          assert.equal(docRevision,2)
        } else if (run === 'anchor') {
          // A click that misses the selection must not steer the next line.
          await kb.press('m')
          await mouse.move(...point(.1,.35))
          await mouse.down()
          await mouse.move(...point(.9,.65),{steps:5})
          await mouse.up()
          await editor.locator('.cc-image-ants[data-max-coverage="255"]').waitFor({timeout:2500})
          await kb.press('b')
          await tip.waitFor({timeout:2500})
          await mouse.click(...point(.25,.5))
          await waitIdle()
          await mouse.click(...point(.75,.1))
          await waitIdle()
          await kb.down('Shift')
          await mouse.click(...point(.75,.5))
          await kb.up('Shift')
          await waitIdle()
          assert.deepEqual(persistedPixel(root(),800,600),[0,0,0,255])
        } else if (run === 'values') {
          const control = (label, parent = bar) => parent.locator('[data-value="'+label+'"]')
          const number = el => el.getByRole('spinbutton').inputValue()
          const scrub = async (el, dx, cancel=false) => {
            const name = el.locator('.cc-value-name')
            await name.scrollIntoViewIfNeeded()
            const {x,y,width,height} = await name.boundingBox()
            await mouse.move(x+width/2,y+height/2)
            await mouse.down()
            await mouse.move(x+width/2+dx,y+height/2,{steps:8})
            if (cancel) await kb.press('Escape')
            await mouse.up()
          }
          const slide = async (el, pos) => {
            await el.locator('.cc-value-trigger').click()
            const slider = el.getByRole('slider')
            await slider.waitFor({timeout:1500})
            const box = await slider.boundingBox()
            assert.ok(box.width > 90 && box.x >= 0 && box.x+box.width <= page.viewportSize().width)
            await mouse.move(box.x+box.width*.8,box.y+box.height/2)
            await mouse.down()
            await mouse.move(box.x+box.width*pos,box.y+box.height/2,{steps:10})
            await mouse.up()
            const now = await slider.inputValue()
            assert.equal(await number(el), now)
            await kb.press('Escape')
            await slider.waitFor({state:'detached',timeout:1500})
            return Number(now)
          }
          await scrub(control('流量'),-25)
          assert.equal(await number(control('流量')),'75')
          await scrub(control('流量'),-25,true)
          assert.equal(await number(control('流量')),'75')
          const pct = await slide(control('不透明度'),.34)
          assert.ok(pct > 20 && pct < 40)
          await kb.press('o')
          await scrub(control('曝光度'),18)
          assert.equal(await number(control('曝光度')),'28')
          await kb.press('g')
          await scrub(control('容差'),14)
          await kb.press('Shift+g')
          await scrub(control('工具不透明度'),-33)
          assert.equal(await number(control('工具不透明度')),'67')
          await kb.press('m')
          await scrub(control('羽化半径'),8)
          assert.equal(await number(control('羽化半径')),'8')
          assert.equal(docRevision,2)
          const dock = editor.locator('.cc-image-layer-controls')
          const opacity = control('不透明度',dock)
          const field = opacity.getByRole('spinbutton')
          await field.fill('43')
          await field.press('Escape')
          await waitIdle()
          assert.equal(docState.layers[0].opacity,1)
          assert.equal(docRevision,2,'cancelled typing must not publish a document command')
          await scrub(opacity,-21,true)
          assert.equal(await number(opacity),'100')
          await scrub(opacity,-30)
          await waitIdle()
          assert.equal(docRevision,3,'one scrub, one history step')
          assert.equal(docState.layers[0].opacity,.7)
          const fill = await slide(control('填充不透明度',dock),.58)
          await waitIdle()
          assert.equal(docRevision,4,'one slider drag, one history step')
          assert.ok(fill > 50 && fill < 65)
          assert.equal(docState.layers[0].fill_opacity,fill/100)
          await kb.press('Control+z')
          await waitIdle()
          assert.equal(docState.layers[0].fill_opacity,1)
          assert.equal(docState.layers[0].opacity,.7)
          await kb.press('Control+z')
          await waitIdle()
          assert.equal(docState.layers[0].opacity,1)
          await kb.press('b')
          await control('流量').locator('.cc-value-trigger').click()
          await shot(page,'brush-flow.png')
          await kb.press('Escape')
          await editor.locator('.cc-image-topbar .btn-primary').click()
          const modal = page.getByRole('dialog',{name:'导出图像文档'})
          await scrub(control('输出宽度',modal),-40)
          assert.equal(await number(control('输出宽度',modal)),'1560')
          assert.equal(await number(control('输出高度',modal)),'1170')
          await shot(page,'output-size.png')
          await modal.getByRole('button',{name:'关闭',exact:true}).click()
          const beforeMask = docRevision
          await editor.getByRole('button',{name:'添加图层蒙版',exact:true}).click()
          await saved(beforeMask + 1)
          await editor.getByRole('button',{name:'图层蒙版缩略图',exact:true}).click()
          const track = control('蒙版浓度',editor).getByRole('slider')
          const box = await track.boundingBox()
          const at = fraction => mouse.move(box.x + box.width*fraction,box.y + box.height/2)
          await at(.97)
          await mouse.down()
          await at(.4)
          assert.ok(Number(await track.inputValue()) < 50)
          await kb.press('Escape')
          await at(.54)
          await mouse.up()
          await waitIdle()
          assert.equal(await track.inputValue(),'100')
          assert.equal(docState.layers[0].mask.density,1)
          assert.equal(docRevision,beforeMask+1)
          await scrub(control('蒙版浓度',editor),-18)
          await waitIdle()
          assert.equal(docState.layers[0].mask.density,.82)
          assert.equal(docRevision,beforeMask+2)
          await scrub(control('蒙版羽化',editor),12,true)
          assert.equal(docState.layers[0].mask.feather,0)
          assert.equal(docRevision,beforeMask+2)
          const zoom = control('缩放',editor)
          const startZoom = Number(await zoom.getByRole('slider').inputValue())
          await scrub(zoom,10)
          assert.ok(Math.abs(Number(await zoom.getByRole('slider').inputValue())-startZoom-10) < .01)
          assert.equal(docRevision,beforeMask+2)
        } else if (run === 'selection') {
          await kb.press('m')
          await mouse.move(...point(.15,.15))
          await mouse.down()
          await mouse.move(...point(.85,.85), { steps: 4 })
          await viewport.evaluate(el => el.releasePointerCapture(1))
          await mouse.up()
          await kb.press('b')
          await editor.locator('.cc-image-ants[data-max-coverage="255"]').waitFor({ timeout: 2500 })
          await mouse.click(...point(.94,.5))
          await tip.waitFor({ timeout: 1000 })
          assert.equal(await editor.locator('.cc-image-ants').count(), 1)
          assert.equal(root(), original)
        } else if (run === 'release') {
          // A release just before mouse.up (no move in between) makes Chrome
          // report lostpointercapture with buttons=0 BEFORE the real pointerup.
          const observed = await viewport.evaluateHandle(el => {
            const events = []
            for (const type of ['lostpointercapture', 'pointerup']) {
              el.addEventListener(type, e => events.push([type, e.buttons]))
            }
            return events
          })
          await start(.25)
          await viewport.evaluate(el => el.releasePointerCapture(1))
          await mouse.up()
          assert.deepEqual(await observed.jsonValue(), [['lostpointercapture', 0], ['pointerup', 0]])
          const phases = () => page.evaluate(() => window.__imageEditorDebug.getStrokeTrace().map(e => e.phase))
          assert.ok((await phases()).includes('up'), 'real pointerup ignored after early capture loss')
          // Continue immediately, using the same pointer ID.
          await start(.55)
          await mouse.up()
          // Capture transfers to another element on the last event. An
          // unrelated pointer and a hovered position must not finish or extend the stroke.
          await start(.8)
          const [x, y] = point(.45, .1)
          await viewport.evaluate((el, [x,y]) => {
            window.addEventListener('lostpointercapture', () => {
              const extra = { bubbles:true, clientX:x, clientY:y, pointerType:'mouse', buttons:0 }
              window.dispatchEvent(new PointerEvent('pointerup', { ...extra, pointerId:77 }))
              el.dispatchEvent(new PointerEvent('pointermove', { ...extra, pointerId:1 }))
            }, { once:true })
            document.body.setPointerCapture(1)
          }, [x,y])
          await mouse.up()
          await waitIdle()
          const trace = await phases()
          for (const name of ['down', 'up', 'accepted']) assert.equal(trace.filter(p => p === name).length, 3, name)
          assert.equal(await page.getByRole('dialog').count(), 0)
          for (const y of [300,660,960]) assert.deepEqual(persistedPixel(root(),800,y), [0,0,0,255])
          assert.deepEqual(persistedPixel(root(),720,120), persistedPixel(original,720,120), 'hover drew a stray line')
          await kb.press('Control+z')
          await waitIdle()
          assert.deepEqual(persistedPixel(root(),800,960), persistedPixel(original,800,960))
          assert.deepEqual(persistedPixel(root(),800,660), [0,0,0,255])
        } else if (run === 'capture') {
          // If the browser refuses recapture, real held movement must not
          // time out. Transfer capture away from React to test the fallback.
          const deny = el => {
            el.setPointerCapture = () => { throw new DOMException('capture denied','NotFoundError') }
          }
          await viewport.evaluate(deny)
          await mouse.click(...center)
          await viewport.evaluate(el => { delete el.setPointerCapture })
          assert.equal(await page.evaluate(()=>window.__imageEditorDebug.getSessionSummary().pendingStrokes),0)
          // Remove the error banner before sampling the original document
          // coordinates. It temporarily reduces the height at fit zoom.
          await editor.getByRole('button',{name:'关闭提示',exact:true}).click()
          await page.waitForFunction(box => {
            const now = document.querySelector('.cc-image-canvas-frame')?.getBoundingClientRect()
            return now && Math.abs(now.y-box.y)<.5 && Math.abs(now.height-box.height)<.5
          },frame,{timeout:2000})
          for (const key of ['b','m']) {
            await kb.press(key)
            await mouse.move(...point(.25,.4))
            await mouse.down()
            await mouse.move(...point(.38,.47),{steps:4})
            await viewport.evaluate(deny)
            await page.evaluate(()=>document.body.setPointerCapture(1))
            await mouse.move(...point(.4,.5))
            await page.waitForTimeout(120)
            await mouse.move(...point(.8,.7),{steps:5})
            await mouse.up()
            await viewport.evaluate(el => { delete el.setPointerCapture })
            if (key === 'b') {
              await waitIdle()
              const phases = await page.evaluate(()=>window.__imageEditorDebug.getStrokeTrace().map(e=>e.phase))
              assert.ok(phases.includes('lost-capture') && phases.includes('up') && !phases.includes('capture-timeout'))
              assert.deepEqual(persistedPixel(root(),1280,840),[0,0,0,255])
            } else await editor.locator('.cc-image-ants[data-max-coverage="255"]').waitFor({timeout:2000})
          }
        } else if (run === 'interrupt') {
          const dialogs = await page.evaluateHandle(() => {
            const opened = []
            const show = HTMLDialogElement.prototype.showModal
            HTMLDialogElement.prototype.showModal = function() {
              opened.push(this.textContent)
              return show.call(this)
            }
            return opened
          })
          const trace = () => page.evaluate(() => window.__imageEditorDebug.getStrokeTrace().map(e => e.phase))
          const black = [0,0,0,255]
          const base = y => persistedPixel(original,800,y)
          const at = y => persistedPixel(root(),800,y)
          // Losing capture mid-drag should continue with the same stroke.
          await start(.12)
          await viewport.evaluate(el => el.releasePointerCapture(1))
          await mouse.move(...point(.92,.12))
          await mouse.up()
          // A blur can arrive before a late mouseup elsewhere. Neither its
          // coordinates nor further movement while released belong to this pen.
          await start(.32)
          await page.evaluate(() => window.dispatchEvent(new Event('blur')))
          assert.ok((await trace()).includes('window-blur'))
          await mouse.move(...point(.5,.93))
          await mouse.up()
          await kb.press('e')
          await start(.52)
          await viewport.evaluate((el,[clientX,clientY]) => {
            el.dispatchEvent(new PointerEvent('pointercancel', {
              bubbles:true, pointerId:1, pointerType:'mouse', clientX, clientY,
            }))
          }, point(.5,.93))
          await mouse.up()
          // No subsequent release at all in the capture grace period.
          await kb.press('b')
          await start(.72)
          await viewport.evaluate(el => {
            el.releasePointerCapture(1)
            el.dispatchEvent(new PointerEvent('lostpointercapture', {
              bubbles:true, pointerId:1, pointerType:'mouse', buttons:0,
            }))
          })
          await page.waitForFunction(() => window.__imageEditorDebug.getStrokeTrace()
            .some(e => e.phase === 'capture-timeout'), undefined, {timeout:1500})
          await mouse.up()
          // An explicit Escape is still a cancellation, even followed by blur.
          await start(.93)
          await kb.press('Escape')
          await page.evaluate(() => window.dispatchEvent(new Event('blur')))
          await mouse.up()
          await waitIdle()
          assert.deepEqual(await dialogs.jsonValue(), [])
          const phases = await trace()
          for (const event of ['window-blur','pointer-cancel','capture-timeout','cancel']) {
            assert.equal(phases.filter(p => p === event).length, 1, event)
          }
          assert.equal(phases.filter(p => p === 'accepted').length, 4)
          assert.deepEqual(persistedPixel(root(),1460,144), black, 'tail after recapture')
          assert.deepEqual(at(1116), base(1116), 'unexpected line to cancelled or late position')
          const check = n => {
            assert.deepEqual(at(144), black)
            assert.deepEqual(at(384), n >= 2 ? black : base(384))
            if (n >= 3) assert.equal(at(624)[3],0)
            else assert.deepEqual(at(624), base(624))
            assert.deepEqual(at(864), n >= 4 ? black : base(864))
          }
          check(4)
          for (const [i,n] of [3,2,1,2,3,4].entries()) {
            await kb.press(i < 3 ? 'Control+z' : 'Control+Shift+z')
            await waitIdle()
            check(n)
          }
          await checkReopen()
        } else if (run === 'native') {
          await page.reload({waitUntil:'domcontentloaded'})
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await page.waitForFunction(()=>window.__imageEditorDebug?.getGpuMode()==='webgpu')
          await page.evaluate(()=>window.__imageEditorDebug.setCamera({zoom:1,panX:0,panY:0}))
          await page.waitForFunction(()=>{
            const t=window.__imageEditorDebug.getTelemetry()
            return t?.previewMode==='hd' && !t.inFlightTiles &&
              document.querySelector('.cc-image-canvas-frame')?.clientWidth>=1598
          })
          const area=await viewport.boundingBox()
          let reads=0
          page.on('request',req=>{if(req.method()==='GET'&&new URL(req.url()).pathname.includes('/tiles/'))reads++})
          for (const tool of ['b','e']) {
            await kb.press(tool)
            await tip.waitFor()
            const cx=area.x+area.width/2,cy=area.y+area.height/2
            await mouse.move(cx-340,cy)
            await mouse.down()
            await mouse.move(cx+340,cy,{steps:12})
            await mouse.up()
            await waitIdle()
            for (const x of [490,511,512,800,1023,1024,1090]) {
              const rgba=persistedPixel(root(),x,600)
              if(tool==='b')assert.deepEqual(rgba,[0,0,0,255])
              else assert.equal(rgba[3],0)
            }
          }
          assert.equal(reads,0,'resident full-resolution brush source should not download again')
        } else if (run === 'large') {
          // Include cold full-resolution inputs, all six pointerups, the next
          // gesture during readback, OPFS, publication and actual output bytes.
          await page.reload({waitUntil:'domcontentloaded'})
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await page.waitForFunction(()=>window.__imageEditorDebug?.getTelemetry()?.previewMode==='hd')
          await kb.press('b')
          await tip.click()
          const options=page.getByRole('dialog',{name:'笔尖设置'})
          await options.getByRole('button',{name:'硬边圆'}).click()
          await options.getByRole('spinbutton',{name:'大小'}).fill('160')
          await kb.press('Enter')
          await kb.press('Escape')
          let reads=0
          page.on('request',req=>{if(req.method()==='GET'&&new URL(req.url()).pathname.includes('/tiles/'))reads++})
          await page.evaluate(()=>{
            const submit=GPUQueue.prototype.submit, create=GPUDevice.prototype.createCommandEncoder
            let present=false, started=0, moving=0, ink=false, last=0, done=false
            const costs=[], gaps=[], promises=[]
            window.addEventListener('pointermove', e=>{
              if(e.buttons!==1)return
              moving++
              started ||= performance.now()
              ink=false
            },true)
            GPUDevice.prototype.createCommandEncoder=function(d){
              if(d?.label==='viewport-present')present=true
              if(d?.label==='brush-real' || d?.label==='brush-replay')ink=true
              return create.call(this,d)
            }
            GPUQueue.prototype.submit=function(buffers){
              const r=submit.call(this,buffers)
              if(present && started && ink){
                const t=started
                started=0
                promises.push(this.onSubmittedWorkDone().then(()=>costs.push(performance.now()-t)))
              }
              present=false
              return r
            }
            const count=t=>{
              if(done)return
              if(last)gaps.push(t-last)
              last=t
              requestAnimationFrame(count)
            }
            requestAnimationFrame(count)
            window.finishInput=async()=>{
              done=true
              await Promise.all(promises)
              const p95=a=>a.sort((a,b)=>a-b)[Math.ceil(a.length*.95)-1]
              return {moving,presented:costs.length,gpuP95:p95(costs),maxGap:Math.max(...gaps),intervalP95:p95(gaps)}
            }
          })
          const ys=[1200,1590,1980,2370,2760,3150]
          for(const y of ys) {
            await mouse.move(...point(.18,y/6000))
            await mouse.down()
            await mouse.move(...point(.82,y/6000),{steps:10})
            await mouse.up()
          }
          await page.waitForFunction(()=>window.__imageEditorDebug.getSessionSummary()?.draftDurable)
          const stats=await page.evaluate(()=>window.finishInput())
          await waitIdle()
          console.log('48MP continuous',JSON.stringify({ ...stats, reads }))
          const painted = manifestStore.get(root()).tiles
          const old = new Set(manifestStore.get(original).tiles.map(t=>t.tile_id))
          const changed=painted.filter(t=>!old.has(t.tile_id))
          assert.ok(reads<=changed.length,'unrelated downloads: '+reads+' for '+changed.length+' touched tiles')
          for(const y of ys)for(const x of [1600,2047,2048,4000,5119,5120,6400])
            assert.deepEqual(persistedPixel(root(),x,y),[0,0,0,255])
          await mouse.move(1110,740)
          await shot(page,'six-pens.png')
          assert.equal(stats.moving,60)
          assert.ok(stats.presented>=57 && stats.gpuP95<=16.7,'slow input: '+JSON.stringify(stats))
        } else if (run === 'sync') {
          for (const [i, combo] of ['Control+s', 'Meta+s', 'button'].entries()) {
            await start(.22 + .18*i)
            await mouse.up()
            await editor.getByRole('button',{name:'已存本机，立即同步'}).waitFor({ timeout: 2500 })
            assert.equal(docRevision,2+i)
            if(combo==='button')await editor.getByRole('button',{name:'已存本机，立即同步'}).click()
            else await kb.press(combo)
            await waitIdle()
            assert.equal(docRevision,3+i)
            assert.deepEqual(persistedPixel(root(),800,264+216*i),[0,0,0,255])
          }
          const trace=await page.evaluate(()=>window.__imageEditorDebug.getStrokeTrace())
          for (const phase of ['down','up','read','accepted','ack']) assert.equal(trace.filter(e=>e.phase===phase).length,3,phase)
          assert.ok(trace.some(e=>e.phase==='draft'))
          assert.ok(!trace.some(e=>e.phase==='error'))
        } else if (run === 'hundred') {
          const dots=Array.from({length:100},(_,i)=>[55+43*(i%10),55+43*Math.floor(i/10)])
          for (const tool of ['e','b']) {
            await kb.press(tool)
            await tip.click()
            const options=page.getByRole('dialog',{name:'笔尖设置'})
            await options.getByRole('button',{name:'硬边圆'}).click()
            await options.getByRole('spinbutton',{name:'大小'}).fill('22')
            await kb.press('Enter')
            await kb.press('Escape')
          }
          let reads=0
          page.on('request',req=>{if(req.method()==='GET' && new URL(req.url()).pathname.includes('/tiles/'))reads++})
          await page.evaluate(() => {
            const stats=window.penStats=[]
            for(const k of ['pointerdown','pointerup','pointercancel','lostpointercapture'])
              window.addEventListener(k,e=>{
                const s=window.__imageEditorDebug.getSessionSummary()
                stats.push([e.type,s.pendingStrokes,s.revision,document.querySelector('.cc-image-banner')?.textContent])
              })
          })
          for(const [i,[x,y]] of dots.entries()) {
            await kb.press(i%2?'e':'b')
            await mouse.click(...point(x/1600,y/1200))
          }
          await waitIdle()
          const stats=await page.evaluate(()=>window.penStats)
          console.log('pen stats',stats.length,Math.max(...stats.map(s=>s[1])),[...new Set(stats.map(s=>s[3]))])
          const check=n=>{
            for(const [i,[x,y]] of dots.entries()) {
              const actual=persistedPixel(root(),x,y)
              if(i>=n)assert.deepEqual(actual,persistedPixel(original,x,y),'undo dot '+i)
              else if(i%2)assert.equal(actual[3],0,'erased dot '+i)
              else assert.deepEqual(actual,[0,0,0,255],'painted dot '+i)
            }
          }
          check(100)
          console.log('100 pens persisted; tile reads',reads)
          assert.equal(reads,0,'painting a cached layer must not download untouched tiles')
          for(const [key,n] of [['Control+z',0],['Control+Shift+z',100]]) {
            for(let i=0;i<100;i++) await kb.press(key)
            await waitIdle()
            check(n)
          }
          await checkReopen()
        } else if (run === 'handoff') {
          await page.reload({waitUntil:'domcontentloaded'})
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await page.waitForFunction(()=>window.__imageEditorDebug?.getTelemetry()?.previewMode==='hd')
          await kb.press('b')
          await tip.waitFor()
          const id = manifestStore.get(root()).tiles.find(t=>t.tx===1 && t.ty===0).tile_id
          // Keep the middle full-resolution tile unavailable. A fitted preview
          // still has enough information to show an unbroken stroke.
          await page.evaluate(({id,frame})=>{
            const post = Worker.prototype.postMessage
            const {promise, resolve} = Promise.withResolvers()
            window.resumeExact = resolve
            Worker.prototype.postMessage = function(m,...args) {
              if(m.op==='fetchAndDecodeTile' && m.cleanCache?.tileID===id && !m.downsampleMip) {
                window.heldTile = true
                void promise.then(()=>post.call(this,m,...args))
              } else post.call(this,m,...args)
            }
            // A fast mouse move can supply extrapolations many pixels past
            // the tip. Stopping should not leave fictitious ink until release.
            Object.defineProperty(PointerEvent.prototype,'getPredictedEvents',{configurable:true,value(){
              return [new PointerEvent('pointermove',{clientX:this.clientX+112,clientY:this.clientY})]
            }})
            const canvas=document.querySelector('.cc-image-canvas')
            const area=canvas.getBoundingClientRect()
            const ctx=new OffscreenCanvas(1,1).getContext('2d',{willReadFrequently:true})
            const x=Math.round((frame.x+frame.width*.5-area.x)*canvas.width/area.width)
            const y=Math.round((frame.y+frame.height*.25-area.y)*canvas.height/area.height)
            const beyond=Math.round((frame.x+frame.width*.93-area.x)*canvas.width/area.width)
            const create=GPUDevice.prototype.createCommandEncoder, submit=GPUQueue.prototype.submit
            let present=false
            window.samples=[]
            GPUDevice.prototype.createCommandEncoder=function(d) {
              if(d?.label==='viewport-present')present=true
              return create.call(this,d)
            }
            GPUQueue.prototype.submit=function(buffers) {
              const result=submit.call(this,buffers)
              if(present) {
                present=false
                ctx.drawImage(canvas,x,y,1,1,0,0,1,1)
                window.samples.push(ctx.getImageData(0,0,1,1).data[1])
                ctx.drawImage(canvas,beyond,y,1,1,0,0,1,1)
                window.beyondTip=ctx.getImageData(0,0,1,1).data[1]
              }
              return result
            }
          },{id,frame})
          await start(.25)
          await page.waitForFunction(()=>window.heldTile,{},{timeout:2000})
          await page.waitForTimeout(80)
          const [pressed,beyondTip]=await page.evaluate(()=>[window.samples.at(-1),window.beyondTip])
          await mouse.up()
          await page.evaluate(()=>window.resumeExact())
          await waitIdle()
          assert.deepEqual(persistedPixel(root(),800,300),[0,0,0,255])
          assert.ok(pressed < 5, 'missing middle tile while pressed: '+pressed)
          assert.ok(beyondTip>100, 'fictitious mouse ink beyond stationary tip: '+beyondTip)
          const samples=await page.evaluate(()=>window.samples)
          assert.ok(samples.slice(samples.findIndex(c=>c<5)).every(c=>c<5),'old frame after ink: '+samples)
        } else throw new Error('Unknown I3_CONTINUITY case')
        assert.deepEqual(pageErrors,[])
        assert.deepEqual(consoleErrors,[])
        console.log('PASS continuous editing',run)
        return
      }
      if (process.env.I3_RACE || process.env.I3_INTERLEAVE) {
        const operation = process.env.I3_INTERLEAVE
        const ants = editor.locator('.cc-image-ants[data-max-coverage="255"]')
        if (operation === 'layer' || operation === 'merge') {
          await kb.press('Control+j')
          await saved(3)
        }
        if (operation === 'copy' || operation === 'selection') {
          await kb.press('m')
          await mouse.move(...point(.15,.15))
          await mouse.down()
          await mouse.move(...point(.85,.85), {steps:5})
          await mouse.up()
          await ants.waitFor({timeout:2500})
          await kb.press('b')
          await tip.waitFor({timeout:2500})
        }
        // Hold only the first real GPU map. The next two pens must still draw on
        // top of its confirmed face. All three dots are on the same 512px cell.
        await page.evaluate(() => {
          const actual=GPUBuffer.prototype.mapAsync
          GPUBuffer.prototype.mapAsync=async function(...args) {
            if(this.size!==512*512*4) return actual.apply(this,args)
            GPUBuffer.prototype.mapAsync=actual
            const map=actual.apply(this,args)
            await new Promise(resolve=>{window.resumeBrush=resolve})
            await map
          }
        })
        const points=[600,765,930]
        const dot = x=>mouse.click(...point(x/1600,700/1200))
        await dot(points[0])
        await page.waitForFunction(()=>!!window.resumeBrush, undefined, {timeout:3000})
        if (operation) {
          const black = [0,0,0,255]
          const pixel = (index, x) => persistedPixel(docState.layers[index].manifest_root_id, x, 700)
          const originalAt = x => persistedPixel(original, x, 700)
          const tool = () => editor.locator('.cc-image-toolrail button.is-active').first().getAttribute('aria-label')
          if (operation === 'undo' || operation === 'held') {
            await kb.press('Control+z')
            await mouse.move(...point(765/1600,700/1200))
            await mouse.down()
            if (operation === 'undo') await mouse.up()
            assert.equal(await page.evaluate(()=>window.__imageEditorDebug.getSessionSummary().pendingStrokes),2)
          } else if (operation === 'layer') {
            const id = docState.layers[0].id
            const row = editor.locator('[data-layer-id="'+id+'"]')
            await row.locator('.cc-image-layer-text').click()
            assert.equal(await row.getAttribute('aria-selected'),'true')
            await dot(points[1])
          } else if (operation === 'switch') {
            await kb.press('i')
            await kb.press('v') // a deferred tool request must not beat the next choice
            await kb.press('e')
            assert.equal(await tool(),'橡皮擦')
          } else if (operation === 'selection') {
            await kb.press('Control+d')
            assert.equal(await ants.count(),0)
          } else {
            const key = { merge:'Control+e', invert:'Control+i', copy:'Control+j' }[operation]
            assert.ok(key,'unknown I3_INTERLEAVE operation')
            await kb.press(key)
            // Give the competing async pixel operation time to finish if
            // it incorrectly reads the pre-pen version.
            await page.waitForTimeout(450)
          }
          await page.evaluate(()=>window.resumeBrush())
          if (operation === 'held') {
            await page.waitForFunction(()=>window.__imageEditorDebug.getSessionSummary().pendingStrokes===1,
              undefined,{timeout:3000})
            await mouse.up()
          }
          await waitIdle()
          if (operation === 'undo' || operation === 'held') {
            assert.deepEqual(pixel(0,600),originalAt(600))
            assert.deepEqual(pixel(0,765),black)
            await kb.press('Control+z')
            await waitIdle()
            assert.deepEqual(pixel(0,765),originalAt(765))
          } else if (operation === 'layer') {
            assert.deepEqual(pixel(1,600),black)
            assert.deepEqual(pixel(1,765),originalAt(765))
            assert.deepEqual(pixel(0,600),originalAt(600))
            assert.deepEqual(pixel(0,765),black)
          } else if (operation === 'selection') {
            await kb.press('Control+z')
            await ants.waitFor({timeout:2000})
            assert.deepEqual(pixel(0,600),black)
          } else if (operation === 'switch') {
            assert.equal(await tool(),'橡皮擦')
          } else if (operation === 'invert') {
            assert.deepEqual(pixel(0,600),[255,255,255,255])
            await kb.press('Control+z')
            await waitIdle()
            assert.deepEqual(pixel(0,600),black)
          } else {
            assert.equal(docState.layers.length,operation==='copy'?2:1)
            assert.deepEqual(pixel(docState.layers.length-1,600),black)
          }
          assert.deepEqual(pageErrors,[])
          assert.deepEqual(consoleErrors,[])
          console.log('PASS pen-up ordered before',operation)
          return
        }
        await dot(points[1])
        await dot(points[2])
        await page.waitForFunction(()=>window.__imageEditorDebug.getSessionSummary().pendingStrokes===3,undefined,{timeout:3000})
        await shot(page,'three-pending.png')
        assert.equal(docRevision,2)
        if (process.env.I3_LOST) {
          await page.evaluate(() => window.__imageEditorDebug.simulateDeviceLoss())
          await page.waitForFunction(()=>window.__imageEditorDebug.getDeviceLost())
          for (const name of ['画笔','橡皮擦','吸管']) {
            assert.ok(await editor.locator('.cc-image-toolrail').getByRole('button',{name,exact:true}).isDisabled())
          }
          await page.evaluate(() => window.resumeBrush())
          await page.waitForFunction(()=>document.querySelector('.cc-image-banner')?.textContent.includes('笔迹') ||
            document.querySelector('.cc-image-editor')?.innerText.includes('重试'),undefined,{timeout:5000})
          await page.evaluate(() => window.__imageEditorDebug.reconnectGpu())
          await waitIdle()
          for(const x of points) assert.deepEqual(persistedPixel(root(),x,700),[0,0,0,255])
          console.log('PASS device loss after three pen-ups before the first readback')
          assert.deepEqual(pageErrors,[])
          return
        }
        if (process.env.I3_DETACH) {
          await page.evaluate(() => {
            window.retiredPresents = 0
            const original = GPUCanvasContext.prototype.getCurrentTexture
            GPUCanvasContext.prototype.getCurrentTexture = function() {
              if (!this.canvas.isConnected) window.retiredPresents++
              return original.call(this)
            }
          })
          await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
          await editor.waitFor({state:'detached'})
          await page.evaluate(()=>window.dispatchEvent(new Event('online')))
          await page.waitForTimeout(1420)
          assert.equal(await page.evaluate(()=>window.retiredPresents),0)
          await page.evaluate(()=>window.resumeBrush())
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await page.waitForFunction(()=>window.__imageEditorDebug?.getGpuMode()==='webgpu')
          await waitIdle()
          for(const x of points) assert.deepEqual(persistedPixel(root(),x,700),[0,0,0,255])
          assert.deepEqual(pageErrors,[])
          console.log('PASS pen-up retained on view detach beyond session grace')
          return
        }
        await page.evaluate(()=>window.resumeBrush())
        await waitIdle()
        const check = n=>points.forEach((x,i)=>assert.equal(
          persistedPixel(root(),x,700).slice(0,3).every(v=>v===0),i<n,'retained dots '+n+' at '+x))
        check(3)
        for (const [i,n] of [2,1,0,1,2,3].entries()) {
          await kb.press(i<3 ? 'Control+z' : 'Control+Shift+z')
          await waitIdle()
          check(n)
        }
        await page.reload({waitUntil:'domcontentloaded'})
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await page.waitForFunction(()=>window.__imageEditorDebug?.getGpuMode()==='webgpu')
        check(3)
        assert.deepEqual(pageErrors,[])
        assert.deepEqual(consoleErrors,[])
        console.log('PASS three pens before first readback, all six undo/redo steps and reload')
        return
      }
      if (process.env.I3_BAKE) {
        await editor.getByRole('button',{name:'自由变换',exact:true}).click()
        await bar.getByLabel('缩放百分比').fill('82')
        await bar.getByLabel('旋转角度').fill('17')
        await bar.getByText('确认变换').click()
        await saved(3)
        const transformed=structuredClone(docState.layers[0])
        assert.ok(transformed.transform_source)
        await kb.press('b')
        await tip.waitFor({timeout:3000})
        let confirms = 0
        page.on('dialog',async dialog=>{
          assert.match(dialog.message(),/固定图层/)
          if (++confirms===1) await dialog.dismiss()
          else await dialog.accept()
        })
        await mouse.click(...center)
        await mouse.click(...center)
        assert.equal(confirms,2)
        assert.equal(docRevision,3)
        await mouse.click(...center)
        await saved(4)
        assert.equal(docState.layers[0].transform_source,undefined)
        assert.notEqual(root(),original)
        await kb.press('Control+z')
        await saved(5)
        assert.deepEqual(docState.layers[0].transform_source,transformed.transform_source)
        assert.equal(root(),transformed.manifest_root_id)
        assert.deepEqual(pageErrors,[])
        assert.deepEqual(consoleErrors,[])
        console.log('PASS transform confirmation, first stroke and single undo')
        return
      }
      if (process.env.I3_LONG) {
        await page.evaluate(tier=>window.__imageEditorDebug.setPreference(tier),process.env.I3_LONG)
        await tip.click()
        const panel=page.getByRole('dialog',{name:'笔尖设置'})
        await panel.getByRole('button',{name:'硬边圆'}).click()
        await panel.getByRole('spinbutton',{name:'大小'}).fill('512')
        await kb.press('Enter')
        await kb.press('Escape')
        await kb.press('5')
        await mouse.move(...point(.04,.16))
        await mouse.down()
        for(const [x,y] of [[.98,.16],[.98,.53],[.04,.53],[.04,.90],[.98,.90],[.04,.16]])
          await mouse.move(...point(x,y),{steps:10})
        await shot(page,'brush-return.png')
        await mouse.up()
        await waitIdle()
        assert.equal(docRevision,3)
        for(const [x,y] of [[135,195],[1400,642],[150,1100]]) {
          const was=persistedPixel(original,x,y)
          const now=persistedPixel(root(),x,y)
          assert.ok(now.slice(0,3).every((v,i)=>Math.abs(v-was[i]*.5)<=1),JSON.stringify({x,y,was,now}))
        }
        const tel=await page.evaluate(()=>window.__imageEditorDebug.getTelemetry())
        assert.ok(tel.peakPoolBytes<=tel.poolLimitBytes)
        assert.deepEqual(pageErrors,[])
        assert.deepEqual(consoleErrors,[])
        console.log('PASS 512px stroke, return at 50% opacity',tel.tier,tel.peakPoolBytes,tel.poolLimitBytes)
        return
      }
      if (process.env.I3_SELECT) {
        // Draw through a marquee across tile boundaries, then sample at full
        // resolution and compare with stored bytes (the viewport is scaled).
        const foreground=editor.locator('.cc-fill-swatch.is-foreground input')
        const source=async () => foreground.inputValue()
        await kb.press('m')
        await mouse.move(...point(.42,.34))
        await mouse.down()
        await mouse.move(...point(.58,.66),{steps:6})
        await mouse.up()
        await editor.locator('.cc-image-ants').waitFor()
        await editor.locator('.cc-image-viewport[aria-busy="false"]').waitFor()
        await kb.press('b')
        await tip.waitFor({timeout:2500})
        await mouse.move(...point(.15,.5))
        await mouse.down()
        await mouse.move(...point(.85,.5),{steps:17})
        await shot(page,'limited.png')
        await mouse.up()
        await waitIdle()
        await saved(3)
        assert.deepEqual(persistedPixel(root(),800,600),[0,0,0,255])
        for (const xx of [404,660,952,1235]) assert.deepEqual(persistedPixel(root(),xx,600),persistedPixel(original,xx,600))
        await kb.press('Control+d')
        await kb.press('i')
        await mouse.click(...point(.25,.25))
        await page.waitForFunction(()=>document.querySelector('.cc-fill-swatch.is-foreground input')?.value!=='#000000')
        const sampled=await source()
        assert.match(sampled,/^#[0-9a-f]{6}$/)
        const expected=persistedPixel(original,400,300)
        const sampledRgb=Buffer.from(sampled.slice(1),'hex')
        assert.ok(sampledRgb.every((v,i)=>Math.abs(v-expected[i])<=1))
        await kb.press('b')
        await kb.down('Alt')
        await mouse.click(...center)
        await kb.up('Alt')
        await page.waitForFunction(()=>document.querySelector('.cc-fill-swatch.is-foreground input')?.value==='#000000')
        assert.equal(docRevision,3)
        await kb.press('n')
        await saved(4)
        const target=docState.layers.find(l=>l!==docState.layers[0])
        assert.ok(target && !target.manifest_root_id)
        await mouse.click(...point(.78,.68))
        await saved(5)
        await mouse.click(...point(.18,.22))
        await saved(6)
        for(const [x,y] of [[1248,816],[288,264]])
          assert.deepEqual(persistedPixel(target.manifest_root_id,x,y),[0,0,0,255])
        // Releasing over transparency must discard the previous candidate.
        // On the new layer only the two black dabs have any coverage.
        await kb.press('i')
        await bar.getByLabel('取样来源').click()
        await page.getByRole('option',{name:'当前编辑面'}).click()
        await kb.press('x')
        assert.equal(await source(),'#ffffff')
        await mouse.move(...point(.78,.68))
        await mouse.down()
        const ring = viewport.locator('.cc-sample-ring')
        await ring.waitFor()
        assert.equal(await ring.getAttribute('data-color'),'#000000')
        await mouse.move(...center)
        await ring.waitFor({state:'detached',timeout:2500})
        await mouse.up()
        assert.equal(await source(),'#ffffff')
        await kb.press('d')
        assert.equal(await source(),'#000000')
        assert.equal(docRevision,6)
        assert.deepEqual(pageErrors,[])
        assert.deepEqual(consoleErrors,[])
        console.log('PASS selection clip, sample from photo',sampled,'temporary Alt and growing empty layer')
        return
      }
      if (process.env.I3_MASK) {
        await editor.getByRole('button',{name:'添加图层蒙版',exact:true}).click()
        await saved(3)
        await editor.getByRole('button',{name:'图层蒙版缩略图',exact:true}).click()
        await mouse.click(...center)
        await saved(4)
        const maskRoot=()=>docState.layers[0].mask.manifest_root_id
        assert.deepEqual(persistedPixel(maskRoot(),800,600),[0])
        assert.equal(root(),original)
        await kb.press('e')
        await mouse.click(...center)
        await saved(5)
        assert.deepEqual(persistedPixel(maskRoot(),800,600),[255])
        assert.equal(root(),original)
        await kb.press('Control+z')
        await saved(6)
        assert.deepEqual(persistedPixel(maskRoot(),800,600),[0])
        await (await layerMenuItem(editor, '新建图层…')).click()
        const dialog=page.getByRole('dialog',{name:'新建图层'})
        await dialog.getByRole('combobox').click()
        await page.locator('.cc-darkroom-select-option[data-value="soft_light"]').click()
        await dialog.getByRole('checkbox',{name:/填充柔光中性色/}).check()
        await dialog.getByRole('button',{name:'创建图层'}).click()
        await saved(7)
        const gray=()=>docState.layers.find(l=>l.blend_mode==='soft_light').manifest_root_id
        assert.deepEqual(persistedPixel(gray(),800,600),[128,128,128,255])
        await kb.press('o')
        await mouse.click(...point(.33,.25))
        await saved(8)
        const light=persistedPixel(gray(),528,300)
        assert.ok(light[0]>128 && light[3]===255)
        await kb.press('Shift+o')
        await mouse.click(...point(.67,.75))
        await saved(9)
        const dark=persistedPixel(gray(),1072,900)
        assert.ok(dark[0]<128 && dark[3]===255)
        assert.equal(root(),original)
        await shot(page,'gray-burn.png')
        const exported = () => page.evaluate(async () => {
          const { bytes } = await window.__imageEditorDebug.runExport({
            format:'png', quality:1, outputWidth:1600, outputHeight:1200,
          })
          return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
        })
        const frozen = await exported()
        assert.deepEqual(await exported(),frozen,'two lossless exports match byte for byte')
        assert.doesNotMatch(JSON.stringify(docState),/round-soft|round-hard|pressureSize|pressureOpacity/)
        await page.reload({waitUntil:'domcontentloaded'})
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await page.waitForFunction(()=>window.__imageEditorDebug?.getGpuMode()==='webgpu')
        await saved(9)
        assert.deepEqual(await exported(),frozen,'reopened export uses saved pixels')
        assert.deepEqual(pageErrors,[])
        assert.deepEqual(consoleErrors,[])
        console.log('PASS mask paint, eraser and undo; neutral gray dodge and burn', light, dark)
        return
      }
      const adjust = async (dir) => {
        await mouse.move(...center)
        await kb.down('Alt')
        await mouse.down({ button: 'right' })
        await mouse.move(center[0] + 12, center[1] + 64, { steps: 6 })
        await editor.locator('.cc-brush-hud').waitFor({ timeout: 2000 })
        if (dir === 'cancel') await kb.press('Escape')
        else if (dir === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
        else await shot(page, 'brush-hud.png')
        await kb.up('Alt')
        await mouse.up({ button: 'right' })
        await editor.locator('.cc-brush-hud').waitFor({ state: 'detached' })
      }
      for (const key of ['b', 'e', 'o', 'Shift+o']) {
        await kb.press(key)
        await tip.waitFor({ timeout: 3000 })
        await kb.press('BracketLeft')
        await kb.press('BracketRight')
        await kb.press('Shift+BracketLeft')
        await adjust('cancel')
      }
      await kb.press('b')
      const initialTip = await tip.innerHTML()
      await adjust('blur')
      assert.equal(await tip.innerHTML(), initialTip, 'interrupting adjustment restores size and hardness')
      await adjust('commit')
      await mouse.click(...center, {button: 'right'})
      const panel = page.getByRole('dialog', { name: '笔尖设置' })
      await panel.waitFor({timeout:3000})
      await shot(page, 'brush-panel.png')
      await kb.press('Escape')
      await panel.waitFor({state:'detached'})
      assert.equal(docRevision,2)
      await mouse.move(...point(.21,.52))
      await mouse.down()
      await mouse.move(...point(.65,.52), {steps:14})
      await kb.press('Escape')
      await mouse.up()
      assert.equal(root(), original)
      await mouse.move(...point(.21,.52))
      await mouse.down()
      await mouse.move(...point(.65,.52), {steps:14})
      await shot(page, 'brush-pressed.png')
      await mouse.up()
      await saved(3)
      const painted = root()
      assert.notEqual(painted, original)
      await kb.press('Control+z')
      await saved(4)
      assert.equal(root(),original)
      await kb.press('Control+Shift+z')
      await saved(5)
      assert.equal(root(),painted)
      await kb.press('i')
      await mouse.click(...center)
      await kb.press('e')
      await mouse.click(...center)
      await saved(6)
      assert.notEqual(root(),painted)
      await kb.press('o')
      await mouse.click(...point(.35,.28))
      await saved(7)
      await kb.press('Shift+o')
      await mouse.click(...point(.36,.28))
      await saved(8)
      assert.deepEqual(pageErrors,[])
      assert.deepEqual(consoleErrors,[])
      console.log('PASS I3 brush, HUD, cancel, paint, undo, redo, eraser, dodge and burn')
      return
    }
    if (process.env.I2_SELECTION === '1') {
      const ants = editor.locator('.cc-image-ants[data-max-coverage="255"]')
      const bar = editor.locator('.cc-image-optionsbar')
      const button = (name) => editor.getByRole('button', { name, exact: true })
      const selectionReady = () => editor.locator('.cc-image-viewport[aria-busy="false"]').waitFor({ timeout: 5000 })
      const draw = async (points) => {
        const b = await editor.locator('.cc-image-canvas-frame').boundingBox()
        for (const [i, [x, y]] of points.entries()) {
          await page.mouse.move(b.x + b.width * x, b.y + b.height * y, { steps: i ? 8 : 1 })
          if (!i) await page.mouse.down()
        }
        await page.mouse.up()
        await ants.waitFor({ timeout: 5000 })
        await selectionReady()
      }
      await page.keyboard.press('m')
      await button('矩形选框').waitFor()
      // Polling after pointerup misses a banner that appears and disappears within one frame.
      const watchSelection = await editor.evaluateHandle((root) => {
        const view = root.querySelector('.cc-image-viewport')
        const top = view.getBoundingClientRect().top
        const flashes = []
        const observer = new MutationObserver(() => {
          const dy = view.getBoundingClientRect().top - top
          if (dy || root.textContent.includes('正在计算选区')) flashes.push({ dy })
        })
        observer.observe(root, { childList: true, subtree: true })
        return () => {
          observer.disconnect()
          return flashes
        }
      })
      await draw([
        [0.2, 0.25],
        [0.8, 0.75],
      ])
      const rect = await ants.locator('path').first().getAttribute('d')
      assert.deepEqual(
        await watchSelection.evaluate((stop) => stop()),
        [],
        'quick marquee flashed or moved the viewport',
      )
      await watchSelection.dispose()

      // Hold only the next selection job so cancellation and slow feedback do not depend on CPU speed.
      const footer = editor.locator('.cc-image-vp-bar')
      const progress = footer.getByText('正在计算选区…')
      for (const early of [true, false]) {
        await page.evaluate(() => {
          const post = Worker.prototype.postMessage
          Worker.prototype.postMessage = function (msg, ...args) {
            if (msg?.op !== 'select') return post.call(this, msg, ...args)
            Worker.prototype.postMessage = post
          }
        })
        const start = performance.now()
        await button('反选').click()
        await editor.locator('.cc-image-viewport[aria-busy="true"]').waitFor({ timeout: 2000 })
        assert.equal(await progress.count(), 0)
        assert.ok(await button('全选').isDisabled())
        if (early) {
          await page.keyboard.press('Escape')
        } else {
          await progress.waitFor({ timeout: 2000 })
          assert.ok(performance.now() - start >= 400)
          assert.deepEqual(await viewport.boundingBox(), vp)
          await shot(page, 'selection-progress.png')
          await footer.getByRole('button', { name: '停止计算' }).click()
        }
        await selectionReady()
        assert.equal(await progress.count(), 0)
        assert.equal(await ants.locator('path').first().getAttribute('d'), rect)
      }
      await page.keyboard.press('Shift+m')
      await button('椭圆选框').waitFor()
      await page.keyboard.down('Alt')
      await draw([
        [0.35, 0.38],
        [0.65, 0.62],
      ])
      await page.keyboard.up('Alt')
      await page.waitForFunction(
        (d) => document.querySelector('.cc-image-ants path')?.getAttribute('d') !== d,
        rect,
      )
      await shot(page, 'marquee.png')
      await page.keyboard.press('Control+z')
      assert.equal(await ants.locator('path').first().getAttribute('d'), rect)
      await page.keyboard.press('l')
      await button('添加到选区').click()
      await draw([
        [0.08, 0.15],
        [0.25, 0.3],
        [0.3, 0.15],
        [0.08, 0.15],
      ])
      await button('反选').click()
      await selectionReady()
      await bar.getByLabel('羽化半径').fill('6')
      await button('羽化当前选区').click()
      await selectionReady()
      for (const width of [1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 820 })
        await page.waitForFunction(() => document.querySelector('.cc-image-viewport').clientWidth >= 520)
        assert.ok(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
        await shot(page, 'selection-' + width + '.png')
      }
      await page.keyboard.press('v')
      await ants.waitFor()
      await page.keyboard.press('Control+d')
      await ants.waitFor({ state: 'detached' })
      assert.equal(docRevision, 2)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      console.log('PASS selection, subtract ellipse, undo, lasso, feather, 3 widths, no revision')
      if (!process.env.I2_MASK) return
      await page.keyboard.press('m')
      await button('新选区').click()
      await draw([
        [0.15, 0.2],
        [0.85, 0.8],
      ])
      const thumbnail = (id, mask = false) => editor.locator(
        `[data-layer-id="${id}"] ${mask ? '.cc-image-mask-thumb' : '.cc-image-layer-thumb.is-pixels'} canvas[data-ready="true"]`,
      ).evaluate((el) => {
        const { width, height } = el
        const pixels = el.getContext('2d').getImageData(0, 0, width, height).data
        const sample = (x, y) => {
          const offset = 4 * (y * width + x)
          return [...pixels.slice(offset, offset + 4)]
        }
        return {
          ratio: width / height, corner: sample(0, 0), center: sample(width >> 1, height >> 1),
          end: sample(width - 1, height - 1), opaque: pixels.filter((v, i) => i % 4 === 3 && v === 255).length,
        }
      }, undefined, { timeout: 5000 })
      const original = docState.layers[0].manifest_root_id
      const thumbSource = (id, mask = false) => editor.locator(
        `[data-layer-id="${id}"] ${mask ? '.cc-image-mask-thumb' : '.cc-image-layer-thumb.is-pixels'} canvas[data-ready="true"]`,
      ).getAttribute('data-source')
      const originalThumb = await thumbnail(docState.layers[0].id)
      assert.equal(await thumbSource(docState.layers[0].id), 'memory', 'import should seed its own thumbnail')
      assert.ok(Math.abs(originalThumb.ratio - 4 / 3) < 0.02)
      assert.ok(originalThumb.corner[0] < 18 && originalThumb.end[0] > 200, 'image thumbnail has the source gradient')
      if (process.env.I2_REVIEW) {
        const press = async (key, revision) => {
          await page.keyboard.press(key)
          await saved(revision)
        }
        const selectionPath = () => ants.locator('path').first().getAttribute('d')
        const first = await selectionPath()
        await draw([[0.01, 0.02], [0.07, 0.12]])
        assert.notEqual(await selectionPath(), first)
        await button('撤销本人操作').click()
        assert.equal(await selectionPath(), first)
        await press('Alt+Backspace', 3)
        const filled = docState.layers[0].manifest_root_id
        await press('Control+z', 4)
        assert.equal(docState.layers[0].manifest_root_id, original)
        await button('重做').click()
        await saved(5)
        assert.equal(docState.layers[0].manifest_root_id, filled)
        assert.equal(await selectionPath(), first, 'redo fill must not resurrect abandoned selection')
        await button('添加图层蒙版').click()
        await saved(6)
        await ants.waitFor({ state: 'detached' })
        await page.keyboard.press('Shift+2')
        await editor.getByLabel('启用蒙版').waitFor({ state: 'detached' })
        await page.keyboard.press('Shift+Backslash')
        await editor.getByLabel('启用蒙版').waitFor()
        await press('Control+z', 7)
        await ants.waitFor()
        assert.equal(await selectionPath(), first)
        await button('重做').click()
        await saved(8)
        await ants.waitFor({ state: 'detached' })
        await press('Control+z', 9)
        await ants.waitFor()
        await draw([[0.01, 0.02], [0.07, 0.12]])
        assert.notEqual(await selectionPath(), first)
        assert.ok(await button('重做').isDisabled(), 'a new selection must invalidate old mask redo')
        await button('锁定图像像素').click()
        await saved(10)
        await press('Shift+j', 11)
        assert.equal(docState.layers.length, 2)
        assert.ok(docState.layers[0].locked_pixels)
        assert.ok(!docState.layers[1].locked_pixels)
        assert.equal(docState.layers[0].manifest_root_id, filled)
        await press('n', 12)
        await press('Alt+Backspace', 13)
        const top = docState.layers.at(-1)
        const topRow = editor.locator(`[data-layer-id="${top.id}"]`)
        await topRow.getByRole('button', { name: /隐藏/ }).click()
        await saved(14)
        await page.keyboard.press('Shift+e')
        await editor.getByText(/向下合并需要相邻的两个可见图层/).waitFor({ timeout: 2500 })
        assert.equal(docState.layers.length, 3)
        assert.equal(docRevision, 14)
        await topRow.getByRole('button', { name: /显示/ }).click()
        await saved(15)
        await press('Shift+e', 16)
        assert.equal(docState.layers.length, 2)
        assert.deepEqual((await thumbnail(docState.layers.at(-1).id)).center, [0, 0, 0, 255])
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS history branching, paired undo, fallback keys, copy locked source, hidden layer and merge')
        return
      }
      await button('添加图层蒙版').click()
      await saved(3)
      const layer = docState.layers[0]
      const root = layer.mask.manifest_root_id
      assert.equal(manifestStore.get(root).pixel_format, 'r8')
      assert.equal(layer.manifest_root_id, original)
      await ants.waitFor({ state: 'detached' })
      const maskThumb = await thumbnail(layer.id, true)
      assert.equal(await thumbSource(layer.id, true), 'memory', 'mask creation should seed its own thumbnail')
      assert.deepEqual(maskThumb.corner, [0, 0, 0, 255])
      assert.deepEqual(maskThumb.center, [255, 255, 255, 255])
      assert.deepEqual(await thumbnail(layer.id), originalThumb, 'mask must not hide the image thumbnail')
      await shot(page, 'mask.png')
      if (process.env.I4_MENUS) {
        const footer = editor.locator('.cc-image-layer-foot')
        const menu = editor.locator('[data-layer-menu]')
        const item = name => menu.getByRole('menuitem', { name, exact: true })
        const row = editor.locator(`[data-layer-id="${layer.id}"]`)
        const mask = row.locator('.cc-image-mask-thumb')
        const right = async (where, kind) => {
          await where.click({ button: 'right' })
          await menu.waitFor({ timeout: 3000 })
          assert.equal(await menu.getAttribute('data-layer-menu'), kind)
          const rect = await menu.boundingBox()
          const { width, height } = page.viewportSize()
          assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= height)
        }
        assert.equal(await footer.locator(':scope > button').count(), 5)
        const initialTop = (await footer.boundingBox()).y
        await right(row.locator('.cc-image-layer-text'), 'layer')
        assert.equal(await item('删除图层蒙版').count(), 0)
        assert.ok(await item('删除图层').isEnabled())
        await shot(page, 'layer-context.png')
        await page.keyboard.press('ArrowDown')
        assert.equal(await menu.locator(':focus').count(), 1)
        await page.keyboard.press('Escape')
        await menu.waitFor({ state:'detached' })
        await right(mask, 'mask')
        assert.equal(await item('删除图层').count(), 0)
        assert.ok(await item('从选区减去蒙版').isDisabled())
        await shot(page, 'mask-context.png')
        await item('停用图层蒙版').click()
        await saved(4)
        assert.equal(layer.mask.enabled, false)
        await right(mask, 'mask')
        assert.ok(await item('应用图层蒙版').isDisabled())
        await item('启用图层蒙版').click()
        await saved(5)
        await right(mask, 'mask')
        await item('将蒙版载入选区').click()
        await ants.waitFor({ timeout: 4000 })
        await right(mask, 'mask')
        assert.ok(await item('蒙版与选区相交').isEnabled())
        await item('从选区减去蒙版').click()
        await ants.waitFor({ state:'detached', timeout:4000 })
        assert.equal(docRevision, 5)
        await page.keyboard.press('Control+d')
        await right(mask, 'mask')
        await item('应用图层蒙版').click()
        await saved(6)
        assert.ok(!layer.mask)
        assert.notEqual(layer.manifest_root_id, original)
        const baked = await thumbnail(layer.id)
        assert.equal(baked.center[3], 255)
        assert.equal(baked.corner[3], 0)
        await button('撤销本人操作').click()
        await saved(7)
        assert.equal(layer.mask.manifest_root_id, root)
        assert.equal(layer.manifest_root_id, original)
        await page.keyboard.press('n')
        await saved(8)
        const other = structuredClone(docState.layers.at(-1))
        const mod = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control')
        await mask.click({ modifiers:[mod] })
        await ants.waitFor({timeout:4000})
        assert.equal(await row.getAttribute('aria-selected'), 'false')
        await page.keyboard.press('Control+d')
        await right(mask, 'mask')
        await item('删除图层蒙版').click()
        await saved(9)
        assert.ok(!layer.mask)
        assert.equal(layer.manifest_root_id, original)
        assert.deepEqual(docState.layers.at(-1), other)
        await right(row.locator('.cc-image-layer-text'), 'layer')
        await item('重命名图层').click()
        await row.locator('input').fill('修图底片')
        await row.locator('input').press('Enter')
        await saved(10)
        assert.equal(layer.name, '修图底片')
        assert.equal((await footer.boundingBox()).y, initialTop)
        await page.setViewportSize({width:1024, height:620})
        await right(row.locator('.cc-image-layer-text'), 'layer')
        await shot(page, 'compact.png')
        await page.mouse.click(40, 70)
        await menu.waitFor({ state:'detached' })
        await editor.locator(`[data-layer-id="${other.id}"] .cc-image-layer-text`).click({ modifiers:['Shift'] })
        await right(row.locator('.cc-image-layer-text'), 'layer')
        assert.equal(await editor.locator('[data-layer-id][aria-selected=true]').count(), 2)
        assert.ok(await item('合并所选图层').isEnabled())
        await item('删除所选图层').click()
        await saved(11)
        assert.equal(docState.layers.length, 0)
        await button('撤销本人操作').click()
        await saved(12)
        assert.equal(docState.layers.length, 2)
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS five actions, layer and mask context, selection, apply, undo, target and compact layout')
        return
      }
      if (maskRace) {
        const other = await context.newPage()
        other.on('pageerror', (err) => pageErrors.push(err.message))
        try {
          await other.goto(`${baseURL}/creative/canvases/qa`, { waitUntil: 'domcontentloaded' })
          await other.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await other.waitForFunction(() => window.__imageEditorDebug?.getSessionRevision() === '3')
          await other.getByRole('button', { name: '图层蒙版缩略图', exact: true }).click()
          await page.bringToFront()
          const penOnMask = async (tab, u) => {
            const rect=await tab.locator('.cc-image-canvas-frame').boundingBox()
            await tab.keyboard.press('b')
            await tab.locator('.cc-brush-trigger').waitFor()
            await tab.mouse.click(rect.x + rect.width*u, rect.y + rect.height*.5)
          }
          if (process.env.I3_CONFLICT) await penOnMask(page,.5)
          else await page.keyboard.press('Shift+i')
          const localRoot = await Promise.race([
            maskRace.first.promise,
            page.waitForTimeout(10000).then(() => { throw new Error('missing first mask write') }),
          ])
          assert.ok(localRoot && localRoot !== root)
          await other.bringToFront()
          if (process.env.I3_CONFLICT) await penOnMask(other,.58)
          else await other.keyboard.press('Alt+Backspace')
          await other.waitForFunction(() => window.__imageEditorDebug?.getSessionRevision() === '4')
          const remoteRoot = docState.layers[0].mask.manifest_root_id
          assert.notEqual(remoteRoot, localRoot)
          maskRace.release.resolve()
          await page.bringToFront()
          await saved(5)
          assert.equal(maskRace.conflicts, 1)
          assert.equal(docState.layers.length, 2)
          assert.equal(docState.layers[0].mask.manifest_root_id, remoteRoot)
          const copy = docState.layers[1]
          assert.equal(copy.visible, false)
          assert.equal(copy.name, '未合并的改动')
          assert.equal(copy.mask.manifest_root_id, localRoot)
          assert.equal(copy.manifest_root_id, original)
          await page.reload({ waitUntil: 'domcontentloaded' })
          await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
          await saved(5)
          assert.deepEqual((await thumbnail(copy.id, true)).center, [0, 0, 0, 255])
          assert.equal(maskRace.writes, 2)
          assert.deepEqual(pageErrors, [])
          assert.deepEqual(consoleErrors, [])
          console.log('PASS two browser tabs: mask 409, preserved remote and recovered hidden local copy')
        } finally {
          maskRace.release.resolve()
          await other.close()
        }
        return
      }
      await editor.getByLabel('启用蒙版').uncheck()
      await saved(4)
      assert.equal(layer.mask.enabled, false)
      await page.keyboard.press('Control+z')
      await saved(5)
      assert.equal(layer.mask.enabled, true)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
      await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
      await button('图层蒙版缩略图').click()
      await editor.getByLabel('启用蒙版').waitFor()
      assert.equal(layer.mask.manifest_root_id, root)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      assert.deepEqual(await thumbnail(layer.id, true), maskThumb)
      const reopened = await thumbnail(layer.id)
      assert.deepEqual(reopened, originalThumb)
      const sources = [await thumbSource(layer.id), await thumbSource(layer.id, true)]
      assert.ok(sources.every((s) => s === 'disk' || s === 'memory'), 'reload must not resample either face')
      console.log('PASS persistent image and mask thumbnails after reload', sources)
      assert.ok(reopened.corner[0] < 18 && reopened.end[0] > 200)
      console.log('PASS R8 mask from selection, toggle, undo and reopen, separate thumbnails')
      if (process.env.I2_SHORTCUTS) {
        const row = (id) => editor.locator(`[data-layer-id="${id}"]`)
        const order = () => docState.layers.filter((l) => !l.parent_id).sort((a, b) => b.order - a.order).map((l) => l.id)
        const press = async (key, revision) => {
          await page.keyboard.press(key)
          await saved(revision)
          console.log('PASS', key, revision)
        }
        await press('Control+i', 6)
        assert.notEqual(layer.mask.manifest_root_id, root)
        assert.equal(layer.manifest_root_id, original)
        assert.equal((await thumbnail(layer.id, true)).center[0], 0)
        assert.deepEqual(await thumbnail(layer.id), reopened)
        await press('Meta+z', 7)
        assert.deepEqual(await thumbnail(layer.id, true), maskThumb)
        assert.equal(layer.mask.manifest_root_id, root)
        await button('图像缩略图').click()
        await press('Meta+i', 8)
        assert.notEqual(layer.manifest_root_id, original)
        assert.equal(layer.mask.manifest_root_id, root)
        const negative = await thumbnail(layer.id)
        assert.equal(await thumbSource(layer.id), 'memory')
        assert.deepEqual(await thumbnail(layer.id, true), maskThumb)
        assert.ok(negative.corner[0] > 235 && negative.end[0] < 55)
        await press('Control+z', 9)
        assert.equal(layer.manifest_root_id, original)
        assert.deepEqual(await thumbnail(layer.id), reopened)
        await press('n', 10)
        const second = docState.layers.at(-1)
        assert.deepEqual((await thumbnail(second.id)).center, [0, 0, 0, 0])
        assert.deepEqual(order(), [second.id, layer.id])
        await page.keyboard.press('Shift+n')
        const dialog = editor.getByRole('dialog', { name: '新建图层' })
        await dialog.waitFor()
        const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform))
        assert.equal(await dialog.locator('.cc-image-kbd').innerText(), (apple ? '⌘' : 'Ctrl') + '+Shift+N · Shift+N')
        await dialog.getByLabel('名称').fill('柔光')
        await page.keyboard.press('n')
        await page.keyboard.press('Control+i')
        assert.equal(await dialog.getByLabel('名称').inputValue(), '柔光n')
        assert.equal(docRevision, 10)
        await dialog.getByLabel('名称').fill('柔光修饰')
        await dialog.getByLabel('不透明度', { exact: true }).fill('80')
        await dialog.getByRole('radio', { name: '蓝' }).click()
        await dialog.getByRole('combobox').click()
        await page.locator('.cc-darkroom-select-option[data-value="soft_light"]').click()
        await dialog.getByRole('checkbox', { name: /填充柔光中性色/ }).check()
        await shot(page, 'layer-create.png')
        await dialog.getByRole('button', { name: '创建图层' }).click()
        await saved(11)
        const third = docState.layers.at(-1)
        assert.equal(third.name, '柔光修饰')
        assert.equal(third.opacity, 0.8)
        assert.equal(third.blend_mode, 'soft_light')
        assert.equal(third.color_tag, 'blue')
        assert.ok(third.manifest_root_id)
        await page.keyboard.down('Alt')
        await row(second.id).locator('.cc-image-layer-text').click()
        assert.equal(docRevision, 11, 'Alt on the body must not clip')
        const boundary = row(second.id).locator('.cc-image-clip-edge')
        await boundary.hover()
        assert.match(await boundary.evaluate((el) => getComputedStyle(el).cursor), /svg/)
        await shot(page, 'layer-clip-edge.png')
        await boundary.click()
        await page.keyboard.up('Alt')
        await saved(12)
        assert.equal(third.clipped, true)
        assert.ok(!second.clipped)
        await row(third.id).click()
        await press('Control+Alt+g', 13)
        assert.equal(third.clipped, false)
        await row(third.id).dragTo(row(layer.id), { targetPosition: { x: 110, y: 32 } })
        await saved(14)
        assert.deepEqual(order(), [second.id, layer.id, third.id])
        await press('Control+z', 15)
        assert.deepEqual(order(), [third.id, second.id, layer.id])
        await press('Control+g', 16)
        const group = docState.layers.at(-1)
        assert.equal(group.kind, 'group')
        assert.equal(third.parent_id, group.id)
        await row(second.id).dragTo(row(group.id))
        await saved(17)
        assert.equal(second.parent_id, group.id)
        assert.ok(second.order > third.order)
        assert.deepEqual((await thumbnail(third.id)).center, [128, 128, 128, 255])
        assert.deepEqual(await thumbnail(layer.id, true), maskThumb)
        await shot(page, 'layer-group.png')
        if (screenshotDir) {
          await editor.locator('.cc-image-layers').screenshot({ path: join(screenshotDir, 'layer-thumbnails.png') })
        }
        await row(second.id).dragTo(row(layer.id), { targetPosition: { x: 110, y: 5 } })
        await saved(18)
        assert.equal(second.parent_id, null)
        assert.deepEqual(order(), [group.id, second.id, layer.id])
        await row(group.id).click()
        await press('Control+Shift+g', 19)
        assert.deepEqual(order(), [third.id, second.id, layer.id])
        await row(second.id).click()
        await press('Control+BracketRight', 20)
        assert.deepEqual(order(), [second.id, third.id, layer.id])
        await press('Control+j', 21)
        assert.equal(order()[1], second.id)
        await row(layer.id).locator('.cc-image-layer-text').click()
        await page.keyboard.press('m')
        await draw([[0.06, 0.06], [0.16, 0.18]])
        await press('Control+j', 22)
        const copy = docState.layers.at(-1)
        assert.notEqual(copy.manifest_root_id, original)
        assert.ok(copy.pixel_bounds.width <= 512 && copy.pixel_bounds.height <= 512)
        assert.equal(copy.mask, undefined)
        const copied = await thumbnail(copy.id)
        assert.equal(copied.center[3], 0)
        assert.ok(copied.opaque > 0 && copied.opaque < 200)
        assert.equal(layer.manifest_root_id, original)
        await ants.waitFor({ state: 'detached' })
        await press('Control+z', 23)
        await ants.waitFor()
        assert.ok(!docState.layers.some((l) => l.id === copy.id))
        await page.keyboard.press('Control+d')
        await ants.waitFor({ state: 'detached' })
        // Send cancelable document events for chords that the real browser may reserve.
        const nKey = (shiftKey, mac) => page.evaluate(([shift, apple]) =>
          document.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'n', code: 'KeyN', bubbles: true, cancelable: true, shiftKey: shift, metaKey: apple, ctrlKey: !apple,
          })), [shiftKey, mac])
        assert.equal(await nKey(false, false), false)
        await saved(24)
        assert.equal(await nKey(true, true), false)
        await dialog.waitFor()
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'detached' })
        const stack = order()
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
        await row(layer.id).waitFor()
        assert.deepEqual(await editor.locator('[data-layer-id]').evaluateAll((els) => els.map((el) => el.dataset.layerId)), stack)
        await button('图层蒙版缩略图').click()
        await button('图层操作').click()
        assert.ok((await editor.locator('[data-layer-menu]').innerText()).includes(apple ? '⌘+Option+G' : 'Ctrl+Alt+G'))
        await shot(page, 'layer-menu.png')
        await editor.locator('[data-layer-menu]').getByText('反相蒙版').click()
        await saved(25)
        assert.notEqual(layer.mask.manifest_root_id, root)
        assert.equal(layer.manifest_root_id, original)
        await press('Shift+i', 26)
        assert.equal(layer.manifest_root_id, original)
        await page.keyboard.press('v')
        await press('Shift+ArrowRight', 27)
        assert.equal(layer.offset_x, 10)
        await press('ArrowLeft', 28)
        assert.equal(layer.offset_x, 9)
        await press('5', 29)
        assert.equal(layer.opacity, 0.5)
        await editor.getByRole('button', { name: '性能与快捷键设置' }).click()
        await editor.getByText('新建透明图层', { exact: true }).scrollIntoViewIfNeeded()
        await shot(page, 'layer-shortcuts.png')
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS shortcuts, invert both faces, boundary clipping, drag stacking/grouping, undo and duplicate')
        return
      }
      if (process.env.I2_GEOMETRY) {
        const clip = editor.locator('.cc-image-crop-box')
        await button('图像缩略图').click()
        await button('自由变换').click()
        await bar.getByLabel('旋转角度').fill('15')
        await page.keyboard.press('Enter')
        await saved(6)
        assert.ok(layer.transform_source)
        assert.notEqual(layer.mask.manifest_root_id, root)
        const rotated = await thumbnail(layer.id)
        assert.equal(rotated.center[3], 255)
        assert.ok(rotated.opaque < reopened.opaque && rotated.opaque > reopened.opaque * 0.75)
        assert.equal((await thumbnail(layer.id, true)).center[0], 255)
        await shot(page, 'mask-transform.png')
        await button('撤销本人操作').click()
        await saved(7)
        assert.equal(layer.mask.manifest_root_id, root)
        assert.equal(layer.manifest_root_id, original)
        assert.deepEqual(await thumbnail(layer.id), reopened)
        for (const remove of [false, true]) {
          await button('裁切 / 画布尺寸').click()
          const b = await clip.boundingBox()
          await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.2)
          await page.mouse.down()
          await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.8, { steps: 8 })
          await page.mouse.up()
          if (remove) await bar.getByLabel('删除裁剪的像素').check()
          await bar.getByText('应用裁切').click()
          await saved(remove ? 10 : 8)
          assert.ok(docState.canvas.width < 970)
          if (remove) {
            assert.notEqual(layer.mask.manifest_root_id, root)
            assert.equal(manifestStore.get(layer.mask.manifest_root_id).bounds.width, docState.canvas.width)
          } else assert.equal(layer.mask.manifest_root_id, root)
          const cropped = await thumbnail(layer.id)
          assert.ok(cropped.corner[0] > reopened.corner[0] + 16)
          assert.equal((await thumbnail(layer.id, true)).center[0], 255)
          await shot(page, 'mask-crop-' + remove + '.png')
          await button('撤销本人操作').click()
          await saved(remove ? 11 : 9)
          assert.equal(docState.canvas.width, 1600)
          assert.equal(layer.mask.manifest_root_id, root)
          assert.equal(layer.manifest_root_id, original)
        }
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
        console.log('PASS transformed mask, retained/deleted crop and joint undo')
        return
      }
      if (!process.env.I2_FILL) return
      const canvas = editor.locator('.cc-image-canvas-frame')
      const ramp = async () => {
        const b = await canvas.boundingBox()
        await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.3)
        await page.mouse.down()
        await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.7, { steps: 12 })
        await page.mouse.up()
        await page.locator('.cc-image-gradient-line[data-preview="true"]').waitFor({ timeout: 7000 })
      }
      const next = async (n) => {
        await page
          .waitForFunction((r) => window.__imageEditorDebug.getSessionRevision() === String(r), n, {
            timeout: 6000,
          })
          .catch(async (err) => {
            console.log(
              'state',
              await page.evaluate(() => window.__imageEditorDebug.getSessionSummary()),
              await editor.locator('.cc-image-banner').allTextContents(),
              pageErrors,
              consoleErrors,
            )
            throw err
          })
      }
      await page.keyboard.press('Shift+g')
      await ramp()
      await shot(page, 'gradient-mask.png')
      await page.keyboard.press('Escape')
      await editor.locator('.cc-image-gradient-line').waitFor({ state: 'detached' })
      assert.equal(docRevision, 5)
      await ramp()
      await button('编辑渐变').click()
      await editor.getByRole('dialog', { name: '渐变编辑器' }).waitFor({ timeout: 3000 })
      await shot(page, 'gradient-editor.png')
      await page.keyboard.press('Escape')
      await button('确认渐变').click()
      await next(6)
      const gradientMask = layer.mask.manifest_root_id
      assert.notEqual(gradientMask, root)
      assert.equal(manifestStore.get(gradientMask).pixel_format, 'r8')
      assert.equal(layer.manifest_root_id, original)
      await button('撤销本人操作').click()
      await next(7)
      assert.equal(layer.mask.manifest_root_id, root)
      await button('图像缩略图').click()
      const colorDispatches = await page.evaluateHandle(() => {
        const create = GPUDevice.prototype.createCommandEncoder
        let count = 0
        GPUDevice.prototype.createCommandEncoder = function (options) {
          if (options?.label === 'color-tile') count++
          return create.call(this, options)
        }
        return {
          count: () => count,
          restore: () => { GPUDevice.prototype.createCommandEncoder = create },
        }
      })
      await ramp()
      const previewDispatches = await colorDispatches.evaluate((stats) => stats.count())
      assert.ok(previewDispatches > 0)
      await page.keyboard.press('Enter')
      await next(8)
      assert.equal(await colorDispatches.evaluate((stats) => stats.count()), previewDispatches,
        'confirm should use the rendered gradient without rerunning colorTile')
      await colorDispatches.evaluate((stats) => stats.restore())
      await colorDispatches.dispose()
      console.log('PASS gradient confirm reused the preview', previewDispatches, 'dispatches')
      assert.equal(layer.mask.manifest_root_id, root)
      const painted = layer.manifest_root_id
      assert.notEqual(painted, original)
      const exportHash = () =>
        page.evaluate(async () => {
          const { bytes } = await window.__imageEditorDebug.runExport({
            format: 'png',
            quality: 1,
            outputWidth: 1600,
            outputHeight: 1200,
          })
          return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
        })
      const firstExport = await exportHash()
      assert.deepEqual(await exportHash(), firstExport, 'identical dithered gradient export')
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
      await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
      await button('图层蒙版缩略图').waitFor()
      assert.deepEqual(await exportHash(), firstExport, 'gradient export after reload')
      await page.keyboard.press('g')
      await bar.getByRole('button', { name: '填充…' }).click()
      await editor.getByRole('button', { name: '确定', exact: true }).click()
      await next(9)
      const solid = layer.manifest_root_id
      assert.notEqual(solid, painted)
      await page.keyboard.press('x')
      const b = await canvas.boundingBox()
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
      await next(10)
      assert.notEqual(layer.manifest_root_id, solid)
      assert.equal(layer.mask.manifest_root_id, root)
      await button('锁定图像像素').click()
      await next(11)
      assert.equal(layer.locked_pixels, true)
      await button('锁定图像像素').click()
      await next(12)
      await editor.getByRole('button', { name: /^新建图层（按住/ }).click()
      await next(13)
      await (await layerMenuItem(editor, '创建剪贴蒙版')).click()
      await next(14)
      assert.equal(docState.layers.at(-1).clipped, true)
      await shot(page, 'clipping.png')
      await (await layerMenuItem(editor, '释放剪贴蒙版')).click()
      await next(15)
      await editor.getByRole('button', { name: /^新建图层（按住/ }).click({ modifiers: ['Alt'] })
      await editor.getByLabel('使用前一图层创建剪贴蒙版').check()
      await editor.locator('.cc-image-modal .btn-primary').click()
      await next(16)
      assert.equal(docState.layers.at(-1).clipped, true)
      await editor.locator(`[data-layer-id="${docState.layers.at(-1).id}"] .cc-image-layer-text`).click()
      await editor
        .locator(`[data-layer-id="${layer.id}"] .cc-image-layer-text`)
        .click({ modifiers: ['Shift'] })
      assert.equal(await editor.locator('.cc-image-layer-row[aria-selected="true"]').count(), 2)
      assert.ok(await (await layerMenuItem(editor, '合并所选图层')).isDisabled())
      assert.match(await (await layerMenuItem(editor, '合并所选图层')).getAttribute('title'), /完整的剪贴关系/)
      assert.equal(docRevision, 16)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      console.log('PASS I2 mask and image gradient, Escape, undo, solid and bucket fill, lock and clipping')
      return
    }
    if (process.env.I1_PICK === '1') {
      const bar = editor.locator('.cc-image-optionsbar')
      const canvas = editor.locator('.cc-image-canvas-frame')
      const selected = async (layer) => {
        await editor.locator(`.cc-image-layer-row[data-layer-id="${layer.id}"][aria-selected="true"]`).waitFor({ timeout: 4000 })
        await editor.locator(`[data-selected-layer="${layer.id}"]`).waitFor({ timeout: 4000 })
      }
      const row = (layer) => editor.locator(`[data-layer-id="${layer.id}"]`)
      const pick = async (dx, dy) => {
        const b = await canvas.boundingBox()
        const zoom = b.width / 1600
        await page.mouse.click(b.x + b.width / 2 + dx * zoom, b.y + b.height / 2 + dy * zoom)
      }
      const drag = async (dx, dy, amount) => {
        const b = await canvas.boundingBox()
        const x = Math.round(b.x + b.width / 2 + dx * b.width / 1600)
        const y = Math.round(b.y + b.height / 2 + dy * b.width / 1600)
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + amount, y)
        await page.mouse.up()
      }
      // The upper layer contains an actual transparent hole and empty
      // corners in its rotated bounding box. They must hit the lower layer.
      await viewport.evaluate(async (target) => {
        const canvas = new OffscreenCanvas(900, 600)
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#dd6749'
        ctx.fillRect(0, 0, 900, 600)
        ctx.globalCompositeOperation = 'destination-out'
        ctx.beginPath()
        ctx.arc(450, 300, 120, 0, Math.PI * 2)
        ctx.fill()
        const transfer = new DataTransfer()
        transfer.items.add(new File([await canvas.convertToBlob()], '圆孔.png', { type: 'image/png' }))
        target.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
      })
      await box.waitFor()
      await bar.getByLabel('旋转角度').fill('30')
      await page.keyboard.press('Enter')
      await saved(3)
      const [bottom, top] = docState.layers
      await selected(top)
      assert.equal(await bar.getByLabel('自动选择图层').isChecked(), true)
      const polygon = editor.locator('.cc-image-selection polygon')
      assert.ok(await polygon.evaluate((el) => {
        const [a, b] = Array.from(el.points)
        return getComputedStyle(el).pointerEvents === 'none' && Math.abs(b.y - a.y) > 50
      }))
      const exportHash = () => page.evaluate(async () => {
        const { bytes } = await window.__imageEditorDebug.runExport({
          format: 'png', quality: 1, outputWidth: 1600, outputHeight: 1200,
        })
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
      })
      const beforeSelection = await exportHash()
      await shot(page, 'pick-top.png')
      await pick(0, 0)
      await selected(bottom)
      await shot(page, 'pick-through.png')
      assert.deepEqual(await exportHash(), beforeSelection, 'selection highlight leaked into exported pixels')
      await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom: 0.4, panX: 72, panY: -36 }))
      await page.waitForFunction(() => Math.abs(document.querySelector('.cc-image-canvas-frame').getBoundingClientRect().width - 640) < 1)
      await pick(230, 100)
      await selected(top)
      await pick(0, 0)
      await selected(bottom)
      await page.keyboard.press('Shift+1')
      await page.waitForFunction((width) =>
        Math.abs(document.querySelector('.cc-image-canvas-frame').getBoundingClientRect().width - width) < 1, frame.width)
      await pick(230, 100)
      await selected(top)
      await pick(-440, 370)
      await selected(bottom)
      assert.equal(docRevision, 3, 'clicking must not write')
      const cx = frame.x + frame.width / 2
      const cy = frame.y + frame.height / 2
      await page.mouse.move(cx, cy)
      await page.mouse.down()
      await page.mouse.move(cx + 60, cy)
      await page.waitForFunction(() => Number(document.querySelector('input[aria-label="偏移 X"]').value) > 0)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      assert.equal(await bar.getByLabel('偏移 X').inputValue(), '0', 'Escape must cancel a move')
      const before = top.offset_x
      await drag(230, 100, 45)
      await selected(top)
      await saved(4)
      const shift = Math.round(45 * 1600 / frame.width)
      assert.equal(top.offset_x, before + shift, 'fast drag must move the newly picked layer')
      assert.equal(bottom.offset_x, 0)
      await editor.getByRole('button', { name: '锁定位置' }).click()
      await saved(5)
      await pick(shift, 0)
      await selected(bottom)
      await drag(shift + 230, 100, 40)
      await selected(top)
      assert.equal(top.offset_x, before + shift)
      await row(top).getByRole('button', { name: /隐藏/ }).click()
      await saved(6)
      await pick(shift + 230, 100)
      await selected(bottom)
      assert.equal(bottom.offset_x, 0)
      await row(top).getByRole('button', { name: /显示/ }).click()
      await saved(7)
      await bar.getByLabel('自动选择图层').uncheck()
      await drag(shift + 230, 100, 30)
      await saved(8)
      assert.equal(bottom.offset_x, Math.round(30 * 1600 / frame.width))
      await bar.getByLabel('自动选择图层').check()
      await editor.getByRole('button', { name: '裁切 / 画布尺寸' }).click()
      await editor.locator('.cc-image-crop-box').waitFor()
      assert.equal(await polygon.count(), 0)
      await page.keyboard.press('Escape')
      const reopen = async () => {
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
        await row(bottom).waitFor()
      }
      await reopen()
      await selected(top)
      await pick(shift, 0)
      await selected(bottom)
      await pick(shift + 230, 100)
      await selected(top)
      // The bottom layer was moved right. The transparent left strip has
      // no target, so dragging it cannot move the current selection.
      await pick(shift, 0)
      await selected(bottom)
      await drag(-780, 0, 60)
      await selected(bottom)
      assert.equal(docRevision, 8)

      // Reopen with an isolated group over the background. The child order
      // belongs to its group, not the document, and its parent mask applies.
      const group = { ...bottom, kind: 'group', id: 'group-pick', name: '前景组',
        order: top.order + 1, manifest_root_id: undefined, offset_x: 0, offset_y: 0,
        pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
        mask: { enabled: true, default_fill: 'black', density: 1, feather: 0 } }
      top.parent_id = group.id
      top.order = bottom.order
      docState.layers.push(group)
      unitRevs.layers = unitRevs[`layer:${group.id}`] = String(++docRevision)
      await reopen()
      await pick(shift + 230, 100)
      await selected(bottom)
      group.mask.enabled = false
      unitRevs[`layer:${group.id}`] = String(++docRevision)
      await reopen()
      await row(bottom).click()
      await row(group).getByRole('button', { name: '折叠图层组' }).click()
      await row(top).waitFor({ state: 'detached' })
      await pick(shift + 230, 100)
      await selected(top)
      assert.equal(docRevision, 10)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      console.log('PASS move-tool picking, rotated transparency, click-drag, locking, visibility and reopen')
      return
    }
    if (process.env.I1_CROP === '1') {
      const crop = editor.locator('.cc-image-crop-box')
      const bar = editor.locator('.cc-image-optionsbar')
      const canvas = editor.locator('.cc-image-canvas-frame')
      const original = await canvas.boundingBox()
      const root = docState.layers[0].manifest_root_id
      const settle = async () => {
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        await page.waitForFunction(() => window.__imageEditorDebug.getTelemetry().previewMode === 'hd')
      }
      const openCrop = async () => {
        await editor.getByRole('button', { name: '裁切 / 画布尺寸' }).click()
        await crop.waitFor()
        await settle()
      }
      const drag = async (x, y, toX, toY) => {
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(toX, toY, { steps: 10 })
        await page.mouse.up()
      }
      const trim = async (remove, revision) => {
        await openCrop()
        const { x, y, width, height } = await crop.boundingBox()
        await drag(x + width * 0.2, y + height * 0.2, x + width * 0.8, y + height * 0.8)
        assert.equal(await bar.getByLabel('删除裁剪的像素').isChecked(), false)
        if (remove) await bar.getByLabel('删除裁剪的像素').check()
        await bar.getByText('应用裁切').click()
        await saved(revision)
        assert.ok(docState.canvas.width < 970 && docState.canvas.width > 950)
        assert.ok(docState.layers[0].offset_x < -300 && docState.layers[0].offset_y < -200)
      }
      const reload = async () => {
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
        await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
        await editor.locator('.cc-image-layer-row').first().waitFor()
        await settle()
      }
      // Sample actual presented pixels under the shield on all four sides, not
      // just the saved layer bounds. The test image is an opaque teal/gold ramp.
      const outside = async () => {
        const b = await crop.boundingBox()
        const bytes = await page.screenshot({ scale: 'css' })
        return page.evaluate(async ({ bytes, b }) => {
          const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
          const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')
          ctx.drawImage(image, 0, 0)
          image.close()
          const { x, y, width: w, height: h } = b
          return [[x - 30, y + h / 2], [x + w + 30, y + h / 2], [x + w / 2, y - 30], [x + w / 2, y + h + 30]]
            .map(([px, py]) => ctx.getImageData(Math.round(px), Math.round(py), 1, 1).data[1])
        }, { bytes: Array.from(bytes), b })
      }
      await trim(false, 3)
      assert.equal(docState.layers[0].manifest_root_id, root)
      await openCrop()
      await shot(page, 'crop-reentered.png')
      const retained = await outside()
      assert.ok(retained.every((g) => g > 26), 'missing retained pixels: ' + retained)
      await page.keyboard.press('Escape')
      await crop.waitFor({ state: 'detached' })
      await settle()
      assert.equal(docRevision, 3)
      assert.ok((await canvas.boundingBox()).width > original.width * 0.9)
      await reload()
      await openCrop()
      assert.deepEqual(await outside(), retained)
      await editor.getByLabel('显示裁外区域').uncheck()
      assert.ok((await outside()).every((g) => g === 0))
      await editor.getByLabel('显示裁外区域').check()
      const shade = editor.getByRole('slider', { name: '遮罩不透明度' })
      await shade.press('Home')
      assert.ok((await outside()).every((g, i) => g >= retained[i] * 1.8))
      await bar.getByText('显示全部').click()
      const all = await crop.boundingBox()
      assert.ok(Math.abs(all.width - original.width) < 1 && Math.abs(all.x - original.x) < 1)
      await bar.getByRole('button', { name: '重置裁切' }).click()
      assert.deepEqual(await outside(), retained)
      const resizeTo = async (handle, x, y) => {
        const h = await crop.locator(`[data-handle="${handle}"]`).boundingBox()
        await drag(h.x + h.width / 2, h.y + h.height / 2, x, y)
      }
      await resizeTo('nw', original.x, original.y)
      await resizeTo('se', original.x + original.width, original.y + original.height)
      await page.keyboard.press('Enter')
      await saved(4)
      assert.deepEqual([docState.canvas.width, docState.canvas.height], [1600, 1200])
      assert.deepEqual([docState.layers[0].offset_x, docState.layers[0].offset_y], [0, 0])
      assert.equal(docState.layers[0].manifest_root_id, root)
      await trim(true, 5)
      assert.notEqual(docState.layers[0].manifest_root_id, root)
      await reload()
      await openCrop()
      await shot(page, 'crop-deleted.png')
      assert.equal(await bar.getByRole('button', { name: '显示全部' }).count(), 0)
      const deleted = await outside()
      assert.ok(deleted.every((g) => g < 15), 'deleted pixels leaked: ' + deleted)
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      console.log('PASS crop re-entry, manual recovery and permanent trim after reload', { retained, deleted })
      return
    }
    await checkEditGestures(page, frame)
    assert.equal(docRevision, 2, 'cancelled gestures must not create revisions')
    await page.setViewportSize({ width: 680, height: 620 })
    for (const key of ['Shift+t', 'c']) {
      await page.keyboard.press(key)
      const actions = page.locator('.cc-image-edit-actions')
      await actions.waitFor()
      const bounds = await actions.boundingBox()
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 680)
      if (key === 'c') {
        assert.ok(await page.locator('.cc-image-crop-settings').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      }
      await shot(page, 'narrow-' + key + '.png')
      await actions.getByText('取消').click()
    }
    await page.setViewportSize({ width: 1024, height: 650 })
    await page.waitForFunction(() => {
      const frame = document.querySelector('.cc-image-canvas-frame').getBoundingClientRect()
      const vp = document.querySelector('.cc-image-viewport').getBoundingClientRect()
      return frame.width <= vp.width && frame.height <= vp.height && frame.height < 500
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForFunction((height) =>
      Math.abs(document.querySelector('.cc-image-canvas-frame').getBoundingClientRect().height - height) < 1, frame.height)
    await drop(3200, 1600)
    await box.waitFor()
    const overlay = await box.boundingBox()
    assert.ok(Math.abs(overlay.width - frame.width) < 2)
    assert.ok(Math.abs(overlay.height - frame.width / 2) < 2)
    assert.ok(Math.abs(overlay.y + overlay.height / 2 - frame.y - frame.height / 2) < 2)
    await shot(page, 'import-transform.png')
    const cx = overlay.x + overlay.width / 2
    const cy = overlay.y + overlay.height / 2
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + 30, cy + 18)
    await page.mouse.up()
    const moved = await box.boundingBox()
    assert.ok(Math.abs(moved.x - overlay.x - 30) < 2 && Math.abs(moved.y - overlay.y - 18) < 2)
    const handle = await editor.getByRole('button', { name: '缩放控制点', exact: true }).boundingBox()
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(handle.x - 50, handle.y - 25)
    await page.mouse.up()
    assert.ok((await box.boundingBox()).width < overlay.width - 40)
    await editor.getByRole('button', { name: '适应画布', exact: true }).click()
    assert.ok(Math.abs((await box.boundingBox()).width - overlay.width) < 2)
    await page.keyboard.press('Escape')
    await box.waitFor({ state: 'detached' })
    assert.equal(docRevision, 2)
    assert.equal(tileSeq, sent, 'cancelled placement must not start an upload')
    await page.locator('.cc-image-optionsbar').getByText('置入图片').click()
    await drop(3200, 1600, page.locator('.cc-image-dropzone'))
    await box.waitFor()
    await page.keyboard.press('Enter')
    await saved(3)
    assert.equal(docState.layers.length, 2)
    assert.deepEqual(docState.layers[1].pixel_bounds, { x: 0, y: 0, width: 1600, height: 800 })
    assert.equal(docState.layers[1].offset_y, 200)
    const source = docState.layers[1].transform_source
    assert.equal(source.scale_x, 0.5)
    assert.equal(source.scale_y, 0.5)
    assert.deepEqual(manifestStore.get(source.manifest_root_id).bounds, { x: 0, y: 0, width: 3200, height: 1600 })
    await page.getByRole('button', { name: '撤销本人操作' }).click()
    await saved(4)
    assert.equal(docState.layers.length, 1)
    await editor.getByRole('button', { name: '重做', exact: true }).click()
    await saved(5)
    assert.equal(docState.layers.length, 2)
    assert.deepEqual(docState.layers[1].transform_source, source)
    await drop(180, 240)
    await box.waitFor()
    await page.getByLabel('旋转角度', { exact: true }).first().fill('30')
    await page.locator('.cc-image-optionsbar').getByText('确认变换').click()
    await saved(6)
    assert.equal(docState.layers.length, 3)
    assert.ok(docState.layers[2].pixel_bounds.width > 180)
    const prior = tileSeq
    await editor.getByRole('button', { name: '自由变换', exact: true }).click()
    await editor.getByRole('button', { name: '原始大小' }).click()
    await page.locator('.cc-image-optionsbar').getByText('确认变换').click()
    await saved(7)
    assert.equal(tileSeq, prior)
    assert.equal(docState.layers[2].transform_source, undefined)
    assert.equal(docState.layers[2].pixel_bounds.width, 180)
    assert.equal(docState.layers[2].pixel_bounds.height, 240)
    // The old 4096px source clamp lost the right half of a reduction.
    await drop(8192, 320)
    await box.waitFor()
    await page.locator('.cc-image-optionsbar').getByLabel('缩放百分比').fill('5')
    await page.keyboard.press('Enter')
    await saved(8)
    const narrow = docState.layers[3]
    assert.equal(narrow.transform_source.pixel_bounds.width, 8192)
    assert.deepEqual(narrow.pixel_bounds, { x: 0, y: 0, width: 410, height: 16 })
    assert.equal(narrow.manifest_root_id, narrow.transform_source.manifest_root_id)
    const band = await page.evaluate(async ([x, y, w, h]) => {
      const { bytes } = await window.__imageEditorDebug.runExport({ format: 'png', quality: 1, outputWidth: 1600, outputHeight: 1200 })
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(w,h)
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image,x,y,w,h,0,0,w,h)
      image.close()
      const pixels = ctx.getImageData(0,0,w,h).data
      return { alpha: pixels.every((v,i) => i%4 !== 3 || v === 255), rightRed: pixels.at(-4) }
    }, [narrow.offset_x, narrow.offset_y, 410, 16])
    assert.ok(band.alpha && band.rightRed > 200, 'export samples the entire width of the transformed original')
    const cross = await page.evaluate(() => window.__imageEditorDebug.verifyCrossTileTransform())
    assert.equal(cross.maxAbsDiff, 0)
    const edge256 = await page.evaluate(() => window.__imageEditorDebug.verifyR26TileEdge256Transform())
    assert.equal(edge256.tileEdge, 256)
    assert.equal(edge256.uploadedTileEdge, 256)
    assert.ok(edge256.maxTileEdge <= 256)
    assert.deepEqual([docState.canvas.width, docState.canvas.height], [1600, 1200])
    // Commit a non-destructive crop from inside the frame, then check the
    // persisted origin and undo with an unchanged original pixel manifest.
    await page.keyboard.press('c')
    const crop = page.locator('.cc-image-crop-box')
    const bar = page.locator('.cc-image-optionsbar')
    await bar.getByLabel('裁切比例').click()
    await page.getByRole('option', { name: '宽 × 高 × 分辨率' }).click()
    await bar.getByLabel('裁切宽度').fill('960')
    await bar.getByLabel('裁切高度').fill('720')
    const originalPpi = docState.canvas.ppi
    await bar.getByLabel('分辨率', { exact: true }).fill('360')
    await shot(page, 'crop-pixels.png')
    await crop.click()
    await page.keyboard.press('Shift+ArrowRight')
    await crop.dblclick()
    await saved(9)
    assert.deepEqual([docState.canvas.width, docState.canvas.height], [960, 720])
    assert.equal(docState.layers[0].offset_x, 10)
    assert.equal(docState.canvas.ppi, 360)
    await editor.getByRole('button', { name: '撤销本人操作' }).click()
    await saved(10)
    assert.equal(docState.canvas.ppi, originalPpi)
    assert.deepEqual([docState.canvas.width, docState.canvas.height], [1600, 1200])
    assert.equal(docState.layers[0].offset_x, 0)
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
    console.log('PASS import: first canvas, fit, external drop, cancel, dialog, confirm, undo/redo, rotation, source restore, wide reduction', { docRevision, tileSeq, cross, edge256 })
    return
  }

  // Verify computed v6 tokens & zero backdrop-filter across entire editor DOM
  const styleAudit = await page.evaluate(() => {
    const editor = document.querySelector('.cc-image-editor')
    const topbar = document.querySelector('.cc-image-topbar')
    const primaryBtn = document.querySelector('.cc-image-empty-card .btn-primary')
    const all = [editor, ...editor.querySelectorAll('*')]
    let backdropHits = 0
    for (const el of all) {
      const cs = getComputedStyle(el)
      if (cs.backdropFilter && cs.backdropFilter !== 'none') backdropHits += 1
    }
    return {
      editorBg: getComputedStyle(editor).backgroundColor,
      topbarBg: getComputedStyle(topbar).backgroundColor,
      primaryBg: getComputedStyle(primaryBtn).backgroundColor,
      backdropHits,
    }
  })
  assert.equal(styleAudit.editorBg, 'rgb(11, 11, 12)')
  assert.equal(styleAudit.topbarBg, 'rgb(21, 21, 22)')
  assert.equal(styleAudit.primaryBg, 'rgb(244, 244, 245)')
  assert.equal(styleAudit.backdropHits, 0)
  report.checks.visualComputedTokens = styleAudit

  // Verify shortcut isolation
  const beforeCanvasPosts = canvasCommandPosts.length
  await page.locator('.cc-image-editor').click({ position: { x: 120, y: 120 } })
  await page.keyboard.press('h')
  await page.keyboard.press('t')
  await page.keyboard.press('i')
  await page.keyboard.press('v')
  assert.equal(canvasCommandPosts.length, beforeCanvasPosts)
  report.checks.shortcutIsolation = { passed: true }

  // Add layers via real UI (strict wire validation enforces { expected, operations }!)
  await page.getByRole('button', { name: '新建空白图层' }).click()
  await page.waitForTimeout(150)
  await page.locator('.cc-image-layer-foot button[aria-label^="新建图层（按住"]').click({ modifiers: ['Alt'] })
  await page.locator('[role="dialog"][aria-label="新建图层"]').waitFor()
  await page.locator('[role="dialog"][aria-label="新建图层"] button[role="combobox"]').click()
  await page.locator('.cc-darkroom-select-option[data-value="soft_light"]').click()
  await page.getByRole('checkbox', { name: '填充柔光中性色（50% 灰）' }).check()
  await page.getByRole('button', { name: '创建图层' }).click()
  await page.waitForTimeout(250)
  assert.ok(strictCommandValidations >= 2, `Expected >= 2 strict OpenAPI commands, got ${strictCommandValidations}`)
  report.checks.strictWireCommandValidation = { validatedCount: strictCommandValidations }

  // ── 3. Responsive Locked Layout 01 verification (1440 / 1280 / 1024px) ──
  const agentToggle = page.locator('.cc-image-topbar button[aria-label="切换助手面板"]')
  await agentToggle.click()
  await page.waitForTimeout(150)

  const layout1440 = await page.evaluate(() => window.__imageEditorDebug.getLayout())
  assert.equal(layout1440.tier, 'wide')
  assert.equal(layout1440.toolRailWidth, 40)
  assert.equal(layout1440.dockWidth, 312)
  assert.equal(layout1440.agentWidth, 392)
  assert.ok(layout1440.viewportWidth >= 520)
  await shot(page, '01-editor-1440.png')

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.waitForTimeout(150)
  const layout1280 = await page.evaluate(() => window.__imageEditorDebug.getLayout())
  assert.equal(layout1280.tier, 'medium')
  assert.equal(layout1280.toolRailWidth, 36)
  assert.equal(layout1280.dockWidth, 256)
  assert.equal(layout1280.agentWidth, 368)
  assert.ok(layout1280.viewportWidth >= 520)
  await shot(page, '02-editor-1280-agent.png')

  await page.setViewportSize({ width: 1024, height: 768 })
  await page.waitForTimeout(150)
  const layout1024 = await page.evaluate(() => window.__imageEditorDebug.getLayout())
  assert.equal(layout1024.tier, 'narrow')
  assert.equal(layout1024.toolRailWidth, 36)
  assert.equal(layout1024.dockAutoCollapsed, true)
  assert.ok(layout1024.viewportWidth >= 520)
  const capsuleStyle = await page.evaluate(() => {
    const cap = document.querySelector('.cc-image-collapsed-capsule')
    return {
      text: cap?.textContent ?? '',
      bg: cap ? getComputedStyle(cap).backgroundColor : '',
    }
  })
  assert.match(capsuleStyle.text, /图层与属性 · 已收纳/)
  assert.equal(capsuleStyle.bg, 'rgb(27, 27, 29)')
  await shot(page, '03-editor-1024-narrow.png')

  await page.locator('.cc-image-collapsed-capsule').click()
  await page.waitForTimeout(120)
  const layout1024Switched = await page.evaluate(() => window.__imageEditorDebug.getLayout())
  assert.equal(layout1024Switched.dockWidth, 280)
  assert.equal(layout1024Switched.agentParked, true)
  assert.equal(layout1024Switched.toolRailWidth, 36)
  assert.ok(layout1024Switched.viewportWidth >= 520)
  report.checks.responsiveLayouts = { layout1440, layout1280, layout1024, layout1024Switched }

  // Restore 1440×900 and close AgentPanel for GPU verification
  await page.setViewportSize({ width: 1440, height: 900 })
  await agentToggle.click()
  await page.waitForTimeout(150)

  // ── 4. B2: Zero WebGPU validation errors + Exact RGBA pixel readback (red / 2-layer / nested isolated group) ──
  const b2Gpu = await page.evaluate(() => window.__imageEditorDebug.verifyGpuValidationAndPixels())
  assert.deepEqual(b2Gpu.validationErrors, [], `WebGPU validation errors: ${b2Gpu.validationErrors.join(' | ')}`)
  assert.deepEqual(b2Gpu.redPixelViewport, [255, 0, 0, 255], `Viewport red pixel mismatch: ${b2Gpu.redPixelViewport}`)
  assert.deepEqual(b2Gpu.redPixelExport, [255, 0, 0, 255], `Export red pixel mismatch: ${b2Gpu.redPixelExport}`)
  assert.equal(b2Gpu.twoLayerMaxAbsDiffViewport, 0)
  assert.equal(b2Gpu.twoLayerMaxAbsDiffExport, 0)
  assert.equal(b2Gpu.isolatedGroupMaxAbsDiffViewport, 0)
  assert.equal(b2Gpu.isolatedGroupMaxAbsDiffExport, 0)
  report.checks.b2GpuValidationAndPixels = b2Gpu

  // ── 5. B7: Real belowCache hit + local scissor update + bottom-layer invalidation + full pool accounting ──
  const b7Cache = await page.evaluate(() => window.__imageEditorDebug.verifyBelowCacheAndScissor())
  assert.ok(b7Cache.hitsAfterTopEdit >= 1, `Expected belowCache hit >= 1, got ${b7Cache.hitsAfterTopEdit}`)
  assert.ok(b7Cache.partialUpdatesAfterTopEdit >= 1, `Expected partial scissor update >= 1, got ${b7Cache.partialUpdatesAfterTopEdit}`)
  assert.equal(b7Cache.topEditMaxAbsDiff, 0)
  assert.ok(b7Cache.missesAfterBottomEdit >= 1, `Expected belowCache invalidation miss >= 1, got ${b7Cache.missesAfterBottomEdit}`)
  assert.equal(b7Cache.bottomEditMaxAbsDiff, 0)
  assert.ok(b7Cache.peakPoolBytes > 0)
  report.checks.b7BelowCacheAndScissor = b7Cache

  // ── 6. B5: Low-tier (192 MiB) striped export of 8192x8192 256-unique-tile (256 MiB) image + strict missing-tile abort ──
  const b5LowTier = await page.evaluate(() => window.__imageEditorDebug.verifyLowTierStripExportAndStrictAbort())
  assert.equal(b5LowTier.totalUniqueTileBytes, 256 * 1024 * 1024)
  assert.equal(b5LowTier.poolLimitBytes, 192 * 1024 * 1024)
  assert.ok(
    b5LowTier.peakPoolBytes <= b5LowTier.poolLimitBytes,
    `Peak pool ${b5LowTier.peakPoolBytes} exceeded Low-tier cap ${b5LowTier.poolLimitBytes}`,
  )
  assert.equal(b5LowTier.firstStripMaxAbsDiff, 0)
  assert.equal(b5LowTier.middleBoundaryStripMaxAbsDiff, 0)
  assert.equal(b5LowTier.lastStripMaxAbsDiff, 0)
  assert.equal(b5LowTier.missingTileAborted, true, 'Missing tile during export MUST throw and abort')
  report.checks.b5LowTierStripExport = b5LowTier

  // ── 6b. R2-4 / R2-5 / R2-6 Real Chrome Metal Checks ──
  const r24LowMulti = await page.evaluate(() => window.__imageEditorDebug.verifyR24LowTierMultiLayerScaledPreview())
  console.log('Scaled preview', r24LowMulti)
  assert.equal(r24LowMulti.poolLimitBytes, 192 * 1024 * 1024)
  assert.ok(
    r24LowMulti.peakPoolBytes <= r24LowMulti.poolLimitBytes,
    `R2-4 peak pool ${r24LowMulti.peakPoolBytes} exceeded Low cap ${r24LowMulti.poolLimitBytes}`,
  )
  assert.ok(r24LowMulti.firstStripMaxAbsDiff <= 2, `R2-4 pixel diff too large: ${r24LowMulti.firstStripMaxAbsDiff}`)
  assert.equal(r24LowMulti.previewWidth, 1600)
  assert.equal(r24LowMulti.previewHeight, 1600)
  assert.ok(r24LowMulti.previewNonTransparentPixels > 0)
  assert.equal(r24LowMulti.wide32x8Width, 32)
  assert.equal(r24LowMulti.wide32x8Height, 8)
  assert.equal(r24LowMulti.wide32x8NonTransparentPixels, 32 * 8)
  assert.equal(r24LowMulti.wide32x8MaxAbsDiff, 0, `R2-4 20000x5000->32x8 diff: ${r24LowMulti.wide32x8MaxAbsDiff}`)
  assert.equal(r24LowMulti.wide2x1NonTransparentPixels, 2)
  assert.equal(r24LowMulti.wide2x1MaxAbsDiff, 0, `R2-4 20000x5000->2x1 intra-layer chunking diff: ${r24LowMulti.wide2x1MaxAbsDiff}`)
  report.checks.r24LowTierMultiLayerScaledPreview = r24LowMulti

  const r25FailLeak = await page.evaluate(() => window.__imageEditorDebug.verifyR25FailureRecoveryZeroLeak())
  assert.equal(r25FailLeak.parallelFailureRejected, true)
  assert.equal(r25FailLeak.pinnedBytesAfterParallelFailure, 0, 'Delayed sibling tile must NOT remain pinned after failure')
  assert.equal(r25FailLeak.nestedGroupsRejected, true)
  assert.equal(r25FailLeak.scratchBytesAfterFailure, 0, 'Nested isolated group failure must leave scratch === 0')
  assert.equal(r25FailLeak.bufferBytesAfterFailure, 0, 'Nested isolated group failure must leave buffers === 0')
  assert.deepEqual(r25FailLeak.retryRedPixel, [255, 0, 0, 255], 'Same device must render cleanly after allocation failure')
  assert.deepEqual(r25FailLeak.validationErrors, [])
  report.checks.r25FailureRecoveryZeroLeak = r25FailLeak

  const r26Edge256 = await page.evaluate(() => window.__imageEditorDebug.verifyR26TileEdge256Transform())
  assert.equal(r26Edge256.tileEdge, 256)
  assert.equal(r26Edge256.uploadedTileEdge, 256)
  assert.ok(r26Edge256.maxTileEdge <= 256)
  report.checks.r26TileEdge256Transform = r26Edge256

  // ── 7. Three-tier real pool byte budgets + Cross-tile transform + Cross-mip invalidation + device.lost OPFS rebuild ──
  const tierSwitch = await page.evaluate(() => {
    window.__imageEditorDebug.setPreference('low')
    const low = window.__imageEditorDebug.getTelemetry()
    window.__imageEditorDebug.setPreference('high')
    const high = window.__imageEditorDebug.getTelemetry()
    window.__imageEditorDebug.setPreference('auto')
    const auto = window.__imageEditorDebug.getTelemetry()
    return { low, high, auto }
  })
  assert.equal(tierSwitch.low.tier, 'low')
  assert.equal(tierSwitch.low.poolLimitBytes, 192 * 1024 * 1024)
  assert.equal(tierSwitch.high.tier, 'high')
  assert.ok(tierSwitch.high.poolLimitBytes >= 768 * 1024 * 1024)
  report.checks.tierSwitch = {
    lowLimitMiB: tierSwitch.low.poolLimitBytes / (1024 * 1024),
    highLimitMiB: tierSwitch.high.poolLimitBytes / (1024 * 1024),
    autoTier: tierSwitch.auto.tier,
  }

  const xform = await page.evaluate(() => window.__imageEditorDebug.verifyCrossTileTransform())
  assert.equal(xform.maxAbsDiff, 0)
  const crossMip = await page.evaluate(() => window.__imageEditorDebug.verifyCrossMipInvalidation())
  assert.equal(crossMip.maxAbsDiff, 0)
  assert.deepEqual(crossMip.scaledBoundary, [0, 0, 0, 0, 40, 190, 90, 255])
  const lossRebuild = await page.evaluate(() => window.__imageEditorDebug.verifyOpfsDeviceLossRebuild())
  assert.equal(lossRebuild.maxAbsDiff, 0)
  assert.equal(lossRebuild.staleEpochRejected, true)
  assert.ok(lossRebuild.opfsRecovered >= 1)
  report.checks.gpuZeroDiff = {
    crossTileTransform: xform.maxAbsDiff,
    crossMipInvalidation: crossMip.maxAbsDiff,
    deviceLossOpfsRebuild: lossRebuild,
  }

  // ── 8. B9: Real-Compositor Lossless Export Decoded-RGBA Zero-Diff, Real 320 MiB 104MP Early-Abort, In-Worker OOM Failure & Same-Doc Retry ──
  const b9Lossless = await page.evaluate(() => window.__imageEditorDebug.verifyRealCompositorLosslessExport())
  assert.equal(b9Lossless.decodedPairMaxAbsDiff, 0)
  assert.equal(b9Lossless.decodedVsGpuMaxAbsDiff, 0)
  assert.equal(b9Lossless.transparentRgbPreserved, true)

  if (process.env.I1_GPU_ONLY === '1') {
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
    console.log('PASS GPU', JSON.stringify({ ...report.checks, b9Lossless }))
    return
  }

  const b9ExportTests = await page.evaluate(async () => {
    const run = (opts) => window.__imageEditorDebug.runExport(opts)
    const revBefore = window.__imageEditorDebug.getSessionRevision()

    // (a) Real production 320 MiB (335,544,320 B) ceiling on 104MP (10240x10240) high-entropy PNG!
    // Uses exact default EXPORT_MAX_BYTES = 320 MiB with NO lowered cap.
    let abort104Code = null
    let abort104Bands = 0
    const rowStride = 10240 * 4
    const noiseBand = new Uint8Array(rowStride * 64)
    let seed = 0x12345678
    for (let i = 0; i < noiseBand.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      noiseBand[i] = seed & 255
      noiseBand[i + 1] = (seed >>> 8) & 255
      noiseBand[i + 2] = (seed >>> 16) & 255
      noiseBand[i + 3] = (seed >>> 24) & 255
    }
    const tAbort0 = performance.now()
    try {
      await run({
        outputWidth: 10240,
        outputHeight: 10240,
        format: 'png',
        quality: 100,
        // Notice: maxBytes OMITTED -> uses real production EXPORT_MAX_BYTES = 320 * 1024 * 1024!
        readBand: async (y, rows) => {
          abort104Bands += 1
          // Mutate band deterministically per y so zlib cannot match earlier bands!
          const copy = new Uint8Array(rowStride * rows)
          const salt = ((y * 2654435761) >>> 0) & 255
          for (let k = 0; k < copy.length; k++) {
            copy[k] = noiseBand[k] ^ ((salt + (k & 31)) & 255)
          }
          return copy
        },
      })
    } catch (err) {
      abort104Code = err?.code ?? err?.message ?? 'unknown'
    }
    const abort104DurationMs = performance.now() - tAbort0

    // (b) Genuine in-Worker OOM failure (thrown INSIDE exportWorker.ts!) + same-document retry!
    const W = 256
    const H = 256
    const makeBand = (y, rows) => {
      const out = new Uint8Array(W * rows * 4)
      for (let r = 0; r < rows; r++) {
        for (let x = 0; x < W; x++) {
          const i = (r * W + x) * 4
          out[i] = (x * 7) & 255
          out[i + 1] = ((y + r) * 5) & 255
          out[i + 2] = ((x ^ (y + r)) * 3) & 255
          out[i + 3] = x < 64 ? 128 : 255
        }
      }
      return Promise.resolve(out)
    }

    let workerOomCode = null
    let workerOomMsg = ''
    try {
      await run({
        outputWidth: W,
        outputHeight: H,
        format: 'jpeg',
        quality: 90,
        matteColor: '#ffffff',
        simulateWorkerFailure: 'oom',
        readBand: makeBand,
      })
    } catch (err) {
      workerOomCode = err?.code ?? 'unknown'
      workerOomMsg = err?.message ?? ''
    }
    const revAfterOom = window.__imageEditorDebug.getSessionRevision()

    // (c) Same-document retry after Worker OOM: scaled JPEG with matte + WebP SIMD + WebP non-SIMD!
    const retryJpg = await run({
      outputWidth: 128,
      outputHeight: 128,
      format: 'jpeg',
      quality: 88,
      matteColor: '#ffffff',
      readBand: (y, rows) => {
        const out = new Uint8Array(128 * rows * 4)
        for (let i = 0; i < out.length; i += 4) {
          out[i] = 180
          out[i + 1] = 120
          out[i + 2] = (y + i) & 255
          out[i + 3] = 200
        }
        return Promise.resolve(out)
      },
    })
    const webpSimd = await run({
      outputWidth: W,
      outputHeight: H,
      format: 'webp',
      quality: 88,
      readBand: makeBand,
    })
    const webpNoSimd = await run({
      outputWidth: W,
      outputHeight: H,
      format: 'webp',
      quality: 88,
      forceNoSimd: true,
      readBand: makeBand,
    })

    const headHex = (bytes, n = 12) =>
      [...bytes.slice(0, n)].map((b) => b.toString(16).padStart(2, '0')).join('')

    return {
      revBefore,
      revAfterOom,
      productionLimitBytes: 320 * 1024 * 1024,
      abort104Code,
      abort104Bands,
      abort104DurationMs,
      workerOomCode,
      workerOomMsg,
      retryJpgBytes: retryJpg.bytes.length,
      retryJpgHead: headHex(retryJpg.bytes, 3),
      webpSimdBytes: webpSimd.bytes.length,
      webpSimdHead: headHex(webpSimd.bytes, 12),
      webpSimdUsed: webpSimd.usedSimd,
      webpNoSimdBytes: webpNoSimd.bytes.length,
      webpNoSimdHead: headHex(webpNoSimd.bytes, 12),
      webpNoSimdUsed: webpNoSimd.usedSimd,
    }
  })

  assert.equal(b9ExportTests.abort104Code, 'size_limit', `Expected size_limit at 320 MiB, got ${b9ExportTests.abort104Code}`)
  assert.ok(b9ExportTests.abort104Bands < 160, `Expected early abort < 160 bands, got ${b9ExportTests.abort104Bands}`)
  assert.equal(b9ExportTests.workerOomCode, 'oom', `Expected in-worker OOM code 'oom', got ${b9ExportTests.workerOomCode}`)
  assert.equal(b9ExportTests.revAfterOom, b9ExportTests.revBefore, 'Document revision must stay unchanged after export OOM')
  assert.equal(b9ExportTests.retryJpgHead, 'ffd8ff')
  assert.equal(b9ExportTests.webpSimdHead.slice(0, 8), '52494646')
  assert.equal(b9ExportTests.webpSimdHead.slice(16, 24), '57454250')
  assert.equal(b9ExportTests.webpNoSimdHead.slice(0, 8), '52494646')
  assert.equal(b9ExportTests.webpNoSimdHead.slice(16, 24), '57454250')
  assert.equal(b9ExportTests.webpNoSimdUsed, false)

  assert.ok(allWasmResponses.length >= 3, `Expected >= 3 real WASM requests, got ${allWasmResponses.length}`)
  for (const w of allWasmResponses) {
    assert.equal(w.status, 200)
    assert.match(w.contentType, /application\/wasm/i)
  }
  report.checks.b9ExportAndProductionWasm = {
    losslessCompositorExport: b9Lossless,
    ...b9ExportTests,
    wasmResponses: allWasmResponses.map((w) => ({
      path: new URL(w.url).pathname,
      status: w.status,
      contentType: w.contentType,
    })),
  }

  // Open Export Modal screenshot capture
  await page.locator('.cc-image-topbar .btn-primary').click()
  await page.locator('[role="dialog"][aria-label="导出图像文档"]').waitFor()
  await shot(page, '05-export-modal.png')
  await page.locator('[role="dialog"][aria-label="导出图像文档"] button[aria-label="关闭"]').click()

  // Open History Drawer screenshot capture & revision verification
  await page.locator('.cc-image-topbar button[aria-label="历史版本"]').click()
  await page.locator('.cc-image-drawer .cc-image-history-item').first().waitFor()
  const historyItemCount = await page.locator('.cc-image-drawer .cc-image-history-item').count()
  assert.ok(historyItemCount >= 2, `Expected >= 2 history revisions, got ${historyItemCount}`)
  await shot(page, '06-history-drawer.png')
  await page.locator('.cc-image-drawer button[aria-label="关闭历史版本"]').click()
  await page.locator('.cc-image-drawer').waitFor({ state: 'detached' })

  // ── 9. B4: Real Tab-Scoped OPFS Recovery Across Full Page Reload + Genuine Two-Tab Isolation ──
  const targetLayerID = docState.layers[0].id
  const revBeforeOpfs = docRevision
  const staged = await page.evaluate(
    (lid) => window.__imageEditorDebug.stageUncommittedOpfsEdit(lid, [255, 64, 32, 255]),
    targetLayerID,
  )
  assert.equal(staged.dirtyCount, 1)

  // Open a SECOND real browser tab via window.open (same-origin WITH opener -> Chrome clones sessionStorage!)
  // R2-2: MUST detect live opener / Web Lock collision and derive a distinct tabSessionID & 0 dirty entries!
  const [openerChild] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate(() => {
      window.open(window.location.href, '_blank')
    }),
  ])
  openerChild.setDefaultTimeout(20_000)
  await openerChild.waitForLoadState('networkidle')
  await openerChild.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
  await openerChild.locator('.cc-image-editor').waitFor()
  await openerChild.waitForFunction(() => Boolean(window.__imageEditorDebug && window.__imageEditorDebug.getGpuMode() !== 'initializing'))
  const openerChildCheck = await openerChild.evaluate(async () => ({
    hasOpener: window.opener !== null,
    directResolvedID: window.__imageEditorDebug.resolveTabSessionIDDirect(),
    dirty: await window.__imageEditorDebug.listOpfsDirtyForCurrentTab(),
  }))
  assert.equal(openerChildCheck.hasOpener, true, 'Popup child window must have a live same-origin window.opener')
  assert.notEqual(
    openerChildCheck.directResolvedID,
    staged.tabSessionID,
    'R2-2: same-origin window.open child must NOT reuse opener tabSessionID',
  )
  assert.notEqual(
    openerChildCheck.dirty.tabSessionID,
    staged.tabSessionID,
    'R2-2: opener child session must use an isolated tabSessionID',
  )
  assert.equal(openerChildCheck.dirty.count, 0, 'R2-2: opener child must NOT see or steal Tab 1 OPFS dirty tiles')
  assert.equal(docRevision, revBeforeOpfs, 'R2-2: opener child must NOT commit Tab 1 OPFS tiles')
  await openerChild.close()

  // Also open an independent new tab (no opener) -> MUST stay isolated!
  const page2 = await context.newPage()
  page2.setDefaultTimeout(20_000)
  await page2.goto(`${baseURL}/creative/canvases/qa`, { waitUntil: 'networkidle' })
  await page2.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
  await page2.locator('.cc-image-editor').waitFor()
  await page2.waitForFunction(() => Boolean(window.__imageEditorDebug && window.__imageEditorDebug.getGpuMode() !== 'initializing'))
  const tab2Check = await page2.evaluate(() => window.__imageEditorDebug.listOpfsDirtyForCurrentTab())
  assert.notEqual(tab2Check.tabSessionID, staged.tabSessionID, 'Tab 2 must get a distinct sessionStorage tabSessionID')
  assert.equal(tab2Check.count, 0, 'Tab 2 must NOT see or steal Tab 1 uncommitted OPFS dirty tiles')
  assert.equal(docRevision, revBeforeOpfs, 'Tab 2 must NOT commit Tab 1 OPFS tiles')
  await page2.close()

  // Full page.reload() on Tab 1 -> MUST keep exact tabSessionID, auto-recover & commit OPFS dirty edit, then clean OPFS after ACK!
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
  await page.locator('.cc-image-editor').waitFor()
  await page.waitForFunction(
    (prevRev) => {
      const dbg = window.__imageEditorDebug
      if (!dbg) return false
      const rev = Number(dbg.getSessionRevision() ?? 0)
      return rev > prevRev
    },
    revBeforeOpfs,
  )
  const afterReloadTab1 = await page.evaluate(async () => ({
    tabSessionID: window.__imageEditorDebug.getTabSessionID(),
    summary: window.__imageEditorDebug.getSessionSummary(),
    opfsAfterAck: await window.__imageEditorDebug.listOpfsDirtyForCurrentTab(),
  }))
  assert.equal(afterReloadTab1.tabSessionID, staged.tabSessionID, 'Same tab must preserve tabSessionID across reload')
  assert.ok(Number(afterReloadTab1.summary.revision) > revBeforeOpfs, 'Reloaded same tab must auto-commit recovered OPFS edit')
  assert.match(afterReloadTab1.summary.notice ?? '', /从本地 OPFS 恢复/)
  assert.equal(afterReloadTab1.opfsAfterAck.count, 0, 'OPFS entry must be deleted ONLY after server ACK')
  report.checks.b4OpfsReloadAndTwoTabIsolation = {
    tab1SessionID: staged.tabSessionID,
    openerChildSessionID: openerChildCheck.dirty.tabSessionID,
    openerChildHasOpener: openerChildCheck.hasOpener,
    openerChildDirtyCount: openerChildCheck.dirty.count,
    tab2SessionID: tab2Check.tabSessionID,
    tab2DirtyCount: tab2Check.count,
    reloadedTab1SessionID: afterReloadTab1.tabSessionID,
    revisionBefore: revBeforeOpfs,
    revisionAfterAutoRecovery: Number(afterReloadTab1.summary.revision),
    opfsCountAfterAck: afterReloadTab1.opfsAfterAck.count,
  }

  // Close doc_img_1 back to canvas cleanly before running B8 real multi-tile I0 fixtures!
  await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
  await page.locator('.cc-image-editor').waitFor({ state: 'detached' })

  await runViewportBenchmarks(page)
}

// This measures the Layers panel only, independently of HD canvas readiness.
async function runThumbnailBenchmark(page) {
  // Measure at the first ready animation frame inside the page. Playwright
  // selector polling alone can overstate a warm hit by hundreds of ms.
  const open = () =>
    page.locator('.react-flow__node[data-id="node_bench_67mp"]').evaluate(
      (el) =>
        new Promise((resolve, reject) => {
          const start = performance.now()
          let mounted = 0
          const tick = () => {
            const now = performance.now()
            if (now - start > 40000) return reject(new Error('thumbnail panel did not settle in 40s'))
            const list = document.querySelector('.cc-image-layer-list')
            if (list?.querySelector('[data-layer-id]')) {
              if (!mounted) mounted = now
              const box = list.getBoundingClientRect()
              const visible = [...list.querySelectorAll('.cc-image-layer-thumb canvas')].filter((c) => {
                const r = c.getBoundingClientRect()
                return r.top < box.bottom && r.bottom > box.top
              })
              if (visible.length && visible.every((c) => c.dataset.ready === 'true')) {
                return resolve({
                  ms: Math.round(now - start),
                  panelMs: Math.round(now - mounted),
                  faces: visible.length,
                  renders: visible.filter((c) => c.dataset.source === 'render').length,
                  disk: visible.filter((c) => c.dataset.source === 'disk').length,
                })
              }
            }
            requestAnimationFrame(tick)
          }
          el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
          requestAnimationFrame(tick)
        }),
      undefined,
      { timeout: 45000 },
    )
  const cold = await open()
  console.log('Uncached 67MP / 20 layers', cold)
  assert.ok(cold.renders > 0)
  await shot(page, 'thumbnail-cold.png')
  const warm = []
  for (let i = 0; i < 3; i++) {
    // Reload the whole app, not just the panel: no in-memory session survives.
    await page.reload({ waitUntil: 'domcontentloaded' })
    const result = await open()
    console.log('Reopen', i + 1, result)
    assert.equal(result.faces, cold.faces)
    assert.equal(result.renders, 0)
    warm.push(result)
  }
  await shot(page, 'thumbnail-warm.png')
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(consoleErrors, [])
  if (screenshotDir)
    writeFileSync(join(screenshotDir, 'thumbnail-benchmark.json'), JSON.stringify({ cold, warm }))
}

// Use real pointer events, a complete page reload and the same account's OPFS.
// Camera sweeps and a time-to-first-frame check both miss the idle preview race.
async function runMoveReopen(page, canvasDoc) {
  const stats = () => ({ ...traffic })
  const diff = (before) => Object.fromEntries(Object.entries(traffic).map(([key, n]) => [key, n - before[key]]))
  const open = async (onReady) => {
    const start = stats()
    await page.locator('.react-flow__node[data-id="node_bench_67mp"]').evaluate((node) =>
      node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    if (onReady) {
      await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu' &&
        document.querySelector('.cc-image-selection polygon') && document.querySelector('.cc-image-canvas-frame'))
      await onReady()
    }
    await page.waitForFunction(() => {
      const t = window.__imageEditorDebug?.getTelemetry()
      return t?.previewMode === 'hd' && t.inFlightTiles === 0
    }, null, { timeout: 60_000 })
    const opened = diff(start)
    console.log('Open to HD', opened)
    return opened
  }
  // Sample the interior, clear of the selection outline and controls.
  const pixels = async () => {
    const box = await page.locator('.cc-image-canvas-frame').boundingBox()
    const clip = { x: Math.round(box.x + box.width / 2 - 80), y: Math.round(box.y + box.height / 2 - 80),
      width: 160, height: 160 }
    return createHash('sha256').update(await page.screenshot({ clip })).digest('hex')
  }
  const drag = async (original) => {
    const frame = await page.locator('.cc-image-canvas-frame').boundingBox()
    const x = Math.round(frame.x + frame.width * 0.80)
    const y = Math.round(frame.y + frame.height * 0.5)
    await page.mouse.move(x, y)
    const submitted = await page.evaluateHandle(() => {
      const proto = GPUDevice.prototype
      const encode = proto.createCommandEncoder
      let frames = 0
      proto.createCommandEncoder = function (desc) {
        if (desc?.label === 'viewport-present') frames++
        return encode.call(this, desc)
      }
      return () => { proto.createCommandEncoder = encode; return frames }
    })
    const start = stats()
    const pending = await page.evaluate(() => window.__imageEditorDebug.getTelemetry().inFlightTiles)
    const now = performance.now()
    await page.mouse.down()
    await page.mouse.move(x + 12, y)
    await page.waitForFunction(() => Number(document.querySelector('input[aria-label="偏移 X"]')?.value) > 0)
    const first = Math.round(performance.now() - now)
    await page.mouse.move(x + 72, y, { steps: 24 })
    const frames = await submitted.evaluate((finish) => finish())
    const moved = diff(start)
    console.log('Drag', { pending, first, frames, ...moved })
    assert.ok(frames >= 18, 'too few canvas presentations over 24 pointer steps')
    assert.notEqual(await pixels(), original, 'the layer pixels must move before pointer-up')
    await page.mouse.move(x, y)
    await page.mouse.up()
    return { first, ...moved }
  }
  await open()
  const original = await pixels()
  await page.waitForTimeout(700)
  await page.reload({ waitUntil: 'domcontentloaded' })
  const reopened = await open()
  assert.equal(await pixels(), original, 'fitted view changed across a full reload')
  const start = stats()
  await page.waitForTimeout(2130)
  const idle = diff(start)
  console.log('Idle', idle)
  const moved = await drag(original)
  await page.waitForTimeout(900)
  assert.equal(await pixels(), original, 'the layer must return to its starting pixels')
  console.log('Idle + drag + settle', diff(start))
  assert.equal(idle.tickets, 0, 'a saved preview at head must not re-read full-resolution tiles')
  assert.equal(idle.publishes, 0)
  assert.ok(moved.ids <= 1 && moved.reads <= 1, 'only the top pixel is needed to pick this opaque layer')
  assert.equal(reopened.reads, 0, 'identical fitted view should re-use cached pixels')
  assert.equal(reopened.tickets, 0)

  // A second reopen begins the gesture as soon as the tool becomes ready.
  await page.reload({ waitUntil: 'domcontentloaded' })
  const immediate = await open(() => drag(original))
  assert.ok(immediate.ids <= 1 && immediate.reads <= 1)
  assert.equal(await pixels(), original)

  // Stale card: hold a real Worker HTTP response until the gesture cancels it.
  // Picking must still work, then the unchanged revision must publish exactly once.
  canvasDoc.nodes.find((n) => n.id === 'node_bench_67mp').document_summary.image.preview_revision = '1'
  await page.reload({ waitUntil: 'domcontentloaded' })
  await open()
  const probe = { started: Promise.withResolvers(), closed: Promise.withResolvers() }
  holdPreviewRead = probe
  await Promise.race([probe.started.promise, page.waitForTimeout(9000).then(() => assert.fail('preview never started'))])
  const published = page.waitForRequest((req) => new URL(req.url()).pathname.endsWith('/image-preview'), { timeout: 30_000 })
  const interrupted = await drag(original)
  assert.ok(await probe.closed.promise, 'pressing on the canvas must cancel the background download')
  assert.ok(interrupted.first < 1000, 'picking was blocked by the 5-second tile read')
  const publication = await published.catch(async (error) => {
    console.log('Missing publication', stats(), await page.locator('.cc-image-editor').innerText(), consoleErrors)
    throw error
  })
  assert.equal(publication.postDataJSON().payload.rendered_revision, '2')
  await page.waitForTimeout(2300)
  assert.equal(traffic.publishes, 1)
  console.log('PASS interrupted stale preview and resumed after pointer release')
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(consoleErrors, [])
}

// Drive real editor handlers with a captured mouse. After pointerdown, feed
// a fixed point sequence from the page to exclude Playwright IPC jitter. GPU
// completions are measured asynchronously and never gate the next event.
// Exercise the production tool handlers. Use a real pointerdown (capture),
// then inject one coalesced movement per display opportunity as in I3.
async function adjustmentBench(page, tag) {
  const rows = []
  const timing = { tag, browser:browser.version(), tier:process.env.I3_TIER, rows,
    previewReady: Boolean(process.env.I4_PREVIEW_READY) }
  const persist = () => {
    if (screenshotDir) writeFileSync(join(screenshotDir, tag + '-adjustments.json'), JSON.stringify(timing, null, 2))
  }
  const telemetry = () => page.evaluate(() => window.__imageEditorDebug.getTelemetry())
  const close = async () => {
    await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
    await page.locator('.cc-image-editor').waitFor({state:'detached'})
  }
  const settle = async () => {
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    await page.waitForFunction(() => {
      const t = window.__imageEditorDebug.getTelemetry()
      return t?.previewMode === 'hd' && t.residentTiles > 0 && t.inFlightTiles === 0
    }, undefined, { timeout: 60_000 })
  }
  const open = async key => {
    // Observe the first visible frame inside the browser, as in the I3
    // benchmark. Record the Playwright round trip separately.
    timing[key] = await page.locator('.react-flow__node[data-id="' + tag + '"]').evaluate(async el => {
      window.__benchOpened = performance.now()
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles:true }))
      const deadline = window.__benchOpened + 5000
      do {
        await new Promise(requestAnimationFrame)
        const tel = window.__imageEditorDebug?.getTelemetry()
        if (document.querySelector('.cc-image-editor') && tel?.coldFirstVisibleMs != null && tel.previewMode !== 'empty') {
          return { engineMs:tel.coldFirstVisibleMs, openToVisibleMs:performance.now() - window.__benchOpened,
            mode:tel.previewMode, tier:tel.tier }
        }
      } while (performance.now() < deadline)
      throw new Error('No visible frame')
    })
    await page.waitForFunction(() => window.__imageEditorDebug?.getGpuMode() === 'webgpu')
    timing[key].withAutomationMs = await page.evaluate(() => {
      window.__imageEditorDebug.setCamera({ zoom:1, panX:0, panY:0 })
      return performance.now() - window.__benchOpened
    })
    persist()
    console.log(tag, key, JSON.stringify(timing[key]))
    await settle()
  }
  const viewport = page.locator('.cc-image-viewport canvas').first()
  const hash = async () => createHash('sha256').update(await viewport.screenshot()).digest('hex')
  const camera = async (zoom, panX = 0) => {
    await page.evaluate(camera => window.__imageEditorDebug.setCamera(camera), {zoom,panX,panY:0})
    await settle()
  }
  try {
    await open('cold')
    timing.initial = await telemetry()
    timing.viewport = await viewport.boundingBox()
    await close()
    await page.waitForTimeout(80)
    await open('hot')
    timing.reopen = await telemetry()
    if (process.env.I4_HD) {
      timing.pan = await page.evaluate(() => window.__imageEditorDebug.benchmarkPanZoom(60, true))
      timing.afterPan = await telemetry()
      await close()
      return
    }
    for (const [type, zoom] of [['color_balance', 1], ['brightness_contrast', 0.5],
      ['hue_saturation', 0.25], ['levels',1], ['curves',2]]) {
      await camera(zoom, 40)
      await page.locator('.cc-image-layer-text').getByText(type, {exact:true}).click()
      const control = page.locator('.cc-adjustment').locator(
        type === 'curves' ? '.cc-curve-plot' :
        type === 'levels' ? '[aria-label="输入灰点手柄"]' : '.cc-value-name').first()
      await control.waitFor({ timeout: 5000 })
      const histStart = performance.now()
      if (type === 'levels' || type === 'curves') {
        await page.locator('[data-histogram="ready"]').waitFor({timeout:120_000})
      }
      const histogramMs = performance.now() - histStart
      await camera(zoom)
      await control.scrollIntoViewIfNeeded()
      const box = await control.boundingBox()
      const x = Math.round(box.x + box.width/2), y = Math.round(box.y + box.height/2)
      await page.mouse.move(x,y)
      const before = await hash()
      await page.mouse.down()
      const traffic = { tiles:0, commands:0, examples:[] }
      const count = request => {
        if (request.url().includes('/tiles/')) {
          traffic.tiles++
          if (traffic.examples.length < 4) traffic.examples.push(new URL(request.url()).pathname)
        }
        if (request.url().includes('/commands')) traffic.commands++
      }
      page.on('request', count)
      const data = await page.evaluate(async ({x,y,type}) => {
        const target = document.querySelector('[data-adjustment-drag],[data-value-adjusting]')
        if (!target) throw new Error('Pointer capture missing for ' + type)
        const telemetry = () => window.__imageEditorDebug.getTelemetry()
        const frame = () => new Promise(requestAnimationFrame)
        const move = i => {
          const offset = 2 * (Math.abs((i+80)%80 - 40) - 20)
          target.dispatchEvent(new PointerEvent('pointermove', {
            pointerType:'mouse', isPrimary:true, pointerId:1, buttons:1, clientX:x+offset, clientY:y-offset/2,
            bubbles:true, cancelable:true, pressure:0.5,
          }))
        }
        for (let i=-12; i<0; i++) { await frame(); move(i) }
        const create = GPUDevice.prototype.createCommandEncoder, submit = GPUQueue.prototype.submit
        const timestamps = [], submissions = [], completion = [], settled = []
        let start = null, present = false, dirty = false, sequence = 0
        const cold = telemetry()
        const jobs = { export:0, histogram:0 }
        GPUDevice.prototype.createCommandEncoder = function(desc) {
          if (desc?.label?.startsWith('export-')) jobs.export++
          if (desc?.label?.startsWith('histogram-')) jobs.histogram++
          if (desc?.label === 'viewport-present') present = true
          if (/^viewport-(recomposite|dirty)/.test(desc?.label)) dirty = true
          return create.call(this,desc)
        }
        GPUQueue.prototype.submit = function(commands) {
          const r = submit.call(this, commands)
          if (present) {
            present = false
            if (dirty && start != null) {
              const input = start
              start = null
              submissions.push([sequence, performance.now()-input])
              // Diagnostic only. No await in the interaction loop.
              const index = sequence
              settled.push(this.onSubmittedWorkDone().then(() => completion.push([index,performance.now()-input])))
            }
            dirty = false
          }
          return r
        }
        try {
          for (let i=0; i<60; i++) {
            timestamps.push(await frame())
            start = performance.now()
            sequence = i
            move(i)
          }
          timestamps.push(await frame())
          await frame()
          await Promise.all(settled)
        } finally {
          GPUDevice.prototype.createCommandEncoder = create
          GPUQueue.prototype.submit = submit
        }
        const hot = telemetry()
        const p95 = a => [...a].sort((a,b)=>a-b)[Math.ceil(a.length*.95)-1]
        const intervals = timestamps.slice(1).map((t,i) => t - timestamps[i])
        const elapsed = timestamps.at(-1) - timestamps[0]
        return {
          fps: submissions.length * 1000 / elapsed, presented:submissions.length,
          intervalP95:p95(intervals), submitP95:p95(submissions.map(a=>a[1])), gpuCompletionP95:p95(completion.map(a=>a[1])),
          peakMiB:hot.peakPoolBytes/1048576, limitMiB:hot.poolLimitBytes/1048576, tier:hot.tier,
          uploads:hot.tilesUploadedCount-cold.tilesUploadedCount, belowHits:hot.belowCacheHits-cold.belowCacheHits,
          intervals, submissions, completion, jobs, hd:hot.hdConvergenceSamples,
        }
      }, {x,y,type})
      page.off('request', count)
      const during = await hash()
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await settle()
      const after = await hash()
      const row = { type, zoom, before, during, after, histogramMs, traffic, ...data }
      rows.push(row)
      persist()
      console.log('I4 adjustment', tag, JSON.stringify({...row, intervals:undefined, submissions:undefined, completion:undefined,hd:undefined}))
      assert.notEqual(before, during, type + ' must change real viewport')
      assert.equal(after, before, type + ' cancellation must restore pixels')
      assert.ok(data.peakMiB <= data.limitMiB)
    }
    // Record local revisits separately from the combined cold tile history.
    timing.revisit = []
    for (const zoom of [1, 2, 1, 2]) {
      const before = await telemetry()
      await camera(zoom, 16)
      const after = await telemetry()
      timing.revisit.push({zoom,hd:after.hdConvergenceSamples.slice(before.hdConvergenceSamples.length),
        uploads:after.tilesUploadedCount-before.tilesUploadedCount})
    }
    timing.beforeLoss = await telemetry()
    await page.evaluate(() => window.__imageEditorDebug.simulateDeviceLoss())
    await page.waitForFunction(() => window.__imageEditorDebug.getDeviceLost())
    await page.evaluate(() => window.__imageEditorDebug.reconnectGpu())
    await settle()
    timing.recovered = await telemetry()
    await close()
    // Check after collecting all rows so a slow sample remains diagnosable.
    assert.ok(timing.recovered.deviceEpoch > timing.beforeLoss.deviceEpoch)
    assert.equal(timing.initial.tier, timing.tier)
    for (const row of rows) {
      assert.equal(row.presented, 60, row.type + ' dropped viewport submissions')
      assert.equal(row.traffic.commands, 0, row.type + ' persisted a preview')
      assert.equal(row.uploads, 0, row.type + ' reuploaded source tiles')
      assert.deepEqual(row.jobs, {export:0,histogram:0}, row.type + ' concurrent background compositing')
      assert.ok(row.gpuCompletionP95 <= 16.7, row.type + ' slow input to GPU completion')
    }
  } catch (err) {
    timing.error = String(err)
    timing.last = await telemetry().catch(() => null)
    console.error(tag,'I4 benchmark failed',JSON.stringify(timing.last),pageErrors,consoleErrors)
    if (screenshotDir) await page.screenshot({path:join(screenshotDir,tag+'-error.png')}).catch(() => {})
    throw err
  } finally {
    persist()
  }
}

async function brushBench(page, tag) {
  await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom: 1, panX: 0, panY: 0 }))
  await page.keyboard.press('b')
  const viewport = page.locator('.cc-image-viewport')
  const bar = page.locator('.cc-image-optionsbar')
  const panel = page.getByRole('dialog', { name: '笔尖设置' })
  await bar.getByRole('button', {name:'笔尖设置'}).waitFor({timeout:5000})
  const box = await viewport.boundingBox()
  const x = box.x+box.width/2, y=box.y+box.height/2
  const proof = async () => createHash('sha256').update(await page.screenshot({
    clip:{x:Math.round(x-48), y:Math.round(y-32), width:96, height:64},
  })).digest('hex')
  // Changing the active layer drops the cached backdrop without changing the
  // picture. A first stroke must rebuild it even if no camera movement follows.
  const rows=page.locator('.cc-image-layer-row')
  await rows.nth(1).locator('.cc-image-layer-text').click()
  await rows.first().locator('.cc-image-layer-text').click()
  const results=[]
  for (const hardness of [0,100]) {
    await bar.getByRole('button',{name:'笔尖设置'}).click()
    await panel.getByRole('button',{name:hardness?'硬边圆':'柔边圆'}).click()
    await panel.getByRole('spinbutton',{name:'大小'}).fill('512')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await panel.waitFor({state:'detached',timeout:3000})
    await page.mouse.move(x-130,y)
    await page.waitForFunction(() => {
      const t = window.__imageEditorDebug.getTelemetry()
      return t?.previewMode === 'hd' && t.inFlightTiles === 0
    })
    const before=await proof()
    await page.mouse.down()
    await page.waitForFunction(()=>window.__imageEditorDebug.getSessionSummary().pendingStrokes===1,undefined,{timeout:3000})
    const result=await page.evaluate(async ({x,y})=>{
      const area=document.querySelector('.cc-image-viewport')
      const frames=[],costs=[],settled=[],submitTimes=[]
      const telemetry=()=>window.__imageEditorDebug.getTelemetry()
      const frame=()=>new Promise(requestAnimationFrame)
      const move=(i)=>area.dispatchEvent(new PointerEvent('pointermove',{
        pointerType:'mouse', isPrimary:true, pointerId:1, buttons:1, clientX:x+Math.sin(i*.11)*135,
        clientY:y+Math.cos(i*.11)*78, bubbles:true, cancelable:true, pressure:0.5,
      }))
      for(let i=-24;i<0;i++){await frame();move(i)}
      const cold=telemetry()
      const create=GPUDevice.prototype.createCommandEncoder, submit=GPUQueue.prototype.submit
      let flagged=false, start=0, presented=0
      GPUDevice.prototype.createCommandEncoder=function(desc){
        if(desc?.label==='viewport-present')flagged=true
        return create.call(this,desc)
      }
      GPUQueue.prototype.submit=function(buffers){
        const r=submit.call(this,buffers)
        if(flagged&&start){
          flagged=false
          const input=start
          submitTimes.push(performance.now()-input)
          start=0
          presented++
          settled.push(this.onSubmittedWorkDone().then(()=>costs.push(performance.now()-input)))
        }
        return r
      }
      try {
        for (let i=0;i<60;i++) {
          frames.push(await frame())
          start=performance.now()
          move(i)
        }
        frames.push(await frame())
        await Promise.all(settled)
      } finally {
        GPUDevice.prototype.createCommandEncoder=create
        GPUQueue.prototype.submit=submit
      }
      const p95=a=>a.sort((a,b)=>a-b)[Math.ceil(a.length*.95)-1]
      const intervals=frames.slice(1).map((v,i)=>v-frames[i])
      const hot=telemetry()
      return {presented, tier:hot.tier, submitP95:p95(submitTimes), uploads:hot.tilesUploadedCount-cold.tilesUploadedCount,
        belowHits:hot.belowCacheHits-cold.belowCacheHits, partial:hot.partialScissorUpdates-cold.partialScissorUpdates,
        gpuCompletionP95:p95(costs), intervalP95:p95(intervals),
        worst:Math.max(...intervals),fps:60000/(frames.at(-1)-frames[0])}
    },{x,y})
    const after=await proof()
    assert.notEqual(after,before,'real canvas changed before release')
    const tel=await page.evaluate(()=>window.__imageEditorDebug.getTelemetry())
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForFunction(()=>!window.__imageEditorDebug.getSessionSummary().pendingStrokes)
    await page.mouse.move(x-130,y)
    const restored=await proof()
    assert.equal(restored,before,'discarded stroke must not alter displayed pixels')
    const row={tag,hardness,...result,peakMiB:tel.peakPoolBytes/1048576,limitMiB:tel.poolLimitBytes/1048576}
    if(process.env.I3_TIER)assert.equal(row.tier,process.env.I3_TIER)
    console.log('I3 brush 512', JSON.stringify(row))
    results.push(row)
    assert.ok(tel.peakPoolBytes<=tel.poolLimitBytes)
  }
  if(screenshotDir)writeFileSync(join(screenshotDir,tag+'-brush.json'),JSON.stringify(results,null,2))
  await page.keyboard.press('v')
  return results
}

function assertBrushTimings(results) {
  for (const row of results) {
    assert.equal(row.presented,60,'a visible submission per input frame')
    assert.equal(row.uploads,0,'steady strokes should not reload lower-layer tiles')
    assert.ok(row.belowHits>=59 && row.partial>=59,'lost active-layer backdrop: '+JSON.stringify(row))
    assert.ok(row.fps>=59.95 && row.worst<20 && Math.round(row.intervalP95*1000)<=16800,
      'brush dropped a display frame: '+JSON.stringify(row))
    assert.ok(row.gpuCompletionP95<=16.7,'input to GPU completion: '+JSON.stringify(row))
  }
}

async function runViewportBenchmarks(page) {
  const timings = []
  // ── 10. B8: Real I0 Multi-Tile Unique-Per-Tile Fixtures (60MP/10L & 67MP/20L) with Real Close+Reopen Hot Open ──
  const runI0FixtureBenchmark = async (nodeID, uniqueTileCount, measureHotReopen) => {
    const tCold0 = await page.evaluate(() => performance.now())
    await page.locator(`.react-flow__node[data-id="${nodeID}"]`).evaluate((el) => {
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await page.locator('.cc-image-editor').waitFor()
    await page.waitForFunction(() => {
      const t = window.__imageEditorDebug?.getTelemetry()
      return Boolean(t && t.coldFirstVisibleMs !== null)
    })
    const coldWallMs = await page.evaluate((t0) => performance.now() - t0, tCold0)
    // Zoom to 100% detail and wait for visible HTTP LTI1 tiles to decode across multi-Worker pool
    await page.evaluate(() => window.__imageEditorDebug.setCamera({ zoom: 1.0, panX: 0, panY: 0 }))
    try {
      await page.waitForFunction(
        () => {
          const t = window.__imageEditorDebug?.getTelemetry()
          return Boolean(t && t.residentTiles > 0 && t.inFlightTiles === 0)
        },
        undefined,
        { timeout: 15_000 },
      )
    } catch (err) {
      const diag = await page.evaluate(() => ({
        tel: window.__imageEditorDebug?.getTelemetry(),
        summary: window.__imageEditorDebug?.getSessionSummary(),
      }))
      throw new Error(`waitForTiles timeout on ${nodeID}: ${JSON.stringify(diag)} (tileWireCache=${tileWireCache.size})`, { cause: err })
    }
    const coldTel = await page.evaluate(() => window.__imageEditorDebug.getTelemetry())
    // Verify R2-7: jumping from coarse 25% pyramid to 100% must NOT prematurely report 'hd' on the motion frame!
    const motionHdCheck = await page.evaluate(() => window.__imageEditorDebug.verifyR27MotionFallbackNoPrematureHd())
    assert.notEqual(
      motionHdCheck.previewModeOnMotionFrame,
      'hd',
      `R2-7: motionFallback frame must NOT report premature 'hd' (got ${motionHdCheck.previewModeOnMotionFrame})`,
    )
    if (motionHdCheck.previewModeAfterSettle !== 'hd') {
      console.log('HD settle failed', nodeID, motionHdCheck, JSON.stringify(await page.evaluate(()=>window.__imageEditorDebug.getTelemetry())),pageErrors,consoleErrors)
    }
    assert.equal(motionHdCheck.previewModeAfterSettle, 'hd')
    assert.ok(motionHdCheck.hdTilesUploaded > 0, 'R2-7: target mip HD tiles must genuinely upload before reporting hd')
    if (process.env.I3_BENCH) timings.push(...await brushBench(page, nodeID))
    const masks = process.env.I2_MASK_BENCH === '1'
    if (masks) {
      await page.keyboard.press('Shift+m')
      await page.keyboard.press('Shift+1')
      await page.waitForFunction(
        () =>
          document.querySelector('.cc-image-canvas-frame').clientWidth <=
          document.querySelector('.cc-image-viewport').clientWidth,
      )
      const frame = await page.locator('.cc-image-canvas-frame').boundingBox()
      await page.mouse.move(frame.x + frame.width * 0.18, frame.y + frame.height * 0.18)
      await page.mouse.down()
      await page.mouse.move(frame.x + frame.width * 0.82, frame.y + frame.height * 0.82, { steps: 12 })
      const t = performance.now()
      await page.mouse.up()
      await page.locator('.cc-image-ants[data-max-coverage="255"]').waitFor()
      console.log('I2 selection', nodeID, Math.round(performance.now() - t), 'ms')
      await shot(page, 'selection-' + nodeID + '.png')
    }
    const pan = await page.evaluate(
      (distant) => window.__imageEditorDebug.benchmarkPanZoom(60, distant),
      masks,
    )

    // Closing disposes the compositor. Its peak would otherwise be replaced
    // by a near-empty first-frame allocation from the reopened instance.
    const panTel = await page.evaluate(() => window.__imageEditorDebug.getTelemetry())
    assert.ok(panTel.peakPoolBytes <= panTel.poolLimitBytes)
    let hotReopenMs = null
    if (measureHotReopen) {
      // Genuine close (`返回画布`) -> full unmount -> genuine reopen!
      // Measure true in-browser wall time from dblclick dispatch to first presented WebGPU frame
      // (without 5 serial Playwright CDP IPC round-trips polluting the 50ms budget).
      await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
      await page.locator('.cc-image-editor').waitFor({ state: 'detached' })
      await page.waitForTimeout(80)
      hotReopenMs = await page.evaluate(async (id) => {
        const node = document.querySelector(`.react-flow__node[data-id="${id}"]`)
        if (!node) throw new Error(`Missing canvas node ${id}`)
        const t0 = performance.now()
        node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        const deadline = t0 + 5000
        while (performance.now() < deadline) {
          const tel = window.__imageEditorDebug?.getTelemetry()
          if (document.querySelector('.cc-image-editor') && tel && tel.coldFirstVisibleMs !== null) {
            return performance.now() - t0
          }
          await new Promise((r) => requestAnimationFrame(() => r()))
        }
        throw new Error(`Timed out waiting for hot reopen on ${id}`)
      }, nodeID)
    }

    const finalTel = await page.evaluate(() => window.__imageEditorDebug.getTelemetry())
    await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
    await page.locator('.cc-image-editor').waitFor({ state: 'detached' })

    return {
      uniqueTileCount,
      coldWallMs,
      coldFirstVisibleMs: coldTel.coldFirstVisibleMs,
      motionFallbackHdCheck: motionHdCheck,
      hotReopenMs,
      pan: {
        frames: pan.frames,
        rafP95Ms: pan.rafP95Ms,
        steadyRafP95Ms: pan.steadyRafP95Ms,
        steadyRafFps: pan.steadyRafFps,
        gpuSubmitP95Ms: pan.gpuSubmitP95Ms,
        hdConvergenceMs: pan.hdConvergenceMs,
        hdConvergenceP95Ms: pan.hdConvergenceP95Ms,
        hdConvergenceSamples: pan.hdConvergenceSamples,
        hdTilesDecoded: pan.hdTilesDecoded,
        hdWork: pan.hdWork,
        rafIntervalsMs: pan.rafIntervalsMs.map((v) => Math.round(v * 10) / 10),
      },
      poolBytes: finalTel.poolBytes,
      peakPoolBytes: Math.max(panTel.peakPoolBytes, finalTel.peakPoolBytes),
      peakBeforeReopen: panTel.peakPoolBytes,
      poolLimitBytes: finalTel.poolLimitBytes,
      residentTiles: finalTel.residentTiles,
    }
  }

  const roundUs = (ms) => Math.round(ms * 1000) / 1000
  const maxSteadyInterval = (pan) => Math.max(...pan.rafIntervalsMs.slice(3))
  // Per Owner written ruling (EURI-7 comment 01a25bcf-7ac8-7d40-b690-b74dc93f6857):
  // - Headless Chrome 60Hz VSync + 0.1ms Spectre timing quantization tolerance: steadyRafP95Ms <= 16.8ms
  // - Zero dropped frames: maxSteadyInterval < 20ms and gpuSubmitP95Ms <= 16.7ms
  // - Raw unrounded steadyRafFps >= 59.95 (no 1-decimal rounding; exact value reported verbatim)
  const bench60MP = await runI0FixtureBenchmark('node_bench_60mp', fixture60.uniqueTileCount, false)
  console.log('60MP benchmark', JSON.stringify(bench60MP))
  const bench67MP = await runI0FixtureBenchmark('node_bench_67mp', fixture67.uniqueTileCount, true)
  console.log('67MP benchmark', JSON.stringify(bench67MP))
  assertBrushTimings(timings)
  assert.ok(bench60MP.coldWallMs <= 1000, `60MP cold open exceeded 1s: ${bench60MP.coldWallMs}`)
  assert.ok(bench60MP.pan.hdTilesDecoded > 0, `60MP HD benchmark must genuinely decode tiles: ${JSON.stringify(bench60MP.pan)}`)
  assert.ok(roundUs(bench60MP.pan.steadyRafP95Ms) <= 16.8, `60MP presented rAF p95 exceeded Owner-approved 60Hz 0.1ms quantization cap (16.8ms): ${bench60MP.pan.steadyRafP95Ms} | ${JSON.stringify(bench60MP.pan)}`)
  assert.ok(maxSteadyInterval(bench60MP.pan) < 20, `60MP dropped a frame during steady pan/zoom: max=${maxSteadyInterval(bench60MP.pan)}ms`)
  assert.ok(bench60MP.pan.steadyRafFps >= 59.95, `60MP unrounded steady presented FPS < 59.95: ${bench60MP.pan.steadyRafFps} | ${JSON.stringify(bench60MP.pan)}`)
  assert.ok(bench60MP.pan.gpuSubmitP95Ms <= 16.7, `60MP GPU submit p95 exceeded 16.7ms: ${bench60MP.pan.gpuSubmitP95Ms}`)
  assert.ok(bench60MP.pan.hdConvergenceP95Ms <= 150, `60MP HD convergence p95 exceeded 150ms: ${bench60MP.pan.hdConvergenceP95Ms} | ${JSON.stringify(bench60MP.pan.hdConvergenceSamples)}`)
  assert.ok(bench60MP.peakPoolBytes <= bench60MP.poolLimitBytes)

  assert.ok(bench67MP.coldWallMs <= 1000, `67MP cold open exceeded 1s: ${bench67MP.coldWallMs}`)
  assert.ok(bench67MP.hotReopenMs <= 50, `67MP genuine close+reopen exceeded 50ms: ${bench67MP.hotReopenMs}`)
  assert.ok(bench67MP.pan.hdTilesDecoded > 0, `67MP HD benchmark must genuinely decode tiles: ${JSON.stringify(bench67MP.pan)}`)
  assert.ok(roundUs(bench67MP.pan.steadyRafP95Ms) <= 16.8, `67MP presented rAF p95 exceeded Owner-approved 60Hz 0.1ms quantization cap (16.8ms): ${bench67MP.pan.steadyRafP95Ms} | ${JSON.stringify(bench67MP.pan)}`)
  assert.ok(maxSteadyInterval(bench67MP.pan) < 20, `67MP dropped a frame during steady pan/zoom: max=${maxSteadyInterval(bench67MP.pan)}ms`)
  assert.ok(bench67MP.pan.steadyRafFps >= 59.95, `67MP unrounded steady presented FPS < 59.95: ${bench67MP.pan.steadyRafFps} | ${JSON.stringify(bench67MP.pan)}`)
  assert.ok(bench67MP.pan.gpuSubmitP95Ms <= 16.7, `67MP GPU submit p95 exceeded 16.7ms: ${bench67MP.pan.gpuSubmitP95Ms}`)
  assert.ok(bench67MP.pan.hdConvergenceP95Ms <= 150, `67MP HD convergence p95 exceeded 150ms: ${bench67MP.pan.hdConvergenceP95Ms} | ${JSON.stringify(bench67MP.pan.hdConvergenceSamples)}`)
  assert.ok(bench67MP.peakPoolBytes <= bench67MP.poolLimitBytes)
  report.checks.b8Benchmarks = { frozenPhotoHashes, bench60MP, bench67MP }

  // ── 11. No-WebGPU Diagnostic Card + WebGL2 Read-Only Preview (with real coarse preview bitmap) ──
  await page.locator('.react-flow__node[data-id="node_bench_60mp"]').evaluate((el) => {
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  await page.locator('.cc-image-editor').waitFor()
  await page.waitForFunction(() => Boolean(window.__imageEditorDebug && window.__imageEditorDebug.getGpuMode() !== 'initializing'))
  await page.evaluate(() => {
    window.__imageEditorDebug.setCamera({ zoom: 0.08, panX: 0, panY: 0 })
    window.__imageEditorDebug.forceWebGpuUnavailable()
  })
  await page.waitForTimeout(350)
  const diagText = await page.locator('.cc-image-diag-card').textContent()
  assert.match(diagText ?? '', /当前浏览器未启用 WebGPU 编辑能力/)
  const exportDisabledNoGpu = await page.locator('.cc-image-topbar .btn-primary').isDisabled()
  assert.equal(exportDisabledNoGpu, true)
  await shot(page, '07-no-webgpu-webgl2.png')
  report.checks.noWebGpuFallback = { passed: true, exportDisabled: exportDisabledNoGpu }

  assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join(' | ')}`)
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(' | ')}`)

  if (screenshotDir) {
    writeFileSync(join(screenshotDir, 'e2e-report.json'), JSON.stringify(report, null, 2))
  }
  console.log(JSON.stringify(report, null, 2))
}

try {
  await runSuite()
} finally {
  hold.resolve()
  await browser.close()
  tileServer.close()
  for (const src of Object.values(i0RawPhotos)) {
    try {
      closeSync(src.fd)
    } catch {
      // Ignore close error.
    }
  }
}
