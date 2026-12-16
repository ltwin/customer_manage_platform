// Exercises the actual offline host using a local panorama and a simulated
// unavailable file. No account, remote host or saved scene is needed.
import { createServer } from 'vite'
import { chromium } from 'playwright'
import { composite } from './fixtures/hdri-composite.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import catalog from '../src/creative-scene/hdris.gen.json' with { type: 'json' }

const entry = catalog.hdris[0]
const file = new URL('../../backend/var/scene-hdris/scene-hdris/' + entry.file.name + '/content', import.meta.url)
const bytes = readFileSync(file)
const server = await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
  plugins: [
    {
      name: 'hdri-export',
      configureServer(vite) {
        vite.middlewares.use('/__shot__', async (_, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            await vite.transformIndexHtml(
              '/__shot__',
              '<script type="module">import {openShooter} from "/src/creative-scene/host/render.ts";import * as T from "three";window.T=T;window.openShooter=openShooter</script>',
            ),
          )
        })
      },
    },
  ],
})
const browser = await chromium.launch({
  args: ['--use-angle=metal', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu'],
})
try {
  await server.listen()
  const page = await browser.newPage()
  page.on('pageerror', (e) => console.error(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text().slice(0, 500))
  })
  await page.route('**/creative/scene-hdris/*', (route) =>
    route.request().url().endsWith(entry.file.name)
      ? route.fulfill({ body: bytes, contentType: 'image/vnd.radiance' })
      : route.fulfill({ status: 503 }),
  )
  if (process.argv.includes('--composite')) {
    const dir = new URL('../../backend/var/lookdev-review/06/', import.meta.url)
    mkdirSync(dir, { recursive: true })
    await page.exposeFunction('savePlate', (name, data) => {
      if (!/^[a-z]+[.](png|jpg)$/.test(name)) throw Error('Unexpected plate name')
      writeFileSync(new URL(name, dir), Buffer.from(data.split(',')[1], 'base64'))
    })
    await page.route('**/creative/scene-textures/*', (route) => {
      const name = new URL(route.request().url()).pathname.split('/').pop()
      const body = readFileSync(new URL('../../backend/var/scene-textures/scene-textures/' + name + '/content', import.meta.url))
      return route.fulfill({ body, contentType: name.endsWith('.jpg') ? 'image/jpeg' : 'image/png' })
    })
    const outdoor = catalog.hdris.find((e) => e.category === 'outdoor')
    await page.route('**/creative/scene-hdris/' + outdoor.file.name, (route) =>
      route.fulfill({
        body: readFileSync(new URL('../../backend/var/scene-hdris/scene-hdris/' + outdoor.file.name + '/content', import.meta.url)),
        contentType: 'image/vnd.radiance',
      }),
    )
  }
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__shot__')
  await page.waitForFunction(() => !!window.openShooter)
  if (process.argv.includes('--composite')) {
    const metrics = await page.evaluate(composite, catalog.hdris.find((e) => e.category === 'outdoor').id)
    console.log(metrics)
    assert.ok(metrics.edge > 0 && metrics.solid > 100000 && metrics.empty > 100000 && metrics.solidMeanError < 1)
    assert.equal(metrics.skyMismatch, 0)
    assert.ok(metrics.edgeError <= 1.5)
  }
  const result = await page.evaluate(
    async ([good, bad]) => {
      const scene = {
        objects: [],
        environment: { sky: { kind: 'hdri', hdri: good }, ambient: { color: '#ffffff', intensity: 0 }, fog: null },
        render: {
          mode: 'lit',
          engine: 'workbench',
          exposure_ev: 0,
          resolution: '1k',
          transparent_background: false,
          exposure_mode: 'ambient',
          exposure_compensation: 0,
          exposure_ev100: 12,
        },
      }
      const view = {
        position: [0, -4, 0],
        quaternion: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
        fov: 60,
        near: 0.05,
        far: 500,
        width: 256,
        height: 128,
      }
      const shooter = await window.openShooter(scene, {}, 'lit')
      try {
        async function draw(transparent) {
          const blob = await shooter.shoot(view, { kind: 'lit', type: 'image/png', transparent, use: 'export' })
          const image = await createImageBitmap(blob)
          const ctx = new OffscreenCanvas(view.width, view.height).getContext('2d')
          ctx.drawImage(image, 0, 0)
          image.close()
          const data = ctx.getImageData(0, 0, view.width, view.height).data
          let alpha = 0,
            rgb = 0
          for (let i = 0; i < data.length; i += 4) {
            alpha += data[i + 3]
            rgb += data[i] + data[i + 1] + data[i + 2]
          }
          return { alpha: alpha / (view.width * view.height), rgb }
        }
        const visible = await draw(false)
        const transparent = await draw(true)
        const change = (sky) =>
          shooter.setScene({ ...scene, environment: { ...scene.environment, sky: { ...scene.environment.sky, ...sky } } })
        await change({ rotation_deg: 90 })
        const turned = await draw(false)
        await change({ background_blur: 0.45 })
        const blurred = await draw(false)
        const clearBlur = await draw(true)
        await change({ background_visible: false, background_color: '#bf4400' })
        const flat = await draw(false)
        await change({ background_visible: false, background_color: '#bf4400', rotation_deg: 120 })
        const flatTurned = await draw(false)
        await change({ intensity: 0.25 })
        const dim = await draw(false)
        let initialFailure = ''
        try {
          const missing = await window.openShooter(
            { ...scene, environment: { ...scene.environment, sky: { kind: 'hdri', hdri: bad } } },
            {},
            'lit',
          )
          missing.close()
        } catch (e) {
          initialFailure = e.message
        }
        let reason = ''
        try {
          await change({ hdri: bad })
        } catch (e) {
          reason = e.message
        }
        return { visible, transparent, turned, blurred, clearBlur, reason, flat, flatTurned, dim, initialFailure }
      } finally {
        shooter.close()
      }
    },
    [entry.id, catalog.hdris[1].id],
  )
  console.log(result)
  assert.equal(result.visible.alpha, 255)
  assert.ok(result.visible.rgb > 0)
  assert.notEqual(result.visible.rgb, result.turned.rgb)
  assert.notEqual(result.visible.rgb, result.blurred.rgb)
  assert.equal(result.transparent.alpha, 0)
  assert.equal(result.clearBlur.alpha, 0)
  assert.match(result.reason, /HDRI/)
  assert.match(result.initialFailure, /HDRI/)
  assert.equal(result.flat.alpha, 255)
  assert.deepEqual(result.flat, result.flatTurned)
  assert.notEqual(result.flat.rgb, result.visible.rgb)
  assert.ok(result.dim.rgb < result.visible.rgb)
} finally {
  await browser.close()
  await server.close()
}
