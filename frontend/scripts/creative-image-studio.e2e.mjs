// Synthetic swatches only. Run after npm run build:sandbox.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { verifyPaintInvariants } from './creative-image-paint-invariants.mjs'

// Independent scalar reference: intersect a dense set of stamps with a
// supersampled pixel grid. No production path, coverage or angle utilities.
function reference(points, radius, aspect, degrees, follow, size) {
  const scale = 12, width = size * scale
  const mask = new Uint8Array(width * width)
  function stamp(x,y,angle){
    const cos=Math.cos(angle), sin=Math.sin(angle)
    for(let j=Math.floor((y-radius)*scale);j<(y+radius)*scale;j++){
      for(let i=Math.floor((x-radius)*scale);i<(x+radius)*scale;i++){
        const k=j*width+i
        if(mask[k]) continue
        const dx=(i+.5)/scale-x,dy=(j+.5)/scale-y
        if((cos*dx+sin*dy)**2+((cos*dy-sin*dx)/aspect)**2<=radius**2) mask[k]=1
      }
    }
  }
  const angle=degrees*Math.PI/180
  if(points.length===1)stamp(...points[0],angle)
  let previous
  for(let i=1;i<points.length;i++){
    const [x,y]=points[i-1],dx=points[i][0]-x,dy=points[i][1]-y
    const next=angle+(follow?Math.atan2(dy,dx):0)
    if(previous!==undefined) {
      let turn=next-previous
      while(turn>Math.PI/2)turn-=Math.PI
      while(turn<=-Math.PI/2)turn+=Math.PI
      for(let j=1;j<160;j++)stamp(x,y,previous+turn*j/160)
    }
    const count=Math.ceil(Math.hypot(dx,dy)*40)
    for(let j=0;j<=count;j++)stamp(x+dx*j/count,y+dy*j/count,next)
    previous=next
  }
  const alpha=new Float64Array(size*size)
  for(let y=0;y<width;y++)for(let x=0;x<width;x++)
    alpha[Math.floor(y/scale)*size+Math.floor(x/scale)]+=mask[y*width+x]/(scale*scale)
  return alpha
}
const size=64
const cases=[
  ['shallow',[[20.5,26.5],[31.5,26.5],[40.48794046299167,30.883711467890777]],20,.25,90,true],
  ['shallow-reversed',[[40.48794046299167,30.883711467890777],[31.5,26.5],[20.5,26.5]],20,.25,90,true],
  ['tap',[[31.5,32.5]],10,.25,30,false],
  ['line',[[15,32],[49,32]],9,.25,28,false],
  ['half',[[12,32.5],[52,32.5]],5,.05,0,false],
  ['bend',[[13,42],[35,18],[51,42]],8,.28,42,true],
  ['vertical',[[28.25,30.75]],12,.13,78,false],
  ['right',[[17,48],[17,16],[50,16]],9,.32,60,true],
  ['forward',[[11,46],[24,17],[51,18]],9,.16,35,true],
  ['acute',[[12,40],[52,20],[16,24]],9,.16,160,true],
  ['reverse',[[12,32],[48,32],[13,33]],8,.22,70,true],
]
const refs=cases.map(([,points,r,a,deg,follow])=>reference(points,r,a,deg,follow,size))
const server=await createServer({configFile:false,cacheDir:'node_modules/.vite-brush-studio',
  server:{host:'127.0.0.1',port:0,hmr:false},optimizeDeps:{noDiscovery:true}})
