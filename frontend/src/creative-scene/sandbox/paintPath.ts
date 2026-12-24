import { MAX_PAINT_POINTS } from './paintBudget.ts'
import { PaintFailure, overBudget } from './paintFailure.ts'
import type { PaintInput } from './paintProtocol.ts'

type Point = [number, number]
type Vertex = { point: Point; distance: number; incoming?: Point }

function point(x: number, y: number): Point {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new PaintFailure('path_points')
  return [x, y]
}

function read(value: unknown): Point {
  if (!Array.isArray(value) || value.length !== 2) throw new PaintFailure('path_points')
  return point(value[0], value[1])
}

function segments(n: number) {
  if (!Number.isInteger(n) || n < 1) throw new PaintFailure('path_segments')
  if (n >= MAX_PAINT_POINTS) throw overBudget('points', undefined, n + 1, MAX_PAINT_POINTS)
}

function cubic(control: unknown, n: number) {
  segments(n)
  if (!Array.isArray(control) || control.length !== 4) throw new PaintFailure('path_points')
  const a = read(control[0]), b = read(control[1]), c = read(control[2]), d = read(control[3])
  const points = [a]
  for (let i = 1; i < n; i++) {
    const t = i / n
    // De Casteljau preserves constant coordinates exactly, including a
    // zero-length curve or an edge at 1 in normalized coordinates.
    const lerp = (x: number, y: number) => x + (y - x) * t
    const value = (k: number) => {
      const mid = lerp(b[k], c[k])
      return lerp(lerp(lerp(a[k], b[k]), mid), lerp(mid, lerp(c[k], d[k])))
    }
    points.push(point(value(0), value(1)))
  }
  points.push(d)
  return points
}

function tangent(incoming?: Point, outgoing?: Point): Point {
  if (!incoming) return outgoing ?? [1, 0]
  if (!outgoing) return incoming
  const x = incoming[0] + outgoing[0], y = incoming[1] + outgoing[1]
  const length = Math.hypot(x, y)
  // Opposite vectors of different lengths can differ by a rounding unit.
  return length <= 4 * Number.EPSILON ? outgoing : [x / length, y / length]
}

// The coordinates stay in the program's input space. Only distance, direction
// and offset use document pixels. Translation belongs to readPaintReply.
function measure(line: unknown, sx: number, sy: number) {
  if (!Array.isArray(line) || !line.length) throw new PaintFailure('path_points')
  const count = line.length
  if (count > MAX_PAINT_POINTS) throw overBudget('points', undefined, count, MAX_PAINT_POINTS)
  const vertices: Vertex[] = [{ point: read(line[0]), distance: 0 }]
  let length = 0
  for (let i = 1; i < count; i++) {
    const p = read(line[i]), prev = vertices[vertices.length - 1].point
    const dx = (p[0] - prev[0]) * sx, dy = (p[1] - prev[1]) * sy
    const step = Math.hypot(dx, dy)
    if (!step) continue
    length += step
    if (!Number.isFinite(length)) throw new PaintFailure('path_points')
    vertices.push({ point: p, distance: length, incoming: [dx / step, dy / step] })
  }

  // section visits distances in order. Never rescan a long line per sample.
  let index = 0
  function sample(distance: number) {
    while (index + 1 < vertices.length && vertices[index + 1].distance <= distance) index++
    const v = vertices[index], next = vertices[index + 1]
    const dir = distance === v.distance || !next
      ? tangent(v.incoming, next?.incoming) : next.incoming!
    const normal: Point = [dir[1] === 0 ? 0 : -dir[1], dir[0]]
    const p = v.point
    if (!next || distance === v.distance) return { point: p, tangent: dir, normal }
    const t = (distance - v.distance) / (next.distance - v.distance)
    return { point: point(p[0] + (next.point[0] - p[0]) * t, p[1] + (next.point[1] - p[1]) * t),
      tangent: dir, normal }
  }
  return { length, sample }
}

export function paintPath(layout?: PaintInput['layout']) {
  const rect = layout?.coordinate_space === 'normalized' ? layout.reference_rect : undefined
  const sx = rect?.width ?? 1, sy = rect?.height ?? 1
  return Object.freeze({
    cubic,
    at(line: unknown, t: number) {
      if (!Number.isFinite(t) || t < 0 || t > 1) throw new PaintFailure('path_range')
      const path = measure(line, sx, sy)
      return path.sample(t * path.length)
    },
    section(line: unknown, a: number, b: number, n: number, offset = 0) {
      segments(n)
      if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b > 1 || a > b || !Number.isFinite(offset))
        throw new PaintFailure('path_range')
      const { length, sample } = measure(line, sx, sy)
      const start = length * a, end = length * b
      const steps = start === end ? 0 : n
      const result: Point[] = []
      for (let i = 0; i <= steps; i++) {
        const { point: p, normal } = sample(i === steps ? end : start + (end - start) * (i / steps))
        result.push(point(p[0] + normal[0] * offset / sx, p[1] + normal[1] * offset / sy))
      }
      return result
    },
  })
}
