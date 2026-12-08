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
 const {Zlib,Unzlib}=await import('/fflate.mjs');
 const header=new Uint8Array(13),view=new DataView(header.buffer);
 view.setUint32(0,width);view.setUint32(4,height);header.set([8,6],8);
 const parts=[new Uint8Array(signature),...chunk('IHDR',header)], compressed=[];
 const zip=new Zlib({level:quality},data=>{compressed.push(data);parts.push(...chunk('IDAT',data));});
 const stride=4*width,rows=16;
 for(let y=0;y<height;y+=rows){
  const n=Math.min(rows,height-y),scan=new Uint8Array(n*(stride+1));
  for(let j=0;j<n;j++)scan.set(rgba.subarray((y+j)*stride,(y+j+1)*stride),j*(stride+1)+1);
  zip.push(scan,y+n===height);
 }
 parts.push(...chunk('IEND',new Uint8Array()));
 return {blob:new Blob(parts,{type:'image/png'}),decode(){
  let offset=0,max=0;
  const unzip=new Unzlib(data=>{
   for(const value of data){const col=offset%(stride+1),row=Math.floor(offset/(stride+1));if(col)max=Math.max(max,Math.abs(value-rgba[row*stride+col-1]));else if(value!==0)throw Error('bad filter');offset++;}
  });
  compressed.forEach((part,i)=>unzip.push(part,i===compressed.length-1));
  if(offset!==height*(stride+1))throw Error('PNG truncated');return max;
 }};
}
async function finish(){
 const start=performance.now();let blob,decodePng;
 if(format==='png'){const png=await encodePng();blob=png.blob;decodePng=png.decode;}
 else {
  const codec=format==='jpeg'?'jpeg':'webp', api=await import('/'+codec+'/encode.js');
  const settings=format==='jpeg'?{quality}:quality==='lossless'?{lossless:1,exact:1,method:1}:{quality,method:1};
  const data=await api.default({width,height,data:rgba},settings);
  blob=new Blob([data],{type:'image/'+format});
 }
 const encodedAt=performance.now(),magic=[...new Uint8Array(await blob.slice(0,12).arrayBuffer())];
 const outputAt=performance.now();
 let maxAbsDiff;
 if(decodePng)maxAbsDiff=decodePng();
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
  else self.postMessage(await finish());
 }catch(e){self.postMessage({error:e.message});}
};
