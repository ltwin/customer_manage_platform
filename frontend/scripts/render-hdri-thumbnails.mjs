// node scripts/render-hdri-thumbnails.mjs --files <dir> [--calibrate]
// Only calibrate new entries. Changing the exposure of a published ID
// would invalidate existing shots without changing their fingerprints.
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const { values } = parseArgs({ options: { files: { type: 'string' }, only: { type: 'string' }, calibrate: { type: 'boolean' } } })
if (!values.files) throw Error('请用 --files 指定原件目录')
const root = fileURLToPath(new URL('../../backend/internal/creativescene/', import.meta.url))
const manifest = join(root, 'hdris.json')
const catalog = JSON.parse(readFileSync(manifest, 'utf8'))
const out = join(root, 'builtin_hdri_thumbnails')
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
  plugins: [
    {
      name: 'hdri-thumbnails',
      configureServer(vite) {
        vite.middlewares.use('/__hdri__', async (_, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            await vite.transformIndexHtml(
              '/__hdri__',
              `<body><script type="module">
        import * as T from 'three'
        import {HDRLoader} from 'three/addons/loaders/HDRLoader.js'
        import {EXRLoader} from 'three/addons/loaders/EXRLoader.js'
        Object.assign(window,{T,HDRLoader,EXRLoader})
      </script></body>`,
            ),
          )
        })
      },
    },
  ],
})
try {
  await server.listen()
  for (const entry of catalog.hdris) {
    if (values.only && entry.id !== values.only) continue
    const { name, format } = entry.file
    const path = join(values.files, name)
    const data = readFileSync(existsSync(path) ? path : join(values.files, 'scene-hdris', name, 'content'))
    if (createHash('sha256').update(data).digest('hex') + '.' + format !== name) throw Error(name)
    const page = await browser.newPage()
    await page.route('**/__original__', (route) => route.fulfill({ body: data }))
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__hdri__')
    await page.waitForFunction(() => !!window.T)
    const result = await page.evaluate(
      async ({ entry, calibrate }) => {
        const { T, HDRLoader, EXRLoader } = window
        const loader = entry.file.format === 'hdr' ? new HDRLoader() : new EXRLoader()
        const texture = await loader.setDataType(T.FloatType).loadAsync('/__original__')
        const { width, height, data } = texture.image
        if (width !== entry.file.width || height !== entry.file.height) throw Error('尺寸不符')
        // A Lambertian 18% sphere averaged over all normals has outgoing
        // luminance 0.18 * mean incoming radiance. Weight rows by solid angle.
        let total = 0,
          area = 0
        for (let y = 0; y < height; y++) {
          const weight = Math.sin((Math.PI * (y + 0.5)) / height)
          for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4
            for (let k = i; k < i + 3; k++) data[k] = Math.min(60000, Math.max(0, data[k]))
            total += weight * (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2])
          }
          area += weight * width
        }
        const ev = calibrate ? Number((-Math.log2(total / area)).toFixed(4)) : entry.ev_offset
        if (!Number.isFinite(ev) || Math.abs(ev) > 10) throw Error('EV 超出范围')
        const renderer = new T.WebGLRenderer({ preserveDrawingBuffer: true })
        renderer.setSize(512, 256)
        renderer.toneMapping = T.AgXToneMapping
        renderer.toneMappingExposure = 2 ** ev
        const scene = new T.Scene()
        texture.generateMipmaps = true
        texture.minFilter = T.LinearMipmapLinearFilter
        texture.needsUpdate = true
        scene.add(new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ map: texture })))
        renderer.render(scene, new T.OrthographicCamera(-1, 1, 1, -1, -1, 1))
        const url = renderer.domElement.toDataURL('image/webp', 0.93)
        if (!url.startsWith('data:image/webp')) throw Error('WebP 编码失败')
        return { ev, gray: ((0.18 * total) / area) * 2 ** ev, body: url.split(',')[1] }
      },
      { entry, calibrate: values.calibrate },
    )
    await page.close()
    entry.ev_offset = result.ev
    console.log(entry.id, result.ev, result.gray)
    writeFileSync(join(out, entry.id.replace('@', '_') + '.webp'), Buffer.from(result.body, 'base64'))
  }
  if (values.calibrate) writeFileSync(manifest, JSON.stringify(catalog, null, 2) + '\n')
} finally {
  await browser.close()
  await server.close()
}
