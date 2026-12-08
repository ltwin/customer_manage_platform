// 1024×768 visible viewport. Cache only visible mip tiles plus one pan margin.
const edge=256,viewport=[1024,768];
const clock=()=>performance.now();
const frame=()=>new Promise(r=>requestAnimationFrame(r));
const p95=times=>times.slice().sort((a,b)=>a-b)[Math.ceil(times.length*.95)-1];
const vertexWGSL=`@vertex fn vert(@builtin(vertex_index)i:u32)->@builtin(position) vec4f{
 let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}`;
const wgsl=vertexWGSL+`
@group(0) @binding(0) var pixels:texture_2d_array<f32>;
@group(0) @binding(1) var masks:texture_2d_array<f32>;
struct View{origin:vec2i,count:u32,gain:f32}; @group(0) @binding(2) var<uniform> v:View;
@fragment fn frag(@builtin(position)p:vec4f)->@location(0) vec4f{
 let pos=(vec2i(p.xy)+v.origin)%256; var c=textureLoad(pixels,pos,0,0).rgb;
 for(var i=1u;i<v.count;i++){let s=textureLoad(pixels,pos,i,0).rgb;let a=textureLoad(masks,pos,i,0).r;c=mix(c,s,a*.5);}
 return vec4f(clamp(c*v.gain,vec3f(0),vec3f(1)),1);
}`;
const glVertex=`#version 300 es
void main(){vec2 p=vec2((gl_VertexID==1)?3.:-1.,(gl_VertexID==2)?3.:-1.);gl_Position=vec4(p,0,1);}`;
const glFragment=`#version 300 es
precision highp float;precision highp sampler2DArray;
uniform sampler2DArray pixels,masks;uniform ivec2 origin;uniform int count;uniform float gain;
out vec4 color;
void main(){ivec2 q=(ivec2(gl_FragCoord.x,768.-gl_FragCoord.y)+origin)%256;
 vec3 c=texelFetch(pixels,ivec3(q,0),0).rgb;for(int i=1;i<count;i++){vec3 s=texelFetch(pixels,ivec3(q,i),0).rgb;
 float a=texelFetch(masks,ivec3(q,i),0).r;c=mix(c,s,a*.5);}color=vec4(clamp(c*gain,0.,1.),1.);}`;
