import { PaintBudget } from '../../creative-scene/sandbox/paintBudget.ts'
import { PaintFailure } from '../../creative-scene/sandbox/paintFailure.ts'
import { decodeRunImage } from '../api.ts'
import { neutralFillForBlendMode } from '../engine/blendModes.ts'
import { draftCrop, solidFillTiles, draftMerge, draftTransform, readCompositeTiles, toCompositorScene } from '../engine/renderEdits.ts'
import { applyImageOps, assertImageCapacity, type ImageOperation } from '../state/apply.ts'
import { isBrushTool, paintingEnvironment } from '../state/brush.ts'
import { RunEditContext } from '../state/editContext.ts'
import { selectionCommandForShape, toolOperations } from '../state/editOperations.ts'
import { requireLayer } from '../state/editPlan.ts'
import { SharedSelection } from '../state/editRegion.ts'
import { importSourceFor, withImageTiles, type DecodedTileSlice } from '../state/imageDecode.ts'
import type { ImageToolID } from '../state/keymap.ts'
import { checkImageSize, layerTransform, placementOps, placementTransform, planTransform, sampledSource } from '../state/placement.ts'
import { maskTiles, type MaskSelectionTile, type SelectionCommand, type SelectOp } from '../state/selection.ts'
import { readPlacementOriginal } from '../ui/usePlacementMedia.ts'
import type { Render } from './execute.ts'
import { check, draftFromInput, face, mode, num, object, rect, selectionSummary, str, type Input } from './input.ts'
import { paint, patchPageBrush, sample } from './paint.ts'

function scope(r: Render) {
  return { account: r.account, document: r.job.document_id, run: r.job.id }
}

export async function transform(r: Render) {
  const { job, session, state, gpu } = r
  const id = str(job.input.layer_id)
  const layer = requireLayer(state.layers, id)
  const context = new RunEditContext(scope(r), { writable: true })
  const operations: ImageOperation[] = []
  try {
    context.plan(context.token, state, { op: 'transform', id })
    await draftTransform(operations, layer, draftFromInput(layerTransform(layer), job.input), session, gpu,
      session.manifests, { checkpoint: r.ready })
    const next = requireLayer(applyImageOps(state, operations).layers, id)
    const mask = (await session.publish(operations)).find(op => op.op === 'set_mask_pixels')
    return {
      manifest_root_id: next.manifest_root_id, pixel_bounds: next.pixel_bounds, transform_source: next.transform_source,
      x: next.offset_x, y: next.offset_y,
      ...(mask && { mask: { manifest_root_id: mask.manifest_root_id } }),
    }
  } finally { context.close() }
}

async function maskCommand(r: Render, root: string | undefined, x: number, y: number,
  background: number, op: SelectOp): Promise<SelectionCommand> {
  const tiles: MaskSelectionTile[] = []
  if (root) {
    const manifest = r.session.manifests.get(root)
    check(manifest?.pixel_format === 'r8')
    for (const slot of manifest.tiles) {
      await r.ready()
      const tile = await r.gpu.readRawTile(slot.tile_id, r.signal)
      check(tile.format === 'r8')
      tiles.push({ pixels: tile.pixels, width: tile.width, height: tile.height,
        x: x + manifest.bounds.x + slot.tx * manifest.tile_edge,
        y: y + manifest.bounds.y + slot.ty * manifest.tile_edge })
    }
  }
  return { type: 'mask', tiles, background, op }
}

async function sharedSelection(r: Render, fine: boolean) {
  if (!r.job.input.selection) return
  const p = object(r.job.input.selection)
  const { document_node_id, layer_id, usage } = p
  check(usage === 'limited' || usage === 'reference')
  if (fine && usage === 'reference') return // Only an explicit select(shared) activates a reference.
  const cmd = await maskCommand(r, str(p.manifest_root_id), 0, 0, 0, 'replace')
  const coverage = await r.pool.select(null, r.state.canvas, cmd, r.signal)
  return new SharedSelection({
    ...scope(r), revision: r.job.revision, canvasID: r.canvas, sessionID: r.job.id,
    layerID: str(layer_id), face: face(p.face), nodeID: document_node_id ? str(document_node_id) : '',
  }, r.state, coverage, usage)
}

