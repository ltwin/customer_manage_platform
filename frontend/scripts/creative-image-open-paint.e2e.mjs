// Standalone JS programs, never supplied to the model. Exercise the shipping
// sandbox, brushes, and compositor. Run serially after build:sandbox.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'brush-open-'))
console.log(dir)

// Common syntax only. The individual studies choose their own marks,
// including exact repetition, hard vertices, negative space and soft edges.
function draw({ path, random }, subject) {
  const layers = []
  const layer = (key, blend = 'normal') => layers.push({ key, name:key, blend, ops:[] })
  const ink = (points, width_px, color, opacity = 1, style = {}) =>
    layers.at(-1).ops.push({ op:'stroke', brush:'hard', width_px, color, points, opacity, ...style })
  const polar = (a, r) => [256 + r * Math.cos(a), 256 + r * Math.sin(a)]
  const circle = (r, n = 192) => Array.from({ length:n+1 }, (_, i) => polar(2*Math.PI*i/n, r))
  subject({ path, random, layer, ink, polar, circle })
  return { layers }
}

function seal({ ink, layer, polar, circle }) {
  layer('rings')
  for (const r of [73,79,133,137,174,178,211,218]) ink(circle(r), r===178 ? 3 : 1, 0x67b3ce)
  for (const n of [3,4,6]) ink(circle(134,n),1.25,0xf3c782)
  layer('engraving','linear_dodge')
  for (let i=0; i<96; i++) {
    const a = i*Math.PI/48
    ink([polar(a,182),polar(a,i%4 ? 187 : 203)],i%4 ? .8 : 2,0xa8bcab)
    if (i%4===2) ink([polar(a,192),polar(a+.036,199),polar(a,207),polar(a-.036,199),polar(a,192)],1.3,0xf4bb78)
    if (i%8===0) ink([polar(a,72),polar(a+.12,105),polar(a,165),polar(a-.12,105),polar(a,72)],1.8,0x559898)
  }
  ink(circle(31,8),2,0xf5daac)
  ink([[256,256]],104,0x297999,.74,{brush:'soft'})
  ink([[256,256]],9,0xf4cfaa)
}

function sweep({ path, random, layer, ink }) {
  const p=path.cubic([[62,397],[500,353],[539,67],[204,111]])
  layer('falloff','screen')
  for(const w of [94,53,34]) ink(p,w,0x535ae9,.45,{brush:'soft', dynamics:{start_px:145,end_px:100}})
  layer('blade','linear_dodge')
  ink(p,26,0xacfaff,1,{dynamics:{width:[[0,0],[.43,7],[.61,26],[.86,13],[1,0]],
    colors:[[0,0x322697],[.51,0x90fdff],[.8,0x4977cc],[1,0x351643]]}})
  for(let i=0;i<54;i++) {
    const at=random()*.69, offset=42*random()-21
    ink(path.section(p,at,at+.1+.2*random(),32,offset),.35+random()*1.6,0x81efff,.74,
      {dynamics:{start_px:5,end_px:22}})
  }
  for(let i=0;i<100;i++) ink([path.section(p,random(),1,1,random()*90-45)[0]],1+random()*2,0xadacff,random())
}

function landscape({ random, layer, ink }) {
  layer('sun')
  ink([[344,89]],72,0xcb4d36)
  const fog=0xebe7d6
  for(let m=0;m<4;m++) {
    layer('ridge'+m)
    const tone = [0x8c9e98,0x6e8582,0x3f5d5c,0x142d32][m]
    const ridge = x => 176+81*m + 52*Math.sin(.013*x+m*3) + 21*Math.cos(.031*x+3*m)
      + 6*Math.cos(.124*x+m*17) + 3*Math.sin(x*.28+m*9) + Math.cos(.68*x+m)
    const mist = [[0,tone],[.09,tone],[.83,fog],[1,fog]]
    // Adjacent washes overlap. Keep the initial direction irregular.
    for(let x=0;x<=512;x+=2) {
      const y=ridge(x)+random()*2
      ink([[x,y],[Math.max(0,x-Math.min(5,(512-x)/4)),Math.min(512,y+14)],[x,512]],5,tone,.93,
        {hardness:.52,dynamics:{colors:mist}})
    }
    for(let n=0;n<160;n++){
      const x=8+random()*496,y=ridge(x)+6+random()*39
      if (y>=512) continue
      ink([[x,y],[x-6,Math.min(512,y+4+random()*39)]],.4+random()*3,tone,.27,
        {brush:'soft',dynamics:{end_px:12}})
    }
    if(m<3) ink([[0,254+81*m],[512,236+81*m]],118,fog,.78,{brush:'soft'})
  }
  layer('birds')
  for(let i=0;i<6;i++){
    const u=79+i*23, v=87+Math.sin(i*1.1)*15
    ink([[u-9,v-3],[u,v],[u+6,v-5]],1.7,0x363737,.9,{dynamics:{start_px:8,end_px:7}})
  }
}

