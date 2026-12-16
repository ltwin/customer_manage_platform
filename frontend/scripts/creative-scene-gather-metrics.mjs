// AC-Q5-6. Shared by the Node tests and the offline half of the Metal checks.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { crc32, inflateSync } from 'node:zlib'
import { isPhysical } from '../src/creative-scene/world/physicalSky.ts'

const archive = new URL('../../.lti/features/2026-12-03-scene-render-quality/features/2026-12-09-scene-pixel-final-gather/discovery/research/', import.meta.url)
const hashes = Object.freeze({
  quality: '27b70b50d608a10d60e6e09d5bc5de6d67fcb77e8fafa1019b223f9d82891052',
  pairs: '87bb7debeedf2b1ef49700b0b3fdd976a5e2f8906e1ddd73d7a2dedc30626602',
})
export const q5Digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Always verify both originals, including when the caller is measuring just one scene. */
export async function q5Baselines(out, read = readFile) {
  if (out) {
    const target = await realpath(out)
    for (const dir of ['metrics', 'exports']) {
      assert.notEqual(target, await realpath(new URL(dir, archive)), 'Q5 output would overwrite frozen ' + dir)
    }
  }
  const checked = async (path, expected) => {
    const bytes = await read(new URL(path, archive))
    assert.equal(q5Digest(bytes), expected, 'Q5 baseline SHA-256 mismatch: ' + path)
    return bytes
  }
  const quality = JSON.parse(await checked('metrics/q5-quality.json', hashes.quality))
  const pairs = JSON.parse(await checked('metrics/q5-pairs.json', hashes.pairs))
  const originals = {}
  for (const [name, { sha256 }] of Object.entries(pairs)) {
    originals[name] = {
      q4: await checked('exports/' + name + '-q4.png', sha256[0]),
      initial: await checked('exports/' + name + '-q5.png', sha256[1]),
    }
  }
  return { quality, pairs, originals, hashes }
}

/** M1 uses the two prefix averages of the filtered signal, never the raw peakSample. */
export function q5DarkFailures(m, baseline) {
  const failures = []
  const valid = (n) => Number.isFinite(n) && n >= 0
  const pixels = 384 * 256
  if (m.width !== 384 || m.height !== 256 || m.paths !== 256 || baseline.pixels !== pixels ||
      !valid(baseline.mean) || !valid(baseline.peak)) failures.push('invalid dark-room reference')
  for (const n of [16, 64]) {
    const a = m.trials?.[n]?.perFrame
    const label = n + 'f '
    if (a?.pixels !== pixels || !valid(a.mean) || !valid(a.peak)) {
      failures.push(label + 'invalid mask or filtered values')
      continue
    }
    for (const name of ['window_wall_below', 'corner', 'floor_in_shade', 'ceiling']) {
      const r = a.roi?.[name]
      if (!r?.pixels || r.pixels !== baseline.roi?.[name]?.pixels || !valid(r.mean) || r.reference !== 0) {
        failures.push(label + 'invalid ROI ' + name)
      }
    }
    if (a.peak > baseline.peak) failures.push(label + 'M1 peak ' + a.peak + ' > ' + baseline.peak)
    if (n === 64 && a.mean > Math.min(0.012, baseline.mean)) failures.push(label + 'mean ' + a.mean + ' > ' + Math.min(0.012, baseline.mean))
  }
  return failures
}

// Iterate expected regions so that absent scores cannot pass. Only dark-room
// permits a zero reference and has its own absolute (rather than relative) test.
export function q5RegionFailures(scene, regions, scores) {
  const failures = []
  for (const name of regions) {
    const error = scores[name]?.error
    const mirror = (scene === 'mirror-board' && name === 'mirror') || (scene === 'color-bleed-detail' && name === 'mirror_bounce')
    const limit = mirror || scene === 'grounded-objects' ? 0.06 : scene === 'backlit-room' ? 0.05 : 0.10
    if (!Number.isFinite(error) || Math.abs(error) > limit) failures.push(name + ' ' + error)
  }
  return failures
}

// Completed shooterScene + camera, exposure, lights, geometry and the review regions.
const fixtures = {
  'grounded-objects': '0e5d1da5a13217cc4b6186f6c06e9607fa4300be4ab920ef0ced9ad57c28c146',
  'thin-wall': '9171b965b481e0e9c95d3942b2e936fa3541afe463812f96cd07fb92e2a15273',
  'color-bleed-detail': 'b1837f770919f0892ab1f5a80198b91a0f3aa92f179b0dc6ce6e9f2f8027440a',
  'mirror-board': '63220379bfdb21628769332e4b7f5c7301ec69414cbcd614ea36b7989dc75a9c',
}

