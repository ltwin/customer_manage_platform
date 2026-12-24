// cd frontend && node scripts/creative-image-brush-workload.e2e.mjs [--pen]
// Real editor and WebGPU. The disposable document, command receipts and
// media store are local to this test. All non-local requests are blocked.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { json } from 'node:stream/consumers'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const manual = process.argv.includes('--pen')
const old = !!process.env.BRUSH_BASELINE_ROOT
const source = process.argv.includes('--adopt') ? await json(process.stdin) : undefined
const display = process.argv.includes('--display') ? await json(process.stdin) : undefined
const frontend = fileURLToPath(new URL('../', import.meta.url))
const root = resolve(process.env.BRUSH_BASELINE_ROOT || frontend)
const server = await createServer({
  root, configFile:false, logLevel:'error',
  cacheDir:resolve(frontend,'node_modules/.vite-image-brush-workload' + (old ? '-old' : '')),
  server:{host:'127.0.0.1',port:0,hmr:false},
  optimizeDeps:{noDiscovery:true,include:['lucide-react','fflate','react','react-dom','react-dom/client',
    'react/jsx-runtime','react/jsx-dev-runtime','zustand','zustand/vanilla','react-router-dom','react-router']},
  plugins:[{name:'brush-test-entry',resolveId(id){if(id==='/mount.js')return id},
    load(id){if(id==='/mount.js')return "import React from 'react'; import { createRoot } from 'react-dom/client'; export {React, createRoot}"}}],
})
const percentile = (data,p) => +[...data].sort((a,b)=>a-b)[Math.ceil(data.length*p)-1].toFixed(2)
const stats = data => ({n:data.length,first:+data[0].toFixed(2),p50:percentile(data,.5),p95:percentile(data,.95)})
const digest = x => createHash('sha256').update(x).digest('hex')

async function editor(page, size, mode) {
  const origin = server.resolvedUrls.local[0]
  const canvas = {width:size,height:size===4096?2160:size,ppi:300,color_space:'srgb8'}
  const layer = {id:'ink',name:'手绘',kind:'pixel',parent_id:null,order:1,blend_mode:'normal',opacity:1,
    fill_opacity:1,offset_x:0,offset_y:0,visible:true,color_tag:'none',locked_all:false,locked_position:false,
    pixel_bounds:{x:0,y:0,width:0,height:0}}
  const other = {...layer,id:'other',name:'助手',order:0,mask:{enabled:true,density:1,feather:0,default_fill:'white'}}
  const image = {schema_version:1,canvas,layers:[other,layer]}
  const doc = {id:'doc',type_key:'layered_image',revision:'5',title:'本地试笔',
    image:display?.image ?? image,unit_revs:{layers:'2',canvas:'1',meta:'1','layer:ink':'5','layer:ink:pixels':'5',
      'layer:other':'5','layer:other:pixels':'5','layer:other:mask':'5'}}
  const errors=[], commands=[], manifests=[], jobs=[]
  let preview
  page.on('pageerror',err=>{errors.push(err.message);console.error(err.message)})
  page.setDefaultTimeout(15000)
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()), path=url.pathname
    if(url.origin!==new URL(origin).origin)return route.abort()
    if(path==='/fixture')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta charset="UTF-8"><title>仅限本机试笔 · 关闭即丢弃</title><style>body{margin:0}main{height:100vh}</style><main class="cc-workspace"></main>'})
    if(display && path.startsWith('/tile/')){
      const bytes=display.wires[path.slice('/tile/'.length)]
      return route.fulfill({contentType:'application/octet-stream',body:Buffer.from(bytes,'base64')})
    }
    if(!path.startsWith('/api/'))return route.continue()
    const send=json=>route.fulfill({json})
    if(path.endsWith('/documents/doc'))return send(doc)
    if(path.endsWith('/revisions/'+(source?.revision ?? '5')))
      return send({revision:source?.revision ?? '5',view:{image:source?.image ?? image}})
    if(path.endsWith('/image-jobs/claim'))return send({job:null})
    if(path.endsWith('/image-jobs'))return send({jobs})
    if(path.endsWith('/image-manifests/batch-get'))return send({manifests:display?.manifests ?? {}})
    if(display && path.endsWith('/image-tiles/read-tickets'))return send({
      items:req.postDataJSON().tile_ids.map(tile_id=>({tile_id,url:origin+'tile/'+tile_id,expires_at:'2099-01-01T00:00:00Z'}))})
    if(path.endsWith('/image-tiles/lookup'))return send({
      items:req.postDataJSON().items.map(item=>({status:'ready',tile_id:item.tile_hash}))})
    if(path.endsWith('/image-manifests')){
      manifests.push(req.postDataJSON())
      return send({manifest_id:'m'+manifests.length})
    }
    if(path.endsWith('/image-inputs')){
      const {payload,operation_id}=req.postDataJSON()
      if(payload.kind!=='evidence' || !payload.coverage || payload.layer_id!=='ink')errors.push('unexpected input')
      return send({input_id:'input_'+operation_id,expires_at:'2099-01-01T00:00:00Z'})
    }
    if(path.endsWith('/commands')){
      commands.push(req.postDataJSON().payload)
      return send({revision:String(5+commands.length),changed_units:['layer:ink:pixels'],
        annotated_units:[],removed_units:[],reset_required:false})
    }
    // Editor previews also stay inside this intercepted loopback origin.
    if(path.endsWith('/uploads')){
      preview={id:'local',state:'uploading',revision:'1',part_count:1,part_size:8*1024*1024}
      return send(preview)
    }
    if(path.endsWith('/uploads/local/part-authorizations'))
      return send({parts:[{part_number:1,method:'PUT',url:origin+'api/drop-preview',headers:{}}]})
    if(path.endsWith('/drop-preview'))return route.fulfill({status:200,headers:{etag:'local'}})
    if(path.endsWith('/uploads/local/complete'))preview={...preview,state:'ready',revision:'2',
      publication:{kind:'candidate',id:'local',revision:'1',content_revision_id:'local'}}
    if(path.includes('/uploads/local'))return send(preview)
    if(path.endsWith('/image-preview'))return send({current_rendered_revision:req.postDataJSON().payload.rendered_revision,
      preview_content_revision_id:'local'})
    if(process.env.BRUSH_DEBUG)console.error('unhandled',path)
    return send({items:[],next_cursor:null})
  })
  const opened=performance.now()
  await page.goto(origin+'fixture')
  await page.evaluate(async mode=>{
    localStorage.setItem('creative-image-perf-mode:v1',mode)
    const {React,createRoot}=await import('/mount.js')
    const {setAuthenticated}=await import('/src/auth/session.ts')
    setAuthenticated({access_token:'local',expires_in:3600,token_type:'Bearer'},{id:'local-brush'})
    await import('/src/creative-canvas/editor/workspace.css')
    const {default:Editor}=await import('/src/creative-image/ImageEditor.tsx')
    createRoot(document.querySelector('main')).render(React.createElement(Editor,{
      documentID:'doc',canvasID:'c',nodeID:'node',canvasNodes:[],onClose(){},
      documentNode:{metadata:{title:'本地试笔 · 临时文档，关闭即丢弃'},document_summary:{image:{preview_revision:'5'}}},
    }))
  },mode)
  await page.waitForFunction(n=>window.__imageEditorDebug?.getGpuMode()==='webgpu' &&
    window.__imageEditorDebug.getSessionSummary()?.layerCount===n,doc.image.layers.length)
  await page.evaluate(()=>window.__imageEditorDebug.setCamera({zoom:1,panX:0,panY:0}))
  const view=page.locator('.cc-image-viewport')
  if(display)return verifySaved(page,view,opened,errors)
  await page.locator('.cc-image-layer-row').filter({hasText:'手绘'}).locator('.cc-image-layer-text').click()
  await view.click()
  await page.keyboard.press('b')
  return {errors,commands,manifests,view,canvas,jobs}
}

