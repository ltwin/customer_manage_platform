// The ID atlas includes objects outside the photo frame. A point, spot or
// area source uses six 90-degree faces. The same alpha masks drive every pass.
export const vertex = `
out vec3 worldPoint;
out vec3 surfaceNormal;
out vec2 tex;
void main(){
  vec4 p=modelMatrix*vec4(position,1.);
  worldPoint=p.xyz;
  tex=uv;
  surfaceNormal=normalize((vec4(normalMatrix*normal,0.)*viewMatrix).xyz);
  gl_Position=projectionMatrix*viewMatrix*p;
}`
const input = `
in vec3 worldPoint;
in vec3 surfaceNormal;
in vec2 tex;
uniform sampler2D imageMap;
uniform bool hasImage;
uniform float surfaceId;
float coverage(){
  float a=hasImage?texture(imageMap,tex).a:1.;
  if(a<.004)discard;
  return a;
}`
export const atlasFragment =
  input +
  `
out vec4 result;
uniform float opacity;
void main(){
  float alpha=coverage()*opacity;
  if(alpha<.004)discard;
  result=vec4(mod(surfaceId,256.)/255.,mod(floor(surfaceId/256.),256.)/255.,floor(surfaceId/65536.)/255.,alpha);
}`

export const lighting =
  input +
  `
layout(location=0) out vec4 energy;
layout(location=1) out vec4 blocked;
layout(location=2) out vec4 closeLoss;
uniform mat4 projections[6];
uniform sampler2D atlas;
uniform sampler2D distances;
uniform vec3 lightColor;
uniform vec3 lightPosition;
uniform vec3 lightAxis;
uniform int kind;
uniform float falloff;
uniform float maxDistance;
uniform float coneCos;
uniform float innerCos;
uniform float sourceSize;
uniform float area;
uniform float nearZ;
uniform float farZ;
uniform float span;
uniform float resolution;
uniform bool useAtlas;
uniform bool receives;
uniform bool linked;
uniform sampler2D normalData;
uniform vec4 normalUV;
uniform vec2 slopes;
uniform bool mapped;
uniform float lampWeight;
uniform float isolate;
uniform bool passive;
uniform float opacity;
uniform int samples;

// RGB in the original crop's frame: right, up, toward the camera. Move
// this local basis with the card, including rolled or two-contact alignment.
vec3 worldNormal(){
  vec3 n=normalize(surfaceNormal)*(gl_FrontFacing?1.:-1.);
  if(!mapped)return n;
  vec3 dx=dFdx(worldPoint),dy=dFdy(worldPoint);
  vec2 du=dFdx(tex),dv=dFdy(tex);
  float det=du.x*dv.y-du.y*dv.x;
  vec3 tangent=dx*dv.y-dy*du.y;
  vec3 bitangent=dy*du.x-dx*dv.x;
  vec2 sampleUV=normalUV.xy+tex*normalUV.zw;
  vec4 raw=texture(normalData,sampleUV);
  if(det==0.||any(lessThan(sampleUV,vec2(0.)))||any(greaterThan(sampleUV,vec2(1.)))||raw.a<.01)return n;
  vec3 t=normalize(tangent)*sign(det);
  vec3 b=normalize(bitangent-dot(bitangent,t)*t)*sign(det);
  vec2 xy=clamp((raw.xy*255.-128.)/127.,-1.,1.)*slopes;
  float z=max(.02,2.*raw.z-1.);
  return normalize(t*xy.x+b*xy.y+n*z);
}
int faceFor(vec3 delta){
  vec3 a=abs(delta);
  if(a.x>=max(a.y,a.z))return delta.x>0.?0:1;
  if(a.y>=a.z)return delta.y>0.?2:3;
  return delta.z>0.?4:5;
}
float linearDepth(float z){
  return kind==0?mix(nearZ,farZ,z):nearZ*farZ/(farZ-z*(farZ-nearZ));
}
vec2 trace(vec2 point, float depth, vec2 shift, bool probe){
  if(any(lessThan(point,vec2(0.))) || any(greaterThan(point,vec2(1.))))return vec2(0.);
  vec2 uv=clamp(point,vec2(.5/resolution),vec2(1.-.5/resolution));
  if(kind!=0) uv=(uv+shift)/vec2(3.,2.);
  vec4 meta=texture(atlas,uv);
  float id=dot(floor(meta.rgb*255.+.5),vec3(1.,256.,65536.));
  if(id<.5||id==surfaceId||(!probe&&isolate>0.&&isolate!=id))return vec2(0.);
  float gap=depth-linearDepth(texture(distances,uv).r);
  return gap>.00035?vec2(gap,meta.a):vec2(0.);
}
vec2 disk(int i,int n){
 float f=float(i)+.5;
 return vec2(cos(f*2.399963),sin(f*2.399963))*sqrt(f/float(n));
}
vec2 shade(vec3 delta){
  int face=kind==0?0:faceFor(delta);
  vec4 projected=projections[face]*vec4(worldPoint,1.);
  if(projected.w<=0.)return vec2(0.);
  vec3 q=projected.xyz/projected.w*.5+.5;
  if(q.z<0.||q.z>1.||any(lessThan(q.xy,vec2(0.)))||any(greaterThan(q.xy,vec2(1.))))return vec2(0.);
  vec2 shift=vec2(float(face%3),float(face/3));
  float z=linearDepth(q.z);
  float width=kind==0?span:max(2.*z,.001);
  float pixel=1./resolution;
  float probeRad=max(pixel,sourceSize*(kind==0?.45:.2)/width);
  float sum=0.,weight=0.;
  for(int i=0;i<10;i++){
    vec2 offset=i==0?vec2(0.):disk(i,10)*probeRad;
    vec2 s=trace(q.xy+offset,z,shift,true);
    sum+=s.x*s.y;
    weight+=s.y;
  }
  if(weight<.001)return vec2(0.);
  float gap=sum/weight;
  float radius=sourceSize*gap/(kind==0?1.:max(.03,z-gap))/width;
  radius=clamp(radius,pixel*.72,.18);
  float coverageSum=0.;
  for(int i=0;i<36;i++){
    if(i>=samples)break;
    coverageSum+=trace(q.xy+disk(i,samples)*radius,z,shift,false).y;
  }
  float coverage=coverageSum/float(samples);
  return vec2(coverage,coverage*(1.-smoothstep(.01,.2,gap)));
}
void main(){
  vec3 n=worldNormal();
  float alpha=coverage();
  // A hidden catcher is only projected onto the unoccupied photograph.
  // It should never occlude a visible element unless "遮挡" is enabled.
  gl_FragDepth=passive?.5+.5*gl_FragCoord.z:.5*gl_FragCoord.z;
  energy=blocked=closeLoss=vec4(0.);
  if(!linked)return;
  vec3 delta=worldPoint-lightPosition;
  float d=max(.001,length(delta));
  vec3 l=kind==0?lightAxis:-delta/d;
  float attenuation=kind==0?1.:1./max(.001,pow(max(d,sourceSize),falloff));
  if(kind>0 && maxDistance>0.)attenuation*=pow(clamp(1.-pow(d/maxDistance,4.),0.,1.),2.);
  float cosTheta=dot(lightAxis,l);
  if(kind==2)attenuation*=smoothstep(coneCos,innerCos,cosTheta);
  if(kind==3)attenuation*=max(0.,cosTheta)*area;
  vec3 e=lightColor*(lampWeight*attenuation*max(dot(n,l),0.));
  energy=vec4(e,1.);
  if(useAtlas && receives && any(greaterThan(e,vec3(.000001)))){
     vec2 loss=shade(delta)*(alpha*opacity);
     blocked=vec4(e*loss.x,0.);
     closeLoss=vec4(e*loss.y,0.);
  }
}`

