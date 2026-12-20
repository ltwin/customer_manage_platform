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
export const input = `
in vec3 worldPoint;
in vec3 surfaceNormal;
in vec2 tex;
uniform sampler2D imageMap;
uniform bool hasImage;
uniform float surfaceId;
float coverage(){
  #ifdef EDGE_CASTER
  float a=texture(imageMap,tex).r;
  #else
  float a=hasImage?texture(imageMap,tex).a:1.;
  #endif
  if(a<.004)discard;
  return a;
}`
// Camera-space G buffer is covered only where the registered mesh really
// projects. Missing pixels keep the original image surface and its alpha.
export const profile = `
uniform vec4 meshFrame;
uniform sampler2D meshProfile;
uniform bool hasProfile;
uniform bool meshDepth;
uniform bool separateDepth;
uniform sampler2D cameraProfile;
vec4 shapeAt(ivec2 at){
  if(!hasProfile)return vec4(0.);
  if(any(lessThan(at,ivec2(0)))||any(greaterThanEqual(at,textureSize(meshProfile,0))))return vec4(0.);
  return texelFetch(meshProfile,at,0);
}
vec4 shapeAtPixel(){return shapeAt(ivec2(gl_FragCoord.xy)-ivec2(meshFrame.xy));}
float surfaceDepth(vec4 hit){
  if(!meshDepth)return gl_FragCoord.z;
  if(separateDepth){
    ivec2 at=ivec2(gl_FragCoord.xy)-ivec2(meshFrame.xy);
    if(any(lessThan(at,ivec2(0)))||any(greaterThanEqual(at,textureSize(cameraProfile,0))))return gl_FragCoord.z;
    hit=texelFetch(cameraProfile,at,0);
  }
  return hit.w>0.?hit.w:gl_FragCoord.z;
}`
export const clipFragment =
  input +
  profile +
  `
out vec4 result;
void main(){
 if(coverage()<.45)discard;
 gl_FragDepth=surfaceDepth(shapeAtPixel());
 result=vec4(0.);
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

export const fringeFragment = '#define EDGE_CASTER\n' + atlasFragment
// Tangent frame of the photographed surface, including registration,
// rolled cameras, negative UV projections and non-uniform transforms.
export const normalFrame = `
uniform sampler2D normalData;
uniform vec4 normalUV;
uniform vec2 slopes;
uniform bool mapped;
mat3 cardBasis(){
  vec3 n=normalize(surfaceNormal)*(gl_FrontFacing?1.:-1.);
  vec3 dx=dFdx(worldPoint),dy=dFdy(worldPoint);
  vec2 du=dFdx(tex),dv=dFdy(tex);
  float det=du.x*dv.y-du.y*dv.x;
  vec3 t=dx*dv.y-dy*du.y, b=dy*du.x-dx*dv.x;
  if(det==0.||dot(t,t)==0.)return mat3(vec3(0.),vec3(0.),n);
  t=normalize(t)*sign(det);
  b-=dot(b,t)*t;
  if(dot(b,b)==0.)return mat3(vec3(0.),vec3(0.),n);
  return mat3(t,normalize(b)*sign(det),n);
}
bool outside(vec2 uv){return any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.)));}
vec3 decodeMap(vec3 raw){
  vec2 xy=clamp((raw.xy*255.-128.)/127.,-1.,1.)*slopes;
  return normalize(vec3(xy,max(.02,2.*raw.z-1.)));
}
vec3 worldNormal(){
  mat3 basis=cardBasis();
  vec2 uv=normalUV.xy+tex*normalUV.zw;
  vec4 raw=texture(normalData,uv);
  if(!mapped||outside(uv)||raw.a<.01)return basis[2];
  return normalize(basis*decodeMap(raw.xyz));
}
`
export const lighting =
  input +
  profile +
  normalFrame +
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
uniform bool recordSurface;
uniform bool linked;
uniform sampler2D joinedSurface;
uniform bool spatial;
uniform float lampWeight;
uniform bool hasLampMask;
uniform sampler2D lampMask;
uniform sampler2D depthField;
uniform float selfOcclusion;
uniform mat4 worldFromClip;
uniform float throughEdge;
uniform float geometryShadow;
uniform mat4 selfMatrices[6];
uniform sampler2D selfDepth;
uniform vec4 selfInfo;
uniform float isolate;
uniform bool passive;
uniform float opacity;
uniform int samples;

// Trace toward the emitter in the card's UV frame. Depth is stored in
// short-edge units. Holes and the far side of the volume stay transparent.
float visibility(vec3 l,float d){
  if(selfOcclusion<=0.)return 1.;
  vec2 u=dFdx(tex),v=dFdy(tex);
  float det=u.x*v.y-u.y*v.x;
  if(abs(det)<1.e-12)return 1.;
  vec3 dx=dFdx(worldPoint),dy=dFdy(worldPoint);
  vec3 U=(dx*v.y-dy*u.y)/det, V=(dy*u.x-dx*v.x)/det;
  vec3 N=normalize(surfaceNormal)*(gl_FrontFacing?1.:-1.);
  float unit=max(.0001,min(length(U),length(V)));
  float denom=dot(U,cross(V,N));
  if(abs(denom)<1.e-10)return 1.;
  vec3 start=texture(depthField,vec2(tex.x,1.-tex.y)).rgb;
  if(start.b<.5)return 1.;
  vec2 stepUV=vec2(dot(l,cross(V,N)),dot(l,cross(N,U)))*unit/denom;
  float rise=dot(l,N);
  float spanUV=max(abs(stepUV.x),abs(stepUV.y));
  if(spanUV<.0001)return 1.;
  float end=min(1./spanUV,kind==0?3.:d/unit);
  float bias=1.5/float(max(textureSize(depthField,0).x,textureSize(depthField,0).y));
  float cover=0.;
  for(int i=1;i<=36;i++){
    if(i>samples)break;
    float t=float(i)/float(samples);
    float at=end*t*(.15+.85*t);
    vec2 q=tex+stepUV*at;
    if(any(lessThan(q,vec2(0.)))||any(greaterThan(q,vec2(1.))))break;
    vec3 h=texture(depthField,vec2(q.x,1.-q.y)).rgb;
    if(h.b<.5)continue;
    float z=start.r+rise*at;
    float inside=min(h.r-z,z-h.g);
    float softness=bias+at*(kind==0?sourceSize:sourceSize/max(.001,d));
    cover=max(cover,smoothstep(bias,2.*bias+softness,inside));
    if(cover>.999)break;
  }
  return 1.-selfOcclusion*cover;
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
// Only the mesh of this subject writes this depth map. The external
// shadow atlas continues to reject its own ID to avoid double darkening.
float meshVisibility(vec3 pos,vec3 normal,vec3 l) {
 if(geometryShadow<=0.)return 1.;
 int face=kind==0?0:faceFor(pos-lightPosition);
 vec4 clip=selfMatrices[face]*vec4(pos,1.);
 if(clip.w<=0.)return 1.;
 vec3 q=clip.xyz/clip.w*.5+.5;
 if(any(lessThan(q,vec3(0.)))||any(greaterThan(q,vec3(1.))))return 1.;
 float a=selfInfo.x,b=selfInfo.y,spanM=selfInfo.z,res=selfInfo.w;
 float z=kind==0?mix(a,b,q.z):a*b/(b-q.z*(b-a));
 float extent=kind==0?spanM:max(2.*z,.001);
 float slope=1.-abs(dot(l,normal));
 float bias=max(.0001,extent/res*(1.4+3.*slope));
 // Small PCF kernel. Use the blocker distance to soften the penumbra
 // without letting a coplanar triangle black out its neighbours.
 vec2 cell=vec2(float(face%3),float(face/3));
 float loss=0.,radius=0.;
 for(int i=0;i<12;i++){
   vec2 uv=clamp(q.xy+(i==0?vec2(0.):disk(i,12)*radius),vec2(.5/res),vec2(1.-.5/res));
   if(kind!=0)uv=(uv+cell)/vec2(3.,2.);
   float t=texture(selfDepth,uv).r;
   float blocker=kind==0?mix(a,b,t):a*b/(b-t*(b-a));
   float gap=max(0.,z-blocker);
   if(i==0)radius=clamp(sourceSize*gap/extent/(kind==0?1.:max(.02,blocker)),.6/res,.09);
   loss+=smoothstep(bias,2.*bias,gap);
 }
 return 1.-geometryShadow*loss/12.;
}
vec2 shade(vec3 delta, vec3 point){
  int face=kind==0?0:faceFor(delta);
  vec4 projected=projections[face]*vec4(point,1.);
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
  vec4 hit=shapeAtPixel();
  float cameraZ=surfaceDepth(hit);
  gl_FragDepth=passive?.5+.5*cameraZ:.5*cameraZ;
  energy=blocked=closeLoss=vec4(0.);
  if(recordSurface){
    energy.a=hasImage?surfaceId:0.;
    return;
  }
  if(!linked)return;
  vec3 point=worldPoint;
  vec3 meshPoint=point;
  float geometryUse=1.;
  if(hit.w>0.){
    // Keep textureSize's integer dimensions when reconstructing full-frame
    // rays. A reciprocal of a float uniform can change the rounded pixel.
    vec2 ndc=gl_FragCoord.xy/vec2(ivec2(meshFrame.zw))*2.-1.;
    vec4 p=worldFromClip*vec4(ndc,hit.w*2.-1.,1.);
    meshPoint=p.xyz/p.w;
    vec4 joined=texelFetch(joinedSurface,ivec2(gl_FragCoord.xy)-ivec2(meshFrame.xy),0);
    if(dot(joined.xyz,joined.xyz)>.01){
      n=normalize(joined.xyz);
      geometryUse=joined.a;
    }
    if(spatial)point=mix(worldPoint,meshPoint,geometryUse);
  }
  vec3 delta=point-lightPosition;
  float d=max(.001,length(delta));
  vec3 l=kind==0?lightAxis:-delta/d;
  float attenuation=kind==0?1.:1./max(.001,pow(max(d,sourceSize),falloff));
  if(kind>0 && maxDistance>0.)attenuation*=pow(clamp(1.-pow(d/maxDistance,4.),0.,1.),2.);
  float cosTheta=dot(lightAxis,l);
  if(kind==2)attenuation*=smoothstep(coneCos,innerCos,cosTheta);
  if(kind==3)attenuation*=max(0.,cosTheta)*area;
  float protection=hasLampMask?texture(lampMask,tex).a:0.;
  float visible=hit.w>0.?mix(1.,meshVisibility(meshPoint,hit.xyz,l),geometryUse):visibility(l,d);
  float edge=throughEdge*(1.-alpha)*max(0.,-dot(l,normalize(surfaceNormal)));
  vec3 e=lightColor*(lampWeight*attenuation*(max(dot(n,l),0.)*visible+edge)*(1.-protection));
  energy=vec4(e,0.);
  if(useAtlas && receives && any(greaterThan(e,vec3(.000001)))){
     vec2 loss=shade(delta,point)*(alpha*opacity);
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
  profile +
  `
out vec4 result;
uniform sampler2D totalLight;
uniform bool contribution;
uniform sampler2D excluded;
uniform bool hasExclusion;
uniform float amount;
void main(){
 float a=coverage();
 gl_FragDepth=surfaceDepth(shapeAtPixel());
 vec3 rgb=texture(imageMap,tex).rgb;
 // The multisampled output can straddle a different surface at a
 // cutout edge. Never use that neighbour's lighting for this image.
 vec4 sampleLight=texelFetch(totalLight,ivec2(gl_FragCoord.xy),0);
 vec3 added=sampleLight.a==surfaceId?sampleLight.rgb:vec3(0.);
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
