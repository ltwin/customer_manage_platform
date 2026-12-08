export async function testSeams(device) {
 const code=await (await fetch('./seam.wgsl')).text();
 const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'main'}});
 const width=997,height=1003;
 async function render(edge){
  const image=new Uint8Array(width*height*4);
  for(let y=0;y<height;y+=edge) for(let x=0;x<width;x+=edge){
   const w=Math.min(edge,width-x),h=Math.min(edge,height-y);
   const points=[[x,y],[x+w,y],[x,y+h],[x+w,y+h]].map(([px,py])=>{
    const a=px+.5-512,b=py+.5-512;
    return [(.965925826*a+.258819045*b)/1.37+511.5,(-.258819045*a+.965925826*b)/1.37+511.5];
   });
   // Include the interpolation neighbour and a one-pixel rounding margin.
   const clip=v=>Math.max(0,Math.min(1023,v));
   const l=clip(Math.floor(Math.min(...points.map(p=>p[0])))-1),t=clip(Math.floor(Math.min(...points.map(p=>p[1])))-1);
   const r=clip(Math.ceil(Math.max(...points.map(p=>p[0])))+1),b=clip(Math.ceil(Math.max(...points.map(p=>p[1])))+1);
   const sw=r-l+1,sh=b-t+1,src=new Uint8Array(sw*sh*4);
   for(let j=0;j<sh;j++)for(let i=0;i<sw;i++)src.set([(l+i)&255,(t+j)&255,(((l+i)>>3)^((t+j)>>3))&255,255],4*(j*sw+i));
   const input=device.createTexture({size:[sw,sh],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
   const output=device.createTexture({size:[w,h],format:'rgba8unorm',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC});
   const reg=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
   const stride=Math.ceil(w*4/256)*256;
   const read=device.createBuffer({size:h*stride,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
   try{
    device.queue.writeBuffer(reg,0,new Int32Array([x,y,l,t]));
    device.queue.writeTexture({texture:input},src,{bytesPerRow:sw*4},[sw,sh]);
    const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:input.createView()},{binding:1,resource:output.createView()},{binding:2,resource:{buffer:reg}}]});
    const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();
    encoder.copyTextureToBuffer({texture:output},{buffer:read,bytesPerRow:stride},[w,h]);
    device.queue.submit([encoder.finish()]);await read.mapAsync(GPUMapMode.READ);
    const mapped=new Uint8Array(read.getMappedRange());
    for(let j=0;j<h;j++)image.set(mapped.subarray(j*stride,j*stride+w*4),4*((y+j)*width+x));
    read.unmap();
   }finally{for(const resource of [input,output,reg,read])resource.destroy();}
  }
  return image;
 }
 const full=await render(1024);
 const results=[];
 for(const edge of [256,512]){
  const tiled=await render(edge);let maxAbsDiff=0,first=null;
  for(let i=0;i<full.length;i++){
   const d=Math.abs(full[i]-tiled[i]);maxAbsDiff=Math.max(maxAbsDiff,d);
   if(d&&!first)first={x:(i>>2)%width,y:Math.floor((i>>2)/width),full:[...full.slice(i&~3,(i&~3)+4)],tiled:[...tiled.slice(i&~3,(i&~3)+4)]};
  }
  results.push({edge,width,height,maxAbsDiff,first});
 }
 return results;
}