function isTool(v: unknown): v is ImageToolID {
  return typeof v === 'string' && Object.hasOwn(toolOperations, v)
}

function update(ctx: RunEditContext, r: Render, op: Input, source: 'current' | 'replay' = 'current') {
  const old = ctx.snapshot(ctx.token)
  const tool = op.tool ?? old.tool
  check(isTool(tool))
  const view = op.viewport ? object(op.viewport) : undefined
  const ids = op.ids
  check(ids === undefined || Array.isArray(ids))
  check(!op.brush || isBrushTool(tool))
  ctx.update(ctx.token, r.state, {
    ids: ids?.map(str), tool, face: op.face === undefined ? undefined : face(op.face),
    viewport: view ? { panX: num(view.panX), panY: num(view.panY), zoom: num(view.zoom) } : undefined,
    foreground: str(op.foreground ?? old.foreground), background: str(op.background ?? old.background),
    brush: op.brush && isBrushTool(tool) ? patchPageBrush(old.brushes[tool], object(op.brush), r, tool, 'brush') : undefined,
  }, source)
}

async function select(ctx: RunEditContext, r: Render, op: Input) {
  let cmd: SelectionCommand | null
  if (op.op === 'load_mask') {
    const id = str(op.id)
    ctx.plan(ctx.token, r.state, { op: 'load_mask', id })
    const l = requireLayer(r.state.layers, id)
    check(l.mask)
    cmd = await maskCommand(r, l.mask.manifest_root_id, l.offset_x, l.offset_y,
      l.mask.default_fill === 'white' ? 255 : 0, mode(op.mode))
  } else if (op.shape === 'shared') {
    const shared = object(r.job.input.reference_selection ?? r.job.input.selection)
    check(str(op.input_id) === shared.input_id)
    cmd = await maskCommand(r, str(shared.manifest_root_id), 0, 0, 0, mode(op.mode))
  } else if (op.shape === 'undo' || op.shape === 'redo') {
    ctx.stepSelection(ctx.token, r.state, op.shape === 'redo')
    return
  } else if (op.shape === 'none') cmd = null
  else if (op.shape === 'all' || op.shape === 'invert') cmd = { type: op.shape }
  else cmd = selectionCommandForShape({ ...op, mode: mode(op.mode) })
  await ctx.select(ctx.token, r.state, cmd, r.pool, r.signal)
}

async function mask(ctx: RunEditContext, r: Render, op: Input): Promise<ImageOperation[]> {
  const { state, session, gpu } = r
  const id = str(op.id)
  const l = requireLayer(state.layers, id)
  if (op.op === 'mask') {
    const selection = ctx.selection(ctx.token)
    check(selection?.max && op.from_selection && !l.mask)
    const plan = ctx.plan(ctx.token, state, { op: 'mask', id, mask: {
      enabled: true, density: 1, feather: 0, default_fill: op.invert ? 'white' : 'black',
    } })
    check(plan.kind === 'layers')
    const set = plan.ops[0]
    check(set?.op === 'set_layer_mask' && set.mask)
    const tiles = maskTiles(selection, !!op.invert)
    if (tiles.length) set.mask.manifest_root_id = await session.stageMask({
      x: -l.offset_x, y: -l.offset_y, width: selection.width, height: selection.height,
    }, tiles)
    return plan.ops
  }
  ctx.plan(ctx.token, state, { op: 'apply_mask', id })
  const result: ImageOperation[] = []
  if (l.manifest_root_id && l.mask?.density && (l.mask.manifest_root_id || l.mask.default_fill === 'black')) {
    const bounds = l.pixel_bounds
    const scene = toCompositorScene({ ...state, layers: [{ ...l, visible: true, parent_id: null,
      clipped: false, blend_mode: 'normal', opacity: 1, fill_opacity: 1 }] }, session.manifests, 1, null)
    const tiles = await readCompositeTiles(gpu, scene, {
      ...bounds, x: l.offset_x + bounds.x, y: l.offset_y + bounds.y,
    }, r.ready)
    const root = tiles.length ? await session.stagePixels(bounds, tiles) : ''
    result.push({ op: 'set_layer_pixels', id, manifest_root_id: root,
      pixel_bounds: root ? bounds : { x: 0, y: 0, width: 0, height: 0 } })
  }
  result.push({ op: 'set_layer_mask', id, mask: null })
  return result
}

