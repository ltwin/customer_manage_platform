export function alphaReadback(){
 const canvas=document.createElement('canvas'),gl=canvas.getContext('webgl2',{premultipliedAlpha:false});
 if(!gl)throw Error('WebGL2 unavailable');
 const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);
 const src=Uint8Array.from([0,1,2,4,16,128,255].flatMap(a=>[241,17,251,a]));
 gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,7,1,0,gl.RGBA,gl.UNSIGNED_BYTE,src);
 const fb=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
 gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
 if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('incomplete framebuffer');
 const read=()=>{const dst=new Uint8Array(src.length);gl.readPixels(0,0,7,1,gl.RGBA,gl.UNSIGNED_BYTE,dst);return {bytes:[...dst],maxAbsDiff:Math.max(...dst.map((v,i)=>Math.abs(v-src[i]))),error:gl.getError()};};
 let count=0,active=true;function tick(){count++;if(active)requestAnimationFrame(tick);}
 requestAnimationFrame(tick);
 return {read,frames:()=>count,close(){active=false;gl.deleteFramebuffer(fb);gl.deleteTexture(tex);}};
}
