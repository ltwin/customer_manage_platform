import assert from 'node:assert/strict'
import test from 'node:test'
import { paintPath } from '../src/creative-scene/sandbox/paintPath.ts'
import { validatePaintOutput, readPaintReply, type PaintRequest } from '../src/creative-scene/sandbox/paintProtocol.ts'

const crop = { coordinate_space: 'normalized' as const, reference_rect: { x:1200, y:480, width:800, height:400 }, anchors: [] }
const px = paintPath()
const rel = paintPath(crop)
const close = (p: number[], q: number[]) => {
  assert.equal(p.length, q.length)
  p.forEach((v,i) => assert.ok(Math.abs(v-q[i]) <= 1e-10, String(v)+' vs '+q[i]))
}

test('P0 自算点列与裁片映射作参照，只在宿主换算，画幅落点再减图层原点', () => {
  const {x,y,width,height} = crop.reference_rect
  const points = [[100/400,50/200],[150/400,50/200]]
  const request: PaintRequest = {
    kind:'paint',version:2,instance:'a'.repeat(32),id:'b'.repeat(32),input:{
      code:'export default ()=>[]',seed:1,rng_version:1,params:{},params_schema:{},brushes:[
        {id:'hard',version:2,spacing:25,hardness:100},{id:'soft',version:2,spacing:25,hardness:0}],
      width:2400,height:1600,layout:crop,
    },
  }
  const { input: _, ...identity } = request
  const result = readPaintReply({...identity,output:[{op:'stroke',brush:'hard',width_px:1,opacity:1,color:1,points}]},request)
  assert.ok(Array.isArray(result) && result[0].op==='stroke')
  assert.deepEqual(result[0].points, [[1400,580],[1500,580]])
  assert.deepEqual(result[0].points.map(([x,y])=>[x-1300,y-500]),[[100,80],[200,80]])
  const sub = rel.section(points,0.2,0.8,2,3)
  assert.deepEqual(sub.map(([u,v])=>[u*width+x,v*height+y]),[[1420,583],[1450,583],[1480,583]])
})

test('三次曲线按参数等分，取段按弧长，端点不共享可改引用', () => {
  const control = [[0,0],[0,12],[12,12],[12,0]]
  const line = px.cubic(control,4)
  assert.deepEqual(line,[[0,0],[1.875,6.75],[6,9],[10.125,6.75],[12,0]])
  assert.deepEqual(px.cubic(control,1),[control[0],control[3]])
  close(px.section([[0,0],[1,0],[100,0]],.2,.8,3,3).flat(),[20,3,40,3,60,3,80,3])
  assert.deepEqual(px.section([[0,0],[100,0]],.2,.8,1,-3),[[20,-3],[80,-3]])
  line[0][0]=38
  assert.equal(control[0][0],0)
  assert.ok(Object.isFrozen(px))
})

test('非方形参考框内用文档像素求切线、等弧长和带符号的偏移，不钳边', () => {
  const line = [[0,0],[.5,0],[.5,1]]
  const mid = rel.at(line,.5)
  assert.deepEqual(mid.point,[.5,0])
  close(mid.tangent,[Math.SQRT1_2,Math.SQRT1_2])
  close(mid.normal,[-Math.SQRT1_2,Math.SQRT1_2])
  close(rel.at([[0,0],[1,1]],.7).tangent,[2/Math.sqrt(5),1/Math.sqrt(5)])
  assert.deepEqual(rel.section(line,0,1,4),[[0,0],[.25,0],[.5,0],[.5,.5],[.5,1]])
  close(rel.section(line,.5,.5,5,10)[0],[.5-10*Math.SQRT1_2/800,10*Math.SQRT1_2/400])
  assert.deepEqual(rel.section(line,0,.25,1,-4),[[0,-.01],[.25,-.01]])
})

test('重复点与完全折返不改变行程，零长按点按，切向只使用可用邻边', () => {
  const turn = [[1,3],[1,3],[8,3],[8,3],[1,3],[1,3]]
  assert.deepEqual(px.at(turn,0).tangent,[1,0])
  assert.deepEqual(px.at(turn,.5).tangent,[-1,0])
  assert.deepEqual(px.at(turn,1).tangent,[-1,0])
  assert.deepEqual(px.section(turn,.5,.5,4,2),[[8,1]])
  assert.deepEqual(px.section([[2,2],[2,2]],0,1,4,5),[[2,7]])
  assert.deepEqual(px.at([[2,2]],.5),{point:[2,2],tangent:[1,0],normal:[0,1]})
  assert.deepEqual(px.section([[3,0],[3,10]],0,.5,1,2),[[1,0],[1,5]])
})

