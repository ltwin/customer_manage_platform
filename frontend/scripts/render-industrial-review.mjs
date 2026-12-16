// Local blind review of the first four L1 materials. Uses the immutable
// local stores, not a network server or a customer document.
import { createServer } from 'vite'
import { chromium } from 'playwright'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const local = join(root, '../backend/var')
const out = join(local, 'lookdev-review')
mkdirSync(out, { recursive: true })
const read = (name) => JSON.parse(readFileSync(join(root, '../backend/internal/creativescene', name + '.json'), 'utf8'))
const materials = read('materials').materials
const items = ['black_grip_rubber', 'brushed_aluminium', 'black_engineering_plastic', 'powder_coated_steel'].map((id) =>
  materials.find((m) => m.id === id + '@1'),
)
const hdris = read('hdris').hdris
const allowed = new Set([
  ...items.flatMap((m) => m.files.map((f) => 'scene-textures/' + f.name)),
  ...hdris.map((e) => 'scene-hdris/' + e.file.name),
])
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
  plugins: [
    {
      name: 'review',
      configureServer(vite) {
        vite.middlewares.use('/__review__', async (_, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            await vite.transformIndexHtml(
              '/__review__',
              `<script type="module">
        import * as T from 'three/webgpu'
        import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js'
        import {decodePanorama} from '/src/creative-scene/world/hdri.ts'
        Object.assign(window,{T,RoundedBoxGeometry,decodePanorama})
      </script>`,
            ),
          )
        })
        vite.middlewares.use('/__maps__', (req, res) => {
          const key = req.url.slice(1)
          if (!allowed.has(key)) {
            res.statusCode = 404
            res.end()
            return
          }
          res.end(readFileSync(join(local, key.split('/')[0], key, 'content')))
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
  page.on('pageerror', (e) => console.error(e))
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__review__')
  await page.waitForFunction(() => !!window.T)
  await page.exposeFunction('saveReview', (name, url) =>
    writeFileSync(join(out, name + '.jpg'), Buffer.from(url.split(',')[1], 'base64')),
  )
  await page.evaluate(
    async ({ items, hdris }) => {
      const { T, RoundedBoxGeometry } = window
      const renderer = new T.WebGPURenderer({ antialias: true, preserveDrawingBuffer: true })
      await renderer.init()
      renderer.setSize(3840, 2160)
      renderer.toneMapping = T.AgXToneMapping
      renderer.shadowMap.enabled = true
      renderer.shadowMap.type = T.PCFShadowMap
      const scene = new T.Scene()
      scene.background = new T.Color('#474943')
      const camera = new T.PerspectiveCamera(24, 16 / 9, 0.01, 10)
      camera.position.set(0.24, 0.38, 1.36)
      camera.lookAt(0, 0.17, 0)
      const mesh = (parent, g, m, x, y, z) => {
        const o = new T.Mesh(g, m)
        o.position.set(x, y, z)
        o.receiveShadow = o.castShadow = true
        parent.add(o)
        return o
      }
      const mat = (params) => new T.MeshPhysicalNodeMaterial(params)
      const stage = mat({ color: 0x56585c, roughness: 0.75 })
      mesh(scene, new T.PlaneGeometry(8, 8), stage, 0, 0, 0).rotation.x = -Math.PI / 2
      const clay = mat({ color: 0xd5d5d5, roughness: 0.76 })
      const samples = []
      for (const [i, entry] of items.entries()) {
        const p = entry.defaults
        const m = mat({
          color: p.color,
          metalness: p.metalness,
          roughness: p.roughness,
          ior: p.ior ?? 1.5,
          clearcoat: p.clearcoat ?? 0,
          clearcoatRoughness: p.clearcoat_roughness ?? 0,
          anisotropy: p.anisotropy ?? 0,
        })
        for (const [k, prop] of [
          ['base_color', 'map'],
          ['normal', 'normalMap'],
          ['roughness', 'roughnessMap'],
        ]) {
          const tex = await new T.TextureLoader().loadAsync('/__maps__/scene-textures/' + entry.maps[k].file)
          tex.wrapS = tex.wrapT = T.RepeatWrapping
          tex.repeat.set(0.2 / entry.size_m, 0.25 / entry.size_m)
          tex.anisotropy = 8
          if (k === 'base_color') tex.colorSpace = T.SRGBColorSpace
          m[prop] = tex
        }
        const group = new T.Group()
        group.position.x = (i - 1.5) * 0.237
        group.rotation.y = -0.16
        scene.add(group)
        const block = (w, h, d, r, x, y, z) => mesh(group, new RoundedBoxGeometry(w, h, d, 6, r), clay, x, y, z)
        block(0.201, 0.25, 0.076, 0.01, 0, 0.125, 0)
        block(0.187, 0.168, 0.012, 0.005, 0, 0.152, 0.041)
        block(0.17, 0.021, 0.019, 0.003, 0, 0.039, 0.044)
        for (const x of [-0.058, 0.058]) block(0.025, 0.038, 0.018, 0.004, x, 0.069, 0.051)
        samples.push([group, m])
      }
      for (const [x, m] of [
        [-0.075, mat({ color: new T.Color(0.18, 0.18, 0.18), roughness: 1 })],
        [0.075, mat({ metalness: 1, roughness: 0.025 })],
      ]) {
        mesh(scene, new T.SphereGeometry(0.057, 72, 48), m, x, 0.307, 0)
      }
      const rim = new T.DirectionalLight(0xfff5e8, 0)
      rim.position.set(-1, 0.75, -0.48)
      rim.castShadow = true
      rim.shadow.mapSize.set(2048, 2048)
      Object.assign(rim.shadow.camera, { left: -0.8, right: 0.8, top: 0.8, bottom: -0.8, near: 0.01, far: 4 })
      rim.shadow.camera.updateProjectionMatrix()
      rim.shadow.normalBias = 0.00035
      scene.add(rim)
      const pmrem = new T.PMREMGenerator(renderer)
      for (const [name, key, angle, power] of [
        ['01-clay', 'studio_softbox', 0, 0],
        ['01-a', 'studio_softbox', 0, 0],
        ['01-b', 'studio_softbox', 45, 0],
        ['01-c', 'studio_softbox', 90, 0],
        ['02-b', 'studio_umbrella', 155, 3],
        ['02-c', 'abandoned_workshop', 25, 0],
      ]) {
        const e = hdris.find((x) => x.id === key + '@1')
        if (!window.maps) window.maps = new Map()
        if (!window.maps.has(key)) {
          const raw = await fetch('/__maps__/scene-hdris/' + e.file.name)
          const { data, width, height } = await window.decodePanorama(await raw.arrayBuffer())
          const map = new T.DataTexture(data, width, height, T.RGBAFormat, T.HalfFloatType)
          map.mapping = T.EquirectangularReflectionMapping
          map.minFilter = map.magFilter = T.LinearFilter
          map.needsUpdate = true
          window.maps.set(key, pmrem.fromEquirectangular(map))
          map.dispose()
        }
        scene.environment = window.maps.get(key).texture
        scene.environmentRotation.y = (angle * Math.PI) / 180
        scene.environmentIntensity = 2 ** e.ev_offset * (power ? 0.35 : 1)
        rim.intensity = power
        for (const [group, m] of samples) for (const part of group.children) part.material = name === '01-clay' ? clay : m
        renderer.render(scene, camera)
        await window.saveReview(name, renderer.domElement.toDataURL('image/jpeg', 0.97))
      }
    },
    { items, hdris },
  )
  console.log('Review files:', out)
} finally {
  await browser.close()
  await server.close()
}
