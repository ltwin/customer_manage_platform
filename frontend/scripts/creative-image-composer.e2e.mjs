// Real editor and assistant UI, local WebGPU and OPFS. All HTTP responses are synthetic.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { encodeLti1Sync } from '../src/creative-image/workers/lti1.ts'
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
  const bounds = { x: 384, y: 256, width: 256, height: 256 }
  await page.route('**/review-tile/*', route => {
    const fill = route.request().url().endsWith('/now') ? 90 : 180
    const pixels = Uint8Array.from({ length: 256 * 256 * 4 }, (_, i) => i % 4 === 3 ? 255 : fill)
    return route.fulfill({ contentType: 'application/octet-stream', body: Buffer.from(encodeLti1Sync(pixels, 256, 256, 'rgba8')) })
  })
  await page.route('**/api/v1/**', route => {
    const req = route.request(), path = new URL(req.url()).pathname
    const send = json => route.fulfill({ json })
    if (path.endsWith('/image-jobs')) return send({ jobs: [] })
    if (path.endsWith('/image-jobs/claim')) return send({ job: null })
    if (path.endsWith('/documents/doc')) return send(doc)
    if (path.endsWith('/documents/other')) return send({
      ...doc, id: 'other', title: '参考稿', image: { ...doc.image, layers: [
        { ...doc.image.layers[0], id: 'group', name: '背景', kind: 'group' },
        { ...doc.image.layers[0], id: 'art', parent_id: 'group', mask: {} },
      ] },
    })
    if (path.endsWith('/image-resolutions/merge')) {
      const version = root => ({ ...doc.image, layers: [{ ...doc.image.layers[0], pixel_bounds: bounds, manifest_root_id: root }] })
      return send({ resolution_id: 'merge', at_revision: '1', state: 'open', event_seq: '3', layer_id: 'art', face: 'image',
        reason: '重叠区域', alignment_risk: false, dependencies: ['layer:art:pixels'], strategies: ['keep_current','manual'],
        base: version(), current: version('now'), proposal: version('then'),
        pixel: { base: null, head: 'now', proposal: 'then', protections: [], intermediate: [], default: 0, format:'rgba8',
          historyComplete: true, offset_x: 0, offset_y: 0 } })
    }
    if (path.endsWith('/image-manifests/batch-get')) return send({
      manifests: Object.fromEntries(req.postDataJSON().manifest_ids.map(id => [id, { bounds, pixel_format: 'rgba8',
        tile_edge: 256, tiles: [{ tx: 0, ty: 0, tile_id: id }] }])),
    })
    if (path.endsWith('/image-tiles/read-tickets')) return send({
      items: req.postDataJSON().tile_ids.map(tile_id => ({ tile_id, url: server.resolvedUrls.local[0] + 'review-tile/' + tile_id,
        expires_at: '2099-01-01T00:00:00Z' })),
    })
    if (path.endsWith('/image-tiles/uploads')) return send({
      items: req.postDataJSON().payload.items.map(item => ({ status: 'ready', tile_id: item.tile_hash })),
    })
    if (path.endsWith('/image-tiles/lookup')) return send({
      items: req.postDataJSON().items.map((_, i) => ({ status: 'ready', tile_id: 'r8_' + i })),
    })
    if (path.endsWith('/image-manifests')) {
      masks.push(req.postDataJSON())
      return send({ manifest_id: req.postDataJSON().pixel_format === 'rgba8' ? 'candidate' : 'r8' })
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
    if (path.endsWith('/image-resolutions/res/decisions') || path.endsWith('/image-resolutions/merge/decisions')) {
      const decision = req.postDataJSON().payload
      decisions.push(decision)
      return send({ at_revision: '1', resolution_id: path.split('/').at(-2), state: decision.action === 'delegate' ? 'delegated' : 'revoked' })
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
    const canvas = { nodes: ['doc', 'other', 'deleted'].map((document_id, i) => ({
      id: i ? 'n' + i : 'node', data: { document_id }, document_trashed: i === 2,
      metadata: { title: ['草稿', '参考稿', '废稿'][i], type_key: 'core.layered_image' },
    })) }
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
    window.ask = () => composer.setState({ prefill: { label: '底色', canDelegate: true,
      context: { document_id: 'doc', revision: '1', layer_ids: ['art'], target: 'image', resolution_id: 'merge' } } })
    window.showMerge = () => {
      const card = document.body.appendChild(document.createElement('div'))
      Object.assign(card.style, { position: 'fixed', zIndex: 100000, top: 0, left: 0 })
      createRoot(card).render(React.createElement(ImagePlanCard, { account: 'local', documentID: 'doc', composer,
        plan: { at_revision: '1', resolution_id: 'merge', run_id: 'r2', targets: ['底色'], operations: ['resolve_conflict'],
          strategy: 'apply_proposal' } }))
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
  await page.getByText('草稿 · 已同步至 v1').waitFor()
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
  await page.reload()
  await mount()
  await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="art"]').waitFor()
  await click('切换助手面板')
  await page.getByText('草稿 · 已同步至 v1').waitFor()
  await page.evaluate(() => window.ask())
  await page.getByText(/底色 · 尚未授权修改/).waitFor()
  assert.equal(runs.length, 2)
  await click('发送')
  await page.getByRole('alert').waitFor()
  assert.deepEqual(runs[2].image_context, { document_id: 'doc', revision: '1', layer_ids: ['art'], target: 'image',
    resolution_id: 'merge' })
  await page.evaluate(() => window.showMerge())
  await click('核对合并范围')
  const sheet = page.getByRole('dialog', { name: '处理冲突' })
  await sheet.locator('canvas[data-ready=true]').waitFor()
  assert.equal(await sheet.getByText('授权本次合并').count(), 0)
  const plane = await sheet.locator('canvas[data-ready=true]').boundingBox()
  await page.mouse.click(plane.x + plane.width / 2, plane.y + plane.height / 2)
  await click('预览合并')
  await sheet.locator('.cc-pixel-composite canvas').waitFor()
  await sheet.getByText('合并预览 · 尚未修改原图').waitFor()
  const layout = await sheet.boundingBox()
  assert.ok(Math.abs(layout.x * 2 + layout.width - page.viewportSize().width) <= 2)
  assert.ok(Math.abs(layout.y * 2 + layout.height - page.viewportSize().height) <= 2)
  assert.equal(decisions.length, 3)
  assert.equal(inputs.length, 1)
  assert.equal(masks.length, 1)
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + '/image-merge.png' })
  await click('授权本次合并')
  await page.waitForFunction(() => !document.querySelector('.cc-review') || document.querySelector('.cc-review [role=alert]'))
  assert.deepEqual(await sheet.getByRole('alert').allInnerTexts(), [])
  await click('撤销授权')
  await page.getByText('已拒绝本次操作').waitFor()
  assert.equal(inputs[1].usage, 'limited')
  assert.equal(inputs[1].session_id, 'merge')
  assert.deepEqual(decisions.slice(3), [
    { action: 'delegate', run_id: 'r2', at_revision: '1', strategy: 'apply_proposal', region_input_id: 'share',
      candidate_root_id: 'candidate' },
    { action: 'revoke', at_revision: '1' },
  ])
  // Reopen a real session queue after the previous turn changed the image.
  // A simple target follows the head, a limited draft never drops its grant.
  doc.revision = '2'
  for (const limited of [false, true]) {
    const image = { document_id: 'doc', revision: '1', layer_ids: ['art'], target: 'image',
      ...(limited && { selection_input_id: 'old-selection' }) }
    await page.evaluate(image => {
      const text = '排队的底色调整'
      const item = { id: 'q', steer: null, hasImage: false, parts: [{ kind: 'text', text }],
        draft: { conversation: 'c', model: 'text', skill: '', text },
        send: { model: 'text', segments: [{ type: 'text', text }], scene: null, image } }
      sessionStorage.setItem('creative-agent-queue:local:c', JSON.stringify({ items: [item], paused: true }))
    }, image)
    await page.reload()
    await mount()
    await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="art"]').waitFor()
    await click('切换助手面板')
    await page.getByText('草稿 · 已同步至 v2').waitFor()
    await click('继续发送')
    await click('重新确认图像')
    assert.equal(runs.length, 4)
    assert.deepEqual(runs[3].image_context, { document_id: 'doc', revision: '2', layer_ids: ['art'], target: 'image' })
    await page.getByText('排队的底色调整', { exact: true }).first().waitFor()
    if (limited) await page.getByText('请重新共享选区', { exact: true }).waitFor()
  }
  await page.reload()
  await mount()
  await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="art"]').waitFor()
  await click('切换助手面板')
  await click('引用所选图层')
  const chips = editor.locator('[data-ref]')
  await chips.filter({ hasText: '草稿：底色' }).waitFor()
  await page.keyboard.type('参照 @')
  await page.getByRole('button', { name: '选择「参考稿」里的图层' }).waitFor()
  assert.equal(await page.getByRole('option', { name: /废稿/ }).count(), 0)
  await click('选择「参考稿」里的图层')
  await page.getByRole('searchbox', { name: '搜索图层' }).fill('底色')
  await page.getByRole('listbox', { name: '文档里的图层' }).getByRole('option', { name: /底色/ }).click()
  await page.getByRole('checkbox', { name: '引用图层蒙版' }).check()
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + '/image-layer-picker.png' })
  await click('插入')
  await chips.filter({ hasText: '参考稿：底色 · 蒙版' }).waitFor()
  await chips.first().click()
  await page.getByRole('option', { name: '整份图像文档' }).click()
  await click('插入')
  await click('移除引用 草稿')
  await click('引用所选图层')
  assert.equal(await chips.count(), 2)
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + '/image-refs.png' })
  await click('移除引用 草稿：底色')
  assert.equal(await chips.count(), 1)
  await editor.press('ControlOrMeta+z')
  await chips.filter({ hasText: '草稿：底色' }).waitFor()
  await editor.press('ControlOrMeta+Shift+z')
  assert.equal(await chips.count(), 1)
  await click('发送')
  await page.getByRole('alert').waitFor()
  assert.deepEqual(runs.at(-1).image_context.layer_ids, [])
  assert.deepEqual(runs.at(-1).instruction.instruction_segments.filter(s => s.type === 'image_ref'), [
    { type: 'image_ref', image_document_id: 'other', layer_ids: ['art'], mask: true },
  ])
  assert.equal(await chips.count(), 1)
  doc.image.layers.push({ ...doc.image.layers[0], id: 'sky', name: '天空', order: 1 })
  Object.assign(doc.unit_revs, { 'layer:sky': '2', 'layer:sky:pixels': '2' })
  await page.reload()
  await mount()
  await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="sky"]').waitFor()
  await click('切换助手面板')
  await page.getByText('草稿 · 已同步至 v2').waitFor()
  const next = await page.locator('[data-layer-id="sky"].is-selected').count() ? 'art' : 'sky'
  await page.locator('[data-layer-id="' + next + '"]').click()
  const pending = editor.locator('[data-pending]')
  await pending.waitFor()
  await pending.getByRole('button', { name: /移除引用/ }).click()
  await editor.click()
  await page.keyboard.type('只看文档')
  assert.equal(await chips.count(), 0)
  await click('发送')
  await page.getByRole('alert').waitFor()
  assert.deepEqual(runs.at(-1).image_context.layer_ids, [])
  assert.ok(runs.at(-1).instruction.instruction_segments.every(s => s.type === 'text'))
  console.log('image composer, multi-document references, queue recovery and plan passed')
} finally {
  await browser?.close()
  await server.close()
}
