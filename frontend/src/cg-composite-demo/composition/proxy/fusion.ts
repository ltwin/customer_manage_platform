import * as T from 'three'
import type { Surface } from '../lightingPass.ts'
import { input, normalFrame, profile, vertex } from '../shaders.ts'
import { lightExclusion } from '../subject/normal.ts'
import type { Rig } from './model.ts'

export const inspections = {
  alignment: '匹配差异',
  influence: '手绘范围',
  shape: '模型法线',
  base: '贴图结构',
  detail: '贴图细节',
  fused: '最终法线',
  depth: '机位深度',
  ownership: '主体分区',
} as const
export function ownerColor(index: number) {
  return new T.Color().setHSL((index * 0.61803398875) % 1, 0.64, 0.63)
}
export function ownerHex(index: number) {
  return '#' + ownerColor(index).getHexString(T.LinearSRGBColorSpace)
}
export type Inspection = keyof typeof inspections
export type Diagnostic = { view: Inspection; id: string }
export const explanations: Record<Inspection, string> = {
  alignment: '只检查镜头可见部分，含仅投影部件。灰色是其他物件，蓝色表示只有模型可参考。',
  influence: '蓝色优先用贴图，金色优先用模型，灰色跟随当前模式。只在模型覆盖处生效。',
  shape: '可见模型的原始表面朝向。灰色表示模型未覆盖。',
  base: '保边平滑后的大结构，使用当前贴图轴向校正。',
  detail: '相对于贴图大结构的方向变化。平坦区域呈蓝紫色。',
  fused: '所有灯共用的最终受光法线，颜色按当前镜头方向显示。',
  depth: '近亮远暗。使用当前镜头下的几何深度和遮挡设置，无法推断看不见的背面。',
  ownership: '每个图像实例独立着色，显示镜头可见的前后关系。其他几何以灰色显示。',
}
const codes = { auto: 0, photo: 1, model: 2, manual: 3, mesh: 4 }