function fire({ path, layer, ink, random }) {
  layer('haze','screen')
  for (let i=0;i<52;i++) {
    const y=80+random()*235
    ink([[225+Math.sin(y/50)*37+80*random(),y]],54+random()*82,0xb1a0b9,.065,{brush:'soft'})
  }
  ink([[176,392],[255,349],[345,396]],198,0xf34c12,.59,{brush:'soft'})
  layer('flames','linear_dodge')
  for(let i=0;i<90;i++){
    const x=120+random()*265, h=55+random()*247*Math.sin((x-120)*Math.PI/265)
    const w=14+random()*40, dx=random()*48-24
    const y=401+random()*27-Math.abs(x-254)*.23
    const p=path.cubic([[x,y],[x+dx*2,y-h*.6],[x-43+dx,y-h*.66],[x+dx+21,y-h]])
    ink(p,w,0xfe9419,.32,{brush:'soft',dynamics:{end_px:h*.82,
      colors:[[0,0xffe392],[.35,0xe76211],[.87,0xd93306],[1,0xdd1600]]}})
  }
  layer('coals','screen')
  ink([[147,389],[226,397],[302,399],[355,387]],70,0xff7714,.93,{brush:'soft'})
  for(let i=0;i<135;i++) {
    const x=random()*270+120,y=411+random()*44-Math.abs(255-x)*.33
    ink([[x,y]],random()*17,0xff6615,random()*.38,{brush:'soft'})
  }
  layer('embers','screen')
  for (let i=0;i<100;i++){
    const x=random()*308+102,y=random()*351+81
    ink([[x,y],[x+random()*4,y-random()*10]],random()*2+.4,0xff812e,random(),{dynamics:{end_px:6}})
  }
}

function gem({ layer, ink, polar, circle }) {
  layer('facets')
  for(let i=0;i<8;i++){
    const a=i*Math.PI/4,b=a+Math.PI/4
    const left=polar(a,177),right=polar(b,177)
    const c=[0x085a7f,0x82e5db,0x124462,0xb8ffff,0x0f5575,0x163360,0x3598a5,0x1c6677]
    for(let n=0;n<=96;n++){
      const t=n/96
      const point=left.map((u,j)=>u*(1-t)+right[j]*t)
      ink([[256,256],point],2.2,c[i],1,{dynamics:{colors:[[0,c[(i+1)%8]],[.6,c[i]],[1,c[(i+5)%8]]]}})
    }
  }
  layer('rims','screen')
  for (const r of [176,184,203]) ink(circle(r,8),r===184?5:1.6,0xffbe72)
  ink(circle(82,8),1.4,0xa2f6fb,.64)
  for(let i=0;i<8;i++) ink([polar(i*Math.PI/4,82),polar(i*Math.PI/4,177)],1,0xeefcfc,.76)
  ink([[132,132]],96,0xa3f9ff,.97,{brush:'soft'})
  for(const a of [0,Math.PI/2]) ink([-45,0,45].map(t=>[132+t*Math.cos(a),132+t*Math.sin(a)]),
    3,0xffffff,1,{dynamics:{width:[[0,0],[.5,3],[1,0]]}})
}

