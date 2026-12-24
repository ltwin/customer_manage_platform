import { type PaintBudget, schedulePaint, preparePasses, strokeBounds } from '../../creative-scene/sandbox/paintBudget.ts'
import type { PaintBrush, PaintOp, PaintOutput } from '../../creative-scene/sandbox/paintProtocol.ts'
import type { ImageLayer, ImageManifest } from '../api.ts'
import { BrushEngine, type BrushOptions } from '../engine/brush.ts'
import type { ImageCompositor, TileColoring } from '../engine/compositor.ts'
import { intersectRect, type IntRect, unionRect } from '../engine/geometry.ts'
import { defaultBrush, maxBrushWidth, type BrushPoint, type FineSegment } from '../state/brush.ts'
import { defaultFill, paintFace } from '../state/fill.ts'
import type { MaskSelectionTile, Selection, SelectSize } from '../state/selection.ts'
import { finishPaintTile } from '../workers/pixelResolution.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { padded, softenPixels, unpad } from './paintSoften.ts'
import { PaintFailure } from '../../creative-scene/sandbox/paintFailure.ts'
import { check } from './input.ts'
import type { paintFaces } from './paintProgress.ts'

export type PaintSurface = {
  used?: import('../state/borrow.ts').UsedBrushes
  session: Parameters<typeof paintFace>[0]['session']
  device: GPUDevice
  gpu: ImageCompositor
  pool: TileWorkerPool
  signal: AbortSignal
  ready: () => Promise<void>
  canvas: SelectSize
  selection: Selection | null
  brushes: PaintBrush[]
  contour?: boolean
  budget?: PaintBudget
  startFace?: ReturnType<typeof paintFaces>
}

export function outputs(result: PaintOutput) {
  if (!Array.isArray(result)) return result.layers.map((layer, i) => ({ ...layer, prefix: 'layers[' + i + '].' }))
  return [{ prefix: '', key: 'default', name: '代码绘画', blend: 'normal', opacity: 1, ops: result, mask: undefined }]
}

export function blankLayer(id: string): ImageLayer {
  return {
    id, kind: 'pixel', name: '代码绘画', parent_id: null, order: 0, visible: true,
    blend_mode: 'normal', opacity: 1, fill_opacity: 1, color_tag: 'none',
    locked_position: false, locked_all: false, offset_x: 0, offset_y: 0,
    pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
  }
}

// A frozen ceiling, never installed as the photographer's active selection.
export async function loadCoverage(r: Pick<PaintSurface, 'ready' | 'signal' | 'gpu' | 'canvas' | 'pool'>,
  manifest: ImageManifest | undefined) {
  check(manifest?.pixel_format === 'r8')
  const tiles: MaskSelectionTile[] = []
  for (const slot of manifest.tiles) {
    await r.ready()
    const tile = await r.gpu.readRawTile(slot.tile_id, r.signal)
    check(tile.format === 'r8')
    tiles.push({ x: manifest.bounds.x + slot.tx * manifest.tile_edge,
      y: manifest.bounds.y + slot.ty * manifest.tile_edge, width: tile.width, height: tile.height, pixels: tile.pixels })
  }
  return r.pool.select(null, r.canvas, { type: 'mask', background: 0, tiles, op: 'replace' }, r.signal)
}

function hex(rgb: number) {
  return '#' + rgb.toString(16).padStart(6, '0')
}

type Stroke = { blur?: number; options: BrushOptions; points: BrushPoint[] }
type Step = { bounds: IntRect; windows?: ReturnType<typeof preparePasses> } & (Stroke | { apply: (tile: TileColoring) => Promise<Uint8Array> })

function plan(r: PaintSurface, op: PaintOp, mask: boolean, lockAlpha: boolean): Step {
  if (!('points' in op)) {
    const fill = op.op === 'fill' ? { color: hex(op.color) } : {
      gradient: {
        kind: op.op, start: { x: op.from[0], y: op.from[1] }, end: { x: op.to[0], y: op.to[1] },
        reverse: false, dither: false, alphas: defaultFill.alphas,
        colors: op.colors.map((rgb, at) => ({ at, color: hex(rgb) })),
      },
    }
    return { bounds: { x: 0, y: 0, ...r.canvas },
      apply: (tile: TileColoring) => r.gpu.colorTile({ ...tile, ...fill, opacity: op.opacity }) }
  }
  const tip = r.brushes.find(b => b.id === op.brush)
  check(tip)
  const fine = 'width_px' in op
  const dynamics = fine ? op.dynamics : undefined
  const settings = {
    ...defaultBrush('brush'),
    ...(fine && { contour: r.contour, aspect: op.aspect, angle_deg: op.angle_deg, follow: op.follow }),
    size: fine ? op.width_px : 2 * op.radius, opacity: op.opacity * 100,
    flow: fine ? (op.flow ?? 1) * 100 : 100, spacing: tip.spacing, hardness: fine && op.hardness !== undefined ? 100*op.hardness : tip.hardness,
    pressureSize: dynamics?.pressure_size ?? false, pressureOpacity: fine ? dynamics?.pressure_opacity ?? false : true,
    // A v2 program may mix diameter and radius instructions. Radius always
    // means v1, including the original pressure-only opacity channel.
    preset: { id: 'round-' + tip.id, version: fine ? 2 : 1 }, dynamics,
  }
  const options: BrushOptions = { tool: op.op === 'erase' ? 'eraser' : 'brush', settings,
    color: op.op === 'stroke' ? hex(op.color) : '#ffffff', mask, lockAlpha: op.op !== 'soften' && lockAlpha }
  if (op.op !== 'soften') r.used?.record(options)
  const points = op.points.map(([x, y, pressure = 1]) => ({ x, y, pressure }))
  return {
    bounds: strokeBounds(points, maxBrushWidth(settings)),
    windows: fine ? preparePasses(points, settings) : undefined,
    options,
    blur: op.op === 'soften' ? op.blur_px : undefined,
    points,
  }
}

