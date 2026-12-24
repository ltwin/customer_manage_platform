import { intersectRect, type IntRect } from '../../creative-image/engine/geometry.ts'
import { FINE_SEGMENTS_PER_PASS, fineSegmentBudget, fineSegments, trackCount, maxBrushWidth, type FineSegment, type BrushPoint, type BrushSettings } from '../../creative-image/state/brush.ts'
import { EDGE, type SelectSize } from '../../creative-image/state/selection.ts'
import { overBudget } from './paintFailure.ts'

export const MAX_PAINT_POINTS = 65536
const MAX_SEGMENTS = 131072
const MAX_LENGTH = 262144
// Studio can spend extra path length on fine detail. Bound the extra work
// by the dispatched rectangles, not just the length of the centreline.
const MAX_WORK = 2 ** 31
const MAX_TILES = 16384
const MAX_BYTES = 512 * 1024 * 1024

// Keep preflight and raster admission on exactly the same AA-expanded rectangle.
export function strokeBounds(points: readonly Pick<BrushPoint, 'x' | 'y'>[], width: number): IntRect {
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

// Preflight and immutable host jobs share the exact same windows. Retain
// the global arc and join data even when a tile skips an entire window.
export function preparePasses(points: readonly BrushPoint[], settings: BrushSettings) {
  const knots: BrushPoint[] = []
  for (const p of points) {
    const prev = knots.at(-1)
    if (prev && prev.x === p.x && prev.y === p.y) knots[knots.length - 1] = p
    else knots.push(p)
  }
  const parts = fineSegments(knots, settings)
  const passes: { segments: FineSegment[]; bounds: IntRect }[] = []
  for (let i = 0; i < parts.length; i += FINE_SEGMENTS_PER_PASS) {
    const segments = parts.slice(i, i + FINE_SEGMENTS_PER_PASS)
    const diameter = segments.reduce((n, { a, b }) => Math.max(n, a.base, b.base), 0)
    passes.push({ segments, bounds: strokeBounds(segments.flatMap(({ a,b }) => [a,b]), diameter) })
  }
  return passes
}

export function passesAt(passes: ReturnType<typeof preparePasses>, tile: IntRect) {
  return passes.filter(pass => intersectRect(tile, pass.bounds)).map(pass => pass.segments)
}

const area = (r: SelectSize | null) => r ? r.width * r.height : 0

// One instance per request, across output keys, masks, legacy strokes and GPU
// batches. All distances here are in document pixels, never display pixels.
export class PaintBudget {
  private readonly canvas: IntRect
  readonly version: 1 | 2
  private work = 0
  private readonly studio: boolean
  private hasFine = false
  private hasColor = false
  private segments = 0
  private length = 0
  private coverage = 0
  private tiles = 0
  private bytes = 0
  private readonly staged = new Set<number>()
  private channels = 0
  private scratch = 0
  ops = 0
  fills = 0
  points = 0

  constructor(size: SelectSize, version: 1 | 2 = 2, studio = false) {
    this.studio = version === 2 && studio
    this.canvas = { x: 0, y: 0, width: size.width, height: size.height }
    this.version = version
    // One 512px work tile is resident at a time, even for a long batch.
    this.bytes = EDGE * EDGE * 24 + 32 * 1024
  }

  // Only one tile is live at a time, including batches across masks.
  reserveColor(path: string) {
    if (this.hasColor) return
    this.reserve(EDGE * EDGE * 16, path)
    this.hasColor = true
  }

  beginFace(mask: boolean) {
    this.staged.clear()
    this.channels = mask ? 1 : 4
  }

  // One live tile and its halo. Distant strokes do not compete for a
  // shared blur radius. Only charge increases in the scratch high-water mark.
  reserveHalo(region: SelectSize, path: string) {
    const bytes = area(region)*64
    if (bytes <= this.scratch) return
    this.reserve(bytes-this.scratch,path)
    this.scratch = bytes
  }

  reserve(bytes: number, path: string) {
    this.bytes += bytes
    if (!Number.isSafeInteger(this.bytes) || this.bytes > MAX_BYTES) throw overBudget('memory', path, this.bytes, MAX_BYTES)
  }

  visit(count: number, path: string) {
    this.tiles += count
    if (this.tiles > MAX_TILES) throw overBudget('tiles', path, this.tiles, MAX_TILES)
  }

  private charge(bounds: IntRect, coverage: number, path: string, tests = 1) {
    this.coverage += coverage
    if (this.version === 1) return // Frozen v1 reports area after all other checks.
    const base = 16 * area(this.canvas)
    const limit = this.studio ? 2 * base : base
    if (!(this.coverage <= limit)) throw overBudget('area', path, this.coverage, limit)
    const clipped = intersectRect(this.canvas, bounds)
    if (!clipped) return
    if (this.studio) {
      // Estimate pixel/segment tests, rounding up to a workgroup on each
      // edge. Only additional capacity depends on this estimate. Outputs
      // that fit the original envelope retain their admission and pixels.
      this.work += (clipped.width + 14) * (clipped.height + 14) * tests
      if (this.work > MAX_WORK && (this.coverage > base || this.length > MAX_LENGTH || this.segments > MAX_SEGMENTS))
        throw overBudget('work', path, this.work, MAX_WORK)
    }
    const endX = clipped.x + clipped.width, endY = clipped.y + clipped.height
    const cols = Math.ceil(this.canvas.width / EDGE)
    for (let y = Math.floor(clipped.y / EDGE) * EDGE; y < endY; y += EDGE) {
      for (let x = Math.floor(clipped.x / EDGE) * EDGE; x < endX; x += EDGE) {
        this.visit(1, path)
        const key = (y / EDGE) * cols + x / EDGE
        if (!this.channels || this.staged.has(key)) continue
        this.staged.add(key)
        const pixels = Math.min(EDGE, this.canvas.width - x) * Math.min(EDGE, this.canvas.height - y)
        this.reserve(pixels * this.channels, path)
      }
    }
  }

  fill(path: string) {
    if (++this.fills > 8) throw overBudget('fills', path, this.fills, 8)
    this.charge(this.canvas, area(this.canvas), path)
  }

  legacy(stamps: number, radius: number, points: readonly BrushPoint[], path: string) {
    this.segments += stamps
    // A single legacy stroke still expands in one synchronous command.
    if (this.studio && stamps > MAX_SEGMENTS) throw overBudget('stamps', path, stamps, MAX_SEGMENTS)
    const limit = this.studio ? 4 * MAX_SEGMENTS : MAX_SEGMENTS
    if (this.segments > limit) throw overBudget(this.hasFine ? 'segments' : 'stamps', path, this.segments, limit)
    const bounds = this.version === 1 ? this.canvas : strokeBounds(points, radius * 2)
    // The legacy shader rejects dabs in groups of 16 via stamps.bounds.
    this.charge(bounds, stamps * Math.min(area(this.canvas), Math.PI * radius ** 2), path, Math.ceil(stamps / 16) + 16)
  }

  fine(points: readonly BrushPoint[], settings: BrushSettings, path: string) {
    this.hasFine = true
    const dynamics = settings.dynamics
    if (dynamics?.colors) this.reserveColor(path)
    this.points += points.length + trackCount(dynamics)
    if (this.points > MAX_PAINT_POINTS) throw overBudget('points', path, this.points, MAX_PAINT_POINTS)
    this.segments += fineSegmentBudget(points.length, dynamics)
    const limit = this.studio ? 4 * MAX_SEGMENTS : MAX_SEGMENTS
    if (this.segments > limit) throw overBudget('segments', path, this.segments, limit)
    let distance = 0
    for (let i = 1; i < points.length; i++) {
      const p = points[i]!, prev = points[i - 1]!
      distance += Math.hypot(p.x - prev.x, p.y - prev.y)
    }
    this.length += distance
    const maxLength = this.studio ? 4 * MAX_LENGTH : MAX_LENGTH
    if (!(this.length <= maxLength)) throw overBudget('length', path, this.length, maxLength)
    const width = maxBrushWidth(settings)
    const radius = width / 2 + 1
    // Sweep a disc along the path. Charge a turn or retrace by distance,
    // without counting a full tip at every input sample.
    const passes = preparePasses(points, settings)
    let coverage = 2 * radius * distance + Math.min(area(this.canvas), Math.PI * radius ** 2)
    for (const pass of passes) {
      this.charge(pass.bounds, coverage, path, pass.segments.length)
      coverage = 0
    }
    return passes
  }

  finish() {
    if (this.version === 1 && this.coverage > 16 * area(this.canvas)) throw overBudget('area', undefined, this.coverage, 16 * area(this.canvas))
  }
}
