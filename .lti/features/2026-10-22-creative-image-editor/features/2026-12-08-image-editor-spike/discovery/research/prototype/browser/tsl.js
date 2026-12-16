import * as THREE from 'three/webgpu';
import {If,Fn,textureLoad,textureStore,vec3,vec4,ivec2,float,uint,globalId,mix,select,clamp,max,min,sqrt,dot,round} from 'three/tsl';
const lum=v=>dot(v,vec3(.3,.59,.11));
const lo=v=>min(v.r,min(v.g,v.b)),hi=v=>max(v.r,max(v.g,v.b));
function withLum(v,l){
 let c=v.add(l.sub(lum(v)));const low=lo(c),high=hi(c);
 c=select(low.lessThan(0),l.add(c.sub(l).mul(l).div(max(l.sub(low),.000001))),c);
 return select(high.greaterThan(1),l.add(c.sub(l).mul(float(1).sub(l)).div(max(high.sub(l),.000001))),c);
}
function tslBlend(mode,b,s,lut){
 if(mode===13){
  function channel(base,source){
   const d=select(base.lessThanEqual(.25),base.mul(16).sub(12).mul(base).add(4).mul(base),sqrt(base));
   return select(source.lessThanEqual(.5),base.sub(float(1).sub(source.mul(2)).mul(base).mul(float(1).sub(base))),base.add(source.mul(2).sub(1).mul(d.sub(base))));
  }
  return vec3(channel(b.r,s.r),channel(b.g,s.g),channel(b.b,s.b));
 }
 if(mode===23)return withLum(s.sub(lo(s)).mul(hi(b).sub(lo(b))).div(max(hi(s).sub(lo(s)),.000001)),lum(b));
 if(mode===26)return withLum(b,lum(s));
 if(mode===27){
  const channel=c=>textureLoad(lut,ivec2(round(c.mul(255)),0)).r;
  return vec3(channel(b.r),channel(b.g),channel(b.b));
 }
 return s;
}
export async function testTSL(photo,refs) {
 const renderer=new THREE.WebGPURenderer();
 await renderer.init();
 if(!renderer.backend.isWebGPUBackend)throw Error('TSL backend is not WebGPU');
 const edge=512, list=[];
 function dataTexture(bytes,w,h,format){
  const t=new THREE.DataTexture(bytes,w,h,format);t.needsUpdate=true;t.generateMipmaps=false;list.push(t);return t;
 }
 const results=new Map();
 const lut=dataTexture(Uint8Array.from({length:256},(_,i)=>Math.round(255*Math.sqrt(i/255))),256,1,THREE.RedFormat);
 const output=new THREE.StorageTexture(edge,edge);output.generateMipmaps=false;list.push(output);
 const rows=[];const salt=crypto.getRandomValues(new Uint32Array(1))[0]||1;
 try{
  for(const [id,mode,baseKey,sourceKey] of [[0,0],[1,1],[13,13],[23,23],[26,26],[27,27],['passThrough',27,13],['inner',13,'empty'],['adjusted',27,'inner'],['groupResult',0,null,'adjusted']]){
   const baseBytes=baseKey==='empty'?new Uint8Array(photo.length):(results.get(baseKey)??photo);
   const base=dataTexture(baseBytes,edge,edge,THREE.RGBAFormat);
   const layer=mode%20,shift=(layer*997*4)%photo.length;
   const pixels=new Uint8Array(photo.length);
   pixels.set(photo.subarray(shift));pixels.set(photo.subarray(0,shift),photo.length-shift);
   const top=dataTexture(results.get(sourceKey)??pixels,edge,edge,THREE.RGBAFormat);
   const mask=dataTexture(Uint8Array.from({length:edge*edge},(_,k)=>sourceKey?Math.round(255*Math.min(1,Math.abs((k%edge)-256)/16)*((k>>9)%2)):(k%edge+Math.floor(k/edge)+layer*17)&255),edge,edge,THREE.RedFormat);
   const compute=Fn(()=>{
    const xy=ivec2(globalId.xy),b=textureLoad(base,xy),s=textureLoad(top,xy);
    let opacity=s.a.mul(textureLoad(mask,xy).r);
    if(mode===1){
     let h=globalId.x.mul(uint(747796405)).add(globalId.y.mul(uint(2891336453))).add(uint(17));
     h=h.shiftRight(h.shiftRight(28).add(4)).bitXor(h).mul(uint(277803737));h=h.shiftRight(22).bitXor(h);
     opacity=select(float(h).div(4294967296).lessThan(opacity),float(1),float(0));
    }
    const mixed=tslBlend(mode,b.rgb,s.rgb,lut);
    const a=opacity.add(b.a.mul(float(1).sub(opacity)));
    const rgb=opacity.mul(float(1).sub(b.a)).mul(s.rgb).add(opacity.mul(b.a).mul(mixed)).add(float(1).sub(opacity).mul(b.a).mul(b.rgb)).div(max(a,.000001));
    const color=mode>=27?vec4(mix(b.rgb,mixed,opacity),b.a):vec4(rgb,a);
    If(globalId.z.notEqual(uint(salt)),()=>{textureStore(output,xy,color);});
   })().computeKernel([8,8,1]);
   renderer.backend.device.pushErrorScope('validation');
   const times=[];
   for(let i=0;i<12;i++){
    const start=performance.now();
    await renderer.computeAsync(compute,[edge/8,edge/8,1]);
    await renderer.backend.device.queue.onSubmittedWorkDone();
    times.push(performance.now()-start);
   }
   const data=await renderer.backend.copyTextureToBuffer(output,0,0,edge,edge,0);
   const error=await renderer.backend.device.popErrorScope();if(error)throw Error(error.message);
   const sha=await crypto.subtle.digest('SHA-256',data);
   const bytes=new Uint8Array(data.buffer??data),reference=refs.get(id);results.set(id,bytes);
   if(!reference){compute.dispose();continue;}
   let maxAbsDiff=0,differentChannels=0,first=null;
   for(let j=0;j<bytes.length;j++){const d=Math.abs(bytes[j]-reference[j]);maxAbsDiff=Math.max(maxAbsDiff,d);if(d){differentChannels++;first??={x:(j>>2)%edge,y:Math.floor((j>>2)/edge),channel:j%4,tsl:bytes[j],wgsl:reference[j]};}}
   let route=null;
   if(typeof id==='number'){
    const frameTimes=[];
    for(let frame=0;frame<8;frame++){const start=performance.now();for(let k=0;k<4;k++){await renderer.computeAsync(compute,[edge/8,edge/8,1]);await renderer.backend.device.queue.onSubmittedWorkDone();}frameTimes.push(performance.now()-start);}
    const start=performance.now();
    for(let k=0;k<256;k++){await renderer.computeAsync(compute,[edge/8,edge/8,1]);await renderer.backend.copyTextureToBuffer(output,0,0,edge,edge,0);}
    route={fourTileP95Ms:Math.max(...frameTimes),readback256TilesMs:performance.now()-start};
   }
   rows.push({id,mode,route,maxAbsDiff,differentChannels,first,firstDispatchMs:times[0],warmP95Ms:Math.max(...times.slice(1)),sha256:[...new Uint8Array(sha)].map(n=>n.toString(16).padStart(2,'0')).join(''),rgba:[...new Uint8Array(data.buffer??data).slice(4096,4100)]});
   compute.dispose();
  }
  return rows;
 }finally{for(const r of list)r.dispose();renderer.dispose();}
}
