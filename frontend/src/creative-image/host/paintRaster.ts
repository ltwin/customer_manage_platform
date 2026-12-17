import type { PaintBrush, PaintOp, PaintOutput } from '../../creative-scene/sandbox/paintProtocol.ts'
import type { ImageLayer, ImageManifest } from '../api.ts'
import { BrushEngine } from '../engine/brush.ts'
import type { ImageCompositor, TileColoring } from '../engine/compositor.ts'
import { intersectRect, type IntRect, unionRect } from '../engine/geometry.ts'
import { defaultBrush } from '../state/brush.ts'
import { defaultFill, paintFace } from '../state/fill.ts'
import type { MaskSelectionTile, Selection, SelectSize } from '../state/selection.ts'
import { mixPixelCoverage } from '../workers/pixelResolution.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { check } from './input.ts'

export type PaintSurface = {
  session: Parameters<typeof paintFace>[0]['session']
  device: GPUDevice
  gpu: ImageCompositor
  pool: TileWorkerPool
  signal: AbortSignal
  ready: () => Promise<void>
  canvas: SelectSize
  selection: Selection | null
  brushes: PaintBrush[]
}

export function outputs(result: PaintOutput) {
  if (!Array.isArray(result)) return result.layers
  return [{ key: 'default', name: '代码绘画', blend: 'normal', opacity: 1, ops: result, mask: undefined }]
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

function plan(r: PaintSurface, op: PaintOp) {
  if (op.op !== 'stroke') {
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
  const settings = { ...defaultBrush('brush'), size: 2 * op.radius, opacity: op.opacity * 100,
    pressureOpacity: true, spacing: tip.spacing, hardness: tip.hardness,
    preset: { id: 'round-' + tip.id, version: tip.version } }
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  const points = op.points.map(([x, y, pressure]) => {
    left = Math.min(left, Math.floor(x - op.radius - 1))
    top = Math.min(top, Math.floor(y - op.radius - 1))
    right = Math.max(right, Math.ceil(x + op.radius + 1))
    bottom = Math.max(bottom, Math.ceil(y + op.radius + 1))
    return { x, y, pressure }
  })
  return {
    bounds: { x: left, y: top, width: right - left, height: bottom - top },
    apply: async (tile: TileColoring, engine: () => BrushEngine) => {
      const stroke = engine().start({ tool: 'brush', settings, color: hex(op.color), mask: tile.mask, lockAlpha: tile.lockAlpha })
      try {
        // Each cell replays the same path, preserving phase across tile edges.
        stroke.addTile('cell', tile)
        stroke.draw(points, true)
        return await stroke.read('cell')
      } finally { stroke.dispose() }
    },
  }
}

// Render directly into a single staged face. No per-op manifests, tickets,
// uploads, history or repeated application of a feathered selection.
export async function paintRaster(r: PaintSurface, layer: ImageLayer, mask: boolean, ops: PaintOp[], clipBase?: SelectSize) {
  const steps = ops.filter(op => op.opacity > 0).map(op => plan(r, op))
  const footprint = steps.reduce<IntRect | null>((box, step) => unionRect(box, step.bounds), null)
  if (!footprint && !clipBase) return null
  let engine: BrushEngine | undefined
  const brush = () => engine ??= new BrushEngine(r.device)
  const colorTile = async (tile: TileColoring) => {
    const coverage = new Uint8Array(tile.coverage.length).fill(255)
    let pixels = tile.pixels
    for (const step of steps) {
      if (!intersectRect(step.bounds, tile)) continue
      await r.ready()
      pixels = await step.apply({ ...tile, coverage, pixels }, brush)
    }
    if (pixels === tile.pixels || tile.coverage.every(value => value === 255)) return pixels
    const mixed = tile.pixels.slice()
    const stride = tile.mask ? 1 : 4
    for (let i = 0; i < tile.coverage.length; i++) {
      mixPixelCoverage(mixed, pixels, i * stride, stride, tile.coverage[i])
    }
    return mixed
  }
  const { gpu } = r
  return paintFace({
    ...r, layers: [layer], layer, mask, settings: defaultFill, request: { color: '#000000', opacity: 1 },
    gpu: { colorTile, readRawTile: gpu.readRawTile.bind(gpu), adoptImportedTile: gpu.adoptImportedTile.bind(gpu),
      renderDeferred: gpu.renderDeferred.bind(gpu) },
    footprint: footprint ?? { x: 0, y: 0, width: 0, height: 0 }, clipBase, yieldForDrawing: r.ready,
  })
}