async function verifySaved(page,view,opened,errors) {
  await page.waitForFunction(()=>{
    const t=window.__imageEditorDebug.getTelemetry()
    return t?.previewMode==='hd' && t.tilesUploadedCount>0 && t.inFlightTiles===0
  })
  await frame(page)
  const visible=performance.now()-opened
  const capture=await view.screenshot()
  const metrics=await page.evaluate(async encoded=>{
    const image=await createImageBitmap(new Blob([Uint8Array.from(atob(encoded),s=>s.charCodeAt(0))],{type:'image/png'}))
    const ctx=new OffscreenCanvas(image.width,image.height).getContext('2d')
    ctx.drawImage(image,0,0)
    const bytes=ctx.getImageData(0,0,image.width,image.height).data
    let colors=0
    for(let i=0;i<bytes.length;i+=4)if(bytes[i+2]-bytes[i]>40 || bytes[i]-bytes[i+1]>34)colors++
    const t=window.__imageEditorDebug.getTelemetry()
    return {colors,peak:t.peakPoolBytes,cap:t.poolLimitBytes,tiles:t.tilesUploadedCount}
  },capture.toString('base64'))
  assert.ok(metrics.colors>1000,JSON.stringify(metrics))
  assert.deepEqual(errors,[])
  return {...metrics,openToHD:+visible.toFixed(1)}
}

async function setTip(page, size, taper, pressure = true) {
  const panel=page.getByRole('dialog',{name:'笔尖设置'})
  await page.locator('.cc-image-optionsbar').getByRole('button',{name:'笔尖设置'}).click()
  await panel.getByRole('button',{name:'硬边圆'}).click()
  const value=async(name,n)=>{
    const input=panel.getByRole('spinbutton',{name,exact:true})
    await input.fill(String(n))
    await input.press('Enter')
  }
  await value('大小',size)
  if(pressure!==null)await panel.getByRole('checkbox',{name:'笔压控制大小'}).setChecked(pressure)
  if(!old){
    await panel.getByRole('checkbox',{name:'收锋'}).setChecked(!!taper)
    if(taper)await value('收笔长度',taper)
    await page.waitForFunction(()=>{
      const sample=document.querySelector('canvas.cc-brush-preview')
      const data=sample.getContext('2d').getImageData(0,0,sample.width,sample.height).data
      return data.some((v,i)=>i%4===3 && v>0)
    })
  }
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'detached'})
}

// Match a real pointer event to a frame that includes a brush update.
// GPU completion is observed asynchronously, never awaited by the input handler.
async function observe() {
  const {ImageCompositor}=await import('/src/creative-image/engine/compositor.ts')
  const telemetry=()=>window.__imageEditorDebug.getTelemetry()
  const events=window.framesForStroke=[]
  let start, dirty=false, down=false, tail=false
  const area=document.querySelector('.cc-image-viewport')
  for(const kind of ['pointerdown','pointermove','pointerup','pointercancel']){
    area.addEventListener(kind,e=>{
      if(!e.isPrimary || kind==='pointermove' && !(e.buttons&1))return
      if(kind==='pointerdown'){start=performance.now();down=true}
      else if(kind==='pointermove')start ??= performance.now()
      else {start=undefined;down=false}
    },true)
  }
  const update=ImageCompositor.prototype.updateBrushPreview
  ImageCompositor.prototype.updateBrushPreview=function(...args){
    const value=update.apply(this,args)
    dirty=true
    return value
  }
  const create=GPUDevice.prototype.createCommandEncoder,submit=GPUQueue.prototype.submit
  GPUDevice.prototype.createCommandEncoder=function(desc){
    if(desc?.label==='viewport-present')tail=true
    return create.call(this,desc)
  }
  GPUQueue.prototype.submit=function(buffers){
    const value=submit.call(this,buffers)
    if(tail && dirty && start!==undefined){
      const row={input:start,down,tier:telemetry()?.tier,submit:performance.now()-start}
      start=undefined;down=false;dirty=false;events.push(row)
      this.onSubmittedWorkDone().then(()=>{row.complete=performance.now()-row.input})
    }
    tail=false
    return value
  }
}

const idle=page=>page.waitForFunction(()=>window.__imageEditorDebug.getSessionSummary().pendingStrokes===0)
const trace=page=>page.evaluate(()=>window.__imageEditorDebug.getStrokeTrace())
const frame=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))

async function hand(page,fixture) {
  const {view,canvas,errors}=fixture
  await page.evaluate(observe)
  const box=await view.boundingBox()
  const x=Math.round(box.x+box.width/2), y=Math.round(box.y+box.height/2)
  const clip={x:x-256,y:y-149,width:512,height:298}
  const screen=async()=>digest(await page.screenshot({clip}))
  const session=await page.context().newCDPSession(page)
  const pen=(type,x,y,force)=>session.send('Input.dispatchMouseEvent',{type,x,y,button:'left',
    buttons:type==='mouseReleased'?0:1,clickCount:1,pointerType:'pen',force})
  const start=await screen()
  // Same pen path and pressures on main and the candidate. No active taper.
  for(const [i,size] of [64,18,2,64,18,2].entries()){
    await setTip(page,size,0)
    const lineY=y-115+i*43
    await pen('mousePressed',x-222,lineY,.4)
    await page.waitForFunction(n=>window.framesForStroke.filter(e=>e.down).length>=n,i+1)
    await frame(page)
    for(let j=1;j<=22;j++)await pen('mouseMoved',x-222+20*j,lineY+13*Math.sin(j*.34),
      .08+.92*Math.sin(j*Math.PI/23))
    await pen('mouseReleased',x+218,lineY+13*Math.sin(22*.34),0)
    await idle(page)
  }
  await frame(page)
  const recorded=await trace(page)
  const timings=await page.evaluate(()=>window.framesForStroke)
  const changed=await screen()
  assert.notEqual(changed,start,'visible ink')
  const durations=[]
  for(const entry of recorded.filter(e=>e.phase==='down')){
    const at=phase=>recorded.find(e=>e.sequence===entry.sequence && e.phase===phase)?.at
    assert.ok(at('accepted')>=at('up'),JSON.stringify(recorded))
    durations.push(at('accepted')-at('up'))
  }
  assert.equal(durations.length,6)
  const first=timings.filter(e=>e.down),moves=timings.filter(e=>!e.down)
  assert.equal(first.length,6)
  assert.ok(moves.length>60,'insufficient presentations '+moves.length)
  const summary={first:stats(first.map(e=>e.complete)),move:stats(moves.map(e=>e.complete)),
    submit:stats(moves.map(e=>e.submit)),up:stats(durations)}
  if(!old){
    await setTip(page,40,80)
    await page.mouse.move(x-192,y)
    await page.mouse.down()
    await page.mouse.move(x+192,y,{steps:8})
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await idle(page)
    await page.mouse.move(x,y+200)
    await frame(page)
    assert.equal((await trace(page)).filter(e=>e.phase==='accepted').length,6)
    // Lost capture, followed by a release outside the viewport.
    await page.mouse.move(x-168,y+76)
    await page.mouse.down()
    await page.mouse.move(x+112,y+76,{steps:4})
    await view.evaluate(el=>el.releasePointerCapture(1))
    await page.mouse.move(x+160,y+76)
    await page.mouse.up()
    await idle(page)
    const history=await trace(page)
    assert.ok(history.some(e=>e.phase==='lost-capture'),JSON.stringify(history))
    assert.equal(history.filter(e=>e.phase==='accepted').length,7)
  }
  const result=await page.evaluate(async canvas=>{
    const api=window.__imageEditorDebug
    const {bytes}=await api.runExport({format:'png',quality:1,outputWidth:canvas.width,outputHeight:canvas.height})
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
    const ctx=new OffscreenCanvas(512,320).getContext('2d')
    ctx.drawImage(bitmap,256-bitmap.width/2,160-bitmap.height/2)
    bitmap.close()
    const pixels=ctx.getImageData(0,0,512,320).data
    const rows=Array.from({length:6},(_,row)=>{
      let ink=0
      for(let v=row*43+30;v<row*43+60;v++)
        for(let u=0;u<512;u++) if(pixels[(v*512+u)*4+3])ink++
      return ink
    })
    const t=api.getTelemetry()
    return {tier:t.tier,peak:t.peakPoolBytes,cap:t.poolLimitBytes,rows,bytes:bytes.length}
  },canvas)
  assert.ok(result.rows.every(n=>n>0),'export lost a stroke')
  assert.deepEqual(errors,[])
  return {...summary,...result}
}

