// Run via TestImageMaterialsHTTP with D1_IMAGE_BROWSER=1. Add D1_LAYERED_LIBRARY=1 for layered asset import. Only the shell is
// supplied here. Documents, assets, media tickets and saves use the real router.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const { D1_API: api, D1_CANVAS: canvasID, D1_DOC: documentID, D1_TOKEN: token, D1_NODE: nodeID, D1_SAMPLE: sample } = process.env
assert.ok(api && canvasID && documentID && nodeID && token && new URL(api).hostname === '127.0.0.1')
const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-d1',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [{
    name: 'd1-entry',
    resolveId(id) { if (id === '/d1.js') return id },
    load(id) { if (id === '/d1.js') return "import React from 'react'; import { createRoot } from 'react-dom/client'; export { React, createRoot }" },
  }],
  optimizeDeps: { noDiscovery: true, include: ['lucide-react','fflate','react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','zustand','zustand/vanilla','react-router-dom','react-router'] },
})
// Seed a legacy image through real tile and document commands. Project
// materials are still absent at revision three.
async function seedLayers(id) {
  const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
  const { commandImageDocument, generateLayerID, readImageDocument } = await import('/src/creative-image/api.ts')
  const { localRaster } = await import('/src/creative-image/state/localPixels.ts')
  const { rasterPublisher } = await import('/src/creative-image/session.ts')
  const { TileWorkerPool } = await import('/src/creative-image/workers/pool.ts')
  const { sliceRgbaIntoTiles } = await import('/src/creative-image/engine/renderEdits.ts')
  const { placementOps } = await import('/src/creative-image/state/placement.ts')
  const pool = new TileWorkerPool(2)
  const publish = rasterPublisher(currentAccount(),id,pool)
  const rect = { x:0,y:0,width:1024,height:1024 }
  async function root(name) {
    const raw = await (await fetch('/d1-plate/' + name + '.png')).blob()
    const bitmap = await createImageBitmap(raw)
    const ctx = new OffscreenCanvas(1024,1024).getContext('2d')
    ctx.drawImage(bitmap,0,0)
    bitmap.close()
    const data = ctx.getImageData(0,0,1024,1024)
    const tiles = sliceRgbaIntoTiles(new Uint8Array(data.data.buffer),1024,1024,512)
    if (name === 'M') for (const t of tiles) t.pixels = t.pixels.filter((_,i)=>i%4===0)
    const raster = await localRaster(rect,tiles,512,[],name==='M'?'r8':'rgba8')
    return (await publish(raster,new AbortController().signal,()=>{})).id
  }
  const save = (doc,operations) => commandImageDocument(currentAccount(),id,crypto.randomUUID(),new Date().toISOString(),
    { expected:{ canvas:doc.unit_revs.canvas,layers:doc.unit_revs.layers },operations },false,'paint-v1')
  try {
    const initial = await readImageDocument(id)
    await save(initial,placementOps(initial.image,{id:generateLayerID(),title:'展台原片',first:true},rect,await root('base')))
    const base = await readImageDocument(id)
    const mask = await root('M')
    const layers = []
    for (const [key,title] of [['A1','道具 A'],['B1','道具 B'],['retouch','独立手修']]) {
      const layer = placementOps(base.image,{id:generateLayerID(),title,first:false},rect,await root(key))[0].layers[0]
      layers.push({...layer,order:layers.length+1,visible:key!=='B1',mask:{
        enabled:true,density:1,feather:0,default_fill:'black',manifest_root_id:mask,
      }})
    }
    await save(base,[{op:'add_layers',layers}])
  } finally { pool.dispose() }
}

