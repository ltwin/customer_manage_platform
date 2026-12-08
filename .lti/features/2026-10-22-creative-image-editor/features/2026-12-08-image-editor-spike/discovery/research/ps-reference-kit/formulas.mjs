import assert from 'node:assert/strict';

// Straight, normalized sRGB numbers. Standard modes use W3C separable blend
// definitions. Photoshop-specific operators below are hypotheses for calibration.
const clamp=x=>Math.max(0,Math.min(1,x));
const multiply=(b,s)=>b*s;
const screen=(b,s)=>1-(1-b)*(1-s);
const dodge=(b,s)=>b===0?0:s===1?1:Math.min(1,b/(1-s));
const burn=(b,s)=>1-dodge(1-b,1-s);
const hard=(b,s)=>s<=.5?2*b*s:1-2*(1-b)*(1-s);
function soft(b,s) {
 if(s<=.5)return b-(1-2*s)*b*(1-b);
 const curve=b<=.25?((16*b-12)*b+4)*b:Math.sqrt(b);
 return b+(2*s-1)*(curve-b);
}
const vivid=(b,s)=>s<.5?burn(b,2*s):dodge(b,2*s-1);
const checks=[
 ['multiply',multiply,.25,.75,.1875],['screen',screen,.25,.75,.8125],
 ['dodge-black',dodge,0,1,0],['burn-white',burn,1,0,1],
 ['hard-light',hard,.2,.75,.6],['soft-light dark',soft,.5,0,.25],
 ['soft-light light',soft,.25,1,.5],['linear burn',(b,s)=>clamp(b+s-1),.75,.5,.25],
 ['linear light',(b,s)=>clamp(b+2*s-1),.25,.75,.75],
 ['vivid-light neutral',vivid,.25,.5,.25],['hard-mix',(b,s)=>+(vivid(b,s)>=.5),.25,.5,0],
 ['divide',(b,s)=>s===0?1:clamp(b/s),.25,.5,.5],
];
for(const [name,fn,b,s,value] of checks)assert.ok(Math.abs(fn(b,s)-value)<1e-12,name);
console.log(JSON.stringify({passed:checks.map(c=>c[0])}));
