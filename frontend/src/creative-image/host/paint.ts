import { MAX_PAINT_POINTS, type PaintBudget, schedulePaint, strokeBounds } from '../../creative-scene/sandbox/paintBudget.ts'
import { PaintFailure, validateDynamics, validateTipShape } from '../../creative-scene/sandbox/paintProtocol.ts'
import { intersectRect, unionRect } from '../engine/geometry.ts'
import { mixPixelCoverage } from '../workers/pixelResolution.ts'
import { BrushEngine } from '../engine/brush.ts'
import { sampleFrozenColor } from '../engine/brushEditing.ts'
import type { TileColoring } from '../engine/compositor.ts'
import { toCompositorScene } from '../engine/renderEdits.ts'
import type { ImageOperation } from '../state/apply.ts'
import { isBrushTool, maxBrushWidth, patchRunBrush, paintingEnvironment, type BrushSettings } from '../state/brush.ts'
import { SAMPLE_SIZES } from '../state/brushSample.ts'
import type { RunEditContext, StrokeSelections } from '../state/editContext.ts'
import { requireLayer } from '../state/editPlan.ts'
import { defaultFill, paintFace, type PaintRequest } from '../state/fill.ts'
import { placementOps } from '../state/placement.ts'
import type { Render } from './execute.ts'
import { check, face, num, object, point, str, type Input } from './input.ts'

export async function sample(r: Render, op: Input) {
  const id = op.id ? str(op.id) : undefined
  const size = SAMPLE_SIZES.find(n => n === (op.size ?? 1))
  check(size)
  const mask = face(op.face) === 'mask'
  const target = id && requireLayer(r.state.layers, id)
  check(!mask || (target && target.mask))
  // Group and adjustment faces read the visible composite. A mask always
  // reads its own grayscale plane, including on a non-pixel layer.
  const scope = target && (mask || target.kind === 'pixel') ? 'current' : 'all'
  const hit = await sampleFrozenColor(r.session, r.gpu, toCompositorScene, r.state, 1,
    id, mask, { ...point(op), pressure: 1 }, scope, size, r.signal)
  if (!hit) throw new Error('取色范围没有可见像素')
  return hit
}

type StrokeBatch = {
  first: number
  strokes: readonly Input[]
  budget: PaintBudget
  actual: PaintBudget
}

function fineSamples(op: Input, path: string) {
  const samples = op.samples !== undefined
  const raw = samples ? op.samples : op.points
  const field = path + (samples ? '.samples' : '.points')
  if ((op.points !== undefined) === samples || !Array.isArray(raw) || !raw.length || raw.length > 16384)
    throw new PaintFailure('invalid', field)
  let previous = -Infinity
  const allowed = samples ? ['x', 'y', 'pressure', 'time'] : ['x', 'y']
  const values = raw.map((v, i) => {
    const key = field + '[' + i + ']'
    try {
      const p = object(v)
      check(Object.keys(p).every(k => allowed.includes(k)))
      const { x, y } = point(p)
      check(Math.abs(x) <= 100000 && Math.abs(y) <= 100000)
      const pressure = p.pressure === undefined ? 1 : num(p.pressure)
      if (pressure < 0 || pressure > 1) throw new PaintFailure('pressure', key)
      const timed = p.time !== undefined
      const time = timed ? num(p.time) : Math.max(previous, i * 16)
      if (timed) {
        check(time >= previous)
        previous = time
      }
      return { x, y, pressure, time, timed }
    } catch (error) {
      if (error instanceof PaintFailure) throw error
      throw new PaintFailure('invalid', key)
    }
  })
  // Keep implicit timestamps between their explicit neighbours, including
  // a first negative time or a previous value far larger than i * 16.
  for (let i = values.length - 2; i >= 0; i--) {
    const v = values[i]
    if (!v.timed) v.time = Math.min(v.time, values[i + 1].time)
  }
  return values
}

function legacySamples(op: Input) {
  const points = op.samples ?? op.points
  check(Array.isArray(points) && points.length > 0)
  return points.map((v, i) => {
    const sample = object(v)
    return { ...point(v), time: num(sample.time ?? i * 16), pressure: num(sample.pressure ?? 1) }
  })
}

