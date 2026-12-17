import type { components } from '../../api/schema'
import type { ResolutionCell } from '../workers/pixelResolution.ts'
import { coverageAt, type MaskSelectionTile, type SelectPoint, type SelectSize, type Selection } from './selection.ts'
import { coverageBytes, WHOLE_FACE } from './strokeCoverage.ts'

export type PixelReviewPlan = NonNullable<components['schemas']['CreativeImageResolution']['pixel']>
type Point = SelectPoint
export type Stroke = { diameter: number; keep: boolean; points: Point[] }
export type ReviewTile = MaskSelectionTile & { conflicts: Uint8Array }
const keyOf = (c: ResolutionCell) => c.tx + ',' + c.ty

// Stored evidence uses document coordinates, not local layer or mask coordinates.
// Index runs by scanline without expanding a full document-sized R8 plane.
export function indexProtection(plan: PixelReviewPlan, size: SelectSize, delegate = false) {
  // Delegation requires an explicit grant even where the head still equals
  // the base. Discover those same pixels before seeding the editable mask.
  if (delegate) return () => 'all' as const
  const lines = new Map<number, number[]>()
  if (plan.protections.includes(WHOLE_FACE)) return () => 'all' as const
  for (const encoded of plan.protections) {
    const view = new DataView(coverageBytes(encoded).buffer)
    if (!view.byteLength || view.byteLength % 6) throw new Error('笔迹保护记录不完整')
    for (let i = 0; i < view.byteLength; i += 6) {
      const start = view.getUint32(i, true), length = view.getUint16(i + 4, true)
      const y = Math.floor(start / size.width), x = start % size.width
      if (!length || y >= size.height || x + length > size.width) throw new Error('笔迹保护范围无效')
      const row = lines.get(y) ?? []
      row.push(x, x + length)
      lines.set(y, row)
    }
  }
  return (cell: ResolutionCell) => {
    if (!lines.size) return
    const left = cell.x + plan.offset_x, top = cell.y + plan.offset_y
    let mask: Uint8Array | undefined
    for (let y = 0; y < cell.height; y++) {
      const row = lines.get(top + y)
      if (!row) continue
      for (let i = 0; i < row.length; i += 2) {
        const start = Math.max(0, row[i]! - left), end = Math.min(cell.width, row[i + 1]! - left)
        if (end <= start) continue
        mask ??= new Uint8Array(cell.width * cell.height)
        mask.fill(255, y * cell.width + start, y * cell.width + end)
      }
    }
    return mask
  }
}

export function visibleConflict(cell: ResolutionCell, conflicts: Uint8Array, plan: PixelReviewPlan, size: SelectSize) {
  const x = cell.x + plan.offset_x, y = cell.y + plan.offset_y
  if (x < 0 || y < 0 || x + cell.width > size.width || y + cell.height > size.height) {
    for (let i = 0; i < conflicts.length; i++) {
      const px = x + i % cell.width, py = y + Math.floor(i / cell.width)
      if (px < 0 || px >= size.width || py < 0 || py >= size.height) conflicts[i] = 0
    }
  }
  if (!conflicts.some(Boolean)) return
  return { x, y, width: cell.width, height: cell.height, conflicts, pixels: new Uint8Array(conflicts.length) }
}

// Paint a continuous capsule. Repeated samples in a stroke must not multiply
// the feather. Erasing is the dual operation, bounded by the same conflict mask.
function draw(tile: ReviewTile, a: Point, b: Point, stroke: Stroke) {
  const radius = stroke.diameter / 2
  const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius - tile.x))
  const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - radius - tile.y))
  const x1 = Math.min(tile.width, Math.ceil(Math.max(a.x, b.x) + radius - tile.x))
  const y1 = Math.min(tile.height, Math.ceil(Math.max(a.y, b.y) + radius - tile.y))
  if (x0 >= x1 || y0 >= y1) return false
  const dx = b.x - a.x, dy = b.y - a.y
  const denominator = dx * dx + dy * dy || 1
  let changed = false
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * tile.width + x
    if (!tile.conflicts[i]) continue
    const u = tile.x + x + .5 - a.x, v = tile.y + y + .5 - a.y
    const t = Math.max(0, Math.min(1, (u * dx + v * dy) / denominator))
    const distance = Math.hypot(u - t * dx, v - t * dy)
    const weight = Math.round(255 * Math.max(0, Math.min(1, (radius + .5 - distance) / Math.max(1, radius * .2))))
    const before = tile.pixels[i]!
    const next = stroke.keep ? Math.min(before, 255 - weight) : Math.min(tile.conflicts[i]!, Math.max(before, weight))
    if (next !== before) {
      tile.pixels[i] = next
      changed = true
    }
  }
  return changed
}

