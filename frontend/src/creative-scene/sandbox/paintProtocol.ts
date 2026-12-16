import { blendModeMeta, type PixelBlendMode } from '../../creative-image/engine/blendModes.ts'
import { isRecord, MAX_CODE_BYTES, utf8Length } from './protocol.ts'

export type PaintBrush = { id: 'soft' | 'hard'; version: 1; hardness: 0 | 100; spacing: 25 }
export type PaintInput = {
  code: string
  width: number
  height: number
  seed: number
  rng_version: 1
  params_schema: Record<string, { min: number; max: number; step: number }>
  params: Record<string, number>
  brushes: PaintBrush[]
}
type XY = [number, number]
export type PaintOp = { opacity: number } & (
  | { op: 'fill'; color: number }
  | { op: 'linear' | 'radial'; from: XY; to: XY; colors: [number, number] }
  | { op: 'stroke'; brush: PaintBrush['id']; radius: number; color: number; points: [number, number, number][] }
)
export type PaintLayer = {
  key: string
  name: string
  blend: PixelBlendMode
  opacity: number
  ops: PaintOp[]
  mask?: { default: 0 | 255; ops: PaintOp[] }
}
export type PaintOutput = PaintOp[] | { layers: PaintLayer[] }
export type PaintRequest = { kind: 'paint'; version: 1; instance: string; id: string; input: PaintInput }
export type PaintError = 'syntax' | 'runtime' | 'invalid' | 'limit'
export type PaintReply = Omit<PaintRequest, 'input'> & ({ output: PaintOutput } | { error: PaintError })

export class PaintFailure extends Error {
  readonly reason: PaintError
  constructor(reason: PaintError) {
    super({
      syntax: '绘画代码有语法错误或使用了不支持的接口',
      runtime: '绘画代码没有正常完成',
      invalid: '绘画参数或指令无效，请检查画幅、坐标、蒙版和笔尖',
      limit: '绘画指令超过上限，请减少笔触或缩小绘制范围',
    }[reason])
    this.reason = reason
  }
}

function requireValid(value: unknown, reason: PaintError = 'invalid'): asserts value {
  if (!value) throw new PaintFailure(reason)
}

function record(value: unknown): asserts value is Record<string, unknown> {
  requireValid(isRecord(value) && Object.getPrototypeOf(value) === Object.prototype)
}

function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  record(value)
  requireValid(Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)))
}

function list(value: unknown, max: number, min = 0): asserts value is unknown[] {
  requireValid(Array.isArray(value) && value.length >= min)
  requireValid(value.length <= max, 'limit')
  requireValid(Object.keys(value).length === value.length)
}

function number(value: unknown, min = 0, max = 1): asserts value is number {
  requireValid(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max)
}

function identifier(key: unknown): asserts key is string {
  requireValid(typeof key === 'string' && /^[a-zA-Z_][a-zA-Z_0-9]{0,31}$/.test(key) &&
    !['__proto__', 'prototype', 'constructor'].includes(key))
}

function parameters(schema: unknown, values: unknown) {
  record(schema)
  const names = Object.keys(schema)
  requireValid(names.length <= 32, 'limit')
  fields(values, names)
  for (const name of names) {
    identifier(name)
    const spec = schema[name], value = values[name]
    fields(spec, ['min', 'max', 'step'])
    const { min, max, step } = spec
    number(min, -Infinity, Infinity)
    number(max, min, Infinity)
    number(step, Number.MIN_VALUE, Infinity)
    number(value, min, max)
    const steps = (value - min) / step
    requireValid(Number.isFinite(steps) && Math.abs(steps - Math.round(steps)) <= 1e-7)
  }
}

export function validatePaintInput(value: unknown): asserts value is PaintInput {
  fields(value, ['code', 'width', 'height', 'seed', 'rng_version', 'params_schema', 'params', 'brushes'])
  const { code, width, height, seed, brushes } = value
  requireValid(typeof code === 'string' && code.length > 0 && !!code.trim())
  requireValid(utf8Length(code) <= MAX_CODE_BYTES, 'limit')
  number(width, 1, 20000)
  number(height, 1, 20000)
  number(seed, 0, 0xffffffff)
  requireValid(Number.isInteger(width) && Number.isInteger(height) && width * height <= 10240 ** 2)
  requireValid(Number.isInteger(seed) && value.rng_version === 1)
  parameters(value.params_schema, value.params)
  list(brushes, 2, 2)
  const tips = new Set<string>()
  for (const brush of brushes) {
    fields(brush, ['id', 'version', 'hardness', 'spacing'])
    requireValid(brush.id === 'hard' || brush.id === 'soft')
    requireValid(brush.version === 1 && brush.spacing === 25 && brush.hardness === (brush.id === 'hard' ? 100 : 0))
    tips.add(brush.id)
  }
  requireValid(tips.size === 2)
}

