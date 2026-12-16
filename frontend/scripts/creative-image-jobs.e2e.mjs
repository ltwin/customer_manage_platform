// Local synthetic document, real editor, OPFS, compositor and foreground jobs with isolated mock HTTP.
import { createHash } from 'node:crypto'
import { StreamingPngEncoder, decodeAndVerifyPng } from '../src/creative-image/workers/pngCodec.ts'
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
  configFile: false, cacheDir: 'node_modules/.vite-image-jobs',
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
  const base = server.resolvedUrls.local[0]
  const bounds = { x: 0, y: 0, width: 640, height: 64 }
  const layer = { id:'photo', name:'原图', kind:'pixel', parent_id:null, order:0, blend_mode:'normal', opacity:1,
    fill_opacity:1, offset_x:0, offset_y:0, visible:true, color_tag:'none', locked_all:false, locked_position:false,
    pixel_bounds:bounds, manifest_root_id:'m', mask:{ enabled:true, density:1, feather:0, manifest_root_id:'mask', default_fill:'black' } }
  const image = { schema_version:1, canvas:{width:640,height:64,ppi:72,color_space:'srgb8'},
    layers:[layer,{...layer, id:'other', name:'副本', order:1, opacity:0.5, mask:undefined}] }
  const doc = { id:'doc', type_key:'layered_image', revision:'5', title:'合成图像', image,
    unit_revs:{layers:'2',canvas:'1',meta:'1','layer:photo':'5','layer:photo:pixels':'2','layer:photo:mask':'2',
      'layer:other':'4','layer:other:pixels':'4'} }
  const wires = {}, manifests = {}
  for (const [id, format] of [['m','rgba8'],['mask','r8']]) {
    const tiles = [512,128].map((w,tx)=>{
      const tile_id = id + tx
      const rgba = format === 'rgba8'
      const data = Uint8Array.from({length:w*64*(rgba ? 4 : 1)}, (_,i) => rgba ? [32,64,128,255][i%4] : 127)
      wires[tile_id] = Buffer.from(encodeLti1Sync(data,w,64,format))
      return { tile_id, tx, ty:0 }
    })
    manifests[id] = { pixel_format:format, tile_edge:512, bounds, tiles }
  }
  const jobs = [], replies = {}, uploads = [], errors = [], candidates = [], hashes = []
  const add = (id, kind, input) => jobs.push({ id, kind, input, document_id:'doc', revision:'4', generation:2,
    lease_token:'page-only', lease_until:'2030-01-01T00:00:00Z', deadline_at:'2030-01-01T00:01:00Z' })
  const edit = (id,...operations) => add(id,'edit_image_doc',{ operations, history:[] })
  const select = { op:'select', shape:'rect', mode:'replace', rect:{ x:506, y:1, width:23, height:55 } }
  edit('selection', select)
  edit('place',{op:'place', content_revision_id:'source',output_id:'placed',title:'素材',width:48,height:32})
  edit('ellipse',{op:'select',shape:'ellipse',rect:select.rect,feather:1})
  edit('lasso',{op:'select',shape:'lasso',points:[{x:2,y:2},{x:11,y:4},{x:10,y:10}]})
  edit('maskSelect',{op:'load_mask',id:'photo'})
  edit('maskInvert',{op:'invert',id:'photo',face:'mask'})
  edit('cropSafe',{op:'crop',rect:{x:-10,y:0,width:660,height:64}})
  edit('context',{op:'set_context',tool:'brush',ids:['photo'],foreground:'#123456',brush:{size:60}},
    {op:'select',shape:'all'}, {op:'select',shape:'invert'}, {op:'select',shape:'undo'}, {op:'select',shape:'redo'})
  edit('sample', { op:'sample', id:'photo', x:511, y:32, size:3 })
  add('rotate','transform_image_layer',{ layer_id:'photo', rotation_deg:15 })
  edit('crop', { op:'crop', rect:{x:15,y:4,width:600,height:60}, discard_pixels:true })
  const next = {...layer,id:'neutral',order:2,mask:undefined,manifest_root_id:undefined,
    blend_mode:'overlay',pixel_bounds:{x:0,y:0,width:0,height:0}}
  edit('neutral', {op:'add_layers',layers:[next],neutral:['neutral']},
    {op:'brush',id:'neutral',points:[{x:511,y:32}],settings:{size:12}})
  edit('merge', { op:'merge', ids:['photo','other'], output_id:'merged' })
  edit('mask', select, { op:'mask', id:'other', from_selection:true })
  edit('apply', {op:'apply_mask', id:'photo'})
  edit('copy', select, {op:'copy_selection', id:'photo', output_id:'copy'})
  edit('fill', select, {op:'fill', id:'photo', color:'#ff0033'})
  edit('gradient', {op:'gradient', id:'other', line:{start:{x:0,y:0},end:{x:640,y:0}}})
  edit('bucket', {op:'bucket', id:'photo', seed:{x:511,y:33}, color:'#abcdef'})
  add('limited','edit_image_doc',{ history:[select], selection:{input_id:'input',layer_id:'photo',face:'image',
    usage:'limited',manifest_root_id:'mask'}, operations:[{op:'select',shape:'none'}, {op:'fill',id:'photo',color:'#f00822'}] })
  for (const op of ['brush','erase','dodge','burn']) edit(op,{op, id:'photo', settings:{size:19},
    points:[{x:473,y:23},{x:578,y:48}]})
  const target = { canvas_id:'canvas', document_node_id:'node', format:'png', width:40, height:30 }
  for (const view of ['mask','layer','composite']) add('inspect-'+view,'inspect_image',{ ...target, view,
    ...(view !== 'composite' && {layer_id:'photo'}), rect:{x:500,y:5,width:40,height:30} })
  add('zoom','inspect_image',{...target, view:'composite', width:80,height:60,rect:{x:500,y:5,width:40,height:30}})
  add('webp','export_image',{...target,format:'webp',width:640,height:64,quality:92,mode:'new_node'})
  add('export','export_image',{...target,format:'jpeg',width:640,height:64,quality:92,matte_color:'#ffffff',mode:'new_node'})
  add('fallback','export_image',{...target,format:'webp',width:640,height:64,quality:91,mode:'new_node'})
  const expected = jobs.map(j => j.id)
  let upload, current, claims=0
  page.on('pageerror', e => { errors.push(e.message); console.log(e.message) })
  await page.route('**/fixture',route=>route.fulfill({contentType:'text/html',body:'<main class="cc-workspace"></main>'}))
  await page.route('**/tile/**',route=>route.fulfill({contentType:'application/octet-stream',body:wires[route.request().url().split('/').pop()]}))
  const png = new StreamingPngEncoder(48,32,1024*1024)
  png.pushStrip(new Uint8Array(48*32*4).fill(255),32)
  const original = Buffer.from(png.finish())
  await page.route('**/original.png',route=>route.fulfill({contentType:'image/png',body:original}))
  await page.route('**/upload-file',route=>{
    uploads.at(-1).bytes = route.request().postDataBuffer()
    return route.fulfill({status:200})
  })
  await page.route('**/api/v1/**',route=>{
    const req = route.request(), path = new URL(req.url()).pathname
    const send = json => route.fulfill({json})
    if (path.endsWith('/media-access-tickets')) return send({url:base+'original.png',expires_at:'2030-01-01T00:00:00Z'})
    if (path.endsWith('/documents/doc')) return send(doc)
    if (path.endsWith('/revisions/4')) return send({revision:'4',view:{image}})
    if (path.endsWith('/image-manifests/batch-get')) return send({manifests})
    if (path.endsWith('/image-tiles/read-tickets')) return send({items:Object.keys(wires).map(tile_id=>({
      tile_id,url:base+'tile/'+tile_id,expires_at:'2099-01-01T00:00:00Z'}))})
    if (path.endsWith('/image-jobs')) return send({jobs:[]})
    if (path.endsWith('/image-jobs/claim')) {
      claims++
      const job = jobs.shift() ?? null
      current = job?.id
      return send({job})
    }
    if (path.endsWith('/lease')) return send({lease_until:'2030-01-01T00:01:00Z'})
    if (path.includes('/image-jobs/') && path.endsWith('/complete')) {
      const body = req.postDataJSON()
      if (body.error) errors.push([current,body.error])
      replies[current] = body
      return send({id:current,state:body.error?'failed':'succeeded',result:{}})
    }
    if (path.endsWith('/image-tiles/lookup')) return send({
      items:req.postDataJSON().items.map(item=>{
        hashes.push([current,item.tile_hash])
        return {status:'ready',tile_id:item.tile_hash}
      }),
    })
    if (path.endsWith('/image-manifests')) {
      candidates.push({id:current,...req.postDataJSON()})
      return send({manifest_id:'candidate'+candidates.length})
    }
    if (path.endsWith('/uploads')) {
      uploads.push(req.postDataJSON().payload)
      upload={id:'u'+uploads.length,state:'uploading',part_count:1,part_size:10000000,revision:'2'}
      return send(upload)
    }
    if (path.endsWith('/part-authorizations')) return send({parts:[{part_number:1,method:'PUT',url:base+'upload-file',headers:{}}]})
    if (path.includes('/uploads/')) {
      if (path.endsWith('/complete')) upload.state='ready'
      return send(upload)
    }
    if (path.endsWith('/commands')) errors.push('manual history changed')
    return send({items:[],next_cursor:null})
  })
  await page.goto(base+'fixture')
  await page.evaluate(async()=>{
    // Force only the second WebP encoder to fail. Its PNG retry must
    // preserve the job identity while declaring the true MIME type.
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (msg, ...args) {
      if (msg?.command === 'start' && msg.format === 'webp' && msg.quality === 91)
        msg = { ...msg, simulateWorkerFailure: 'encode_failed' }
      return post.call(this, msg, ...args)
    }
    const {React,createRoot}=await import('/run-entry.js')
    const {setAuthenticated} = await import('/src/auth/session.ts')
    setAuthenticated({access_token:'qa',expires_in:600,token_type:'Bearer'},{id:'local-image-jobs'})
    await import('/src/creative-canvas/editor/workspace.css')
    const {default:Editor}=await import('/src/creative-image/ImageEditor.tsx')
    createRoot(document.querySelector('main')).render(React.createElement(Editor,{
      documentID:'doc',canvasID:'canvas',nodeID:'node',canvasNodes:[],onClose(){},
      documentNode:{metadata:{title:'Main'},document_summary:{image:{preview_revision:'5',preview_content_revision_id:'preview'}}}}))
  })
  await page.locator('[data-gpu-mode="webgpu"]').first().waitFor()
  for(let i=0;i<400 && claims<=expected.length;i++) await page.waitForTimeout(100)
  assert.deepEqual(errors,[])
  assert.deepEqual(Object.keys(replies),expected)
  assert.equal(replies.sample.result.sample,'#204080')
  assert.deepEqual(replies.selection.result.selection,{empty:false,bounds:select.rect})
  assert.equal(replies.rotate.result.transform_source.manifest_root_id,'m')
  assert.ok(replies.rotate.result.mask.manifest_root_id)
  assert.deepEqual(replies.crop.result.operations.map(o=>o.op),['resize_canvas','set_mask_pixels','set_layer_pixels','set_layer_pixels'])
  assert.deepEqual(replies.merge.result.operations[0].ids,['photo','other'])
  assert.equal(replies.mask.result.operations[0].mask.default_fill,'black')
  for(const id of ['brush','erase','dodge','burn']) assert.equal(hashes.filter(([k])=>k===id).length,2,id)
  assert.equal(replies.neutral.result.operations[1].id,'neutral')
  assert.deepEqual(replies.context.result.selection,{empty:true})
  assert.deepEqual(replies.maskSelect.result.selection.bounds,bounds)
  assert.equal(replies.maskInvert.result.operations[0].op,'set_mask_pixels')
  assert.equal(replies.place.result.operations[0].layers[0].pixel_bounds.width,48)
  assert.equal(replies.cropSafe.result.operations.length,1)
  for(const id of ['ellipse','lasso']) assert.equal(replies[id].result.selection.empty,false)
  for(const id of ['fill','limited']) {
    const actual = candidates.find(c=>c.id===id).put.sort((a,b)=>a.tx-b.tx).map(t=>t.tile_id)
    const expected = [512,128].map((w,tx)=>{
      const pixels = Uint8Array.from({length:w*64*4}, (_,i) => {
        const x = tx*512 + (i>>2)%w, y = Math.floor(i/4/w), c=i%4
        const before = [32,64,128,255][c]
        if(id==='fill') return x>=506 && x<529 && y>=1 && y<56 ? [255,0,51,255][c] : before
        return Math.round((before*128 + [240,8,34,255][c]*127)/255)
      })
      return createHash('sha256').update(pixels).digest('hex')
    })
    assert.deepEqual(actual,expected,id+' bytes')
  }
  const inspected = uploads.filter(u=>u.target.image_export?.job_kind==='inspect_image')
  assert.equal(inspected.length,4)
  const mask = decodeAndVerifyPng(new Uint8Array(inspected[0].bytes))
  assert.ok(mask.rgba.every((v,i)=>v===(i%4===3?255:127)))
  const zoom = decodeAndVerifyPng(new Uint8Array(inspected[3].bytes))
  assert.equal(zoom.width,80)
  assert.equal(zoom.height,60)
  const exports = uploads.filter(u=>u.target.image_export?.job_kind==='export_image')
  assert.equal(exports[0].bytes.toString('ascii',8,12),'WEBP')
  assert.equal(exports[1].bytes[0],255)
  assert.equal(exports[2].target.image_export.job_id,'fallback')
  assert.equal(exports[2].target.image_export.expected_mime,'image/png')
  assert.equal(decodeAndVerifyPng(new Uint8Array(exports[2].bytes)).width,640)
  for(const body of Object.values(replies)) {
    assert.equal(body.generation,2)
    assert.equal(body.lease_token,'page-only')
    assert.equal(JSON.stringify(body.result).includes('local-'),false)
  }
  console.log('WebGPU online jobs:',expected.length,'completed,',candidates.length,'candidate manifests,',uploads.length,'media uploads')
} finally {
  await browser?.close()
  await server.close()
}