let browser
try {
  await server.listen()
  const host=server.resolvedUrls.local[0]
  browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu','--use-angle=metal']})
  const page=await browser.newPage()
  await page.route('**/*',route=> {
    const url=route.request().url()
    if(!url.startsWith(host))return route.abort()
    return url===host+'test'?route.fulfill({contentType:'text/html',body:'<main></main>'}):route.continue()
  })
  await page.goto(host+'test')
  await verifyPaintInvariants(page)
  const contourReport=await page.evaluate(async()=>{
    const {paintPath}=await import('/src/creative-scene/sandbox/paintPath.ts')
    const {paintRaster,blankLayer}=await import('/src/creative-image/host/paintRaster.ts')
    const {defaultBrush}=await import('/src/creative-image/state/brush.ts')
    const {BrushEngine}=await import('/src/creative-image/engine/brush.ts')
    const {compilePainting}=await import('/src/creative-scene/sandbox/paintHost.ts')
    const {preparePasses,schedulePaint}=await import('/src/creative-scene/sandbox/paintBudget.ts')
    const device=await (await navigator.gpu.requestAdapter()).requestDevice()
    const engine=new BrushEngine(device), errors=[]
    device.addEventListener('uncapturederror',e=>errors.push(e.error.message))
    const ready=async()=>{}
    const render=async (xy,width,contour=true,colors)=>{
      const points=xy.map(([x,y])=>({x,y,pressure:1}))
      const settings={...defaultBrush('brush'),size:Math.max(...width),contour,hardness:100,
        preset:{id:'round-hard',version:2},dynamics:{colors,width:width.map((v,i)=>[i/(width.length-1),v])}}
      const tile={x:0,y:0,width:512,height:512,pixels:new Uint8Array(512*512*4)}
      const {passes}=schedulePaint(preparePasses(points,settings),tile)
      const options={tool:'brush',color:'#ffffff',mask:false,lockAlpha:false,settings}
      return engine.batch(tile,[{options,points,passes}],ready)
    }
    const path=paintPath(undefined,true)
    // A broad, rapidly narrowing bend. Vary only sampling, keeping controls fixed.
    const arc=n=>path.cubic([[-752,-824],[172,-692],[-596,548],[396,504]],n)
    const w=[160,524,616,664,636,508,0]
    const ref=await render(arc(720),w)
    const difference=async(n,contour)=>{
      const out=await render(arc(n),w,contour)
      let worst=0
      for(let y=0;y<320;y++){
        let gap=0
        for(let x=0;x<320;x++){
          const i=4*(512*y+x)+3
          gap+=out[i]-ref[i]
        }
        worst=Math.max(worst,Math.abs(gap)/255)
      }
      return worst
    }
    const old=await difference(45,false),fixed=await difference(45,true),adaptive=await difference(undefined,true)
    const col=await render(arc(45),w,true,[[0,0],[.5,0x996644],[1,0xffbeda]])
    const mono=await render(arc(45),w)
    if(col.some((v,i)=>i%4===3 && v!==mono[i])) throw Error('colour affected coverage')
    const slope=await render([[48.25,157.35],[89.64,157.35]],[248.34,0])
    let aa=0
    for(let x=49;x<89;x++){
      const mid=157.35-124.17+3*(x+.5-48.25)
      for(let y=Math.floor(mid)-3;y<Math.floor(mid)+4;y++){
        let cover=0
        for(let k=0;k<256;k++){
          const r=124.17-3*(x+(k+.5)/256-48.25)
          cover+=Math.max(0,Math.min(y+1,157.35+r)-Math.max(y,157.35-r))
        }
        aa=Math.max(aa,Math.abs(Math.round(255*cover/256)-slope[(512*y+x)*4+3]))
      }
    }
    const brushes=['soft','hard'].map(id=>({id,version:2,spacing:25,hardness:id==='soft'?0:100}))
    const canvas={width:1024,height:96}
    const code=`export default ({path})=>{
      const points=path.chain([[2,50],[202,50],[380,50],[1022,50]])
      const p={brush:'hard',opacity:1,width_px:44,points}
      return [
        {...p,op:'stroke',color:0xabcde0,dynamics:{aspect:[[0,.6],[.25,1],[.75,1],[1,.4]],
          angle_deg:[[0,-30],[.25,45],[1,90]],interpolation:'smooth',hardness:[[0,.15],[.25,1],[1,1]]}},
        {...p,op:'erase',points:[[512,10],[512,90]],width_px:6},
        {...p,op:'soften',blur_px:6,hardness:.65},
        {...p,op:'soften',blur_px:3,hardness:.8}
      ]
    }`
    const input={...canvas,code,brush_features:['fine-v1','studio-v1','contour-v1'],seed:1,rng_version:1,
      params_schema:{},params:{},brushes}
    const renderFace=async(selection)=>{
      const result=new Uint8Array(1024*96*4)
      const session={pixelsForRead:async()=>new Map(),stagePixels:async (bounds,tiles)=>{
        for(const b of tiles)for(let j=0;j<b.height;j++) {
          result.set(b.pixels.subarray(j*b.width*4,(j+1)*b.width*4),4*((b.ty*512+bounds.y+j)*1024+b.tx*512+bounds.x))
        }
        return 'local'
      }}
      const ops=await compilePainting(input,undefined,2)
      const r={session,device,gpu:{},ready,brushes,canvas,contour:true,selection,signal:new AbortController().signal}
      await paintRaster(r,blankLayer('test'),false,ops,'')
      return result
    }
    const bytes=await renderFace(null),again=await renderFace(null)
    if (bytes.some((v,i)=>v!==again[i])) throw Error('non-deterministic replay')
    const limited=await renderFace({...canvas,background:0,max:255,tiles:new Map([[0,255]])})
    const value=x=>bytes[(50*1024+x)*4+3]
    if(limited.some((v,i)=>i/4%1024>=512?v!==0:v!==bytes[i]))throw Error('selection mismatch')
    for(let i=0;i<15;i++)if(value(511-i)!==value(512+i))throw Error('seam at '+i)
    const center=value(511)
    if(center<=0||center>=255||value(498)!==255)throw Error('erase/soften failed '+center)
    await device.queue.onSubmittedWorkDone()
    device.destroy()
    return {old,fixed,adaptive,aa,center,errors}
  })
  console.log('contour',contourReport)
  assert.deepEqual(contourReport.errors,[])
  assert.ok(contourReport.old>4 && contourReport.fixed<1 && contourReport.adaptive<.5)
  assert.ok(contourReport.aa<=1)
  const report=await page.evaluate(async({size,cases})=>{
    const {BrushEngine}=await import('/src/creative-image/engine/brush.ts')
    const {defaultBrush}=await import('/src/creative-image/state/brush.ts')
    const adapter=await navigator.gpu.requestAdapter()
    const device=await adapter.requestDevice()
    const errors=[]
    device.addEventListener('uncapturederror',e=>errors.push(e.error.message))
    const engine=new BrushEngine(device)
    const options=(size,settings={})=>({tool:'brush',mask:false,lockAlpha:false,color:'#44ccff',
      settings:{...defaultBrush('brush'),preset:{id:'round-hard',version:2},hardness:100,size,...settings}})
    const tile=(x=0,width=size)=>({x,y:0,width,height:size,pixels:new Uint8Array(width*size*4)})
    const step=(xy,pen)=>({points:xy.map(([x,y])=>({x,y,pressure:1})),options:pen})
    const batch=(steps,t=tile())=>engine.batch(t,steps,async()=>{})
    const alpha=[]
    for(const [,xy,r,aspect,angle_deg,follow] of cases) {
      const band=step(xy,options(r*2,{aspect,angle_deg,follow}))
      const bytes=await batch([band])
      alpha.push([...bytes.filter((_,i)=>i%4===3)])
      const fixedTip=await batch([step(xy,options(2*r,{aspect,angle_deg,follow,contour:true}))])
      if(fixedTip.some((b,i)=>b!==bytes[i]))throw Error('contour changed a static ellipse')
      const live=engine.start(band.options)
      try {
        live.addTile('x',tile())
        for(const point of band.points) live.draw([point],false)
        live.draw([],true)
        const read=await live.read('x')
        if(read.some((b,i)=>b!==bytes[i]))throw Error('partial stroke differs')
      } finally {live.dispose()}
    }
    const sweepLine = [[8,32],[56,32]]
    const shape = await batch([step(sweepLine,options(20,{contour:true,aspect:.25,dynamics:{
      angle_deg:[[0,0],[.25,0],[.75,90],[1,90]],hardness:[[0,.45],[.8,1]]}}))])
    const opacityAt=(x,y)=>shape[(y*64+x)*4+3]
    if(opacityAt(16,39)!==0 || opacityAt(48,39)!==255)throw Error('animated angle or hardness not applied')
    const ratio = await batch([step(sweepLine,options(20,{contour:true,dynamics:{
      aspect:[[0,.1],[1,1]]}}))])
    if(ratio[(38*64+16)*4+3]!==0 || ratio[(38*64+48)*4+3]!==255)throw Error('animated aspect not applied')
    const colors=[[0,0xff0000],[.5,0x00ff00],[1,0x0000ff]]
    const line=[[6.5,32.5],[56.5,32.5]]
    const pixel=(bytes,x,y=32)=>Array.from(bytes.slice((y*size+x)*4,(y*size+x)*4+4))
    const ramp=options(8,{dynamics:{colors}})
    const gradient=await batch([step(line,ramp)])
    const fold=await batch([step([...line,line[0]],ramp)])
    const low=options(8,{flow:35,aspect:.25,angle_deg:34,dynamics:{colors}})
    const sweep=step(line,low)
    const sparse=await batch([sweep])
    const dense=step(Array.from({length:101},(_,i)=>[6.5+i*.5,32.5]),low)
    const packed=await batch([dense])
    const split=await batch([dense],tile(32,32))
    for(let y=0;y<size;y++)for(let x=32;x<64;x++)for(let c=0;c<4;c++) {
      if(packed[(y*64+x)*4+c]!==split[(y*32+x-32)*4+c])throw Error('seam at '+x+','+y)
    }
    const delta=(a,b)=>a.reduce((d,v,i)=>Math.max(d,Math.abs(v-b[i])),0)
    const bend=[[56.5,256.5],[256.5,256.5],[436.2588092598334,344.1742293578155]]
    const swatch=(path,flow,dynamics)=>batch([step(path,{...options(160,{aspect:.25,angle_deg:90,follow:true,flow,dynamics}),
      color:'#ffffff'})],{x:0,y:0,width:512,height:512,pixels:new Uint8Array(512*512*4)})
    const invariant=[]
    for(const flow of [100,35]){
      const red={colors:[[0,0],[.5,0xff0000],[1,0]]}
      const width=[[0,1],[.5,160],[1,1]]
      const white=[[0,0xffffff],[.475,0xffffff],[1,0xffffff]]
      invariant.push(delta(await swatch(bend,flow,red),await swatch([bend[0],[246.5,256.5],...bend.slice(1)],flow,red)),
        delta(await swatch(bend,flow,{width}),await swatch(bend,flow,{width,colors:white})))
    }
    const solid=await batch([step(line,options(8))])
    const constant=await batch([step(line,options(8,{dynamics:{colors:[[0,0x44ccff],[1,0x44ccff]]}}))])
    const shifted=step([[12,31],[62,31]],ramp)
    const together=await batch([dense,shifted])
    const separate=await batch([shifted],{...tile(),pixels:packed})
    // NE quarter arc, a broad nib and a single linear red ramp. At the
    // centreline the colour must track arc length, not jump from cap to cap.
    const arc=Array.from({length:9},(_,i)=>{
      const t=i*Math.PI/16
      return [12.5+36*Math.cos(t),12.5+36*Math.sin(t)]
    })
    const arcTip=options(22,{aspect:.56,angle_deg:90,follow:true,dynamics:{colors:[[0,0],[1,0xff0000]]}})
    const arcPixels=await batch([step(arc,arcTip)])
    const curveError=[]
    for(let k=1;k<60;k++){
      const x=Math.round(12+36*Math.cos(k*Math.PI/120))
      const y=Math.round(12+36*Math.sin(k*Math.PI/120))
      const expected=Math.atan2(y-12,x-12)*510/Math.PI
      curveError.push(Math.abs(pixel(arcPixels,x,y)[0]-expected))
    }
    const dim = options(9,{angle_deg:40,aspect:.1,flow:12,follow:true,dynamics:{colors}})
    const lowFold = await batch([step([...line,line[0]],dim)])
    const lowOnce = await batch([step(line,dim)])
    if(pixel(lowOnce,31)[3]>=pixel(lowFold,31)[3] || !pixel(lowFold,31)[2])throw Error('flow did not build up')
    const taper = options(20,{aspect:.25,angle_deg:0,dynamics:{
      width:[[0,20],[.2,28],[1,0]],colors:[[0,0],[.8,0xffffff]]}})
    const stroke=await batch([step(line,taper)])
    if(!(pixel(stroke,16,35)[3]>0 && pixel(stroke,46,35)[3]===0 &&
      pixel(stroke,16)[0]<pixel(stroke,46)[0]))throw Error('coupled width and colour')
    const erase = {...options(20,{aspect:.2}),tool:'eraser'}
    const erased=await batch([step(line,erase)],{...tile(),pixels:solid})
    if(pixel(erased,30)[3]!==0 || pixel(erased,30,35)[3]!==255)throw Error('wrong eraser shape')
    // B07: two selected strands cross a later, opaque hand-drawn highlight.
    // Keep the adjacent strand untouched. Split the erasure around the crossing.
    const {UsedBrushes,borrowTip}=await import('/src/creative-image/state/borrow.ts')
    const {withBrushColor}=await import('/src/creative-canvas/editor/brushHints.ts')
    const strands=[22.5,27.5,32.5].map(y=>step([[4.5,y],[59.5,y]],options(1)))
    const receipt=new UsedBrushes()
    for(const s of strands)receipt.record(s.options)
    const [pen]=receipt.receipt().brush_hints
    const pick=borrowTip(withBrushColor(pen))
    const highlight=step([[32.5,16],[32.5,38]],{...options(1),settings:pick.tip,color:'#fff8c4'})
    const manual=await batch([highlight],{...tile(),pixels:await batch(strands)})
    const fades=[22.5,27.5].flatMap(y=>[[5,28],[37,58]].map(([a,b])=>
      step([[a,y],[b,y]],{...options(2,{opacity:50}),tool:'eraser'})))
    const retouch=await batch(fades,{...tile(),pixels:manual.slice()})
    let changed=0
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const before=pixel(manual,x,y), after=pixel(retouch,x,y)
      if(delta(before,after)===0)continue
      if(y!==22&&y!==27||x>=30&&x<=34||after[3]>=before[3])throw Error('unexpected edit at '+x+','+y)
      changed++
    }
    if(pixel(manual,32,22)[0]!==255||!pixel(manual,45,32)[3]||changed<80)throw Error('missing retouch or protected detail')
    return {changed,errors,alpha,invariant,arcError:Math.max(...curveError),gradient:[6,31,56].map(x=>pixel(gradient,x)),fold:pixel(fold,31),
      constant:delta(solid,constant),density:delta(sparse,packed),reset:delta(together,separate)}
  },{size,cases})
  assert.deepEqual(report.errors,[])
  const metrics=refs.map((ref,k)=>{
    const sum=ref.reduce((s,v)=>s+v,0)
    const error=ref.reduce((s,v,i)=>s+Math.abs(v-report.alpha[k][i]/255),0)
    const holes=ref.filter((v,i)=>v>.99&&report.alpha[k][i]===0).length
    return [cases[k][0],+(error/sum).toFixed(4),holes]
  })
  console.log(metrics,{...report,alpha:undefined})
  for(const [name,error,holes] of metrics) {
    assert.equal(holes,0,name)
    assert.ok(error<.04,name+' coverage '+error)
  }
  assert.deepEqual(report.gradient,[[255,0,0,255],[0,255,0,255],[0,0,255,255]])
  assert.deepEqual(report.fold,[128,128,0,255])
  assert.ok(report.invariant.every((d,i)=>d<=(i%2===0?1:0)),String(report.invariant))
  assert.equal(report.constant,0)
  assert.equal(report.reset,0)
  assert.ok(report.arcError<=1.5)
  assert.ok(report.density<=1)
  if(process.argv[2]==='--sheet') await swatches(page,process.argv[3])
} finally {await browser?.close();await server.close()}

