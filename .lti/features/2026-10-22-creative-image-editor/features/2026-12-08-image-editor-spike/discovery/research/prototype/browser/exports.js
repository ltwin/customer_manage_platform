// One source strip and one staging buffer in flight. Canonical byte order is
// scanline-major even when a row spans two GPU textures.
async function readStrip(device,input,width,height) {
 const out=new Uint8Array(input.length);
 for(let x=0;x<width;x+=4096) {
  const w=Math.min(4096,width-x), stride=Math.ceil(w*4/256)*256;
  const padded=new Uint8Array(stride*height);
  for(let y=0;y<height;y++)padded.set(input.subarray(4*(width*y+x),4*(width*y+x+w)),stride*y);
  const tex=device.createTexture({size:[w,height],format:'rgba8unorm',usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST});
  const buf=device.createBuffer({size:padded.length,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  try{
   device.queue.writeTexture({texture:tex},padded,{bytesPerRow:stride},[w,height]);
   const encoder=device.createCommandEncoder();
   encoder.copyTextureToBuffer({texture:tex},{buffer:buf,bytesPerRow:stride},[w,height]);
   device.queue.submit([encoder.finish()]);
   await buf.mapAsync(GPUMapMode.READ);
   const back=new Uint8Array(buf.getMappedRange());
   for(let y=0;y<height;y++)out.set(back.subarray(y*stride,y*stride+w*4),4*(width*y+x));
   buf.unmap();
  }finally{buf.destroy();tex.destroy();}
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
export async function exportOne({width,height,fixture,format,quality}) {
 const worker=new Worker('./export-worker.js',{type:'module'});
 const device=await (await navigator.gpu.requestAdapter()).requestDevice();
 let fetchMs=0,readbackMs=0,transferMs=0,readbackMaxAbsDiff=0;
 try{
  await call(worker,{command:'start',width,height,format,quality});
  for(let y=0;y<height;y+=64){
   const rows=Math.min(64,height-y);
   let start=performance.now();
   const r=await fetch('/strip/'+[fixture,width,height,y].join('/'));
   if(!r.ok)throw Error('fixture read '+r.status);
   const bytes=new Uint8Array(await r.arrayBuffer());fetchMs+=performance.now()-start;
   start=performance.now();
   const rgba=await readStrip(device,bytes,width,rows);readbackMs+=performance.now()-start;
   for(let i=0;i<rgba.length;i++)readbackMaxAbsDiff=Math.max(readbackMaxAbsDiff,Math.abs(rgba[i]-bytes[i]));
   start=performance.now();await call(worker,{command:'strip',offset:y*width*4,rgba},[rgba.buffer]);transferMs+=performance.now()-start;
  }
  return {width,height,fixture,format,quality,fetchMs,readbackMs,transferMs,readbackMaxAbsDiff,maxTextureWidth:4096,inFlightStrips:1,maxReadBuffer:4096*64*4,...await call(worker,{command:'finish'})};
 }finally{worker.terminate();device.destroy();}
}
