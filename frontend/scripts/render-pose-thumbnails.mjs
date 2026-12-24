// Run from frontend/: node scripts/render-pose-thumbnails.mjs --files <dir> [--only <id>] [--model <id>]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import models from '../src/creative-scene/builtinModels.gen.json' with { type: 'json' }
import catalog from '../src/creative-scene/builtinPoses.gen.json' with { type: 'json' }
import guides from '../src/shootpose/guides.json' with { type: 'json' }

const { values } = parseArgs({
  options: {
    files: { type: 'string' },
    only: { type: 'string' },
    model: { type: 'string', default: 'body_female@1' },
  },
})
if (!values.files) {
  console.error('usage: node scripts/render-pose-thumbnails.mjs --files <dir> [--only <id>] [--model <id>]')
  process.exit(2)
}

const model = models.models.find(({ id }) => id === values.model)
if (!model?.rig?.humanoid) throw new Error(`找不到内置人形模型 ${values.model}`)
// A bones-only thumbnail would silently remove the weapon, support and authored framing.
if (values.only && Object.hasOwn(guides, values.only))
  throw new Error(`${values.only} 带预演示范，请用 scripts/poses/publish.mjs 维护缩略图`)
const ids = catalog.poses.map(({ id }) => id).filter((id) => !Object.hasOwn(guides, id) && (!values.only || id === values.only))
if (values.only && !ids.length) throw new Error(`找不到内置姿态 ${values.only}`)
const name = model.glb.name
const glb = [
  join(values.files, name),
  join(values.files, 'scene-models', name, 'content'),
  join(values.files, 'models', name),
].find(existsSync)
if (!glb) throw new Error(`未在 ${values.files} 中找到 ${model.id} 的文件 ${name}`)
const bytes = readFileSync(glb)
const output = fileURLToPath(new URL('../../backend/internal/creativescene/builtin_thumbnails/poses/', import.meta.url))

const path = '/__pose_thumbnails__'
const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
  plugins: [{
    name: 'pose-thumbnails',
    configureServer(vite) {
      vite.middlewares.use(path, async (_req, res) => {
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml(path, '<html><head></head><body><script type="module" src="/scripts/fixtures/pose-thumbnails.ts"></script></body></html>'))
      })
    },
  }],
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({
    headless: true,
    args: process.platform === 'darwin'
      ? ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu']
      : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  })
  const page = await browser.newPage()
  page.on('pageerror', (error) => console.error('page:', error.message))
  await page.route(`**/api/v1/creative/scene-models/${name}`, (route) =>
    route.fulfill({ body: bytes, contentType: 'model/gltf-binary' }),
  )
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${path}`)
  await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 })
  mkdirSync(output, { recursive: true })
  for (const id of ids) {
    try {
      const dataURL = await page.evaluate(([id, model]) => window.renderBuiltinPose(id, model), [id, model.id])
      const prefix = 'data:image/webp;base64,'
      if (!dataURL.startsWith(prefix)) throw new Error('Chromium 未返回 WebP')
      const webp = Buffer.from(dataURL.slice(prefix.length), 'base64')
      if (webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 8, 12) !== 'WEBP')
        throw new Error('WebP 文件头无效')
      const file = join(output, `${id.replace('@', '_')}.webp`)
      writeFileSync(file, webp)
      console.log(`${id} → ${file}`)
    } catch (error) {
      console.error(`${id}: ${error.message}`)
      process.exitCode = 1
    }
  }
} finally {
  try {
    await browser?.close()
  } finally {
    await server.close()
  }
}