// Start with an untouched pressure preference. Confirm the actual PNG,
// then explicitly disable pressure and repeat on another line.
async function controls(page,{view,canvas,errors,jobs}) {
  const hint=page.getByText(/精细绘画任务正在等待兼容页面/)
  assert.equal(await hint.count(),0)
  jobs.push({id:'pending',kind:'paint_image',run_id:'run',state:'queued',revision:'5',brush_features:['fine-v1']})
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await hint.waitFor()
  jobs[0].state='running'
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await hint.waitFor({state:'hidden'})
  jobs.length=0
  const session=await page.context().newCDPSession(page)
  const box=await view.boundingBox()
  const x=Math.round(box.x+box.width/2), y=Math.round(box.y+box.height/2)
  const stroke=async (offset,interrupt)=>{
    if(interrupt==='capture')await view.evaluate(el=>{
      el.addEventListener('pointerdown',e=>{window.capturedPen=e.pointerId},{once:true})
      el.addEventListener('lostpointercapture',()=>{window.lostPen=true},{once:true})
    })
    const send=(type,dx,force)=>session.send('Input.dispatchMouseEvent',{type,x:x+dx,y:y+offset,button:'left',
      buttons:type==='mouseReleased'?0:1,clickCount:1,pointerType:'pen',force})
    await send('mousePressed',-200,.1)
    await send('mouseMoved',0,1)
    if(interrupt==='capture')await view.evaluate(el=>{
      if(!el.hasPointerCapture(window.capturedPen))throw Error('pen did not start captured')
      el.releasePointerCapture(window.capturedPen)
    })
    if(interrupt==='cancel')await page.keyboard.press('Escape')
    await send('mouseMoved',200,.1)
    await send('mouseReleased',200,0)
    await idle(page)
    await frame(page)
  }
  await setTip(page,40,0,null)
  await stroke(-60)
  const panel=page.getByRole('dialog',{name:'笔尖设置'})
  const toggle=panel.getByRole('checkbox',{name:'笔压控制大小'})
  const spacing=panel.getByRole('spinbutton',{name:'间距',exact:true})
  await page.locator('.cc-image-optionsbar').getByRole('button',{name:'笔尖设置'}).click()
  assert.equal(await toggle.isChecked(),true)
  assert.equal(await spacing.isDisabled(),true)
  await toggle.uncheck()
  assert.equal(await spacing.isDisabled(),false)
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'detached'})
  await stroke(60)
  await page.locator('.cc-image-optionsbar').getByRole('button',{name:'笔尖设置'}).click()
  const shape=panel.getByRole('spinbutton',{name:'扁平度',exact:true})
  const angle=panel.getByRole('spinbutton',{name:'角度',exact:true})
  await shape.fill('25')
  await shape.press('Enter')
  await angle.fill('0')
  await angle.press('Enter')
  await panel.getByRole('checkbox',{name:'随笔转向'}).check()
  const capturePanel=process.argv.indexOf('--panel-shot')
  if(capturePanel>=0) {
    await frame(page)
    await panel.screenshot({path:process.argv[capturePanel+1]})
  }
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'detached'})
  await page.mouse.move(x,y)
  const ring=page.locator('.cc-brush-ring')
  await ring.waitFor()
  const ratio=await ring.evaluate(el=>parseFloat(el.style.height)/parseFloat(el.style.width))
  assert.equal(ratio,.25)
  await stroke(0,'capture')
  assert.ok(await page.evaluate(()=>window.lostPen))
  await stroke(-104,'cancel')
  await page.locator('.cc-image-optionsbar').getByRole('button',{name:'笔尖设置'}).click()
  await panel.getByRole('button',{name:'恢复圆笔'}).click()
  assert.equal(await shape.inputValue(),'100')
  await page.keyboard.press('Escape')
  const widths=await page.evaluate(async canvas=>{
    const {bytes}=await window.__imageEditorDebug.runExport({format:'png',quality:1,
      outputWidth:canvas.width,outputHeight:canvas.height})
    const b=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
    const ctx=new OffscreenCanvas(512,256).getContext('2d')
    ctx.drawImage(b,256-b.width/2,128-b.height/2)
    b.close()
    return [-60,60,0,-104].map(h=>[-160,0,160].map(dx=>{
      const col=ctx.getImageData(256+dx,128+h-22,1,44).data
      let width=0
      for(let i=3;i<col.length;i+=4)width+=col[i]/255
      return +width.toFixed(2)
    }))
  },canvas)
  const [natural,off,flat,cancelled]=widths
  assert.deepEqual(cancelled,[0,0,0])
  assert.ok(flat.every(n=>Math.abs(n-10)<1),JSON.stringify(widths))
  assert.ok(natural[0]<15 && natural[1]>37 && natural[2]<15,JSON.stringify(widths))
  assert.ok(off.every(n=>Math.abs(n-40)<1),JSON.stringify(widths))
  assert.deepEqual(errors,[])
  return {natural,off,flat,cancelled}
}

async function editorClaim(page) {
  const request=page.waitForRequest(r=>new URL(r.url()).pathname.endsWith('/image-jobs/claim'))
  await page.evaluate(async()=>{
    const {pageImages}=await import('/src/creative-image/host/pageJobs.ts')
    await pageImages('local-brush',{}).claim('doc')
  })
  const claim=(await request).postDataJSON()
  assert.ok(claim.editor_session_id)
  return claim
}

async function canAdopt(page,editorID) {
  return page.evaluate(async id=>{
    const {executeJob}=await import('/src/creative-image/host/execute.ts')
    try {
      const result=await executeJob('local-brush','c',{kind:'edit_image_doc',document_id:'doc',
        input:{trial_ready:'trial_reload',trial_editor:id,targets:['ink']}},new AbortController().signal,()=>false)
      return result.trial_ready==='trial_reload'
    } catch (err) {
      if (!String(err).includes('无法确认原页面')) throw err
      return false
    }
  },editorID)
}

