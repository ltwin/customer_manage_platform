// cd frontend && node scripts/creative-image-precision.e2e.mjs [--baseline]
// Real WebGPU, isolated local documents and no account or model endpoint.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const epic = new URL('../../.lti/features/2026-12-23-creative-brush-dynamics/', import.meta.url)
const fixture = JSON.parse(await readFile(new URL('discovery/research/brush-fixtures.json', epic)))
const baseline = process.argv.includes('--baseline')
const server = await createServer({ configFile:false, cacheDir:'node_modules/.vite-brush-precision',
  server:{ host:'127.0.0.1', port:0, hmr:false }, optimizeDeps:{ noDiscovery:true } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel:'chrome',args:['--enable-unsafe-webgpu','--use-angle=metal'] })
  const page = await browser.newPage()
  const host = server.resolvedUrls.local[0]
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (!url.startsWith(host)) return route.abort()
    if (url === host+'test') return route.fulfill({ contentType:'text/html',body:'<main></main>' })
    return route.continue()
  })
  await page.goto(host+'test')
  const report = await page.evaluate(async ({ fixture, baseline }) => {
    const { BrushEngine } = await import('/src/creative-image/engine/brush.ts')
    const { defaultBrush } = await import('/src/creative-image/state/brush.ts')
    const adapter = await navigator.gpu.requestAdapter()
    const device = await adapter.requestDevice()
    const errors = []
    device.addEventListener('uncapturederror', e=>errors.push(e.error.message))
    const engine = new BrushEngine(device)
    const point = (x,y,pressure=1)=>({x,y,pressure})
    const tile = (width=512,height=512,x=0,y=0)=>({x,y,width,height,pixels:new Uint8Array(width*height*4)})
    const pen = (size, settings={}, version=2)=>({tool:'brush',mask:false,lockAlpha:false,color:'#ffffff',
      settings:{...defaultBrush('brush'),hardness:100,size,pressureSize:true,
        preset:{id:'round-hard',version},...settings}})
    let reads = 0
    const render = async (options,points,t=tile())=>{
      const s = engine.start(options)
      try {
        s.addTile('x',t)
        s.draw(points,true)
        reads++
        return await s.read('x')
      } finally { s.dispose() }
    }
    const cross = (bytes,x)=>{
      let count=0, peak=0, sum=0
      for(let i=x*4+3;i<bytes.length;i+=2048) {
        if(bytes[i]) count++
        peak=Math.max(peak,bytes[i])
        sum+=bytes[i]
      }
      return [count,peak,Math.round(sum*10/255)/10]
    }
    const line = [point(32.5,128.5),point(480.5,128.5,0)]
    const old = await render(pen(40,{pressureSize:false,pressureOpacity:true},1),line)
    const cols = fixture.line.columnsX.map(x=>cross(old,x))
    const curves = fixture.swatch.curves.map(([p,q,r,s,size,alpha,color])=>({
      options:{...pen(size,{opacity:alpha*100},baseline?1:2),color},
      points:fixture.swatch.pressure.map((pressure,i)=>{
        const t=i/96, u=1-t
        const c = j=>p[j]*u**3+3*q[j]*u*u*t+3*r[j]*u*t*t+s[j]*t**3
        return point(c(0),c(1),pressure)
      })
    }))
    const compare = (one,two,msg)=>{
      const index = one.findIndex((x,i)=>x!==two[i])
      if (index>=0 || one.length!==two.length) throw Error(msg+' @'+index+' '+one[index]+' vs '+two[index])
    }
    const sequential = async (t,steps)=>{
      let pixels=t.pixels
      for (const {options,points} of steps) pixels=await render(options,points,{...t,pixels})
      return pixels
    }
    const run = async (t,steps)=>{
      if(baseline)return sequential(t,steps)
      return engine.batch(t,steps,async()=>{})
    }
    const rgb = await run(tile(),curves)
    if(!baseline)compare(rgb,await sequential(tile(),curves),'ordered curve batch')
    const split = await run(tile(256,512,256),curves)
    for(let i=0;i<512;i++)compare(rgb.subarray(i*2048+1024,(i+1)*2048),split.subarray(i*1024,(i+1)*1024),'split')
    const canvas = document.createElement('canvas')
    canvas.width=512; canvas.height=384
    const ctx=canvas.getContext('2d')
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgb.buffer),512,512),0,0)
    ctx.globalCompositeOperation='destination-over'
    ctx.fillStyle='#0b1323'
    ctx.fillRect(0,0,512,384)
    const image=canvas.toDataURL()
    if (fixture.swatch.curves.length!==42 || !rgb.some(Boolean))throw Error('missing curves')
    // Sparse same-size working cells in a 4K or 8K document, not a full composition benchmark.
    const timings = {}
    for(const extent of [4096,8192]){
      const times=[]
      const steps=curves.slice(0,extent/512).map(({options,points},i)=>({
        options,points:points.map(p=>point(p.x+i*512,p.y+extent/2,p.pressure))}))
      for(let n=0;n<7;n++){
        const start=performance.now()
        for(let i=0;i<steps.length;i++){
          const data=await run(tile(512,512,512*i,extent/2),[steps[i]])
          if(!data.some(Boolean))throw Error('missing cell '+i)
        }
        times.push(+(performance.now()-start).toFixed(2))
      }
      timings[extent]=times
    }
    const info = {adapter:adapter.info.architecture,userAgent:navigator.userAgent,cols,timings,reads,errors,image}
    if(baseline)return info
    const solid = await render(pen(40),line)
    const fade = await render(pen(40,{pressureSize:false,pressureOpacity:true}),line)
    const peak = await render(pen(1,{dynamics:{width:[[0,0],[.5,40],[1,0]]}}),line)
    const middle = cross(solid,256)
    info.center = {solid:middle,fade:cross(fade,256),peak:cross(peak,256),tail:cross(solid,480)}
    const check=(ok,msg)=>{if(!ok)throw Error(msg + JSON.stringify(errors))}
    check(middle[1]===255 && Math.abs(middle[2]-20)<=1,'40px pressure width')
    check(cross(fade,256)[0]===41 && Math.abs(cross(fade,256)[1]-128)<=1,'opacity')
    check(cross(peak,256)[2]===40 && !cross(peak,480)[0],'interior width peak')
    for(let x=449;x<=480;x++)check(cross(solid,x)[2]<=cross(solid,x-1)[2],'tail must narrow')
    // A taper shorter than the radius must not be swallowed by the last
    // full-width station. Adding intermediate samples must keep it sharp.
    for(const n of [1,112]){
      const short=await render(pen(40,{dynamics:{end_px:8}}),
        Array.from({length:n+1},(_,i)=>point(32.5+448*i/n,128.5)))
      check(!cross(short,480)[0] && !cross(short,483)[0] && Math.abs(cross(short,476)[2]-20)<1,
        'short tail '+n+' '+JSON.stringify([cross(short,480),cross(short,476)]))
    }
    const widths=[]
    for (const hardness of [0,100])for(const size of [.5,1,2])for(const shift of [0,.5]){
      const t = tile(64,32,480,0)
      const p = [point(482,15.5+shift),point(541,15.5+shift)]
      const pixels = await render(pen(size,{hardness}),p,t)
      let width=0
      for(let i=3+4*32;i<pixels.length;i+=256)width+=pixels[i]/255
      widths.push(+width.toFixed(3))
      check(Math.abs(width - size*(hardness?1:.5))<.025,'AA width '+width)
      const bent = [point(481,1+shift),point(517,28+shift),point(511,4),point(543,16)]
      const all=await render(pen(size,{hardness}),bent,t)
      const right=await render(pen(size,{hardness}),bent,tile(32,32,512))
      for(let y=0;y<32;y++)compare(all.subarray(y*256+128,(y+1)*256),right.subarray(y*128,(y+1)*128),'bend seam')
      for(let x=2;x<62;x++){
        let sum=0
        for(let i=x*4+3;i<all.length;i+=256)sum+=all[i]
        check(sum>0,'diagonal break x='+x)
      }
    }
    info.widths=widths
    // A03. Compare actual coverage with an independent supersampled
    // line interior. Keep endpoints outside the crop to exclude caps.
    const delta=document.createElement('canvas')
    delta.width=6*32;delta.height=6*32
    const heat=delta.getContext('2d')
    info.reference={max:0,convergence:0,mask:0}
    let row=0
    for(const hardness of [100,0])for(const size of [.5,1,2]){
      let col=0
      for(const angle of [0,30,45])for(const shift of [0,.5]){
        const slope=Math.tan(angle*Math.PI/180), scale=Math.hypot(1,slope)
        const line=[-32,32].map(dx=>point(512+dx,.5+shift+dx*slope))
        const options=pen(size,{hardness})
        const actual=await render(options,line,tile(32,32,496,-16))
        const mask=await render({...options,mask:true},line,{...tile(32,32,496,-16),pixels:new Uint8Array(1024)})
        const cell=heat.createImageData(32,32)
        const ref=info.reference
        for(let j=0;j<32;j++)for(let i=0;i<32;i++){
          const distance=(j-16-shift-slope*(i-15.5))/scale
          const area=n=>{
            if(Math.abs(distance)>size/2+.71)return 0
            let sum=0
            for(let v=0;v<n;v++)for(let u=0;u<n;u++){
              const d=distance+((v+.5)/n-.5-slope*((u+.5)/n-.5))/scale
              const t=Math.abs(d)*2/size
              if(t<1)sum+=hardness===100?1:1-t*t*(3-2*t)
            }
            return sum*255/(n*n)
          }
          const q=j*32+i, alpha=actual[4*q+3], expected=area(128)
          const err=Math.abs(alpha-expected)
          ref.convergence=Math.max(ref.convergence,Math.abs(area(64)-expected))
          ref.mask=Math.max(ref.mask,Math.abs(mask[q]-alpha))
          if(err>ref.max){
            ref.max=err
            ref.worst={hardness,size,angle,shift,x:i+496,y:j-16,alpha,expected}
          }
          const d=64*(alpha-expected)
          cell.data.set([Math.max(0,d),Math.max(0,-d),Math.max(0,-d),255],q*4)
        }
        heat.putImageData(cell,col++*32,row*32)
      }
      row++
    }
    check(info.reference.max<2 && info.reference.mask<=1 && info.reference.convergence<2,
      'area reference '+JSON.stringify(info.reference))
    info.difference=delta.toDataURL()
    // Same straight line across three GPU packets. Each seam belongs
    // to exactly one segment, including projections exactly on an edge.
    const diag=Array.from({length:97},(_,j)=>point(20.5+j,10.5+j))
    for(const size of [2,24,40]) for(const flow of [10,100]){
      const options=pen(size,{flow})
      const pair=await render(options,[diag[0],diag.at(-1)],tile(144,144))
      const full=await render(options,diag,tile(144,144))
      const diff=full.filter((v,i)=>i%4===3 && Math.abs(v-pair[i])>1)
      check(!diff.length,'diagonal seam '+size+'px '+flow+'% '+diff.length)
    }
    // The same clipped pass plan drives preflight and a real offset tile.
    // Skip distant segments, never reset arc or pressure at a grid edge.
    const {preparePasses,schedulePaint}=await import('/src/creative-scene/sandbox/paintBudget.ts')
    const long=Array.from({length:2050},(_,i)=>{
      const x=1+8190*i/2049
      return point(x,x,.5+.5*i/2049)
    })
    const longTip=pen(2,{flow:22,dynamics:{end_px:30}})
    const planned=preparePasses(long,longTip.settings)
    let visits=0
    for(let y=0;y<8192;y+=512)for(let x=0;x<8192;x+=512)
      visits+=schedulePaint(planned,{x,y,width:512,height:512}).visits
    check(visits>0 && visits<200,'sparse visits '+visits)
    info.diagonalVisits=visits
    for(const i of [0,4071,7680]){
      const cell=tile(512,512,i,i)
      const {passes}=schedulePaint(planned,cell)
      const sliced=await engine.batch(cell,[{options:longTip,points:long,passes}],async()=>{})
      check(sliced.some(Boolean),'blank diagonal')
      compare(sliced,await render(longTip,long,cell),'sparse pass plan')
    }
    // Smooth turns are one pass. Real retraces, covered below, still accumulate.
    const wash=pen(32,{flow:10,spacing:25})
    const bent=await render(wash,[point(10.5,50.5),point(40.5,50.5),point(70.5,54.5)],tile(96,80))
    for(const x of [38,39,40])check(bent[(60*96+x)*4+3]===88,'bend double hit')
    for(const n of [128,256]){
      const arc=Array.from({length:n+1},(_,i)=>{
        const a=(i/n-.5)*Math.PI/2
        return point(70.5+64*Math.sin(a),100.5-64*Math.cos(a))
      })
      const curve=await render(wash,arc,tile(144,144))
      for(let y=37;y<=48;y++)for(let x=50;x<=90;x++)
        check(curve[(144*y+x)*4+3]===88,'curve density '+[n,x,y,curve[(144*y+x)*4+3]])
    }
    const contact=point(60.5,60.5)
    for(const tool of ['brush','eraser'])for(const length of [0,.25,1,3]){
      const t=tile(128,128)
      if(tool==='eraser')t.pixels.fill(255)
      const ink=await render({...pen(80,{flow:10}),tool},[contact,point(contact.x+length,contact.y)],t)
      const a=ink[(60*128+60)*4+3]
      check(Math.abs((tool==='eraser'?255-a:a)-25.5)<=1,'short contact '+tool+' '+length)
    }
    const edge=point(125.5,64.5,0)
    const initial=point(25.5,64.5)
    compare(await render(pen(20),[initial,point(edge.x,edge.y),edge]),
      await render(pen(20),[initial,edge]),'last explicit pressure')
    const tap=point(12.5,12.5)
    for (const hardness of [0,100]) {
      const tip=pen(8,{hardness,dynamics:{start_px:8,end_px:8}})
      const pixels=await render(tip,[tap],tile(24,24))
      compare(pixels,await render(tip,[tap,tap,tap],tile(24,24)),'repeated tap')
      check(pixels[(24*12+12)*4+3]>230,'soft tap centre')
      const empty=await render(tip,[{...tap,pressure:0}],tile(24,24))
      check(!empty.some(Boolean),'zero pressure tap')
    }
    const sparse=await render(pen(1,{dynamics:{width:[[0,0],[.5,40],[1,0]]}}),
      [point(-12,12.5),point(1036,12.5)],tile(128,64,448,-12))
    check(sparse[((12+12+16)*128+64)*4+3]===255,'large interior beyond base radius')
    const combined = await render(pen(40,{dynamics:{start_px:448}}),line)
    check(cross(combined,256)[2]===10,'multiply pressure and taper along the segment')

    for(const hardness of [0,100])for(const end_px of [0,78,2500]){
      const options=pen(35,{flow:38,opacity:79,hardness,dynamics:{start_px:end_px/3,end_px}})
      const path=curves[2].points
      const expected=await render(options,path)
      const s=engine.start(options)
      s.addTile('a',tile())
      for(let i=0;i<path.length;i+=6){
        s.draw(path.slice(i,i+6),false,[point(300,230)])
        if(i===60)s.addTile('b',tile())
      }
      s.draw([],true)
      compare(await s.read('a'),expected,'packet invariance')
      compare(await s.read('b'),expected,'late tile')
      s.dispose()
    }
    const lineSmall=[point(5,5.5),point(55,5.5)]
    const t=tile(64,12)
    const low=pen(5,{flow:10,opacity:50})
    // Equal geometry can arrive at different sampling rates. A low-flow
    // stroke must not change density or show dots at collinear joins.
    for (const hardness of [0,100]) for (const shift of [0,.5]) {
      const options=pen(12,{flow:10,opacity:70,hardness})
      const dense=Array.from({length:51},(_,i)=>point(5+shift+i,5.5))
      const sparse=await render(options,[dense[0],dense[50]],t)
      compare(await render(options,dense,t),sparse,'low-flow resampling')
    }
    const outward=await render(low,lineSmall,t)
    const folded=await render(low,[...lineSmall,lineSmall[0]],t)
    const at=(5*64+30)*4+3
    check(folded[at]>outward[at] && folded[at]<=128,'flow/opacity cap')
    const locked=await render({...low,lockAlpha:true},lineSmall,t)
    check(!locked.some(Boolean),'alpha lock')
    const mask=await render({...pen(5),mask:true},lineSmall,{...t,pixels:new Uint8Array(768),coverage:new Uint8Array(768).fill(128)})
    check(mask[350]===128,'mask coverage')
    const dense=Array.from({length:292},(_,i)=>({options:pen(1),points:[point(32.5,i+.5),point(480.5,i+.5)]}))
    const start=performance.now()
    const ink=await run(tile(),dense)
    info.denseMs=+(performance.now()-start).toFixed(1)
    for(let i=0;i<292;i++)check(ink[(i*512+123)*4+3]===255,'omitted stroke '+i)
    const splitAt=136
    const first=await run(tile(), dense.slice(0,splitAt))
    compare(ink,await run({...tile(),pixels:first},dense.slice(splitAt)),'batch boundary')
    const mixed=[{options:pen(18,{flow:40},1),points:lineSmall},
      {options:{...pen(5),tool:'eraser'},points:lineSmall},
      {options:pen(1,{opacity:35}),points:lineSmall}]
    compare(await run(t,mixed),await sequential(t,mixed),'legacy and new')
    // Real WebGPU completion. Deliberately separate these timings from
    // input-to-screen latency: this probe does not instrument the display.
    const packet=[], seal=[]
    let peakBytes=0
    for(const size of [64,18,1,64,18,1]) {
      const s=engine.start(pen(size,{dynamics:{end_px:60}}))
      try {
        for(let i=0;i<8;i++)s.addTile(String(i),tile(512,512,512*i,1024))
        for(let n=0;n<25;n++){
          const t0=performance.now()
          s.draw(Array.from({length:4},(_,k)=>{
            const j=n*4+k
            return point(32.5+40*j,1280.5+110*Math.sin(j*.07),.5+.45*Math.sin(j*.11))
          }),false)
          peakBytes=Math.max(peakBytes,s.bytes)
          await device.queue.onSubmittedWorkDone()
          packet.push(performance.now()-t0)
        }
        const t0=performance.now()
        s.draw([],true)
        const result=await Promise.all(Array.from({length:8},(_,i)=>s.readWithCoverage(String(i))))
        seal.push(performance.now()-t0)
        check(result.every(t=>t.footprint.some(Boolean)),'4K lost cell')
      } finally {s.dispose()}
    }
    const stats=arr=>{
      const sorted=arr.slice().sort((a,b)=>a-b)
      return {n:arr.length,first:+arr[0].toFixed(2),p50:+sorted[Math.ceil(arr.length*.5)-1].toFixed(2),
        p95:+sorted[Math.ceil(arr.length*.95)-1].toFixed(2)}
    }
    info.fourK={packet:stats(packet),seal:stats(seal),peakBytes}
    const pending=dense.slice(0,48)
    let checkpoint=0
    const parallel=await engine.batch(tile(),pending,async()=>{
      if (++checkpoint===2){
        const hand=await render(pen(3),lineSmall,t)
        check(hand[at]===255,'foreground stroke was lost')
      }
    })
    compare(parallel,await run(tile(),pending),'hand-off')
    let stopped=false
    try {
      await engine.batch(tile(),pending,async()=>{if(++checkpoint===5) throw Error('cancel')})
    } catch(err){stopped=err.message==='cancel'}
    check(stopped,'cancellation was not observed')
    const lostDevice=await (await navigator.gpu.requestAdapter()).requestDevice()
    const lostEngine=new BrushEngine(lostDevice)
    let lost=false
    try {
      let gates=0
      await lostEngine.batch(t,pending,async()=>{
        if(++gates===2){lostDevice.destroy();await lostDevice.lost}
      })
    } catch {lost=true}
    check(lost,'lost device appeared to complete')
    compare(await run(tile(),pending),parallel,'fresh attempt after loss')
    info.interruption={cancelled:stopped,deviceLost:lost}

    await device.queue.onSubmittedWorkDone()


    return info
  }, {fixture,baseline})
  assert.deepEqual(report.cols,fixture.line.measurements.code)
  assert.deepEqual([...errors,...report.errors],[])
  const {image,difference,...metrics}=report
  if(difference && process.env.BRUSH_DIFFERENCE)await writeFile(process.env.BRUSH_DIFFERENCE,Buffer.from(difference.split(',')[1],'base64'))
  if(process.env.BRUSH_EVIDENCE)await writeFile(process.env.BRUSH_EVIDENCE,Buffer.from(image.split(',')[1],'base64'))
  console.log(JSON.stringify(metrics))
} finally {
  await browser?.close()
  await server.close()
}
