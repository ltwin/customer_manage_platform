// 用本机已安装的前端依赖打包当前工作树的合成与导出实现。只回放已读出的 LTI1。
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join, resolve, dirname, extname } from 'node:path'
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'

const root = process.cwd()
const data = resolve(process.argv[2] ?? 'var/m00')
const common = dirname(
  execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    encoding: 'utf8',
  }).trim(),
)
const deps = [root, common]
  .map((r) => join(r, 'frontend/node_modules'))
  .find((p) => existsSync(join(p, 'playwright')))
assert(deps, '请先准备好主检出或本工作树的前端依赖')
const local = createRequire(join(deps, '..', 'package.json'))
const pkg = JSON.parse(readFileSync(join(root, 'frontend/package-lock.json')))
for (const name of ['playwright', 'vite', 'fflate', '@jsquash/jpeg', '@jsquash/webp']) {
  assert.equal(
    JSON.parse(readFileSync(join(deps, name, 'package.json'))).version,
    pkg.packages['node_modules/' + name].version,
    name,
  )
}
const { build } = await import(pathToFileURL(local.resolve('vite')))
const { chromium } = local('playwright')
const native = join(data, 'native')
const out = join(data, 'webgpu')
mkdirSync(out, { recursive: true })
const scratch = mkdtempSync(join(out, 'bundle-'))
const endpoint = 'http://127.0.0.1:38174'
const cases = [
  'adopt/V1',
  'adopt/hand',
  'adopt/V2',
  'cold/cold',
  'rework/notch',
  'rework/named',
  'rework/showV1',
  'rework/showV2',
  'rework/showNotch',
  'reopen/cold',
  'rollback/restored',
]
if (JSON.parse(readFileSync(join(native, 'summary.json'))).live_cases === 2)
  cases.push('reopen/patch-a', 'reopen/patch-b', 'reopen/manual-a', 'reopen/manual-b')
const result = { frames: [] }
let browser
try {
  writeFileSync(
    join(scratch, 'index.html'),
    '<meta charset="utf-8"><script type="module" src="/entry.js"></script>',
  )
  writeFileSync(
    join(scratch, 'entry.js'),
    `
    import { ImageCompositor } from 'suite/engine/compositor.ts'
    import { ImageGpuDevice } from 'suite/engine/device.ts'
    import { TileWorkerPool } from 'suite/workers/pool.ts'
    import { toCompositorScene } from 'suite/engine/renderEdits.ts'
    import { runStripedExport } from 'suite/engine/export.ts'
    window.render = async frame => {
      const gpu = new ImageGpuDevice()
      const pool = new TileWorkerPool(1)
      let compositor
      try {
        const { device, epoch } = await gpu.initialize()
        const info = device.adapterInfo
        const errors = []
        device.addEventListener('uncapturederror',event=>errors.push(event.error.message))
        pool.bumpDeviceEpoch(epoch)
        const scene = toCompositorScene(frame,new Map(Object.entries(frame.manifests)),pool.currentRevisionEpoch,null)
        compositor = new ImageCompositor({
          gpu,pool,canvas:document.createElement('canvas'),accountID:'m00-test',
          resolveTickets: async ids => new Map(ids.map(id=>[id,location.origin+'/tiles/'+id])),
        })
        const reply = await runStripedExport(compositor,{scene,outputWidth:frame.canvas.width,outputHeight:frame.canvas.height,format:'png',quality:1})
        await device.queue.onSubmittedWorkDone()
        if(errors.length)throw new Error(errors.join(' / '))
        const url=await new Promise((ok,no)=>{
          const reader = new FileReader()
          reader.onerror=()=>no(reader.error)
          reader.onload=()=>ok(reader.result)
          reader.readAsDataURL(new Blob([reply.bytes],{type:reply.mime}))
        })
        return {data:url.split(',')[1],gpu:info && [info.vendor,info.architecture,info.description,info.isFallbackAdapter]}
      } finally {compositor?.dispose();pool.dispose();gpu.dispose()}
    }
  `,
  )
  await build({
    root: scratch,
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: 'warn',
    resolve: {
      alias: {
        suite: join(root, 'frontend/src/creative-image'),
        fflate: join(deps, 'fflate/esm/browser.js'),
        '@jsquash': join(deps, '@jsquash'),
      },
    },
    build: { target: 'esnext', minify: false },
    worker: { format: 'es' },
  })
  browser = await chromium.launch({
    headless: true,
    args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-background-networking'],
  })
  result.browser = browser.version()
  for (const name of cases) {
    const frame = JSON.parse(readFileSync(join(native, name + '.json')))
    const context = await browser.newContext({ serviceWorkers: 'block' })
    const ids = new Set()
    const errors = []
    const start = performance.now()
    try {
      await context.route('**/*', async (route) => {
        const { origin, pathname } = new URL(route.request().url())
        if (origin !== endpoint) {
          errors.push('外部请求被拦截')
          return route.abort()
        }
        if (pathname === '/' || /^\/assets\/[\w.-]+$/.test(pathname)) {
          const file = pathname === '/' ? 'index.html' : pathname.slice(1)
          const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' }[
            extname(file)
          ]
          return route.fulfill({ path: join(scratch, 'dist', file), contentType })
        }
        if (/^\/tiles\/cimgt_[0-9a-f-]+$/.test(pathname)) {
          const id = pathname.split('/').pop()
          ids.add(id)
          return route.fulfill({
            path: join(native, dirname(name), 'tiles', id + '.lti1'),
            contentType: 'application/octet-stream',
          })
        }
        return route.fulfill({ status: 404 })
      })
      const page = await context.newPage()
      page.on('pageerror', (e) => errors.push(String(e)))
      page.on('console', (e) => {
        if (e.type() === 'error') console.error(e.text().slice(0, 380))
      })
      await page.goto(endpoint)
      const { data: encoded, gpu } = await page.evaluate(
        async (f) =>
          Promise.race([
            window.render(f),
            new Promise((_, no) => setTimeout(() => no(new Error('浏览器回放超时')), 30000)),
          ]),
        frame,
      )
      assert.deepEqual(errors, [])
      assert(ids.size > 0)
      const png = Buffer.from(encoded, 'base64')
      writeFileSync(join(out, name.replace('/', '-') + '.png'), png)
      result.gpu = gpu
      const info = { name, tiles: ids.size, bytes: png.length, ms: Math.round(performance.now() - start) }
      console.log(name, info.tiles, info.ms, gpu)
      result.frames.push(info)
    } finally {
      await context.close()
    }
  }
  writeFileSync(join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n')
} finally {
  await browser?.close()
  rmSync(scratch, { recursive: true, force: true })
}