async function trial(page,{view,canvas,errors,commands,manifests}) {
  await setTip(page,36,0,false)
  const box=await view.boundingBox()
  const x=Math.round(box.x+box.width/2), y=Math.round(box.y+box.height/2)
  const button=name=>page.getByRole('button',{name,exact:true})
  const draw=async dy=>{
    await page.mouse.move(x-150,y+dy)
    await page.mouse.down()
    await page.mouse.move(x+150,y+dy,{steps:5})
    await page.mouse.up()
    await idle(page)
  }
  const shot=async()=>{
    await page.mouse.move(0,0)
    await frame(page)
    return digest(await page.screenshot({clip:{x:x-170,y:y-90,width:340,height:180}}))
  }
  const alpha=()=>page.evaluate(async canvas=>{
    const {bytes}=await window.__imageEditorDebug.runExport({format:'png',quality:1,
      outputWidth:canvas.width,outputHeight:canvas.height})
    const b=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
    const ctx=new OffscreenCanvas(1,140).getContext('2d')
    ctx.drawImage(b,-b.width/2,70-b.height/2)
    b.close()
    return [-45,45].map(dy=>ctx.getImageData(0,70+dy,1,1).data[3])
  },canvas)
  const base=await shot()
  // Ready handoff uses the live tab, never a render or an upload.
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.evaluate(async()=>{
    const {executeJob}=await import('/src/creative-image/host/execute.ts')
    const run=targets=>executeJob('local-brush','c',{kind:'edit_image_doc',document_id:'doc',
      input:{trial_ready:'trial_local',targets}},new AbortController().signal,()=>true)
    window.gate=run(['ink']).then(result=>{window.reached=result.trial_ready})
    await run(['other'])
  })
  assert.equal(await page.evaluate(()=>!!window.reached),false)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForFunction(()=>window.reached==='trial_local')
  await button('试画').click()
  await draw(-45)
  const first=await shot()
  assert.notEqual(first,base)
  await draw(45)
  const both=await shot()
  const capture=process.argv.indexOf('--trial-shot')
  if(capture>=0) await page.screenshot({path:process.argv[capture+1]})
  assert.notEqual(both,first)
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x+24,y)
  await page.keyboard.down('Escape')
  await frame(page)
  await page.keyboard.down('Escape') // generated repeat while holding the same key
  await page.keyboard.up('Escape')
  await page.mouse.up()
  await idle(page)
  assert.ok(await button('采用试画').isVisible())
  assert.equal(await shot(),both)
  await button('撤销试画').click()
  assert.equal(await shot(),first)
  await button('重做试画').click()
  assert.equal(await shot(),both)
  await button('原稿').click()
  assert.equal(await shot(),base)
  await button('试画效果').click()
  await button('浅底').click()
  const light=await shot()
  await button('深底').click()
  assert.notEqual(await shot(),light)
  assert.deepEqual(await alpha(),[0,0])
  await button('放弃试画').click()
  assert.equal(await shot(),base)
  assert.equal(commands.length+manifests.length,0)
  await button('试画').click()
  await draw(-45)
  await draw(45)
  const last=await shot()
  await button('采用试画').click()
  await button('试画').waitFor()
  assert.equal(await shot(),last)
  assert.deepEqual(await alpha(),[255,255])
  await button('撤销本人操作').click()
  await frame(page)
  assert.deepEqual(await alpha(),[0,0])
  await trialChoices(page)
  assert.deepEqual(errors,[])
  return {trial:'matched',discard:'no writes',adopt:'single undo',choice:'second',pending:'waited for target'}
}

async function trialChoices(page) {
  await page.route('**/creative/media-access-tickets',route=>{
    const id=route.request().postDataJSON().content_revision_id
    return route.fulfill({json:{url:new URL('sample/'+id,page.url()).href,expires_at:'2099-01-01T00:00:00Z'}})
  })
  await page.route('**/sample/*',route=>route.fulfill({contentType:'image/svg+xml',
    body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 160"><rect width="220" height="160" fill="'+
      (route.request().url().endsWith('v1')?'#185346':'#203768')+'"/></svg>'}))
  const other=await page.evaluate(async()=>{
    const {React,createRoot}=await import('/mount.js')
    const {RunTurn}=await import('/src/creative-canvas/editor/AgentBlocks.tsx')
    const {useAgentRuns,AgentTurnContext}=await import('/src/creative-canvas/editor/agentRuns.ts')
    await import('/src/creative-canvas/editor/agent.css')
    const root=document.createElement('div')
    root.className='cc-agent-panel'
    root.style.cssText='display:block;position:fixed;right:0;top:0;width:320px;z-index:9999;height:100%;background:#222;color:#ddd;overflow:auto'
    document.body.append(root)
    const blocks=[]
    const trial=revision=>{
      const id='trial_'+crypto.randomUUID()
      for(const inspect of [false,true]){
        const key=inspect?'inspect_image':'paint_image'
        const result={trial_id:id,document_id:'doc',...(inspect?{rendered_revision:'5',backdrop:'composite',content_revision_id:revision}:{base_revision:'5'})}
        blocks.push({id:'block'+blocks.length,ordinal:String(blocks.length+1),revision:'1',state:'succeeded',type:'tool',run_id:'r',
          payload_version:1,payload:{title:inspect?'回看试画':'试画',trial_action:inspect?'inspect':'draw',document_id:'doc',tool_key:key,
            task:{state:'succeeded',tool_key:key,run_id:'r',handle:'cctask_'+blocks.length,revision:'1',mode:'foreground',result}}})
      }
      return id
    }
    trial('v1')
    const second=trial('v2')
    useAgentRuns.setState({runs:{r:{run:{id:'r',state:'waiting_input'},blocks,seq:'4',runSeq:'4'}}})
    createRoot(root).render(React.createElement(AgentTurnContext.Provider,{value:{chooseTrial:(_,n,id)=>{window.picked=[n,id]}}},
      React.createElement(RunTurn,{runID:'r'})))
    return second
  })
  const buttons=page.getByRole('button',{name:'填入选择'})
  await buttons.nth(1).waitFor()
  const zoom=page.getByRole('button',{name:'查看试画 2'})
  const capture=process.argv.indexOf('--choices-shot')
  if(capture>=0) {
    await page.locator('.cc-trial-options img').last().evaluate(el=>el.decode())
    await page.locator('.cc-trial-options').screenshot({path:process.argv[capture+1]})
  }
  await zoom.click()
  await page.getByRole('dialog',{name:'试画 2'}).waitFor()
  await page.keyboard.press('Escape')
  const contrast=await buttons.nth(1).evaluate(el=>{
    const css=getComputedStyle(el)
    const luminance=s=>s.match(/\d+/g).slice(0,3).map(Number).reduce((v,n,i)=>{
      const c=n/255
      return v+[.2126,.7152,.0722][i]*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
    },.05)
    const ratio=luminance(css.color)/luminance(css.backgroundColor)
    return Math.max(ratio,1/ratio)
  })
  assert.ok(contrast>=4.5,'choice contrast '+contrast)
  await buttons.nth(1).click()
  assert.deepEqual(await page.evaluate(()=>window.picked),[2,other])
  assert.ok(await page.locator('.cc-trial-options').evaluate(el=>el.scrollWidth<=el.clientWidth))
}

