import { defaultBrush } from '../src/creative-image/state/brush.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { PaintBudget, preparePasses, schedulePaint } from '../src/creative-scene/sandbox/paintBudget.ts'
import { isCompileRequest, readSandboxMessage } from '../src/creative-scene/sandbox/protocol.ts'
import {
  readPaintReply, validatePaintWork, validatePaintInput, validatePaintOutput, validatePaintRequest, PaintFailure,
  type PaintRequest,
} from '../src/creative-scene/sandbox/paintProtocol.ts'

const request: PaintRequest = {
  kind: 'paint', instance: 'a'.repeat(32), id: '0'.repeat(32), version: 1,
  input: {
    code: 'export default () => []', width: 1600, height: 1200, seed: 0xffffffff, rng_version: 1,
    params_schema: { t: { min: -1, max: 1, step: 0.1 } }, params: { t: 0.2 },
    brushes: [{ id: 'hard', version: 1, hardness: 100, spacing: 25 }, { id: 'soft', version: 1, hardness: 0, spacing: 25 }],
  },
}
const fill = { op: 'fill', opacity: 0.5, color: 0xaaffee }
const stroke = { op: 'stroke', opacity: 1, color: 0x303030, points: [[0, 0, 0.8]], radius: 1, brush: 'soft' }
const layer = { key: 'glow', name: '逆光', blend: 'screen', opacity: 0.5, ops: [fill], mask: { default: 255, ops: [stroke] } }

test('绘画与几何只消费各自的请求和回包，锁定版本、实例和请求身份', () => {
  const geometry = { type: 'compile', id: 1, lib_version: 1, code: '', params: {} }
  const result = { type: 'result', id: 1, ok: true, module: {}, glb: new ArrayBuffer(5) }
  const { kind, version, instance, id } = request
  const paint = { kind, version, instance, id, output: [fill] }
  assert.ok(isCompileRequest(geometry))
  assert.ok(readSandboxMessage(result))
  assert.ok(!isCompileRequest({ ...geometry, kind }))
  assert.equal(readSandboxMessage({ ...result, kind }), null)
  assert.equal(readSandboxMessage({ ...result, output: [] }), null)
  validatePaintRequest(request)
  assert.deepEqual(readPaintReply(paint, request), [fill])
  for (const extra of [{ kind: 'compile' }, { version: 2 }, { id: '9'.repeat(32) }, { instance: 'b'.repeat(32) },
    { error: 'invalid' }, { glb: result.glb }, { output: result }, { stack: 'secret' }, result]) {
    assert.throws(() => readPaintReply({ ...paint, ...extra }, request), PaintFailure)
  }
  assert.throws(() => readPaintReply({ kind, version, instance, id, error: 'secret' }, request), /无效/)
})

test('参数和冻结笔尖在创建沙箱前校验，拒绝原型键、非有限数和不对齐的值', () => {
  const { input } = request
  validatePaintInput(input)
  for (const key of ['__proto__', 'constructor', 'prototype', 'q'.repeat(33), '1']) {
    assert.throws(() => validatePaintInput({ ...input, params: { [key]: 1 }, params_schema: { [key]: input.params_schema.t } }))
  }
  for (const patch of [{ seed: -1 }, { seed: 2 ** 32 }, { rng_version: 2 }, { brushes: input.brushes.slice(1) },
    { code: '色'.repeat(22000) }, { params: { t: Infinity } }, { params: { t: 0.21 } }, { params: {} },
    { params: { t: 0, other: 1 } }, { params_schema: { t: { min: 0, max: 1, step: 0 } } },
    { source: {} }, { width: 0 }, { width: 20000, height: 20000 }]) {
    assert.throws(() => validatePaintInput({ ...input, ...patch }), PaintFailure)
  }
})

test('所有面共同计费，最后一层超限、未知字段或蒙版混入彩色都会拒绝整组', () => {
  const check = (value: unknown) => validatePaintOutput(value, request.input)
  const many = (n: number, op: unknown) => ({ layers: Array.from({ length: n }, (_, i) => ({ ...layer, key: 'k' + i, ops: [op] })) })
  check(many(8, fill))
  check(many(16, stroke))
  check({ layers: [{ ...layer, mask: { default: 0, ops: [] } }] })
  for (const bad of [many(9, fill), many(17, stroke), many(2, { ...stroke, points: Array(32768).fill([0, 0, 1]) }),
    { layers: [layer, layer] }, { layers: [layer], ops: [fill] }, { layers: [{ ...layer, mask: { default: 255, ops: [fill] } }] },
    { layers: [{ ...layer, blend: 'pass_through' }] }, [fill, { ...stroke, samples: [] }], [undefined], Array(2),
    [stroke, { ...fill, color: 2 ** 24 }], [{ ...stroke, points: [[0, 0, NaN]] }], Array(4097).fill(stroke),
    [{ op: 'radial', opacity: 1, from: [0, 0], to: [0, 0], colors: [0, 1] }]]) assert.throws(() => check(bad), PaintFailure)
})

