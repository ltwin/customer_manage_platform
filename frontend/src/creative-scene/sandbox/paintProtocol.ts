import { MAX_BRUSH_DIAMETER } from '../../creative-image/state/brush.ts'
import { isPaintDiagnostic, PaintFailure, type PaintDiagnostic, type PaintError } from './paintFailure.ts'
export { PaintFailure, type PaintError } from './paintFailure.ts'
import { blendModeMeta, type PixelBlendMode } from '../../creative-image/engine/blendModes.ts'
import { isRecord, MAX_CODE_BYTES, utf8Length } from './protocol.ts'

export type PaintBrush = { id: 'soft' | 'hard'; version: 1; hardness: 0 | 100; spacing: 25 }
type Layout = {
  coordinate_space: 'pixel' | 'normalized'
  reference_rect: { x: number; y: number; width: number; height: number }
  anchors: { name: string; x: number; y: number }[]
}
export type PaintInput = {
  layout?: Layout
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
export type PaintReply = Omit<PaintRequest, 'input'> & ({ output: PaintOutput } | PaintDiagnostic)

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

function validateLayout(v: unknown, width: number, height: number) {
  fields(v, ['coordinate_space', 'reference_rect', 'anchors'])
  const { coordinate_space, reference_rect: rect, anchors } = v
  requireValid(coordinate_space === 'pixel' || coordinate_space === 'normalized')
  fields(rect, ['x', 'y', 'width', 'height'])
  number(rect.x, 0, width)
  number(rect.y, 0, height)
  number(rect.width, 1, width - rect.x)
  number(rect.height, 1, height - rect.y)
  requireValid(Object.values(rect).every(Number.isInteger))
  if (coordinate_space === 'pixel') requireValid(rect.width === width && rect.height === height)
  list(anchors, 32)
  const names = new Set<string>()
  for (const a of anchors) {
    fields(a, ['name', 'x', 'y'])
    identifier(a.name)
    requireValid(!names.has(a.name))
    names.add(a.name)
    number(a.x, 0, coordinate_space === 'pixel' ? width : 1)
    number(a.y, 0, coordinate_space === 'pixel' ? height : 1)
  }
}

export function validatePaintInput(value: unknown): asserts value is PaintInput {
  fields(value, ['code', 'width', 'height', 'seed', 'rng_version', 'params_schema', 'params', 'brushes', ...(isRecord(value) && Object.hasOwn(value, 'layout') ? ['layout'] : [])])
  const { code, width, height, seed, brushes } = value
  requireValid(typeof code === 'string' && code.length > 0 && !!code.trim())
  requireValid(utf8Length(code) <= MAX_CODE_BYTES, 'limit')
  number(width, 1, 20000)
  number(height, 1, 20000)
  number(seed, 0, 0xffffffff)
  requireValid(Number.isInteger(width) && Number.isInteger(height) && width * height <= 10240 ** 2)
  requireValid(Number.isInteger(seed) && value.rng_version === 1)
  if (Object.hasOwn(value, 'layout')) validateLayout(value.layout, width, height)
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

function color(value: unknown, mask: boolean, field: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffffff ||
      (mask && (value & 255) * 0x010101 !== value)) throw new PaintFailure('color', field)
}

type Budget = { ops: number; points: number; fills: number; stamps: number; area: number }
type Size = Pick<PaintInput, 'width' | 'height' | 'layout'>

function relativeTo(size: Size) {
  return size.layout?.coordinate_space === 'normalized' ? size.layout.reference_rect : undefined
}

function coords(v: unknown, size: Size, pressure: boolean, field: string): asserts v is XY | [...XY, number] {
  const length = pressure ? 3 : 2
  list(v, length, length)
  try {
    const relative = relativeTo(size)
    number(v[0], 0, relative ? 1 : size.width)
    number(v[1], 0, relative ? 1 : size.height)
  } catch { throw new PaintFailure('coordinates', field) }
  if (pressure) {
    try { number(v[2]) } catch { throw new PaintFailure('pressure', field) }
  }
}

function stroke(v: Record<string, unknown>, size: Size, mask: boolean, budget: Budget, path: string) {
  fields(v, ['op', 'opacity', 'brush', 'radius', 'color', 'points'])
  const { brush, radius, points } = v
  if (brush !== 'soft' && brush !== 'hard') throw new PaintFailure('brush', path + '.brush')
  color(v.color, mask, path + '.color')
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius < 0.5 || radius > MAX_BRUSH_DIAMETER / 2)
    throw new PaintFailure('radius', path + '.radius')
  if (Array.isArray(points) && points.length + budget.points > 65536) throw new PaintFailure('points', path)
  list(points, 65536 - budget.points, 1)
  budget.points += points.length
  const rect = relativeTo(size)
  let distance = 0, previous: readonly number[] | undefined
  for (const [i, p] of points.entries()) {
    coords(p, size, true, path + '.points[' + i + ']')
    if (previous) distance += Math.hypot((previous[0] - p[0]) * (rect?.width ?? 1), (previous[1] - p[1]) * (rect?.height ?? 1))
    previous = p
  }
  // I3 round v1 uses 25% diameter spacing, with pressure affecting opacity only.
  const stamps = 1 + Math.ceil(distance / Math.max(1, 2 * radius * 0.25))
  budget.stamps += stamps
  // A large tip can cover at most the canvas per stamp, even on a small image.
  budget.area += stamps * Math.min(size.width * size.height, Math.PI * radius ** 2)
  if (budget.stamps > 131072) throw new PaintFailure('stamps', path)
}