async function tryPen(page) {
  await setTip(page,40,80)
  await page.exposeFunction('reportPen',data=>console.log('数位笔',data))
  await page.evaluate(()=>{
    let active
    for(const kind of ['pointerdown','pointermove','pointerup','pointercancel']){
      window.addEventListener(kind,e=>{
        if(e.pointerType!=='pen' || !e.isTrusted || !e.isPrimary)return
        if(kind==='pointerdown' && e.target.closest('.cc-image-viewport'))
          active={samples:0,min:1,max:0}
        if(!active)return
        if(kind==='pointerup' || kind==='pointercancel'){
          window.reportPen({...active,release:e.pressure,kind})
          active=null
        }else if(e.buttons&1){
          const coalesced=e.getCoalescedEvents?.()
          for(const p of coalesced?.length?coalesced:[e]){
            active.samples++
            active.min=Math.min(active.min,p.pressure)
            active.max=Math.max(active.max,p.pressure)
          }
        }
      },true)
    }
  })
  console.log('仅本机空白试画，关闭即丢弃。默认已开大小压感、80 px 收锋，可在笔尖设置里关闭。')
  console.log('试轻入重按轻出、快甩、重按直抬、点按和连续画擦。控制台只显示笔压范围和样本数。')
  await page.waitForEvent('close',{timeout:0})
}

// Use the normal host executor. Only the test store and immutable source
// document are supplied here. Optional --adopt receives the server-frozen
// operations on stdin and returns the actual tiles to the Go fixture.
async function renderMixed({input, revision='5', kind='edit_image_doc', capture, pause}) {
  const {executeJob}=await import('/src/creative-image/host/execute.ts')
  const {currentAccount}=await import('/src/creative-canvas/editor/api.ts')
  const {BrushStroke}=await import('/src/creative-image/engine/brush.ts')
  const {ImageCompositor}=await import('/src/creative-image/engine/compositor.ts')
  const {readBlock}=await import('/src/creative-image/state/localPixels.ts')
  const tiles=new Map()
  const read=BrushStroke.prototype.read, adopt=ImageCompositor.prototype.adoptImportedTile
  const started=performance.now()
  const report={reads:0,firstRead:0,peakStroke:0,paused:0}
  const control=new AbortController()
  const debug=window.__imageEditorDebug
  const drawing=()=>{
    const active=debug.getSessionSummary().pendingStrokes>0
    if(active)report.paused++
    return active
  }
  const job={id:'job',canvas_id:'c',document_id:'doc',kind,input,revision}
  BrushStroke.prototype.read=async function(...args) {
    report.reads++
    const promise=read.apply(this,args)
    report.peakStroke=Math.max(report.peakStroke,this.bytes)
    const result=await promise
    if(!report.firstRead)report.firstRead=performance.now()-started
    if(pause && report.reads===1){
      window.firstTile=true
      await new Promise(done=>{window.releaseBrushTest=done})
    }
    return result
  }
  ImageCompositor.prototype.adoptImportedTile=function(id,tile){
    if(capture && !this.disposed)tiles.set(tile.block.hash,tile)
    return adopt.call(this,id,tile)
  }
  window.cancelBrushTest=()=>control.abort()
  try {
    const reply=await executeJob(currentAccount(),'c',job,control.signal,drawing)
    report.host=performance.now()-started
    report.heap=performance.memory?.usedJSHeapSize
    const blocks={}
    for(const [key,tile] of tiles){
      const file=new FileReader()
      const blob=new Blob([await readBlock(tile.block)])
      const data=await new Promise((resolve,reject)=>{
        file.onerror=()=>reject(file.error)
        file.onload=()=>resolve(file.result.split(',')[1])
        file.readAsDataURL(blob)
      })
      blocks[key]={width:tile.width,height:tile.height,data}
    }
    return {report,reply,blocks}
  } catch(err) {
    if(!control.signal.aborted)throw err
    return {cancelled:true,report}
  } finally {
    BrushStroke.prototype.read=read
    ImageCompositor.prototype.adoptImportedTile=adopt
  }
}

function mixedInput(overLimit=false){
  const operations=[]
  for(const [face,count] of [['image',32],['mask',8]]){
    for(let n=0;n<count;n++){
      const erase=n%6===3, short=overLimit ? n%5===4 : n%4===2
      const samples=Array.from({length:17},(_,i)=>({
        x:64+i*(short?54:504)+(short?n*123:0),
        y:3810+45*Math.sin((i+n)*.65)+n*2,pressure:.25+.75*Math.sin(Math.PI*i/16),
      }))
      operations.push({op:erase?'erase':'brush',face,id:'other',samples,
        ...(erase?{}:{color:face==='mask'?'#000000':n%2?'#dd99bb':'#228bad'}),
        settings:{size:erase?14:[70,2,6,18][n%4],opacity:80,flow:80,hardness:92,pressureSize:true},
        dynamics:{end_px:42}})
    }
  }
  return {operations,brush_features:['fine-v1'],history:[],stroke_groups:[{first:0,last:31},{first:32,last:39}]}
}

// The old editor cannot submit an ordered same-face group. Compare the
// common brush workload below that boundary, including the original kernel.
// Both versions use the same samples, with no opt-in taper or smoothing.
async function kernel({operations,version,batch}){
  const {BrushEngine}=await import('/src/creative-image/engine/brush.ts')
  const {defaultBrush}=await import('/src/creative-image/state/brush.ts')
  const adapter=await navigator.gpu.requestAdapter()
  const device=await adapter.requestDevice()
  const errors=[]
  device.addEventListener('uncapturederror',e=>errors.push(e.error.message))
  const engine=new BrushEngine(device)
  const cells=[]
  for(const mask of [false,true]){
    for(let x=0;x<8192;x+=512){
      const steps=[]
      for(const op of operations){
        if((op.face==='mask')!==mask)continue
        const tool=op.op==='erase'?'eraser':'brush'
        const settings={...defaultBrush(tool),...op.settings,preset:{id:'round-hard',version}}
        const margin=settings.size/2+1
        if(op.samples[0].x-margin>=x+512 || op.samples.at(-1).x+margin<x)continue
        steps.push({options:{tool,mask,settings,color:op.color??'#000000',lockAlpha:false},points:op.samples})
      }
      const pixels=new Uint8Array(512*512*(mask?1:4)).fill(mask?255:0)
      cells.push({tile:{width:512,height:512,x,y:3584,pixels},steps})
    }
  }
  const times=[]
  let signature
  try{
    for(let i=0;i<4;i++){
      const outputs=[]
      const start=performance.now()
      for(const {tile,steps} of cells){
        let pixels=tile.pixels
        if(batch)pixels=await engine.batch(tile,steps,async()=>{})
        else for(const step of steps){
          const stroke=engine.start(step.options)
          try{
            stroke.addTile('cell',{...tile,pixels})
            stroke.draw(step.points,true)
            pixels=await stroke.read('cell')
          }finally{stroke.dispose()}
        }
        outputs.push(pixels)
      }
      times.push(performance.now()-start)
      const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
      const grid=[]
      for(const [n,pixels] of outputs.entries()){
        if(!pixels.some(v=>v!==cells[n].tile.pixels[0]))throw Error('unchanged cell '+n)
        grid.push(...await hash(pixels))
      }
      const current=(await hash(new Uint8Array(grid))).map(n=>n.toString(16).padStart(2,'0')).join('')
      if(i && signature!==current)throw Error('inconsistent grid')
      signature=current
    }
    if(errors.length)throw Error(errors.join(', '))
    return {version,batch,times,signature,reads:batch?cells.length:cells.reduce((n,c)=>n+c.steps.length,0)}
  }finally{device.destroy()}
}

