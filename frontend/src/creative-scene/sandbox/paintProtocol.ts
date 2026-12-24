import { defaultBrush, MAX_BRUSH_DIAMETER, type BrushDynamics, type BrushSettings, type BrushPoint } from '../../creative-image/state/brush.ts'
import { MAX_PAINT_POINTS, PaintBudget } from './paintBudget.ts'
import { isPaintDiagnostic, overBudget, PaintFailure, type PaintDiagnostic, type PaintError } from './paintFailure.ts'
export { PaintFailure, type PaintError } from './paintFailure.ts'
import { blendModeMeta, type PixelBlendMode } from '../../creative-image/engine/blendModes.ts'
import { isRecord, MAX_CODE_BYTES, utf8Length } from './protocol.ts'

export type PaintVersion = 1 | 2
export type PaintBrush = { id: 'soft' | 'hard'; version: PaintVersion; hardness: 0 | 100; spacing: 25 }
type Layout = {
  coordinate_space: 'pixel' | 'normalized'
  reference_rect: { x: number; y: number; width: number; height: number }
  anchors: { name: string; x: number; y: number }[]
}
export type PaintInput = {
  layout?: Layout
  brush_features?: ['fine-v1', 'studio-v1'] | ['fine-v1', 'studio-v1', 'contour-v1']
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
  | { op: 'stroke'; brush: PaintBrush['id']; color: number; radius: number; points: [...XY, number][] }
  | (({ op: 'stroke'; color: number } | { op: 'erase' } | { op: 'soften'; blur_px: number }) &
    { brush: PaintBrush['id']; hardness?: number; width_px: number; flow?: number; aspect?: number; angle_deg?: number; follow?: boolean
      dynamics?: BrushDynamics; points: (XY | [...XY, number])[] })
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
export type PaintRequest = { kind: 'paint'; version: PaintVersion; instance: string; id: string; input: PaintInput }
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

export function validatePaintInput(value: unknown, version: PaintVersion = 1): asserts value is PaintInput {
  requireValid(version === 1 || version === 2)
  const keys = ['code', 'width', 'height', 'seed', 'rng_version', 'params_schema', 'params', 'brushes']
  if (isRecord(value) && Object.hasOwn(value, 'layout')) keys.push('layout')
  if (version === 2 && isRecord(value) && Object.hasOwn(value, 'brush_features')) {
    const features = value.brush_features
    list(features, 3, 2)
    requireValid(features.length === 2 || features[2] === 'contour-v1')
    requireValid(features[0] === 'fine-v1' && features[1] === 'studio-v1')
    keys.push('brush_features')
  }
  fields(value, keys)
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
    requireValid(brush.version === version && brush.spacing === 25 && brush.hardness === (brush.id === 'hard' ? 100 : 0))
    tips.add(brush.id)
  }
  requireValid(tips.size === 2)
}

export function validatePaintRequest(value: unknown): asserts value is PaintRequest {
  fields(value, ['kind', 'version', 'instance', 'id', 'input'])
  requireValid(value.kind === 'paint' && (value.version === 1 || value.version === 2))
  for (const nonce of [value.instance, value.id]) requireValid(typeof nonce === 'string' && /^[a-f0-9]{32}$/.test(nonce))
  validatePaintInput(value.input, value.version)
}

function color(value: unknown, mask: boolean, field: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffffff ||
      (mask && (value & 255) * 0x010101 !== value)) throw new PaintFailure('color', field)
}

// Only the interpreter version and isolated input go to the worker, never
// the port identity, document metadata or the page's capability list.
export function validatePaintWork(value: unknown): asserts value is Pick<PaintRequest, 'input' | 'version'> {
  fields(value, ['version', 'input'])
  requireValid(value.version === 1 || value.version === 2)
  validatePaintInput(value.input, value.version)
}
type Size = Pick<PaintInput, 'width' | 'height' | 'layout' | 'brush_features'>

function relativeTo(size: Size) {
  return size.layout?.coordinate_space === 'normalized' ? size.layout.reference_rect : undefined
}