async function place(ctx: RunEditContext, r: Render, op: Input) {
  ctx.plan(ctx.token, r.state, { op: 'place' })
  const source = str(op.content_revision_id)
  const bounds = { x: 0, y: 0, width: num(op.width), height: num(op.height) }
  checkImageSize(bounds)
  const draft = draftFromInput(placementTransform(bounds, r.state.canvas), op)
  const plan = planTransform(bounds, draft)
  checkImageSize(plan.output)
  const blob = await readPlacementOriginal(source, r.signal)
  const tiles = await withImageTiles(blob, r.device, undefined, async (size, batches) => {
    check(size.width === bounds.width && size.height === bounds.height)
    const data: DecodedTileSlice[] = []
    for await (const batch of batches) {
      await r.ready()
      data.push(...batch.tiles)
    }
    return data
  })
  const original = await r.session.stagePixels(bounds, tiles, 512, await importSourceFor(blob, r.device, source))
  return placementOps(r.state, { id: str(op.output_id), first: false, title: str(op.title || '置入图片') }, plan.output,
    original, plan.identity ? undefined : sampledSource(original, bounds, draft, 0, 0))
}

async function candidates(ctx: RunEditContext, r: Render, op: Input): Promise<ImageOperation[]> {
  const { state, gpu, session } = r
  switch (op.op) {
    case 'set_context':
      update(ctx, r, op)
      return []
    case 'load_mask': case 'select':
      await select(ctx, r, op)
      return []
    case 'mask': case 'apply_mask':
      return mask(ctx, r, op)
    case 'add_layers': {
      check(Array.isArray(op.layers))
      const neutral = op.neutral ?? []
      check(Array.isArray(neutral))
      const { layers } = decodeRunImage({ ...state, layers: op.layers })
      for (const layer of layers) {
        check(!layer.manifest_root_id && !layer.mask?.manifest_root_id && !layer.transform_source)
        ctx.plan(ctx.token, state, { op: 'add_layers', anchor: null, layer })
        if (!neutral.includes(layer.id)) continue
        const fill = neutralFillForBlendMode(layer.blend_mode)
        check(layer.kind === 'pixel' && fill)
        const { width, height } = state.canvas
        layer.pixel_bounds = { x: 0, y: 0, width, height }
        layer.manifest_root_id = await session.stagePixels(layer.pixel_bounds, solidFillTiles(width, height, fill.rgba))
      }
      return [{ op: 'add_layers', layers }]
    }
    case 'merge': {
      check(op.ids === undefined || Array.isArray(op.ids))
      const plan = ctx.plan(ctx.token, state, { op: 'merge', ids: op.ids ? op.ids.map(str) : null })
      check(plan.kind === 'merge')
      return [await draftMerge(state, plan.merge, str(op.output_id), session, gpu, 1, r.ready)]
    }
    case 'place': return place(ctx, r, op)
    case 'crop': {
      ctx.plan(ctx.token, state, { op: 'crop', discardPixels: !!op.discard_pixels })
      const area = rect(op.rect)
      checkImageSize(area)
      const result: ImageOperation[] = [{ op: 'resize_canvas', canvas: { ...state.canvas, width: area.width,
        height: area.height }, shift_x: -area.x, shift_y: -area.y }]
      if (op.discard_pixels) await draftCrop(result, state, area, session, gpu, 1, r.ready)
      return result
    }
    default: return paint(r, ctx, op)
  }
}