test('8K 逆光多层大笔触、画幅内工作量、越界定位', () => {
  const tip = (radius: number) => ({ ...stroke, radius })
  const size = { width: 8306, height: 4672 }
  validatePaintOutput([700, 650, 620, 600, 2500].map(tip), size)
  validatePaintOutput([tip(2500)], { width: 200, height: 200 })
  assert.throws(() => validatePaintOutput(Array(17).fill(tip(2500)), { width: 200, height: 200 }), /上限/)
  const bad = { ...layer, key: 'bad', mask: { default: 0, ops: [stroke, tip(2501)] } }
  assert.throws(() => validatePaintOutput({ layers: [layer, bad] }, size),
    { reason: 'radius', field: 'layers[1].mask.ops[1].radius' })
  assert.throws(() => validatePaintOutput([{...stroke, points: [[0, 0, 1], [0, 4673, 1]]}], size),
    { reason: 'coordinates', field: 'ops[0].points[1]' })
  const { kind, version, instance, id } = request
  assert.throws(() => readPaintReply({ kind, version, instance, id, error: 'radius', field: 'injected' }, request),
    { reason: 'invalid' })
})

test('局部比例坐标仅换算一次，蒙版与图层复用同一笔印，半径仍为像素', () => {
  const {kind, version, instance, id} = request
  const input = {...request.input, layout: {coordinate_space:'normalized' as const,
    reference_rect:{x:501,y:65,width:400,height:300},anchors:[{name:'eye',x:.25,y:.5}]}}
  validatePaintInput(input)
  const dot = {...stroke,points:[[.25,.5,.8]]}
  const gradient = {op:'radial',from:[.25,.5],to:[1,1],opacity:1,colors:[0,0xffffff]}
  const reply = {kind,version,instance,id,output:{layers:[{...layer,ops:[dot,gradient],mask:{default:0,ops:[dot]}}]}}
  const result = readPaintReply(reply,{...request,input})
  assert.ok(!Array.isArray(result))
  const l=result.layers[0]
  assert.deepEqual(l.ops[0],{...stroke,points:[[601,215,.8]]})
  assert.deepEqual(l.mask?.ops,[l.ops[0]])
  assert.deepEqual(l.ops[1],{...gradient,from:[601,215],to:[901,365]})
  assert.deepEqual(dot.points,[[.25,.5,.8]])
  for (const anchors of [[{name:'constructor',x:0,y:0}],Array(2).fill(input.layout.anchors[0]),[{name:'x',x:1.01,y:0}]])
    assert.throws(()=>validatePaintInput({...input,layout:{...input.layout,anchors}}))
  assert.throws(()=>validatePaintOutput([{...stroke,points:[[1.1,.3,1]]}],input))
  assert.throws(()=>validatePaintOutput([{...stroke,points:Array.from({length:400},(_,i)=>[i%2,0,1])}],input))
})

test('绘画超限回传具体原因，图层与蒙版合计，路径可以通过沙箱校验', () => {
  const check = (output: unknown, reason: string, field?: string) => {
    assert.throws(() => validatePaintOutput(output, request.input), (error: unknown) => {
      if (!(error instanceof PaintFailure) || error.reason !== reason || error.field !== field) return false
      const { kind, version, instance, id } = request
      assert.throws(() => readPaintReply({kind, version, instance, id, ...error.diagnostic()}, request),
        (e: unknown) => e instanceof PaintFailure && e.reason === reason && e.field === field)
      return true
    })
  }
  check({layers:Array(17).fill(layer)}, 'layers', 'layers[16]')
  check(Array(4097).fill(stroke), 'operations', 'ops[4096]')
  check([{ ...stroke, points:Array(65537).fill([0,0,1]) }], 'points', 'ops[0]')
  check({layers:[{...layer,ops:Array(8).fill(fill),mask:{default:0,ops:[{...fill,color:0}]}}]},'fills','layers[0].mask.ops[0]')
  check([{ ...stroke, points:Array.from({length:100},(_,i)=>[i%2*1600,0,1]) }], 'stamps', 'ops[0]')
  check(Array(17).fill({...stroke,radius:2500}), 'area')
  check([{...stroke,points:Array(65536).fill([0.1111111111,0.1111111111,1])}], 'bytes')
})

