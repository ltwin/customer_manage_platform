let rgba,width,height,format,quality;
const signature=[137,80,78,71,13,10,26,10];
const crcTable=Uint32Array.from({length:256},(_,v)=>{for(let n=0;n<8;n++)v=v&1?(v>>>1)^0xedb88320:v>>>1;return v;});
function chunk(type,data){
 const header=new Uint8Array(8),view=new DataView(header.buffer);view.setUint32(0,data.length);
 header.set(new TextEncoder().encode(type),4);
 let crc=0xffffffff;
 for(const b of header.subarray(4))crc=(crc>>>8)^crcTable[(crc^b)&255];
 for(const b of data)crc=(crc>>>8)^crcTable[(crc^b)&255];
 const tail=new Uint8Array(4);new DataView(tail.buffer).setUint32(0,~crc);
 return [header,data,tail];
}
async function encodePng() {
 const {Zlib}=await import('/fflate.mjs');
 const header=new Uint8Array(13),view=new DataView(header.buffer);
 view.setUint32(0,width);view.setUint32(4,height);header.set([8,6],8);
 const parts=[new Uint8Array(signature),...chunk('IHDR',header)];
 const zip=new Zlib({level:quality},data=>{parts.push(...chunk('IDAT',data));});
 const stride=4*width,rows=16;
 for(let y=0;y<height;y+=rows){
  const n=Math.min(rows,height-y),scan=new Uint8Array(n*(stride+1));
  for(let j=0;j<n;j++)scan.set(rgba.subarray((y+j)*stride,(y+j+1)*stride),j*(stride+1)+1);
  zip.push(scan,y+n===height);
 }
 parts.push(...chunk('IEND',new Uint8Array()));
 return new Blob(parts,{type:'image/png'});
}
// Reader for the encoder's RGBA8/filter-0 profile. Parse the completed file
// independently of the encoder buffers and verify each chunk before inflation.
async function comparePng(blob) {
 const {Unzlib}=await import('/fflate.mjs');
 const bytes=async(start,end)=>new Uint8Array(await blob.slice(start,end).arrayBuffer());
 const sig=await bytes(0,8);
 if(!signature.every((v,i)=>sig[i]===v))throw Error('PNG signature');
 const stride=width*4;
 let offset=0,max=0,ended=false,hasData=false;
 const unzip=new Unzlib(data=>{
  for(const value of data){
   const col=offset%(stride+1),row=Math.floor(offset/(stride+1));
   if(row>=height)throw Error('excess PNG rows');
   if(col)max=Math.max(max,Math.abs(value-rgba[row*stride+col-1]));
   else if(value!==0)throw Error('unexpected filter');
   offset++;
  }
 });
 for(let at=8;at<blob.size;){
  const head=await bytes(at,at+8);
  const n=new DataView(head.buffer).getUint32(0),end=at+12+n;
  if(end>blob.size)throw Error('truncated PNG chunk');
  const type=String.fromCharCode(...head.subarray(4));
  const data=await bytes(at+8,end-4),tail=await bytes(end-4,end);
  let crc=0xffffffff;
  for(const b of head.subarray(4))crc=(crc>>>8)^crcTable[(crc^b)&255];
  for(const b of data)crc=(crc>>>8)^crcTable[(crc^b)&255];
  if((~crc>>>0)!==new DataView(tail.buffer).getUint32(0))throw Error('PNG CRC '+type);
  if(at===8 && type==='IHDR'){
   const view=new DataView(data.buffer);
   if(n!==13||view.getUint32(0)!==width||view.getUint32(4)!==height||
      String(data.slice(8))!=='8,6,0,0,0')throw Error('PNG dimensions or format');
  }else if(at>8 && type==='IDAT'){unzip.push(data,false);hasData=true;}
  else if(type==='IEND' && hasData && n===0 && end===blob.size){unzip.push(new Uint8Array(),true);ended=true;}
  else throw Error('unexpected PNG chunk '+type);
  at=end;
 }
 if(!ended||offset!==height*(stride+1))throw Error('incomplete PNG');
 return max;
}
async function finish(){
 const start=performance.now();let blob;
 if(format==='png'){blob=await encodePng();}
 else {
  const codec=format==='jpeg'?'jpeg':'webp', api=await import('/'+codec+'/encode.js');
  const settings=format==='jpeg'?{quality}:quality==='lossless'?{lossless:1,exact:1,method:1}:{quality,method:1};
  const data=await api.default({width,height,data:rgba},settings);
  blob=new Blob([data],{type:'image/'+format});
 }
 const encodedAt=performance.now(),magic=[...new Uint8Array(await blob.slice(0,12).arrayBuffer())];
 const outputAt=performance.now();
 let maxAbsDiff;
 if(format==='png')maxAbsDiff=await comparePng(blob);
 else{
  const codec=await import('/'+format+'/decode.js');
  const back=await codec.default(await blob.arrayBuffer());
  if(back.width!==width||back.height!==height)throw Error('decoded dimensions');
  maxAbsDiff=0;
  for(let i=0;i<rgba.length;i++)maxAbsDiff=Math.max(maxAbsDiff,Math.abs(back.data[i]-rgba[i]));
 }
 return {encodedBytes:blob.size,mime:blob.type,magic,encodeMs:encodedAt-start,outputMs:outputAt-encodedAt,decodeMs:performance.now()-outputAt,maxAbsDiff};
}
self.onmessage=async({data})=>{
 try{
  if(data.command==='start'){
   ({width,height,format,quality}=data);rgba=new Uint8Array(width*height*4);self.postMessage({ready:true});
  }else if(data.command==='strip'){rgba.set(data.rgba,data.offset);self.postMessage({stored:true});}
  else if(data.command==='file'){
   const blob=await encodePng();
   const maxAbsDiff=await comparePng(blob);
   if(maxAbsDiff!==0)throw Error('final PNG differs from GPU readback by '+maxAbsDiff);
   self.postMessage({blob});
  }
  else self.postMessage(await finish());
 }catch(e){self.postMessage({error:e.message});}
};
