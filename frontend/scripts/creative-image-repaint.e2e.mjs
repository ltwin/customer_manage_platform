// Real editor, opaque painting worker, GPU and local journal. No model call or external storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const server = await createServer({
  plugins: [{
    name:'repaint-entry',
    resolveId(id){ if(id==='/repaint.js') return id },
    load(id){ if(id==='/repaint.js') return "import React from 'react'; import { createRoot } from 'react-dom/client'; export {React, createRoot}" },
  }],
  configFile: false, cacheDir: 'node_modules/.vite-image-repaint',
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
  const page = await browser.newPage({ viewport: {width: 1024, height: 768} })
  page.setDefaultTimeout(12000)
  const errors = [], writes = [], reads = []
  page.on('pageerror', e => errors.push(e.message))
  const base = server.resolvedUrls.local[0]
  const sandbox = new URL('../public/scene-sandbox/',import.meta.url)
  await page.route('**/scene-sandbox/sandbox.*.js',route=>route.fulfill({
    contentType:'text/javascript',body:readFileSync(new URL(route.request().url().split('/').pop(),sandbox))
  }))
  await page.route('**/scene-sandbox/sandbox.html',route=>route.fulfill({
    contentType:'text/html',body:readFileSync(new URL('sandbox.html',sandbox)),
    headers:{'Content-Security-Policy':readFileSync(new URL('csp.txt',sandbox),'utf8').trim().replaceAll('{origin}',new URL(base).origin)}
  }))
  await page.route('**/fixture',route=>route.fulfill({contentType:'text/html',body:'<main class="cc-workspace"></main>'}))
  const canvas = {width:256,height:192,ppi:72,color_space:'srgb8'}
  const source = {source_id:'source', params:{gain:0.5},clean:true}
  const layer = { id:'tone', name:'逆光', kind:'pixel', parent_id:null, order:0, blend_mode:'normal', opacity:1,
    fill_opacity:1, offset_x:0, offset_y:0, visible:true, color_tag:'none', locked_all:false, locked_position:false,
    pixel_bounds:{x:0,y:0,width:0,height:0}, paint_source:source,
    mask:{default_fill:'white', enabled:true, density:1, feather:0, paint_source:{...source,source_id:'mask'}} }
  const doc = { id:'doc', type_key:'layered_image', revision:'5', title:'合成图像',
    image:{schema_version:1,canvas,layers:[layer]}, unit_revs:{layers:'2',canvas:'1','layer:tone':'5','layer:tone:pixels':'5','layer:tone:mask':'5'} }
  const detail = { version:1,rng_version:1,seed:77,output_key:'glow',output_group_id:'group',
    outputs:[{key:'glow',layer_id:'tone',mask:true}], clean:true,canvas, params:source.params,initial_params:{gain:0.5},
    brushes:[{id:'soft',hardness:0,spacing:25,version:1},{id:'hard',hardness:100,spacing:25,version:1}],
    params_schema:{gain:{min:0.1,max:1,step:0.1}},
    code:`export default ({params,random})=>({layers:[{key:'glow',name:'逆光',blend:'normal',opacity:1,
      ops:[{op:'linear',from:[80,91],to:[225,111],opacity:params.gain,colors:[0x203353,0xffb161]},
        {op:'stroke',brush:'hard',radius:10,color:0xfdeacc,opacity:params.gain,points:[[41,45,1],[92,68,.3]]}],
      mask:{default:255,ops:[{op:'fill',color:0,opacity:random()*0.3}]}}]})` }
  let uploads = 0
  await page.route('**/api/v1/**',route=>{
    const req = route.request(), url = new URL(req.url()), path = url.pathname
    const send = json => route.fulfill({json})
    if (path.endsWith('/uploads')) errors.push('unexpected media upload')
    if (path.endsWith('/documents/doc')) return send(doc)
    if (path.endsWith('/paint-source')) {
      reads.push(Object.fromEntries(url.searchParams))
      const face = url.searchParams.get('face')
      return send({...detail,face,base:{x:0,y:0,...(face==='mask'&&{default:255})}})
    }
    if (path.endsWith('/image-jobs/claim')) return send({job:null})
    if (path.endsWith('/image-jobs')) return send({jobs:[]})
    if (path.endsWith('/image-tiles/lookup')) return send({
      items:req.postDataJSON().items.map(item=>({status:'ready',tile_id:item.tile_hash}))})
    if (path.endsWith('/image-manifests')) return send({manifest_id:'m'+(++uploads)})
    if (path.endsWith('/commands')) {
      writes.push(req.postDataJSON().payload)
      return send({revision:String(5+writes.length),changed_units:['layer:tone:pixels','layer:tone:mask'],
        annotated_units:[],removed_units:[],reset_required:false})
    }
    return send({items:[],next_cursor:null})
  })
  await page.goto(base+'fixture')
  await page.evaluate(async()=>{
    const {React,createRoot}=await import('/repaint.js')
    const {setAuthenticated} = await import('/src/auth/session.ts')
    setAuthenticated({access_token:'qa',expires_in:600,token_type:'Bearer'},{id:'local-repaint'})
    await import('/src/creative-canvas/editor/workspace.css')
    const {default:Editor}=await import('/src/creative-image/ImageEditor.tsx')
    createRoot(document.querySelector('main')).render(React.createElement(Editor,{
      documentID:'doc',canvasID:'c',nodeID:'node',canvasNodes:[],onClose(){},
      documentNode:{metadata:{title:'合成图像'},document_summary:{image:{preview_revision:'5',preview_content_revision_id:'preview'}}},
    }))
  })
  const open = page.getByRole('button',{name:'绘画参数…'})
  await open.waitFor()
  assert.equal(reads.length,0)
  await open.click()
  const dialog = page.getByRole('dialog',{name:'绘画参数'})
  const preview = dialog.locator('canvas')
  const getFrame = async () => {
    try { await preview.waitFor() } catch (error) { console.error(errors,await dialog.innerText()); throw error }
    return preview.evaluate(node=>node.toDataURL())
  }
  const first = await getFrame()
  assert.equal(reads.length,2)
  assert.ok(reads.every(r=>r.image_render==='composite-v1' && r.revision==='5' && r.layer_id==='tone'))
  assert.equal(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth),true)
  const change = async value => {
    await dialog.getByRole('spinbutton',{name:'gain'}).fill(value)
    await preview.waitFor({state:'hidden'})
    return getFrame()
  }
  assert.notEqual(await change('0.7'),first)
  await dialog.getByText('恢复助手初始参数').click()
  assert.equal(await getFrame(),first)
  await change('0.6')
  await dialog.locator('.cc-borrow summary').click()
  assert.match(await dialog.locator('.cc-borrow').innerText(), /20 px/)
  assert.match(await dialog.locator('.cc-borrow').innerText(), /不透明度 60%/)
  await dialog.getByRole('button',{name:'取用',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
  await page.locator('.cc-brush-options').getByText('20 px',{exact:true}).waitFor()
  assert.equal(uploads,0)
  assert.equal(writes.length,0)
  assert.equal(reads.length,2)
  await open.click()
  assert.equal(await getFrame(),first)
  await change('0.9')
  if (process.env.SCREENSHOT_DIR) await page.screenshot({path:process.env.SCREENSHOT_DIR+'/repaint.png'})
  assert.equal(uploads,0)
  assert.equal(writes.length,0)
  const submitted = page.waitForResponse(response=>response.url().includes('/commands?'))
  await dialog.getByText('按参数重画').click()
  await dialog.waitFor({state:'hidden'})
  await submitted
  assert.equal(writes.length,1)
  assert.equal(uploads,2)
  assert.deepEqual(writes[0].operations.map(o=>[o.op,o.face,o.params.gain,o.output_group_id]),
    [['repaint_layer','image',0.9,'group'],['repaint_layer','mask',0.9,'group']])
  assert.deepEqual(errors,[])
  console.log('重画预览、恢复初值及整组提交通过',reads,writes)
} finally {
  await browser?.close()
  await server.close()
}
