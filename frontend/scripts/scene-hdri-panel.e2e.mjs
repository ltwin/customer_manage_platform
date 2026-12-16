// Exercise the environment controls in isolation. The HTTP fixture mimics
// one account; worker, quota, tickets and authorization run in Go tests.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { chromium } from 'playwright'

const data = readFileSync(new URL('../../backend/internal/creativemedia/hdr/testdata/rle.hdr', import.meta.url))
const thumb = readFileSync(new URL('../src/creative-canvas/assets/builtin/hdri/studio_softbox_1.webp', import.meta.url))
const server = await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
  plugins: [
    {
      name: 'panel',
      configureServer(vite) {
        vite.middlewares.use('/__panel__', async (_, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            await vite.transformIndexHtml(
              '/__panel__',
              `
        <div class="cc-scene-editor" data-theme="dark"><main id="panel" style="width:290px;overflow:auto"></main></div>
        <script type="module">
        import {createElement as h,useState} from 'react'
        import {createRoot} from 'react-dom/client'
        import '/src/index.css'
        import '/src/creative-canvas/editor/workspace.css'
        import '/src/creative-scene/scene.css'
        import {useInspection} from '/src/creative-scene/state/inspectLighting.ts'
        import {EnvironmentPanel} from '/src/creative-scene/panels/EnvironmentPanel.tsx'
        window.h=h
        window.loadRoot=async()=>{const mod=await import('@react-three/fiber');mod.extend(await import('three'));return mod}
        function App(){
          const [environment,set]=useState({sky:{kind:'hdri',hdri:'studio_softbox@1'},ambient:{color:'#ffffff',intensity:0},fog:null})
          const [doc,switchDoc]=useState('one')
          window.switchDoc=switchDoc
          const [inspection,toggle]=useInspection(doc)
          const hdris={ccrv_older:{usable:true,space_source:'assumed'},ccrv_missing:{usable:false}}
          window.chooseRevision=rev=>set({...environment,sky:{kind:'hdri',content_revision_id:rev}})
          window.env=environment
          return h(EnvironmentPanel,{environment,hdris,inspection,onInspect:toggle,readOnly:false,display:'rendered',onEnvironment:set,onPlace:p=>window.placed=p})
        }
        createRoot(document.querySelector('#panel')).render(h(App))
        </script>`,
            ),
          )
        })
      },
    },
  ],
})
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu'] })
try {
  await server.listen()
  const page = await browser.newPage({ viewport: { width: 960, height: 1000 } })
  page.setDefaultTimeout(12000)
  const asset = {
    id: 'asset_1',
    kind: 'hdri',
    title: 'My studio',
    content_revision_id: 'ccrv_sample',
    content: {
      id: 'ccrv_sample',
      kind: 'hdri',
      payload: { hdri: { format: 'hdr', space_source: 'declared', input_space: 'linear_srgb' } },
      media: [{ role: 'display', mime: 'image/png' }],
    },
  }
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.log(e.message)
  })
  let ready = false,
    payload,
    uploaded = false
  const base = 'http://127.0.0.1:' + server.httpServer.address().port
  await page.route('**/api/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname.split('/creative/')[1]
    const json = (body) => route.fulfill({ json: body })
    if (path === 'assets') return json({ items: ready ? [asset] : [], library_revision: '1', next_cursor: '' })
    if (path === 'media-capabilities')
      return json({ formats: [{ kind: 'hdri', mime: 'image/vnd.radiance', extensions: ['.hdr'] }] })
    if (path === 'uploads') {
      payload = req.postDataJSON().payload
      return json({ id: 'sample', state: 'created' })
    }
    if (path === 'uploads/sample' && ready)
      return json({ id: 'sample', state: 'ready', publication: { kind: 'asset', id: asset.id } })
    if (path === 'uploads/sample')
      return json({ id: 'sample', state: 'uploading', part_count: 1, part_size: 2048, revision: '1' })
    if (path === 'uploads/sample/part-authorizations')
      return json({ parts: [{ part_number: 1, method: 'PUT', url: base + '/api/v1/creative/part', headers: {} }] })
    if (path === 'part') {
      uploaded = data.equals(req.postDataBuffer())
      return json({})
    }
    if (path === 'uploads/sample/complete') {
      ready = true
      return json({ id: 'sample', state: 'verifying' })
    }
    if (path === 'assets/asset_1') return json(asset)
    if (path === 'media-access-tickets')
      return json({ url: base + '/api/v1/creative/' + req.postDataJSON().role, expires_at: '2099-01-01T00:00:00Z' })
    if (path === 'original' || path === 'display') return route.fulfill({ body: path === 'original' ? data : thumb })
    return json({})
  })
  await page.goto(base + '/__panel__')
  await page.waitForFunction(() => document.querySelector('#panel img')?.naturalWidth === 512)
  await page.getByText('检查灯光', { exact: true }).click()
  await page.getByText('退出检查灯光（Esc）', { exact: true }).click()
  const enter = page.getByText('检查灯光', { exact: true })
  await enter.click()
  await page.keyboard.press('Escape')
  await enter.click()
  await page.evaluate(() => window.switchDoc('two'))
  await enter.waitFor()
  await page.evaluate(() => window.switchDoc('one'))
  await enter.waitFor()
  assert.deepEqual(await page.evaluate(() => window.env.sky), { kind: 'hdri', hdri: 'studio_softbox@1' })
  await page.getByLabel('显示背景').click()
  await page.waitForFunction(() => window.env.sky.background_visible === false)
  await page.getByLabel('上传时指定线性 sRGB').check()
  await page.locator('input[type=file]').setInputFiles({ name: 'test.hdr', mimeType: 'application/octet-stream', buffer: data })
  await page.waitForFunction(() => window.env.sky.content_revision_id === 'ccrv_sample')
  assert.ok(uploaded)
  assert.equal(payload.input_space, 'linear_srgb')
  assert.equal(payload.target.kind, 'asset')
  assert.equal(payload.kind, 'hdri')
  await page.getByText('按最亮方向放置平行光', { exact: true }).click()
  await page.waitForFunction(() => window.placed?.luminance > 0)
  assert.equal(await page.evaluate(() => window.env.sky.hdri), undefined)
  const panel = page.locator('#panel')
  if (process.env.PANEL_SCREENSHOT) await panel.screenshot({ path: process.env.PANEL_SCREENSHOT })
  assert.ok(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth))
  await page.evaluate(() => window.chooseRevision('ccrv_older'))
  await page.getByText('线性 sRGB · 文件无标记，按默认值解释').waitFor()
  await page.evaluate(() => window.chooseRevision('ccrv_missing'))
  await page.getByText('HDRI 全景不可用，请检查素材或重新选择').waitFor()
  assert.ok(await page.getByText('按最亮方向放置平行光', { exact: true }).isDisabled())
  // Keep the same scene and revision. Only the document summary changes.
  let tickets = 0
  page.on('request', (req) => {
    if (req.url().endsWith('/media-access-tickets') && req.postDataJSON().role === 'original') tickets++
  })
  await page.evaluate(async () => {
    const { createRoot } = await window.loadRoot()
    const { Lighting } = await import('/src/creative-scene/objects/Lighting.tsx')
    const { createRenderer } = await import('/src/creative-scene/render/gpu.ts')
    const canvas = document.body.appendChild(document.createElement('canvas'))
    const root = createRoot(canvas)
    const gpu = await createRenderer({ canvas, output: 'pipeline', role: 'viewport', alpha: true })
    await root.configure({ gl: gpu.renderer, size: { width: 64, height: 64, top: 0, left: 0 }, frameloop: 'never' })
    const environment = { ...window.env, sky: { kind: 'hdri', content_revision_id: 'ccrv_sample' } }
    window.setUsable = (usable) => {
      const props = { environment, display: 'rendered', hdris: { ccrv_sample: { usable } } }
      window.scene = root.render(window.h(Lighting, props)).getState().scene
    }
    window.setUsable(true)
  })
  await page.waitForFunction(() => !!window.scene.environment)
  await page.evaluate(() => window.setUsable(false))
  await page.waitForFunction(() => !window.scene.environment && window.scene.background?.getHexString?.() === '1a1a1a')
  await page.evaluate(() => window.setUsable(true))
  await page.waitForFunction(() => !!window.scene.environment)
  assert.equal(tickets, 2)
  assert.deepEqual(errors, [])
  console.log('HDRI panel fixture passed')
} finally {
  await browser.close()
  await server.close()
}
