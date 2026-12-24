// Research fixture only. No customer document, executable input, network,
// product switches or imports into the editor. The shipping Worker accepts
// neither pixel buffers nor callbacks. Use the same 512-pixel tile size.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

function study() {
  const check=(ok, reason)=>{ if(!ok) throw Error(reason) }
  const compare=(a,b)=>a.length===b.length && a.every((n,i)=>n===b[i])
  const tiles=(w,h,n)=>{
    const r=[]
    for(let y=0;y<h;y+=n) for(let x=0;x<w;x+=n)
      r.push({x,y,w:Math.min(n,w-x),h:Math.min(n,h-y)})
    return r
  }
  function stitch(w,h,channels,blocks,draw){
    const buffer=new Uint8ClampedArray(w*h*channels)
    for(const t of blocks){
      const pixels=draw(t)
      check(pixels.length===t.w*t.h*channels,'wrong tile size')
      for(let j=0;j<t.h;j++)buffer.set(pixels.subarray(j*t.w*channels,(j+1)*t.w*channels),
        channels*((t.y+j)*w+t.x))
    }
    return buffer
  }

  // Half-open edges, horizontal overlap integrated analytically. Keep each
  // crossing in document coordinates until the final span is clipped.
  function fill(contours, rule, t) {
    const mask=new Uint8ClampedArray(t.w*t.h), row=new Float64Array(t.w)
    const steps=8
    for(let j=0;j<t.h;j++){
      row.fill(0)
      for(let k=0;k<steps;k++){
        const y=t.y+j+(k+.5)/steps, hits=[]
        for(const ring of contours){
          let [x0,y0]=ring.at(-1)
          for(const [x1,y1] of ring){
            if((y0>y)!==(y1>y))hits.push([x0+(x1-x0)*((y-y0)/(y1-y0)),y1>y0?1:-1])
            x0=x1
            y0=y1
          }
        }
        hits.sort((a,b)=>a[0]-b[0])
        let winding=0, last=0
        for(const [x,delta] of hits){
          if(rule==='evenodd'?(winding&1):winding){
            const left=Math.max(t.x,last),right=Math.min(t.x+t.w,x)
            for(let i=Math.floor(left);i<right;i++)
              row[i-t.x]+=Math.min(i+1,right)-Math.max(i,left)
          }
          last=x
          winding+=delta
        }
      }
      for(let i=0;i<t.w;i++)mask[j*t.w+i]=255*row[i]/steps
    }
    return mask
  }

  const width=1031,height=713
  const full=tiles(width,height,width), normal=tiles(width,height,512)
  const shuffled=tiles(width,height,173).reverse()
  const ring=(n,r)=>Array.from({length:n},(_,i)=>{
    const a=i*2*Math.PI/n+0.314
    return [509.25+r*Math.cos(a),363.75+r*Math.sin(a)]
  })
  const boundaries=[ring(13,314),ring(9,197)]
  const star=ring(5,254), crossing=[0,2,4,1,3].map(i=>star[i])
  const center=364*width+509
  function closed(contours,rule){
    const draw=t=>fill(contours,rule,t), result=stitch(width,height,1,full,draw)
    for(const layout of [normal,shuffled])check(compare(result,stitch(width,height,1,layout,draw)),'path seam')
    return result
  }
  const annulus=closed(boundaries,'evenodd')
  check(!annulus[center] && closed(boundaries,'nonzero')[center]===255,'nested rings')
  check(compare(annulus,closed([boundaries[0],boundaries[1].toReversed()],'nonzero')),'winding')
  check(!closed([crossing],'evenodd')[center] && closed([crossing],'nonzero')[center]===255,'self-crossing')
  const box=closed([[[505.25,505.25],[526.75,505.25],[526.75,526.75],[505.25,526.75]]],'evenodd')
  const edgeError=Math.abs(box.reduce((a,b)=>a+b,0)/255-21.5**2)
  check(edgeError<.1,'coverage area')

  // Each callback describes its own color, independent of tile dispatch order.
  // The seed depends on global coordinates, not on consuming a shared stream.
  function pixels(t, shade) {
    const out=new Uint8ClampedArray(t.w*t.h*4)
    let i=0
    for(let y=t.y;y<t.y+t.h;y++)for(let x=t.x;x<t.x+t.w;x++){
      const [r,g,b,a]=shade(x,y)
      check(Number.isFinite(r)&&Number.isFinite(g)&&Number.isFinite(b)&&Number.isFinite(a),'invalid channel')
      out[i++]=r
      out[i++]=g
      out[i++]=b
      out[i++]=a
    }
    return out
  }
  const grain=(x,y)=>{
    let s=Math.imul(x+5,0x7af58731)^Math.imul(y+179,0x73a994c7)
    s=Math.imul(s^(s>>>15),0x21f0aaad)
    return ((s^(s>>>15))>>>0)/4294967296
  }
  const nebula=(x,y)=>{
    const dx=x-510,dy=y-360,r=Math.hypot(dx,dy),a=Math.atan2(dy,dx)
    const wave=Math.sin(a*4+r/55+.65*Math.sin(r/13+a*7)+.32*Math.cos(x/23-y/33))
    const cloud=Math.exp(-(((r-248)/135)**2))*(wave*.45+.55)
    const g=grain(x,y)
    const light=g>.999?200:g*14
    const alpha=annulus[y*width+x]/255
    return [4+31*cloud+light+17*alpha,11+90*cloud+light+48*alpha,25+139*cloud+light+56*alpha,255]
  }
  const base=stitch(width,height,4,normal,t=>pixels(t,nebula))
  check(compare(base,stitch(width,height,4,shuffled,t=>pixels(t,nebula))),'procedural seam')
  // Copy exactly the permitted sample rectangle. Output and read extents
  // deliberately differ by a one-pixel halo, including across x=512.
  const area={x:225,y:78,w:572,h:568}
  function snapshot(source){
    const copy=new Uint8Array(area.w*area.h*4)
    for(let y=0;y<area.h;y++){
      const start=((area.y+y)*width+area.x)*4
      copy.set(source.subarray(start,start+area.w*4),y*area.w*4)
    }
    return (x,y)=>{
      if(!Number.isInteger(x)||!Number.isInteger(y)||x<area.x||y<area.y||x>=area.x+area.w||y>=area.y+area.h)
        throw RangeError('outside input')
      const j=((y-area.y)*area.w+x-area.x)*4
      return [copy[j],copy[j+1],copy[j+2],copy[j+3]]
    }
  }

  const current=base.slice(), sample=snapshot(current)
  // Keep the sampled rectangle and the actual write mask independent.
  const weight=(x,y)=>Math.min(1,Math.max(0,(280-Math.hypot(x-511,y-361))/57))
  const effect=read=>(x,y)=>{
    const i=(y*width+x)*4
    const mix=weight(x,y)
    if(mix===0)
      return [base[i],base[i+1],base[i+2],base[i+3]]
    const [r,g,b,a]=read(x,y)
    const edge=Math.abs(read(x-1,y)[2]-read(x+1,y)[2])+Math.abs(read(x,y-1)[1]-read(x,y+1)[1])
    const rim=Math.max(0,edge-9)*mix
    return [r+rim*1.6,g+.99*rim,b+.66*rim,a]
  }
  const apply=(read,layout)=>stitch(width,height,4,layout,t=>pixels(t,effect(read)))
  const result=apply(sample,normal)
  // A late invalid tile must not publish an otherwise plausible prefix.
  let committed=base
  try {
    committed=stitch(width,height,4,normal,t=>pixels(t,(x,y)=>
      (x===width-1 && y===height-1 ? [0,NaN,0,255] : [32,0,0,255])))
  } catch(err){ check(err.message==='invalid channel','wrong failure') }
  check(committed===base,'partial commit')
  current.fill(0)
  check(compare(result,apply(sample,shuffled)),'a change affected the frozen source')
  check(!compare(result,apply(snapshot(current),normal)),'live sampling unexpectedly reproduced the frozen source')
  let edited=0
  for(let i=0;i<result.length;i+=4){
    if(result[i]===base[i]&&result[i+1]===base[i+1]&&result[i+2]===base[i+2]&&result[i+3]===base[i+3])continue
    const x=(i/4)%width,y=Math.floor(i/4/width)
    check(x>area.x&&x<area.x+area.w-1&&y>area.y&&y<area.y+area.h-1,'outside edit')
    check(weight(x,y)>0,'hard mask changed')
    edited++
  }
  check(edited>1000,'ineffective sampling')
  let rejected=0
  for(const read of [()=>sample(224,101),()=>sample(225,646),()=>sample(511.5,180),
    ()=>pixels({x:0,y:0,w:1,h:1},()=>[1,2,NaN,255])]){
    try{read()}catch{rejected++}
  }
  check(rejected===4,'invalid request accepted')
  // Measure the host handoff and the color callback independently of PNG
  // encoding. Transfer only one tile at a time and wait for acknowledgment.
  async function bench(w,h,shade){
    const t0=performance.now()
    let peak=0,elapsed=0,count=0
    for(const t of tiles(w,h,512)){
      const start=performance.now()
      const out=pixels(t,shade)
      elapsed+=performance.now()-start
      peak=Math.max(peak,out.byteLength)
      count++
      const ack=new Promise(resolve=>{globalThis.onmessage=resolve})
      globalThis.postMessage({tile:out,w:t.w,h:t.h},[out.buffer])
      await ack
      check(out.byteLength===0,'copy instead of transfer')
    }
    return {width:w,height:h,count,peak,compute_ms:Math.round(elapsed),total_ms:Math.round(performance.now()-t0)}
  }
  const basic=(x,y)=>[x%255,y%255,grain(x,y)*255,255]
  const cloud=(x,y)=>nebula(x%width,y%height)
  async function run(){
    const reports=[]
    for(const [w,h] of [[4096,2160],[8192,4320]]){
      for(const fn of [basic,cloud])reports.push({work:fn.name,...await bench(w,h,fn)})
    }
    // A document-space crop crossing both tile boundaries, no image inputs.
    const crop=(pixels,channels)=>{
      const rows=[]
      for(let y=110;y<622;y++){
        const start=(y*width+255)*channels
        rows.push(pixels.subarray(start,start+512*channels))
      }
      return new FileReaderSync().readAsDataURL(new Blob(rows)).split(',')[1]
    }
    const rgba=crop(result,4),mask=crop(annulus,1)
    globalThis.postMessage({result,width,height,rgba,mask,reports,edited,rejected,edgeError,sourceBytes:area.w*area.h*4},[result.buffer])
  }
  run().catch(error=>{globalThis.postMessage({error:error.message})})
}

