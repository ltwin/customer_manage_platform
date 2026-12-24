import assert from 'node:assert/strict'

// Compare actual staged RGBA, not the number of subdivisions. Endpoints,
// stroke order and the artistic intent stay fixed between equivalent inputs.
export async function verifyPaintInvariants(page) {
  const report = await page.evaluate(async () => {
    const { paintRaster, blankLayer } = await import('/src/creative-image/host/paintRaster.ts')
    const { PaintBudget } = await import('/src/creative-scene/sandbox/paintBudget.ts')
    const { validatePaintOutput } = await import('/src/creative-scene/sandbox/paintProtocol.ts')
    const { strokeColor } = await import('/src/creative-image/state/brush.ts')
    const device = await (await navigator.gpu.requestAdapter()).requestDevice()
    const { default:code } = await import('/src/creative-image/engine/shaders/brush.wgsl?raw')
    const info = await device.createShaderModule({code}).getCompilationInfo()
    for (const m of info.messages) if (m.type==='error') throw Error(m.lineNum+': '+m.message)
    const errors = []
    device.addEventListener('uncapturederror', e => errors.push(e.error.message))
    const brushes = ['soft','hard'].map(id => ({id,version:2,spacing:25,hardness:id==='soft'?0:100}))
    const features = ['fine-v1','studio-v1','contour-v1']
    const render = async (ops, size=128) => {
      const canvas = {width:size,height:size}
      validatePaintOutput(ops,{...canvas,brush_features:features},2)
      const budget = new PaintBudget(canvas)
      let area = 0
      const reserve = budget.reserveHalo.bind(budget)
      budget.reserveHalo = (r,path) => { area=Math.max(area,r.width*r.height); reserve(r,path) }
      const out = size<=512 ? new Uint8Array(size*size*4) : undefined
      const session = {
        pixelsForRead:async()=>new Map(),
        stagePixels:async (bounds,tiles)=>{
          if(out) for(const b of tiles) for(let j=0;j<b.height;j++) {
            out.set(b.pixels.subarray(j*b.width*4,(j+1)*b.width*4),
              4*((b.ty*512+bounds.y+j)*size+b.tx*512+bounds.x))
          }
          return 'local'
        }
      }
      const r={session,device,gpu:{},ready:async()=>{},brushes,canvas,contour:true,budget,
        selection:null,signal:new AbortController().signal}
      const op=await paintRaster(r,blankLayer('test'),false,ops,'')
      return {alpha:out?.filter((_,i)=>i%4===3),rgba:out,staged:!!op,area}
    }
    const pen = {op:'stroke',color:0x4499ff,brush:'hard',opacity:1,width_px:56,
      points:[[20,20],[60,60],[100,60]]}
    const flat = {...pen,width_px:44,points:[[35.6,96.3],[68.2,31.7],[95.3,95.9]],
      aspect:.12,angle_deg:37,follow:true}
    const deltas = {}
    try {
      for(const [key,brush] of [['round',pen],['soft',{...pen,brush:'soft'}],['flat',flat],
        ['turn',{...flat,dynamics:{angle_deg:[[0,37],[1,45]]}}],
        ['aspect',{...flat,dynamics:{aspect:[[0,.12],[1,.21]]}}],
        ['taper',{...pen,dynamics:{start_px:15,end_px:32,width:[[0,37],[1,19]]}}],
      ]) {
        const {alpha:base}=await render([brush])
        const tracks = {
          color:{colors:[[0,0],[.4,0x666666],[1,0xffffff]]},
          opacity:{opacity:[[0,1],[.4,1],[1,1]]},
          width:{width:[[0,brush.width_px],[.4,brush.width_px],[1,brush.width_px]]},
          // Enough knots to span multiple passes if mistaken for geometry.
          dense:{colors:Array.from({length:52},(_,i)=>[i/51,i*5*0x010101])},
        }
        if (key==='flat') for (const [name,value] of Object.entries({aspect:.12,angle_deg:37}))
          tracks[name]={[name]:[[0,value],[1,value]]}
        if (brush.aspect) tracks.hardness={hardness:[[0,1],[.43,1],[1,1]]}
        for (const [name,track] of Object.entries(tracks)) {
          if (brush.dynamics?.[name]) continue
          const {alpha}=await render([{...brush,dynamics:{...brush.dynamics,...track}}])
          deltas[key+'/'+name]=alpha.reduce((worst,v,i)=>Math.max(worst,Math.abs(v-base[i])),0)
        }
      }
      // Grow then reuse the color buffer. Include non-uniform Hermite
      // stops, constant extensions, interleaved plain ink and many passes.
      const stops=[[.1,0x202aff],[.21,0xe15080],[.57,0xf73430],[.79,0x112238],[1,0xaa0020]]
      const tracks=[
        {colors:[[.5,0xff8070]]},
        {colors:Array.from({length:1025},(_,i)=>[i/1024,(i*17839)&0xffffff])},
        undefined,
        {colors:stops,interpolation:'smooth'},
        {colors:stops,interpolation:'linear'},
      ]
      const bands=tracks.map((dynamics,row)=>({...pen,width_px:6,
        points:Array.from({length:113},(_,i)=>[8.5+i,10.5+row*20]),...(dynamics && {dynamics})}))
      const {rgba}=await render(bands)
      let worstChannel=0
      for (const [row,d] of tracks.entries()) for(let x=0;x<=112;x++) {
        const expected=d?strokeColor(d.colors,x/112,d.interpolation==='smooth'):[68,153,255]
        const p=((10+row*20)*128+x+8)*4
        if (rgba[p+3]!==255) throw Error('broken color band '+row+' at '+x)
        for(let c=0;c<3;c++)worstChannel=Math.max(worstChannel,Math.abs(rgba[p+c]-Math.round(expected[c])))
      }
      const stroke = {op:'stroke',brush:'hard',opacity:1,width_px:8,points:[[31,64],[88,64]]}
      const clean = []
      for(const color of [0,0xff0033]) {
        const {staged}=await render([{...stroke,color},{...stroke,op:'erase',width_px:30}])
        clean.push(staged)
      }
      const blur={op:'soften',brush:'hard',width_px:8,opacity:.16,blur_px:16}
      const edge = async (offset,vertical) => {
        // Two distinct source grids hold the same white canvas with black
        // off-canvas pixels. No write or filtering may cross its boundary.
        const canvas=vertical?{width:32,height:128}:{width:128,height:32}
        const length=680
        const layer=blankLayer('edge')
        layer.manifest_root_id='src'
        if(vertical)layer.offset_y=offset
        else layer.offset_x=offset
        const bounds=layer.pixel_bounds={x:0,y:0,...canvas,[vertical?'height':'width']:length}
        const tiles=[0,1].map(n=>({tx:vertical?0:n,ty:vertical?n:0,tile_id:String(n)}))
        const manifests=new Map([['src',{bounds,tile_edge:512,pixel_format:'rgba8',tiles}]])
        const readRawTile=async id=>{
          const start=Number(id)*512, span=Math.min(512,length-start)
          const pixels=Uint8Array.from({length:32*span*4},(_,i)=>{
            const v=offset+start+(vertical?Math.floor(i/128):Math.floor(i/4)%span)
            return i%4===3 || (v>=0 && v<128) ? 255 : 0
          })
          return {pixels,format:'rgba8'}
        }
        const session={pixelsForRead:async()=>manifests,stagePatch:async()=> 'unexpected patch'}
        const r={session,device,gpu:{readRawTile},ready:async()=>{},brushes,canvas,contour:true,selection:null,
          budget:new PaintBudget(canvas),signal:new AbortController().signal}
        const points=vertical?[[16,1],[16,127]]:[[1,16],[127,16]]
        return !!await paintRaster(r,layer,false,[{...blur,width_px:16,blur_px:5,opacity:1,points}],'')
      }
      const seams=[]
      for (const v of [false,true]) for(const offset of [-513,-512,-511,-385,-384,-383]) {
        if(await edge(offset,v))seams.push([v,offset])
      }
      const taps=Array.from({length:100},(_,i)=>({...blur,points:[[2048+i%10*4,2048+Math.floor(i/10)*4]]}))
      const cluster=await render([{...stroke,color:0x112233,points:[[2048,2048]]},...taps],4096)
      return {deltas,worstChannel,clean,seams,cluster,errors}
    } finally { device.destroy() }
  })
  console.log('Brush invariants',report)
  assert.deepEqual(report.errors,[])
  assert.ok(report.worstChannel<=1,'color stop interpolation changed by '+report.worstChannel)
  assert.deepEqual(report.clean,[false,false])
  assert.deepEqual(report.seams,[])
  assert.ok(report.cluster.staged && report.cluster.area>0 && report.cluster.area<=78*78)
  for(const [k,n] of Object.entries(report.deltas))assert.ok(n<=1,k+' delta '+n)
  await verifyPaintCoverage(page)
}

