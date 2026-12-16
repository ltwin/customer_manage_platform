// Real editor and assistant UI, local WebGPU and OPFS. All HTTP responses are synthetic.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { egressPolicyVersion } from '../src/creative-canvas/editor/agentState.ts'

const server = await createServer({
  plugins: [{
    name: 'composer-entry',
    resolveId(id) { if (id === '/composer-entry.js') return id },
    load(id) { if (id === '/composer-entry.js') return "import React from 'react'; import { createRoot } from 'react-dom/client'; export {React, createRoot}" },
  }],
  configFile: false, cacheDir: 'node_modules/.vite-image-composer',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['lucide-react', 'fflate', 'react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'zustand', 'zustand/vanilla', 'react-router-dom', 'react-router'] },
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({
    ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : { channel: 'chrome' }),
    args: ['--enable-unsafe-webgpu', '--use-angle=metal'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  page.on('pageerror', error => { throw error })
  page.setDefaultTimeout(12000)
  const runs = [], decisions = [], inputs = [], masks = []
  const doc = {
    id: 'doc', type_key: 'layered_image', title: '草稿', revision: '1',
    unit_revs: { layers: '1', canvas: '1', meta: '1' },
    image: { schema_version: 1, canvas: { width: 1024, height: 768, ppi: 72, color_space: 'srgb8' }, layers: [] },
  }
  await page.route('**/fixture', route => route.fulfill({ contentType: 'text/html', body: '<main class="cc-workspace"></main>' }))
  await page.route('**/api/v1/**', route => {
    const req = route.request(), path = new URL(req.url()).pathname
    const send = json => route.fulfill({ json })
    if (path.endsWith('/image-jobs')) return send({ jobs: [] })
    if (path.endsWith('/image-jobs/claim')) return send({ job: null })
    if (path.endsWith('/documents/doc')) return send(doc)
    if (path.endsWith('/image-tiles/lookup')) return send({
      items: req.postDataJSON().items.map((_, i) => ({ status: 'ready', tile_id: 'r8_' + i })),
    })
    if (path.endsWith('/image-manifests')) {
      masks.push(req.postDataJSON())
      return send({ manifest_id: 'r8' })
    }
    if (path.endsWith('/image-inputs')) {
      inputs.push(req.postDataJSON().payload)
      return send({ input_id: 'share', expires_at: '2099-01-01T00:00:00Z' })
    }
    if (path.endsWith('/agent/catalog')) return send({
      limits: { attachments: 10, image_preview_count: 8, auto_compact_percent: 80 },
      skills: [], models: [{ model_key: 'text', display_name: '文字模型', available: true, capability: { image_input: false } }],
    })
    if (path.endsWith('/conversations')) return send({ items: [{ id: 'c', title: '底图' }] })
    if (path.endsWith('/egress-consent')) return send({
      policy_version: egressPolicyVersion, effective: true, revision: '1',
      consent: { id: 'consent', policy_version: egressPolicyVersion, library_access: false, granted_at: '2026-11-11T00:00:00Z' },
    })
    if (path.endsWith('/runs') && req.method() === 'POST') {
      runs.push(req.postDataJSON().payload)
      return route.fulfill({ status: 422, json: { error: { code: 'validation_failed', message: '测试拒绝' } } })
    }
    if (path.endsWith('/image-resolutions/res/decisions')) {
      const decision = req.postDataJSON().payload
      decisions.push(decision)
      return send({ at_revision: '1', resolution_id: 'res', state: decision.action === 'delegate' ? 'delegated' : 'revoked' })
    }
    return send({ items: [], prev_cursor: '', next_cursor: null, conversation_revision: '1' })
  })
  await page.goto(server.resolvedUrls.local[0] + 'fixture')
  const mount = () => page.evaluate(async () => {
    const { React, createRoot } = await import('/composer-entry.js')
    const { setAuthenticated } = await import('/src/auth/session.ts')
    setAuthenticated({ access_token: 'qa', expires_in: 600, token_type: 'Bearer' }, { id: 'local' })
    await import('/src/index.css')
    await import('/src/creative-canvas/editor/workspace.css')
    const { default: Editor } = await import('/src/creative-image/ImageEditor.tsx')
    const { default: Panel } = await import('/src/creative-canvas/editor/AgentPanel.tsx')
    const { imageComposer } = await import('/src/creative-canvas/editor/imageComposer.ts')
    const { ImagePlanCard } = await import('/src/creative-canvas/editor/AgentImage.tsx')
    const root = createRoot(document.querySelector('main'))
    const composer = imageComposer()
    const props = { documentID: 'doc', canvasID: 'canvas', nodeID: 'node', canvasNodes: [], composer, onClose() {} }
    const imageRunControl = { documentID: 'doc', nodeID: 'node', composer, onRun() {} }
    const canvas = { nodes: [] }
    function Fixture() {
      const [open, setOpen] = React.useState(false)
      return React.createElement(React.Fragment, null,
        React.createElement(Panel, { account: 'local', canvasID: 'canvas', canvas, open, imageRunControl }),
        React.createElement(Editor, { ...props, agentOpen: open, onToggleAgent: next => setOpen(next ?? !open) }))
    }
    root.render(React.createElement(Fixture))
    window.blockSave = () => {
      const original = composer.getState().editor
      composer.setState({ editor: { ...original, prepare: (_, signal) => new Promise((_, fail) => {
        signal.addEventListener('abort', () => fail(signal.reason), { once: true })
      }) } })
      window.unblock = () => composer.setState({ editor: original })
    }
    window.showPlan = key => root.render(React.createElement(ImagePlanCard, { key,
      account: 'local', documentID: 'doc', plan: {
        at_revision: '1', resolution_id: 'res', run_id: 'r', targets: ['背景'], operations: ['删除图层'],
      },
    }))
  })
  await mount()
  const click = name => page.getByRole('button', { name, exact: true }).click()
  await click('让助手起草底图')
  const editor = page.getByRole('textbox', { name: '创作问题' })
  await page.waitForFunction(() => document.querySelector('[aria-label="创作问题"]')?.textContent?.includes('分层'))
  assert.equal(runs.length, 0)
  await page.evaluate(() => window.blockSave())
  await click('发送')
  await click('取消发送')
  assert.match(await editor.innerText(), /分层/)
  assert.equal(runs.length, 0)
  await page.evaluate(() => window.unblock())
  await click('发送')
  await page.getByRole('alert').waitFor()
  assert.equal(runs.length, 1)
  assert.deepEqual(runs[0].image_context, { document_id: 'doc', layer_ids: [], revision: '1', target: 'image' })
  assert.ok(!runs[0].scene_context)
  doc.image.layers = [{ id: 'art', name: '底色', kind: 'pixel', parent_id: null, order: 0, blend_mode: 'normal',
    opacity: 1, fill_opacity: 1, offset_x: 0, offset_y: 0, visible: true, color_tag: 'none', locked_all: false,
    locked_position: false, pixel_bounds: { x: 0, y: 0, width: 0, height: 0 } }]
  Object.assign(doc.unit_revs, { 'layer:art': '1', 'layer:art:pixels': '1' })
  await page.reload()
  await mount()
  await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="art"]').waitFor()
  await click('切换助手面板')
  await page.getByText('底色 · 已同步至 v1').waitFor()
  await page.locator('.cc-image-viewport').focus()
  await page.keyboard.press('m')
  const rect = await page.locator('.cc-image-viewport').boundingBox()
  await page.mouse.move(rect.x + rect.width * 0.25, rect.y + rect.height * 0.35)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.65, rect.y + rect.height * 0.61, { steps: 5 })
  await page.mouse.up()
  await click('共享选区')
  await click('灰度')
  const limited = page.getByRole('checkbox', { name: '仅限选区' })
  assert.equal(await limited.isChecked(), true)
  await click('移除')
  await click('共享选区')
  await page.locator('.cc-image-viewport').focus()
  await page.keyboard.press('Control+d')
  await editor.click()
  await page.keyboard.type('只调我选中的部分')
  assert.equal(inputs.length + masks.length, 0)
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + '/image-composer.png' })
  await click('发送')
  await page.getByRole('alert').waitFor()
  assert.equal(inputs.length, 1)
  assert.equal(inputs[0].usage, 'limited')
  assert.equal(masks[0].pixel_format, 'r8')
  assert.deepEqual(runs[1].image_context, {
    document_id: 'doc', layer_ids: ['art'], revision: '1', target: 'image', selection_input_id: 'share',
  })
  assert.equal(await limited.isChecked(), true)
  await page.evaluate(() => window.showPlan('confirm'))
  await click('允许本次操作')
  await click('撤销授权')
  await page.getByText('已拒绝本次操作').waitFor()
  await page.evaluate(() => window.showPlan('reject'))
  await click('拒绝')
  await page.getByText('已拒绝本次操作').waitFor()
  assert.deepEqual(decisions, [
    { action: 'delegate', run_id: 'r', at_revision: '1', strategy: 'apply_destructive' },
    { action: 'revoke', at_revision: '1' },
    { action: 'revoke', at_revision: '1' },
  ])
  console.log('image composer and plan passed')
} finally {
  await browser?.close()
  await server.close()
}
