// Real editor and assistant UI, local WebGPU and OPFS. All HTTP responses are synthetic.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  const selectionFetched = Promise.withResolvers()
  const doc = {
    id: 'doc', type_key: 'layered_image', title: '草稿', revision: '1',
    unit_revs: { layers: '1', canvas: '1', meta: '1' },
    image: { schema_version: 1, canvas: { width: 1024, height: 768, ppi: 72, color_space: 'srgb8' }, layers: [] },
  }
  await page.route('**/fixture', route => route.fulfill({ contentType: 'text/html', body: '<main class="cc-workspace"></main>' }))
  const bounds = { x: 384, y: 256, width: 256, height: 256 }
  await page.route('**/review-tile/*', route => {
    if (route.request().url().endsWith('/outline')) return route.fulfill({
      contentType: 'application/octet-stream', body: Buffer.from(encodeLti1Sync(new Uint8Array(256 * 256).fill(255), 256, 256, 'r8')),
    })
    const fill = route.request().url().endsWith('/now') ? 90 : 180
    const pixels = Uint8Array.from({ length: 256 * 256 * 4 }, (_, i) => i % 4 === 3 ? 255 : fill)
    return route.fulfill({ contentType: 'application/octet-stream', body: Buffer.from(encodeLti1Sync(pixels, 256, 256, 'rgba8')) })
  })
  await page.route('**/api/v1/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname
    const send = json => route.fulfill({ json })
    if (path.endsWith('/image-jobs')) return send({ jobs: [] })
    if (path.endsWith('/image-jobs/claim')) return send({ job: null })
    if (path.endsWith('/documents/doc/revisions/1')) return send({ revision: '1', view: { image: doc.image } })
    if (path.endsWith('/documents/doc/revisions') && doc.reloadDirectory) {
      return send({ reset_required: true, items: [], next_cursor: null })
    }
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
      manifests: Object.fromEntries(req.postDataJSON().manifest_ids.map(id => [id, { bounds, pixel_format: id === 'outline' ? 'r8' : 'rgba8',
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
    if (path.endsWith('/assets') && doc.moreAssets && new URL(req.url()).searchParams.get('cursor')) return send({
      library_revision:'10',items:[{ id:'ca_extra',title:'宝石参考',description:'',kind:'image',content_revision_id:'ccrv_gem',
        content:{kind:'image',id:'ccrv_gem',payload:{},media:[]} }],
    })
    if (path.endsWith('/assets')) return send({ library_revision:'10', ...(doc.moreAssets && {next_cursor:'next'}),items: [{
      id: 'ca_asset', title:'光效参考', description:'', kind:'image', content_revision_id:'ccrv_flare',
      content:{ kind:'image', id:'ccrv_flare', payload:{},media:[] },
    }] })
    if (path.includes('/content-revisions/')) return send({ kind:'image', id:path.split('/').at(-1), payload:{},media:[] })
    if (path.endsWith('/agent/catalog')) return send({
      limits: { attachments: 10, image_preview_count: 8, auto_compact_percent: 80 },
      skills: [], models: [{ model_key: 'text', display_name: '文字模型', available: true, capability: { image_input: !!doc.enableVision } }],
    })
    if (path.endsWith('/conversations')) return send({ items: [{ id: 'c', title: '底图' }] })
    if (path.endsWith('/egress-consent')) return send({
      policy_version: egressPolicyVersion, effective: true, revision: '1',
      consent: { id: 'consent', policy_version: egressPolicyVersion, library_access: false, granted_at: '2026-11-11T00:00:00Z' },
    })
    if (path.endsWith('/runs') && req.method() === 'POST') {
      runs.push(req.postDataJSON().payload)
      if (runs.length === 2) await selectionFetched.promise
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
    // Mount the real run projection, not a standalone picker. A pre-upgrade
    // receipt and several lookalikes must not result in any extra cards.
    window.borrowPanel = async supplied => {
      const { RunTurn } = await import('/src/creative-canvas/editor/AgentBlocks.tsx')
      const { useAgentRuns, AgentTurnContext } = await import('/src/creative-canvas/editor/agentRuns.ts')
      const box = document.querySelector('main').appendChild(document.createElement('aside'))
      box.className='cc-agent-panel'
      box.style.cssText='position:fixed;top:100px;left:90px;bottom:auto;width:276px;padding:12px;z-index:9999'
      const tip = composer.getState().editor.hint
      const brush = {...tip, color:'#2244CC',dynamics:{end_px:16},settings:{...tip.settings,
        size:31,aspect:.25,pressureSize:true,hardness:85,follow:true,preset:{id:'round-hard',version:2}}}
      const eraser = {tool:'erase',settings:{...brush.settings,size:24,hardness:0,aspect:1,pressureSize:false}}
      const brushes = supplied ?? [{name:'转折亮边',brush,approximate:true},{name:'柔边擦除',brush:eraser}]
      const block = (id, patch={}) => ({type:'tool', id,run_id:'share',payload_version:1,ordinal:'1',
        started_at:'2026-12-23T01:00:00Z',finished_at:'2026-12-23T01:00:01Z',state:'succeeded',
        revision:'1',hidden:false,payload:{tool_key:'share_brush',title:'分享画笔',document_id:'doc',step_id:id,
          detail_ref:id,node_refs:[],shared_brushes:brushes,...patch}})
      const legacy = block('old', {tool_key:'paint_image',title:'分层绘画',shared_brushes:undefined,task:{
        handle:'cctask_a',tool_key:'paint_image',tool_step_id:'old',state:'succeeded',run_id:'share',revision:'1',
        result:{document_id:'doc',written_revision:'1',brush_hints:Array(16).fill(brush)}}})
      const blocks = [legacy, block('other',{document_id:'other'}), {...block('bad'),state:'failed'}, block('good')]
      const run = {id:'share',state:'succeeded'}
      const view = {run,blocks,seq:'5',runSeq:'5',outdated:false}
      useAgentRuns.setState(s=>({runs: {...s.runs,share:view}}))
      const shareRoot = createRoot(box)
      const render = documentID=>shareRoot.render(React.createElement(AgentTurnContext.Provider,{value:{account:'local'}},
        React.createElement(RunTurn,{runID:'share',imageRunControl:{...imageRunControl,documentID}})))
      render('doc')
      window.tip=()=>composer.getState().editor.hint
      window.switchShare=render
      window.closePicker=()=>{shareRoot.unmount(); box.remove()}
    }
    window.prepareD1 = () => composer.getState().editor.prepare(new AbortController().signal)
    window.refreshD1 = context => composer.getState().editor.refresh(context, new AbortController().signal)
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
      composer.setState({ editor: { ...original, prepare: signal => new Promise((_, fail) => {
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
  const ants = page.locator('.cc-image-ants[data-max-coverage="255"]')
  await ants.waitFor()
  assert.equal(await page.getByRole('button', { name: '共享选区' }).count(), 0)
  await editor.click()
  await page.keyboard.type('只调我选中的部分')
  const request = page.waitForRequest(r => r.url().endsWith('/runs') && r.method() === 'POST')
  await click('发送')
  const sent = (await request).postDataJSON().payload.image_context
  assert.ok(sent.selection_bounds && sent.selection_snapshot && !sent.selection_input_id)
  assert.equal(inputs.length + masks.length, 0)
  await page.locator('.cc-image-viewport').focus()
  await page.keyboard.press('Control+d')
  await ants.waitFor({ state: 'hidden' })
  const fetched = await page.evaluate(async key => {
    const { executeJob } = await import('/src/creative-image/host/execute.ts')
    const { readSelectionSnapshot, selectionPage } = await import('/src/creative-canvas/editor/selectionSnapshots.ts')
    const scope = { account: 'local', document: 'doc', canvasID: 'canvas', nodeID: 'node', revision: '1' }
    if (!key.startsWith(selectionPage + ':') || readSelectionSnapshot(key, { ...scope, revision: '2' }) ||
        readSelectionSnapshot(key, { ...scope, document: 'other' }) || readSelectionSnapshot(key, { ...scope, account: 'other' }))
      throw new Error('selection scope mismatch')
    const input = { selection_snapshot: key, document_node_id: 'node', layer_id: 'art', face: 'image', usage: 'limited' }
    const job = { id: 'job', kind: 'get_image_selection', canvas_id: 'canvas', document_id: 'doc', revision: '1', input }
    return executeJob('local', 'canvas', job, new AbortController().signal, () => false)
  }, sent.selection_snapshot)
  assert.deepEqual(fetched, { input_id: 'share' })
  assert.equal(inputs.length, 1)
  assert.equal(inputs[0].usage, 'limited')
  assert.equal(inputs[0].session_id, sent.selection_snapshot)
  assert.equal(masks[0].pixel_format, 'r8')
  selectionFetched.resolve()
  await page.getByRole('alert').waitFor()
  assert.equal(await page.evaluate(async key => {
    const { readSelectionSnapshot } = await import('/src/creative-canvas/editor/selectionSnapshots.ts')
    return !!readSelectionSnapshot(key, { account: 'local', document: 'doc', canvasID: 'canvas', nodeID: 'node', revision: '1' })
  }, sent.selection_snapshot), false)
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
  for (const mode of ['plain', 'snapshot', 'limited']) {
    const image = { document_id: 'doc', revision: '1', layer_ids: ['art'], target: 'image',
      ...(mode === 'limited' && { selection_input_id: 'old-selection' }),
      ...(mode === 'snapshot' && { revision: '2', selection_snapshot: sent.selection_snapshot, selection_bounds: sent.selection_bounds }) }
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
    if (mode === 'limited') await page.getByText('旧草稿的选区限制已失效', { exact: true }).waitFor()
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
  // A local marquee is visible without sharing, even after removing the layer reference.
  const before = inputs.length + masks.length
  const viewport = page.locator('.cc-image-viewport')
  async function sendHint() {
    await editor.click()
    await page.keyboard.type('看看这里')
    const sent = page.waitForResponse(r => r.url().endsWith('/runs') && r.request().method() === 'POST')
    await click('发送')
    await sent
    return runs.at(-1).image_context
  }
  await viewport.focus()
  await page.keyboard.press('b')
  await click('借给助手')
  await click('本条消息不带画笔')
  assert.equal((await sendHint()).brush_hint, undefined)
  await click('＋ 当前笔刷')
  await click('＋ 带色')
  await viewport.focus()
  await page.keyboard.press(']')
  const marked = page.getByRole('button', {name: '本条消息不带画笔'})
  const finalSize = Number((await marked.innerText()).match(/(\d+) px/)[1])
  assert.notEqual(finalSize, 160)
  await page.keyboard.press('m')
  await page.getByRole('button', {name:'移除颜色'}).waitFor()
  const brush = (await sendHint()).brush_hint
  assert.equal(brush.settings.size, finalSize)
  assert.match(brush.color,/^#[0-9A-F]{6}$/)
  assert.equal(brush.tool,'brush')
  await viewport.focus()
  await page.keyboard.press('b')
  await click('本条消息不带画笔')
  await click('＋ 当前笔刷')
  assert.equal((await sendHint()).brush_hint.color,undefined)
  await click('本条消息不带画笔')
  await page.evaluate(() => window.borrowPanel())
  const own=await page.evaluate(() => window.tip())
  const card=page.locator('.cc-brush-share')
  await card.waitFor()
  assert.equal(await card.count(),1)
  assert.match(await card.innerText(),/转折亮边/)
  assert.match(await card.innerText(),/手绘近似/)
  await page.waitForFunction(()=> {
    const canvas=document.querySelector('.cc-brush-share canvas')
    return canvas?.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((v,i)=>i%4===3 && v>0)
  })
  assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth))
  if (process.env.SCREENSHOT_DIR) await card.screenshot({path:process.env.SCREENSHOT_DIR+'/share.png'})
  const firstStroke=await card.locator('canvas').evaluate(el=>el.toDataURL())
  await card.locator('summary').click()
  assert.match(await card.innerText(),/硬度 85%/)
  await click('下一支画笔')
  assert.match(await card.innerText(),/柔边擦除/)
  assert.equal(await card.locator('canvas').count(),1,'switching tips must retire the previous specimen')
  assert.equal(await card.getByText('连颜色取用').count(),0)
  await page.waitForFunction(()=> {
    const el=document.querySelector('.cc-brush-share canvas')
    return el?.getContext('2d').getImageData(0,0,el.width,el.height).data.some((v,i)=>i%4===3 && v>0)
  })
  assert.notEqual(await card.locator('canvas').evaluate(el=>el.toDataURL()),firstStroke)
  await click('上一支画笔')
  await page.waitForFunction(expected=>document.querySelector('.cc-brush-share canvas')?.toDataURL()===expected,firstStroke)
  assert.equal(await card.locator('canvas').count(),1)
  await click('保存为预设')
  await card.getByText(/已保存在本机/).waitFor()
  await click('保存为预设')
  await card.getByText('已在本机预设中').waitFor()
  await page.evaluate(()=>window.switchShare('third'))
  await card.waitFor({state:'hidden'})
  await page.evaluate(()=>window.switchShare('doc'))
  await card.waitFor()
  assert.deepEqual(await page.evaluate(() => window.tip()), own)
  await click('取用')
  await page.waitForFunction(()=>window.tip()?.settings.size===31)
  const borrowed=await page.evaluate(()=>window.tip())
  assert.equal(borrowed.color,own.color)
  assert.equal(borrowed.settings.pressureSize,true)
  assert.equal(borrowed.settings.aspect,.25)
  assert.equal(borrowed.dynamics.end_px,16)
  await click('连颜色取用')
  await page.waitForFunction(()=>window.tip()?.color==='#2244CC')
  await click('下一支画笔')
  await click('取用')
  await page.waitForFunction(()=>window.tip()?.tool==='erase' && window.tip().settings.size===24)
  await page.evaluate(()=>window.closePicker())
  await click('笔尖设置')
  const panel=page.getByRole('dialog',{name:'笔尖设置'})
  await panel.locator('.cc-my-brushes summary').click()
  assert.equal(await panel.locator('.cc-my-brush-row').count(),1)
  await panel.getByRole('textbox',{name:'预设名称'}).fill('补边橡皮')
  await panel.getByRole('button',{name:'保存',exact:true}).click()
  await panel.getByRole('button',{name:'取用预设 补边橡皮'}).waitFor()
  if (process.env.SCREENSHOT_DIR) await panel.screenshot({path:process.env.SCREENSHOT_DIR+'/my-presets.png'})
  await click('取用预设 转折亮边')
  await page.waitForFunction(()=>window.tip()?.tool==='brush' && window.tip().settings.size===31)
  assert.equal(await page.evaluate(()=>window.tip().color),'#2244CC')
  await click('笔尖设置')
  await panel.locator('.cc-my-brushes summary').click()
  await click('移除预设 补边橡皮')
  assert.equal(await panel.locator('.cc-my-brush-row').count(),1)
  await click('关闭笔尖设置')
  // Optional local replay of TestBrushShareDialogue's validated tip data.
  // No network or model is needed to go from the wire values to a hand pen.
  if (process.argv[2]) {
    const replay = JSON.parse(readFileSync(process.argv[2], 'utf8'))
    await page.evaluate(tips => window.borrowPanel(tips), replay)
    await card.waitFor()
    for (const [n,expected] of replay.entries()) {
      if (n) await click('下一支画笔')
      await card.getByText(expected.name,{exact:true}).waitFor()
      assert.equal(await card.locator('canvas').count(),1)
      await card.locator('summary').click()
      await page.waitForFunction(() => {
        const canvas=document.querySelector('.cc-brush-share canvas')
        return canvas?.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((v,i)=>i%4===3 && v>0)
      })
      if (process.env.SCREENSHOT_DIR) await card.screenshot({path:process.env.SCREENSHOT_DIR+'/shared-'+n+'.png'})
      await click('取用')
      await page.waitForFunction(tool => window.tip()?.tool===tool, expected.brush.tool)
      const got = await page.evaluate(()=>window.tip())
      for (const [key,value] of Object.entries(expected.brush.settings)) assert.deepEqual(got.settings[key],value,key)
      assert.equal(got.dynamics?.end_px, expected.brush.dynamics?.end_px)
      assert.equal(got.color,got.tool==='brush'?'#2244CC':undefined)
    }
    await page.evaluate(()=>window.closePicker())
    console.log('Explicit share replay reached the editor',replay.length)
  }
  await viewport.focus()
  await page.keyboard.press('m')
  const area = await viewport.boundingBox()
  await page.mouse.move(area.x + area.width * 0.35, area.y + area.height * 0.35)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width * 0.6, area.y + area.height * 0.6, { steps: 5 })
  await page.mouse.up()
  await ants.waitFor()
  const hint = await sendHint()
  assert.deepEqual(hint.layer_ids, [])
  assert.ok(!hint.selection_input_id)
  const { x, y, width, height } = hint.selection_bounds
  assert.ok(x > 0 && y > 0 && width > 0 && height > 0 && x + width <= 1024 && y + height <= 768)
  await viewport.focus()
  await page.keyboard.press('Control+d')
  await ants.waitFor({ state: 'hidden' })
  assert.ok(!('selection_bounds' in await sendHint()))
  assert.equal(inputs.length + masks.length, before)
  // A material position and a pixel selection are two independent removable
  // hints. A message only includes what its composer showed when sent.
  const sword = '47fda436-e73a-4989-afbd-d04c83d22a17'
  doc.image_materials_enabled = true
  doc.image.composition = { version: 1, materials: { [sword]: { name:'战损版', description:'护手', content_revision_id:'ccrv_sword' } } }
  doc.unit_revs['cg:materials'] = '2'
  await page.reload()
  await mount()
  await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="sky"]').waitFor()
  await click('工程素材')
  await click('勾选 战损版')
  await click('收起工程素材')
  await click('切换助手面板')
  await page.getByText('草稿 · 已同步至 v2').waitFor()
  await viewport.focus()
  await page.keyboard.press('m')
  const box = await viewport.boundingBox()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.68, { steps: 5 })
  await page.mouse.up()
  await ants.waitFor()
  const both = await sendHint()
  assert.ok(both.selection_snapshot && both.selection_bounds)
  assert.equal(both.material_selection[0].entry_id, sword)
  assert.equal(both.materials_revision, '2')
  await click('本条消息不带选区')
  const onlyMaterial = await sendHint()
  assert.equal(onlyMaterial.material_selection[0].entry_id, sword)
  assert.equal(onlyMaterial.selection_snapshot, undefined)
  assert.equal(onlyMaterial.selection_bounds, undefined)
  await ants.waitFor()
  await click('本条消息不带素材')
  const removed = await sendHint()
  assert.equal(removed.material_selection, undefined)
  await click('工程素材')
  assert.equal(await page.getByRole('button', { name:'勾选 战损版' }).getAttribute('aria-pressed'), 'true')
  // Unlike a selection hint, dropping a picture is a real, individually
  // removable, versioned reference. Exercise a text-only model first.
  const row = name => page.locator('.im-mat-row').filter({ hasText:name }).locator('.im-mat-thumb')
  const sentBefore = runs.length
  await row('战损版').dragTo(editor)
  await chips.filter({hasText:'战损版'}).waitFor()
  assert.equal(runs.length,sentBefore)
  assert.ok(await page.getByRole('button',{name:'发送', exact:true}).isDisabled())
  await click('移除引用 战损版')
  assert.equal(await chips.count(),0)
  assert.equal(await page.getByRole('button',{name:'本条消息不带素材'}).count(),0)
  await ants.waitFor()

  doc.enableVision = true
  await page.reload()
  await mount()
  await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="sky"]').waitFor()
  await click('工程素材')
  // Open via a drop on the closed assistant and preserve the draft on later drops.
  await row('战损版').dragTo(page.getByRole('button',{name:'切换助手面板'}))
  await chips.filter({hasText:'战损版'}).waitFor()
  await editor.press('End')
  await page.keyboard.type('请比较这两件素材的色调 ')
  await click('资产库')
  await row('光效参考').dragTo(editor)
  await chips.filter({hasText:'光效参考'}).waitFor()
  assert.match(await editor.innerText(),/请比较这两件素材的色调/)
  assert.equal(await chips.count(),2)
  assert.equal(await page.locator('.im-mat-basket').count(),0)
  assert.equal(runs.length,sentBefore)
  await click('移除引用 战损版')
  assert.equal(await chips.count(),1)
  await editor.press('ControlOrMeta+z')
  await chips.filter({hasText:'战损版'}).waitFor()
  await editor.press('ControlOrMeta+Shift+z')
  assert.equal(await chips.count(),1)
  await click('工程')
  await click('引用 战损版')
  await chips.filter({hasText:'战损版'}).waitFor()
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + '/09-references.png' })
  const submitted = page.waitForResponse(r => r.url().endsWith('/runs') && r.request().method() === 'POST')
  await click('发送')
  await submitted
  const refs = runs.at(-1).instruction.instruction_segments.filter(s=>s.type==='content_ref')
  assert.deepEqual(refs.map(ref=>ref.content_revision_id).sort(),['ccrv_flare','ccrv_sword'])
  assert.equal(runs.at(-1).image_context.material_selection,undefined)
  assert.equal(runs.length,sentBefore+1)
  await page.getByRole('alert').waitFor()
  assert.equal(await chips.count(),2)
  await chips.filter({hasText:'战损版'}).waitFor()
  await chips.filter({hasText:'光效参考'}).waitFor()
  assert.equal(await page.locator('[data-dragging-image],[data-image-over]').count(),0)
  console.log('direct assistant drops, click, removal, text model guard and immutable inline references passed')
  // A queued retry remembers both opt-outs, even with an active selection
  // and basket at the time the server returns a 422.
  await page.evaluate(() => {
    const text='排队的整图观察'
    const item={ id:'excluded', steer:null, hasImage:false, parts:[{kind:'text',text}],
      draft:{conversation:'c',model:'text',skill:'',text,omitPixels:true,omitMaterials:true},
      send:{model:'text',segments:[{type:'text',text}],scene:null,
        image:{document_id:'doc', revision:'2', target:'image', layer_ids:[],materials_version:1,materials_revision:'2'}} }
    sessionStorage.setItem('creative-agent-queue:local:c',JSON.stringify({items:[item],paused:true}))
  })
  doc.moreAssets=true
  await page.reload()
  await mount()
  await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="sky"]').waitFor()
  await click('置入图片')
  await page.getByRole('tab',{name:'资产库'}).click()
  await click('加载更多')
  await page.getByRole('option',{name:'宝石参考'}).waitFor()
  await page.getByRole('dialog',{name:'置入图片'}).getByRole('button',{name:'取消'}).click()
  await click('工程素材')
  await click('勾选 战损版')
  await click('收起工程素材')
  await click('切换助手面板')
  await viewport.focus()
  await page.keyboard.press('m')
  const frame = await viewport.boundingBox()
  await page.mouse.move(frame.x + frame.width*.35,frame.y + frame.height*.4)
  await page.mouse.down()
  await page.mouse.move(frame.x + frame.width*.55,frame.y + frame.height*.6,{steps:5})
  await page.mouse.up()
  await ants.waitFor()
  await click('继续发送')
  await click('重新确认图像')
  await page.getByText('排队的整图观察',{exact:true}).first().waitFor()
  for(const name of ['本条消息不带选区','本条消息不带素材']) assert.equal(await page.getByRole('button',{name}).count(),0)
  const repeated=await sendHint()
  assert.ok(!repeated.material_selection && !repeated.selection_bounds && !repeated.selection_snapshot)
  await page.getByRole('alert').waitFor()
  const frozen = await page.evaluate(() => window.prepareD1())
  assert.ok(frozen.selection_snapshot && frozen.material_selection.length===1)
  delete frozen.material_selection
  await click('工程素材')
  await click('清除选择')
  await click('资产库')
  await click('选择 光效参考')
  await click('加载更多')
  await click('选择 宝石参考')
  const pair=(await page.evaluate(() => window.prepareD1())).material_selection
  assert.equal(pair.length,2)
  doc.reloadDirectory=true
  doc.revision=doc.unit_revs['cg:materials']='3'
  doc.image.composition.materials[pair[0].entry_id]={name:'光效参考',description:'',content_revision_id:pair[0].content_revision_id}
  const rebased = await page.evaluate(context => window.refreshD1(context), frozen)
  assert.equal(rebased.revision,'3')
  assert.deepEqual(rebased.selection_bounds,frozen.selection_bounds)
  assert.ok(rebased.selection_snapshot && rebased.selection_snapshot!==frozen.selection_snapshot)
  await page.getByRole('button',{name:'添加到工程 · 1'}).waitFor()
  const remaining=(await page.evaluate(() => window.prepareD1())).material_selection
  assert.deepEqual(remaining,[pair[1]])
  // Exercise the actual host and worker. A reference is available to a
  // later select(shared), but its first undo must restore no active coverage.
  Object.assign(doc.image.layers[0], { pixel_bounds: bounds, manifest_root_id: 'now',
    mask: { enabled: true, density: 1, feather: 0, default_fill: 'black', manifest_root_id: 'outline' } })
  const ordered = await page.evaluate(async () => {
    const {executeJob} = await import('/src/creative-image/host/execute.ts')
    const shared = {input_id:'original',manifest_root_id:'outline',layer_id:'art',face:'image',usage:'reference'}
    const run = operations => executeJob('local','canvas',{
      id:'ordered',kind:'edit_image_doc',document_id:'doc',revision:'1',
      input:{reference_selection:shared,history:[],operations},
    },new AbortController().signal,()=>false)
    const load={op:'select',shape:'shared',input_id:'original'}
    const active=await run([load])
    const restored=await run([load,{op:'select',shape:'undo'}])
    const sample={op:'sample',id:'art',x:420,y:300}
    const pixel=await run([sample])
    const mask=await run([{...sample,face:'mask'}])
    return [active.selection,restored.selection ?? null,pixel.sample,mask.sample,pixel.operations,mask.operations,
      pixel.selection ?? null,mask.selection ?? null]
  })
  assert.deepEqual(ordered[0].bounds,bounds)
  assert.deepEqual(ordered.slice(1),[null,'#5a5a5a','#ffffff',[],[],null,null])
  console.log('passive reference loaded at the requested operation and undone in actual job host')
  console.log('queue exclusions, paged placement, subset adoption and material-only selection refresh passed')
  console.log('image composer, independent material & selection hints, multi-document references, queue recovery and plan passed')
} finally {
  await browser?.close()
  await server.close()
}