// Measure the actual composite, not just the image and mask independently.
async function verifyPaintCoverage(page) {
  const results = await page.evaluate(async()=>{
    const {paintImage}=await import('/src/creative-image/host/codePainting.ts')
    const {blankLayer}=await import('/src/creative-image/host/paintRaster.ts')
    const {ImageGpuDevice}=await import('/src/creative-image/engine/device.ts')
    const {ImageCompositor}=await import('/src/creative-image/engine/compositor.ts')
    const {TileWorkerPool}=await import('/src/creative-image/workers/pool.ts')
    const {toCompositorScene}=await import('/src/creative-image/engine/renderEdits.ts')
    const gpu=new ImageGpuDevice(),pool=new TileWorkerPool(1)
    const {device}=await gpu.initialize('low')
    pool.bumpDeviceEpoch(gpu.deviceEpoch)
    const engine=new ImageCompositor({gpu,pool,accountID:'test',canvas:document.createElement('canvas'),
      resolveTickets:()=>{throw Error('test images never require downloads')}})
    const canvas={width:128,height:128}
    const bounds={...canvas,x:0,y:0}
    const limits=Uint8Array.from({length:128*128},(_,i)=>Math.max(0,Math.min(255,(i%128-32)*4)))
    const manifests=new Map(),fields=new Map()
    function seed(id,format,pixels,area) {
      engine.putLocalTilePixels(id,pixels,area.width,area.height,format)
      manifests.set(id,{bounds:area,tile_edge:512,pixel_format:format,tiles:[{tx:0,ty:0,tile_id:id}]})
      fields.set(id,pixels)
      return id
    }
    const stage=format=>async(b,tiles)=>seed(crypto.randomUUID(),format,tiles[0].pixels,b)
    let layers,epoch=0
    const session={manifests,pixelsForRead:async()=>manifests,stagePixels:stage('rgba8'),stageMask:stage('r8'),
      stagePatch:async(_,tiles)=>stage('rgba8')(bounds,tiles),publish:async ops=>{layers=ops[0].layers;return ops}}
    const features=['fine-v1','studio-v1','contour-v1']
    const brushes=['soft','hard'].map(id=>({id,version:2,spacing:25,hardness:id==='soft'?0:100}))
    const run=async(output,target,limited=true,brush_features=features)=>{
      const input={code:'export default ()=>('+JSON.stringify(output)+')',version:3,brush_features,
        seed:1,rng_version:1,brushes,params_schema:{},params:{},layer_id:target?.id,
        selection:limited?{usage:'limited',layer_id:'base',face:'image',manifest_root_id:'limit'}:undefined}
      await paintImage({job:{input},state:{canvas,layers:target?[target]:[]},gpu:engine,device,pool,
        signal:AbortSignal.timeout(12000),session,ready:async()=>{}})
      return engine.readbackCompositedBand(toCompositorScene({canvas,layers},manifests,++epoch,null),0,128,128,128)
    }
    try {
      seed('limit','r8',limits,bounds)
      const ink={op:'stroke',color:0xffffff,brush:'hard',opacity:1,width_px:56,points:[[0,64],[128,64]]}
      const paired=(background,value=0xffffff)=>({layers:[{key:'ink',name:'test',blend:'normal',opacity:1,
        ops:[ink],mask:{default:background,ops:[{...ink,color:value}]}}]})
      const ref=await run([ink]),black=await run(paired(0)),white=await run(paired(255))
      const gray=await run(paired(0,0x808080))
      const previous=await run(paired(0),null,true,features.slice(0,2))
      const raw=Uint8Array.from({length:128*128*4},(_,i)=>i%4===3?limits[i>>2]:i%4===0 && (i>>2)%128>64?255:0)
      const original={...blankLayer('base'),locked_transparency:true,pixel_bounds:bounds,
        manifest_root_id:seed('frozen','rgba8',raw,bounds)}
      const {color:_color,...tip}=ink
      const soften={...tip,op:'soften',blur_px:5}
      const locked=[]
      for (const limited of [false,true]) {
        await run([soften],original,limited)
        const out=fields.get(layers[0].manifest_root_id)
        locked.push({changed:out.some((v,i)=>v!==raw[i]),alpha:out.every((v,i)=>i%4!==3 || v===raw[i]),
          protected:out.every((v,i)=>limits[i>>2] || v===raw[i])})
      }
      let failed
      try {await run([ink,{...tip,op:'erase'}],original)}catch(e){failed=[e.reason,e.field]}
      const mid=4*(64*128+64)+3
      return {locked,failed,counts:[ref,black,white,gray,previous].map(a=>a[mid]),
        same:ref.every((v,i)=>v===black[i] && v===white[i])}
    } finally {engine.dispose();pool.dispose();gpu.dispose()}
  })
  console.log('Paired mask and alpha lock',results)
  assert.deepEqual(results.counts,[128,128,128,64,64])
  assert.equal(results.same,true)
  for (const v of results.locked)assert.deepEqual(v,{changed:true,alpha:true,protected:true})
  assert.deepEqual(results.failed,['erase_locked','ops[1]'])
}