const square = { width: 512, height: 512 }
const oldLine = { ...stroke, radius: .5, points: [[32.5,128.5,1],[480.5,128.5,1]] }

test('旧版 448 px 细线每根 449 枚笔印，291 根通过，第 292 根超 36 枚', () => {
  validatePaintOutput(Array(291).fill(oldLine), square)
  assert.equal(449 * 292 - 131072, 36)
  assert.throws(() => validatePaintOutput(Array(292).fill(oldLine), square),
    { reason: 'stamps', field: 'ops[291]' })
})

const fine: PaintRequest = {
  ...request, version: 2,
  input: { ...request.input, ...square, brushes: request.input.brushes.map(b => ({ ...b, version: 2 })) },
}
const line = { op: 'stroke', brush: 'hard', opacity: .9, color: 0xffffff, width_px: 1,
  points: [[32.5,128.5],[480.5,128.5,0]] }
const checkFine = (value: unknown, size = square) => validatePaintOutput(value, size, 2)

test('受信信封决定表达版本，不能串版、静默降级或混入直接编辑字段', () => {
  const { kind, version, instance, id } = fine
  const reply = { kind, version, instance, id, output: [line, oldLine] }
  validatePaintRequest(fine)
  assert.deepEqual(readPaintReply(reply, fine), reply.output)
  assert.throws(() => validatePaintRequest({ ...fine, input: request.input }), PaintFailure)
  assert.throws(() => validatePaintRequest({ ...request, input: fine.input }), PaintFailure)
  assert.throws(() => validatePaintRequest({ ...fine, version: 3 }), PaintFailure)
  assert.throws(() => readPaintReply({ ...reply, version: 1 }, fine), PaintFailure)
  assert.throws(() => readPaintReply({ ...reply, output: undefined, error: 'width_px' }, fine), PaintFailure)
  assert.throws(() => validatePaintOutput([line], square), PaintFailure)
  for (const field of ['operations[0].points','ops[1].dynamics.unknown','ops[1].dynamics.width\n','ops[12345]']) {
    assert.throws(() => readPaintReply({ kind, version, instance, id, error: 'dynamics', field }, fine), { reason: 'invalid' })
  }
  assert.throws(() => readPaintReply({ kind, version: 1, instance, id, error: 'dynamics', field: 'ops[0].dynamics' }, request),
    { reason: 'invalid' })
})

test('新版比例坐标换算不补空值，蒙版复用路径不改变原始值和沿程轨迹', () => {
  const { kind, version, instance, id } = fine
  const input = { ...fine.input, layout: { coordinate_space: 'normalized' as const,
    reference_rect: { x: 30, y: 70, width: 400, height: 200 }, anchors: [] } }
  const path = { ...line, points: [[.1,.5],[.5,.25,0]], flow: .25,
    dynamics: { pressure_size: true, pressure_opacity: false, min_width_px: .3, start_px: 2, end_px: 10,
      width: [[0,0],[.5,40],[1,0]], opacity: [[.25,.8],[.75,0]] } }
  const reply = { kind, version, instance, id, output: { layers: [{ ...layer, ops: [path], mask: { default: 0, ops: [path] } }] } }
  const output = readPaintReply(reply, { ...fine, input })
  assert.ok(!Array.isArray(output))
  const [parsed] = output.layers
  assert.deepEqual(parsed.ops[0], { ...path, points: [[70,170],[230,120,0]] })
  assert.deepEqual(parsed.mask?.ops, parsed.ops)
  assert.deepEqual(path.points, [[.1,.5],[.5,.25,0]])
})

