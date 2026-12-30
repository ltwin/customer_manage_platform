import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { demoURL } from '../src/shootdemo/entry.ts'
if (process.env.EXPO_DEMO !== 'v37') throw Error('限定 EXPO_DEMO=v37')
const dir = process.env.QA_SHOTS ?? 'var/v37/qa/plates'
mkdirSync(dir, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (msg) => {
  const text = msg.text()
  // Demo login boots with an empty auth cookie. Neither the refresh nor the
  // optional connector probe is an image, shader or scene request.
  if (
    (text.includes('401') && msg.location().url.endsWith('/api/v1/auth/refresh')) ||
    (text.includes('404') && msg.location().url.split('?')[0].endsWith('/api/v1/creative/agent-connections'))
  )
    return
  if (
    msg.type() === 'error' ||
    /validation error|invalid shader|shader error|exceed.*limit|error while parsing/i.test(text)
  ) {
    console.log('GPU', msg.location().url?.split('?')[0], text.slice(0, 900))
    errors.push(text.slice(0, 200))
  }
  if (text.includes('scene renderer')) console.log(text.slice(0, 180))
})
await page.route('**/api/**', (r) =>
  r.request().method() === 'POST' &&
  /\/(runs|generations|executions|social\/)/.test(new URL(r.request().url()).pathname)
    ? r.abort()
    : r.continue(),
)
const samples = {}
await page.exposeFunction('savePlate', (id, b64, stats) => {
  writeFileSync(dir + '/' + id + '.png', Buffer.from(b64, 'base64'))
  samples[id] = stats
  console.log(
    id,
    stats.plate
      ? [
          stats.plate.name,
          stats.plate.aperture.toFixed(2),
          stats.plate.lamps.map((l) => l.power),
          stats.peak,
          stats.mean,
        ]
      : stats,
  )
})
try {
  await page.goto(demoURL('v37'))
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  const mode = process.env.PLATE ?? 'camera'
  const info = await page.evaluate(
    async ({ mode, engine, use, side }) => {
      const { openShooter } = await import('/src/creative-scene/host/render.ts')
      const { cameraFraming } = await import('/src/creative-scene/host/framing.ts')
      const { trialScenes } = await import('/scripts/shoot37-bench.mjs')
      const trials = await trialScenes(mode, engine)
      let shooter
      let frames = 0
      try {
        for (const [name, scene, plate, cameraID] of trials) {
          const cam = scene.objects.find((o) => (cameraID ? o.id === cameraID : o.kind === 'camera'))
          if (!shooter) shooter = await openShooter(scene, {}, 'lit')
          else await shooter.setScene(scene)
          const framing = cameraFraming(scene, cam.id, side)
          if ('error' in framing) throw Error(framing.error)
          const blob = await shooter.shoot(framing, {
            kind: 'lit',
            type: 'image/png',
            use,
            onFrame: (n) => (frames = n),
          })
          await shooter.confirm()
          const bmp = await createImageBitmap(blob),
            canvas = document.createElement('canvas')
          const { width: w, height: h } = bmp
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext('2d')
          ctx.drawImage(bmp, 0, 0)
          bmp.close()
          const img = ctx.getImageData(0, 0, w, h).data
          const sample = (u, v) => {
            let sum = 0
            for (let y = -3; y <= 3; y++)
              for (let x = -3; x <= 3; x++) {
                const k = ((Math.floor(v * h) + y) * w + Math.floor(u * w) + x) * 4
                sum += img[k] * 0.2126 + img[k + 1] * 0.7152 + img[k + 2] * 0.0722
              }
            return Math.round((sum / 49) * 10) / 10
          }
          let sum = 0,
            peak = 0
          for (let i = 0; i < img.length; i += 4) {
            peak = Math.max(peak, img[i])
            sum += img[i]
          }
          if (!peak) throw Error('黑帧 ' + name)
          await window.savePlate(name, canvas.toDataURL().split(',')[1], {
            plate,
            width: w,
            height: h,
            frames,
            peak,
            mean: Number((sum / (w * h)).toFixed(1)),
            mid: sample(0.5, 0.5),
            right: sample(0.75, 0.5),
            left: sample(0.25, 0.5),
            top: sample(0.5, 0.25),
            bottom: sample(0.5, 0.75),
          })
        }
        return {
          frames,
          world: shooter.world,
          shadow: shooter.shadowFallback,
          gather: shooter.finalGatherFallback,
          trace: shooter.sharedTraceFallback,
        }
      } finally {
        shooter?.close()
      }
    },
    {
      mode,
      engine: process.env.ENGINE ?? 'realtime_gi',
      use: process.env.USE ?? 'view',
      side: Number(process.env.SIDE ?? 512),
    },
  )
  console.log(info)
  writeFileSync(dir + '/samples.json', JSON.stringify({ info, samples }, null, 2))
  assert.deepEqual(errors, [])
  if ((process.env.ENGINE ?? 'realtime_gi') === 'realtime_gi') {
    assert.ok(info.world)
    assert.ok(!info.trace && !info.gather && !info.shadow)
  }
  const f = (id) => samples[id].plate.aperture
  const close = (a, b, tolerance = 0.01) => assert.ok(Math.abs(a - b) < tolerance, a + ' vs ' + b)
  if (mode === 'hall') {
    for (const result of Object.values(samples)) {
      assert.ok(Math.abs(result.plate.offset) <= 1 / 6)
      assert.deepEqual(
        result.plate.lamps.map((l) => l.fixture.head),
        ['ad400pro', 'ad200'],
      )
    }
    assert.ok(samples.day.mean > samples.night.mean + 20)
  }
  if (mode === 'axis') {
    for (const [base, gn] of [
      ['ax52', 52],
      ['ax60', 60],
      ['ax72', 72],
    ])
      close(f(base), gn / Math.sqrt(32) / 2, 0.035)
    for (const [near, far, up, less, more] of [
      ['ax60', 'far', 'farUp', 'less', 'more'],
      ['ax72', 'proFar', 'proFarUp', 'proLess', 'proMore'],
    ]) {
      close(f(near), f(far) * 2, 0.025)
      close(f(near), f(up), 0.025)
      close(f(less) * 2, f(more))
      assert.ok(samples[near].mean > samples[less].mean && samples[more].mean > samples[near].mean)
    }
  }
  if (mode === 'mix') {
    close(f('room50'), 2 * f('room200'))
    close(f('pulse50'), f('pulse200'))
    close(samples.pulse200.mean, samples.pulse50.mean, 1)
    for (const k of [50, 200]) close(f('mix' + k) ** 2, f('room' + k) ** 2 + f('pulse' + k) ** 2)
    assert.ok(samples.mix50.mean > samples.mix200.mean)
    assert.ok(samples.room50.mean > samples.room200.mean)
  }
  if (mode === 'record') {
    close(f('recorded'), 4)
    close(f('recordedUp'), 4 * Math.SQRT2)
    close(f('recordedDown'), 4 / Math.SQRT2)
    assert.ok(f('adjusted3') < f('estimated3') && samples.adjusted3.mean < samples.estimated3.mean)
  }
  if (mode === 'shape') {
    assert.ok(samples.mid.mean > samples.gate.mean + 8)
    assert.ok(samples.dish.mean > samples.honey.mean + 8)
  }
  if (mode === 'gear') {
    const y = (k) => samples[k].mid
    assert.ok(y('tube52') < y('ref60') && y('ref60') < y('ref72') && y('ref72') < y('full'))
    assert.ok(y('low') < y('nearQuarter'))
    assert.ok(Math.abs(y('far') - y('nearQuarter')) < 2)
    assert.ok(Math.abs(y('back') - y('ref60')) < 2)
    assert.ok(samples.grid.right < samples.soft.right * 0.75)
  }
  if (mode === 'sync') {
    const y = (k) => samples[k].mid
    for (const k of ['pureSlow', 'pureAgain']) assert.ok(Math.abs(y(k) - y('pure')) <= 2, k)
    assert.ok(y('ambientSlow') > y('ambient') + 10)
    assert.ok(y('mixedSlow') > y('mixed') + 3 && y('mixed') > y('pure') + 3)
    assert.ok(Math.abs(y('mixedSlow') - y('equivalent')) <= 2)
  }
  if (mode === 'camera') {
    const y = (k) => samples[k].mid
    assert.ok(y('base') > 15 && y('gain') > y('base') + 12)
    for (const name of ['time', 'open']) assert.ok(Math.abs(y(name) - y('gain')) <= 2, name)
    for (const name of ['same', 'again']) assert.ok(Math.abs(y(name) - y('base')) <= 2, name)
    assert.ok(Math.abs(y('oldA') - y('oldB')) <= 2)
  }
} finally {
  await browser.close()
}