export function patchPageBrush(previous: BrushSettings, patch: Input, r: Render, tool: string, path: string) {
  const studio = paintingEnvironment(r.job.input.brush_features) === 'studio'
  const shape = validateTipShape(patch, path)
  if (Object.keys(shape).length) check(studio && (tool === 'brush' || tool === 'eraser'))
  check(Object.keys(patch).every(key => Object.hasOwn(previous, key) || Object.hasOwn(shape, key)))
  return patchRunBrush(previous, patch)
}

function planStroke(context: RunEditContext, r: Render, op: Input, budget?: PaintBudget, path = '', selections?: StrokeSelections) {
  const tool = op.op === 'erase' ? 'eraser' : str(op.op)
  check(isBrushTool(tool))
  const settings = context.snapshot(context.token)
  const patch = object(op.settings === undefined ? {} : op.settings)
  const brush = patchPageBrush(settings.brushes[tool], patch, r, tool, path + '.settings')
  if (budget) {
    check(tool === 'brush' || tool === 'eraser')
    if (patch.preset !== undefined) {
      const preset = object(patch.preset)
      check(Object.keys(preset).length === 2 && preset.version === 2 && typeof preset.id === 'string')
    }
    check(brush.preset)
    brush.preset = { id: brush.preset.id, version: 2 }
  } else check(!brush.preset || brush.preset.version === 1)
  const input = budget ? fineSamples(op, path) : legacySamples(op)
  const dynamics = op.dynamics
  if (dynamics !== undefined) {
    check(budget)
    validateDynamics(dynamics, brush.size, brush.opacity / 100, MAX_PAINT_POINTS - budget.points - input.length, path + '.dynamics')
    if (dynamics.pressure_size !== undefined || dynamics.pressure_opacity !== undefined)
      throw new PaintFailure('dynamics', path + '.dynamics')
  }
  context.update(context.token, r.state, { tool, face: face(op.face), ids: [str(op.id)], brush,
    foreground: str(op.color ?? settings.foreground) })
  const plan = context.stroke(context.token, r.state, input, dynamics, selections)
  r.used.record(plan.options)
  if (budget) {
    // Repeated points may disappear during smoothing, but count against the
    // original input limit. Charge actual expansion on the resulting curve.
    budget.points += Math.max(0, input.length - plan.points.length)
    return { ...plan, windows: budget.fine(plan.points, plan.options.settings, path) }
  }
  return { ...plan, windows: undefined }
}

function strokePlanner(context: RunEditContext, r: Render, op: Input) {
  const plan = planStroke(context, r, op)
  const engine = new BrushEngine(r.device)
  return {
    footprint: strokeBounds(plan.points, plan.options.settings.size),
    selection: plan.selection,
    colorTile: async (tile: TileColoring) => {
      // Replay the whole path for every crossed cell so spacing, pressure
      // and smoothing never restart at a 256/512 boundary.
      const stroke = engine.start(plan.options)
      try {
        stroke.addTile('cell', tile)
        stroke.draw(plan.points, true)
        return await stroke.read('cell')
      } finally { stroke.dispose() }
    },
  }
}