test('宽度、沿程和压力错误能从最后的蒙版穿过两层校验，异常正文不进入回包', () => {
  const check = (op: unknown, reason: string, suffix: string) => {
    const output = { layers: [{ ...layer, mask: { default: 0, ops: [oldLine,op] } }] }
    const { kind, version, instance, id } = fine
    const field = 'layers[0].mask.ops[1]' + suffix
    assert.throws(() => checkFine(output), (e: unknown) => {
      assert.ok(e instanceof PaintFailure)
      assert.equal(e.reason, reason)
      assert.equal(e.field, field)
      assert.throws(() => readPaintReply({ kind, version, instance, id, ...e.diagnostic() }, fine), { reason, field })
      return true
    })
  }
  for (const width_px of [0, -1, null, undefined, Infinity, 5000.1]) check({ ...line, width_px }, 'width_px', '.width_px')
  for (const flow of [null, NaN, 1.1, -1]) check({ ...line, flow }, 'flow', '.flow')
  for (const dynamics of [null, { secret: true }, { constructor: 0 }, [], { width: undefined, extra: true }]) {
    check({ ...line, dynamics }, 'dynamics', '.dynamics')
  }
  for (const dynamics of [
    { width: [] }, { width: [[.5,0],[.5,1]] }, { width: [[1,0],[0,1]] }, { width: [[-1,1]] },
    { width: [[1,5001]] }, { width: [[1,null]] }, { opacity: [[1,1]] }, { opacity: [[1,-.01]] },
    { min_width_px: 1.01 }, { pressure_size: 1 }, { pressure_opacity: null }, { start_px: NaN }, { end_px: -1 },
  ]) check({ ...line, dynamics }, 'dynamics', '.dynamics.' + Object.keys(dynamics)[0])
  check({ ...line, points: [[0,2,1.1]] }, 'pressure', '.points[0]')
  check({ ...line, points: [[0,2,null]] }, 'pressure', '.points[0]')
  check({ ...line, points: [[0,2,0,1]] }, 'coordinates', '.points[0]')
  check({ ...line, color: 255 }, 'color', '.color')
  for (const invalid of [{ ...line, radius: 1 }, { ...oldLine, flow: 1 }, { ...oldLine, dynamics: {} },
    { ...oldLine, points: [[1,2]] }, { ...line, points: [] }, { ...line, unexpected: 'hidden' }]) {
    assert.throws(() => checkFine([invalid]), PaintFailure)
  }
})

test('新表达按文档弧长计量，跨层、蒙版、旧半径与沿程参数不能拆开预算', () => {
  checkFine(Array(292).fill(line))
  assert.throws(() => checkFine(Array(292).fill(oldLine)), { reason: 'stamps', field: 'ops[291]' })
  const exact = { ...line, points: Array.from({length:513}, (_,i) => [512*(i%2), 0]) }
  checkFine([exact])
  assert.throws(() => checkFine({ layers: [{ ...layer, ops: [exact], mask: { default: 0, ops: [line] } }] }),
    { reason: 'length', field: 'layers[0].mask.ops[0]' })
  const dots = { ...line, points: Array(65534).fill([0,0]), dynamics: { width: [[0,1],[1,0]] } }
  checkFine([dots])
  assert.throws(() => checkFine([dots,oldLine]), { reason: 'points', field: 'ops[1]' })
  const heavy = { ...line, points: Array(1000).fill([1,1]) }
  assert.throws(() => checkFine([...Array(291).fill(oldLine), heavy]), { reason: 'segments', field: 'ops[291]' })
  const tiny = { width: 20, height: 20 }
  assert.throws(() => checkFine(Array(17).fill({ ...line, points: [[1,2]], dynamics: { width: [[0,5000]] } }), tiny),
    { reason: 'area', field: 'ops[16]' })
  assert.throws(() => checkFine({ layers: [layer, { ...layer, key: 'second' }] }, { width: 10240, height: 10240 }),
    { reason: 'memory', field: 'layers[1].ops[0]' })
})

test('精细线段与旧笔印、跨块次数都卡在恰好通过和再加一项', () => {
  const dot = { ...line, points: [[512,512]] }
  // 291 * 449 + 413 = 131072. Even near-zero segments must be bounded.
  const tiny = { ...line, points: Array.from({length:414}, (_,i) => [i/100,0]) }
  const mixed = [...Array(291).fill(oldLine), tiny]
  checkFine(mixed)
  assert.throws(() => checkFine([...mixed,dot]), { reason: 'segments', field: 'ops[292]' })
  // 4094 four-block dots, one six-block line and a final two- or three-block line.
  const size = { width: 1536, height: 1024 }
  const near = [...Array(4094).fill(dot), { ...line, points: [[512,512],[1024,512]] }]
  checkFine([...near, { ...line, points: [[512,100]] }], size)
  assert.throws(() => checkFine([...near, { ...line, points: [[512,100],[1024,100]] }], size),
    { reason: 'tiles', field: 'ops[4095]' })
})

test('局部定位按参考区域像素计入全局长度，超过 1 px 在宿主拒绝', () => {
  const { kind, version, instance, id } = fine
  const input = { ...fine.input, layout: { coordinate_space: 'normalized' as const,
    reference_rect: { x: 0, y: 40, width: 512, height: 100 }, anchors: [] } }
  const points = Array.from({length:513}, (_,i) => [i%2,.5])
  const reply = {kind,version,instance,id,output:[{ ...line, points }]}
  const result = readPaintReply(reply, { ...fine, input })
  assert.ok(Array.isArray(result) && result[0].op === 'stroke')
  assert.deepEqual(result[0].points[1],[512,90])
  points.push([1/512,.5])
  assert.throws(() => readPaintReply(reply, { ...fine, input }), {reason:'length',field:'ops[0]'})
})

