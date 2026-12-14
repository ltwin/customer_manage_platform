struct Region { dest:vec2i, source:vec2i };
@group(0) @binding(0) var input:texture_2d<f32>;
@group(0) @binding(1) var outTex:texture_storage_2d<rgba8unorm,write>;
@group(0) @binding(2) var<uniform> region:Region;
fn sampleAt(p:vec2i)->vec4f{return textureLoad(input,clamp(p,vec2i(0),vec2i(1023))-region.source,0);}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) g:vec3u) {
 if(any(g.xy>=textureDimensions(outTex))){return;}
 let doc=vec2f(vec2i(g.xy)+region.dest)+.5;
 let c=doc-512.;
 let point=vec2f(.965925826*c.x+.258819045*c.y,-.258819045*c.x+.965925826*c.y)/1.37+511.5;
 let q=vec2i(floor(point));let w=fract(point);
 let rgba=mix(mix(sampleAt(q),sampleAt(q+vec2i(1,0)),w.x),mix(sampleAt(q+vec2i(0,1)),sampleAt(q+1),w.x),w.y);
 let d=vec2f(320.,288.)-abs(doc-506.);
 let feather=smoothstep(-8.,8.,min(d.x,d.y));
 textureStore(outTex,g.xy,vec4f(mix(rgba.rgb,rgba.rgb*rgba.rgb,feather),rgba.a));
}
