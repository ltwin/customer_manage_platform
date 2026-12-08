import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {decode,png} from './png.mjs';

function compare(a,b) {
  assert.deepEqual([a.width,a.height],[b.width,b.height]);
  const sum=[0,0,0,0], squared=[0,0,0,0], max=[0,0,0,0], over=[0,0,0];
  let first=null;
  const heat=Buffer.alloc(a.data.length);
  for(let i=0;i<a.data.length;i+=4) {
    let peak=0;
    for(let c=0;c<4;c++) {
      const delta=Math.abs(a.data[i+c]-b.data[i+c]);
      if(delta && !first) first={x:(i/4)%a.width,y:Math.floor(i/4/a.width),channel:c,delta};
      sum[c]+=delta;squared[c]+=delta*delta;max[c]=Math.max(max[c],delta);peak=Math.max(peak,delta);
    }
    heat[i]=Math.min(255,peak*24);heat[i+3]=255;
    for(const [j,threshold] of [1,2,4].entries()) if(peak>threshold) over[j]++;
  }
  const count=a.width*a.height;
  return {heat,metrics:{first,max,mae:sum.map(x=>x/count),rmse:squared.map(x=>Math.sqrt(x/count)),fractionOver1_2_4:over.map(x=>x/count)}};
}
if(process.argv[2]==='--self-test') {
  const data=Buffer.alloc(7*4*4,47);
  data[3]=0;
  const baseline=decode(png(7,4,data,1));
  assert.equal(compare(baseline,decode(png(7,4,data,9))).metrics.first,null);
  data[4*(7+3)+2]+=5;
  const {metrics}=compare(baseline,decode(png(7,4,data)));
  assert.deepEqual(metrics.first,{x:3,y:1,channel:2,delta:5});
  assert.deepEqual(metrics.fractionOver1_2_4,[1/28,1/28,1/28]);
  console.log(JSON.stringify(metrics));
} else {
  const [a,b,out]=process.argv.slice(2);
  const reference=decode(readFileSync(a));
  const {heat,metrics}=compare(reference,decode(readFileSync(b)));
  if(out) writeFileSync(out,png(reference.width,reference.height,heat));
  console.log(JSON.stringify(metrics,null,2));
  if(metrics.first) process.exitCode=1;
}