function coords(v: unknown, size: Size, pressure: boolean, field: string): asserts v is XY | [...XY, number] {
  const length = pressure ? 3 : 2
  list(v, length, length)
  if (size.brush_features && ((typeof v[0] === 'number' && !Number.isFinite(v[0])) ||
    (typeof v[1] === 'number' && !Number.isFinite(v[1])))) throw new PaintFailure('nonfinite', field)
  try {
    const relative = relativeTo(size)
    number(v[0], 0, relative ? 1 : size.width)
    number(v[1], 0, relative ? 1 : size.height)
  } catch { throw new PaintFailure('coordinates', field) }
  if (pressure) {
    try { number(v[2]) } catch { throw new PaintFailure('pressure', field) }
  }
}

function legacyStroke(v: Record<string, unknown>, size: Size, mask: boolean, budget: PaintBudget, path: string) {
  fields(v, ['op', 'opacity', 'brush', 'radius', 'color', 'points'])
  const { brush, radius, points } = v
  if (brush !== 'soft' && brush !== 'hard') throw new PaintFailure('brush', path + '.brush')
  color(v.color, mask, path + '.color')
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius < 0.5 || radius > MAX_BRUSH_DIAMETER / 2)
    throw new PaintFailure('radius', path + '.radius')
  if (Array.isArray(points) && points.length + budget.points > MAX_PAINT_POINTS) throw overBudget('points', path, points.length + budget.points, MAX_PAINT_POINTS)
  list(points, MAX_PAINT_POINTS - budget.points, 1)
  budget.points += points.length
  const samples: BrushPoint[] = []
  const rect = relativeTo(size)
  let distance = 0, previous: readonly number[] | undefined
  for (const [i, p] of points.entries()) {
    coords(p, size, true, path + '.points[' + i + ']')
    if (previous) distance += Math.hypot((previous[0] - p[0]) * (rect?.width ?? 1), (previous[1] - p[1]) * (rect?.height ?? 1))
    if (budget.version === 2) samples.push(documentPoint(p, rect))
    previous = p
  }
  // I3 round v1 uses 25% diameter spacing, with pressure affecting opacity only.
  const stamps = 1 + Math.ceil(distance / Math.max(1, 2 * radius * 0.25))
  budget.legacy(stamps, radius, samples, path)
}

function documentPoint([x,y,pressure = 1]: XY | [...XY, number], rect: ReturnType<typeof relativeTo>): BrushPoint {
  return rect ? { x: rect.x + x * rect.width, y: rect.y + y * rect.height, pressure } : { x, y, pressure }
}

export function validateDynamics(value: unknown, width: number, opacity: number, remaining: number, path: string, studioMask?: boolean, contour = false):
    asserts value is BrushDynamics {
  try { record(value) } catch { throw new PaintFailure('dynamics', path) }
  const allowed = ['pressure_size', 'pressure_opacity', 'min_width_px', 'start_px', 'end_px', 'width', 'opacity']
  if (studioMask !== undefined) allowed.push('colors')
  if (contour) allowed.push('hardness','angle_deg','aspect','interpolation')
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new PaintFailure('dynamics', path)
  for (const [key, arg] of Object.entries(value)) {
    const field = path + '.' + key
    try {
      if (key === 'interpolation') {
        requireValid(arg === 'linear' || arg === 'smooth')
      } else if (key === 'pressure_size' || key === 'pressure_opacity') {
        requireValid(typeof arg === 'boolean')
      } else if (key === 'width' || key === 'opacity' || key === 'colors' || key === 'hardness' || key === 'angle_deg' || key === 'aspect') {
        if (Array.isArray(arg) && arg.length > remaining) throw overBudget('points', field, MAX_PAINT_POINTS - remaining + arg.length, MAX_PAINT_POINTS)
        list(arg, remaining, 1)
        remaining -= arg.length
        let previous = -1
        for (const [index, knot] of arg.entries()) {
          if (key === 'colors') {
            const at = field + '[' + index + ']'
            try {
              list(knot, 2, 2)
              number(knot[0])
              requireValid(knot[0] > previous)
              previous = knot[0]
            } catch { throw new PaintFailure('dynamics', at) }
            color(knot[1], !!studioMask, at)
            continue
          }
          list(knot, 2, 2)
          number(knot[0])
          requireValid(knot[0] > previous)
          previous = knot[0]
          if (key === 'angle_deg') number(knot[1],-360,360)
          else if (key === 'aspect') number(knot[1],Number.MIN_VALUE,1)
          else number(knot[1], 0, key === 'width' ? MAX_BRUSH_DIAMETER : key === 'opacity' ? opacity : 1)
        }
      } else {
        number(arg, 0, key === 'min_width_px' ? width : Infinity)
      }
    } catch (err) {
      if (err instanceof PaintFailure && err.field) throw err
      throw new PaintFailure('dynamics', field)
    }
  }
}

