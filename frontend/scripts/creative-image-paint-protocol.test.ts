import test from 'node:test'
import assert from 'node:assert/strict'
import { isCompileRequest, readSandboxMessage } from '../src/creative-scene/sandbox/protocol.ts'
import {
  readPaintReply, validatePaintInput, validatePaintOutput, validatePaintRequest, PaintFailure,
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
