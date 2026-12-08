import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';

// Chrome creates its own loopback debugger port for this disposable profile.
export async function observeTabs(url){
 const profile=await mkdtemp(join(tmpdir(),'i0-chrome-'));
 const chrome=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--user-data-dir='+profile,'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--no-first-run','--no-default-browser-check','--disable-features=WebGPUService','--use-angle=metal',url],{stdio:'ignore'});
 const exited=once(chrome,'exit');let ws;
 try{
  let info;
  for(let n=0;n<60&&!info;n++){try{info=await readFile(join(profile,'DevToolsActivePort'),'utf8');}catch{await sleep(100);}}
  if(!info)throw Error('temporary Chrome did not start');
  const [port,path]=info.trim().split('\n');ws=new WebSocket('ws://127.0.0.1:'+port+path);await once(ws,'open');
  let seq=0;const calls=new Map();
  ws.onmessage=e=>{const msg=JSON.parse(e.data);const done=calls.get(msg.id);if(done){calls.delete(msg.id);msg.error?done.reject(Error(msg.error.message)):done.resolve(msg.result);}};
  const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++seq;calls.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,sessionId}));});
  let page;
  for(let i=0;i<50&&!page;i++){page=(await send('Target.getTargets')).targetInfos.find(t=>t.url===url);if(!page)await sleep(100);}
  const {sessionId}=await send('Target.attachToTarget',{targetId:page.targetId,flatten:true});
  const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},sessionId);if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;};
  for(let i=0;i<50;i++){if(await evaluate('location.href')===url && await evaluate('document.readyState')==='complete')break;await sleep(100);}
  await evaluate("import("+JSON.stringify(new URL('webgl.js',url).href)+").then(m=>{window.probe=m.alphaReadback();})");
  const snapshot=()=>evaluate('({visibility:document.visibilityState,frames:window.probe.frames(),alpha:window.probe.read()})');
  const before=await snapshot();
  const other=await send('Target.createTarget',{url:'about:blank',newWindow:false,background:false});
  await send('Target.activateTarget',{targetId:other.targetId});await sleep(400);
  const hiddenStart=await snapshot();await sleep(3000);const hiddenEnd=await snapshot();
  await send('Target.activateTarget',{targetId:page.targetId});await sleep(350);
  const resumed=await snapshot();await evaluate('window.probe.close()');return {before,hiddenStart,hiddenEnd,resumed};
 }finally{
  ws?.close();chrome.kill('SIGTERM');await exited;await rm(profile,{recursive:true,force:true});
 }
}