export const screenVertex = `
out vec2 coord;
void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}
`
// For each channel, (unblocked + fill) / (total + fill) is the remaining
// light. Store two transmittances whose product is that ratio. Optional
// per-light/per-caster outputs partition optical density, never darken twice.
export const transmission = `
in vec2 coord;
out vec4 result;
uniform sampler2D totalLight;
uniform sampler2D totalLoss;
uniform sampler2D nearLoss;
uniform sampler2D partLoss;
uniform sampler2D partNear;
uniform vec3 ambient;
uniform vec3 tint;
uniform float strength;
uniform bool contact;
uniform bool separate;
void main(){
  vec3 e=texture(totalLight,coord).rgb+ambient;
  vec3 loss=texture(totalLoss,coord).rgb;
  vec3 close=texture(nearLoss,coord).rgb;
  vec3 ratio=clamp(loss/max(e,vec3(.00001)),0.,1.);
  vec3 whole=clamp(1.-ratio*strength*(1.-tint),.0001,1.);
  vec3 amount=contact?close:max(loss-close,vec3(0.));
  if(separate){
    vec3 nearPart=texture(partNear,coord).rgb;
    amount=contact?nearPart:max(texture(partLoss,coord).rgb-nearPart,vec3(0.));
  }
  vec3 t=pow(whole,clamp(amount/max(loss,vec3(.00001)),0.,1.));
  float a=1.-min(min(t.r,t.g),t.b);
  result=vec4(max(vec3(0.),t-1.+a),a);
}`

export const imageFragment =
  input +
  `
out vec4 result;
uniform sampler2D totalLight;
uniform bool contribution;
uniform sampler2D excluded;
uniform bool hasExclusion;
uniform float amount;
void main(){
 float a=coverage();
 vec3 rgb=texture(imageMap,tex).rgb;
 vec3 added=texelFetch(totalLight,ivec2(gl_FragCoord.xy),0).rgb;
 float mask=hasExclusion?1.-texture(excluded,tex).a:1.;
 // Convert the additive energy into a controllable display-space screen pass.
 // Exponential transmittance composes independently per lamp, including the
 // soft cutout edge, and gives highlights headroom without replacing the plate.
 vec3 light=1.-exp(-added*(.09+.34*sqrt(max(vec3(0.),rgb)))*amount*mask*a);
 if(contribution){
   float alpha=max(light.r,max(light.g,light.b));
   result=vec4(light,alpha);
   return;
 }
 vec3 s=mix(12.92*rgb,1.055*pow(max(rgb,vec3(0.)),vec3(1./2.4))-.055,step(vec3(.0031308),rgb));
 result=vec4((s+(1.-s)*light)*a,a);
}
`