// Render directly into a single staged face. No per-op manifests, tickets,
// uploads, history or repeated application of a feathered selection.
export async function paintRaster(r: PaintSurface, layer: ImageLayer, mask: boolean, ops: PaintOp[], prefix: string, clipBase?: SelectSize) {
  const onBlock = r.startFace?.(mask)
  const lockAlpha = !mask && !!layer.locked_transparency
  // The paired image already carries the fractional selection. Only protect
  // pixels outside the selection on its generated mask. Ordinary R8 edits
  // are handled separately and continue to apply their own feather.
  const supportOnly = mask && r.contour && r.selection && !layer.mask?.manifest_root_id
  const erase = lockAlpha ? ops.findIndex(op => op.op === 'erase') : -1
  if (erase >= 0) throw new PaintFailure('erase_locked',prefix+'ops['+erase+']')
  r.signal.throwIfAborted()
  const steps: (Step & { path: string })[] = []
  let lastYield = performance.now()
  for (const [i,op] of ops.entries()) {
    if (op.opacity === 0) continue
    if (i % 32 === 0 && performance.now()-lastYield >= 12) {
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      await r.ready()
      lastYield = performance.now()
    }
    steps.push({ ...plan(r, op, mask, lockAlpha), path: prefix + (mask ? 'mask.' : '') + 'ops[' + i + ']' })
  }
  const footprint = steps.reduce<IntRect | null>((box, step) => unionRect(box, step.bounds), null)
  if (!footprint && !clipBase) return null
  let engine: BrushEngine | undefined
  const brush = () => engine ??= new BrushEngine(r.device)
  const filters = steps.filter(step => 'blur' in step && step.blur)
  const frame = {x:0,y:0,width:r.canvas.width,height:r.canvas.height}
  // Each blur consumes a finite neighbourhood. Work backwards to gather
  // the complete dependency halo, then replay the same ordered operations
  // there. Only the centre is committed. Never sample a partially painted tile.
  const paintTile = async (base: TileColoring,read: (region: IntRect)=>Promise<Uint8Array>) => {
    let region: IntRect | null = filters.length ? intersectRect(frame,base) : base
    if (!region) return base.pixels
    for (let i=filters.length-1; i>=0; i--) {
      const step=filters[i]
      const write = intersectRect(step.bounds,region)
      if (!write || !('blur' in step) || !step.blur) continue
      // Only pixels this stroke can change depend on its source neighbourhood.
      // Repeated taps must not grow the entire work tile by a radius per tap.
      region=unionRect(region,padded(write,step.blur,frame.width,frame.height))!
      r.budget?.reserveHalo(region,step.path)
    }
    const same = region.x===base.x && region.y===base.y && region.width===base.width && region.height===base.height
    const tile = same ? base : { ...base,...region,pixels:await read(region) }
    const coverage = new Uint8Array(tile.width*tile.height).fill(255)
    let pixels = tile.pixels
    const strokes: (Stroke & { passes?: FineSegment[][] })[] = []
    const flush = async () => {
      if (!strokes.length) return
      pixels = await brush().batch({ ...tile, coverage, pixels }, strokes, r.ready)
      strokes.length = 0
    }
    let counted = false
    for (const step of steps) {
      if (!intersectRect(step.bounds, tile)) continue
      // A shifted base grid can visit more blocks than the document-space
      // preflight. Enforce the same ceiling on the actual grid independently.
      const schedule = step.windows && schedulePaint(step.windows, tile)
      const passes = schedule?.passes
      if (passes && !passes.length) continue
      r.budget?.visit(schedule?.visits ?? 1, step.path)
      if (!counted) {
        r.budget?.reserve(base.pixels.byteLength, step.path)
        counted = true
      }
      if ('apply' in step) {
        // Fill and gradient read the preceding strokes' exact RGBA8 result.
        await flush()
        await r.ready()
        pixels = await step.apply({ ...tile, coverage, pixels })
      } else if (step.blur) {
        await flush()
        const stencil = await brush().batch({ ...tile, coverage, pixels:new Uint8Array(pixels.length) },
          [{ ...step,passes }],r.ready)
        await r.ready()
        pixels = softenPixels(pixels,stencil,tile.width,step.blur,lockAlpha)
      } else {
        const colors = step.options.settings.dynamics?.colors
        if (colors) r.budget?.reserveColor(step.path, r.contour ? colors.length : 0)
        strokes.push({ ...step, passes })
      }
    }
    await flush()
    r.signal.throwIfAborted()
    if (!same) pixels=unpad(pixels,region,base,base.pixels)
    const limit = supportOnly ? base.coverage.map(value => value ? 255 : 0) : base.coverage
    return finishPaintTile(base.pixels,pixels,base.mask,limit)
  }
  return paintFace({
    ...r, layers: [layer], layer, mask, settings: defaultFill, request: { color: '#000000', opacity: 1 },
    paintTile, onBlock,
    footprint: footprint ?? { x: 0, y: 0, width: 0, height: 0 }, clipBase, yieldForDrawing: r.ready,
  })
}
