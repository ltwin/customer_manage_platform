import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const coverage = [0, 1, 2, 4, 16, 128, 255];

function splitMix32(n) {
  n = Math.imul(n ^ n >>> 16, 0x21f0aaad);
  n = Math.imul(n ^ n >>> 15, 0x735a2d97);
  return (n ^ n >>> 15) >>> 0;
}

// Coordinate indexing makes output independent of tile size and iteration order.
export async function* tiles({kind, width, height, edge, seed=1, layer=0, photo}) {
  if (!['photo','mask','neutral','seam-1k','alpha-strip','worst-entropy'].includes(kind))
    throw new Error('unknown fixture');
  if (![width,height,edge].every(n=>Number.isSafeInteger(n) && n>0 && n<=16384))
    throw new RangeError('invalid dimensions');
  const file = kind === 'photo' ? await open(photo) : null;
  try {
    for (let top=0; top<height; top+=edge) {
      for (let left=0; left<width; left+=edge) {
        const w=Math.min(edge,width-left), h=Math.min(edge,height-top);
        const data=Buffer.alloc(w*h*4);
        for (let y=0; y<h; y++) {
          const yy=top+y;
          if (file) {
            const sy=(yy+layer*7)%height;
            let x=0;
            while (x<w) {
              const sx=(left+x+layer*11)%width;
              const bytes=4*Math.min(w-x,width-sx);
              const read=await file.read(data,4*(y*w+x),bytes,4*(sy*width+sx));
              if (read.bytesRead!==bytes) throw new Error('truncated RGBA source');
              x+=bytes/4;
            }
            continue;
          }
          for (let x=0; x<w; x++) {
            const xx=left+x, i=4*(y*w+x);
            const hash=splitMix32(Math.imul(yy*width+xx+seed,0x9e3779b9));
            if (kind==='worst-entropy') data.writeUInt32LE(hash,i);
            else if (kind==='neutral') data.set([128,128,128,255],i);
            else if (kind==='mask') {
              const value=(xx+yy+layer*17)&255;
              data.set([value,value,value,255],i);
            } else if (kind==='alpha-strip') data.set([255,(xx*73)&255,247,coverage[xx%7]],i);
            else data.set([xx&255,yy&255,((xx>>3)^(yy>>3))&255,255],i);
          }
        }
        yield {left,top,w,h,data};
      }
    }
  } finally { await file?.close(); }
}

export async function* documentLayers(photo,width,height,count,edge) {
  for(let layer=0;layer<count;layer++) {
    for(const kind of [layer===1?'neutral':'photo','mask']) {
      yield {layer,kind,tiles:tiles({photo,width,height,edge,layer,kind})};
    }
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [kind='seam-1k', width='1024',height='1024',edge='256',seed='1']=process.argv.slice(2);
  const digest=createHash('sha256');
  for await (const tile of tiles({kind,width:+width,height:+height,edge:+edge,seed:+seed})) digest.update(tile.data);
  console.log(digest.digest('hex'));
}
