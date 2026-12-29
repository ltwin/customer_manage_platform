import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { demoURL } from '../src/shootdemo/entry.ts'
if (process.env.EXPO_DEMO !== 'v36') throw Error('限定 EXPO_DEMO=v36')
const dir = process.env.QA_SHOTS ?? 'var/v36/qa/plates'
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
  console.log(id, stats)
})
try {
  await page.goto(demoURL('v36'))
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  const mode = process.env.PLATE ?? 'ies'
  if (
    ![
      'portrait',
      'measured',
      'modifiers',
      'duet',
      'spill',
      'shadow',
      'mirror',
      'mist',
      'ies',
      'imports',
    ].includes(mode)
  )
    throw Error('未知试灯场景')
  const info = await page.evaluate(
    async ({ mode, engine, use, side }) => {
      const { openShooter } = await import('/src/creative-scene/host/render.ts')
      const { cameraFraming } = await import('/src/creative-scene/host/framing.ts')
      const { temporary, studioFloor } = await import('/src/shootphoto/grounds.ts')
      const { kitFor } = await import('/src/creative-scene/fixtures/catalog.ts')
      const { importIes } = await import('/src/creative-scene/fixtures/ies.ts')
      const original = temporary().scene
      const base = (kind, position) => {
        const { primitive: _primitive, ...other } = studioFloor()
        return { ...other, kind, transform: { ...other.transform, position } }
      }
      let cam = { ...base('camera', [0, 0, 5]), camera: { aspect: '1:1', focal_mm: 22.5 } }
      let lamp = {
        ...base('light', [0, 0, 2]),
        light: {
          type: 'area',
          shape: 'rectangle',
          color: '#ffffff',
          width: 1,
          height: 1,
          intensity: 8,
          cast_shadow: false,
        },
      }
      const box = (at, width, height, depth) => ({
        ...base('primitive', at),
        primitive: { builtin: 'box@1', params: { width, height, depth } },
      })
      let walls = [box([0, -6, -0.02], 12, 12, 0.04)]
      const stage = {
        ...original,
        environment: {
          sky: { kind: 'color', color: '#000000' },
          ambient: { color: '#ffffff', intensity: 0 },
          fog: null,
        },
        render: { ...original.render, engine, exposure_ev: -1.2 },
      }
      const file = `IESNA:LM-63-2002
[LUMCAT] Non-symmetric
TILT=NONE
1 1000 1 4 5 1 2 0 0 0
1 1 10
0 20 45 90
0 90 180 270 360
50 100 80 0
50 10 5 0
50 1 0 0
50 10 5 0
50 100 80 0`
      const custom = { head: 'custom', modifier: 'custom', profile: importIes(file) }
      let variants = [
        ['bare80', kitFor('storm_bare')],
        ['standard80', kitFor('storm_reflector')],
        ['bareAgain', kitFor('storm_bare')],
        ['customRight', custom],
        ['customUp', custom, Math.PI / 2],
      ]
      const { plates, lightingTest, matte, modifiers, measured, duet } =
        await import('/src/shootphoto/lightingTest.ts')
      const { loadModels } = await import('/src/creative-scene/host/loadModels.ts')
      if (mode !== 'ies') variants = plates
      let rim
      if (mode === 'modifiers') variants = modifiers
      if (mode === 'measured') variants = measured
      if (mode === 'duet') variants = duet.map(([name, key, fill]) => [name, key, 0, fill])
      if (['portrait', 'modifiers', 'measured', 'duet'].includes(mode)) {
        const portrait = await lightingTest()
        cam = portrait.camera
        lamp = portrait.lamp
        rim = portrait.rim
        walls = [portrait.background, portrait.actor]
        stage.render.exposure_ev = portrait.ev
        await loadModels({ ...stage, objects: walls }, {})
      }
      if (mode === 'shadow') {
        // Compare the width of a cast shadow on a neutral wall, at a height
        // where the occluder is not visible in the camera.
        cam.camera.focal_mm = 75
        lamp.light.cast_shadow = true
        lamp.transform.position = [-0.78, 0, 2]
        const { aimed } = await import('/src/shootphoto/spatial.ts')
        const { v } = await import('/src/shootpose/body.ts')
        lamp = aimed(lamp, v([0, 0, 0]))
        const block = box([-0.4, -2, 0.54], 0.37, 4, 0.02)
        block.material_slots = { main: matte('#272727') }
        walls.push(block)
      }
      if (mode === 'mirror') {
        const globe = {
          ...base('primitive', [0, -0.48, 0]),
          primitive: { builtin: 'sphere@1', params: { segments: 128, radius: 0.48 } },
          material_slots: { main: matte('#cbcccf', 0.1, 0.92) },
        }
        walls = [globe, box([0, -4, -1], 10, 8, 0.04)]
        cam.camera.focal_mm = 115
        lamp.transform.position = [-0.9, 0.85, 1.45]
        const { aimed } = await import('/src/shootphoto/spatial.ts')
        const { v } = await import('/src/shootpose/body.ts')
        lamp = aimed(lamp, v([0, 0, 0]))
        stage.render.exposure_ev = -3
      }
      if (mode === 'mist') {
        const { volumeDefaults } = await import('/src/creative-scene/state/apply.ts')
        const mist = { ...base('volume', [0, 0, 0]), volume: { ...volumeDefaults, scatter_density: 0.19 } }
        mist.transform.scale = [5, 5, 3]
        walls = [mist]
        cam.camera.focal_mm = 40
        lamp.transform.position = [-1.6, 0, 0]
        lamp.transform.rotation = [0, -Math.SQRT1_2, 0, Math.SQRT1_2]
        variants = plates.slice(6)
      }
      if (mode === 'imports')
        variants = [
          ['oneIES', custom, 0, undefined, 1],
          ['manyIES', custom, 0, undefined, 18],
          ['orthogonalPair', custom, 0, undefined, 2],
          ['orthogonalMany', custom, 0, undefined, 18],
          ['oneAgain', custom, 0, undefined, 1],
        ]
      let shooter
      let frames = 0
      try {
        for (const [name, fixture, roll = 0, edge, count = 1] of variants) {
          const source = {
            ...lamp,
            transform: {
              ...lamp.transform,
              rotation: roll ? [0, 0, Math.sin(roll / 2), Math.cos(roll / 2)] : lamp.transform.rotation,
            },
            light: { ...lamp.light, fixture },
          }
          // A second web peaks on C90, so a bad atlas index cannot pass by
          // adding multiple lamps with otherwise identical values.
          const different = name.startsWith('orthogonal')
          const rotated = () => {
            const samples = fixture.profile.samples
            const quarter = samples.slice(27 * 91, 36 * 91).concat(samples.slice(0, 27 * 91))
            return { ...fixture.profile, samples: quarter.concat(quarter.slice(0, 91)) }
          }
          const accents = edge ? [{ ...rim, light: { ...rim.light, fixture: edge } }] : []
          // Multiple independently imported profiles should not exhaust the per-stage
          // texture budget. Keep total output fixed, then release all but one.
          const main =
            count === 1
              ? [source]
              : Array.from({ length: count }, (_, i) => ({
                  ...source,
                  id: source.id + '_' + i,
                  order: i + 4,
                  light: {
                    ...source.light,
                    intensity: source.light.intensity / count,
                    fixture: {
                      ...fixture,
                      profile: {
                        ...structuredClone(different && i % 2 ? rotated() : fixture.profile),
                        label: 'independent ' + i,
                      },
                    },
                  },
                }))
          const scene = { ...stage, objects: [...walls, ...main, ...accents, cam] }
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
  if (mode !== 'mirror' && mode !== 'mist')
    for (const result of Object.values(samples)) assert.ok(Math.max(...Object.values(result)) > 0, '拒绝黑帧')
  if (mode === 'spill')
    for (const [a, b] of [
      ['octa', 'octa40'],
      ['dish', 'dish25'],
      ['nova', 'novaGrid'],
    ])
      assert.ok(samples[b].right / samples[b].mid < samples[a].right / samples[a].mid)
  if (mode === 'imports') {
    assert.ok(samples.orthogonalPair.top > samples.oneIES.top + 20)
    for (const key of ['right', 'left', 'top', 'mid', 'bottom', 'mean']) {
      assert.ok(Math.abs(samples.orthogonalMany[key] - samples.orthogonalPair[key]) < 3, key)
    }
    for (const id of ['manyIES', 'oneAgain']) {
      assert.ok(Math.abs(samples[id].right - samples.oneIES.right) < 3)
      assert.ok(Math.abs(samples[id].mean - samples.oneIES.mean) < 3)
    }
  }
  if (mode === 'ies') {
    assert.ok(samples.bare80.mid > 10)
    assert.ok(samples.standard80.mid > samples.bare80.mid)
    assert.ok(samples.standard80.right < samples.bare80.right)
    assert.ok(Math.abs(samples.bareAgain.mid - samples.bare80.mid) < 2)
    assert.ok(samples.customRight.right > samples.customRight.left + 10)
    assert.ok(samples.customUp.top > samples.customUp.bottom + 10)
  }
} finally {
  await browser.close()
}