// Cross the shipping compositor boundary using ordinary RGBA and R8 tiles.
// No new op, job capability or document format is introduced by this probe.
async function composite(page,dir,rgba,mask){
  const bounds={x:0,y:0,width:512,height:512}
  const tile=(Format,Data)=>({Format,Data,Bounds:bounds})
  const face={id:'base',kind:'pixel',pixel_bounds:bounds,parent_id:null,visible:true,order:0,
    offset_x:0,offset_y:0,opacity:1,fill_opacity:1,blend_mode:'normal',manifest_root_id:'base'}
  const fixture={rgba:Buffer.alloc(512*512*4,Buffer.from([3,10,29,255])).toString('base64'),
    layers:[face,{...face,id:'effect',order:1,manifest_root_id:'pixels',mask:{enabled:true,density:1,
      feather:0,default_fill:'black',manifest_root_id:'cover'}}],faces:{pixels:tile('rgba8',rgba),cover:tile('r8',mask)}}
  const file=join(dir,'handoff.tiles.json')
  writeFileSync(file,JSON.stringify(fixture),{mode:0o600})
  execFileSync(process.execPath,['scripts/creative-image-local-adjustment.e2e.mjs',file],
    {timeout:45000,env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:tmpdir()}})
  rmSync(file)
  const image=readFileSync(join(dir,'handoff.composite.png')).toString('base64')
  return page.evaluate(async ({image,rgba,mask})=>{
    const source=new Image()
    source.src='data:image/png;base64,'+image
    await source.decode()
    const ctx=new OffscreenCanvas(512,512).getContext('2d')
    ctx.drawImage(source,0,0)
    const output=ctx.getImageData(0,0,512,512).data
    const colors=atob(rgba),coverage=atob(mask),background=[3,10,29]
    const counts={outside:0,inside:0,partial:0}
    for(let i=0;i<coverage.length;i++){
      const a=coverage.charCodeAt(i)
      if(output[4*i+3]!==255)throw Error('alpha changed')
      if(a===0||a===255){
        for(let j=0;j<3;j++){
          const expected=a?colors.charCodeAt(4*i+j):background[j]
          if(output[4*i+j]!==expected)throw Error('opaque or protected color mismatch at '+i)
        }
      }
      counts[a===0?'outside':a===255?'inside':'partial']++
    }
    return counts
  },{image,rgba,mask})
}

