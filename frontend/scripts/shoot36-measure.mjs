// Measure the original (uncompressed) frames before WebP encoding. ImageMagick
// decodes RGBA only. Read the on-screen values, never relight or level a shot.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const root = process.argv[2] ?? 'var/v36/qa'
const set = process.env.PLATES_PREFIX ?? 'p3'
const portraits = ['portrait', 'modifiers', 'measured', 'duet']
const dir = (series) => root + '/' + (portraits.includes(series) ? 'plates' : set) + '-' + series + '/'
const metadata = (series) => JSON.parse(readFileSync(dir(series) + 'samples.json', 'utf8'))
const file = (series, name) => dir(series) + name + '.png'
const rounded = (x) => Math.round(x * 10) / 10
function pixels(series, name) {
  const f = file(series, name)
  const [w, h] = execFileSync('magick', ['identify', '-format', '%w %h', f]).toString().split(' ').map(Number)
  const data = execFileSync('magick', [f, '-depth', '8', 'rgba:-'], { maxBuffer: w * h * 4 + 1024 })
  const luma = (x, y) => {
    const i = 4 * (y * w + x)
    return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
  }
  function area(a, b, c, d, fn) {
    let n = 0
    for (let y = Math.floor(b * h); y < Math.floor(d * h); y++)
      for (let x = Math.floor(a * w); x < Math.floor(c * w); x++) n += fn(luma(x, y), 4 * (y * w + x))
    return n
  }
  const avg = (...a) => rounded(area(...a, (x) => x) / area(...a, () => 1))
  const rgb = (...a) =>
    [0, 1, 2].map((channel) => Math.round(area(...a, (_, i) => data[i + channel]) / area(...a, () => 1)))
  return { w, h, luma, avg, area, rgb }
}
const checks = {}
for (const series of [...portraits, 'spill', 'shadow', 'mirror', 'mist']) {
  const data = metadata(series)
  assert.ok(data.info.world && !data.info.gather && !data.info.trace && !data.info.shadow, series)
  for (const id of Object.keys(data.samples)) {
    const p = pixels(series, id),
      r = (checks[id] ??= {})
    if (portraits.includes(series)) {
      assert.equal(p.w, 819)
      assert.equal(p.h, 1024)
      if (series === 'duet') {
        r.edgeRGB = p.rgb(0.695, 0.25, 0.718, 0.3)
        r.faceRGB = p.rgb(0.31, 0.38, 0.385, 0.46)
      }
      r.back = p.avg(0.035, 0.16, 0.17, 0.38)
      r.cheek = p.avg(0.31, 0.38, 0.385, 0.46)
      r.shade = p.avg(0.56, 0.38, 0.615, 0.46)
    }
    if (series === 'spill') {
      r.onAxis = p.avg(0.494, 0.494, 0.506, 0.506)
      r.offAxis = p.avg(0.64, 0.494, 0.65, 0.506)
    }
    if (series === 'shadow') {
      // At 576 pixels sample the right edge behind the bar. Exclude the
      // silhouette of the foreground flag. Compare the 10–90% width (pixels).
      const lo = Math.round(p.w * 0.405),
        hi = Math.round(p.w * 0.645)
      const line = []
      for (let x = lo; x < hi; x++) {
        let value = 0
        for (let y = p.h / 2 - 42; y < p.h / 2 + 42; y++) value += p.luma(x, y) / 84
        line.push(value)
      }
      const black = Math.min(...line),
        white = Math.max(...line)
      assert.ok(white - black > 20)
      const cross = (f) => line.findIndex((x) => x >= black + (white - black) * f)
      r.edge = cross(0.9) - cross(0.1)
    }
    if (series === 'mirror') {
      r.glint = p.area(0.25, 0.25, 0.5, 0.5, (x) => (x > 110 ? 1 : 0))
    }
    if (series === 'mist') r.mist = p.avg(0.35, 0.25, 0.65, 0.39)
  }
}
console.table(checks)
writeFileSync(root + '/measures.json', JSON.stringify(checks, null, 2))
for (const [a, b] of [
  ['octa', 'octa40'],
  ['dish', 'dish25'],
  ['nova', 'novaGrid'],
]) {
  const before = checks[a],
    after = checks[b]
  assert.ok(after.back / after.cheek < before.back / before.cheek, a + ' portrait spill')
  assert.ok(after.offAxis / after.onAxis < before.offAxis / before.onAxis, a + ' wall spill')
  assert.ok(after.edge > checks.bare.edge * 3, a + ' remains soft')
}
assert.ok(checks.novaGrid.mist < checks.nova.mist)
assert.ok(checks.octa.edge > checks.dish.edge && checks.dish.edge > checks.bare.edge)
assert.ok(checks.octa.glint > checks.dish.glint && checks.dish.glint > checks.bare.glint)

assert.ok(checks.grid30.back < checks.grid50.back)
assert.ok(checks.clothNone.cheek > checks.clothTwo.cheek)
assert.ok(checks.softOne.cheek > checks.softTwo.cheek)
for (const [warm, cool] of [
  ['edgeRed', 'edgeBlue'],
  ['edgeAmber', 'edgeCyan'],
  ['coolKey', 'warmKey'],
]) {
  const hot = checks[warm].edgeRGB,
    cold = checks[cool].edgeRGB
  assert.ok(hot[0] > cold[0] && cold[2] > hot[2])
}
assert.ok(checks.coolKey.faceRGB[0] < checks.warmKey.faceRGB[0])
assert.ok(checks.coolKey.faceRGB[2] > checks.warmKey.faceRGB[2])
