const limitsOf=l=>Object.fromEntries(Object.getOwnPropertyNames(Object.getPrototypeOf(l)).filter(k=>typeof l[k]==='number').map(k=>[k,l[k]]));
const hex=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('');
const median=a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)];
const percentile=a=>a.slice().sort((x,y)=>x-y)[Math.ceil(.95*a.length)-1];
async function workerRound(rgba,width,height){
 const worker=new Worker('./worker.js',{type:'module'});
 try{return await new Promise((resolve,reject)=>{
   worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));
   worker.postMessage({rgba,width,height});
 });}finally{worker.terminate();}
}
async function stack(device,photo,source,refs) {
 const edge=512,size=[edge,edge],sampleUsage=GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST;
 const resources=[];
 const track=x=>(resources.push(x),x);
 const tex=(size,usage,format='rgba8unorm')=>track(device.createTexture({size,format,usage}));
 const timed=async fn=>{const start=performance.now();const item=await fn();return [item,performance.now()-start];};
 try{
  const format='rgba8unorm',usage=sampleUsage|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC;
  const accum=[tex(size,usage),tex(size,usage)],layers=[],masks=[];
  const curve=tex([256,1],sampleUsage,'r8unorm');
  device.queue.writeTexture({texture:curve},Uint8Array.from({length:256},(_,i)=>Math.round(255*Math.sqrt(i/255))),{bytesPerRow:256},[256,1]);
  for(let i=0;i<20;i++){
   const top=tex(size,sampleUsage), mask=tex(size,sampleUsage,'r8unorm');
   const rgba=new Uint8Array(photo.length);
   const shift=(i*997*4)%photo.length;
   rgba.set(photo.subarray(shift));rgba.set(photo.subarray(0,shift),photo.length-shift);
   device.queue.writeTexture({texture:top},rgba,{bytesPerRow:edge*4},size);
   device.queue.writeTexture({texture:mask},Uint8Array.from({length:edge*edge},(_,k)=>(k%edge+Math.floor(k/edge)+17*i)&255),{bytesPerRow:edge},size);
   layers.push(top);masks.push(mask);
  }
  const salt=crypto.getRandomValues(new Uint32Array(1))[0];
  const code=source.replace('let xy=vec2i(pos.xy);','if(pos.z=='+(salt||1)+'u){return;} let xy=vec2i(pos.xy);');
  const compile=()=>device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'main'}});
  const [pipeline,cold]=await timed(compile);
  const [,warm]=await timed(compile);
  const layout=pipeline.getBindGroupLayout(0),groups=[];
  for(let i=0;i<32;i++){
   const params=track(device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}));
   device.queue.writeBuffer(params,0,new Uint32Array([i,0,0,17]));
   groups.push([0,1].map(from=>device.createBindGroup({layout,entries:[
    {binding:0,resource:accum[from].createView()},{binding:1,resource:layers[i%20].createView()},
    {binding:2,resource:masks[i%20].createView()},{binding:3,resource:accum[1-from].createView()},
    {binding:4,resource:{buffer:params}},{binding:5,resource:curve.createView()}]})));
  }
  const read=track(device.createBuffer({size:edge*edge*4,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST}));
  async function draw(modes,readBack=false,base=photo,reset=true) {
   if(reset)device.queue.writeTexture({texture:accum[0]},base,{bytesPerRow:edge*4},size);
   const cmd=device.createCommandEncoder();let from=0;
   for(const mode of modes){
    const pass=cmd.beginComputePass();pass.setPipeline(pipeline);pass.setBindGroup(0,groups[mode][from]);
    pass.dispatchWorkgroups(edge/8,edge/8);pass.end();from=1-from;
   }
   if(readBack)cmd.copyTextureToBuffer({texture:accum[from]},{buffer:read,bytesPerRow:edge*4},size);
   device.queue.submit([cmd.finish()]);
   if(!readBack)return device.queue.onSubmittedWorkDone();
   await read.mapAsync(GPUMapMode.READ);
   try{return new Uint8Array(read.getMappedRange()).slice();}finally{read.unmap();}
  }
  const modes=Array.from({length:20},(_,i)=>i);
  const times=[];
  for(let i=0;i<24;i++){const [,ms]=await timed(()=>draw(modes));times.push(ms);}
  const matrix=[];
  for(let mode=0;mode<32;mode++){
   const pixels=await draw([mode],true);
   if(refs && [0,1,13,23,26,27].includes(mode))refs.set(mode,pixels);
   const ms=[];
   if(refs?.has(mode))for(let j=0;j<12;j++){const [,elapsed]=await timed(()=>draw([mode],false,photo,false));ms.push(elapsed);}
   let route=null;
   if(refs?.has(mode)){
    const frameTimes=[];
    for(let frame=0;frame<8;frame++){const start=performance.now();for(let k=0;k<4;k++)await draw([mode],false,photo,false);frameTimes.push(performance.now()-start);}
    const start=performance.now();
    for(let k=0;k<256;k++)await draw([mode],true,photo,false);
    route={fourTileP95Ms:percentile(frameTimes),readback256TilesMs:performance.now()-start};
   }
   matrix.push({mode,route,onePassP95Ms:ms.length?percentile(ms):null,rgba:[...pixels.slice(4096,4100)],sha256:await hex(pixels)});
  }
  const passThrough=await draw([13,27],true);
  const isolated=await draw([13,27],true,new Uint8Array(photo.length));
  device.queue.writeTexture({texture:layers[0]},isolated,{bytesPerRow:edge*4},size);
  const clipped=Uint8Array.from({length:edge*edge},(_,k)=>Math.round(255*Math.min(1,Math.abs((k%edge)-256)/16)*((k>>9)%2)));
  device.queue.writeTexture({texture:masks[0]},clipped,{bytesPerRow:edge},size);
  const groupResult=await draw([0],true);
  refs?.set('passThrough',passThrough);refs?.set('groupResult',groupResult);
  const original=passThrough;
  const old=photo.slice();
  for(let i=0;i<photo.length;i+=4)photo[i]=255-photo[i];
  const changed=await draw([13,27],true);
  photo.set(old);
  const restored=await draw([13,27],true);
  return {edge,planes:20,masks:20,passes:20,sampledPerPass:4,storagePerPass:1,
   trackedTextureBytes:edge*edge*(20*4+20+2*4)+256,stagingBytes:edge*edge*4,
   coldPipelineMs:cold,warmPipelineMs:warm,residentTileMedianMs:median(times),residentTileP95Ms:percentile(times),
   inputHash:await hex(photo),original:await hex(original),changed:await hex(changed),restored:await hex(restored),passThrough:await hex(passThrough),isolatedClipped:await hex(groupResult),matrix};
 } finally {for(const r of resources)r.destroy();}
}
export async function runBench(){
 const photo=new Uint8Array(await (await fetch('/photo-tile.rgba')).arrayBuffer());
 const alpha=photo.slice(), alphas=[0,1,2,4,16,128,255];
 for(let i=0;i<alpha.length;i+=4){alpha[i]=251;alpha[i+3]=alphas[(i/4)%7];}
 const report={ua:navigator.userAgent,photo:await workerRound(photo,512,512),alpha:await workerRound(alpha,512,512)};
 const adapter=await navigator.gpu?.requestAdapter();
 if(!adapter)return {...report,adapter:null};
 report.adapter={description:adapter.info?.description,architecture:adapter.info?.architecture,vendor:adapter.info?.vendor,limits:limitsOf(adapter.limits)};
 const device=await adapter.requestDevice();report.defaultLimits=limitsOf(device.limits);
 device.pushErrorScope('validation');
 const refs=new Map();
 const shader=await (await fetch('./composite.wgsl')).text();
 try{report.first=await stack(device,photo,shader,refs);report.seams=await (await import('./seam.js')).testSeams(device);}catch(e){report.gpuError=e.message;}
 report.validation=(await device.popErrorScope())?.message??null;
 const root=await navigator.storage.getDirectory();
 const key='i0-dirty-'+crypto.randomUUID();
 const file=await root.getFileHandle(key,{create:true});
 const writer=await file.createWritable();
 const edited=photo.slice();edited[0]^=127;
 await writer.write(edited);await writer.close();
 const beforeLoss=await stack(device,edited,shader);
 const lost=device.lost;device.destroy();report.lost=(await lost).reason;
 const second=await navigator.gpu.requestAdapter();
 const required=limitsOf(second.limits);
 const saved=new Uint8Array(await (await file.getFile()).arrayBuffer());await root.removeEntry(key);
 report.opfsRecovery={expected:await hex(edited),actual:await hex(saved)};
 const recovered=await second.requestDevice({requiredLimits:required});
 try{report.requestedLimits=limitsOf(recovered.limits);report.recovered=await stack(recovered,photo,shader);
  const afterLoss=await stack(recovered,saved,shader);
  report.opfsRecovery.beforeGPU=beforeLoss.original;report.opfsRecovery.afterGPU=afterLoss.original;}
 finally{recovered.destroy();}
 try{report.tsl=await (await import('./tsl.js')).testTSL(photo,refs);}catch(e){report.tslError=e.message;}
 return report;
}