async function compareKernels(page){
  const origin=server.resolvedUrls.local[0]
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(!url.startsWith(origin))return route.abort()
    if(url===origin+'kernel')return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    return route.continue()
  })
  await page.goto(origin+'kernel')
  const {operations}=mixedInput()
  for(const version of old?[1]:[1,2]){
    let reference
    for(const batch of old?[false]:[false,true]){
      const {times,...result}=await page.evaluate(kernel,{operations,version,batch})
      if(batch) assert.equal(result.signature,reference,'batch changed the decoded image or mask')
      reference=result.signature
      console.log(JSON.stringify({old,...result,elapsed:stats(times)}))
    }
  }
}

async function mixed(page,fixture,source) {
  const {view,errors,manifests}=fixture
  const results=[]
  const input=source?.input ?? mixedInput()
  // A real queued program and a direct edit must rasterize the same
  // pressure ramp, with no dependence on local editor preferences.
  if(source?.kind){
    const {blocks,reply}=await page.evaluate(renderMixed,{input,revision:source.revision,kind:source.kind,capture:true})
    assert.deepEqual(errors,[])
    assert.equal(manifests.length,1)
    const {bounds,put,pixel_format}=manifests[0]
    assert.equal(pixel_format,'rgba8')
    assert.equal(put.length,1)
    const tile=blocks[put[0].tile_id]
    const bytes=Buffer.from(tile.data,'base64')
    const alpha=(x,y)=>{
      const dx=x-bounds.x, dy=y-bounds.y
      if(dx<0||dy<0||dx>=tile.width||dy>=tile.height)return 0
      return bytes[(dy*tile.width+dx)*4+3]
    }
    const widths=[32,256,449,481].map(x=>{
      let sum=0
      for(let y=bounds.y;y<bounds.y+tile.height;y++)sum+=alpha(x,y)
      return +(sum/255).toFixed(2)
    })
    const expected=input.brush_features.includes('studio-v1')?10:40
    assert.ok(Math.abs(widths[0]-expected)<1 && Math.abs(widths[1]-expected/2)<1 &&
      widths[2]<expected/10 && !widths[3],JSON.stringify(widths))
    assert.equal(alpha(256,128),255)
    return {widths,hash:digest(bytes),blocks,reply,manifests}
  }
  // 33 full spans plus seven short details exceed the frozen length cap.
  // Even this late rejection must publish no manifests.
  if(!source){
    await assert.rejects(page.evaluate(renderMixed,{input:mixedInput(true)}),/262144/)
    assert.equal(manifests.length,0)
  }
  for(let i=0;i<(source?1:4);i++){
    manifests.length=0
    const result=await page.evaluate(renderMixed,{input,revision:source?.revision,capture:!!source,pause:false})
    assert.equal(result.reply.operations.length,2)
    assert.deepEqual(result.reply.operations.map(o=>o.op),['set_layer_pixels','set_mask_pixels'])
    assert.deepEqual(manifests.map(m=>m.pixel_format),['rgba8','r8'])
    if(source)return {...result,manifests}
    const hash=digest(JSON.stringify(manifests.map(m=>[m.pixel_format,m.bounds,
      m.put.map(t=>[t.tx,t.ty,t.tile_id]).sort()])))
    results.push({...result.report,hash})
  }
  assert.equal(new Set(results.map(r=>r.hash)).size,1)
  await setTip(page,18,44)
  const box=await view.boundingBox()
  const x=box.x+box.width/2,y=box.y+box.height/2
  const manualBefore=fixture.commands.length
  for(const cancel of [false,true]){
    await page.evaluate(()=>{window.firstTile=false})
    const pending=page.evaluate(renderMixed,{input,pause:true,capture:false})
    await page.waitForFunction(()=>window.firstTile)
    await page.mouse.move(x,y)
    await page.mouse.wheel(42,25)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0,-65)
    await page.keyboard.up('Control')
    await frame(page)
    await page.mouse.move(x-240,y)
    await page.mouse.down()
    await page.mouse.move(x-100,y,{steps:4})
    await page.evaluate(stop=>{
      if(stop)window.cancelBrushTest()
      window.releaseBrushTest()
    },cancel)
    await page.mouse.move(x+200,y,{steps:12})
    await page.mouse.up()
    await idle(page)
    const done=await pending
    if(cancel)assert.equal(done.cancelled,true)
    else assert.ok(done.report.paused>0,'did not yield to hand')
  }
  // Local history is per gesture. The outbox can merge consecutive writes
  // to the same face into one acknowledgement during the save debounce.
  await page.waitForFunction(()=>window.__imageEditorDebug.getSessionSummary().statusKind==='idle' &&
    window.__imageEditorDebug.getStrokeTrace().some(e=>e.phase==='ack'),
    null,{timeout:6000}).catch(async error=>{
    console.error(await trace(page),await page.evaluate(()=>window.__imageEditorDebug.getSessionSummary()),fixture.commands,errors)
    throw error
  })
  const events=await trace(page)
  assert.equal(events.filter(e=>e.phase==='accepted').length,2)
  assert.equal(fixture.commands.length-manualBefore,events.filter(e=>e.phase==='ack').length)
  assert.ok(fixture.commands.length>=1 && fixture.commands.length<=2)
  for(const cmd of fixture.commands)assert.equal(cmd.operations[0].id,'ink')
  assert.deepEqual(errors,[])
  const info=await page.evaluate(()=>window.__imageEditorDebug.getTelemetry())
  return {tier:info.tier,peak:info.peakPoolBytes,cap:info.poolLimitBytes,hash:results[0].hash,
    firstRead:stats(results.map(r=>r.firstRead)),host:stats(results.map(r=>r.host)),
    strokeBytes:Math.max(...results.map(r=>r.peakStroke)),heap:Math.max(...results.map(r=>r.heap)),
    reads:results.map(r=>r.reads),manual:2,ack:fixture.commands.length}
}

// Interrupt inside ONE stroke, preserving the existing dispatch boundaries.
// Compare with the exact same stroke without yielding, including colour and AA.
async function longStroke() {
  const {BrushEngine}=await import('/src/creative-image/engine/brush.ts')
  const {defaultBrush}=await import('/src/creative-image/state/brush.ts')
  const {preparePasses}=await import('/src/creative-scene/sandbox/paintBudget.ts')
  const device=await (await navigator.gpu.requestAdapter()).requestDevice()
  const engine=new BrushEngine(device)
  try {
    const tile={width:512,height:128,x:0,y:0,pixels:new Uint8Array(512*128*4)}
    for(const version of [1,2]){
      const options={tool:'brush',color:'#fe00cc',mask:false,lockAlpha:false,settings:{...defaultBrush('brush'),
        size:9,flow:62,pressureSize:true,preset:{id:'round-hard',version},
        ...(version===2 && {dynamics:{end_px:120,colors:[[0,0x004488],[1,0xffcc11]]}})}}
      const points=Array.from({length:4609},(_,i)=>({x:3+i/10,y:60+Math.sin(i/500)*32,pressure:.4+i/8000}))
      const passes=version===2?preparePasses(points,options.settings).map(p=>p.segments):undefined
      const steps=[{points,options,passes}]
      const baseline=engine.start(options)
      let target
      try {
        baseline.addTile('cell',tile)
        if(passes)baseline.drawPrepared(passes)
        else baseline.draw(points,true)
        target=await baseline.read('cell')
      } finally {baseline.dispose()}
      let calls=0
      const actual=await engine.batch(tile,steps,async()=>{calls++})
      if(calls<2 || !actual.some(Boolean) || actual.some((v,i)=>v!==target[i]))throw Error('stroke changed at a yield')
      let cancelled=false
      calls=0
      try {
        await engine.batch(tile,steps,async()=>{if(++calls===2)throw Error('cancel')})
      } catch(e) {cancelled=e.message==='cancel'}
      if(!cancelled || tile.pixels.some(Boolean))throw Error('partial stroke leaked')
    }
  } finally {device.destroy()}
}