const layered = process.env.D1_LAYERED_LIBRARY === '1'
const errors = [], posts = [], previews = []
let tileReads = 0
let browser, page, lost, checkedReceipt = false
try {
  await server.listen()
  browser = await chromium.launch({
    ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : { channel: 'chrome' }),
    args: ['--enable-unsafe-webgpu','--use-angle=metal'],
  })
  const start = async () => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    p.on('pageerror', e => errors.push(e.message))
    p.setDefaultTimeout(12000)
    await p.route('**/fixture', route => route.fulfill({ contentType: 'text/html', body: '<main class="cc-workspace"></main>' }))
    if (sample) await p.route(/\/d1-plate\/(base|M|A1|B1|retouch)\.png$/,route =>
      route.fulfill({ path:join(sample,'fixture',new URL(route.request().url()).pathname.split('/').at(-1)) }))
    await p.route('**/api/v1/**', async route => {
      const req = route.request(), url = new URL(req.url())
      // Only a local prompt is needed to check image references. The mock
      // conversation list is empty. No model or external media API is used.
      assert.ok(!url.pathname.endsWith('/runs'), 'must not submit model jobs')
      if (url.pathname.endsWith('/conversations')) return route.fulfill({ json:{ items:[] } })
      if (url.pathname.endsWith('/egress-consent')) return route.fulfill({ json:{ effective:false, revision:'0' } })
      const res = await route.fetch({ url: api + url.pathname + url.search, headers: { ...req.headers(), authorization: 'Bearer ' + token }, maxRedirects: 0 })
      if (url.pathname.endsWith('/image-tiles/read-tickets')) tileReads++
      if (url.pathname.endsWith('/image-preview') && res.ok()) previews.push(req.postDataJSON().payload.rendered_revision)
      if (!layered && url.pathname.endsWith('/commands') && url.searchParams.get('image_render') === 'composite-v1') {
        // Lose only the first ACK, after the real server transaction committed.
        if (!lost) {
          assert.equal(res.status(),200)
          lost = [req.postDataJSON(),await res.json()]
          return route.abort('failed')
        }
        if (!checkedReceipt) {
          assert.deepEqual(req.postDataJSON(),lost[0])
          assert.deepEqual(await res.json(),lost[1])
          checkedReceipt = true
        }
        posts.push([res.status(), req.postDataJSON().payload])
      }
      if (!res.ok() && !url.pathname.endsWith('/media-access-tickets')) console.log(req.method(),url.pathname.split('/').at(-1),res.status())
      await route.fulfill({ response: res })
    })
    await p.goto(server.resolvedUrls.local[0] + 'fixture')
    await p.evaluate(async () => {
      const { setAuthenticated } = await import('/src/auth/session.ts')
      setAuthenticated({ access_token: 'fixture', expires_in: 600, token_type: 'Bearer' }, { id: 'local' })
    })
    if (layered) await p.evaluate(async ({ canvasID, documentID, nodeID }) => {
      const { currentAccount, send, read } = await import('/src/creative-canvas/editor/api.ts')
      const { commandImageDocument, generateLayerID } = await import('/src/creative-image/api.ts')
      const canvas = await read('/canvases/' + canvasID)
      const node = canvas.nodes.find(n => n.id === nodeID)
      if (!node.capabilities.actions.includes('save_to_library')) throw new Error('missing library action')
      const layers = ['底图', '光效'].map((name, order) => ({
        id: generateLayerID(), name, order, kind:'pixel', visible:true, color_tag:'none', blend_mode:'normal',
        parent_id:null, opacity:1, fill_opacity:1, locked_all:order === 1, locked_position:false,
        ...(order === 1 && {clipped:true,mask:{enabled:true,default_fill:'white',density:1,feather:0}}),
        offset_x:0, offset_y:0, pixel_bounds:{x:0,y:0,width:0,height:0},
      }))
      const { revision } = await commandImageDocument(currentAccount(), documentID, crypto.randomUUID(), new Date().toISOString(),
        { expected:{layers:'1'}, operations:[{op:'add_layers',layers}] }, false, 'paint-v1')
      const operation = crypto.randomUUID()
      await send(currentAccount(), '/assets/from-canvas-node', JSON.stringify({
        operation_id: operation, client_created_at: new Date().toISOString(),
        payload:{ canvas_id: canvasID, node_id: nodeID, expected_data_revision: node.data_revision,
          expected_document_revision:revision, target:{ title:'双层光效' } },
      }), operation)
    }, {canvasID,documentID,nodeID})
    if (sample && !page) await p.evaluate(seedLayers,documentID)
    await p.evaluate(async ({ canvasID,documentID,nodeID,layered }) => {
      const { React,createRoot } = await import('/d1.js')
      await import('/src/index.css')
      await import('/src/creative-canvas/editor/workspace.css')
      const { default: Editor } = await import('/src/creative-image/ImageEditor.tsx')
      const { imageComposer } = await import('/src/creative-canvas/editor/imageComposer.ts')
      const { default: Panel } = await import('/src/creative-canvas/editor/AgentPanel.tsx')
      const { read } = await import('/src/creative-canvas/editor/api.ts')
      const canvas = await read('/canvases/' + canvasID)
      const savedNode = canvas.nodes.find(n => n.id === nodeID)
      if (layered && savedNode.document_summary?.image?.revision !== '2') throw new Error('missing document revision')
      const composer = imageComposer()
      window.peekD1 = async () => {
        const source = composer.getState().editor
        if (!source) throw new Error('composer not ready')
        return source.prepare(new AbortController().signal)
      }
      const imageRunControl = { documentID, nodeID, composer, onRun() {} }
      const catalog = { limits:{ attachments:10, image_preview_count:8, auto_compact_percent:80 }, skills:[],
        models:[{ model_key:'local',display_name:'本地测试',available:true,capability:{image_input:true} }] }
      function Fixture() {
        const [open, setOpen] = React.useState(false)
        const [parked, setParked] = React.useState(false)
        return React.createElement(React.Fragment, null,
          React.createElement(Panel, { account:'local', canvasID, canvas, open, parked, catalog, imageRunControl, onOpenChange:setOpen }),
          React.createElement(Editor, { canvasID, documentID, nodeID, documentNode: canvas.nodes.find(n=>n.id===nodeID),
            canvasNodes: canvas.nodes, composer, agentOpen:open, onAgentParkedChange:setParked,
            onSaveToLibrary:layered ? revision => {window.savedRevision = revision} : undefined,
            onToggleAgent:next=>setOpen(next ?? !open), onClose() {} }))
      }
      const root = createRoot(document.querySelector('main'))
      root.render(React.createElement(Fixture))
      window.showAssetLibrary = async () => {
        const { default: Library } = await import('/src/creative-canvas/editor/LibraryDrawer.tsx')
        const ignore = () => {}
        root.render(React.createElement(React.Fragment, null,
          React.createElement(Panel, { key:'library', account:'local', canvasID, canvas, open:true, catalog }),
          React.createElement('div',{className:'cc-layout'},React.createElement(Library, {
            hidden:false, tick:0, task:null, canPlace:true, onPlace:ignore, onFill:ignore, onPick:ignore,
            onClose:ignore, onWidth:ignore, onAssets:ignore, onCatalog:ignore,
          }))))
      }
    }, { canvasID,documentID,nodeID,layered })
    return p
  }
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  const text = value => page.getByText(value, { exact: true }).first().waitFor()
  const screenshot = async name => {
    if (process.env.D1_SCREENSHOTS) await page.screenshot({path:process.env.D1_SCREENSHOTS+'/'+name+'.png'})
  }
  page = await start()
  const state = () => page.evaluate(async id => (await import('/src/creative-image/api.ts')).readImageDocument(id),documentID)
  const original = await state()
  assert.ok(!original.image.composition)
  if (sample) {
    assert.equal(original.revision,'3')
    assert.equal(original.image.layers.length,4)
    await page.waitForResponse(r=>r.url().includes('/image-preview?') && r.ok())
  }
  const viewport = () => page.locator('.cc-image-viewport')
  const preview = () => page.locator('.cc-image-placement img')
  const thumb = title => page.locator('.im-mat-row').filter({ hasText: title }).locator('.im-mat-thumb').first()
  async function dropOnImage(source, left = .68, top = .32, hoverShot) {
    await source.waitFor()
    const view = await viewport().boundingBox()
    const targetPosition = { x: Math.round(view.width * left), y: Math.round(view.height * top) }
    // Begin moving before testing the destination: the open picker or
    // original-image dialog covers it until the native drag has started.
    await source.scrollIntoViewIfNeeded()
    const from = await source.boundingBox()
    const x = from.x+from.width/2, y = from.y+from.height/2
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x-20,y-4,{steps:4})
    await page.waitForFunction(() => document.documentElement.dataset.draggingImage)
    await page.mouse.move(view.x+targetPosition.x,view.y+targetPosition.y,{steps:8})
    await page.locator('.cc-image-viewport[data-image-over]').waitFor()
    if (hoverShot) await screenshot(hoverShot)
    await page.mouse.up()
    if (sample) {
      await preview().waitFor()
      const rect = await preview().boundingBox()
      assert.ok(Math.abs(rect.x + rect.width/2 - view.x - targetPosition.x) < 2, 'wrong placement x')
      assert.ok(Math.abs(rect.y + rect.height/2 - view.y - targetPosition.y) < 2, 'wrong placement y')
      assert.equal(await page.locator('[data-dragging-image],[data-image-over]').count(), 0)
    }
  }
  async function cancelPlacement() {
    await preview().waitFor()
    await page.keyboard.press('Escape')
    await preview().waitFor({ state:'hidden' })
    await page.locator('.cc-image-viewport[data-can-place]').waitFor()
  }
  if (layered) {
    await click('存入资产库')
    assert.equal(await page.evaluate(() => window.savedRevision),original.revision)
    await click('工程素材')
    await click('资产库')
    await click('分层图像')
    await dropOnImage(thumb('双层光效'))
    await button('撤销本人操作').and(page.locator(':enabled')).waitFor()
    const added = (await state()).image.layers
    assert.equal(added.length,5)
    assert.equal(added[2].kind,'group')
    assert.equal(added[3].parent_id,added[2].id)
    assert.equal(added[4].parent_id,added[2].id)
    assert.equal(added[4].clipped,true)
    assert.equal(added[4].locked_all,true)
    assert.deepEqual(added[4].mask,original.image.layers[1].mask)
    await screenshot('layered')
    // Reverting a rename advances the parent revision even though the
    // imported group is back to its original state.
    const group = page.locator('[data-layer-id="' + added[2].id + '"] .cc-image-layer-text')
    const saved = () => page.waitForResponse(r => r.url().includes('/commands') && r.request().method() === 'POST')
    const renamed = saved()
    await group.dblclick()
    await group.locator('input').fill('临时组名')
    await group.locator('input').press('Enter')
    assert.ok((await renamed).ok())
    await page.waitForFunction(() => document.querySelector('.cc-image-topbar')?.innerText.includes('已保存'))
    const reversed = saved()
    await click('撤销本人操作')
    assert.ok((await reversed).ok())
    await page.waitForFunction(() => document.querySelector('.cc-image-topbar')?.innerText.includes('已保存'))
    assert.deepEqual((await state()).image.layers, added)
    const removed = saved()
    await click('撤销本人操作')
    assert.ok((await removed).ok())
    await page.locator('[data-layer-id="' + added[2].id + '"]').waitFor({ state:'detached' })
    await button('重做').and(page.locator(':enabled')).waitFor()
    assert.deepEqual((await state()).image.layers,original.image.layers)
    await click('重做')
    await button('撤销本人操作').and(page.locator(':enabled')).waitFor()
    assert.deepEqual((await state()).image.layers,added)
    const done = page.waitForResponse(r => r.url().includes('/commands') && r.request().method() === 'POST')
    await thumb('双层光效').dragTo(page.locator('.cc-image-layers'))
    assert.ok((await done).ok())
    const twice = (await state()).image.layers
    assert.equal(twice.length,8)
    assert.notEqual(twice[5].id,added[2].id)
    assert.deepEqual(errors,[])
  } else {
  await click('工程素材')
  await click('添加素材')
  if (sample) {
    await click('资产库')
    await dropOnImage(thumb('金属光泽'),.68,.32,'07-drag-targets')
    await screenshot('07-asset-drop')
    await cancelPlacement()
    assert.deepEqual((await state()).image, original.image)
    assert.equal((await page.evaluate(() => window.peekD1())).material_selection,undefined)
    await click('画布')
    await click('置入 机械剑 · 原版')
    await cancelPlacement()
    await click('设定图')
    await dropOnImage(thumb('青铜剑 · 细节'))
    await cancelPlacement()
    await click('画布')
  }
  await click('选择 机械剑 · 原版')
  await click('资产库')
  await click('选择 机械剑 · 原版')
  await click('选择 机械剑 · 战损')
  await click('选择 剑柄 · 细节')
  const snap = await page.evaluate(() => window.peekD1())
  assert.equal(snap.material_selection.length, 4)
  assert.equal(snap.material_selection[0].content_revision_id,snap.material_selection[1].content_revision_id)
  assert.equal(new Set(snap.material_selection.map(v => v.entry_id)).size,4)
  assert.equal(posts.length,0)
  await screenshot('01-pick')
  const readsBefore = tileReads
  await click('添加到工程 · 4')
  await click('核对上次保存')
  await button('编辑 剑柄 · 细节').waitFor()
  assert.equal(checkedReceipt,true)
  assert.equal(posts[0][0],200)
  assert.equal(posts[0][1].operations[0].entries.length,4)
  await page.locator('.im-mat-row img').first().waitFor()
  await screenshot('02-project')
  await click('勾选 剑柄 · 细节')
  await click('画布')
  await click('选择 机械剑 · 原版')
  const mix = await page.evaluate(() => window.peekD1())
  assert.deepEqual(mix.material_selection.map(v=>v.kind),['entry','candidate'])
  await button('添加到工程 · 1').waitFor()
  await click('清除选择')
  await click('工程')
  await click('撤销本人操作')
  await text('留一份参考，供下次改稿')
  assert.equal(await page.locator('.im-mat-row').count(),0)
  await click('重做')
  await click('编辑 剑柄 · 细节')
  await page.getByLabel('工程名称').fill('剑柄 · 战损版')
  await page.getByLabel('描述',{exact:true}).fill('保留三枚铜环')
  await click('保存信息')
  await click('编辑 剑柄 · 战损版')
  await click('检查来源更新')
  await text('来源版本未变')
  await page.locator('.im-mat-detail .im-mat-picture img').first().waitFor()
  await screenshot('03-details')
  await click('查看原图 · 剑柄 · 战损版')
  await page.locator('.im-mat-views img').first().waitFor()
  await click('放大')
  await click('关闭原图')
  await click('移除')
  await button('编辑 剑柄 · 战损版').waitFor({state:'hidden'})
  await click('撤销本人操作')
  await button('编辑 剑柄 · 战损版').waitFor()
  assert.equal(tileReads,readsBefore,'reading project materials reloaded native image tile data')
  await page.close()
  page = await start()
  await click('工程素材')
  assert.equal(await page.locator('.im-mat-row').count(),4)
  await page.getByRole('searchbox',{name:'搜索素材'}).fill('三枚')
  await page.waitForFunction(() => document.querySelectorAll('.im-mat-row').length===1)
  await click('编辑 剑柄 · 战损版')
  assert.equal(await page.getByLabel('描述',{exact:true}).inputValue(),'保留三枚铜环')
  assert.equal(posts.length,6)
  await click('返回工程素材')
  await click('设定图')
  await click('选择 青铜剑 · 细节')
  const pick = (await page.evaluate(() => window.peekD1())).material_selection[0]
  assert.equal(pick.source.kind,'character_view')
  assert.equal(pick.source.view_index,2)
  assert.equal(pick.content_revision_id,snap.material_selection[3].content_revision_id)
  await click('添加到工程 · 1')
  await click('编辑 青铜剑 · 细节')
  assert.equal(await page.getByLabel('描述',{exact:true}).inputValue(),'三枚铜环')
  await click('换成手修版')
  await click('资产库')
  await click('采用 机械剑 · 战损')
  await click('编辑 青铜剑 · 细节')
  const revise = async () => page.evaluate(async id => {
    const { read } = await import('/src/creative-canvas/editor/api.ts')
    const asset = await read('/assets/' + id)
    const card = await read('/content-revisions/' + asset.content_revision_id)
    const character = card.payload.character
    character.views.reverse()
    const key = crypto.randomUUID()
    const response = await fetch('/api/v1/creative/assets/' + id + '/character-revisions',{
      method:'POST', headers:{'content-type':'application/json','idempotency-key':key},
      body:JSON.stringify({operation_id:key,client_created_at:new Date().toISOString(),payload:{expected_revision:asset.revision,character}}),
    })
    if (!response.ok) throw new Error('Could not publish new card ' + response.status)
    return (await response.json()).content_revision_id
  },pick.source.asset_id)
  await revise()
  await click('检查来源更新')
  await text('设定图已更新，请选择具体视图')
  assert.equal(await page.locator('.im-mat-version').count(),2)
  await page.locator('.im-mat-version').first().getByText('对比',{exact:true}).click()
  await page.locator('.im-mat-views img').nth(1).waitFor()
  await screenshot('04-compare')
  await page.locator('.im-mat-compare').getByRole('button',{name:'100%'}).click()
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('.im-mat-views img')]
    return images.length >= 2 && images.every(img => img.naturalWidth > 0 &&
      Math.abs(img.getBoundingClientRect().width * devicePixelRatio - img.naturalWidth) < 1)
  })
  await screenshot('13-original-pixels')
  // Geometry only. Supply an isolated 8K intrinsic size without fetching
  // a real photograph or allocating an 8K document render.
  await page.locator('.im-mat-views img').first().evaluate(async img => {
    img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8192" height="4608"><rect width="8192" height="4608" fill="#333"/></svg>')
    await img.decode()
  })
  await page.waitForFunction(() => {
    const view = document.querySelector('.im-mat-views figure > div')
    const img = view?.querySelector('img')
    return img && img.naturalWidth === 8192 && Math.abs(img.getBoundingClientRect().width * devicePixelRatio - 8192) < 1 &&
      view.scrollWidth > view.clientWidth
  })
  await click('适应')
  await click('关闭原图')
  await revise()
  await page.locator('.im-mat-version').first().getByText('采用新版',{exact:true}).click()
  await page.getByRole('alert').filter({hasText:'第 1 张素材无法使用'}).waitFor()
  await click('检查来源更新')
  await text('设定图已更新，请选择具体视图')
  await page.locator('.im-mat-version').first().getByText('采用新版',{exact:true}).click()
  await button('编辑 青铜剑 · 细节').waitFor()
  assert.deepEqual(posts.slice(6).map(r => r[0]),[200,200,404,200])
  await click('撤销本人操作')
  await click('编辑 青铜剑 · 细节')
  await page.getByText('来源基准',{exact:false}).waitFor()
  await click('返回工程素材')
  await click('画布')
  await click('选择 机械剑 · 原版')
  await click('资产库')
  await click('选择 机械剑 · 原版')
  await click('设定图')
  await click('选择 青铜剑 · 正面')
  await click('资产库')
  await click('选择 剑柄 · 细节')
  const third = (await page.evaluate(() => window.peekD1())).material_selection
  await revise()
  await page.getByRole('searchbox',{name:'搜索素材'}).fill('剑柄')
  await click('添加到工程 · 4')
  await page.getByRole('alert').filter({hasText:'第 3 张素材无法使用'}).waitFor()
  assert.equal(await page.locator('.im-mat-basket button').count(),4)
  assert.equal(await page.locator('.im-mat-basket [data-failed="true"]').getAttribute('aria-label'),'移出第 3 张 青铜剑 · 正面')
  await screenshot('05-batch-error')
  await click('移出第 3 张 青铜剑 · 正面')
  await page.getByRole('searchbox',{name:'搜索素材'}).fill('')
  await click('选择 机械剑 · 战损')
  await click('添加到工程 · 4')
  await page.waitForFunction(() => document.querySelectorAll('.im-mat-row').length===9)
  const retained = posts.at(-1)[1].operations[0].entries
  assert.deepEqual(retained.slice(0,3).map(v=>v.entry_id),[third[0],third[1],third[3]].map(v=>v.entry_id))
  await click('撤销本人操作')
  await page.waitForFunction(() => document.querySelectorAll('.im-mat-row').length===5)
  if (sample) {
    await click('资产库')
    await click('选择 回图 A')
    await click('选择 回图 B')
    await click('添加到工程 · 2')
    await button('编辑 回图 B').waitFor()
    const fresh = await state()
    assert.deepEqual(fresh.image.layers,original.image.layers)
    assert.deepEqual(fresh.image.canvas,original.image.canvas)
    for (const [unit,rev] of Object.entries(original.unit_revs)) assert.equal(fresh.unit_revs[unit],rev)
    assert.deepEqual(previews,['3'])
    console.log('Saved 2 local fixed responses. Revision',original.revision,'to',fresh.revision,'native layers, masks and canvas unchanged. Preview revisions',previews)
    await page.locator('.im-mat-row').filter({hasText:'回图 B'}).locator('img').waitFor()
    console.log('Native tile ticket batches before and after 6 directory operations',readsBefore)
    await screenshot('06-reopened')
    await click('查看原图 · 回图 A')
    await page.locator('.im-mat-views img').waitFor()
    await click('关闭原图')
    // Return to the actual drawing tools after the material history.
    await click('收起工程素材')
    const viewport = page.locator('.cc-image-viewport')
    await viewport.focus()
    await page.keyboard.press('b')
    const box = await viewport.boundingBox()
    const x = box.x + box.width * .65, y = box.y + box.height * .45
    const ink = page.waitForResponse(r=>r.url().includes('/commands?') && r.ok())
    await page.mouse.move(x-21,y)
    await page.mouse.down()
    await page.mouse.move(x+21,y+6,{steps:7})
    await page.mouse.up()
    await ink
    const painted=await state()
    assert.notDeepEqual(painted.image.layers,fresh.image.layers)
    assert.deepEqual(painted.image.composition,fresh.image.composition)
    assert.equal(painted.unit_revs['cg:materials'],fresh.unit_revs['cg:materials'])
    await page.close()
    page=await start()
    await click('工程素材')
    await button('编辑 回图 B').waitFor()
    const reopened=await state()
    assert.deepEqual(reopened.image,painted.image)
    assert.equal(reopened.revision,painted.revision)
    console.log('Brush persisted across a second cold reopen',painted.revision)
  }
  // Use an image which has never been collected. With no previous image,
  // the same drop should initialise the document from its original pixels.
  const beforePlace = await state()
  assert.ok(!Object.values(beforePlace.image.composition.materials).some(m => m.name === '金属光泽'))
  await click('资产库')
  function save() {
    const result = page.waitForResponse(r => r.url().includes('/commands?') && r.ok())
    // A locator failure can close the page before the expected response.
    void result.catch(() => {})
    return result
  }
  const placed = save()
  await dropOnImage(thumb('金属光泽'))
  if (sample) await page.locator('.cc-image-edit-actions').getByRole('button',{ name:/确认变换/ }).click()
  await placed
  const next = await state()
  assert.deepEqual(next.image.composition,beforePlace.image.composition)
  assert.equal(next.unit_revs['cg:materials'],beforePlace.unit_revs['cg:materials'])
  assert.equal(next.image.layers.length,beforePlace.image.layers.length+1)
  const layer = next.image.layers.find(l=>l.name === '金属光泽')
  assert.equal(layer.kind,'pixel')
  assert.equal(layer.pixel_bounds.width,192)
  assert.equal(layer.pixel_bounds.height,192)
  if (sample) {
    assert.deepEqual(next.image.layers.filter(l=>l.id!==layer.id), beforePlace.image.layers)
    assert.ok(layer.offset_x>416 && layer.offset_y<416)
  } else {
    assert.equal(next.image.canvas.width,192)
    assert.equal(next.image.canvas.height,192)
  }
  await page.locator('[data-layer-id="'+layer.id+'"]').waitFor()
  await screenshot('08-placed-layer')
  await click('工程')
  await dropOnImage(thumb('剑柄 · 战损版'),.42,.55)
  await preview().waitFor()
  await cancelPlacement()
  await click('置入 剑柄 · 战损版')
  await preview().waitFor()
  const saveProject = save()
  await page.locator('.cc-image-edit-actions').getByRole('button',{ name:/确认变换/ }).click()
  await saveProject
  const after = await state()
  const copy = after.image.layers.find(l=>l.name==='剑柄 · 战损版')
  assert.ok(copy)
  assert.equal(copy.offset_x,(after.image.canvas.width-192)/2)
  assert.equal(copy.offset_y,(after.image.canvas.height-192)/2)
  assert.deepEqual(after.image.composition,beforePlace.image.composition)
  const undo = save()
  await click('撤销本人操作')
  await undo
  assert.deepEqual((await state()).image, next.image)
  const redo = save()
  await click('重做')
  await redo
  assert.deepEqual((await state()).image, after.image)
  await page.close()
  page = await start()
  await page.locator('[data-layer-id="'+copy.id+'"]').waitFor()
  assert.deepEqual((await state()).image, after.image)
  await click('置入图片')
  await page.getByRole('tab',{ name:'工程素材' }).click()
  const projectPick = page.getByRole('listbox',{ name:'工程素材图片' }).getByRole('option',{ name:'剑柄 · 战损版' })
  await projectPick.click()
  await cancelPlacement()
  await click('置入图片')
  await page.getByRole('tab',{ name:'工程素材' }).click()
  await dropOnImage(projectPick, .5,.5)
  await cancelPlacement()
  await click('置入图片')
  await page.getByRole('tab',{ name:'设定图' }).click()
  const viewPick = page.getByRole('listbox',{name:'设定图'}).getByRole('option').first()
  await viewPick.click()
  await cancelPlacement()
  await click('工程素材')
  await click('查看原图 · 剑柄 · 战损版')
  await page.locator('.im-mat-views img').waitFor()
  const zoomImage = page.locator('.im-mat-views [draggable=true]')
  // Cancelling a drag should restore the comparison, not place the image.
  const zoomBox = await zoomImage.boundingBox()
  await page.mouse.move(zoomBox.x+60,zoomBox.y+60)
  await page.mouse.down()
  await page.mouse.move(zoomBox.x+90,zoomBox.y+65,{steps:4})
  await page.waitForFunction(() => document.documentElement.dataset.draggingImage && !document.querySelector('.im-mat-compare[open]'))
  await page.mouse.move(4,4,{steps:3})
  await page.mouse.up()
  await zoomImage.waitFor()
  await dropOnImage(zoomImage,.5,.5)
  await cancelPlacement()
  // The layer panel centres a new independent layer and leaves the
  // existing layer-tree reorder gesture alone.
  await thumb('剑柄 · 战损版').dragTo(page.locator('.cc-image-layers'))
  await preview().waitFor()
  const bounds = await preview().boundingBox(), view = await viewport().boundingBox()
  assert.ok(Math.abs(bounds.x + bounds.width / 2 - view.x - view.width / 2) < 2)
  await cancelPlacement()
  const prompt = page.getByRole('textbox',{name:'创作问题'})
  const refs = prompt.locator('[data-ref]')
  await click('引用 剑柄 · 战损版')
  await refs.filter({hasText:'剑柄 · 战损版'}).waitFor()
  await prompt.press('End')
  await page.keyboard.type('参照这张图的造型，配色看 ')
  await click('资产库')
  await thumb('金属光泽').dragTo(prompt)
  await refs.filter({hasText:'金属光泽'}).waitFor()
  await refs.locator('img').nth(1).waitFor()
  assert.match(await prompt.innerText(),/参照这张图的造型/)
  assert.equal(await page.locator('.im-mat-basket').count(),0)
  await screenshot('10-material-workflow')
  await click('设定图')
  await thumb('青铜剑 · 细节').dragTo(page.locator('.cc-agent-panel'))
  await refs.filter({hasText:'青铜剑 · 细节'}).waitFor()
  await refs.filter({hasText:'剑柄 · 战损版'}).waitFor()
  assert.equal(await refs.count(),3)
  await click('移除引用 青铜剑 · 细节')
  assert.equal(await refs.count(),2)
  await page.setViewportSize({ width:1024,height:840 })
  await click('工程素材')
  await click('画布')
  await click('引用 机械剑 · 原版')
  await refs.filter({hasText:'机械剑 · 原版'}).waitFor()
  assert.equal(await refs.count(),3)
  await screenshot('11-narrow-assistant')
  await click('工程素材')
  await click('工程')
  await click('编辑 剑柄 · 战损版')
  const notes = page.getByLabel('描述',{exact:true})
  await notes.fill('保留三枚铜环，第三枚有缺口')
  await click('引用 剑柄 · 战损版')
  await notes.waitFor({state:'hidden'})
  await click('工程素材')
  await notes.waitFor()
  assert.equal(await notes.inputValue(),'保留三枚铜环，第三枚有缺口')
  await button('保存信息').waitFor()
  await page.locator('.im-mat-detail .im-mat-picture img').first().waitFor()
  await screenshot('14-draft-restored')
  assert.deepEqual((await state()).image, after.image)
  // The main workspace library also exposes image cards via its native drag.
  await page.setViewportSize({ width:1440,height:900 })
  await page.evaluate(() => window.showAssetLibrary())
  const card = page.locator('#creative-library [data-asset][data-kind="image"]').filter({hasText:'金属光泽'}).first()
  await card.dragTo(prompt)
  await refs.filter({hasText:'金属光泽'}).waitFor()
  assert.equal(await refs.count(),1)
  await screenshot('12-library-assistant')
  console.log('Direct drop from asset library, project placement, undo/redo and cold reopen preserved the directory and original image', next.revision, after.revision)
  assert.deepEqual(errors,[])
  console.log('D1 WebGPU editor + PostgreSQL • 4 positions, lost ACK, replay, undo, redo, patch, cold reopen, single view, derivative, V2/V3 conflict, indexed rejection, repair')
  }
} catch(e) {
  if (page && !page.isClosed()) {
    console.log(String(e), errors, await page.locator('body').innerText().then(t=>t.slice(-650)).catch(()=>''),posts.map(p=>p[0]))
    if (process.env.D1_SCREENSHOTS) await page.screenshot({ path: process.env.D1_SCREENSHOTS + '/failed.png' }).catch(()=>{})
  }
  throw e
} finally {
  await browser?.close()
  await server.close()
}