test('多层输出超过 1 MiB 时按 UTF-8 大小定位到对应蒙版的指令', () => {
  const large = { ...line, points: Array(25000).fill([.123456789123456,.123456789123456]) }
  const extra = { ...line, points: large.points.slice(0,7000) }
  const output = { layers: [{ ...layer, name:'图'.repeat(200), ops:[large], mask:{default:0,ops:[extra]} }] }
  assert.throws(() => checkFine(output), {reason:'bytes',field:'layers[0].mask.ops[0]'})
})

test('暂存加单块工作内存达到 512 MiB 时允许，增加一字节即拒绝', () => {
  const budget = new PaintBudget(square)
  const tile = 512 * 512 * 24 + 32 * 1024
  budget.reserve(512 * 1024 * 1024 - tile, 'ops[0]')
  assert.throws(() => budget.reserve(1, 'ops[1]'), { reason: 'memory', field: 'ops[1]' })
})

test('极短折返也计入实际重复调度，显式窄轨迹不按未使用的宽笔尖拒绝', () => {
  const size = { width: 8192, height: 8192 }
  const stroke = { ...line, width_px: 5000, points: Array.from({length:8000},(_,i)=>[4096+(i%2)*.01,4096]) }
  assert.throws(() => checkFine([stroke], size), {reason:'tiles',field:'ops[0]'})
  checkFine([{ ...stroke, dynamics:{width:[[0,.5],[1,.5]]} }], size)
})

test('8K 稀疏笔迹按分段经过的块和每面驻留块计费，保留密集绘制上限', () => {
  const size = { width:8192, height:8192 }
  const dots = [2,8188].map(x=>({...line,points:[[x,x]]}))
  checkFine({layers:['one','two'].map(key=>({...layer,key,ops:dots}))},size)
  const diagonal = Array.from({length:2050},(_,i)=>{
    const x=1+i*8190/2049
    return [x,x]
  })
  checkFine([{...line,width_px:2,points:diagonal}],size)
  assert.throws(()=>checkFine({layers:['a','b'].map(key=>({...layer,key,ops:[fill]}))}, size),{reason:'memory'})
})

test('绘画环境只取本次冻结的能力，协议、Worker 与回包不能偷偷升级旧程序', () => {
  const { input, ...identity } = request
  const fine = {...input,brushes:input.brushes.map(b=>({...b,version:2 as const}))}
  const studio = {...fine,brush_features:['fine-v1','studio-v1'] as ['fine-v1','studio-v1']}
  const v2 = {...identity,version:2 as const}
  validatePaintRequest({...v2,input:studio})
  validatePaintWork({version:2,input:studio})
  for (const features of [null,undefined,[],['fine-v1'],['studio-v1'],['fine-v1','fine-v1'],
    ['studio-v1','future'],['fine-v1','studio-v1','future']]) {
    const invalid = {...fine,brush_features:features}
    assert.throws(()=>validatePaintRequest({...v2,input:invalid}),PaintFailure)
    assert.throws(()=>validatePaintWork({version:2,input:invalid}),PaintFailure)
  }
  assert.throws(()=>validatePaintRequest({...request,input:{...input,brush_features:studio.brush_features}}),PaintFailure)
  for (const original of [fine,studio]) {
    assert.throws(()=>readPaintReply({...v2,output:[fill],brush_features:studio.brush_features},
      {...v2,input:original}),PaintFailure)
  }
  assert.throws(()=>readPaintReply({...v2,error:'path_range'}, {...v2,input:fine}),{reason:'invalid'})
  assert.throws(()=>readPaintReply({...v2,error:'path_range'}, {...v2,input:studio}),{reason:'path_range'})
  assert.throws(()=>readPaintReply({...v2,error:'path_range',field:'ops[1]'}, {...v2,input:studio}),{reason:'invalid'})
})

