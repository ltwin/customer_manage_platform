// P2 研究用标量对照。只处理程序色条，不接入文档工具和助手。
// node --experimental-transform-types wet-study.mjs
import assert from 'node:assert/strict'
import { softenPixels } from '../../../../../../frontend/src/creative-image/host/paintSoften.ts'

const width = 1024, size = width * 4
const strip = new Uint8Array(size)
for (let x=0;x<width;x++) strip.set(x<512?[30,52,115,255]:[228,161,110,255],x*4)
const mask = new Uint8Array(size)
mask.fill(255,464*4,560*4)
const blurred = softenPixels(strip,mask,width,8,false)
const path = Array.from({length:96},(_,i)=>464+i)

// 工作层为低频副本，沿有序笔路先拾色再施色。与分块粒度无关。
// 一个携色单元仅用于判断方向性与局部亮暗衔接，不能代表二维湿笔笔尖。
function sweep(pixels, route, block) {
  const tiles = Array.from({length:width/block},(_,i)=>pixels.slice(i*block*4,(i+1)*block*4))
  let ink
  for (const x of route) {
    const tile=tiles[Math.floor(x/block)], i=(x%block)*4
    if (!ink) ink=Array.from(tile.subarray(i,i+3))
    for(let c=0;c<3;c++){
      ink[c]+=(tile[i+c]-ink[c])*.09
      tile[i+c]=Math.round(.25*tile[i+c]+.75*ink[c])
    }
  }
  return Uint8Array.from(tiles.flatMap(a=>Array.from(a)))
}
const forward=sweep(strip,path,512), reverse=sweep(strip,path.slice().reverse(),512)
const both=[...path,...path.slice().reverse()]
const back=sweep(strip,both,512)
assert.deepEqual(back,sweep(strip,both,width))
assert.notDeepEqual(back,forward)
assert.ok(forward[520*4]<strip[520*4] && reverse[520*4]===strip[520*4])
assert.ok(reverse[503*4]>strip[503*4] && forward[503*4]===strip[503*4])
for(const data of [strip,blurred,forward,reverse,back]){
  assert.deepEqual(data.slice(0,464*4),strip.slice(0,464*4))
  assert.deepEqual(data.slice(560*4),strip.slice(560*4))
}
const texture=Array.from({length:width},(_,x)=>x%2?9:-9)
function recompose(low) {
  return texture.map((v,x)=>low[x*4]+v)
}
const result=recompose(back)
assert.deepEqual(result.map((v,x)=>v-back[x*4]),texture)
const edge = a => [503,511,512,520].map(i=>a[i*4])
console.log({original:edge(strip),blur:edge(blurred),forward:edge(forward),reverse:edge(reverse),back:edge(back)})
