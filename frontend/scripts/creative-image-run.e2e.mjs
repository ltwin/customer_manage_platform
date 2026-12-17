// Local synthetic document, real editor, OPFS, compositor and comparison view.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { encodeLti1Sync } from '../src/creative-image/workers/lti1.ts'

const server = await createServer({
  plugins: [{
    name:'run-entry',
    resolveId(id){ if(id==='/run-entry.js') return id },
    load(id){ if(id==='/run-entry.js') return "import React from 'react'; import { createRoot } from 'react-dom/client'; export {React, createRoot}" },
  }],
  configFile: false, cacheDir: 'node_modules/.vite-image-run',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['lucide-react','fflate','react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','zustand','zustand/vanilla','react-router-dom','react-router'] },
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({
    ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : { channel: 'chrome' }),
    args: ['--enable-unsafe-webgpu','--use-angle=metal'],
  })
  const page = await browser.newPage({ viewport: {width: 1440, height: 850} })
  page.setDefaultTimeout(12000)
  const errors = [], writes = [], previews = [], starts = [], decisions = []
  page.on('pageerror', e => { errors.push(e.message); console.log(e.message) })
  const base = server.resolvedUrls.local[0]
  const bounds = { x:0, y:0, width:256, height:192 }
  const pixels = Uint8Array.from({ length:256*192*4 }, (_,i) => [Math.floor(i/4)%256, 60, 90, 255][i%4])
  const wire = encodeLti1Sync(pixels,256,192,'rgba8')
  const layer = { id:'tone', name:'暖色', kind:'pixel', parent_id:null, order:0, blend_mode:'normal', opacity:.8,
    fill_opacity:1, offset_x:0, offset_y:0, visible:true, color_tag:'none', locked_all:false, locked_position:false,
    pixel_bounds:bounds, manifest_root_id:'m' }
  const image = { schema_version:1, canvas:{width:256,height:192,ppi:72,color_space:'srgb8'},
    layers:[layer,{...layer, id:'eyes', name:'手绘修饰', order:1, opacity:0, manifest_root_id:undefined, pixel_bounds:{x:0,y:0,width:0,height:0}}] }
  const doc = { id:'doc', type_key:'layered_image', revision:'5', title:'合成图像', image,
    unit_revs:{layers:'2', canvas:'1', meta:'1','layer:tone':'5','layer:eyes':'4','layer:tone:pixels':'2','layer:eyes:pixels':'4'} }
  const restore = {keys:['act3','act5'],at_revision:'5',expected:{'layer:tone':'5'}}
  const entry = {name:'暖色',change:'modified',target:{kind:'layer',layer_id:'tone'}, units:['layer:tone'],status:'applied',restore,blocked:null}
  const plan = {document_id:'doc',run_id:'run',plan_id:'plan',event_seq:'5',type_key:'layered_image',current_revision:'5',
    before_revision:'2',revisions:['3','5'],sealed:false,truncated:false,pending_count:1,undo_all:restore,entries:[
      {...entry,key:'act3',revision:'3',blocked:{reason:'later_action',revision:'5',actor_kind:'agent'},restore:null},
      {...entry,key:'act5',revision:'5'},{...entry,key:'pending_job',status:'pending',restore:null}]}
  await page.route('**/fixture',route=>route.fulfill({contentType:'text/html',body:'<main class="cc-workspace"></main>'}))
  await page.route('**/tile',route=>route.fulfill({contentType:'application/octet-stream',body:Buffer.from(wire)}))
  await page.route('**/api/v1/**',route=>{
    const req = route.request(), url = new URL(req.url()), path = url.pathname
    const send = json => route.fulfill({json})
    if (path.endsWith('/image-jobs')) return send({ jobs: [] })
    if (path.endsWith('/image-jobs/claim')) return send({ job: null })
    if(path.endsWith('/image-resolutions')) {
      starts.push(req.postDataJSON().payload)
      return send({resolution_id:'res_5',at_revision:'5',state:'open'})
    }
    if(path.endsWith('/image-resolutions/res_5')) {
      const withTone = opacity => ({...image,layers:[{...image.layers[0],opacity},image.layers[1]]})
      return send({resolution_id:'res_5',at_revision:'5',state:'open',event_seq:'7',layer_id:'tone',face:'attributes',
        reason:'不透明度已变化。',alignment_risk:true,dependencies:['layer:tone'],
        strategies:['keep_current','apply_proposal','save_copy'],
        base:withTone(.6),current:withTone(.8),proposal:withTone(1)})
    }
    if(path.endsWith('/image-resolutions/res_5/decisions')) {
      decisions.push(req.postDataJSON().payload)
      image.layers[0].opacity=1
      doc.revision='6'
      doc.unit_revs['layer:tone']='6'
      return send({resolution_id:'res_5',state:'applied',at_revision:'5',previous_revision:'5',written_revision:'6',layer_id:'tone'})
    }
    if(path.endsWith('/commands')&&doc.revision==='6') {
      const payload = req.postDataJSON().payload
      writes.push(payload)
      return send({revision:'7',changed_units:['layer:tone'],annotated_units:[],removed_units:[],reset_required:false})
    }
    if(path.endsWith('/documents/doc')) return send(doc)
    if(path.endsWith('/run-changes')) {
      const key = url.searchParams.get('preview_key')
      if (!key) return send(plan)
      previews.push(key)
      return send({...plan,preview:{...image,layers:[{...layer,opacity:key==='all'?1:.6},image.layers[1]]}})
    }
    if(path.endsWith('/revisions/2')) { previews.push('before'); return send({view:{image:{...image,layers:[{...layer,opacity:1}]}}}) }
    if(path.endsWith('/image-manifests/batch-get')) return send({manifests:{m:{pixel_format:'rgba8',tile_edge:512,bounds,tiles:[{tx:0,ty:0,tile_id:'sample'}]}}})
    if(path.endsWith('/image-tiles/read-tickets')) return send({items:[{tile_id:'sample',url:base+'tile',expires_at:'2099-01-01T00:00:00Z'}]})
    if(path.endsWith('/image-run-decisions')||path.endsWith('/commands')) writes.push(req.postDataJSON().payload)
    if(path.endsWith('/image-run-decisions')) {
      plan.entries[1].status='kept'
      plan.event_seq='6'
      plan.plan_id='new'
      return send({state:'kept',revision:'5',event_seq:'6',pending_count:1})
    }
    return send({items:[],next_cursor:null})
  })
  await page.goto(base+'fixture')
  await page.evaluate(async()=>{
    const {React,createRoot}=await import('/run-entry.js')
    const {setAuthenticated} = await import('/src/auth/session.ts')
    setAuthenticated({access_token:'qa',expires_in:600,token_type:'Bearer'},{id:'local-run'})
    await import('/src/creative-canvas/editor/workspace.css')
    // Observe the real camera updates without adding a debug API to the editor.
    const {ImageCompositor}=await import('/src/creative-image/engine/compositor.ts')
    const cameras = new WeakMap()
    const setCamera = ImageCompositor.prototype.setCamera
    ImageCompositor.prototype.setCamera = function(camera) {
      setCamera.call(this, camera)
      cameras.set(this.canvas, { ...camera })
    }
    window.readCamera = canvas => cameras.get(canvas)
    const {default:Editor}=await import('/src/creative-image/ImageEditor.tsx')
    const {imageComposer}=await import('/src/creative-canvas/editor/imageComposer.ts')
    const composer=imageComposer()
    const root = createRoot(document.querySelector('main'))
    window.showRun = open => root.render(React.createElement(Editor,{
      documentID:'doc',canvasID:'c',nodeID:'node',canvasNodes:[],onClose(){},
      composer,onToggleAgent:open=>{ if (open) window.asked=composer.getState().prefill },
      imageRun:{documentID:'doc',runID:'run',open},
    }))
    window.showRun(false)
  })
  await page.locator('[data-gpu-mode="webgpu"] [data-layer-id="tone"][data-run-active]').waitFor()
  const selected = () => page.locator('[data-layer-id][aria-selected="true"]').getAttribute('data-layer-id')
  const selectedBefore = await selected()
  await page.evaluate(()=>window.showRun(true))
  const drawer = page.getByRole('complementary',{name:'本轮图像改动'})
  const second = drawer.locator('[data-run-key=act5]')
  await second.waitFor()
  assert.equal(await selected(),selectedBefore)
  assert.equal(await drawer.locator('ol').evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  await second.getByRole('button',{name:'定位到暖色'}).click()
  assert.equal(await selected(),'tone')
  await second.getByRole('button',{name:'对比',exact:true}).click()
  const dialog = page.getByRole('dialog',{name:'本轮改动对比'})
  await dialog.waitFor()
  await page.keyboard.down('Space')
  assert.equal(await dialog.getAttribute('data-current'),'true')
  await page.keyboard.up('Space')
  await dialog.getByText('并排').click()
  const vp = page.locator('.cc-image-viewport')
  const rect = await vp.boundingBox()
  const left = await vp.locator('.cc-image-canvas').boundingBox()
  const right = await dialog.locator('canvas').boundingBox()
  assert.equal(left.width,right.width)
  assert.equal(left.x+left.width,right.x)
  await page.mouse.move(rect.x+80,rect.y+100)
  await page.mouse.down()
  await page.mouse.move(rect.x+125,rect.y+120)
  await page.mouse.up()
  const oldZoom = await dialog.locator('.cc-run-controls span').innerText()
  await page.mouse.wheel(0,-90)
  await page.waitForFunction(old => document.querySelector('.cc-run-controls span').textContent !== old, oldZoom)
  const readCameras = () => page.evaluate(() => [
    window.readCamera(document.querySelector('.cc-image-viewport .cc-image-canvas')),
    window.readCamera(document.querySelector('.cc-run-comparison canvas')),
  ])
  const [zoomed, mirror] = await readCameras()
  assert.ok(zoomed?.zoom > 0)
  assert.deepEqual(zoomed, mirror)
  for (const width of [1680,1440]) {
    await page.setViewportSize({width, height:850})
    // Wait for viewport observation, React effects and both WebGPU backing stores.
    await page.waitForFunction(({width,oldWidth}) => {
      const live = document.querySelector('.cc-image-viewport .cc-image-canvas')
      const other = document.querySelector('.cc-run-comparison canvas')
      return live?.clientWidth === other?.clientWidth && live?.width === other?.width &&
        (width === 1440 ? live?.clientWidth === oldWidth : live?.clientWidth > oldWidth) &&
        live.width === Math.floor(live.clientWidth * devicePixelRatio)
    }, {width,oldWidth:left.width})
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.deepEqual(await readCameras(), [zoomed,zoomed])
  }
  if (process.env.SCREENSHOT_DIR) await page.screenshot({path:process.env.SCREENSHOT_DIR+'/image-run.png'})
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  assert.equal(await vp.evaluate(el=>el===document.activeElement),true)
  assert.equal((await vp.locator('.cc-image-canvas').boundingBox()).width,rect.width)
  for(const item of ['对比净影响','运行前版本']){
    await drawer.getByText(item,{exact:true}).click()
    await dialog.waitFor()
    await dialog.getByRole('button',{name:'退出对比'}).click()
  }
  assert.deepEqual(previews,['act5','all','before'])
  assert.deepEqual(writes,[])
  // A live transform is a local draft. A run invalidation cannot replace or commit it.
  await vp.focus()
  await page.keyboard.press('Shift+t')
  const frame = page.locator('.cc-image-transform-box')
  await frame.waitFor()
  const handle = await frame.locator('[data-handle=e]').boundingBox()
  await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2)
  await page.mouse.down()
  await page.mouse.move(handle.x-35,handle.y)
  await page.mouse.up()
  const draft = await frame.boundingBox()
  await drawer.getByRole('button',{name:'刷新改动'}).click()
  assert.equal(await second.getByText('撤回',{exact:true}).isDisabled(),true)
  assert.deepEqual(await frame.boundingBox(),draft)
  await vp.focus()
  await page.keyboard.press('Escape')
  await frame.waitFor({state:'detached'})
  assert.deepEqual(writes,[])
  await drawer.getByText('撤回整轮',{exact:true}).click()
  await drawer.getByText('取消',{exact:true}).click()
  assert.deepEqual(writes,[])
  await second.getByText('保留',{exact:true}).click()
  await second.getByText('已保留').waitFor()
  assert.deepEqual(writes.map(p=>[p.action,p.scope,p.keys]),[['keep','entries',['act5']]])
  await page.setViewportSize({width:1024,height:760})
  await page.evaluate(()=>window.showRun(true))
  await page.waitForFunction(()=>!document.querySelector('.cc-image-layer-list'))
  assert.ok(await drawer.isVisible())
  assert.equal(await drawer.locator('ol').evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  plan.plan_id='conflict'
  plan.entries[1]={...plan.entries[1],status:'conflict',restore:null,
    blocked:{reason:'changed_by_others',revision:'5',actor_kind:'photographer'}}
  plan.undo_all=null
  await drawer.getByRole('button',{name:'刷新改动'}).click()
  const review = page.getByRole('dialog',{name:'处理冲突'})
  await second.getByText('处理冲突').click()
  await review.getByText('询问助手').click()
  await review.waitFor({state:'detached'})
  assert.deepEqual(await page.evaluate(()=>window.asked.context), {
    document_id:'doc',revision:'5',layer_ids:['tone'],target:'image',resolution_id:'res_5',
  })
  assert.deepEqual(decisions,[])
  for (const cancel of [true,false]) {
    await second.getByText('处理冲突').click()
    await review.getByText('共同基线 · 60%').waitFor()
    assert.equal(await review.getByText('当前 · 80%').getAttribute('aria-pressed'),'true')
    assert.equal(await review.getByText('应用候选').isDisabled(),true)
    assert.match(await review.getByRole('status').innerText(), /对齐/)
    await review.getByText('共同基线 · 60%').click()
    await review.getByText('候选 · 100%').click()
    await review.getByText('差异',{exact:true}).click()
    assert.equal(await review.locator('.cc-review-image').count(),2)
    await page.keyboard.press('Control+z')
    assert.equal(writes.length,1)
    if (process.env.SCREENSHOT_DIR && cancel)
      await page.screenshot({path:process.env.SCREENSHOT_DIR+'/image-review.png'})
    await review.getByText(cancel?'取消':'应用候选',{exact:true}).click()
    await review.waitFor({state:'detached'})
    assert.equal(decisions.length,cancel?0:1)
  }
  assert.deepEqual(starts.at(-1),{at_revision:'5',plan_id:'conflict',run_id:'run',key:'act5',direction:'undo'})
  assert.deepEqual(decisions,[{at_revision:'5',action:'apply_proposal'}])
  await vp.focus()
  const undo = page.waitForRequest(r=>r.url().includes('/commands'))
  await page.keyboard.press('Control+z')
  const rollback=(await undo).postDataJSON().payload
  assert.deepEqual(rollback.operations,[{op:'update_layers',layers:[{id:'tone',opacity:.8}]}])
  assert.deepEqual(errors,[])
  console.log({selectedBefore,previews,split:left.width,restored:rect.width,writes})
} finally {
  await browser?.close()
  await server.close()
}