// Consume only the server's ordered, inclusive intervals. Validate all
// boundaries before staging the first result, including intervening reads.
function strokeGroups(ops: Input[], raw: unknown, fine: boolean) {
  const groups = new Map<number, number>()
  if (raw !== undefined) {
    check(fine && Array.isArray(raw) && raw.length > 0)
    let previous = -1
    for (const value of raw) {
      const group = object(value)
      const first = num(group.first), last = num(group.last)
      check(Object.keys(group).length === 2 && Number.isInteger(first) && Number.isInteger(last) &&
        first > previous && first < last && last < ops.length)
      const head = ops[first]
      for (let i = first; i <= last; i++) {
        const op = ops[i]
        check((op.op === 'brush' || op.op === 'erase') && str(op.id) === head.id && face(op.face) === face(head.face))
      }
      groups.set(first, last)
      previous = last
    }
  }
  if (fine) {
    const written = new Set<string>()
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]
      if (op.op !== 'brush' && op.op !== 'erase') continue
      const key = str(op.id) + ':' + face(op.face)
      check(!written.has(key))
      written.add(key)
      i = groups.get(i) ?? i
    }
  }
  return groups
}

// A cancelled group still has to occupy its result slot. Keep the old
// manifest and leave the in-memory layer (including its source) unchanged.
function unchangedStroke(r: Render, op: Input): ImageOperation {
  const id = str(op.id)
  const layer = requireLayer(r.state.layers, id)
  if (face(op.face) === 'mask') {
    check(layer.mask)
    return { op: 'set_mask_pixels', id, manifest_root_id: layer.mask.manifest_root_id ?? '' }
  }
  return { op: 'set_layer_pixels', id, manifest_root_id: layer.manifest_root_id ?? '', pixel_bounds: layer.pixel_bounds }
}

export async function edit(r: Render) {
  const { input } = r.job
  const fine = paintingEnvironment(input.brush_features) !== 'legacy'
  const history = input.history ?? []
  check(Array.isArray(history) && Array.isArray(input.operations) && input.operations.length > 0 && input.operations.length <= 64)
  const ops = input.operations.map(object)
  const samplesOnly = input.samples_only === true
  if (samplesOnly) check(input.sample_count === ops.length && ops.every(op => op.op === 'sample'))
  const groups = strokeGroups(ops, input.stroke_groups, fine)
  const budgets = fine ? { budget: new PaintBudget(r.state.canvas), actual: new PaintBudget(r.state.canvas) } : undefined
  const shared = await sharedSelection(r, fine)
  const ctx = new RunEditContext(scope(r), { shared, writable: true })
  try {
    const operations: ImageOperation[] = []
    for (const raw of history) {
      const op = object(raw)
      check(op.op === 'select' || op.op === 'set_context' || op.op === 'load_mask')
      if (op.op === 'set_context') update(ctx, r, op, 'replay')
      else await select(ctx, r, op)
    }
    const colors: (string | null)[] = []
    for (let i = 0; i < ops.length; i++) {
      await r.ready()
      const op = ops[i]
      if (op.op === 'sample') {
        const color = await sample(r, op)
        if (!color && !samplesOnly) throw new PaintFailure('sample_empty', 'operations[' + i + ']')
        colors.push(color ?? null)
        continue
      }
      let next: ImageOperation[]
      if (budgets && (op.op === 'brush' || op.op === 'erase')) {
        const last = groups.get(i) ?? i
        next = await paint(r, ctx, op, { first: i, strokes: ops.slice(i, last + 1), ...budgets })
        i = last
        if (!next.length) operations.push(unchangedStroke(r, op))
      } else next = await candidates(ctx, r, op)
      if (next.length) {
        r.state = applyImageOps(r.state, next)
        assertImageCapacity(r.state)
        operations.push(...next)
      }
    }
    budgets?.budget.finish()
    const selection = ctx.selection(ctx.token)
    // Older servers accept only the last color. Use the count frozen with
    // the job, so a newer tab can still finish an older lease.
    if (input.sample_count !== undefined) check(input.sample_count === colors.length)
    return {
      operations: await r.session.publish(operations), sample: colors.at(-1) ?? undefined,
      ...((colors.length > 1 || colors[0] === null) && input.sample_count !== undefined && { sample_colors: colors }),
      selection: selection ? selectionSummary(selection) : undefined,
    }
  } finally {
    ctx.close()
    shared?.remove()
  }
}
