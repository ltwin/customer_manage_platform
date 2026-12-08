import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
const source=await open(process.argv[2]),ids=[];
try{
 for(let i=0;i<1024;i++){
  const bytes=Buffer.alloc(4096);
  if((await source.read(bytes,0,bytes.length,i*16384)).bytesRead!==bytes.length)throw Error('short source');
  ids.push(createHash('sha256').update(bytes).digest('hex'));
 }
}finally{await source.close();}
const held=new Set(ids.filter((_,i)=>i%10!==0));
const server=createServer(async(req,res)=>{
 if(req.method!=='POST'||req.url!=='/missing'){res.writeHead(404).end();return;}
 let s='';for await(const chunk of req){s+=chunk;if(s.length>1<<17){res.writeHead(413).end();return;}}
 const keys=JSON.parse(s);
 res.end(JSON.stringify(keys.filter(k=>!held.has(k))));
});
server.listen(0,'127.0.0.1');await once(server,'listening');
try{
 for(const batch of [1,64,256,1024]){
  const timings=[];let requested=0,missing=0;
  for(let i=0;i<ids.length;i+=batch){
   const body=JSON.stringify(ids.slice(i,i+batch)),start=performance.now();
   const r=await fetch('http://127.0.0.1:'+server.address().port+'/missing',{method:'POST',body});
   missing+=(await r.json()).length;requested+=body.length;timings.push(performance.now()-start);
  }
  console.log(JSON.stringify({batch,requests:timings.length,requested,missing,totalMs:timings.reduce((a,b)=>a+b),p95Ms:timings.sort((a,b)=>a-b)[Math.ceil(timings.length*.95)-1]}));
 }
}finally{server.closeAllConnections();server.close();}