export function q5PairFixture(name, scene, regions) {
  if (name === 'thin-wall' || name === 'mirror-board') assert.ok(isPhysical(scene.environment.sky), name + ' requires a complete physical sky')
  const digest = q5Digest(JSON.stringify([scene, regions]))
  assert.equal(digest, fixtures[name], name + ' Q4 camera, scene or regions changed')
  return digest
}

const width = 2048, height = 1365

function paeth(a, b, c) {
  const p = a + b - c
  const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c)
  return da <= db && da <= dc ? a : db <= dc ? b : c
}

/** Decode only the exporter's non-interlaced RGBA8. No canvas, profile conversion or resampling. */
export function q5Pixels(png) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'invalid PNG')
  assert.equal(png.readUInt32BE(8), 13)
  assert.equal(png.toString('ascii', 12, 16), 'IHDR')
  assert.equal(png.readUInt32BE(16), width, 'expected a 2048 × 1365 export')
  assert.equal(png.readUInt32BE(20), height, 'expected a 2048 × 1365 export')
  assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0], 'expected non-interlaced RGBA8')
  const blocks = []
  let ended = false
  for (let offset = 8; offset + 12 <= png.length;) {
    const type = png.toString('ascii', offset + 4, offset + 8)
    const end = offset + 8 + png.readUInt32BE(offset)
    assert.ok(end + 4 <= png.length && png.readUInt32BE(end) === crc32(png.subarray(offset + 4, end)), 'corrupt PNG ' + type)
    if (type === 'IDAT') blocks.push(png.subarray(offset + 8, end))
    if (type === 'IEND') {
      ended = end === offset + 8 && end + 4 === png.length
      break
    }
    offset = end + 4
  }
  assert.ok(ended && blocks.length, 'incomplete PNG')
  const stride = width * 4
  const length = (stride + 1) * height
  const bytes = inflateSync(Buffer.concat(blocks), { maxOutputLength: length })
  assert.equal(bytes.length, length)
  const rgba = Buffer.alloc(stride * height)
  for (let y = 0, i = 0; y < height; y++) {
    const filter = bytes[i + y]
    assert.ok(filter <= 4, 'invalid PNG filter')
    for (let x = 0; x < stride; x++, i++) {
      const a = x >= 4 ? rgba[i - 4] : 0
      const b = y ? rgba[i - stride] : 0
      const c = y && x >= 4 ? rgba[i - stride - 4] : 0
      const predict = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth(a, b, c)
      rgba[i] = bytes[i + y + 1] + predict
      if (x % 4 === 3 && rgba[i] !== 255) throw new Error('Q5 requires an opaque export')
    }
  }
  return rgba
}

/** Keep signed integer numerators for both gates. Floating-point Y8 values are for display. */
export function q5WallMetrics(rgba) {
  assert.ok(rgba instanceof Uint8Array && rgba.length === width * height * 4, 'invalid wall image')
  function weighted(x, y) {
    const i = 4 * (width * y + x)
    return 2126 * rgba[i] + 7152 * rgba[i + 1] + 722 * rgba[i + 2]
  }
  function square([x, y]) {
    let sum = 0
    for (let j = y - 8; j < y + 8; j++) for (let i = x - 8; i < x + 8; i++) sum += weighted(i, j)
    return sum
  }
  function corner(center, neighbor) {
    const a = square(center), b = square(neighbor), denominator = 256 * 10000
    return { center, neighbor, cornerMean: a / denominator, wallMean: b / denominator, numerator: a - b, delta: (a - b) / denominator }
  }
  const top = corner([1403, 146], [1339, 210])
  const foot = corner([1388, 1003], [1324, 939])
  const segments = []
  const seamX = (y) => Math.round(1403 - 15 * (y - 146) / 857)
  for (let y = 224; y < 960; y += 16) {
    function band(dx) {
      let sum = 0
      for (let row = y; row < y + 16; row++) {
        const x = seamX(row) + dx
        sum += weighted(x - 1, row) + weighted(x, row) + weighted(x + 1, row)
      }
      return sum
    }
    const left = band(-24), middle = band(0), right = band(24), denominator = 48 * 10000
    const numerator = 2 * middle - left - right
    segments.push({ x: seamX(y), y, left: left / denominator, middle: middle / denominator, right: right / denominator,
      numerator, delta: numerator / (2 * denominator) })
  }
  const worst = segments.reduce((a, b) => a.numerator >= b.numerator ? a : b)
  return { top, foot, segments, worst }
}

export function q5WallFailures(candidate, q4) {
  const failures = []
  for (const [key, label] of [['top', 'M2 top'], ['foot', 'M2 foot'], ['worst', 'M3 seam']]) {
    const a = candidate[key], b = q4[key]
    assert.ok(Number.isSafeInteger(a.numerator) && Number.isSafeInteger(b.numerator), 'invalid ' + label)
    if (Math.max(0, a.numerator) > Math.max(0, b.numerator)) failures.push(label + ' ' + a.delta + ' vs Q4 ' + b.delta)
  }
  return failures
}