export function validateTipShape(v: Record<string,unknown>, path: string) {
  const shape: Pick<BrushSettings, 'aspect' | 'angle_deg' | 'follow'> = {}
  for (const key of ['aspect', 'angle_deg', 'follow'] as const) {
    if (!Object.hasOwn(v, key)) continue
    const arg = v[key]
    try {
      if (key === 'follow') {
        requireValid(typeof arg === 'boolean')
        shape.follow = arg
      } else {
        if (key === 'aspect') number(arg, Number.MIN_VALUE, 1)
        else number(arg, -Infinity, Infinity)
        shape[key] = arg
      }
    } catch { throw new PaintFailure('shape', path + '.' + key) }
  }
  return shape
}

function fineStroke(v: Record<string, unknown>, size: Size, mask: boolean, budget: PaintBudget, path: string) {
  const contour = size.brush_features?.[2] === 'contour-v1'
  const extra = ['dynamics', 'flow'].filter(k => Object.hasOwn(v, k))
  const shape = size.brush_features ? validateTipShape(v, path) : undefined
  if (shape) extra.push(...Object.keys(shape))
  const { width_px, brush, points } = v
  if (contour && Object.hasOwn(v,'hardness')) {
    extra.push('hardness')
    try { number(v.hardness) } catch { throw new PaintFailure('dynamics', path + '.hardness') }
  }
  if (v.op === 'stroke') extra.push('color')
  else if (mask || !contour) throw new PaintFailure('operation',path)
  else if (v.op === 'soften') {
    extra.push('blur_px')
    if (typeof v.blur_px !== 'number' || !Number.isInteger(v.blur_px) || v.blur_px < 1 || v.blur_px > 16)
      throw new PaintFailure('soften',path+'.blur_px')
  }
  if (Object.hasOwn(v, 'radius')) throw new PaintFailure('width_px', path + '.width_px')
  if (!Object.hasOwn(v, 'points')) throw new PaintFailure(size.brush_features ? 'operation' : 'invalid', path + '.points')
  try { fields(v, ['op', 'opacity', 'brush', 'width_px', 'points', ...extra]) }
  catch { throw new PaintFailure(size.brush_features ? 'operation' : 'invalid', path) }
  if (brush !== 'hard' && brush !== 'soft') throw new PaintFailure('brush', path + '.brush')
  if (v.op === 'stroke') color(v.color, mask, path + '.color')
  try { number(width_px, Number.MIN_VALUE, MAX_BRUSH_DIAMETER) }
  catch { throw new PaintFailure('width_px', path + '.width_px') }
  if (Object.hasOwn(v, 'flow')) {
    try { number(v.flow) } catch { throw new PaintFailure('flow', path + '.flow') }
  }
  const remaining = MAX_PAINT_POINTS - budget.points
  if (Array.isArray(points) && points.length > remaining) throw overBudget('points', path, points.length + budget.points, MAX_PAINT_POINTS)
  try { list(points, remaining, 1) } catch { throw new PaintFailure(size.brush_features ? 'operation' : 'invalid', path + '.points') }
  const rect = relativeTo(size)
  const samples: BrushPoint[] = []
  for (const [i, p] of points.entries()) {
    const field = path + '.points[' + i + ']'
    if (!Array.isArray(p) || (p.length !== 2 && p.length !== 3)) throw new PaintFailure('coordinates', field)
    coords(p, size, p.length === 3, field)
    samples.push(documentPoint(p, rect))
  }
  let dynamics: BrushDynamics | undefined
  if (Object.hasOwn(v, 'dynamics')) {
    number(v.opacity)
    validateDynamics(v.dynamics, width_px, v.opacity, remaining - points.length, path + '.dynamics', shape && v.op === 'stroke' ? mask : undefined, contour)
    dynamics = v.dynamics
  }
  budget.fine(samples, { ...defaultBrush('brush'), ...shape, contour, size: width_px, dynamics,
    pressureSize: dynamics?.pressure_size ?? false }, path)
}