// Optional visual fixture. All three columns use the same underlying paths.
// The host only lays out the unscaled WebGPU results and captions.
function study({path,random}) {
  const curves=[
    [[[294,29],[252,142],[93,106],[109,267],[123,388],[318,357],[412,454]],78,0x425776],
    [[[340,63],[355,197],[169,193],[177,310],[180,408],[390,415],[453,351]],64,0x607593],
    [[[207,67],[137,191],[381,179],[363,294],[349,379],[177,369],[106,437]],53,0x465d80],
    [[[305,23],[326,152],[125,125],[139,262],[151,387],[359,330],[393,461]],94,0x8798bd],
  ]
  const layers=[]
  for(const [control,width,base] of curves) {
    const line=path.cubic(control.slice(0,4),48).concat(path.cubic(control.slice(3),48).slice(1))
    const edge=(f,t)=>f*width*Math.pow(Math.max(0,Math.sin(t*Math.PI)),.7)*(.68+.22*Math.cos(t*12-2))
    const stroke=(points,color,w,dynamics,opacity=1)=>({op:'stroke',brush:'hard',points,color,
      width_px:w,aspect:.4,angle_deg:75,follow:true,dynamics,opacity})
    const weight=Array.from({length:17},(_,i)=>[i/16,Math.max(0,edge(1,i/16))])
    const ops=[stroke(line,base,width,{width:weight})]
    const shade=layers.length===3
    const ramp=shade?[0x8588bb,0xf2feff,0x76d8ee,0x647cac,0xc7c5e6,0xfff4fd,0x6499cc,0x433c68]:
      [0x3c516c,0x7894b9,0x4f5d85,0x202638,0x405579,0x8babc9,0x677aaa,0x262b48]
    const colors=ramp.map((v,i)=>[i/7,v])
    ops.push(stroke(line,base,width,{width:weight,colors}))
    for(let i=0;i<52;i++){
      const filaments=i>=10
      const flyaway=i>=46
      const f=flyaway?(random()<.5?-1:1)*(.55+random()*.45):random()-.5
      const start=random()*(filaments?.42:.22)
      const end=.62+.38*random()
      const phase=random()*6
      const points=Array.from({length:49},(_,j)=>{
        const t=start+(end-start)*j/48
        const {point,normal}=path.at(line,t)
        const amount=edge(f,t)+(flyaway?18:4)*Math.sin(t*8+phase)
        return point.map((v,k)=>v+normal[k]*amount)
      })
      const ink=random()<.35?0x1e2340:[0xfaffff,0xd5acff,0xffddd0,0x79eeff][i%4]
      const w=filaments?.55+random()*1.1:3+random()*9
      ops.push(stroke(points,ink,w,{width:[[0,0],[.38,w],[.75,w*.65],[1,0]]},
        filaments?.25+random()*.68:.11+random()*.24))
    }
    layers.push({name:'笔路 '+layers.length,key:'band'+layers.length,blend:'normal',opacity:1,ops})
  }
  return {layers}
}

