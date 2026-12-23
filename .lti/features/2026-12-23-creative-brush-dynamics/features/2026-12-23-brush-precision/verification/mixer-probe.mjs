// Research-only CPU control. Synthetic opaque underpainting and transparent retouch layer.
// Run from anywhere in this checkout using Node 24. Never touches a live document.
import { png } from '../../../../2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/ps-reference-kit/png.mjs'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const width=1024, height=48, block=512
const offsets=[]
for(let j=-16;j<=16;j++)for(let i=-16;i<=16;i++){
  const r=Math.hypot(i,j)/16
  if(r<1)offsets.push([i,j,Math.min(1,(1-r)*3)])
}
const mix=(a,b,w)=>a+(b-a)*w
const white=[255,255,255]
function render({source='below',tiled=true,feedback=true,reverse=false,back=false,skin=false,cancel=false}={}){
  const edge=tiled?block:width
  const cells=Array.from({length:width/edge},()=>new Uint8ClampedArray(edge*height*4))
  const index=(x,y)=>4*(y*edge+x%edge)
  const base=(x,c)=>skin?(x<470?[172,101,85]:[230,164,126])[c]:(x>=385&&x<500?[240,20,30]:[36,51,73])[c]
  const sample=(x,y,c)=>{
    const cell=cells[Math.floor(x/edge)], i=index(x,y)
    const a=feedback?cell[i+3]/255:0
    if(source==='current')return a ? cell[i+c] : null
    const v=mix(base(x,c),cell[i+c],a)
    if(source==='all')return Math.min(255,Math.max(0,v+((x+y)%5<2?17:-13)+[12,0,-14][c]))
    return v
  }
  const path=Array.from({length:171},(_,i)=>172+i*4)
  if(reverse)path.reverse()
  if(back)path.push(...path.slice(0,-1).reverse())
  const carried=new Float32Array(offsets.length*3)
  const run=xs=>{
    carried.fill(255)
    for(const x of xs){
      // Gather before writing. Each bristle preserves its load across the seam.
      for(let n=0;n<offsets.length;n++){
        const [dx,dy]=offsets[n]
        for(let c=0;c<3;c++){
          const v=sample(x+dx,24+dy,c)
          if(v!==null)carried[n*3+c]=mix(carried[n*3+c],v,.15)
        }
      }
      for(let n=0;n<offsets.length;n++){
        const [dx,dy,w]=offsets[n], u=x+dx
        const cell=cells[Math.floor(u/edge)],i=index(u,24+dy)
        const f=.25*w, a=cell[i+3]/255, out=f+a*(1-f)
        for(let c=0;c<3;c++){
          const ink=mix(white[c],carried[n*3+c],skin?1:.92)
          cell[i+c]=(ink*f+cell[i+c]*a*(1-f))/out
        }
        cell[i+3]=out*255
      }
    }
  }
  if(cancel){run(path.slice(0,90));for(const cell of cells)cell.fill(0)}
  run(path)
  const result=Buffer.alloc(width*height*4,255)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const cell=cells[Math.floor(x/edge)],i=index(x,y)
    for(let c=0;c<3;c++)result[4*(width*y+x)+c]=mix(base(x,c),cell[i+c],cell[i+3]/255)
  }
  return result
}
const at=(img,x)=>[...img.subarray((24*width+x)*4,(24*width+x)*4+3)]
const rows=[{}, {reverse:true}, {back:true}, {back:true,feedback:false},
  ...['current','below','all'].map(source=>({skin:true,source}))]
const tiles=rows.map(args=>render(args))
for(const [n,row] of rows.entries()){
  assert.deepEqual(tiles[n],render({...row,tiled:false}))
  assert.deepEqual(tiles[n],render({...row,cancel:true}))
}
const delta=(a,b)=>tiles[a].reduce((m,v,i)=>Math.max(m,Math.abs(v-tiles[b][i])),0)
assert(delta(2,3)>0 && delta(5,6)>0)
const ms=[]
for(let n=0;n<12;n++){
  const start=performance.now()
  render(rows[2])
  ms.push(+(performance.now()-start).toFixed(2))
}
writeFileSync(new URL('mixer-probe.png',import.meta.url),png(width,height*tiles.length,Buffer.concat(tiles)))
console.log(JSON.stringify({ms,forward:at(tiles[0],514),reverse:at(tiles[1],374),feedback:delta(2,3),high:delta(5,6),
  sample:tiles.slice(4).map(t=>at(t,476))}))
