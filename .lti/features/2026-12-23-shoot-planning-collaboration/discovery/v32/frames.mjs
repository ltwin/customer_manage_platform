// 从 worktree 根目录运行。只写 var/v32/qa，无网络。
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
const require = createRequire(path.resolve('frontend/package.json'))
const { chromium } = require('playwright')
const dir = 'var/v32/qa/frames'
mkdirSync(dir, { recursive: true })
const shots = {}
const hall = { place: 'hall', pose: 'rest', ratio: '2:3', lens: 50, roll: 0, pitch: 4, aim: 0.98, d: 3.49 }
const h = { ...hall, ratio: '3:2', pose: 'stop', aim: 1.37, d: 2.88, prop: false, shift: 0.034 }
const add = (id, s = {}) => (shots[id] = s)
for (let [i, d] of [2.45, 3.6, 4.35, 6].entries()) add('d' + i, { d })
add('wind', { wind: true })
add('move', { wind: true, shift: 0.074 })
add('gap', { wind: true, shift: 0.074, roll: -6 })
add('level', { roll: 0 })
add('nofront', { front: false })
add('noair', { air: false })
add('rough', { detail: false })
add('bare', { hair: false, prop: false })
add('plain', { hair: false })
add('side', { yaw: 46 })
add('side2', { yaw: -49 })
add('left', { shift: 0.153 })
add('lower', { dy: -0.45 })
add('nod', { nod: -8 })
for (const p of ['idle', 'rest', 'load', 'leap']) add(p, { pose: p, aim: 1.01, d: 4.9 })
for (const l of ['mist', 'sun', 'mid', 'night', 'back', 'spot', 'blade', 'warm', 'cool'])
  add(l, { ...hall, light: l })
add('world', { ...hall, place: 'bridge' })
add('palm', h)
add('above', { ...h, pitch: -31 })
add('below', { ...h, pitch: 24 })
add('backstep', { ...h, yaw: -37 })
for (const lens of [14, 28, 50, 85]) {
  add('f' + lens, { ...h, lens })
  add('z' + lens, { ...h, lens, d: (h.d * lens) / 50 })
}
for (const ratio of ['1:1', '2:3', '3:4', '4:5', '3:2', '16:9', '21:9']) {
  const [w, y] = ratio.split(':').map(Number),
    a = w / y
  const d = (2.45 * 35) / (a >= 1 ? Math.min(24, 36 / a) : Math.min(36, 24 / a))
  for (const [i, m] of [1, 0.69].entries()) add('r' + w + 'x' + y + i, { ...hall, ratio, d: d * m, lens: 35 })
}
for (const [i, pose] of ['rest', 'dance', 'stop'].entries())
  add('other' + i, { ...hall, light: 'sun', prop: false, ears: false, pose, yaw: i === 0 ? -16 : 0 })
add('before', { ...hall, pose: 'load', aim: 0.79, d: 3.08, yaw: 9 })
add('after', { ...h, prop: true, pose: 'rest', d: 2.51, aim: 1.48, yaw: 9 })
add('calm', { ...hall, pose: 'idle', prop: false, yaw: 0, pitch: 0, d: 3.72 })
add('near', { ...h, d: 2.5, aim: 1.43, pitch: -14, yaw: 9 })
add('far', { yaw: 11, d: 5.1, wind: true, shift: 0.071 })
const story = {
  ...hall,
  prop: false,
  aim: 1.26,
  ratio: '4:5',
  yaw: -49,
  pitch: 0,
  light: 'mid',
  lens: 70,
  d: 3,
  shift: 0.056,
}
add('look', { ...story, lens: 100, aim: 1.55, pose: 'lower' })
add('signal', { ...story, pose: 'signal' })
add('relax', { ...story, pose: 'lower' })
add('signal60', { ...story, pose: 'signal', lens: 60 })
add('relax60', { ...story, pose: 'lower', lens: 60 })
const wide = { ...h, lens: 14, d: 1.3, shift: 0, pitch: 13 }
add('rect', wide)
add('fish', { ...wide, fish: true })
add('blur', { ...h, fstop: 1.4 })
add('handFocus', { ...h, fstop: 1.4, focus: 2.32 })
const b = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--disable-background-networking'],
})
try {
  const page = await b.newPage()
  page.on('pageerror', (e) => console.error(e))
  const lib = path.dirname(require.resolve('three'))
  const sources = new Map(
    ['three.module.js', 'three.core.js'].map((k) => [k, readFileSync(path.join(lib, k))]),
  )
  sources.set('stage.mjs', readFileSync(new URL('./stage.mjs', import.meta.url)))
  await page.route('**/*', (r) => {
    const u = new URL(r.request().url()),
      f = sources.get(u.pathname.slice(1))
    if (u.hostname !== 'test.invalid') return r.abort()
    return f
      ? r.fulfill({ contentType: 'text/javascript', body: f })
      : r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' })
  })
  await page.goto('http://test.invalid/')
  await page.evaluate(async () => {
    const { makeStage } = await import('/stage.mjs')
    window.renderFrame = makeStage(await import('/three.module.js'))
  })
  const summary = {}
  for (const [id, shot] of Object.entries(shots)) {
    const { meta, data } = await page.evaluate((s) => window.renderFrame(s), shot)
    if (!data.startsWith('data:image/jpeg')) throw Error(id)
    writeFileSync(dir + '/' + id + '.jpg', Buffer.from(data.split(',')[1], 'base64'))
    summary[id] = meta
  }
  writeFileSync(
    dir + '/shots.json',
    JSON.stringify(summary, (k, v) => (typeof v === 'number' ? +v.toFixed(5) : v), 2),
  )
  console.log(
    Object.keys(shots).length,
    Object.values(summary)
      .slice(0, 4)
      .map((s) => [s.d, Math.round(s.top * 1000) / 10, Math.round(1000 * s.bottom) / 10]),
  )
} finally {
  await b.close()
}