const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  await page.route('**/*',r=>r.abort())
  const {png,rgba,mask,...report}=await page.evaluate(source=>new Promise((resolve,reject)=>{
    const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}))
    const worker=new Worker(url)
    URL.revokeObjectURL(url)
    const stop=()=>{clearTimeout(timer);worker.terminate()}
    const timer=setTimeout(()=>{stop(); reject(Error('probe timeout'))},60000)
    worker.onerror=e=>{stop();reject(Error(e.message))}
    worker.onmessage=({data})=>{
      if(data.tile){
        if(data.tile.byteLength!==4*data.w*data.h||data.tile.byteLength>1048576){
          stop()
          return reject(Error('malformed transfer'))
        }
        worker.postMessage(true)
        return
      }
      stop()
      if(data.error)return reject(Error(data.error))
      const {result,width,height,...stats}=data
      const canvas=document.createElement('canvas')
      canvas.width=width
      canvas.height=height
      canvas.getContext('2d').putImageData(new ImageData(result,width,height),0,0)
      resolve({png:canvas.toDataURL().split(',')[1],...stats})
    }
  }), '('+study.toString()+')()')
  assert.deepEqual(report.reports.map(r=>r.count),[40,40,144,144])
  const dir=mkdtempSync(join(tmpdir(),'brush-surface-'))
  writeFileSync(join(dir,'result.png'),Buffer.from(png,'base64'))
  const handoff=await composite(page,dir,rgba,mask)
  assert.ok(handoff.inside && handoff.outside && handoff.partial)
  console.log(JSON.stringify({dir,handoff,...report}))
} finally {
  await browser.close()
}