export class ReviewMask {
  readonly tiles = new Map<string, ReviewTile>()
  readonly dirty = new Set<ReviewTile>()
  readonly past: Stroke[] = []
  readonly future: Stroke[] = []
  private active?: Stroke
  private changed = false

  private readonly ceiling?: Selection
  constructor(ceiling?: Selection) {
    this.ceiling = ceiling
  }

  add(cell: ResolutionCell, tile: ReviewTile) {
    // The creator's existing feathered selection seeds the grant. Repainting
    // after an exclusion can never raise its coverage or double the feather.
    if (this.ceiling) {
      for (let i = 0; i < tile.conflicts.length; i++) {
        if (tile.conflicts[i]) tile.conflicts[i] = coverageAt(this.ceiling,
          tile.x + i % tile.width, tile.y + Math.floor(i / tile.width))
      }
      if (!tile.conflicts.some(Boolean)) return
      tile.pixels.set(tile.conflicts)
    }
    this.tiles.set(keyOf(cell), tile)
  }

  region = (cell: ResolutionCell) => this.tiles.get(keyOf(cell))?.pixels

  selected() {
    return Array.from(this.tiles.values()).filter(t => t.pixels.some(Boolean))
      .map(({ x, y, width, height, pixels }) => ({ x, y, width, height, pixels }))
  }

  private segment(stroke: Stroke, a: Point, b: Point) {
    for (const tile of this.tiles.values()) if (draw(tile, a, b, stroke)) {
      this.dirty.add(tile)
      this.changed = true
    }
  }

  begin(p: Point, diameter: number, keep: boolean) {
    this.active = { diameter, keep, points: [p] }
    this.changed = false
    this.segment(this.active, p, p)
  }

  move(p: Point) {
    if (!this.active) return
    const points = this.active.points
    const prev = points.at(-1)!
    if (prev.x === p.x && prev.y === p.y) return
    points.push(p)
    this.segment(this.active, prev, p)
  }

  end() {
    if (!this.active) return false
    const stroke = this.active
    this.active = undefined
    if (!this.changed) return false
    this.past.push(stroke)
    this.future.length = 0
    return true
  }

  private replay(stroke: Stroke) {
    let a = stroke.points[0]!
    for (const b of stroke.points) {
      this.segment(stroke, a, b)
      a = b
    }
  }

  history(redo: boolean) {
    if (this.active) return
    if (redo) {
      const stroke = this.future.pop()
      if (!stroke) return
      this.past.push(stroke)
      this.replay(stroke)
    } else {
      const stroke = this.past.pop()
      if (!stroke) return
      this.future.push(stroke)
      for (const tile of this.tiles.values()) {
        if (this.ceiling) tile.pixels.set(tile.conflicts)
        else tile.pixels.fill(0)
        this.dirty.add(tile)
      }
      for (const s of this.past) this.replay(s)
    }
  }

  // Only store the local gestures. Never persist authority, URLs or pixels.
  restore(json: string) {
    const strokes: Stroke[] = JSON.parse(json)
    if (!Array.isArray(strokes) || !strokes.every(s => typeof s.keep === 'boolean' &&
        Number.isInteger(s.diameter) && s.diameter >= 1 && s.diameter <= 512 &&
        Array.isArray(s.points) && s.points.length && s.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))))
      throw new Error('合并草稿无效')
    for (const s of strokes) {
      this.replay(s)
      this.past.push(s)
    }
  }
}