async function swatches(page,file) {
  const url=await page.evaluate(async code=>{
    const {compilePainting}=await import('/src/creative-scene/sandbox/paintHost.ts')
    const {BrushEngine}=await import('/src/creative-image/engine/brush.ts')
    const {defaultBrush}=await import('/src/creative-image/state/brush.ts')
    const input={code,width:512,height:512,brush_features:['fine-v1','studio-v1'],seed:19,rng_version:1,
      params:{},params_schema:{},brushes:['hard','soft'].map(id=>({id,version:2,spacing:25,hardness:id==='soft'?0:100}))}
    const {layers}=await compilePainting(input,undefined,2)
    const device=await (await navigator.gpu.requestAdapter()).requestDevice()
    const brush=new BrushEngine(device)
    const sheet=document.createElement('canvas')
    sheet.width=1592;sheet.height=616
    const ctx=sheet.getContext('2d')
    ctx.fillStyle='#10141f'; ctx.fillRect(0,0,sheet.width,sheet.height)
    const labels=['造型与穿插','沿程冷暖与明暗','局部亮带与细线']
    for(const [i,label] of labels.entries()) {
      const x=20+518*i
      ctx.fillStyle='#1a2030';ctx.fillRect(x,82,512,512)
      ctx.font='bold 21px sans-serif';ctx.fillStyle='#88c9db';ctx.fillText('0'+(i+1),x+12,52)
      ctx.fillStyle='#e2ecff';ctx.fillText(label,x+58,52)
      const steps=layers.flatMap(layer=>layer.ops.slice(i===0?0:1,i===2?undefined:i+1)).map(op=>({
        points:op.points.map(([x,y])=>({x,y,pressure:1})),
        options:{tool:'brush',mask:false,lockAlpha:false,color:'#'+op.color.toString(16).padStart(6,'0'),
          settings:{...defaultBrush('brush'),preset:{id:'round-hard',version:2},size:op.width_px,hardness:100,
            dynamics:op.dynamics,aspect:op.aspect,angle_deg:op.angle_deg,follow:op.follow,opacity:op.opacity*100}}
      }))
      const pixels=await brush.batch({x:0,y:0,width:512,height:512,pixels:new Uint8Array(512*512*4)},steps,async()=>{})
      const rgba=new ImageData(new Uint8ClampedArray(pixels),512,512)
      const bitmap=await createImageBitmap(rgba)
      ctx.drawImage(bitmap,x,82)
      bitmap.close()
    }
    device.destroy()
    return sheet.toDataURL()
  },'export default '+study.toString())
  const {writeFile}=await import('node:fs/promises')
  await writeFile(file,Buffer.from(url.split(',')[1],'base64'))
}