function lines({ path, layer, ink }) {
  layer('silhouette')
  const black=0x191821
  for(const sign of [1,-1]){
    const mirror=x=>256+sign*x
    const pen=(pts,w=5)=>ink(path.chain(pts.map(([x,y])=>[mirror(x),y])),w,black,1,
      {dynamics:{width:[[0,.6],[.18,w],[.69,w*.8],[1,.1]]}})
    pen([[0,393],[92,390],[184,353],[171,264],[204,248],[194,197],[163,167],[168,147],[162,85],[147,60],[129,64],[80,95],[68,124],[47,118],[20,112],[-10,116]],8)
    pen([[77,161],[85,117],[128,82],[139,79],[148,123],[147,151],[136,169]],4)
    pen([[32,242],[53,218],[104,212],[123,206],[96,267],[53,259],[32,242]],6)
    ink([[mirror(76),229],[mirror(72),247]],10,black,1,{dynamics:{start_px:7,end_px:9}})
    pen([[0,288],[0,315],[35,325],[50,301]],4)
    pen([[0,289],[4,287],[15,276],[14,273],[9,271],[2,271],[0,271]],5)
    for(let j=0;j<5;j++) pen([[57,282+7*j],[93,269+9*j],[165,247+22*j],[234,266+27*j]],1.9)
    for(let j=0;j<6;j++) pen([[12+11*j,132+3*j],[18+12*j,144],[18+9*j,160],[11+9*j,182+3*j]],3)
  }
}

const node = (file, input, args=[]) => execFileSync(process.execPath, ['scripts/'+file,...args], {
  input, maxBuffer:32*1024*1024, timeout:45000, env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:tmpdir()},
})
for(const subject of [seal,sweep,landscape,fire,gem,lines]){
  const code='export default ctx=>('+draw.toString()+')(ctx,'+subject.toString()+')'
  const input=JSON.stringify({version:3,brush_features:['fine-v1','studio-v1','contour-v1'],code,
    seed:248,rng_version:1,params:{},params_schema:{},brushes:['hard','soft'].map(id=>({
      id,version:2,spacing:25,hardness:id==='hard'?100:0,
    }))})
  const render=()=>{
    const {layers,faces,failure}=JSON.parse(node('creative-image-live-paint.mjs',input))
    assert.ok(!failure,subject.name+': '+JSON.stringify(failure))
    return layers.map(({key,name,blend,opacity,pixel_bounds,manifest_root_id})=>({
      key,name,blend,opacity,pixel_bounds,face:faces[manifest_root_id],
    }))
  }
  const result=render()
  assert.ok(result.length>0)
  const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
  assert.equal(hash(result),hash(render()),subject.name+' replay')
  const source=Buffer.alloc(512*512*4,Buffer.from([landscape,lines].includes(subject)?[240,237,222,255]:[8,17,33,255]))
  const bottom={id:'base',name:'base',kind:'pixel',parent_id:null,order:0,visible:true,opacity:1,
    fill_opacity:1,blend_mode:'normal',offset_x:0,offset_y:0,manifest_root_id:'base',pixel_bounds:{x:0,y:0,width:512,height:512}}
  const faces={},layers=[bottom]
  for(const {key,name,blend,opacity,pixel_bounds,face} of result){
    assert.equal(face.format,'rgba8')
    assert.deepEqual(face.bounds,pixel_bounds)
    layers.push({...bottom,id:key,name,blend_mode:blend,order:layers.length,opacity,manifest_root_id:key,pixel_bounds})
    faces[key]={Format:face.format,Bounds:pixel_bounds,Data:face.data}
  }
  const file=join(dir,subject.name+'.tiles.json')
  writeFileSync(file,JSON.stringify({layers,faces,rgba:source.toString('base64')}),{mode:0o600})
  const report=JSON.parse(node('creative-image-local-adjustment.e2e.mjs',undefined,[file]))
  assert.ok(report.protectedChanged>1000 && report.alphaChanged===0)
  console.log(subject.name,result.length,report.protectedChanged,hash(result))
  rmSync(file)
  rmSync(join(dir,subject.name+'.original.png'))
}
