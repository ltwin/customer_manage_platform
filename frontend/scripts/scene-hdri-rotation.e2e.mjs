// A split red/blue environment should swap both the backdrop and the
// specular reflection under a half turn. Run on Metal and WebGL2.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const server = await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
  plugins: [
    {
      name: 'rotation',
      configureServer(vite) {
        vite.middlewares.use('/__rotation__', async (_, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            await vite.transformIndexHtml(
              '/__rotation__',
              '<script type="module">import * as T from "three/webgpu"; import {installPanorama as install} from "/src/creative-scene/render/panorama.ts";import {environmentLookup} from "/src/creative-scene/render/trace/tables.ts";window.environmentLookup=environmentLookup;window.install=install;window.T=T</script>',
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
  for (const forceWebGL of [false, true]) {
    const page = await browser.newPage()
    page.on('pageerror', (e) => console.error(e.message))
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__rotation__')
    await page.waitForFunction(() => !!window.T)
    const result = await page.evaluate(async (forceWebGL) => {
      const { T } = window
      const renderer = new T.WebGPURenderer({ forceWebGL })
      await renderer.init()
      const scene = new T.Scene()
      const camera = new T.PerspectiveCamera(45, 1, 0.1, 10)
      camera.position.z = 3
      const pixels = new Uint8Array(256 * 128 * 4)
      for (let i = 0; i < pixels.length / 4; i++) {
        pixels[4 * i + (i % 256 < 128 ? 0 : 2)] = 190
        pixels[4 * i + 3] = 255
      }
      const map = new T.DataTexture(pixels, 256, 128)
      map.mapping = T.EquirectangularReflectionMapping
      map.needsUpdate = true
      const pmrem = new T.PMREMGenerator(renderer)
      const baked = pmrem.fromEquirectangular(map)
      scene.environment = scene.background = baked.texture
      const m = new T.MeshStandardNodeMaterial({ metalness: 1, roughness: 0.15 })
      const sphere = new T.Mesh(new T.SphereGeometry(0.72, 64, 32), m)
      scene.add(sphere)
      const target = new T.RenderTarget(64, 64)
      renderer.setRenderTarget(target)
      const shots = []
      for (const r of [0, Math.PI]) {
        scene.environmentRotation.y = scene.backgroundRotation.y = r
        renderer.render(scene, camera)
        const read = async (x) => Array.from(await renderer.readRenderTargetPixelsAsync(target, x, 32, 1, 1)).slice(0, 3)
        shots.push({ back: await read(3), metal: await read(32) })
      }
      const sky = window.install(scene, { texture: map, environment: baked.texture })
      camera.layers.enable(29)
      camera.up.set(0, 0, 1)
      camera.position.set(0, -3, 0)
      camera.lookAt(0, 0, 0)
      // The tracing pass samples the same PMREM in a quad without a
      // material rotation. Its packed lookup must yield the same local
      // direction as the panorama, including a non-axis-aligned turn.
      for (const rotation_deg of [0, 37, 90, 180, 327]) {
        sky.update({ kind:'hdri', rotation_deg, intensity:1.7 })
        const lookup = new T.Matrix3().fromArray(window.environmentLookup(scene))
        const direction = new T.Vector3(.1, -.4, .8).normalize()
        const expected = direction.clone().applyEuler(scene.backgroundRotation)
        if (expected.applyMatrix3(lookup).distanceTo(direction) > 1e-6 || scene.environmentIntensity !== 1.7)
          throw new Error('trace and backdrop have different orientations or intensities')
      }
      const actual = []
      for (const angle of [0, 180]) {
        for (const blur of [0, 0.12]) {
          sky.update({ kind: 'hdri', rotation_deg: angle, background_blur: blur })
          renderer.render(scene, camera)
          const read = async (x) => Array.from(await renderer.readRenderTargetPixelsAsync(target, x, 32, 1, 1)).slice(0, 4)
          actual.push({ angle, blur, back: await read(3), metal: await read(32) })
        }
      }
      sky.update({ kind: 'hdri', rotation_deg: 0 })
      camera.layers.disable(29)
      renderer.setClearColor(0, 0)
      renderer.render(scene, camera)
      const alpha = Array.from(await renderer.readRenderTargetPixelsAsync(target, 3, 32, 1, 1))[3]
      const reflected = Array.from(await renderer.readRenderTargetPixelsAsync(target, 32, 32, 1, 1))
      sky.dispose()
      const gpu = renderer.backend.isWebGPUBackend === true
      target.dispose()
      m.dispose()
      sphere.geometry.dispose()
      map.dispose()
      baked.dispose()
      pmrem.dispose()
      await renderer.dispose()
      return { gpu, shots, actual, alpha, reflected }
    }, forceWebGL)
    console.log(JSON.stringify(result))
    assert.equal(result.gpu, !forceWebGL)
    for (const k of ['back', 'metal']) {
      const [a, b] = result.shots.map((s) => s[k][0] - s[k][2])
      assert.ok(a * b < -100, k + ' did not rotate')
    }
    for (const { angle, back, metal } of result.actual) {
      assert.ok(back[angle ? 2 : 0] > 100 && metal[angle ? 0 : 2] > 100)
    }
    assert.equal(result.alpha, 0)
    assert.ok(result.reflected[2] > 100)
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