test('扁笔和色标只属于明确声明 studio 的精细笔迹，索引穿过桥接层',()=>{
  const input={...request.input,brushes:request.input.brushes.map(b=>({...b,version:2 as const})),
    brush_features:['fine-v1','studio-v1'] as ['fine-v1','studio-v1']}
  const op={op:'stroke',brush:'hard',width_px:15,opacity:.7,color:0x222222,points:[[0,0],[20,45]],
    aspect:.2,angle_deg:225,follow:true,dynamics:{colors:[[0,0],[1,0xff0000]]}}
  validatePaintOutput([op],input,2)
  const {brush_features:_,...prior}=input
  for (const extra of [{aspect:.2},{follow:false},{angle_deg:0},{dynamics:op.dynamics}]) {
    const {aspect:_a,follow:_b,angle_deg:_c,dynamics:_d,...basic}=op
    assert.throws(()=>validatePaintOutput([{...basic,...extra}],prior,2))
    assert.throws(()=>validatePaintOutput([{...stroke,...extra}],input,2))
  }
  for (const [patch,field] of [[{aspect:0},'aspect'],[{aspect:1.01},'aspect'],[{angle_deg:Infinity},'angle_deg'],
    [{follow:1},'follow'],[{dynamics:{colors:[]}},'dynamics.colors'],
    [{dynamics:{colors:[[0,1],[0,2]]}},'dynamics.colors[1]'],
    [{dynamics:{colors:[[0,1],[1,0x1000000]]}},'dynamics.colors[1]']] as const) {
    assert.throws(()=>validatePaintOutput([{...op,...patch}],input,2),{field:'ops[0].'+field})
  }
  assert.throws(()=>validatePaintOutput({layers:[{...layer,mask:{default:0,ops:[op]}}]},input,2),
    {field:'layers[0].mask.ops[0].dynamics.colors[1]',reason:'color'})
  const {input:_i,...identity}=request
  const fail={...identity,version:2 as const,error:'color',field:'ops[1].dynamics.colors[1]'}
  assert.throws(()=>readPaintReply(fail,{...identity,version:2,input}),{reason:'color',field:fail.field})
  assert.throws(()=>readPaintReply(fail,{...identity,version:2,input:prior}),{reason:'invalid'})
})

test('色标不挤占别的通道，跨面预算包括节点和可复用的一块浮点颜色缓冲',()=>{
  const points=[{x:0,y:0,pressure:1},{x:128,y:20,pressure:1}]
  const settings={...defaultBrush('brush'),size:4,dynamics:{colors:[[0,0],[.1,0x44],[.9,0x99],[1,0xbb]] as [number,number][]}}
  const b=new PaintBudget({width:512,height:512})
  const passes=b.fine(points,settings,'ops[0]')
  assert.equal(passes[0].segments.length,3)
  assert.equal(b.points,6)
  b.fine(points,settings,'ops[1]')
  assert.equal(b.points,12)
  b.reserve(512*1024*1024 - 512*512*(24+16) - 32*1024,'ops[1]')
  assert.throws(()=>b.reserve(1,'ops[2]'),{reason:'memory',field:'ops[2]'})
})

test('Studio 跨层全量交付超出旧单批的长线和笔印，超出总量带首个越界位置与用量', () => {
  const input = { ...request.input, width: 4096, height: 2160, brush_features: ['fine-v1','studio-v1'] as ['fine-v1','studio-v1'] }
  const line = { ...stroke, radius: .5, points:[[0,10,1],[1024,10,1]] }
  const {radius: _, ...fine} = { ...line, width_px: 1 }
  const face = (key: string, n: number) => ({ ...layer, mask: { default:255, ops:[] }, key, ops:Array(n).fill(fine) })
  validatePaintOutput({layers:[face('a',128), face('b',129)]}, input, 2)
  validatePaintOutput(Array(300).fill(line), input, 2)
  validatePaintOutput(Array(1024).fill(fine), input, 2)
  const req = { ...request, version: 2 as const, input }
  assert.throws(() => validatePaintOutput({layers:[face('a',512),face('b',513)]}, input, 2), (err: unknown) => {
    assert.ok(err instanceof PaintFailure)
    const expected = { reason:'length', field:'layers[1].ops[512]', usage:{used:1049600,limit:1048576} }
    const reply = {kind:req.kind,version:req.version,instance:req.instance,id:req.id,...err.diagnostic()}
    assert.throws(() => readPaintReply(reply,req), expected)
    for (const usage of [{used:2,limit:1,raw:'x'},{used:NaN,limit:1},{used:1,limit:5}])
      assert.throws(() => readPaintReply({...reply,usage},req),{reason:'invalid'})
    return true
  })
  assert.throws(() => validatePaintOutput(Array(512).fill(line),input,2),{reason:'stamps',field:'ops[511]'})
  // Estimated GPU work is scheduled. The existing geometry limits still apply.
  const diagonal = {...fine,points:Array.from({length:33},(_,i)=>[i*128,i*67.5])}
  validatePaintOutput(Array(56).fill(diagonal),input,2)
  validatePaintOutput(Array(128).fill(diagonal),input,2)
  assert.throws(() => validatePaintOutput(Array(300).fill(diagonal),input,2),{reason:'length'})
  const wide = { ...fine, width_px: 5000, points:[[128,128]] }
  const small = { ...input,width:256,height:256 }
  validatePaintOutput(Array(32).fill(wide),small,2)
  assert.throws(() => validatePaintOutput(Array(33).fill(wide),small,2),{reason:'area',usage:{used:33*65536,limit:32*65536}})
  const points=Array(60000).fill([0.123456789123,0.123456789123])
  assert.throws(() => validatePaintOutput([{...fine,points}],square,2),{reason:'bytes'})
  validatePaintOutput([{...fine,points}],input,2)
  assert.throws(() => validatePaintOutput([{...fine,points:[]}],input,2),{reason:'operation',field:'ops[0].points'})
  assert.throws(() => validatePaintOutput({layers:[face('a',1),face('a',1)]},input,2),{reason:'layer_key',field:'layers[1]'})
  assert.throws(() => validatePaintOutput({layers:[{...face('a',1),name:''}]},input,2),{reason:'layer_name',field:'layers[0]'})
})

