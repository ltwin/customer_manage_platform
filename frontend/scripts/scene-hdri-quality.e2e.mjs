// Measure the real export host against a separate pinhole reprojection of a
// known 8K test chart. The compact RGBE chart uses 32px bands and fine
// horizontal line pairs. No originals, account or application server needed.
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { chromium } from 'playwright'
import catalog from '../src/creative-scene/hdris.gen.json' with { type: 'json' }

const side = Number(process.argv[2] ?? 4096)
assert.ok([4096, 8192].includes(side))
const lights = process.argv.includes('--lights')
// Keep two independently rendered GI views resident during export.
const multi = process.argv.includes('--multi')
const gi = process.argv.includes('--gi')
const forceGL = process.argv.includes('--webgl2')
assert.ok(!(multi || gi) || (lights && !forceGL), 'GI stress requires WebGPU and --lights')
const bytes = Buffer.alloc(4096 * (4 + 4 * 2 * 256))
let offset = 0
for (let y = 0; y < 4096; y++) {
  bytes.set([2, 2, 32, 0], offset)
  offset += 4
  for (let c = 0; c < 4; c++)
    for (let x = 0; x < 256; x++) {
      bytes[offset++] = 160
      bytes[offset++] =
        c === 3 ? 128 : Math.round(109 + 50 * Math.cos((x + 5 * c) * 0.19) + 40 * Math.sin(y * 0.026 + c) + (y % 64 < 2 ? 40 : 0))
    }
}
const body = Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4096 +X 8192\n'), bytes])
const server = await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
  plugins: [
    {
      name: 'hdr-quality',
      configureServer(vite) {
        vite.middlewares.use('/__chart__', async (_, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            await vite.transformIndexHtml(
              '/__chart__',
              `<script type="module">
        import {openShooter} from '/src/creative-scene/host/render.ts'
        import {gpuTestHooks} from '/src/creative-scene/render/gpu.ts'
        import * as T from 'three'
        Object.assign(window,{openShooter,gpuTestHooks,T})
      </script>`,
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
  page.on('console', (m) => {
    if (m.type() === 'error' || m.text().includes('scene renderer')) console.log(m.text().slice(0, 180))
  })
  await page.route('**/creative/scene-hdris/*', (route) => route.fulfill({ body, contentType: 'image/vnd.radiance' }))
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__chart__')
  await page.waitForFunction(() => !!window.openShooter)
  const result = await page.evaluate(
    async ({ width, entry, forceGL, lights, multi, gi }) => {
      const { T, openShooter, gpuTestHooks } = window
      const height = width / 2
      gpuTestHooks.forceWebGL = forceGL
      // Count live GPU texture payloads, not process RSS or driver overhead.
      let used = 0,
        peak = 0
      if (window.GPUDevice && !forceGL) {
        const create = GPUDevice.prototype.createTexture
        GPUDevice.prototype.createTexture = function (desc) {
          const t = create.call(this, desc)
          const channels = t.format.startsWith('rgba') || t.format.startsWith('bgra') ? 4 : t.format.startsWith('rg') ? 2 : 1
          const bpp = t.format.startsWith('depth') ? 4 : channels * (t.format.includes('16') ? 2 : t.format.includes('32') ? 4 : 1)
          let size = 0
          for (let m = 0; m < t.mipLevelCount; m++)
            size += Math.max(t.width >> m, 1) * Math.max(t.height >> m, 1) * bpp * t.depthOrArrayLayers * t.sampleCount
          used += size
          peak = Math.max(peak, used)
          const destroy = t.destroy.bind(t)
          t.destroy = () => {
            used -= size
            size = 0
            destroy()
          }
          return t
        }
      }
      const scene = {
        objects: [],
        environment: {
          sky: { kind: 'hdri', hdri: entry.id, intensity: 2 ** -entry.ev_offset },
          ambient: { color: '#ffffff', intensity: 0 },
          fog: null,
        },
        render: {
          mode: 'lit',
          engine: gi ? 'realtime_gi' : 'workbench',
          exposure_ev: 0,
          resolution: width === 8192 ? '8k' : '4k',
          transparent_background: false,
          exposure_mode: 'ambient',
          exposure_compensation: 0,
          exposure_ev100: 12,
        },
      }
      if (lights) {
        const add = (position, props) => {
          const order = scene.objects.length
          scene.objects.push({
            id: 'sobj_' + String(order + 1).padStart(21, '0'),
            order,
            name: 'fixture ' + order,
            parent_id: null,
            visible: true,
            locked: false,
            transform: { position, scale: [1, 1, 1], rotation: [0, 0, 0, 1] },
            ...props,
          })
        }
        for (let i = 0; i < 8; i++) {
          const angle = (i * Math.PI) / 4
          add([2 * Math.cos(angle), 1.4, 2 * Math.sin(angle)], {
            kind: 'light',
            light: { type: 'point', cast_shadow: true, intensity: 0.2, color: '#ffffff', radius_m: 0 },
          })
        }
        for (let i = -2; i <= 2; i++)
          add([i * 1.4, -0.5, 0], {
            kind: 'primitive',
            primitive: { builtin: 'box@1', params: { width: 1, height: 1, depth: 1 } },
            material_slots: { main: { preset: 'principled@1', params: { metalness: 1, roughness: 0.15, color: '#efefef' } } },
          })
      }
      const start = performance.now()
      const shooter = await openShooter(scene, {}, 'lit')
      const framing = {
        position: [0, -4, 0],
        quaternion: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
        fov: 60,
        near: 0.05,
        far: 500,
        width,
        height,
      }
      let image
      const views = []
      let viewMiB = 0
      try {
        if (multi) {
          const giScene = { ...scene, render: { ...scene.render, engine: 'realtime_gi', resolution: '1k' } }
          for (const x of [-0.5, 0.5]) {
            const view = await openShooter(giScene, {}, 'lit')
            views.push(view)
            const frame = { ...framing, position: [x, -4, 0], width: 768, height: 384 }
            await view.shoot(frame, { kind: 'lit', type: 'image/png', use: 'view' })
            await view.confirm()
            if (!view.world) throw Error('GI view has no world-space trace')
          }
          viewMiB = Math.round(used / 1048576)
        }
        const blob = await shooter.shoot(framing, { kind: 'lit', type: 'image/png', use: 'export', transparent: lights })
        await shooter.confirm()
        if (gi && !shooter.world) throw Error('GI export has no world-space trace')
        image = await createImageBitmap(blob)
        if (image.width !== width || image.height !== height) throw Error('unexpected export size')
      } finally {
        for (const view of views) view.close()
        shooter.close()
      }
      const elapsed = Math.round(performance.now() - start)
      if (lights) {
        const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
        const pixel = (x, y) => {
          ctx.clearRect(0, 0, 1, 1)
          ctx.drawImage(image, x, y, 1, 1, 0, 0, 1, 1)
          return [...ctx.getImageData(0, 0, 1, 1).data]
        }
        const center = pixel(width / 2, height / 2),
          corner = pixel(0, 0)
        image.close()
        return {
          width,
          height,
          elapsed,
          gi,
          views: views.length,
          viewMiB,
          textureMiB: peak ? Math.round(peak / 1048576) : null,
          center,
          corner,
        }
      }
      // Independent reference. Evaluate the analytic chart in equirectangular
      // coordinates at each pixel, bilinear-filter it, then apply AgX/sRGB.
      const renderer = new T.WebGLRenderer({ preserveDrawingBuffer: true })
      // Chrome can silently shrink an 8192×4096 default framebuffer.
      // Reproject in exact-size strips to keep the pixel centres aligned.
      const rows = 256
      renderer.setSize(width, rows)
      const gl = renderer.getContext()
      if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== rows) throw Error('reference framebuffer resized')
      renderer.toneMapping = T.AgXToneMapping
      const refScene = new T.Scene()
      const material = new T.ShaderMaterial({
        uniforms: { center: { value: 0 }, scale: { value: rows / height } },
        vertexShader:
          'uniform float center,scale; varying vec2 screen;void main(){screen=vec2(position.x,center+position.y*scale);gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader: `
      varying vec2 screen;
      vec3 chart(float x,float y){
        vec3 c=vec3(0.,1.,2.);
        float line=mod(y,64.)<2.?40.:0.;
        return floor(109.5+50.*cos((floor(x/32.)+5.*c)*.19)+40.*sin(y*.026+c)+line)/255.;
      }
      void main(){
        vec3 d=normalize(vec3(screen.x*2., screen.y, -sqrt(3.)));
        vec2 st=vec2(.5+atan(d.z,d.x)/6.28318530718,.5-asin(d.y)/3.14159265359)*vec2(8192.,4096.)-.5;
        vec2 p=floor(st), f=fract(st);
        vec3 a=mix(chart(p.x,p.y),chart(p.x+1.,p.y),f.x);
        vec3 b=mix(chart(p.x,p.y+1.),chart(p.x+1.,p.y+1.),f.x);
        gl_FragColor=vec4(mix(a,b,f.y),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
      })
      refScene.add(new T.Mesh(new T.PlaneGeometry(2, 2), material))
      const camera = new T.OrthographicCamera(-1, 1, 1, -1, -1, 1)
      const ctx = new OffscreenCanvas(width, 8).getContext('2d', { willReadFrequently: true })
      const strip = (img, y) => {
        ctx.drawImage(img, 0, y, width, 8, 0, 0, width, 8)
        return ctx.getImageData(0, 0, width, 8).data
      }
      const lum = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
      const c1 = 2.55 ** 2,
        c2 = 7.65 ** 2
      let score = 0
      for (let y = 0; y < height; y += 8) {
        if (y % rows === 0) {
          material.uniforms.center.value = 1 - (2 * y + rows) / height
          renderer.render(refScene, camera)
        }
        const a = strip(image, y),
          b = strip(renderer.domElement, y % rows)
        for (let x = 0; x < width; x += 8) {
          let ma = 0,
            mb = 0,
            aa = 0,
            bb = 0,
            ab = 0
          for (let j = 0; j < 8; j++)
            for (let k = 0; k < 8; k++) {
              const i = (j * width + x + k) * 4,
                u = lum(a, i),
                v = lum(b, i)
              ma += u
              mb += v
              aa += u * u
              bb += v * v
              ab += u * v
            }
          ma /= 64
          mb /= 64
          score +=
            ((2 * ma * mb + c1) * (2 * (ab / 64 - ma * mb) + c2)) /
            ((ma * ma + mb * mb + c1) * (aa / 64 - ma * ma + bb / 64 - mb * mb + c2))
        }
      }
      if (image.width !== width || image.height !== height) throw Error('unexpected export size')
      image.close()
      renderer.dispose()
      return {
        width,
        height,
        elapsed,
        textureMiB: peak ? Math.round(peak / 1048576) : null,
        ssim: (score * 64) / (width * height),
      }
    },
    { width: side, entry: catalog.hdris[0], forceGL, lights, multi, gi },
  )
  console.log(result)
  if (lights) {
    assert.equal(result.corner[3], 0)
    assert.equal(result.center[3], 255)
    assert.ok(result.center[0] + result.center[1] + result.center[2] > 0)
  } else assert.ok(result.ssim >= 0.98)
} finally {
  await browser.close()
  await server.close()
}
