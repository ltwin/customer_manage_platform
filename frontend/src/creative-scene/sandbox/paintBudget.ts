import { intersectRect, unionRect, type IntRect } from '../../creative-image/engine/geometry.ts'
import { finePasses, fineSegmentBudget, maxBrushWidth, type BrushPoint, type BrushSettings } from '../../creative-image/state/brush.ts'
import { EDGE, type SelectSize } from '../../creative-image/state/selection.ts'
import { PaintFailure } from './paintFailure.ts'

export const MAX_PAINT_POINTS = 65536
const MAX_SEGMENTS = 131072
const MAX_LENGTH = 262144
const MAX_TILES = 16384
const MAX_BYTES = 512 * 1024 * 1024

// Keep preflight and raster admission on exactly the same AA-expanded rectangle.
export function strokeBounds(points: readonly BrushPoint[], width: number): IntRect {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  const radius = width / 2
  for (const p of points) {
    x = Math.min(x, Math.floor(p.x - radius - 1))
    y = Math.min(y, Math.floor(p.y - radius - 1))
    right = Math.max(right, Math.ceil(p.x + radius + 1))
    bottom = Math.max(bottom, Math.ceil(p.y + radius + 1))
  }
  return { x, y, width: right - x, height: bottom - y }
}

const area = (r: SelectSize | null) => r ? r.width * r.height : 0

// One instance per request, across output keys, masks, legacy strokes and GPU
// batches. All distances here are in document pixels, never display pixels.
export class PaintBudget {
  private readonly canvas: IntRect
  readonly version: 1 | 2
  private hasFine = false
  private segments = 0
  private length = 0
  private coverage = 0
  private tiles = 0
  private bytes = 0
  private bounds: IntRect | null = null
  private channels = 0
  ops = 0
  fills = 0
  points = 0

  constructor(size: SelectSize, version: 1 | 2 = 2) {
    this.canvas = { x: 0, y: 0, width: size.width, height: size.height }
    this.version = version
    // One 512px work tile is resident at a time, even for a long batch.
    this.bytes = EDGE * EDGE * 24 + 32 * 1024
  }

  beginFace(mask: boolean) {
    this.bounds = null
    this.channels = mask ? 1 : 4
  }

  reserve(bytes: number, path: string) {
    this.bytes += bytes
    if (!Number.isSafeInteger(this.bytes) || this.bytes > MAX_BYTES) throw new PaintFailure('memory', path)
  }

  visit(count: number, path: string) {
    this.tiles += count
    if (this.tiles > MAX_TILES) throw new PaintFailure('tiles', path)
  }

  private charge(bounds: IntRect, coverage: number, path: string, passes = 1) {
    this.coverage += coverage
    if (this.version === 1) return // Frozen v1 reports area after all other checks.
    if (!(this.coverage <= 16 * area(this.canvas))) throw new PaintFailure('area', path)
    const clipped = intersectRect(this.canvas, bounds)
    if (!clipped) return
    const count = (start: number, span: number) => Math.ceil((start + span) / EDGE) - Math.floor(start / EDGE)
    this.visit(count(clipped.x, clipped.width) * count(clipped.y, clipped.height) * passes, path)
    // The program stages one rectangle per face. Direct edits instead charge
    // their staged tiles through reserve(), since they own their base grids.
    if (this.channels) {
      const next = unionRect(this.bounds, clipped)
      this.reserve((area(next) - area(this.bounds)) * this.channels, path)
      this.bounds = next
    }
  }

  fill(path: string) {
    if (++this.fills > 8) throw new PaintFailure('fills', path)
    this.charge(this.canvas, area(this.canvas), path)
  }

  legacy(stamps: number, radius: number, points: readonly BrushPoint[], path: string) {
    this.segments += stamps
    if (this.segments > MAX_SEGMENTS) throw new PaintFailure(this.hasFine ? 'segments' : 'stamps', path)
    const bounds = this.version === 1 ? this.canvas : strokeBounds(points, radius * 2)
    this.charge(bounds, stamps * Math.min(area(this.canvas), Math.PI * radius ** 2), path)
  }

  fine(points: readonly BrushPoint[], settings: Pick<BrushSettings, 'size' | 'dynamics'>, path: string) {
    this.hasFine = true
    const dynamics = settings.dynamics
    this.points += points.length + (dynamics?.width?.length ?? 0) + (dynamics?.opacity?.length ?? 0)
    if (this.points > MAX_PAINT_POINTS) throw new PaintFailure('points', path)
    this.segments += fineSegmentBudget(points.length, dynamics)
    if (this.segments > MAX_SEGMENTS) throw new PaintFailure('segments', path)
    let distance = 0
    for (let i = 1; i < points.length; i++) {
      const p = points[i]!, prev = points[i - 1]!
      distance += Math.hypot(p.x - prev.x, p.y - prev.y)
    }
    this.length += distance
    if (!(this.length <= MAX_LENGTH)) throw new PaintFailure('length', path)
    const width = maxBrushWidth(settings)
    const radius = width / 2 + 1
    // Sweep a disc along the path. Charge a turn or retrace by distance,
    // without counting a full tip at every input sample.
    this.charge(strokeBounds(points, width),
      2 * radius * distance + Math.min(area(this.canvas), Math.PI * radius ** 2), path, finePasses(points.length, dynamics))
  }

  finish() {
    if (this.coverage > 16 * area(this.canvas)) throw new PaintFailure('area')
  }
}