test('曲线轮廓版本绑定笔尖轨迹、擦除和柔化；旧任务无权升级', () => {
  const base: PaintRequest['input']={...request.input,brush_features:['fine-v1','studio-v1','contour-v1'],
    brushes:request.input.brushes.map(b=>({...b,version:2}))}
  const old: PaintRequest['input']={...base,brush_features:['fine-v1','studio-v1']}
  const pen={brush:'soft',width_px:12,hardness:0.7,opacity:0.9,points:[[20,20],[80,20]],
    dynamics:{interpolation:'smooth',aspect:[[0,.2],[1,1]],hardness:[[0,.1],[.8,.8],[1,.4]],
      angle_deg:[[0,-45],[1,80]]}}
  const soft={...pen,op:'soften',blur_px:4},erase={...pen,op:'erase'}
  const stroke={...pen,op:'stroke',color:12}
  const out=[stroke,erase,soft]
  validatePaintInput(base,2)
  validatePaintOutput(out,base,2)
  for(const op of out) assert.throws(()=>validatePaintOutput([op],old,2))
  for(const d of [{aspect:[[0,0]]},{angle_deg:[[0,361]]},{hardness:[[.5,1.1]]},{interpolation:'foo'}])
    assert.throws(()=>validatePaintOutput([{...stroke,dynamics:d}],base,2),{reason:'dynamics'})
  assert.throws(()=>validatePaintOutput([{...soft,blur_px:1.5}],base,2),{reason:'soften',field:'ops[0].blur_px'})
  validatePaintOutput(Array(5).fill({...soft,blur_px:16}),base,2)
  const budget=new PaintBudget(base,2,true)
  for(let i=0;i<60;i++) budget.reserveHalo({width:620,height:620},'ops[0]')
  assert.throws(()=>budget.reserveHalo({width:4096,height:4096},'ops[1]'),{reason:'memory',field:'ops[1]'})
  assert.throws(()=>validatePaintOutput([{...erase,color:0}],base,2))
  assert.throws(()=>validatePaintOutput({layers:[{key:'a',name:'a',blend:'normal',opacity:1,
    ops:[stroke],mask:{default:0,ops:[erase]}}]},base,2))
})

test('单调平滑轨迹不溢色、不越界，分派预算包含派生段',async()=>{
  const {fineSegments,strokeColor,fineSegmentBudget}=await import('../src/creative-image/state/brush.ts')
  const d = {interpolation:'smooth' as const, width:[[0,0],[.33,70],[.39,75],[1,0]] as [number,number][],
    colors:[[0,0],[.5,0xff00ff],[1,0xff00ff]] as [number,number][], opacity:[[0,0],[.35,.98],[1,.1]] as [number,number][]}
  const steps = fineSegments([{x:0,y:0,pressure:1},{x:120,y:0,pressure:1}],
    {...defaultBrush('brush'),dynamics:d,contour:true})
  assert.ok(steps.length>30 && steps.length<=fineSegmentBudget(2,d))
  assert.equal(steps.at(-1)?.b.width,0)
  for(const {a} of steps) assert.ok(a.width>=0 && a.width<=75 && a.opacity>=0 && a.opacity<=1)
  for(let i=0;i<=100;i++){
    const [r,g,b]=strokeColor(d.colors,i/100,true)
    assert.ok(r>=0 && r<=255 && r===b && g===0)
  }
})

