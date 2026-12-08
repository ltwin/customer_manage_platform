import {execFile,spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
const execute=promisify(execFile);
async function footprints(session){
 const {processInfo}=await session.send('SystemInfo.getProcessInfo'), result=[];
 for(const {id,type} of processInfo.filter(p=>['renderer','GPU'].includes(p.type))){
  try{
   const {stdout}=await execute('footprint',['--noCategories','-f','bytes','-p',String(id)]);
   result.push({type,current:+stdout.match(/phys_footprint:\s+(\d+)/)[1],lifetimePeak:+stdout.match(/phys_footprint_peak:\s+(\d+)/)[1]});
  }catch(e){result.push({type,error:e.code||e.message});}
 }
 return result;
}
import {createServer} from 'node:http';
import {readFile,open} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
const [frontend,cache,backend='metal',codecDir]=process.argv.slice(2);
if(!frontend||!cache||!codecDir)throw Error('frontend cache metal|swiftshader codec-node-modules');
const require=createRequire(join(resolve(frontend),'package.json'));
const {chromium}=require('playwright');
const root=fileURLToPath(new URL('./browser/',import.meta.url));
const image=await open(join(cache,'orion-8192x8192.rgba'));
const tile=Buffer.alloc(512*512*4);
try{for(let y=0;y<512;y++)await image.read(tile,y*512*4,512*4,y*8192*4);}finally{await image.close();}
const allowed=new Set(['bench.js','worker.js','composite.wgsl','shortcuts.html','tsl.js','seam.js','seam.wgsl','exports.js','export-worker.js','webgl.js','viewport.js']);
const nonce=crypto.randomUUID();
let submitResult;
const submitted=new Promise(resolve=>{submitResult=resolve;});
const server=createServer(async(req,res)=>{
 try{
  const path=new URL(req.url,'http://localhost').pathname.slice(1);
  let data,type='text/javascript';
  if(backend==='safari-page'&&path==='measure-'+nonce&&req.method==='POST'){
   let body='';for await(const part of req){body+=part;if(body.length>512000)throw Error('unexpected result size');}
   submitResult(JSON.parse(body));res.writeHead(204).end();return;
  }
  if(backend==='safari-page'&&path==='start-'+nonce){
   let html='<!doctype html><meta charset=utf-8><title>I0 Safari 图像测量</title><script type="importmap">{"imports":{"three/webgpu":"/three.webgpu.js","three/tsl":"/three.tsl.js"}}</script><p id="status">正在本页测量图像分块。</p><script type="module">const report={};try{const m=await import("/bench.js");report.bench=await m.runBench();}catch(e){report.error=String(e)} try{const v=await import("/viewport.js"); report.viewports=[];for(const [width,height,count] of [[9504,6336,10],[8192,8192,20]])report.viewports.push(await v.interactive({width,height,count,webgl:false}));}catch(e){report.viewportError=String(e)}await fetch("/measure-'+nonce+'",{method:"POST",body:JSON.stringify(report)});document.getElementById("status").textContent="采集结束，可以关闭此标签页。";</script>';
   if(process.argv[6]==='interaction'){
    const start=html.indexOf('const report={};'),end=html.indexOf('await fetch("/measure-');
    html=html.slice(0,start)+`const report={ua:navigator.userAgent,rows:[]};try{
     const {interactive}=await import('/viewport.js');
     for(const [width,height,count] of [[9504,6336,10],[8192,8192,20]]){
      report.rows.push(await interactive({width,height,count,webgl:false,trial:'interaction'}));
     }
    }catch(e){report.error=String(e)}`+html.slice(end);
   }
   if(process.argv[6]==='export'){
    const start=html.indexOf('const report={};'),end=html.indexOf('await fetch("/measure-');
    html=html.slice(0,start)+`const report={ua:navigator.userAgent,rows:[]};const m=await import('/exports.js');for(const [width,height] of [[8192,8192],[9504,6336],[10240,10240]]){for(const [format,quality] of [['png',1],['jpeg',85],['webp',85]]){const spec={width,height,format,quality,fixture:'orion'};try{report.rows.push(await m.exportOne(spec));}catch(e){report.rows.push({...spec,error:e.message});}}}const c=document.createElement('canvas');c.width=7;c.height=1;const blob=await new Promise(r=>c.toBlob(r,'image/webp'));report.nativeWebp={type:blob?.type,magic:blob?[...new Uint8Array(await blob.slice(0,12).arrayBuffer())]:null};`+html.slice(end);
   }
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);return;
  }
  if(path==='favicon.ico'){res.writeHead(204).end();return;}
  if(!path && new URL(req.url,'http://localhost').searchParams.get('case')==='shortcuts'){res.writeHead(302,{Location:'/shortcuts.html'}).end();return;}
  if(!path){data='<!doctype html><meta charset="utf-8"><title>I0 benchmark</title><script type="importmap">{"imports":{"three/webgpu":"/three.webgpu.js","three/tsl":"/three.tsl.js"}}</script>';type='text/html';}
  else if(path==='photo-tile.rgba'){data=tile;type='application/octet-stream';}
  else if(['three.webgpu.js','three.tsl.js','three.core.js'].includes(path)){data=await readFile(join(frontend,'node_modules/three/build',path));}
  else if(allowed.has(path)){data=await readFile(join(root,path));if(path.endsWith('html'))type='text/html';}
  else if(path==='stroke' && req.method==='POST'){
   const batch=await new Response(req,{headers:{'Content-Type':req.headers['content-type']}}).formData();
   let tiles=0,bytes=0;
   for(const [,file] of batch){
    const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
    if(Buffer.from(digest).toString('hex')!==file.name)throw Error('tile digest mismatch');
    tiles++;bytes+=file.size;
   }
   res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({tiles,bytes}));return;
  }
  else if(path==='ack' && req.method==='POST'){for await(const ignored of req){}res.writeHead(204).end();return;}
  else if(/^pixel-tile\/(8192|9504)\/(8192|6336)\/[012]\/\d+\/\d+$/.test(path)){
   const [,w,h,mip,tx,ty]=path.split('/').map(Number);const step=1<<mip;
   const file=await open(join(cache,'orion-'+w+'x'+h+'.rgba'));data=Buffer.alloc(256*256*4);
   const line=Buffer.alloc(256*step*4);
   try{for(let j=0;j<256;j++){
    const pos=((ty*256+j)*step*w+tx*256*step)*4;
    if((await file.read(line,0,line.length,pos)).bytesRead!==line.length)throw Error('invalid source rectangle');
    for(let k=0;k<256;k++)line.copy(data,(j*256+k)*4,k*step*4,k*step*4+4);
   }}finally{await file.close();}type='application/octet-stream';
  }
  else if(/^strip\/(orion|entropy)\/(8192|9504|10240)\/(8192|6336|10240)\/\d+$/.test(path)){
   const [,fixture,w,h,y]=path.split('/');const width=+w,height=+h,top=+y;
   if(top>=height||top%64)throw Error('invalid strip');
   data=Buffer.alloc(width*4*Math.min(64,height-top));
   if(fixture==='entropy'){
    for(let i=0;i<data.length/4;i++){
     let v=Math.imul(top*width+i+1,0x9e3779b9);
     v=Math.imul(v^(v>>>16),0x21f0aaad);v=Math.imul(v^(v>>>15),0x735a2d97);data.writeUInt32LE((v^(v>>>15))>>>0,4*i);
    }
   }else{
    const file=await open(join(cache,'orion-'+w+'x'+h+'.rgba'));try{if((await file.read(data,0,data.length,top*width*4)).bytesRead!==data.length)throw Error('short strip');}finally{await file.close();}
   }
   type='application/octet-stream';
  }else if(path==='fflate.mjs'){data=await readFile(join(codecDir,'fflate/esm/browser.js'));}
  else if(/^jpeg\/(encode|decode|meta|utils)\.js$|^jpeg\/codec\/(enc|dec)\/mozjpeg_(enc|dec)\.(js|wasm)$/.test(path)){
   data=await readFile(join(codecDir,'@jsquash',path));if(path.endsWith('.wasm'))type='application/wasm';
  }
  else if(/^webp\/(encode|decode|meta|utils)\.js$|^webp\/codec\/(enc|dec)\/webp_(enc|enc_simd|dec)\.(js|wasm)$/.test(path)){
   data=await readFile(join(codecDir,'@jsquash',path));
   if(path==='webp/encode.js')data=data.toString().replace("'wasm-feature-detect'","'/wasm-feature-detect.js'");
   if(path.endsWith('.wasm'))type='application/wasm';
  }else if(path==='wasm-feature-detect.js'){data=await readFile(join(codecDir,'wasm-feature-detect/dist/esm/index.js'));}
  else {res.writeHead(404).end();return;}
  res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'}).end(data);
 }catch(e){res.writeHead(500).end(String(e));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 if(backend==='native-hidden'){
  const {observeTabs}=await import('./visibility.mjs');
  console.log(JSON.stringify(await observeTabs('http://127.0.0.1:'+server.address().port+'/'),null,2));
 }else if(backend==='safari-page'){
  await execute('open',['-a','Safari','http://127.0.0.1:'+server.address().port+'/start-'+nonce]);
  let timer;
  try{console.log(JSON.stringify(await Promise.race([submitted,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('local measurement page did not finish')),process.argv[6]==='export'?600000:150000);})]),null,2));}finally{clearTimeout(timer);}
 }else if(backend==='safari'){
  const {safari}=await import('./safari.mjs');
  console.log(JSON.stringify(await safari('http://127.0.0.1:'+server.address().port+'/'),null,2));
 }else{
 const args=backend==='swiftshader'?['--use-angle=swiftshader','--use-webgpu-adapter=swiftshader','--enable-unsafe-swiftshader']:['--use-angle=metal','--enable-gpu'];
 browser=await chromium.launch({channel:'chrome',headless:true,args:[...args,...(backend==='gl'?['--disable-features=WebGPUService']:['--enable-unsafe-webgpu','--ignore-gpu-blocklist'])]});
 const system=await browser.newBrowserCDPSession();
 const context=await browser.newContext();
 const page=await context.newPage();
 page.on('console',msg=>{if(['error','warning'].includes(msg.type()))console.error(msg.text());});
 await page.goto('http://127.0.0.1:'+server.address().port+'/');
 if(process.argv[6]==='shortcuts'){
  const url='http://127.0.0.1:'+server.address().port+'/shortcuts.html';
  await page.goto(url);const keys=await page.locator('select option').evaluateAll(nodes=>nodes.map(n=>n.value));
  const rows=[];
  for(const key of keys){
   const disposable=await context.newPage();await disposable.goto(url+'?key='+encodeURIComponent(key));
   try{
    if(key==='Alt+Click')await disposable.locator('button').last().click({modifiers:['Alt']});
    else await disposable.keyboard.press(key.replace('Cmd+','Meta+').replace(/(^|\+)([A-Z])$/,(_s,sep,k)=>sep+'Key'+k));
    const text=await disposable.locator('#result').textContent({timeout:1000});
    rows.push({key,record:text?JSON.parse(text):null});
   }catch(e){rows.push({key,error:String(e).split('\n')[0]});}
   if(!disposable.isClosed())await disposable.close();
  }
  console.log(JSON.stringify({browser:browser.version(),method:'Playwright DOM input; physical browser dispatch unmeasured',rows},null,2));
 }else if(process.argv[6]==='layer-files'){
  for(const [width,height] of [[9504,6336],[10240,10240]])for(let n=0;n<2;n++){
   const name='layers-'+width+'-'+n+'.png';
   await page.evaluate(async({width,height,name})=>{
    const {exportOne}=await import('/exports.js');
    const file=await exportOne({width,height,fixture:'orion',format:'png',quality:1,layeredFile:true});
    const link=document.createElement('a');link.download=name;link.href=URL.createObjectURL(file);
    window.saveLayerFile=()=>{link.click();setTimeout(()=>URL.revokeObjectURL(link.href),3000);};
   },{width,height,name});
   const pending=page.waitForEvent('download');
   await page.evaluate(()=>window.saveLayerFile());
   await (await pending).saveAs(join(cache,name));
  }
  const {stdout}=await execute('python3',[fileURLToPath(new URL('./compare-files.py',import.meta.url)),cache]);
  process.stdout.write(stdout);
 }else if(['viewport','interaction','invalidation'].includes(process.argv[6])){
  for(const [width,height,count] of [[9504,6336,10],[8192,8192,20]]){
   const spec={width,height,count,webgl:backend==='gl',trial:process.argv[6]};
   const before=await footprints(system);
   const result=await page.evaluate(async s=>(await import('/viewport.js')).interactive(s),spec);
   console.log(JSON.stringify({...result,before,after:await footprints(system)}));
  }
 }else if(['export','export-extra','export-peak'].includes(process.argv[6])){
  const trial=process.argv[6];
  for(const [width,height] of [[8192,8192],[9504,6336],[10240,10240]]){
   if(trial==='export-peak'&&width!==10240)continue;
   const settings=trial==='export-extra'?[['png',6],['jpeg',92],['jpeg',95],['jpeg',100],['webp',92],['webp',95]]:trial==='export-peak'?[['png',1],['webp','lossless']]:[['png',1],['jpeg',85],['webp',85],['webp','lossless']];
   for(const fixture of ['orion','entropy'])for(const [format,quality] of settings){
    const spec={width,height,fixture,format,quality};
    const before=await footprints(system);
    let result;
    try{result=await page.evaluate(async s=>(await import('/exports.js')).exportOne(s),spec);}
    catch(e){result={...spec,error:e.message.split('\n')[0]};}
    console.log(JSON.stringify({...result,browser:browser.version(),before,after:await footprints(system)}));
   }
  }
 }else{
 const output=await page.evaluate(async()=>await (await import('/bench.js')).runBench());
 const json=JSON.stringify({requestedBackend:backend,browserVersion:browser.version(),...output},null,2);
 console.log(json);
 if(backend==='metal'){
  const check=spawnSync('python3',[fileURLToPath(new URL('./verify-metal.py',import.meta.url)),'-'],{input:json,encoding:'utf8'});
  if(check.status!==0)throw Error(check.error?.message||check.stderr||'Metal verification failed');
 }
 }
 }
}finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
