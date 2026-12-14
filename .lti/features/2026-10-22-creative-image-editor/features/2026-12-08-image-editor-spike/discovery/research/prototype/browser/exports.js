// One source strip and one staging buffer in flight. Canonical byte order is
// scanline-major even when a row spans two GPU textures.
async function readStrip(device,input,width,height,composite,top) {
 const out=new Uint8Array(input.length);
 for(let x=0;x<width;x+=4096) {
  const w=Math.min(4096,width-x), stride=Math.ceil(w*4/256)*256;
  const padded=new Uint8Array(stride*height);
  for(let y=0;y<height;y++)padded.set(input.subarray(4*(width*y+x),4*(width*y+x+w)),stride*y);
  const tex=device.createTexture({size:[w,height],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST});
  const buf=device.createBuffer({size:padded.length,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  let target,origin;
  try{
   device.queue.writeTexture({texture:tex},padded,{bytesPerRow:stride},[w,height]);
   const encoder=device.createCommandEncoder();
   if(composite){
    target=device.createTexture({size:[w,height],format:'rgba8unorm',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC});
    origin=device.createBuffer({size:8,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    device.queue.writeBuffer(origin,0,new Uint32Array([x,top]));
    const group=device.createBindGroup({layout:composite.getBindGroupLayout(0),entries:[
     {binding:0,resource:tex.createView()},{binding:1,resource:target.createView()},{binding:2,resource:{buffer:origin}}]});
    const pass=encoder.beginComputePass();
    pass.setPipeline(composite);pass.setBindGroup(0,group);pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(height/8));pass.end();
   }
   encoder.copyTextureToBuffer({texture:target??tex},{buffer:buf,bytesPerRow:stride},[w,height]);
   device.queue.submit([encoder.finish()]);
   await buf.mapAsync(GPUMapMode.READ);
   const back=new Uint8Array(buf.getMappedRange());
   for(let y=0;y<height;y++)out.set(back.subarray(y*stride,y*stride+w*4),4*(width*y+x));
   buf.unmap();
  }finally{buf.destroy();tex.destroy();target?.destroy();origin?.destroy();}
 }
 return out;
}
function call(worker,message,transfer=[]) {
 return new Promise((resolve,reject)=>{
  worker.onmessage=e=>e.data.error?reject(Error(e.data.error)):resolve(e.data);
  worker.onerror=e=>reject(Error(e.message));
  worker.postMessage(message,transfer);
 });
}
// Frozen straight-RGBA stack: Orion under a cyan layer with a diagonal
// binary mask and 50% opacity. Every 64th column has transparent base
// coverage; where both alphas vanish retain the base layer's hidden RGB.
const layerShader = `
@group(0) @binding(0) var base:texture_2d<f32>;
@group(0) @binding(1) var output:texture_storage_2d<rgba8unorm,write>;
@group(0) @binding(2) var<uniform> origin:vec2u;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) pos:vec3u){
 if(any(pos.xy>=textureDimensions(output))){return;}
 let p=origin+pos.xy;let src=textureLoad(base,vec2i(pos.xy),0).rgb;
 let ba=select(1.,0.,p.x%64u==0u);
 let a=select(0.,0.5,((p.x+p.y)/32u)%2u==1u);
 let alpha=a+ba*(1.-a);
 let rgb=select(src,(vec3f(0.,1.,1.)*a+src*ba*(1.-a))/max(alpha,0.00001),alpha>0.);
 textureStore(output,pos.xy,vec4f(rgb,alpha));
}`;
export async function exportOne({width,height,fixture,format,quality,layeredFile=false}) {
 const worker=new Worker('./export-worker.js',{type:'module'});
 const device=await (await navigator.gpu.requestAdapter()).requestDevice();
 let fetchMs=0,readbackMs=0,transferMs=0,readbackMaxAbsDiff=0;
 try{
  const composite=layeredFile?await device.createComputePipelineAsync({layout:'auto',compute:{
   module:device.createShaderModule({code:layerShader}),entryPoint:'main'}}):null;
  device.pushErrorScope('validation');
  await call(worker,{command:'start',width,height,format,quality});
  for(let y=0;y<height;y+=64){
   const rows=Math.min(64,height-y);
   let start=performance.now();
   const r=await fetch('/strip/'+[fixture,width,height,y].join('/'));
   if(!r.ok)throw Error('fixture read '+r.status);
   const bytes=new Uint8Array(await r.arrayBuffer());fetchMs+=performance.now()-start;
   start=performance.now();
   const rgba=await readStrip(device,bytes,width,rows,composite,y);readbackMs+=performance.now()-start;
   if(!layeredFile)for(let i=0;i<rgba.length;i++)readbackMaxAbsDiff=Math.max(readbackMaxAbsDiff,Math.abs(rgba[i]-bytes[i]));
   start=performance.now();await call(worker,{command:'strip',offset:y*width*4,rgba},[rgba.buffer]);transferMs+=performance.now()-start;
  }
  const error=await device.popErrorScope();
  if(error)throw Error(error.message);
  if(layeredFile)return (await call(worker,{command:'file'})).blob;
  return {width,height,fixture,format,quality,fetchMs,readbackMs,transferMs,readbackMaxAbsDiff,maxTextureWidth:4096,inFlightStrips:1,maxReadBuffer:4096*64*4,...await call(worker,{command:'finish'})};
 }finally{worker.terminate();device.destroy();}
}
