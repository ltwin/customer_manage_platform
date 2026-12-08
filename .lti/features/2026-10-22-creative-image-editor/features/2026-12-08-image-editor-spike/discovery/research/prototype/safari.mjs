import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';

export async function safari(url) {
 const portProbe=createServer();
 await new Promise(r=>portProbe.listen(0,'127.0.0.1',r));
 const port=portProbe.address().port;
 await new Promise(r=>portProbe.close(r));
 const proc=spawn('safaridriver',['-p',String(port)],{stdio:'ignore'});
 const endpoint='http://127.0.0.1:'+port;
 let id;
 async function call(path,body,method=body?'POST':'GET') {
  const reply=await fetch(endpoint+path,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const {value}=await reply.json();if(!reply.ok)throw Error(value.message);return value;
 }
 try {
  let ready=false;
  for(let i=0;i<40;i++){try{await call('/status');ready=true;break;}catch{await sleep(150);}}
  if(!ready)throw Error('safaridriver did not respond');
  const session=await call('/session',{capabilities:{alwaysMatch:{browserName:'safari'}}});
  id='/session/'+session.sessionId;
  await call(id+'/timeouts',{script:300000,pageLoad:30000});
  await call(id+'/url',{url});
  const result=await call(id+'/execute/async',{script:"const finish=arguments[arguments.length-1]; import('/bench.js').then(m=>m.runBench()).then(finish,e=>finish({error:String(e)}));",args:[]});
  return {browserVersion:session.capabilities.browserVersion,...result};
 } finally {
  try{if(id)await call(id,undefined,'DELETE');}finally{proc.kill();}
 }
}