async function gpuBackend(canvas,count){
 const dev=await (await navigator.gpu.requestAdapter()).requestDevice();
 const ctx=canvas.getContext('webgpu'),format=navigator.gpu.getPreferredCanvasFormat();
 ctx.configure({device:dev,format,alphaMode:'opaque'});
 const module=dev.createShaderModule({code:wgsl});
 const pipe=await dev.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vert'},fragment:{module,entryPoint:'frag',targets:[{format}]}});
 const uniform=dev.createBuffer({size:16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.UNIFORM});
 function texture(format){return dev.createTexture({size:[edge,edge,count],dimension:'2d',format,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});}
 function upload(t,layer,pixels,channels){dev.queue.writeTexture({texture:t,origin:[0,0,layer]},pixels,{bytesPerRow:edge*channels},[edge,edge,1]);}
 return {backend:'WebGPU',create(){
  const color=texture('rgba8unorm'),mask=texture('r8unorm');
  const group=dev.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:color.createView({dimension:'2d-array'})},{binding:1,resource:mask.createView({dimension:'2d-array'})},{binding:2,resource:{buffer:uniform}}]});
  return {group,color,mask,dispose(){color.destroy();mask.destroy();}};
 },upload,draw(visible,ox,oy,gain){
  const params=new ArrayBuffer(16);new Int32Array(params).set([ox,oy,count]);new Float32Array(params)[3]=gain;
  dev.queue.writeBuffer(uniform,0,params);
  const enc=dev.createCommandEncoder();
  const pass=enc.beginRenderPass({colorAttachments:[{view:ctx.getCurrentTexture().createView(),clearValue:[0,0,0,1],loadOp:'clear',storeOp:'store'}]});
  pass.setPipeline(pipe);
  for(const {tile,x,y,w,h} of visible){pass.setScissorRect(x,y,w,h);pass.setBindGroup(0,tile.group);pass.draw(3);}
  pass.end();dev.queue.submit([enc.finish()]);
 },wait:()=>dev.queue.onSubmittedWorkDone(),close(){uniform.destroy();dev.destroy();}};
}
function glBackend(canvas,count){
 const gl=canvas.getContext('webgl2',{premultipliedAlpha:false,antialias:false});
 if(!gl)throw Error('WebGL2 unavailable');
 const program=gl.createProgram();
 for(const [kind,source] of [[gl.VERTEX_SHADER,glVertex],[gl.FRAGMENT_SHADER,glFragment]]){
  const sh=gl.createShader(kind);gl.shaderSource(sh,source);gl.compileShader(sh);
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh));
  gl.attachShader(program,sh);
 }
 gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
 gl.useProgram(program);gl.enable(gl.SCISSOR_TEST);
 const loc=k=>gl.getUniformLocation(program,k);
 gl.uniform1i(loc('pixels'),0);gl.uniform1i(loc('masks'),1);gl.uniform1i(loc('count'),count);
 function texture(format){
  const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D_ARRAY,t);gl.texStorage3D(gl.TEXTURE_2D_ARRAY,1,format,edge,edge,count);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.NEAREST);return t;
 }
 const debug=gl.getExtension('WEBGL_debug_renderer_info');
 return {backend:'WebGL2',renderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),
 create(){const color=texture(gl.RGBA8),mask=texture(gl.R8);return {color,mask,dispose(){gl.deleteTexture(color);gl.deleteTexture(mask);}};},
 upload(t,i,data,channels){gl.bindTexture(gl.TEXTURE_2D_ARRAY,t);gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,i,edge,edge,1,channels===4?gl.RGBA:gl.RED,gl.UNSIGNED_BYTE,data);},
 draw(visible,ox,oy,gain){
  gl.uniform2i(loc('origin'),ox,oy);gl.uniform1f(loc('gain'),gain);
  for(const {tile,x,y,w,h} of visible){gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D_ARRAY,tile.color);gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D_ARRAY,tile.mask);gl.scissor(x,viewport[1]-y-h,w,h);gl.drawArrays(gl.TRIANGLES,0,3);}
  gl.flush();
 },async wait(){gl.finish();const err=gl.getError();if(err!==gl.NO_ERROR)throw Error('WebGL error '+err);},
 close(){gl.getExtension('WEBGL_lose_context')?.loseContext();}};
}
export async function interactive({width,height,count,webgl}){
 const canvas=document.createElement('canvas');[canvas.width,canvas.height]=viewport;document.body.append(canvas);
 const adapterWhenDisabled=webgl?Boolean(await navigator.gpu?.requestAdapter()):null;
 if(adapterWhenDisabled)throw Error('expected unavailable WebGPU adapter');
 const init=clock(),gpu=webgl?glBackend(canvas,count):await gpuBackend(canvas,count);
 const cache=new Map(),dirty=new Map();let peak=0,hits=0,misses=0;
 async function getTile(mip,x,y){
  const key=[mip,x,y].join('-');
  if(cache.has(key)){const tile=cache.get(key);cache.delete(key);cache.set(key,tile);hits++;return tile;}
  misses++;
  const response=await fetch('/pixel-tile/'+[width,height,mip,x,y].join('/'));
  if(!response.ok)throw Error('tile fetch '+response.status);
  const input=new Uint8Array(await response.arrayBuffer());
  const tile=gpu.create(),pixels=new Uint8Array(input.length),mask=new Uint8Array(edge*edge);
  for(let i=0;i<count;i++){
   const offset=(i*67*4)%input.length;pixels.set(input.subarray(offset));pixels.set(input.subarray(0,offset),input.length-offset);
   for(let k=0;k<mask.length;k++)mask[k]=(k%edge+(k>>8)+i*17)&255;
   gpu.upload(tile.color,i,pixels,4);gpu.upload(tile.mask,i,mask,1);
  }
  tile.paint=dirty.get(key)??pixels.slice();tile.key=key;
  if(dirty.has(key))gpu.upload(tile.color,count-1,tile.paint,4);
  cache.set(key,tile);peak=Math.max(peak,cache.size);
  if(cache.size>24){const oldest=cache.keys().next().value;cache.get(oldest).dispose();cache.delete(oldest);}
  return tile;
 }
 async function visible(ox,oy,mip){
  const result=[];
  for(let y=0;y<viewport[1];){
   const h=Math.min(edge-(oy+y)%edge,viewport[1]-y);
   for(let x=0;x<viewport[0];){
    const w=Math.min(edge-(ox+x)%edge,viewport[0]-x);
    const tile=await getTile(mip,(ox+x)>>8,(oy+y)>>8);result.push({tile,x,y,w,h});x+=w;
   }
   y+=h;
  }return result;
 }
 try{
  let view=await visible(0,0,0);gpu.draw(view,0,0,1);await gpu.wait();const cold=clock()-init;
  let start=clock();view=await visible(0,0,0);gpu.draw(view,0,0,1);await gpu.wait();const warm=clock()-start;
  const pan=[],slide=[];
  for(let i=0;i<32;i++){
   start=clock();const ox=i*19,oy=i*7;
   view=await visible(ox,oy,i>=16?1:0);gpu.draw(view,ox,oy,1);await gpu.wait();await frame();pan.push(clock()-start);
  }
  view=await visible(0,0,0);
  for(let i=0;i<24;i++){start=clock();gpu.draw(view,0,0,.8+i*.02);await gpu.wait();await frame();slide.push(clock()-start);}
  const brush=[], saves=[];
  for(const diameter of [32,128,512])for(const soft of [false,true]){
   const submitted=[],presented=[];
   for(let sample=0;sample<5;sample++){
    await frame();const before=clock(),cx=viewport[0]/2+sample*7,cy=viewport[1]/2,r=diameter/2;
    for(const {tile,x,y,w,h} of view){
     if(x>cx+r||x+w<cx-r||y>cy+r||y+h<cy-r)continue;
     for(let row=Math.max(0,Math.floor(cy-r-y));row<Math.min(h,cy+r-y);row++)for(let col=Math.max(0,Math.floor(cx-r-x));col<Math.min(w,cx+r-x);col++){
      const dist=Math.hypot(x+col-cx,y+row-cy)/r;
      if(dist<=1){const k=4*(row*edge+col),weight=soft?1-dist:1;tile.paint[k]+=Math.round((255-tile.paint[k])*weight);}
     }
     gpu.upload(tile.color,count-1,tile.paint,4);dirty.set(tile.key,tile.paint);
    }
    gpu.draw(view,0,0,1);submitted.push(clock()-before);await gpu.wait();await frame();presented.push(clock()-before);
   }
   brush.push({diameter,soft,submitP95Ms:p95(submitted),nextRafP95Ms:p95(presented)});
  }
  for(let i=0;i<10;i++){
   start=clock();
   const source=[...dirty.values()][i%dirty.size];
   const encoded=await new Response(new Blob([source]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
   await crypto.subtle.digest('SHA-256',encoded);const encodedAt=clock();
   const response=await fetch('/ack',{method:'POST',body:encoded});if(!response.ok)throw Error('loopback ack');
   saves.push([encodedAt-start,clock()-encodedAt]);
  }
  return {width,height,count,adapterWhenDisabled,backend:gpu.backend,renderer:gpu.renderer,coldMs:cold,warmMs:warm,panZoomP95Ms:p95(pan),adjustP95Ms:p95(slide),
   adjustFps:slide.length*1000/slide.reduce((a,b)=>a+b,0),brush,dirtyTiles:dirty.size,localEncodeHashP95Ms:p95(saves.map(s=>s[0])),loopbackAckP95Ms:p95(saves.map(s=>s[1])),hits,misses,trackedTexturePeakBytes:peak*edge*edge*count*5};
 }finally{for(const tile of cache.values())tile.dispose();gpu.close();canvas.remove();}
}
