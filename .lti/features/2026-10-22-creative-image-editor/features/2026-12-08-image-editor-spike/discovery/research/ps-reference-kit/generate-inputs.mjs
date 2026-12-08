import {createHash} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {png} from './png.mjs';

const dir=process.argv[2];
if(!dir) throw new Error('pass an output directory');
mkdirSync(dir,{recursive:true});
const hashes={};
for(const name of ['base','source']) {
  const width=256,height=128,rgba=Buffer.alloc(width*height*4);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const gray=[x,x,x,255];
    const rgb=[x,(x*7)%256,(255-x),255];
    const skin=[Math.min(255,x+44),Math.floor(x*0.78),Math.floor(x*0.66),255];
    const input=name==='base'?[gray,rgb,skin,[128,128,128,255]]:[[255-x,232,x,255],[255,0,158,x],skin,[x,128,255-x,255]];
    rgba.set(input[Math.floor(y/32)],4*(y*width+x));
  }
  const bytes=png(width,height,rgba);
  writeFileSync(join(dir,name+'.png'),bytes);
  hashes[name]=createHash('sha256').update(bytes).digest('hex');
}
console.log(JSON.stringify(hashes,null,2));