// One camera-space prepass per cutout, shared by every lamp, group and
// export. Never average the detailed normal with a raw triangle normal.
// Spatial offsets sample the original map; their extent is in subject units.
const fragment =
  input +
  profile +
  normalFrame +
  `
out vec4 resolved;
uniform mat4 projectionMatrix;
uniform int fusionMode;
uniform int inspection;
uniform bool focus;
uniform vec3 objectColor;
uniform float structure;
uniform float detailGain;
uniform float detailScale;
uniform bool photoMap;
uniform bool hasBrush;
uniform sampler2D brush;

vec3 direction(vec3 v,vec3 fallback){return dot(v,v)>1.e-8?normalize(v):fallback;}

// Apply the shortest rotation from "from" to "to" to a third vector.
// Parallel transport preserves the deviation angle even along a bevel.
vec3 transport(vec3 v,vec3 from,vec3 to){
  float d=clamp(dot(from,to),-1.,1.);
  vec3 k=cross(from,to);
  if(d<-.9999){
    vec3 axis=normalize(cross(from,abs(from.x)<.9?vec3(1.,0.,0.):vec3(0.,1.,0.)));
    return 2.*axis*dot(axis,v)-v;
  }
  return direction(v+cross(k,v)+cross(k,cross(k,v))/(1.+d),to);
}
vec3 scaleDetail(vec3 base,vec3 fine,float gain){
  if(gain==1.)return fine;
  vec3 side=fine-base*dot(base,fine);
  if(dot(side,side)<1.e-8)return base;
  float angle=min(1.55,atan(length(side),dot(base,fine))*gain);
  return base*cos(angle)+normalize(side)*sin(angle);
}

// Joint bilateral estimate in the crop's own tangent frame. Do not
// average across alpha holes, the map boundary, or a major normal step.
vec3 macroMap(vec3 fine,vec2 uv){
  vec2 dim=vec2(textureSize(normalData,0))*normalUV.zw;
  float stride=max(1.,min(dim.x,dim.y)*.006*detailScale);
  vec3 total=fine;
  for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
    if(x==0&&y==0)continue;
    vec2 offset=vec2(x,y);
    vec2 delta=offset*stride/dim;
    vec2 q=uv+delta*normalUV.zw;
    if(outside(q)||outside(tex+delta))continue;
    vec4 sampleMap=textureLod(normalData,q,0.);
    float alpha=min(textureLod(imageMap,tex+delta,0.).a,textureLod(imageMap,tex+delta*.5,0.).a);
    if(sampleMap.a<.1||alpha<.2)continue;
    vec3 v=decodeMap(sampleMap.xyz);
    float weight=exp(-.35*dot(offset,offset))*smoothstep(.56,.95,dot(v,fine));
    total+=v*weight*alpha*sampleMap.a;
  }
  return normalize(total);
}

// Ignore discontinuous geometry. Depth is compared in camera units,
// not nonlinear device depth. Neighbour agreement only changes shading.
float cameraDistance(float z){
  return projectionMatrix[3][2]/(2.*z-1.+projectionMatrix[2][2]);
}
vec3 geometryBase(ivec2 at,vec4 hit,float stepPx,out float support){
  float z=cameraDistance(hit.w);
  float width=2.*z*stepPx/(abs(projectionMatrix[1][1])*meshFrame.w);
  vec3 total=hit.xyz*3.;
  support=1.;
  for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
    if(i==0&&j==0)continue;
    vec4 p=shapeAt(at+ivec2(i,j)*int(stepPx));
    if(p.w<=0.)continue;
    float keep=(1.-smoothstep(1.,4.,abs(cameraDistance(p.w)-z)/max(width,1.e-6)))
              *smoothstep(.62,.95,dot(p.xyz,hit.xyz));
    total+=keep*p.xyz;
    support+=keep;
  }
  support/=9.;
  return normalize(total);
}

vec3 normalColor(vec3 v){return .5+.5*mat3(viewMatrix)*v;}
void main(){
  mat3 basis=cardBasis();
  vec2 uv=normalUV.xy+tex*normalUV.zw;
  vec4 m=texture(normalData,uv);
  vec4 source=texture(imageMap,tex);
  vec4 paint=hasBrush?texture(brush,tex):vec4(0.);
  vec2 uvRate=fwidth(tex);
  ivec2 at=ivec2(gl_FragCoord.xy);
  if(inspection!=0)at-=ivec2(meshFrame.xy);
  vec4 hit=shapeAt(at);
  bool mesh=hit.w>0.;
  bool valid=mapped&&!outside(uv)&&m.a>=.01&&dot(basis[0],basis[0])>.5;
  float z=inspection==0?gl_FragCoord.z:inspection==1&&focus&&mesh?hit.w:surfaceDepth(hit);
  gl_FragDepth=z;
  if(inspection==0&&!mesh)discard;
  if(hasImage&&source.a<.004)discard;
  if(inspection==7){
    resolved=vec4(vec3(1./(1.+.18*cameraDistance(z))),1.);
    return;
  }
  if(inspection==8){
    resolved=vec4(objectColor,1.);
    return;
  }
  if(!focus){
    resolved=vec4(vec3(.18,.20,.23),1.);
    return;
  }
  vec3 tangent=valid?decodeMap(m.xyz):vec3(0.,0.,1.);
  vec3 fine=normalize(basis*tangent);
  vec3 base=valid?normalize(basis*macroMap(tangent,uv)):fine;
  float support=0.;
  float px=max(1.,floor(.004*detailScale/max(1.e-6,max(uvRate.x,uvRate.y))+.5));
  vec3 large=mesh?geometryBase(at,hit,px,support):base;
  float agree=clamp(dot(base,large),-1.,1.);
  // Heuristic soft gates, not probabilities. Neither estimate is ground truth.
  float evidence=smoothstep(.64,.965,agree)*smoothstep(.42,.93,support)*smoothstep(.25,.95,source.a);
  float weight=fusionMode==0?structure*evidence:
               fusionMode==1?0.:fusionMode==3?structure:1.;
  float preferPhoto=paint.r*paint.a;
  float preferModel=paint.g*paint.a;
  weight=mix(weight,clamp(paint.g,0.,1.),paint.a);
  vec3 n=fine;
  if(mesh){
    if(!valid){
      n=direction(mix(fine,hit.xyz,mapped?1.:structure),fine);
    }else{
      vec3 target=direction(mix(base,large,weight),base);
      vec3 detail=scaleDetail(base,fine,detailGain);
      n=transport(detail,base,target);
      if(!photoMap)n=direction(mix(fine,hit.xyz,structure),fine);
      else if(fusionMode==4)n=direction(mix(hit.xyz,fine,preferPhoto),fine);
    }
  }
  if(inspection==0){
    resolved=vec4(n,1.-preferPhoto);
    return;
  }
  vec3 idle=vec3(.29,.32,.36);
  vec3 color=idle;
  if(inspection==1){
    vec3 tint=!mesh?vec3(1.,.40,.11):!valid?vec3(.36,.71,.82):
      mix(vec3(1.,.78,.23),vec3(.23,.85,.72),evidence);
    color=mix(tint,pow(max(source.rgb,vec3(0.)),vec3(.4545)),.27);
  }else if(inspection==2){
    color=mix(vec3(.25)+.31*source.rgb,vec3(.23,.63,1.),preferPhoto);
    color=mix(color,vec3(1.,.68,.15),preferModel);
  }else if(inspection==3&&mesh)color=normalColor(hit.xyz);
  else if(inspection==4&&valid)color=normalColor(base);
  else if(inspection==5&&valid)color=.5+.5*transpose(basis)*transport(fine,base,basis[2]);
  else if(inspection==6)color=normalColor(n);
  resolved=vec4(color,1.);
}
`
type Own = <A extends { dispose: () => void }>(v: A) => A
type Uniforms = Record<string, { value: unknown }>
// Only retain last frame's cropped textures on this renderer. Point/spot
// edits, lamp masks and layer splits do not change the registered surface.
// Never put GPU resources into the undo stack.
type Slot = { key: unknown[]; buffer: T.WebGLRenderTarget; used: boolean }
export class SurfaceCache {
  private slots = new Map<string, Slot>()
  get(id: string, key: unknown[]) {
    const slot = this.slots.get(id)
    if (slot && key.length === slot.key.length && key.every((v, i) => Object.is(v, slot.key[i]))) {
      slot.used = true
      return slot.buffer.texture
    }
    if (slot) {
      slot.buffer.dispose()
      this.slots.delete(id)
    }
  }
  put(id: string, key: unknown[], buffer: T.WebGLRenderTarget) {
    this.slots.set(id, { key, buffer, used: true })
  }
  finish(failed = false) {
    for (const [id, item] of this.slots) {
      if (!item.used || failed) {
        item.buffer.dispose()
        this.slots.delete(id)
      } else item.used = false
    }
  }
}
export function fusionPass(
  renderer: T.WebGLRenderer,
  camera: T.PerspectiveCamera | T.OrthographicCamera,
  own: Own,
  cache: SurfaceCache,
  diagnostic?: Diagnostic,
) {
  const scene = new T.Scene()
  function prepare(s: Surface, rig: Rig | undefined, inputs: Uniforms) {
    const inspect = diagnostic?.view
    if (!inspect && (!rig || !s.profile)) return
    const image = s.entry.image
    const id = s.object.id,
      channel = s.entry.subject
    const key = inspect
      ? []
      : [
          s.proxy?.shade?.getAttribute('position').array,
          image,
          channel?.normal,
          channel?.flipX,
          channel?.flipY,
          channel?.map,
          channel?.shape,
          channel?.relief,
          rig?.fusion,
          rig?.influence,
          rig?.detail,
          rig?.scale,
          rig?.normals,
          ...s.mesh.matrix.elements,
          ...camera.projectionMatrix.elements,
          ...camera.matrixWorld.elements,
          ...(s.meshFrame?.toArray() ?? []),
          (s.profile?.image as { width: number } | undefined)?.width,
          (s.profile?.image as { height: number } | undefined)?.height,
        ]
    if (!inspect) {
      const hit = cache.get(id, key)
      if (hit) return hit
    }
    const strokes = image && channel?.normal === 'map' && lightExclusion(image, rig?.influence)
    const focus =
      !!image &&
      (!diagnostic || (s.object.id === diagnostic.id && inspect !== 'ownership' && inspect !== 'depth'))
    const color = image ? ownerColor(s.index) : new T.Color(0.23, 0.25, 0.28)
    const material = own(
      new T.ShaderMaterial({
        glslVersion: T.GLSL3,
        vertexShader: vertex,
        fragmentShader: fragment,
        side: T.DoubleSide,
        blending: T.NoBlending,
        uniforms: {
          ...inputs,
          inspection: { value: inspect ? Object.keys(inspections).indexOf(inspect) + 1 : 0 },
          focus: { value: focus },
          objectColor: { value: color },
          fusionMode: { value: codes[channel?.normal === 'map' ? (rig?.fusion ?? 'auto') : 'manual'] },
          structure: { value: rig?.normals ?? 0 },
          detailGain: { value: channel?.normal === 'map' ? (rig?.detail ?? 1) : 1 },
          detailScale: { value: channel?.normal === 'map' ? (rig?.scale ?? 1) : 1 },
          photoMap: { value: channel?.normal === 'map' },
          hasBrush: { value: !!strokes },
          brush: { value: strokes ? own(new T.CanvasTexture(strokes)) : null },
        },
      }),
    )
    const draw = (g: T.BufferGeometry, m: T.Material, order = 0) => {
      const mesh = new T.Mesh(g, m)
      mesh.renderOrder = order
      mesh.matrixAutoUpdate = false
      mesh.matrix.copy(s.mesh.matrix)
      scene.add(mesh)
    }
    if (inspect) {
      // The extra silhouette is itself depth-tested against other subjects.
      // Hidden parts remain unknown, not 'wrong' just for being occluded.
      if (focus && inspect === 'alignment' && s.volume)
        draw(
          s.volume,
          own(
            new T.MeshBasicMaterial({
              color: 0xa474eb,
              side: T.DoubleSide,
              polygonOffset: true,
              polygonOffsetFactor: 1,
              polygonOffsetUnits: 2,
            }),
          ),
          -1,
        )
      if (focus || s.entry.flags.visible || s.entry.flags.block) draw(s.mesh.geometry, material)
      return
    }
    const { width, height } = s.profile!.image as { width: number; height: number }
    const target = new T.WebGLRenderTarget(width, height, {
      type: T.HalfFloatType,
      minFilter: T.NearestFilter,
      magFilter: T.NearestFilter,
      generateMipmaps: false,
    })
    cache.put(id, key, target)
    const frame = s.meshFrame!
    target.viewport.set(-frame.x, -frame.y, frame.z, frame.w)
    draw(s.mesh.geometry, material)
    renderer.setRenderTarget(target)
    renderer.clear()
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    scene.clear()
    return target.texture
  }
  return { prepare, scene }
}
