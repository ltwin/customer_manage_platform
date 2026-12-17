import { BrushEngine } from '../engine/brush.ts'
import { sampleFrozenColor } from '../engine/brushEditing.ts'
import type { TileColoring } from '../engine/compositor.ts'
import { toCompositorScene } from '../engine/renderEdits.ts'
import type { ImageOperation } from '../state/apply.ts'
import { isBrushTool } from '../state/brush.ts'
import { SAMPLE_SIZES } from '../state/brushSample.ts'
import type { RunEditContext } from '../state/editContext.ts'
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
  const hit = await sampleFrozenColor(r.session, r.gpu, toCompositorScene, r.state, 1, r.job.revision,
    id, mask, { ...point(op), pressure: 1 }, scope, size, r.signal)
  if (!hit) throw new Error('取色范围没有可见像素')
  return hit.color
}

function strokePlanner(context: RunEditContext, r: Render, op: Input) {
  const tool = op.op === 'erase' ? 'eraser' : str(op.op)
  check(isBrushTool(tool))
  const settings = context.snapshot(context.token)
  const brush = { ...settings.brushes[tool], ...object(op.settings ?? {}) }
  const points = op.samples ?? op.points
  check(Array.isArray(points) && points.length > 0)
  const input = points.map((v, i) => {
    const sample = object(v)
    return { ...point(v), time: num(sample.time ?? i * 16), pressure: num(sample.pressure ?? 1) }
  })
  context.update(context.token, r.state, { tool, face: face(op.face), ids: [str(op.id)], brush,
    foreground: str(op.color ?? settings.foreground) })
  const plan = context.stroke(context.token, r.state, input)
  const radius = brush.size / 2 + 1
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const { x, y } of plan.points) {
    left = Math.min(left, Math.floor(x - radius))
    right = Math.max(right, Math.ceil(x + radius))
    top = Math.min(top, Math.floor(y - radius))
    bottom = Math.max(bottom, Math.ceil(y + radius))
  }
  const engine = new BrushEngine(r.device)
  return {
    footprint: { x: left, y: top, width: right - left, height: bottom - top },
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

export async function paint(r: Render, context: RunEditContext, input: Input): Promise<ImageOperation[]> {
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
    if (op !== 'fill' && op !== 'bucket') stroke = strokePlanner(context, r, input)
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