test('轮廓笔按实际路径分派，密集色标计入点数，常量宽度仍能覆盖压感',async()=>{
  const {fineSegments,fineSegmentBudget,trackCount}=await import('../src/creative-image/state/brush.ts')
  const colors=Array.from({length:4096},(_,i)=>[i/4095,i*13] as [number,number])
  const dynamics={colors,width:[[0,13],[.4,13],[1,13]] as [number,number][],pressure_size:true}
  const tip={...defaultBrush('brush'),size:40,pressureSize:true,contour:true,dynamics}
  const plan=fineSegments([{x:0,y:1,pressure:1},{x:35,y:1,pressure:0}],tip)
  assert.equal(plan.length,1)
  assert.equal(plan[0].a.width,13)
  assert.equal(plan[0].b.width,13)
  assert.equal(trackCount(dynamics),4099)
  assert.equal(fineSegmentBudget(2,dynamics,true),1)
  assert.ok(fineSegmentBudget(2,dynamics)>4096)
})

test('局部柔化按预乘颜色混合，保留透明锁，跨块读邻域',async()=>{
  const {softenPixels,padded,unpad}=await import('../src/creative-image/host/paintSoften.ts')
  const src=new Uint8Array(1024*4)
  for(let x=0;x<1024;x++)src.set(x<512?[255,0,0,255]:[0,0,255,0],x*4)
  const stencil=new Uint8Array(src.length).fill(255)
  const locked=softenPixels(src,stencil,1024,8,true)
  assert.deepEqual(locked,src)
  const all=softenPixels(src,stencil,1024,8,false)
  assert.deepEqual([...all.slice(512*4,512*4+4)],[255,0,0,120])
  for(const x of [0,512]){
    const tile={x,y:0,width:512,height:1}
    const ext=padded(tile,8,1024,1)
    const part=softenPixels(src.slice(ext.x*4,(ext.x+ext.width)*4),stencil,ext.width,8,false)
    assert.deepEqual(unpad(part,ext,tile),all.slice(x*4,(x+512)*4))
  }
})

test('4K 密集笔路即使旧估算超过 2^31 也保留全部细节，后段非有限坐标准确定位',()=>{
  const input={width:4096,height:4096,brush_features:['fine-v1','studio-v1','contour-v1'] as const}
  const ops=Array.from({length:1503},(_,j)=>({
    op:'stroke',brush:'hard',width_px:j%2 ? 1.3 : 27,opacity:.8,color:0x322880,
    points:Array.from({length:23},(_,i)=>[64+(j%12)*270+i*20,30+(j%9)*384+Math.sin(i*.095)*320]),
    dynamics:{width:[[0,1],[.53,j%2?1.3:27],[.86,1],[1,0]],
      colors:Array.from({length:15},(_,i)=>[i/14,0x333366+2048*i])}
  }))
  const verify=()=>validatePaintOutput({layers:[{...layer,ops}]},{...input,brush_features:[...input.brush_features]},2)
  verify()
  for(const x of [NaN,Infinity,-Infinity]){
    ops[1398].points[0][0]=x
    assert.throws(verify,{reason:'nonfinite',field:'layers[0].ops[1398].points[0]'})
  }
  ops[1398].points[0][0]=-1
  assert.throws(verify,{reason:'coordinates',field:'layers[0].ops[1398].points[0]'})
})

test('调度按块剔除无交集段。重复扫过、端部和行程不变，拆分不重复计入访问上限',()=>{
  const points=Array.from({length:33},(_,i)=>({x:10+i*15,y:10+i*15,pressure:1}))
  const options={...defaultBrush('brush'),size:1,contour:true}
  const source=preparePasses(points,options)
  const original=source.flatMap(p=>p.segments)
  const square={x:0,y:0,width:512,height:512}
  const split=schedulePaint(source,square)
  assert.equal(split.visits,1)
  assert.ok(split.passes.length>1)
  assert.deepEqual(split.passes.flat(),original)
  assert.equal(schedulePaint(source,{...square,x:370,y:0,height:90}).visits,0)
  const tail=schedulePaint(source,{...square,x:460})
  assert.deepEqual(tail.passes.flat(),original.slice(-3))
  const turn=preparePasses([{x:0,y:6,pressure:1},{x:510.2,y:6,pressure:1},{x:0,y:6,pressure:1}],
    {...options,size:4})
  assert.equal(schedulePaint(turn,{...square,x:512}).passes.flat().length,2)
  const tiny=preparePasses(points.map(p=>({...p,x:p.x/20,y:p.y/20})),options)
  assert.equal(schedulePaint(tiny,square).passes.length,1)
})