function ops(values: unknown, size: Size, mask: boolean, budget: Budget, prefix = '') {
  if (Array.isArray(values) && values.length + budget.ops > 4096)
    throw new PaintFailure('operations', prefix + 'ops[' + (4096 - budget.ops) + ']')
  list(values, 4096 - budget.ops, mask ? 0 : 1)
  budget.ops += values.length
  for (const [i, v] of values.entries()) {
    const path = prefix + 'ops[' + i + ']'
    record(v)
    opacity(v.opacity, path)
    if (v.op === 'stroke') {
      stroke(v, size, mask, budget, path)
      continue
    }
    if (++budget.fills > 8) throw new PaintFailure('fills', path)
    budget.area += size.width * size.height
    if (v.op === 'fill') {
      fields(v, ['op', 'opacity', 'color'])
      color(v.color, mask, path + '.color')
    } else {
      requireValid(v.op === 'linear' || v.op === 'radial')
      fields(v, ['op', 'opacity', 'from', 'to', 'colors'])
      coords(v.from, size, false, path + '.from')
      coords(v.to, size, false, path + '.to')
      if (v.from[0] === v.to[0] && v.from[1] === v.to[1]) throw new PaintFailure('gradient', path)
      list(v.colors, 2, 2)
      color(v.colors[0], mask, path + '.colors[0]')
      color(v.colors[1], mask, path + '.colors[1]')
    }
  }
}

function opacity(value: unknown, path: string) {
  try { number(value) } catch { throw new PaintFailure('opacity', path + '.opacity') }
}

function layer(v: unknown, keys: Set<string>, size: Size, budget: Budget, path: string) {
  record(v)
  const masked = Object.hasOwn(v, 'mask')
  fields(v, ['key', 'name', 'blend', 'opacity', 'ops', ...(masked ? ['mask'] : [])])
  identifier(v.key)
  requireValid(!keys.has(v.key))
  keys.add(v.key)
  requireValid(typeof v.name === 'string' && v.name.length <= 400 && v.name.trim() && [...v.name].length <= 200 && !v.name.includes('\0'))
  if (typeof v.blend !== 'string' || !blendModeMeta(v.blend)) throw new PaintFailure('blend', path + '.blend')
  opacity(v.opacity, path)
  ops(v.ops, size, false, budget, path + '.')
  if (masked) {
    fields(v.mask, ['default', 'ops'])
    requireValid(v.mask.default === 0 || v.mask.default === 255)
    ops(v.mask.ops, size, true, budget, path + '.mask.')
  }
}

// Validate bounded depth and cardinality before encoding. No stringification
// of arbitrary Worker data (cycles, giant lists, NaN silently becoming null).
export function validatePaintOutput(value: unknown, size: Size): asserts value is PaintOutput {
  const budget = { ops: 0, points: 0, fills: 0, stamps: 0, area: 0 }
  if (Array.isArray(value)) ops(value, size, false, budget)
  else {
    fields(value, ['layers'])
    if (Array.isArray(value.layers) && value.layers.length > 16) throw new PaintFailure('layers', 'layers[16]')
    list(value.layers, 16, 1)
    const keys = new Set<string>()
    for (const [i, item] of value.layers.entries()) layer(item, keys, size, budget, 'layers[' + i + ']')
  }
  requireValid(budget.area <= 16 * size.width * size.height, 'area')
  requireValid(utf8Length(JSON.stringify(value)) <= 1024 * 1024, 'bytes')
}

export function readPaintReply(value: unknown, request: PaintRequest): PaintOutput {
  record(value)
  requireValid(value.kind === 'paint' && value.version === 1 && value.id === request.id && value.instance === request.instance)
  if (Object.hasOwn(value, 'error')) {
    const { kind: _k, version: _v, id: _id, instance: _i, ...failure } = value
    requireValid(isPaintDiagnostic(failure))
    throw new PaintFailure(failure.error, failure.field)
  }
  fields(value, ['kind', 'version', 'instance', 'id', 'output'])
  validatePaintOutput(value.output, request.input)
  const rect = relativeTo(request.input)
  if (!rect) return value.output
  // Convert only once at the trusted host. Construct new arrays because
  // structured cloning preserves references shared by different faces.
  const xy = (x: number, y: number): XY => [rect.x + x * rect.width, rect.y + y * rect.height]
  const pixel = (op: PaintOp): PaintOp => {
    if (op.op === 'fill') return op
    if (op.op === 'stroke') return { ...op, points: op.points.map(([x,y,p]) => [...xy(x,y),p]) }
    return { ...op, from: xy(...op.from), to: xy(...op.to) }
  }
  if (Array.isArray(value.output)) return value.output.map(pixel)
  return { layers: value.output.layers.map(l => ({ ...l, ops: l.ops.map(pixel),
    ...(l.mask && { mask: { ...l.mask, ops: l.mask.ops.map(pixel) } }),
  })) }
}