test('辅助点列先限规模，非法输入和数值溢出只返回受控原因', () => {
  const line = [[0,0],[10,10]]
  const control = [...line,...line]
  for (const n of [0,1.5,-1,Infinity,NaN]) {
    assert.throws(()=>px.cubic(control,n),{reason:'path_segments'})
    assert.throws(()=>px.section(line,0,1,n),{reason:'path_segments'})
  }
  for (const invalid of [[], [[1,Infinity]], [[1]], [[1,2,3]], Array(1), [[0,NaN]], [[1e308,0],[-1e308,0]]])
    assert.throws(()=>px.at(invalid,.5),{reason:'path_points'})
  assert.throws(()=>px.cubic(line,4),{reason:'path_points'})
  assert.throws(()=>px.section(line,.2,.1,2),{reason:'path_range'})
  assert.throws(()=>px.section(line,0,1,1,NaN),{reason:'path_range'})
  for (const t of [-1,1.1,NaN,Infinity]) assert.throws(()=>px.at(line,t),{reason:'path_range'})
  assert.throws(()=>px.cubic(control,2**32),{reason:'points'})
  assert.throws(()=>px.section(line,0,1,65536),{reason:'points'})
  assert.throws(()=>px.at(Array(65537),0),{reason:'points'})
  assert.equal(px.section(line,0,1,65535).length,65536)
})

test('贴边曲线可直接画，退化曲线偏移只产生一个点', () => {
  const edge=rel.cubic([[1,0],[1,.2],[1,.6],[1,1]],24)
  assert.ok(edge.every(p=>p[0]===1))
  validatePaintOutput([{op:'stroke',brush:'hard',width_px:1,opacity:1,color:1,points:edge}],
    {width:2400,height:1600,layout:crop,brush_features:['fine-v1','studio-v1']},2)
  const dot=rel.cubic(Array(4).fill([.5,.5]),24)
  assert.deepEqual(rel.section(dot,0,1,5,20),[[.5,.55]])
  assert.throws(()=>validatePaintOutput([{op:'stroke',brush:'hard',width_px:1,opacity:1,color:1,points:[[1.001,.2]]}],
    {width:2400,height:1600,layout:crop},2))
})

test('曲线按文档精度细分，显式段数可控，偏移法线跨过节点连续', () => {
  const p = paintPath(undefined,true)
  const c = [[452,164],[683,197],[491,507],[739,496]].map(v=>v.map(x=>x*4))
  const line = p.cubic(c,45)
  assert.equal(line.length,46)
  assert.ok(p.cubic(c).length>46)
  const d = p.cubic(c,720)
  let err=0
  for(let i=0;i<=50;i++){
    const a=p.section(line,i/50,i/50,1,200)[0], b=p.section(d,i/50,i/50,1,200)[0]
    err=Math.max(err,Math.hypot(a[0]-b[0],a[1]-b[1]))
  }
  assert.ok(err<1, 'offset '+err)
  assert.equal(p.cubic([[0,0],[1,0],[2,0],[3,0]]).length,2)
  assert.deepEqual(p.chain!([[1,1],[2,2],[3,3],[4,4],[5,5],[6,6],[7,7]]),[[1,1],[4,4],[7,7]])
  assert.throws(()=>p.chain!([[0,1],[1,2]]),{reason:'path_points'})
  assert.throws(()=>p.cubic(Array(4)),{reason:'path_points'})
  const editable=p.cubic([[0,0],[0,24],[36,24],[36,0]],6)
  editable[1]=[20,0]
  assert.deepEqual(p.at(editable,0).tangent,[1,0])
  const chain=p.chain!([[0,0],[0,24],[36,24],[36,0],[36,-24],[72,-24],[72,0]])
  close(p.at(chain,.5).tangent,[0,-1])
  assert.throws(()=>px.cubic(c,undefined as unknown as number),{reason:'path_segments'})
  assert.ok(!('chain' in px))
  assert.ok(p.cubic([[0,0],[40,0],[-40,0],[0,0]]).length>3)
  const cropPath=paintPath(crop,true)
  const a=cropPath.cubic([[0,0],[0,1],[1,1],[1,0]])
  assert.equal(a.length,p.cubic([[0,0],[0,400],[800,400],[800,0]]).length)
})