function ops(values: unknown, size: Size, mask: boolean, budget: PaintBudget, prefix = '') {
  if (Array.isArray(values) && values.length + budget.ops > 4096)
    throw overBudget('operations', prefix + 'ops[' + (4096 - budget.ops) + ']', values.length + budget.ops, 4096)
  list(values, 4096 - budget.ops, mask ? 0 : 1)
  budget.beginFace(mask)
  budget.ops += values.length
  for (const [i, v] of values.entries()) {
    const path = prefix + 'ops[' + i + ']'
    try { validateOp(v, size, mask, budget, path) }
    catch (err) {
      if (!size.brush_features || !(err instanceof PaintFailure) || err.field) throw err
      throw new PaintFailure(err.reason === 'invalid' || err.reason === 'limit' ? 'operation' : err.reason, path, err.usage)
    }
  }
}

function validateOp(v: unknown, size: Size, mask: boolean, budget: PaintBudget, path: string) {
  record(v)
  opacity(v.opacity, path)
  if (size.brush_features?.[2] && (v.op === 'erase' || v.op === 'soften')) {
    fineStroke(v, size, mask, budget, path)
    return
  }
  if (v.op === 'stroke') {
    if (budget.version === 2 && Object.hasOwn(v, 'width_px')) fineStroke(v, size, mask, budget, path)
    else if (budget.version === 2 && (Object.hasOwn(v, 'dynamics') || Object.hasOwn(v, 'flow')))
      throw new PaintFailure('width_px', path + '.width_px')
    else legacyStroke(v, size, mask, budget, path)
    return
  }
  budget.fill(path)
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

function opacity(value: unknown, path: string) {
  try { number(value) } catch { throw new PaintFailure('opacity', path + '.opacity') }
}

function layer(v: unknown, keys: Set<string>, size: Size, budget: PaintBudget, path: string) {
  record(v)
  const masked = Object.hasOwn(v, 'mask')
  fields(v, ['key', 'name', 'blend', 'opacity', 'ops', ...(masked ? ['mask'] : [])])
  try {
    identifier(v.key)
    requireValid(!keys.has(v.key))
  } catch (err) {
    if (size.brush_features) throw new PaintFailure('layer_key', path)
    throw err
  }
  keys.add(v.key)
  if (typeof v.name !== 'string' || v.name.length > 400 || !v.name.trim() || [...v.name].length > 200 || v.name.includes('\0'))
    throw size.brush_features ? new PaintFailure('layer_name', path) : new PaintFailure('invalid')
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
function validateStructure(value: unknown, size: Size, version: PaintVersion): asserts value is PaintOutput {
  requireValid(version === 1 || version === 2)
  if (size.brush_features !== undefined) {
    requireValid(version === 2 && Array.isArray(size.brush_features) && (size.brush_features.length === 2 || (size.brush_features.length === 3 && size.brush_features[2] === 'contour-v1')) &&
      size.brush_features[0] === 'fine-v1' && size.brush_features[1] === 'studio-v1')
  }
  const budget = new PaintBudget(size, version, !!size.brush_features)
  if (size.brush_features && Array.isArray(value) && !value.length) throw new PaintFailure('output')
  if (Array.isArray(value)) ops(value, size, false, budget)
  else {
    if (size.brush_features && (!isRecord(value) || !Array.isArray(value.layers) || !value.layers.length || Object.keys(value).length !== 1))
      throw new PaintFailure('output')
    fields(value, ['layers'])
    if (Array.isArray(value.layers) && value.layers.length > 16) throw overBudget('layers', 'layers[16]', value.layers.length, 16)
    list(value.layers, 16, 1)
    const keys = new Set<string>()
    for (const [i, item] of value.layers.entries()) {
      const path = 'layers[' + i + ']'
      try { layer(item, keys, size, budget, path) }
      catch (err) {
        if (!size.brush_features || !(err instanceof PaintFailure) || err.field) throw err
        throw new PaintFailure('output', path)
      }
    }
  }
  budget.finish()
}

const MAX_OUTPUT_BYTES = 1024 * 1024

// Only revisit oversized, structurally valid output. Charge the enclosing
// arrays once, including each layer's UTF-8 metadata and optional mask.
function byteOverflow(output: PaintOutput, limit: number) {
  let bytes = Array.isArray(output) ? 2 : '{"layers":[]}'.length
  const charge = (value: unknown, index: number, path: string) => {
    bytes += utf8Length(JSON.stringify(value)) + Number(index > 0)
    if (bytes > limit) throw overBudget('bytes', path, bytes, limit)
  }
  const face = (items: PaintOp[], prefix: string) => {
    for (const [i, op] of items.entries()) charge(op, i, prefix + 'ops[' + i + ']')
  }
  if (Array.isArray(output)) face(output, '')
  else for (const [i, l] of output.layers.entries()) {
    const path = 'layers[' + i + ']'
    charge({ ...l, ops: [], ...(l.mask && { mask: { ...l.mask, ops: [] } }) }, i, path)
    face(l.ops, path + '.')
    if (l.mask) face(l.mask.ops, path + '.mask.')
  }
}

export function validatePaintOutput(value: unknown, size: Size, version: PaintVersion = 1): asserts value is PaintOutput {
  validateStructure(value, size, version)
  const limit = size.brush_features ? 4 * MAX_OUTPUT_BYTES : MAX_OUTPUT_BYTES
  const bytes = utf8Length(JSON.stringify(value))
  if (bytes > limit) {
    if (version === 2) byteOverflow(value, limit)
    throw overBudget('bytes', undefined, bytes, limit)
  }
}

export function readPaintReply(value: unknown, request: PaintRequest): PaintOutput {
  record(value)
  requireValid(request.version === 1 || request.version === 2)
  requireValid(value.kind === 'paint' && value.version === request.version && value.id === request.id && value.instance === request.instance)
  if (Object.hasOwn(value, 'error')) {
    const { kind: _k, version: _v, id: _id, instance: _i, ...failure } = value
    requireValid(isPaintDiagnostic(failure, request.version, !!request.input.brush_features))
    throw new PaintFailure(failure.error, failure.field, failure.usage)
  }
  fields(value, ['kind', 'version', 'instance', 'id', 'output'])
  validatePaintOutput(value.output, request.input, request.version)
  const rect = relativeTo(request.input)
  if (!rect) return value.output
  // Convert only once at the trusted host. Construct new arrays because
  // structured cloning preserves references shared by different faces.
  const xy = (x: number, y: number): XY => [rect.x + x * rect.width, rect.y + y * rect.height]
  const pixel = (op: PaintOp): PaintOp => {
    if (op.op === 'fill') return op
    if (op.op === 'stroke' || op.op === 'erase' || op.op === 'soften') {
      if ('radius' in op) return { ...op, points: op.points.map(([x,y,p]) => [...xy(x,y),p]) }
      return { ...op, points: op.points.map(([x,y,p]) => p === undefined ? xy(x,y) : [...xy(x,y),p]) }
    }
    return { ...op, from: xy(...op.from), to: xy(...op.to) }
  }
  if (Array.isArray(value.output)) return value.output.map(pixel)
  return { layers: value.output.layers.map(l => ({ ...l, ops: l.ops.map(pixel),
    ...(l.mask && { mask: { ...l.mask, ops: l.mask.ops.map(pixel) } }),
  })) }
}
