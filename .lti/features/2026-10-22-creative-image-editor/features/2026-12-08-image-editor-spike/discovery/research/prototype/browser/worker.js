async function transform(bytes,format,unpack=false) {
 const stream=unpack?new DecompressionStream(format):new CompressionStream(format);
 const data=new Blob([bytes]).stream().pipeThrough(stream);
 return new Uint8Array(await new Response(data).arrayBuffer());
}
const equal=(a,b)=>a.length===b.length && a.every((v,i)=>v===b[i]);
self.onmessage=async({data:{rgba,width,height}})=>{
 const rows=[];
 for(const codec of ['deflate','zstd','png','webp']) {
  const t=performance.now();
  try {
   let encoded,decoded;
   if(codec==='png'||codec==='webp') {
    // Native ImageEncoder is optional. Preserve hidden RGB via straight byte input.
    if(codec==='png'){
     const bpp=width*4, scan=new Uint8Array((bpp+1)*height);
     for(let y=0;y<height;y++)scan.set(rgba.subarray(y*bpp,(y+1)*bpp),y*(bpp+1)+1);
     const zipped=await transform(scan,'deflate');
     const chunk=(type,bytes)=>{
      const b=new Uint8Array(12+bytes.length), view=new DataView(b.buffer);
      view.setUint32(0,bytes.length);b.set(new TextEncoder().encode(type),4);b.set(bytes,8);
      let crc=0xffffffff;
      for(const v of b.subarray(4,-4)){crc^=v;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
      view.setUint32(8+bytes.length,~crc);return b;
     };
     const header=new Uint8Array(13),v=new DataView(header.buffer);
     v.setUint32(0,width);v.setUint32(4,height);header.set([8,6],8);
     encoded=new Uint8Array(await new Blob([new Uint8Array([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zipped),chunk('IEND',new Uint8Array())]).arrayBuffer());
     const data=await transform(encoded.subarray(41,41+zipped.length),'deflate',true);
     decoded=new Uint8Array(rgba.length);
     for(let y=0;y<height;y++)decoded.set(data.subarray(y*(bpp+1)+1,(y+1)*(bpp+1)),y*bpp);
    }else {
     const {default:encode}=await import('/webp/encode.js');
     const {default:decode}=await import('/webp/decode.js');
     encoded=new Uint8Array(await encode({data:rgba,width,height},{lossless:1,exact:1,method:2}));
     decoded=(await decode(encoded.buffer)).data;
    }
   }else{encoded=await transform(rgba,codec);decoded=await transform(encoded,codec,true);}
   rows.push({codec,bytes:encoded.length,magic:[...encoded.slice(0,12)],equal:equal(rgba,decoded),ms:performance.now()-t});
  }catch(e){rows.push({codec,error:e.message});}
 }
 try {
  const root=await navigator.storage.getDirectory(), name='i0-'+crypto.randomUUID();
  const file=await root.getFileHandle(name,{create:true});
  try{
   const handle=await file.createSyncAccessHandle();
   try {
    const start=performance.now();handle.write(rgba,{at:0});handle.flush();
    const writeMs=performance.now()-start, out=new Uint8Array(rgba.length), readAt=performance.now();
    handle.read(out,{at:0});
    rows.push({opfsBytes:rgba.length,writeMs,readMs:performance.now()-readAt,equal:equal(out,rgba)});
   }finally{handle.close();}
  }finally{await root.removeEntry(name);}
 }catch(e){rows.push({opfsError:e.message});}
 self.postMessage(rows);
};
