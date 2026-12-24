// Local synthetic document, real editor, OPFS, compositor and foreground jobs with isolated mock HTTP.
import { addEditCases, verifyEditCases } from './creative-image-edit-strokes.e2e.mjs'
import { readFileSync } from 'node:fs'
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
  const add = (id, kind, input) => jobs.push({ id, kind, input, canvas_id:'canvas', document_id:'doc', revision:'4', generation:2,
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
  addEditCases(add, layer)
  // The shifted photo in revision 3 leaves transparent pixels at the top
  // left. Keep their positions, even when the last (or sole) point misses.
  const pick = { op:'sample', id:'photo', x:639.5, y:63.5 }
  const miss = { ...pick, x:0, y:0 }
  for (const operations of [[miss],[miss,pick,miss]]) {
    add('palette-empty-'+operations.length,'edit_image_doc',
      { history:[], samples_only:true, sample_count:operations.length, operations })
    jobs.at(-1).revision='3'
  }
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
  const paint = { seed: 4711, rng_version: 1, version: 1, params: {gain: 1}, params_schema: {gain:{min:0,max:1,step:0.1}},
    brushes: [{id:'soft',version:1,hardness:0,spacing:25},{id:'hard',version:1,hardness:100,spacing:25}],
    code: `export default ({params})=>[{op:'fill',color:0xffff00,opacity:1},{op:'fill',color:0xf00822,opacity:params.gain}]`,
    layer_id:'photo', selection:{usage:'limited',layer_id:'photo',face:'image',manifest_root_id:'mask'} }
  add('paint','paint_image',paint)
  const wide = radius => ({...paint,
    code: `export default ()=>[{op:'stroke',brush:'soft',opacity:1,color:0xff8800,radius:${radius},points:[[510,32,1]]}]`})
  add('large','paint_image',wide(700))
  add('maximum','paint_image',wide(2500))
  add('bad-tip','paint_image',wide(2501))
  edit('direct-max',{op:'brush',id:'photo',settings:{size:5000},points:[{x:511,y:32}]})
  add('repaint','edit_image_doc',{repaint:{id:'photo',face:'image',mode:'single',params:{gain:1},
    targets:[{id:'photo',face:'image'}]}})
  const glow = { ...paint, layer_id:undefined, selection:undefined,
    code: `export default ({random,params})=>({layers:[
      {key:'glow',name:'逆光',blend:'screen',opacity:0.65,ops:[
        {op:'radial',from:[520,32],to:[590,32],colors:[0xffffaa,0],opacity:params.gain}],
        mask:{default:0,ops:[{op:'linear',from:[0,0],to:[630,0],colors:[0,0xffffff],opacity:1}]}},
      {key:'ray',name:'光束',blend:'overlay',opacity:1,ops:[
        {op:'stroke',brush:'soft',color:0xfeab18,opacity:1,radius:6.5,points:[[401,32,0.1],[539,random()*64,1]]}]}
    ]})` }
  add('glow','paint_image',glow)
  const at = (x,y) => `export default ({anchors})=>[{op:'stroke',brush:'hard',color:0xabcdef,radius:11,opacity:1,points:[[${x},${y},1]]}]`
  const anchored = {...glow, version:2, layout:{coordinate_space:'normalized',
    reference_rect:{x:500,y:5,width:40,height:30},anchors:[{name:'eye',x:.3,y:.5}]},
    code:at('anchors.eye.x','anchors.eye.y')}
  add('anchored','paint_image',anchored)
  add('pixelref','paint_image',{...glow,code:at(512,20)})
  // Version 3 freezes the interpreter before the code runs. The same full-width
  // path must survive normalized positioning, direct edit and source replay.
  const brush_features = ['fine-v1']
  const fullWidth = {op:'stroke',brush:'hard',color:0xffffff,opacity:1,width_px:40,
    points:[[96,32],[544,32,0]],dynamics:{pressure_size:true}}
  const moduleCode = output => 'export default ()=>(' + JSON.stringify(output) + ')'
  const fine = { ...paint, selection:undefined, version:3, brush_features,
    brushes: paint.brushes.map(b=>({...b,version:2})), code:moduleCode([fullWidth]) }
  const fineAnchored = { ...fine, layout:{coordinate_space:'normalized',anchors:[],
    reference_rect:{x:64,y:0,width:512,height:64}},
    code:moduleCode([{...fullWidth,points:[[.0625,.5],[.9375,.5,0]]}]) }
  // Synthetic P1 source: two bands exchange front/back at the two
  // intersections. The older source computes its own identical points.
  const studioFeatures = ['fine-v1','studio-v1']
  const ribbons = (custom) => `export default ({path,params})=>{
    const curve=(p)=>${custom ? `Array.from({length:65},(_,i)=>{
      const t=i/64, u=1-t
      return [0,1].map(k=>p[0][k]*u**3+3*p[1][k]*t*u*u+3*p[2][k]*u*t*t+p[3][k]*t**3)
    })` : 'path.cubic(p,64)'}
    const y=.5+params.gain*.375
    const a=curve([[.125,.75],[.25,1-y],[.75,1-y],[.9375,.75]])
    const b=curve([[.125,.25],[.25,y],[.75,y],[.9375,.25]])
    const band=(points,color)=>({op:'stroke',brush:'hard',opacity:1,width_px:10,color,points,
      dynamics:{width:[[0,6],[.4,10],[.56,2],[.8,10],[1,4]]}})
    return [band(a,0xad649a),band(b,0x8edcec),
      {...band(a.slice(32),0xad649a),dynamics:{start_px:22,end_px:24}}]
  }`
  const folded = {...fineAnchored,brush_features:studioFeatures,code:ribbons(false)}
  add('curve-raw','paint_image',{...fineAnchored,code:ribbons(true)})
  add('curve-fold','paint_image',folded)
  const hairline = {...fullWidth,width_px:1,dynamics:{end_px:18}}
  const subpath = {...fineAnchored,brush_features:studioFeatures, code:`export default ({path})=>[{
    ...${JSON.stringify(hairline)},points:path.section([[0,.5],[1,.5]],.25,.9375,2,3)
  }]`}
  add('curve-clip','paint_image',subpath)
  add('curve-clip-ref','paint_image',{...fine,code:moduleCode([{...hairline,points:[[192,35],[368,35],[544,35]]}])})
  // At layer offset (16,5), the exact same document pixels have local
  // coordinates (176,30) to (528,30). The two local tile grids must agree.
  add('curve-shift','paint_image',subpath)
  jobs.at(-1).revision='3'
  add('curve-shift-ref','paint_image',{...fine,code:moduleCode([{...hairline,points:[[176,30],[352,30],[528,30]]}])})
  const fineMask = { ...fine, layer_id:undefined, code:moduleCode({layers:[{
    key:'fine',name:'试笔',blend:'normal',opacity:1,ops:[fullWidth],
    mask:{default:0,ops:[{...fullWidth,brush:'soft'}, {...fullWidth,color:0x666666,opacity:.45}]},
  }]}) }
  add('fine-mask','paint_image',fineMask)
  const fineBrush = { op:'brush',id:'photo',color:'#ffffff',settings:{size:40,
    preset:{id:'round-hard',version:2},pressureSize:true,pressureOpacity:false},
    samples:[{x:96,y:32},{x:544,y:32,pressure:0}] }
  const nib = {aspect:.22,angle_deg:61,follow:true}
  const ink = { ...fullWidth, ...nib, points:[[240,23],[417,38],[523,18],[556,39]],width_px:24,
    dynamics:{end_px:36} }
  const outline = {op:'brush',id:'photo',settings:{...fineBrush.settings,...nib,size:24,pressureSize:false},
    points:ink.points.map(([x,y])=>({x,y})),color:'#ffffff',dynamics:ink.dynamics}
  const studioEdit = (id,operations,history=[]) => add(id,'edit_image_doc',{operations,history,brush_features:studioFeatures})
  const studioPaint = (id,output) => add(id,'paint_image',{...fine,brush_features:studioFeatures,code:moduleCode(output)})
  // A different brief. No skill, prior tool context or task-specific renderer.
  const liner = [[65,42],[109,31],[157,24],[193,22],[229,25],[264,35],[298,19]]
  const nibStroke = { ...outline, settings:{...outline.settings,aspect:1,size:8}, color:'#441833',
    points:liner.map(([x,y])=>({x,y})),dynamics:{width:[[0,0],[.32,4],[.79,8],[1,0]]} }
  studioEdit('liner',[nibStroke])
  studioPaint('liner-program',[{...ink,aspect:1,width_px:8,color:0x441833,points:liner,dynamics:nibStroke.dynamics}])
  add('plume','paint_image',{...fine,brush_features:studioFeatures,code:`export default ({path})=>{
    const stem=path.cubic([[36,32],[202,39],[364,19],[608,32]],48)
    const line=(points,size,color)=>({op:'stroke',brush:'hard',points,width_px:size,color,opacity:.96,
      dynamics:{width:[[0,size*.18],[.25,size],[1,0]]}})
    const ops=[line(stem,5,0xffda80)]
    for(let i=0;i<24;i++) {
      const t=.06+i*.033
      const [x,y]=path.at(stem,t).point
      for(const d of [-1,1]){
        if(i===10&&d===1)continue
        const h=d*(8+12*Math.sin(t*3.14))
        ops.push(line(path.cubic([[x,y],[x+12,y+h*.6],[x+36,y+h],[x+54,y+h*.92]],12),
          d<0?2:3,d<0?0x3cb6c0:0x1b6571))
      }
    }
    return ops
  }`})
  // The same pen in 400 shades across four calls used to yield 64 entries.
  // Keep every stroke and check actual pixels without returning any palette.
  for (let batch=0;batch<4;batch++) {
    add('shades-'+batch,'paint_image',{...fine,brush_features:studioFeatures,
      code:`export default () => {
        const ops=[]
        for (let k=0;k<100;k++) ops.push({op:'stroke',brush:'hard',width_px:24,opacity:1,
          color:0x5c8600+${batch}*256+k,points:[[12+k*6,16],[12+k*6,48]]})
        return ops
      }`})
  }
  studioEdit('flat-direct',[outline])
  studioEdit('flat-context',[{...outline,settings:undefined}],[{op:'set_context',tool:'brush',brush:outline.settings}])
  studioPaint('flat-program',[ink])
  const colored = {...ink,dynamics:{...ink.dynamics,colors:[[0,0xff2200],[.7,0x22cc99],[1,0x2211ff]]}}
  studioPaint('flat-color',[colored])
  const veil = {...ink,dynamics:{colors:[[0,0x444444],[1,0xeeeeee]]}}
  const flatMask = {...fine,layer_id:undefined,brush_features:studioFeatures,
    code:moduleCode({layers:[{key:'fine',name:'转折',blend:'normal',opacity:1,ops:[colored],
      mask:{default:0,ops:[veil]}}]})}
  add('flat-mask','paint_image',flatMask)
  add('flat-limited','paint_image',{...fine,brush_features:studioFeatures,selection:paint.selection,
    code:moduleCode([ink])})
  add('flat-direct-limited','edit_image_doc',{operations:[outline],history:[],brush_features:studioFeatures,
    selection:{...paint.selection,input_id:'input'}})
  studioPaint('flat-color-bad',{layers:[{key:'t',name:'新',opacity:1,blend:'normal',ops:[ink],
    mask:{default:0,ops:[colored]}}]})
  studioEdit('flat-direct-bad',[{...outline,settings:{...outline.settings,aspect:0}}])
  const erase = { op:'erase',id:'photo',settings:{size:8},points:[{x:96,y:32}] }
  const fineEdit = (id,operations,selection) => add(id,'edit_image_doc',{operations,brush_features,history:[],selection,
    ...(operations.length>1 && {stroke_groups:[{first:0,last:operations.length-1}]})})
  add('fine','paint_image',fine)
  add('fine-anchored','paint_image',fineAnchored)
  add('fine-radius','paint_image',{ ...fine, layer_id:undefined, code:at(512,20) })
  fineEdit('fine-direct',[fineBrush])
  const softPreset = {id:'round-soft',version:2}
  add('fine-soft','paint_image',{...fine,code:moduleCode([{...fullWidth,brush:'soft'}])})
  fineEdit('fine-soft-direct',[{...fineBrush,settings:{...fineBrush.settings,preset:softPreset}}])
  fineEdit('fine-soft-override',[{...fineBrush,settings:{...fineBrush.settings,preset:softPreset,hardness:100}}])
  fineEdit('fine-end-zero',[{...fineBrush,samples:[{x:96,y:32},{x:544,y:32},{x:544,y:32,pressure:0}]}])
  add('fine-soft-context','edit_image_doc',{brush_features,operations:[{...fineBrush,settings:undefined}],
    history:[{op:'set_context',tool:'brush',brush:{size:40,preset:softPreset,pressureSize:true}}]})
  fineEdit('fine-group',[fineBrush,erase,fineBrush])
  fineEdit('fine-bad-last',[fineBrush,{...erase,dynamics:{min_width_px:9}}])
  fineEdit('fine-no-path',[fineBrush,{...erase,points:undefined}])
  const fineLimited = { ...fine, selection:paint.selection,
    code: moduleCode(Array(2).fill({...fullWidth,opacity:.6})) }
  add('fine-limited','paint_image',fineLimited)
  fineEdit('fine-direct-limited',Array(2).fill({...fineBrush,settings:{...fineBrush.settings,opacity:60}}),
    {...paint.selection,input_id:'input'})
  const fineMixed = { ...fine, code:`export default ()=>[
    {op:'stroke',brush:'soft',color:0xffaa00,opacity:.8,radius:9,points:[[411,21,.5],[512,30,1]]},
    {op:'stroke',brush:'soft',color:0x336699,opacity:1,flow:.8,width_px:1,
      points:[[480,50],[513,27],[540,3]],dynamics:{width:[[0,0],[.5,40],[1,0]]}},
    {op:'fill',color:0x334455,opacity:.2},
    {op:'stroke',brush:'hard',color:0xff22aa,opacity:.7,width_px:.5,
      points:[[511,3],[513,58]],dynamics:{opacity:[[0,.4],[1,.7]]}}]` }
  add('fine-mixed','paint_image',fineMixed)
  add('fine-bad-mask','paint_image',{...fine,layer_id:undefined,
    code:`export default ()=>({layers:[{key:'m',name:'m',blend:'normal',opacity:1,
      ops:[{op:'fill',color:0,opacity:1}],mask:{default:0,ops:[
        {op:'stroke',brush:'hard',color:0xffffff,opacity:.7,width_px:.5,points:[[511,3,2]]}]}}]})`})
  const dense = { ...fine, code:`export default ()=>Array.from({length:292},(_,i)=>({
    op:'stroke',brush:'hard',color:i%2?0xffffff:0x334455,opacity:.4,width_px:1,
    points:[[96,3.5+i%57],[544,3.5+i%57]]}))` }
  add('dense','paint_image',dense)
  add('studio-count','paint_image',{...fine,brush_features:studioFeatures,
    code:"export default ()=>Array(4097).fill({op:'fill',opacity:1,color:0})"})
  add('fine-repaint','edit_image_doc',{brush_features,repaint:{id:'photo',face:'image',mode:'single',params:{gain:1},
    targets:[{id:'photo',face:'image'}]}})
  add('no-output','paint_image',{ ...glow,code:glow.code.replace("color:0xfeab18,opacity:1","color:0xfeab18,opacity:0") })
  const target = { canvas_id:'canvas', document_node_id:'node', format:'png', width:40, height:30 }
  for (const view of ['mask','layer','composite']) add('inspect-'+view,'inspect_image',{ ...target, view,
    ...(view !== 'composite' && {layer_id:'photo'}), rect:{x:500,y:5,width:40,height:30} })
  add('zoom','inspect_image',{...target, view:'composite', width:80,height:60,rect:{x:500,y:5,width:40,height:30}})
  add('marked','inspect_image',{...target, view:'layer', layer_id:'photo', grid:true,measure:true, width:400,height:300,rect:{x:500,y:5,width:40,height:30}})
  add('ruler','inspect_image',{...target, view:'mask', layer_id:'photo', grid:true,measure:true, width:400,height:300,rect:{x:500,y:5,width:40,height:30}})
  // Erase the lower face entirely. Its old pixels must not show through the trial.
  for(const backdrop of ['composite','light','dark']) add('trial-'+backdrop,'inspect_image',{
    ...target,view:'composite',trial_id:'trial_erase',backdrop,brush_features:studioFeatures,
    trial_layers:[{...layer,mask:undefined,manifest_root_id:undefined,pixel_bounds:{x:0,y:0,width:0,height:0}}],
    rect:{x:500,y:5,width:40,height:30}})
  const group={...layer,id:'folder',kind:'group',manifest_root_id:undefined,pixel_bounds:{x:0,y:0,width:0,height:0},
    blend_mode:'pass_through',parent_id:null,mask:layer.mask}
  for(const backdrop of ['light','dark']) for(const id of ['group','dissolve']) {
    add('trial-'+id+'-'+backdrop,'inspect_image',{...target,view:'composite',trial_id:'trial_'+id,
      backdrop,brush_features:studioFeatures,
      trial_layers:id==='group'?[group]:[{...layer,blend_mode:'dissolve'}],
      rect:{x:500,y:5,width:40,height:30}})
  }
  add('webp','export_image',{...target,format:'webp',width:640,height:64,quality:92,mode:'new_node'})
  add('export','export_image',{...target,format:'jpeg',width:640,height:64,quality:92,matte_color:'#ffffff',mode:'new_node'})
  add('fallback','export_image',{...target,format:'webp',width:640,height:64,quality:91,mode:'new_node'})
  add('cipreview_local','refresh_preview',{})
  const expected = jobs.map(j => j.id)
  let upload, current, claims=0, idle=true
  const imports=[]
  page.on('request',req=>{if(idle && /creative-image\/(engine|workers|host\/execute)|scene-sandbox/.test(req.url())) imports.push(req.url())})
  page.on('pageerror', e => { errors.push(e.message); console.log(e.message) })
  const sandbox = new URL('../public/scene-sandbox/',import.meta.url)
  await page.route('**/scene-sandbox/sandbox.*.js',route=>route.fulfill({
    contentType:'text/javascript',body:readFileSync(new URL(route.request().url().split('/').pop(),sandbox))
  }))
  await page.route('**/scene-sandbox/sandbox.html',route=>route.fulfill({
    contentType:'text/html',body:readFileSync(new URL('sandbox.html',sandbox)),
    headers:{'Content-Security-Policy':readFileSync(new URL('csp.txt',sandbox),'utf8').trim().replaceAll('{origin}',new URL(base).origin)}
  }))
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
    if (path.endsWith('/paint-source')) {
      const q = new URL(req.url()).searchParams
      if (q.get('revision')!=='4' || q.get('layer_id')!=='photo' || q.get('face')!=='image') errors.push('wrong source')
      if(q.get('brush_features')!=='fine-v1,studio-v1,contour-v1') errors.push('missing repaint capability')
      const source = current === 'fine-repaint' ? fine : paint
      return send({...source,face:'image',output_key:'default',output_group_id:'one',clean:true,
        canvas:image.canvas,coverage_root_id:source.selection?.manifest_root_id,base:{x:0,y:0,manifest_root_id:'m',pixel_bounds:bounds}})
    }
    if (path.endsWith('/documents/doc')) return send(doc)
    if (path.endsWith('/revisions/3')) return send({revision:'3',view:{image:{...image,
      layers:[{...layer,offset_x:16,offset_y:5},image.layers[1]]}}})
    if (path.endsWith('/revisions/4') && current?.startsWith('trial-group-')) {
      return send({revision:'4',view:{image:{...image,layers:[{...group,mask:undefined},
        {...layer,parent_id:'folder',mask:undefined},{...image.layers[1],opacity:1}]}}})
    }
    if (path.endsWith('/revisions/4')) return send({revision:'4',view:{image}})
    if (path.endsWith('/image-manifests/batch-get')) return send({manifests})
    if (path.endsWith('/image-tiles/read-tickets')) return send({items:Object.keys(wires).map(tile_id=>({
      tile_id,url:base+'tile/'+tile_id,expires_at:'2099-01-01T00:00:00Z'}))})
    if (path.endsWith('/image-jobs')) return send({jobs:[]})
    if (path.endsWith('/scene-jobs/claim')) return route.fulfill({status:503,json:{error:{code:'unavailable',message:'测试场景不可用'}}})
    if (path.endsWith('/image-jobs/claim')) {
      if (req.postDataJSON().scope !== 'account' || 'canvas_id' in req.postDataJSON()) errors.push('claim scoped to the current canvas')
      if (idle) return send({job:null})
      if (req.postDataJSON().brush_features?.join() !== 'fine-v1,studio-v1,contour-v1') errors.push('missing brush feature')
      if (!req.postDataJSON().positioning) errors.push('missing positioning support')
      if (!['refresh_preview','paint_image'].every(k=>req.postDataJSON().kinds.includes(k))) errors.push('missing paint')
      claims++
      const job = jobs.shift() ?? null
      current = job?.id
      return send({job})
    }
    if (path.endsWith('/lease')) return send({lease_until:'2030-01-01T00:01:00Z'})
    if (path.includes('/image-jobs/') && path.endsWith('/complete')) {
      const body = req.postDataJSON()
      if (body.error && !['palette-mixed-empty','studio-count','flat-direct-bad','flat-color-bad','no-output','bad-tip','fine-bad-last','fine-no-path','fine-bad-mask'].includes(current)) errors.push([current,body.error])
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
  const empty = page.waitForResponse(r=>r.url().endsWith('/image-jobs/claim'))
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
    const {setAuthenticated} = await import('/src/auth/session.ts')
    setAuthenticated({access_token:'qa',expires_in:600,token_type:'Bearer'},{id:'local-image-jobs'})
    const {pageLauncher}=await import('/src/creative-scene/host/launcher.ts')
    const {currentAccount}=await import('/src/creative-canvas/editor/api.ts')
    window.jobHost=pageLauncher(currentAccount(),true)
    window.stopHost=window.jobHost.start()
  })
  await empty
  assert.deepEqual(imports,[])
  idle=false
  await page.evaluate(()=>window.jobHost.poke())
  // Claim and finish the first job without an open image editor.
  for(let i=0;i<100 && !Object.keys(replies).length;i++) await page.waitForTimeout(100)
  assert.ok(Object.keys(replies).length,'canvas can execute without the editor')
  await page.evaluate(async()=>{
    const {React,createRoot}=await import('/run-entry.js')
    await import('/src/creative-canvas/editor/workspace.css')
    const {default:Editor}=await import('/src/creative-image/ImageEditor.tsx')
    window.editorRoot=createRoot(document.querySelector('main'))
    window.editorRoot.render(React.createElement(Editor,{
      jobHost:window.jobHost,documentID:'doc',canvasID:'other-canvas',nodeID:'node',canvasNodes:[],onClose(){},
      documentNode:{metadata:{title:'Main'},document_summary:{image:{preview_revision:'5',preview_content_revision_id:'preview'}}}}))
  })
  await page.locator('[data-gpu-mode="webgpu"]').first().waitFor()
  for(let i=0;i<400 && claims<=expected.length;i++) await page.waitForTimeout(100)
  await page.evaluate(()=>window.stopHost())
  assert.deepEqual(errors,[])
  assert.deepEqual(Object.keys(replies),expected)
  assert.equal(replies.sample.result.sample,'#204080')
  assert.deepEqual(replies['palette-empty-1'].result,{operations:[],sample_colors:[null]})
  assert.deepEqual(replies['palette-empty-3'].result,{operations:[],sample_colors:[null,'#204080',null]})
  assert.deepEqual(replies.selection.result.selection,{empty:false,bounds:select.rect,centroid:{x:517.5,y:28.5}})
  assert.equal(replies.rotate.result.transform_source.manifest_root_id,'m')
  assert.ok(replies.rotate.result.mask.manifest_root_id)
  assert.deepEqual(replies.crop.result.operations.map(o=>o.op),['resize_canvas','set_mask_pixels','set_layer_pixels','set_layer_pixels'])
  assert.deepEqual(replies.merge.result.operations[0].ids,['photo','other'])
  assert.equal(replies.mask.result.operations[0].mask.default_fill,'black')
  for(const id of ['brush','erase','dodge','burn']) assert.equal(hashes.filter(([k])=>k===id).length,2,id)
  assert.equal(replies.neutral.result.operations[1].id,'neutral')
  verifyEditCases(replies, candidates, hashes)
  assert.deepEqual(replies.context.result.selection,{empty:true})
  assert.deepEqual(replies.maskSelect.result.selection.bounds,bounds)
  assert.equal(replies.maskInvert.result.operations[0].op,'set_mask_pixels')
  assert.equal(replies.place.result.operations[0].layers[0].pixel_bounds.width,48)
  assert.equal(replies.cropSafe.result.operations.length,1)
  for(const id of ['ellipse','lasso']) assert.equal(replies[id].result.selection.empty,false)
  assert.match(replies['no-output'].error.message,/没有改变/)
  for (const id of ['large', 'maximum', 'direct-max']) assert.equal(hashes.filter(([k])=>k===id).length,2,id)
  assert.equal(replies['bad-tip'].error.code,'paint_radius')
  assert.equal(replies['bad-tip'].error.field,'ops[0].radius')
  assert.ok(!candidates.some(c=>c.id==='bad-tip'))
  assert.ok(!candidates.some(c=>c.id==='no-output'))
  assert.equal(replies.paint.result.layers[0].name,'原图')
  const hashFor = id => hashes.filter(([k])=>k===id).map(([,hash])=>hash)
  for (const [id,field] of [['fine-bad-last','operations[1].dynamics.min_width_px'],
    ['fine-no-path','operations[1].points'],['fine-bad-mask','layers[0].mask.ops[0].points[0]']]) {
    assert.equal(replies[id].error.field,field,id)
    assert.ok(!candidates.some(c=>c.id===id))
  }
  assert.equal(replies['fine-bad-mask'].error.code,'paint_pressure')
  assert.deepEqual(replies['studio-count'].error.usage,{used:4097,limit:4096})
  assert.equal(replies['studio-count'].error.code,'paint_operations')
  assert.equal(replies['studio-count'].error.field,'ops[4096]')
  assert.ok(!candidates.some(c=>c.id==='studio-count'))
  assert.equal(replies['fine-group'].result.operations.length,1)
  for (const [id,ref] of [['curve-fold','curve-raw'],['curve-clip','curve-clip-ref'],['curve-shift','curve-shift-ref']]) {
    assert.equal(hashFor(id).length,2,id)
    assert.deepEqual(hashFor(id),hashFor(ref),id)
  }
  assert.notDeepEqual(hashFor('curve-shift'),hashFor('curve-clip'))
  assert.ok(hashFor('liner').length>0)
  assert.deepEqual(hashFor('liner'),hashFor('liner-program'))
  assert.equal(hashFor('plume').length,2)
  for (const [id,reply] of Object.entries(replies)) {
    for (const field of ['brush_hints','brush_partial','shared_brushes']) {
      assert.ok(!(field in reply) && !(field in (reply.result ?? {})),id + ' emitted ' + field)
    }
  }
  const shades = [0,1,2,3].map(i=>hashFor('shades-'+i))
  assert.ok(shades.every(files=>files.length===2))
  assert.equal(new Set(shades.map(h=>JSON.stringify(h))).size,4)
  assert.equal(hashFor('flat-direct').length,2)
  assert.deepEqual(hashFor('flat-program'),hashFor('flat-direct'))
  assert.deepEqual(hashFor('flat-context'),hashFor('flat-direct'))
  assert.notDeepEqual(hashFor('flat-color'),hashFor('flat-program'))
  assert.equal(hashFor('flat-limited').length,2)
  assert.notDeepEqual(hashFor('flat-limited'),hashFor('flat-program'))
  assert.deepEqual(hashFor('flat-limited'),hashFor('flat-direct-limited'))
  assert.equal(replies['flat-color-bad'].error.field,'layers[0].mask.ops[0].dynamics.colors[0]')
  assert.equal(replies['flat-direct-bad'].error.field,'operations[0].settings.aspect')
  assert.ok(!candidates.some(c=>['flat-color-bad','flat-direct-bad'].includes(c.id)))
  assert.equal(hashFor('fine').length,2)
  assert.equal(hashFor('dense').length,2)
  assert.deepEqual(hashFor('fine-anchored'),hashFor('fine'))
  assert.deepEqual(hashFor('fine-direct'),hashFor('fine'))
  assert.notDeepEqual(hashFor('fine-soft'),hashFor('fine'))
  assert.deepEqual(hashFor('fine-soft-direct'),hashFor('fine-soft'))
  assert.deepEqual(hashFor('fine-soft-context'),hashFor('fine-soft'))
  assert.deepEqual(hashFor('fine-soft-override'),hashFor('fine'))
  assert.deepEqual(hashFor('fine-end-zero'),hashFor('fine'))
  assert.deepEqual(hashFor('fine-repaint'),hashFor('fine'))
  assert.deepEqual(hashFor('fine-radius'),hashFor('pixelref'))
  assert.deepEqual(hashFor('fine-limited'),hashFor('fine-direct-limited'))
  assert.ok(hashFor('anchored').length)
  assert.deepEqual(hashFor('anchored'),hashFor('pixelref'))
  assert.deepEqual(replies.anchored.result.layers[0].pixel_bounds,replies.pixelref.result.layers[0].pixel_bounds)
  assert.deepEqual(replies.glow.result.layers.map(l=>[l.key,l.blend,l.opacity,l.mask?.default]),
    [['glow','screen',0.65,0],['ray','overlay',1,undefined]])
  assert.deepEqual(candidates.filter(c=>c.id==='glow').map(c=>c.pixel_format),['rgba8','r8','rgba8'])
  for(const id of ['fill','limited','paint']) {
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
  const beforePreview = candidates.length
  const redraw = await page.evaluate(async ({paint,glow,image,anchored,manifests,dense,fineMixed,fineAnchored,fineMask,folded,flatMask})=>{
    const {repaint,renderRepaintPreview}=await import('/src/creative-image/host/repaint.ts')
    const {openImageDocument}=await import('/src/creative-image/session.ts')
    const {ImageCompositor}=await import('/src/creative-image/engine/compositor.ts')
    const {acquireSharedImageGpuDevice,releaseSharedImageGpuDevice}=await import('/src/creative-image/engine/device.ts')
    const {issueImageTileTickets}=await import('/src/creative-image/api.ts')
    const {session,pool}=openImageDocument('doc')
    const shared=acquireSharedImageGpuDevice()
    const signal=new AbortController().signal
    const gpu=new ImageCompositor({gpu:shared,pool,accountID:session.accountID,canvas:document.createElement('canvas'),
      resolveTickets:async ids=>new Map((await issueImageTileTickets([...ids],signal)).map(t=>[t.tile_id,t.url]))})
    const base={x:0,y:0}
    const outputs=[{key:'glow',layer_id:'photo',mask:true},{key:'ray',layer_id:'other',mask:false}]
    const single={...paint,face:'image',output_key:'default',output_group_id:'one',clean:true,
      canvas:image.canvas,coverage_root_id:'mask',base:{...base,manifest_root_id:'m',pixel_bounds:image.layers[0].pixel_bounds}}
    const group={...glow,output_group_id:'pair',outputs,clean:true,canvas:image.canvas,base}
    const pair=[{...group,layer_id:'photo',face:'image',output_key:'glow'},
      {...group,layer_id:'photo',face:'mask',output_key:'glow',base:{...base,default:0}},
      {...group,layer_id:'other',face:'image',output_key:'ray'}]
    const run=async(sources,gain,mode)=>{
      const ops=await repaint({session,pool,gpu,signal,device:shared.device,sources,params:{gain},state:image,mode})
      try {
        const before=new Set(gpu.imported.keys())
        // Interrupt after imports are registered. Only the candidate may be released.
        const interrupted = new AbortController()
        const broken = Object.create(gpu)
        let acquired = false
        broken.renderPreviewRGBA = async () => {
          acquired = [...gpu.imported.keys()].some(id=>!before.has(id))
          interrupted.abort()
          interrupted.signal.throwIfAborted()
        }
        try { await renderRepaintPreview(session,broken,image,ops,interrupted.signal) }
        catch (error) { if (error.name!=='AbortError') throw error }
        if (!acquired || gpu.imported.size !== before.size) throw Error('interrupted preview leaked imports')
        const frame=await renderRepaintPreview(session,gpu,image,ops,signal)
        if(!frame.width || [...gpu.imported.keys()].some(id=>!before.has(id))) throw Error('repaint import retained')
        const manifests=await session.pixelsForRead([],()=>{})
        return {copies:ops.map(o=>o.new_layer_id),hashes:ops.map(o=>manifests.get(o.manifest_root_id).tiles
          .map(t=>t.tile_id.split('/')[0].split('-').at(-1)))}
      } finally {session.discardStaged(ops)}
    }
    try {
      for(const id of ['m','mask']) session.registerManifest(id,manifests[id])
      const {sample}=await import('/src/creative-image/host/paint.ts')
      const source={...image.layers[0],order:2,manifest_root_id:undefined,mask:undefined,
        pixel_bounds:{x:0,y:0,width:0,height:0}}
      const groupLayer={...source,id:'group',kind:'group'}
      const adjustment={...source,id:'adjustment',kind:'adjustment',order:3,
        adjustment:{type:'invert',version:1,settings:{}}}
      const state={...image,layers:[...image.layers,groupLayer,adjustment]}
      const sampleAt=(id)=>sample({session,gpu,signal,state,job:{revision:'5'}},{x:10,y:20,id,face:'image'})
      const composite=await sampleAt()
      if(await sampleAt('group')!==composite || await sampleAt('adjustment')!==composite ||
        await sampleAt('photo')===composite) throw Error('sample scope mismatch')
      // Exercise actual delegated discovery and the second pass, with only
      // the uncontested pixel selected. The other pixel has a manual change.
      const {preparePixelReview}=await import('/src/creative-image/state/pixelReviewSession.ts')
      const {applySelection}=await import('/src/creative-image/state/selection.ts')
      const size={width:2,height:1}
      const data={b:[0,0],h:[90,0],p:[60,220]}
      const tiles=new Map(Object.keys(data).map(id=>[id,{bounds:{x:0,y:0,...size},tile_edge:512,
        pixel_format:'r8',tiles:[{tx:0,ty:0,tile_id:id}]}]))
      const pixel={base:'b',head:'h',proposal:'p',default:0,format:'r8',historyComplete:true,
        intermediate:[],protections:[],offset_x:0,offset_y:0}
      const review=await preparePixelReview({pixel,delegate:true,manifests:tiles,
        selection:applySelection(null,size,{type:'mask',op:'replace',background:0,
          tiles:[{...size,x:0,y:0,pixels:Uint8Array.of(0,128)}]}),
        state:{canvas:size,layers:[{id:'a',mask:{}}]},binding:{account:session.accountID,layerID:'a',face:'mask'},
        pool:{fetchAndDecodeTile:async(_,o)=>({pixels:new Uint8Array(data[o.cleanCache.tileID])}),
          resolvePixels:pool.resolvePixels.bind(pool),encodeTile:pool.encodeTile.bind(pool),decodeTile:pool.decodeTile.bind(pool)}},signal)
      const result=await review.preview()
      const previewPixels=await [...result.blocks.values()][0].block.loadPreview()
      if(review.mask.selected().length!==1 || previewPixels[0]!==90 || previewPixels[1]!==110)
        throw Error('unexpected delegated coverage')
      const anchoredAgain=await run([{...anchored,face:'image',layer_id:'photo',output_key:'default',
        output_group_id:'anchored',clean:true,canvas:image.canvas,base}],1,'single')
      const replay = source => run([{...single,...source,coverage_root_id:undefined}],1,'single')
      const fineAgain = await replay(fineAnchored)
      const foldSource = {...single,...folded,coverage_root_id:undefined}
      const alteredFold = await run([foldSource],.4,'single')
      const restoredFold = await replay({...folded,brush_features:['studio-v1','fine-v1']})
      const masked = {...fineMask,layer_id:'photo',output_group_id:'masked',output_key:'fine',
        outputs:[{key:'fine',layer_id:'photo',mask:true}],canvas:image.canvas,clean:true}
      const finePair = [{...masked,face:'image',base},{...masked,face:'mask',base:{...base,default:0}}]
      const maskedAgain = await run(finePair,1,'group')
      const flatPair = finePair.map(face=>({...face,code:flatMask.code,brush_features:flatMask.brush_features}))
      const flatAgain = await run(flatPair,1,'group')
      const mixedGroup = [flatPair[0],{...flatPair[1],brush_features:['fine-v1']}]
      let mixedAccepted = false
      try { await run(mixedGroup,1,'group'); mixedAccepted = true } catch { /* incompatible definitions */ }
      if(mixedAccepted)throw Error('mixed group definitions')
      const {drawingInput}=await import('/src/creative-image/host/codePainting.ts')
      for (const patch of [{version:4},{brush_features:[]},{brush_features:['unsupported']},
        {brush_features:['studio-v1']},{brush_features:['fine-v1','fine-v1']},
        {brush_features:undefined},{brushes:paint.brushes},{layout:null}]) {
        let rejected = false
        try { drawingInput({...fineAnchored,...patch},image.canvas) } catch { rejected = true }
        if (!rejected) throw Error('accepted an unsupported program source')
      }
      const {BrushEngine,BrushStroke}=await import('/src/creative-image/engine/brush.ts')
      const read = BrushStroke.prototype.read
      let batchReads = 0
      try {
        BrushStroke.prototype.read = function (...args) {
          batchReads++
          return read.apply(this,args)
        }
        await replay(dense)
        if (batchReads !== 2) throw Error('expected one read per dense tile, saw '+batchReads)
      } finally { BrushStroke.prototype.read = read }
      const batch = BrushEngine.prototype.batch
      // A deliberately slow reference reads RGBA8 after every stroke, including
      // each shifted and overlapping line. Compare complete per-tile raw hashes.
      const sequential = []
      let reads = 0
      try {
        BrushEngine.prototype.batch = async function (tile, steps, ready) {
          let pixels = tile.pixels
          for (const step of steps) {
            pixels = await batch.call(this,{...tile,pixels},[step],ready)
            reads++
          }
          return pixels
        }
        sequential.push((await replay(dense)).hashes)
        if (reads !== 292*2) throw Error('expected all 292 lines in both blocks, saw '+reads)
        sequential.push((await replay(fineMixed)).hashes)
        sequential.push((await run(finePair,1,'group')).hashes)
      } finally { BrushEngine.prototype.batch = batch }
      const changed=await run([single],0.4,'single')
      const restored=await run([single],1,'single')
      const layers=await run(pair,1,'group')
      pair[1].clean=false
      let protectedMask=false
      try { await run(pair,1,'group') } catch { protectedMask=true }
      return {flatAgain,alteredFold,restoredFold,fineAgain,maskedAgain,sequential,anchoredAgain,changed,restored,layers,protectedMask,copy:await run(pair,1,'copy')}
    } finally {gpu.dispose();releaseSharedImageGpuDevice(shared)}
  },{paint,glow,image,anchored,manifests,dense,fineMixed,fineAnchored,fineMask,folded,flatMask})
  const published = id=>candidates.filter(c=>c.id===id).map(c=>c.put.map(t=>t.tile_id))
  assert.notDeepEqual(redraw.alteredFold.hashes,published('curve-fold'))
  assert.deepEqual(redraw.restoredFold.hashes,published('curve-fold'))
  assert.deepEqual(redraw.fineAgain.hashes,published('fine'))
  assert.deepEqual(redraw.maskedAgain.hashes,published('fine-mask'))
  assert.equal(published('flat-mask').length,2)
  assert.deepEqual(redraw.flatAgain.hashes,published('flat-mask'))
  assert.deepEqual(redraw.sequential,[published('dense'),published('fine-mixed'),published('fine-mask')])
  assert.deepEqual(published('repaint'),published('paint'))
  assert.deepEqual(Object.keys(replies.repaint.result.faces[0]).sort(),['face','id','manifest_root_id','pixel_bounds'])
  assert.notDeepEqual(redraw.changed.hashes,redraw.restored.hashes)
  assert.deepEqual(redraw.restored.hashes,published('paint'))
  assert.deepEqual(redraw.layers.hashes,published('glow'))
  assert.deepEqual(redraw.anchoredAgain.hashes,published('anchored'))
  assert.deepEqual(redraw.copy.hashes,redraw.layers.hashes)
  assert.ok(redraw.protectedMask)
  assert.equal(redraw.copy.copies[0],redraw.copy.copies[1])
  assert.notEqual(redraw.copy.copies[0],redraw.copy.copies[2])
  assert.equal(candidates.length,beforePreview)
  const preview = uploads.filter(u=>u.target.image_preview)
  assert.equal(preview.length,1)
  assert.deepEqual(preview[0].target.image_preview,{document_id:'doc',rendered_revision:'4'})
  assert.equal(decodeAndVerifyPng(new Uint8Array(preview[0].bytes)).width,640)
  assert.deepEqual(Object.keys(replies.cipreview_local.result),['upload_id'])
  const inspected = uploads.filter(u=>u.target.image_export?.job_kind==='inspect_image')
  assert.equal(inspected.length,13)
  const trial=inspected.slice(6).map(u=>decodeAndVerifyPng(new Uint8Array(u.bytes)).rgba)
  assert.ok(trial[0].every((v,i)=>Math.abs(v-[32,64,128,128][i%4])<=1))
  for(const [i,base] of [[1,240],[2,20]]) assert.ok(trial[i].every((v,k)=>v===(k%4===3?255:base)))
  for(const [i,base] of [[3,240],[5,20]]) {
    // Both silhouettes have a uniform mask at 127. The unrelated opaque
    // sibling and dissolve's per-pixel threshold must not reach the matte.
    for(const k of [i,i+1]) assert.ok(trial[k].every((v,j)=>Math.abs(v-(j%4===3?255:
      ([32,64,128][j%4]*127+base*128)/255))<=1),'isolated trial '+k)
  }
  for (const id of ['marked','ruler']) {
    assert.deepEqual(replies[id].result.measurement,{empty:false,bounds:{x:500,y:5,width:40,height:30},centroid:{x:520,y:20}})
  }
  const grid=decodeAndVerifyPng(new Uint8Array(inspected[5].bytes))
  assert.equal(grid.width,400)
  assert.equal(grid.height,300)
  const v=(x,y)=>grid.rgba[(y*400+x)*4]
  assert.equal(v(56,48),127)
  assert.ok(v(200,80)!==127 || v(199,80)!==127)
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
    assert.equal(JSON.stringify(body.result ?? {}).includes('local-'),false)
  }
  await page.evaluate(async()=>{
    window.editorRoot.unmount()
    const {React,createRoot}=await import('/run-entry.js')
    const {LayeredImageCard}=await import('/src/creative-canvas/editor/LayeredImageCard.tsx')
    const {onCanvasInvalidate}=await import('/src/creative-canvas/editor/canvasEvents.ts')
    window.retries=[]
    onCanvasInvalidate(event=>{if(event?.retryPreview) window.retries.push(event.retryPreview)})
    const card=createRoot(document.querySelector('main'))
    window.drawCard=(revision,failed)=>card.render(React.createElement(LayeredImageCard,{node:{
      data:{document_id:'doc'},metadata:{title:'旧预览'},status:{content_state:'available'},document_summary:{image:{
        width:640,height:64,layer_count:2,preview_content_revision_id:'preview',
        preview_revision:revision,preview_target_revision:'9007199254740993',preview_failed:failed}}}}))
    window.drawCard('9007199254740992',false)
  })
  const card=page.getByRole('group',{name:'图像文档'})
  await card.getByText('预览更新中').waitFor()
  await card.locator('img').waitFor()
  await page.evaluate(()=>window.drawCard('9007199254740992',true))
  await card.getByRole('button',{name:'重试更新预览'}).click()
  assert.deepEqual(await page.evaluate(()=>window.retries),[{documentID:'doc',revision:'9007199254740993'}])
  await page.evaluate(()=>window.drawCard('9007199254740993',false))
  await card.locator('.cc-preview-wait').waitFor({state:'detached'})
  assert.equal(await card.locator('img').count(),1)

  const lost = await page.evaluate(async()=>{
    const {acquireSharedImageGpuDevice,releaseSharedImageGpuDevice}=await import('/src/creative-image/engine/device.ts')
    const {pageImages}=await import('/src/creative-image/host/pageJobs.ts')
    const {currentAccount}=await import('/src/creative-canvas/editor/api.ts')
    const {backgroundTicker}=await import('/src/creative-scene/host/ticker.ts')
    const gpu=acquireSharedImageGpuDevice()
    const host=pageImages(currentAccount(),backgroundTicker())
    const job={id:'lost',kind:'refresh_preview',canvas_id:'canvas',document_id:'doc',revision:'4',generation:1,input:{}}
    let calls=0
    const result=host.run(job,()=>++calls>3).then(()=>false,err=>err.name==='AbortError')
    for(let i=0; i<100 && calls<5; i++) await new Promise(resolve=>setTimeout(resolve,20))
    gpu.simulateDeviceLossForTest()
    const aborted=await result
    releaseSharedImageGpuDevice(gpu)
    return {calls,aborted}
  })
  assert.ok(lost.calls>=5 && lost.aborted,JSON.stringify(lost))
  assert.equal(Object.keys(replies).length,expected.length)
  assert.equal(uploads.length,17)
  assert.deepEqual(errors,[])
  console.log('空闲无引擎请求、场景故障隔离、关窗预览、手绘让行与设备丢失释放通过',lost)
  console.log('WebGPU online jobs:',expected.length,'completed,',candidates.length,'candidate manifests,',uploads.length,'media uploads')
} finally {
  await browser?.close()
  await server.close()
}