// Byte comparison against the unsplit renderer using the same prepared
// segments. Deliberately revisit a tile and vary the stamp phase, colour,
// turn angle and taper across block boundaries and dispatch slices.
async function checkDensePixels() {
  const {BrushEngine}=await import('/src/creative-image/engine/brush.ts')
  const {defaultBrush}=await import('/src/creative-image/state/brush.ts')
  const {preparePasses,passesAt,schedulePaint}=await import('/src/creative-scene/sandbox/paintBudget.ts')
  const device=await (await navigator.gpu.requestAdapter()).requestDevice()
  const engine=new BrushEngine(device)
  const stats={cells:0,cut:0,removed:0,checks:0,bytes:0}
  try {
    for(const mask of [false,true]) for(const contour of [false,true]) {
      for(const [x,y] of [[-11,1],[501,1],[-11,513],[501,513]]) {
        const width=512,height=512
        const pixels=Uint8Array.from({length:width*height*(mask?1:4)},(_,i)=>(i*11+37)%256)
        const tile={x,y,width,height,pixels,coverage:Uint8Array.from({length:width*height},(_,i)=>(i*17)%256)}
        const full=[],scheduled=[]
        for(const [idx,aspect] of [1,.34,1,.15].entries()){
          const points=Array.from({length:97},(_,j)=>({
            x:15+900*Math.abs(Math.sin(j*Math.PI/96)),y:20+1020*j/96+35*Math.sin(j/6+.3*idx),
            pressure:.65+.35*Math.cos(j/9),
          }))
          const settings={...defaultBrush('brush'),preset:{id:'round-hard',version:2},contour,
            size:28,aspect,follow:true,pressureSize:true,pressureOpacity:true,hardness:78,opacity:75,flow:48,
            dynamics:{start_px:37,end_px:100,...(contour && {interpolation:'smooth',hardness:[[0,.3],[1,1]],
              angle_deg:[[0,90],[1,180]],aspect:[[0,aspect],[1,.8]]}),
              ...(!mask && idx===1 && {colors:[[0,0xff4455],[.668,0x994466],[1,0x111166]]})}}
          const options={tool:idx===2?'eraser':'brush',color:mask?'#999999':'#8833dd',mask,lockAlpha:false,settings}
          const windows=preparePasses(points,settings)
          const ref=passesAt(windows,tile),{passes,visits}=schedulePaint(windows,tile)
          stats.removed+=ref.flat().length-passes.flat().length
          stats.cut+=passes.length-visits
          if(ref.length)full.push({options,points,passes:ref})
          if(visits)scheduled.push({options,points,passes})
        }
        // Fewer than 128 points but tens of thousands of dabs. Reuse the
        // original cursor even if the slice ends at the edge of a tile.
        const legacy={options:{tool:'brush',color:'#778899',mask,lockAlpha:false,settings:{
          ...defaultBrush('brush'),preset:{id:'round-hard',version:1},pressureSize:false,pressureOpacity:true,
          size:2,spacing:25,opacity:67,flow:42}},
          points:Array.from({length:24},(_,j)=>({x:j%2?990:10,y:13+40*j,pressure:.2+.03*j}))}
        full.push(legacy)
        scheduled.push(legacy)
        const reference=engine.start(full[0].options)
        let expected
        try {
          reference.addTile('cell',tile)
          for(const [i,step] of full.entries()){
            if(i)reference.next(step.options)
            if(step.passes)reference.drawPrepared(step.passes)
            else reference.draw(step.points,true)
          }
          expected=await reference.read('cell')
        } finally {reference.dispose()}
        const actual=await engine.batch(tile,scheduled,async()=>{stats.checks++})
        const diff=actual.findIndex((n,i)=>n!==expected[i])
        if(diff>=0)throw Error('pixel difference '+JSON.stringify({mask,contour,x,y,diff,a:actual[diff],b:expected[diff]}))
        if(!actual.some((n,i)=>n!==pixels[i]))throw Error('empty cell')
        stats.cells++
        stats.bytes+=actual.length
      }
    }
    if(!stats.cut || !stats.removed || stats.checks<=stats.cells)throw Error('missing scheduler path '+JSON.stringify(stats))
    return stats
  } finally {device.destroy()}
}

// One synthetic dense program. The old per-window work score would
// reject this before reaching the bad point, even on a fast device.
async function densePainting(page) {
  const {manifests,errors}=await editor(page,4096,'low')
  console.log(JSON.stringify(await page.evaluate(checkDensePixels)))
  let renewals=0
  const bodies=[]
  await page.route('**/image-jobs/dense/*',route=>{
    if (route.request().url().endsWith('/lease')) {
      renewals++
      return route.fulfill({status:409,json:{error:{code:'lease_lost',message:'已停止'}}})
    }
    bodies.push(route.request().postDataJSON())
    return route.fulfill({json:{id:'dense',state:bodies.at(-1).error?'failed':'succeeded'}})
  })
  const run=async mode=>page.evaluate(async mode=>{
    const {currentAccount}=await import('/src/creative-canvas/editor/api.ts')
    const {pageImages}=await import('/src/creative-image/host/pageJobs.ts')
    const {backgroundTicker}=await import('/src/creative-scene/host/ticker.ts')
    const {watchPainting,requestPaintCheck}=await import('/src/creative-image/host/paintProgress.ts')
    const account=currentAccount(), step='paint-'+mode
    const input={version:3,seed:7,rng_version:1,params_schema:{},params:{},brush_features:['fine-v1','studio-v1','contour-v1'],
      brushes:['soft','hard'].map(id=>({id,version:2,hardness:id==='soft'?0:100,spacing:25})),
      code:`export default ({random})=>{
        const ops=Array.from({length:1503},(_,i)=>{
          const x=80+(i%8)*330, y=80+(i%5)*310+random()*45
          const points=Array.from({length:28},(_,j)=>[x+16*j,y+14*j+18*Math.sin(j*.25),.6+random()*.4])
          if (i===1398 && ${mode==='invalid'}) points[0][0]=0/0
          return {op:'stroke',brush:'hard',color:0x339999,opacity:.8,flow:.67,follow:true,
            aspect:.6,width_px:i%7?1.3:18,points,dynamics:{pressure_size:true,start_px:5,end_px:145,
            colors:[[0,0xba3300],[.55,0x2266ff],[1,0xffbbff]]}}
        })
        return {layers:[{key:'dense',name:'dense',ops,
          mask:{default:255,ops:[{op:'stroke',brush:'hard',width_px:32,color:0,opacity:1,points:[[10,10],[815,660]]}]}}]}
      }`}
    const progress=[], done=Promise.withResolvers()
    let checked=0
    const off=watchPainting(account,step,p=>{
      if(!p)return done.resolve()
      progress.push(p)
      if(p.phase==='drawing' && mode==='cancel' && !checked){
        checked=performance.now()
        requestPaintCheck(account,step)
      }
    })
    const host=pageImages(account,backgroundTicker())
    const start=performance.now()
    try {
      const job={id:'dense',tool_step_id:step,kind:'paint_image',canvas_id:'c',document_id:'doc',
        revision:'5',generation:1,input,lease_token:'local'}
      const result=await host.run(job,()=>false).then(r=>r.state,e=>e.name)
      const end=performance.now()
      await Promise.race([done.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('missing close')),3000))])
      return {result,progress,ms:Math.round(end-(checked||start))}
    } finally { off() }
  },mode)
  const failed=await run('invalid')
  assert.equal(failed.result,'failed')
  assert.equal(bodies[0].error.code,'paint_nonfinite')
  assert.equal(bodies[0].error.field,'layers[0].ops[1398].points[0]')
  assert.equal(manifests.length,0)
  const cancelled=await run('cancel')
  assert.equal(cancelled.result,'AbortError')
  assert.equal(renewals,1)
  assert.equal(bodies.length,1)
  assert.equal(manifests.length,0)
  assert.equal(cancelled.progress.at(-1).phase,'drawing')
  const full=await run('draw')
  assert.equal(full.result,'succeeded')
  assert.equal(bodies.length,2)
  assert.equal(manifests.length,2)
  assert.ok(bodies[1].result.layers[0].mask.manifest_root_id)
  assert.deepEqual([...new Set(full.progress.map(p=>p.phase))],['preparing','drawing','publishing','confirming'])
  for(const n of [1,2]) {
    const face=full.progress.filter(p=>p.face===n)
    assert.equal(face[0].tile,1)
    assert.equal(face.at(-1).tile,face[0].tiles)
    assert.equal(face[0].mask,n===2)
  }
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({bad:bodies[0].error.field,stopped:cancelled.ms,draw:full.ms,
    progress:full.progress.length,manifests:manifests.length,tiles:manifests.map(m=>m.put.length)}))
}

