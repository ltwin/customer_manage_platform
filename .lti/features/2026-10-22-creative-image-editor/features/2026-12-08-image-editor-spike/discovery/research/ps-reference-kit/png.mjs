import {crc32,deflateSync,inflateSync} from 'node:zlib';

const signature=Buffer.from([137,80,78,71,13,10,26,10]);
function chunk(name,bytes) {
  const result=Buffer.alloc(12+bytes.length);
  result.writeUInt32BE(bytes.length);
  result.write(name,4,'ascii');
  bytes.copy(result,8);
  result.writeUInt32BE(crc32(result.subarray(4,-4)),result.length-4);
  return result;
}
export function png(width,height,data,level=6) {
  if(data.length!==width*height*4) throw new Error('shape mismatch');
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height,4);
  header[8]=8;
  header[9]=6;
  const line=width*4, raw=Buffer.alloc((line+1)*height);
  for(let y=0;y<height;y++) data.copy(raw,(line+1)*y+1,y*line,(y+1)*line);
  return Buffer.concat([signature,chunk('IHDR',header),chunk('sRGB',Buffer.from([0])),
    chunk('IDAT',deflateSync(raw,{level})),chunk('IEND',Buffer.alloc(0))]);
}
function paeth(a,b,c) {
  const prediction=a+b-c, da=Math.abs(prediction-a), db=Math.abs(prediction-b), dc=Math.abs(prediction-c);
  if(da<=db && da<=dc) return a;
  return db<=dc?b:c;
}
export function decode(file) {
  if(!file.subarray(0,8).equals(signature)) throw new Error('PNG signature missing');
  let width,height,channels,ended=false;
  const parts=[];
  for(let i=8;i<file.length;) {
    const n=file.readUInt32BE(i), end=i+8+n;
    if(end+4>file.length||crc32(file.subarray(i+4,end))!==file.readUInt32BE(end)) throw new Error('invalid PNG chunk');
    const type=file.toString('ascii',i+4,i+8), data=file.subarray(i+8,end);
    if(type==='IHDR') {
      width=data.readUInt32BE();height=data.readUInt32BE(4);
      channels=({2:3,6:4})[data[9]];
      if(!channels||data[8]!==8||data[10]||data[11]||data[12]||width*height>104857600) throw new Error('expected non-interlaced RGB(A)8');
    }
    if(type==='tRNS') throw new Error('export as straight RGBA8');
    if(type==='IDAT') parts.push(data);
    if(type==='IEND') {ended=true;break;}
    i=end+4;
  }
  if(!ended) throw new Error('incomplete PNG');
  const stride=width*channels, expected=(stride+1)*height;
  const raw=inflateSync(Buffer.concat(parts),{maxOutputLength:expected});
  if(raw.length!==expected) throw new Error('wrong data length');
  const rgba=Buffer.alloc(width*height*4,255);
  for(let y=0;y<height;y++) {
    const start=y*(stride+1)+1, filter=raw[start-1];
    if(filter>4) throw new Error('invalid filter');
    for(let x=0;x<stride;x++) {
      const i=start+x,left=x>=channels?raw[i-channels]:0,up=y?raw[i-stride-1]:0;
      const corner=y&&x>=channels?raw[i-stride-1-channels]:0;
      const add=[0,left,up,(left+up)>>1,paeth(left,up,corner)][filter];
      raw[i]=(raw[i]+add)&255;
      rgba[(y*width+Math.floor(x/channels))*4+(x%channels)]=raw[i];
    }
  }
  return {width,height,data:rgba};
}