export function validatePaintRequest(value: unknown): asserts value is PaintRequest {
  fields(value, ['kind', 'version', 'instance', 'id', 'input'])
  requireValid(value.kind === 'paint' && value.version === 1)
  for (const nonce of [value.instance, value.id]) requireValid(typeof nonce === 'string' && /^[a-f0-9]{32}$/.test(nonce))
  validatePaintInput(value.input)
}

function color(value: unknown, mask: boolean) {
  number(value, 0, 0xffffff)
  requireValid(Number.isInteger(value) && (!mask || (value & 255) * 0x010101 === value))
}

type Budget = { ops: number; points: number; fills: number; stamps: number; area: number }
type Size = Pick<PaintInput, 'width' | 'height'>

function coords(v: unknown, size: Size, pressure: boolean): asserts v is XY | [...XY, number] {
  const length = pressure ? 3 : 2
  list(v, length, length)
  number(v[0], 0, size.width)
  number(v[1], 0, size.height)
  if (pressure) number(v[2])
}

function stroke(v: Record<string, unknown>, size: Size, mask: boolean, budget: Budget) {
  fields(v, ['op', 'opacity', 'brush', 'radius', 'color', 'points'])
  const { brush, radius, points } = v
  requireValid(brush === 'soft' || brush === 'hard')
  color(v.color, mask)
  number(radius, 0.5, 512)
  list(points, 65536 - budget.points, 1)
  budget.points += points.length
  let distance = 0, previous: readonly number[] | undefined
  for (const p of points) {
    coords(p, size, true)
    if (previous) distance += Math.hypot(previous[0] - p[0], previous[1] - p[1])
    previous = p
  }
  // I3 round v1 uses 25% diameter spacing, with pressure affecting opacity only.
  const stamps = 1 + Math.ceil(distance / Math.max(1, 2 * radius * 0.25))
  budget.stamps += stamps
  budget.area += stamps * Math.PI * radius ** 2
  requireValid(budget.stamps <= 131072, 'limit')
}

function ops(values: unknown, size: Size, mask: boolean, budget: Budget) {
  list(values, 4096 - budget.ops, mask ? 0 : 1)
  budget.ops += values.length
  for (const v of values) {
    record(v)
    number(v.opacity)
    if (v.op === 'stroke') {
      stroke(v, size, mask, budget)
      continue
    }
    requireValid(++budget.fills <= 8, 'limit')
    budget.area += size.width * size.height
    if (v.op === 'fill') {
      fields(v, ['op', 'opacity', 'color'])
      color(v.color, mask)
    } else {
      requireValid(v.op === 'linear' || v.op === 'radial')
      fields(v, ['op', 'opacity', 'from', 'to', 'colors'])
      coords(v.from, size, false)
      coords(v.to, size, false)
      requireValid(v.from[0] !== v.to[0] || v.from[1] !== v.to[1])
      list(v.colors, 2, 2)
      color(v.colors[0], mask)
      color(v.colors[1], mask)
    }
  }
}

function layer(v: unknown, keys: Set<string>, size: Size, budget: Budget) {
  record(v)
  const masked = Object.hasOwn(v, 'mask')
  fields(v, ['key', 'name', 'blend', 'opacity', 'ops', ...(masked ? ['mask'] : [])])
  identifier(v.key)
  requireValid(!keys.has(v.key))
  keys.add(v.key)
  requireValid(typeof v.name === 'string' && v.name.length <= 400 && v.name.trim() && [...v.name].length <= 200 && !v.name.includes('\0'))
  requireValid(typeof v.blend === 'string' && blendModeMeta(v.blend))
  number(v.opacity)
  ops(v.ops, size, false, budget)
  if (masked) {
    fields(v.mask, ['default', 'ops'])
    requireValid(v.mask.default === 0 || v.mask.default === 255)
    ops(v.mask.ops, size, true, budget)
  }
}

// Validate bounded depth and cardinality before encoding. No stringification
// of arbitrary Worker data (cycles, giant lists, NaN silently becoming null).
export function validatePaintOutput(value: unknown, size: Size): asserts value is PaintOutput {
  const budget = { ops: 0, points: 0, fills: 0, stamps: 0, area: 0 }
  if (Array.isArray(value)) ops(value, size, false, budget)
  else {
    fields(value, ['layers'])
    list(value.layers, 16, 1)
    const keys = new Set<string>()
    for (const item of value.layers) layer(item, keys, size, budget)
  }
  requireValid(budget.area <= 16 * size.width * size.height, 'limit')
  requireValid(utf8Length(JSON.stringify(value)) <= 1024 * 1024, 'limit')
}

export function readPaintReply(value: unknown, request: PaintRequest): PaintOutput {
  record(value)
  const failed = Object.hasOwn(value, 'error')
  fields(value, ['kind', 'version', 'instance', 'id', failed ? 'error' : 'output'])
  requireValid(value.kind === 'paint' && value.version === 1 && value.id === request.id && value.instance === request.instance)
  if (failed) {
    const reason = value.error
    requireValid(reason === 'syntax' || reason === 'runtime' || reason === 'limit' || reason === 'invalid')
    throw new PaintFailure(reason)
  }
  validatePaintOutput(value.output, request.input)
  return value.output
}