// Full Studio output must equal the same independent faces rendered
// separately. Never infer quality from counts, timing or nonempty bounds.
async function largePainting(page, size, mode, contour) {
  const {manifests,errors}=await editor(page,size,mode)
  if(size===4096 && !contour)await page.evaluate(longStroke)
  const draw = async bodies => {
    manifests.length=0
    const input={version:3,seed:7,rng_version:1,params_schema:{},params:{},brush_features:['fine-v1','studio-v1',...(contour?['contour-v1']:[])],
      brushes:['soft','hard'].map(id=>({id,version:2,hardness:id==='soft'?0:100,spacing:25})),
      code:'export default ({path})=>({layers:['+bodies.join(',')+']})'}
    const {report,reply}=await page.evaluate(renderMixed,{input,kind:'paint_image',capture:false})
    assert.equal(reply.layers.length,bodies.length)
    assert.equal(manifests.length,bodies.length)
    const hashes=manifests.map(({bounds,put})=>digest(JSON.stringify([bounds,put.map(t=>[t.tx,t.ty,t.tile_id]).sort()])))
    assert.deepEqual(errors,[])
    return {hashes,report}
  }
  const face=(key,ops)=>'{key:"'+key+'",name:"brush",blend:"normal",opacity:1,ops:'+ops+'}'
  const lines=(x,y)=>face('batch'+x,'Array.from({length:128},(_,i)=>({op:"stroke",color:0x22ddff+i,opacity:.86,brush:"hard",width_px:1.35,dynamics:{end_px:145},points:path.cubic([['+x+','+y+'+i*2],['+(x+320)+','+y+'+i*2-50],['+(x+870)+','+y+'+i*2+40],['+(x+1450)+','+y+'+i*2]],20)}))')
  const legacy=x=>face('round'+x,'Array.from({length:150},(_,i)=>({op:"stroke",brush:"hard",radius:.5,opacity:.9,color:0xffccff,points:[['+x+',600+i*2,1],['+(x+500)+',600+i*2,1]]}))')
  const sets=[lines(20,180),lines(size-1500,210),legacy(20),legacy(size-550)]
  const reference=[]
  for(const f of sets)reference.push(...(await draw([f])).hashes)
  const batch=await draw(sets)
  assert.deepEqual(batch.hashes,reference)
  const tooLong=face('tooLong','Array(1025).fill({op:"stroke",color:1,opacity:1,brush:"hard",width_px:1,points:[[0,1],[1024,1]]})')
  await assert.rejects(draw([tooLong]),/1048576/)
  assert.equal(manifests.length,0)
  console.log(JSON.stringify({size,mode,contour,hash:digest(reference.join()),...batch.report}))
}

let browser
try {
  if(process.argv.includes('--ops')) process.stdout.write(JSON.stringify(mixedInput().operations))
  else await launch()
} finally {
  await browser?.close()
  await server.close()
}
async function launch(){
  await server.listen()
  browser=await chromium.launch({channel:'chrome',headless:!manual,args:['--enable-unsafe-webgpu','--use-angle=metal']})
  const open=()=>browser.newPage({viewport:{width:1440,height:960}})
  if(process.argv.includes('--dense')) {
    await densePainting(await open())
  } else if(process.argv.includes('--capacity')) {
    for(const contour of [false,true]) for(const [size,mode] of [[4096,'low'],[8192,'high']]) {
      const page=await open()
      await largePainting(page,size,mode,contour)
      await page.close()
    }
  } else if(process.argv.includes('--trial')) {
    const context=await browser.newContext({viewport:{width:1440,height:920}})
    const page=await context.newPage()
    await editor(page,1024,'low')
    const before=await editorClaim(page)
    await page.reload()
    const fixture=await editor(page,1024,'low')
    const after=await editorClaim(page)
    assert.equal(after.editor_session_id,before.editor_session_id)
    assert.notEqual(after.session_id,before.session_id)
    assert.equal(await canAdopt(page,before.editor_session_id),true)
    const sibling=await page.context().newPage()
    await editor(sibling,1024,'low')
    const parallel=await editorClaim(sibling)
    assert.notEqual(parallel.editor_session_id,after.editor_session_id)
    assert.equal(await canAdopt(page,parallel.editor_session_id),false)
    await sibling.close()
    assert.equal(await canAdopt(page,parallel.editor_session_id),true)
    console.log(JSON.stringify(await trial(page,fixture)))
  } else if(process.argv.includes('--controls')) {
    const page=await open()
    console.log(JSON.stringify(await controls(page,await editor(page,4096,'low'))))
  } else if(process.argv.includes('--compare'))await compareKernels(await open())
  else if(display) {
    process.stdout.write(JSON.stringify(await editor(await open(),8192,'low')))
  } else if(source) {
    const page=await open()
    process.stdout.write(JSON.stringify(await mixed(page,await editor(page,8192,'low'),source)))
  } else {
    if(!process.argv.includes('--mixed')){
      const page=await open()
      const fixture=await editor(page,4096,'low')
      if(manual) await tryPen(page)
      else {
        console.log(JSON.stringify({browser:browser.version(),old,hand:await hand(page,fixture)}))
        await page.close()
      }
    }
    if(!old && !manual && !process.argv.includes('--hand')){
      let hash
      for(const mode of ['low','high']){
        const page=await open()
        const result=await mixed(page,await editor(page,8192,mode))
        if(hash)assert.equal(result.hash,hash)
        hash=result.hash
        console.log(JSON.stringify(result))
        await page.close()
      }
    }
  }
}