function batchPlanner(context: RunEditContext, r: Render, batch: StrokeBatch) {
  const { strokes, first, budget, actual } = batch
  let selection: ReturnType<RunEditContext['selection']> = null
  let limited = false
  const selections: StrokeSelections = new WeakMap()
  const steps = strokes.map((op, offset) => {
    const path = 'operations[' + (first + offset) + ']'
    try {
      // A validated group cannot switch target or selection. Still check
      // every stroke, but take a private coverage snapshot only once.
      const plan = planStroke(context, r, op, budget, path, selections)
      if (!offset) {
        selection = plan.selection
        limited = plan.limited
      } else check(plan.selection === selection && plan.limited === limited)
      const { options, points } = plan
      check(plan.windows)
      return { options, points, path, windows: plan.windows, bounds: strokeBounds(points, maxBrushWidth(options.settings)) }
    } catch (error) {
      if (error instanceof PaintFailure) throw error
      throw new PaintFailure('invalid', path)
    }
  })
  const footprint = steps.reduce((box, step) => unionRect(box, step.bounds)!, steps[0].bounds)
  let engine: BrushEngine | undefined
  return {
    footprint, selection,
    colorTile: async (tile: TileColoring) => {
      const active = steps.flatMap(step => {
        if (!intersectRect(step.bounds, tile)) return []
        const { passes, visits } = schedulePaint(step.windows, tile)
        if (!visits) return []
        actual.visit(visits, step.path)
        return [{ ...step, passes }]
      })
      if (!active.length) return tile.pixels
      // Offsets can shift the original grid relative to preflight. Count the
      // real visits independently, and only one staged buffer per work tile.
      actual.reserve(tile.pixels.byteLength, active[0].path)
      engine ??= new BrushEngine(r.device)
      // Normal tool selections apply to each stroke. A mandatory ceiling
      // instead limits the whole result against the original bytes, once.
      const source = limited ? { ...tile, coverage: undefined } : tile
      const pixels = await engine.batch(source, active, r.ready)
      // A colour painted then fully erased in this group must not create
      // a hidden RGB-only edit. Keep the base RGB, including imported data.
      if (!tile.mask && active.some(step => step.options.tool === 'eraser')) {
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i+3] || tile.pixels[i+3]) continue
          pixels[i] = tile.pixels[i]
          pixels[i+1] = tile.pixels[i+1]
          pixels[i+2] = tile.pixels[i+2]
        }
      }
      if (!limited || tile.coverage.every(c => c === 255)) return pixels
      const mixed = tile.pixels.slice()
      const stride = tile.mask ? 1 : 4
      for (let i = 0; i < tile.coverage.length; i++)
        mixPixelCoverage(mixed, pixels, i * stride, stride, tile.coverage[i])
      return mixed
    },
  }
}

export async function paint(r: Render, context: RunEditContext, input: Input, batch?: StrokeBatch): Promise<ImageOperation[]> {
  const { state, gpu, pool, session, signal } = r
  const id = str(input.id), target = face(input.face)
  const layer = requireLayer(state.layers, id)
  const { foreground, background } = context.snapshot(context.token)
  const op = input.op
  let request: PaintRequest
  const settings = { ...defaultFill, foreground, background,
    colors: [{ at: 0, color: foreground }, { at: 1, color: background }], ...object(input.settings ?? {}) }
  settings.opacity = num(input.opacity ?? settings.opacity)
  let stroke: ReturnType<typeof strokePlanner> | undefined
  if (op === 'gradient') {
    const line = object(input.line)
    request = { line: { start: point(line.start), end: point(line.end) } }
  } else if (op === 'copy_selection') request = { copy: true }
  else if (op === 'invert') request = { invert: true }
  else {
    if (batch) stroke = batchPlanner(context, r, batch)
    else if (op !== 'fill' && op !== 'bucket') stroke = strokePlanner(context, r, input)
    request = { color: str(input.color ?? settings.foreground), opacity: settings.opacity,
      seed: op === 'bucket' ? point(input.seed) : undefined }
  }
  const preview = op === 'gradient' || op === 'bucket' || op === 'fill' || op === 'invert' || op === 'copy_selection'
    ? context.plan(context.token, state, { op, id, face: target }) : stroke
  check(preview)
  const result = await paintFace({ session, gpu: stroke ? {
    colorTile: stroke.colorTile, readRawTile: gpu.readRawTile.bind(gpu),
    adoptImportedTile: gpu.adoptImportedTile.bind(gpu), renderDeferred: gpu.renderDeferred.bind(gpu),
  } : gpu, pool, layers: state.layers, layer, mask: target === 'mask', canvas: state.canvas,
    settings, request, signal, selection: preview.selection, footprint: stroke?.footprint, yieldForDrawing: r.ready })
  if (!result && batch) return []
  if (!result) throw new Error('操作没有改变可编辑范围内的像素')
  if (op !== 'copy_selection') return [result]
  check(result.op === 'set_layer_pixels')
  const bounds = result.pixel_bounds
  const [add] = placementOps(state, { id: str(input.output_id), first: false, title: '选区拷贝' },
    { ...bounds, x: layer.offset_x, y: layer.offset_y }, result.manifest_root_id)
  check(add.op === 'add_layers')
  add.layers[0].pixel_bounds = bounds
  return [add]
}
