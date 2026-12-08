struct Params { mode:u32, ox:u32, oy:u32, seed:u32 };
@group(0) @binding(0) var bottom:texture_2d<f32>;
@group(0) @binding(1) var top:texture_2d<f32>;
@group(0) @binding(2) var mask:texture_2d<f32>;
@group(0) @binding(3) var output:texture_storage_2d<rgba8unorm,write>;
@group(0) @binding(4) var<uniform> p:Params;
@group(0) @binding(5) var curve:texture_2d<f32>;
fn lum(v:vec3f)->f32 {return dot(v,vec3f(.3,.59,.11));}
fn lo(v:vec3f)->f32{return min(v.x,min(v.y,v.z));}
fn hi(v:vec3f)->f32{return max(v.x,max(v.y,v.z));}
fn sat(v:vec3f)->f32{return hi(v)-lo(v);}
fn setSat(v:vec3f,s:f32)->vec3f{return (v-lo(v))*s/max(sat(v),0.000001);}
fn setLum(v:vec3f,l:f32)->vec3f{
 var c=v+(l-lum(v));let n=lo(c);let x=hi(c);
 if(n<0.){c=l+(c-l)*l/max(l-n,0.000001);}
 if(x>1.){c=l+(c-l)*(1.-l)/max(x-l,0.000001);}
 return c;
}
fn dodge(b:vec3f,s:vec3f)->vec3f{return select(min(vec3f(1),b/max(vec3f(.000001),1.-s)),vec3f(1),s>=vec3f(1))*select(vec3f(1),vec3f(0),b<=vec3f(0));}
fn hard(b:vec3f,s:vec3f)->vec3f{return select(1.-2.*(1.-b)*(1.-s),2.*b*s,s<=vec3f(.5));}
fn soft(b:vec3f,s:vec3f)->vec3f{
 let d=select(sqrt(b),((16.*b-12.)*b+4.)*b,b<=vec3f(.25));
 return select(b+(2.*s-1.)*(d-b),b-(1.-2.*s)*b*(1.-b),s<=vec3f(.5));
}
fn vivid(b:vec3f,s:vec3f)->vec3f{return select(dodge(b,2.*s-1.),1.-dodge(1.-b,1.-2.*s),s<vec3f(.5));}
fn lut(v:f32)->f32{return textureLoad(curve,vec2i(i32(round(v*255.)),0),0).r;}
fn blend(b:vec3f,s:vec3f,m:u32)->vec3f{
 switch m {
 case 2u:{return min(b,s);} case 3u:{return b*s;}
 case 4u:{return 1.-dodge(1.-b,1.-s);}case 5u:{return max(vec3f(0),b+s-1.);}
 case 6u:{return select(b,s,dot(s,vec3f(1))<dot(b,vec3f(1)));}
 case 7u:{return max(b,s);}case 8u:{return 1.-(1.-b)*(1.-s);}
 case 9u:{return dodge(b,s);}case 10u:{return min(vec3f(1),b+s);}
 case 11u:{return select(b,s,dot(s,vec3f(1))>dot(b,vec3f(1)));}
 case 12u:{return hard(s,b);}case 13u:{return soft(b,s);}case 14u:{return hard(b,s);}
 case 15u:{return vivid(b,s);}case 16u:{return clamp(b+2.*s-1.,vec3f(0),vec3f(1));}
 case 17u:{return select(max(b,2.*s-1.),min(b,2.*s),s<vec3f(.5));}
 case 18u:{return step(vec3f(.5),vivid(b,s));}case 19u:{return abs(b-s);}
 case 20u:{return b+s-2.*b*s;}case 21u:{return max(vec3f(0),b-s);}
 case 22u:{return select(min(vec3f(1),b/max(s,vec3f(.000001))),vec3f(1),s==vec3f(0));}
 case 23u:{return setLum(setSat(s,sat(b)),lum(b));}case 24u:{return setLum(setSat(b,sat(s)),lum(b));}
 case 25u:{return setLum(s,lum(b));}case 26u:{return setLum(b,lum(s));}
 case 27u:{return vec3f(lut(b.r),lut(b.g),lut(b.b));}
 case 28u:{return pow(clamp((b-15./255.)*(255./220.),vec3f(0),vec3f(1)),vec3f(1./1.2));}
 case 29u:{let angle=.401426;let axis=normalize(vec3f(1));let hue=b*cos(angle)+cross(axis,b)*sin(angle)+axis*dot(axis,b)*(1.-cos(angle));return clamp(mix(vec3f(lum(hue)),hue,1.24)-.05,vec3f(0),vec3f(1));}
 case 30u:{return clamp((b-.5)*1.21+.5+.12,vec3f(0),vec3f(1));}
 case 31u:{return setLum(b+vec3f(.15,-.10,.20)*(1.-abs(2.*lum(b)-1.)),lum(b));}
 default:{return s;}
 }
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) pos:vec3u){
 let xy=vec2i(pos.xy);
 if(any(pos.xy>=textureDimensions(output))){return;}
 let b=textureLoad(bottom,xy,0);let s=textureLoad(top,xy,0);
 var a=s.a*textureLoad(mask,xy,0).r;
 if(p.mode==1u){
  var h=(pos.x+p.ox)*747796405u+(pos.y+p.oy)*2891336453u+p.seed;
  h=((h>>((h>>28u)+4u))^h)*277803737u;h=(h>>22u)^h;
  a=select(0.,1.,f32(h)/4294967296.<a);
 }
 let m=blend(b.rgb,s.rgb,p.mode);
 if(p.mode>=27u){textureStore(output,xy,vec4f(mix(b.rgb,m,a),b.a));return;}
 let alpha=a+b.a*(1.-a);
 let rgb=(a*(1.-b.a)*s.rgb+a*b.a*m+(1.-a)*b.a*b.rgb)/max(alpha,0.000001);
 textureStore(output,xy,vec4f(rgb,alpha));
}
