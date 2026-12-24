import { MAX_PAINT_POINTS } from './paintBudget.ts'
import { PaintFailure, overBudget } from './paintFailure.ts'
import type { PaintInput } from './paintProtocol.ts'

type Point = [number, number]
type Frames = { incoming: Point[]; outgoing: Point[] }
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

function uniform(control: unknown, n: number) {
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
function measure(line: unknown, sx: number, sy: number, frames?: Frames) {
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
    let dir = distance === v.distance || !next
      ? tangent(v.incoming, next?.incoming) : next.incoming!
    if (frames && vertices.length === count) {
      const a = frames.outgoing[index], b = frames.incoming[index+1] ?? a
      const u = next ? (distance - v.distance) / (next.distance - v.distance) : 0
      const x = a[0] + (b[0]-a[0])*u, y = a[1] + (b[1]-a[1])*u
      const n = Math.hypot(x,y)
      if (n > 1e-12) dir = [x/n,y/n]
      if (u===0 && frames.incoming[index] !== a) {
        const prev = frames.incoming[index], size = Math.hypot(...prev)
        if (size) dir = tangent([prev[0]/size,prev[1]/size],dir)
      }
    }
    const normal: Point = [dir[1] === 0 ? 0 : -dir[1], dir[0]]
    const p = v.point
    if (!next || distance === v.distance) return { point: p, tangent: dir, normal }
    const t = (distance - v.distance) / (next.distance - v.distance)
    return { point: point(p[0] + (next.point[0] - p[0]) * t, p[1] + (next.point[1] - p[1]) * t),
      tangent: dir, normal }
  }
  return { length, sample }
}

// Keep a curve's derivatives in document space. Arrays returned to a
// program remain ordinary editable points. Mutating them invalidates the frame.
function curveAPI(sx: number, sy: number) {
  const cache = new WeakMap<Point[], { original: Point[]; frames: Frames }>()
  function frames(line: unknown) {
    const entry = Array.isArray(line) && cache.get(line)
    if (!entry || entry.original.length !== line.length ||
      !entry.original.every(([x,y],i) => x === line[i]?.[0] && y === line[i]?.[1])) return
    return entry.frames
  }
  function cubic(control: unknown, n?: number) {
    if (!Array.isArray(control) || control.length !== 4) throw new PaintFailure('path_points')
    const [a,b,c,d] = [read(control[0]),read(control[1]),read(control[2]),read(control[3])]
    const values: number[] = [0]
    const line = n === undefined ? [a] : uniform(control,n)
    if (n === undefined) {
      const half = (v: Point,w: Point) => point(v[0]/2+w[0]/2,v[1]/2+w[1]/2)
      function split(p: Point,q: Point,r: Point,s: Point,lo: number,hi: number,depth: number) {
        // Both controls must lie near the finite chord. Collinear reversals
        // and closed loops cannot disappear just because their cross is zero.
        const x = (s[0]-p[0])*sx, y = (s[1]-p[1])*sy
        const error = (v: Point) => {
          const u = (v[0]-p[0])*sx, w = (v[1]-p[1])*sy
          const t = Math.max(0,Math.min(1,(u*x+w*y)/(x*x+y*y || 1)))
          return Math.hypot(u-x*t,w-y*t)
        }
        const deviation = Math.max(error(q),error(r))
        if (!Number.isFinite(deviation) || depth > 32) throw new PaintFailure('path_points')
        if (deviation <= 0.18) {
          if (line.length >= MAX_PAINT_POINTS) throw overBudget('points',undefined,line.length+1,MAX_PAINT_POINTS)
          line.push(s)
          values.push(hi)
          return
        }
        const pq = half(p,q), qr = half(q,r), rs = half(r,s)
        const l = half(pq,qr), h = half(qr,rs), m = half(l,h), mid = (lo+hi)/2
        split(p,pq,l,m,lo,mid,depth+1)
        split(m,h,rs,s,mid,hi,depth+1)
      }
      split(a,b,c,d,0,1,0)
    }
    const directions = line.map((_,i) => {
      const t = n === undefined ? values[i] : i/n
      const diff = (k: number) => (b[k]-a[k])*(1-t)**2 + 2*(c[k]-b[k])*t*(1-t) + (d[k]-c[k])*t*t
      return point(diff(0)*sx,diff(1)*sy)
    })
    cache.set(line,{ original: line.map(([x,y])=>point(x,y)), frames: { incoming: directions, outgoing: directions } })
    return line
  }
  function chain(control: unknown) {
    if (!Array.isArray(control) || control.length < 4 || (control.length-1)%3) throw new PaintFailure('path_points')
    if (control.length > MAX_PAINT_POINTS) throw overBudget('points',undefined,control.length,MAX_PAINT_POINTS)
    const out: Point[] = [], incoming: Point[] = [], outgoing: Point[] = []
    for (let i=0; i+3<control.length; i+=3) {
      const part = cubic(control.slice(i,i+4))
      const size = out.length + part.length - Number(!!i)
      if (size > MAX_PAINT_POINTS) throw overBudget('points',undefined,size,MAX_PAINT_POINTS)
      const directions=cache.get(part)!.frames.outgoing
      if (i) outgoing[out.length-1]=directions[0]
      for (let j=i ? 1 : 0; j<part.length; j++) {
        out.push(part[j])
        incoming.push(directions[j])
        outgoing.push(directions[j])
      }
    }
    cache.set(out,{original:out.map(([x,y])=>point(x,y)),frames:{incoming,outgoing}})
    return out
  }
  return { cubic, chain, frames }
}

export function paintPath(layout?: PaintInput['layout'], contour = false) {
  const rect = layout?.coordinate_space === 'normalized' ? layout.reference_rect : undefined
  const sx = rect?.width ?? 1, sy = rect?.height ?? 1
  const curves = contour ? curveAPI(sx,sy) : undefined
  return Object.freeze({
    cubic: curves?.cubic ?? ((control: unknown,n?: number) => uniform(control,n!)),
    ...(curves && { chain: curves.chain }),
    at(line: unknown, t: number) {
      if (!Number.isFinite(t) || t < 0 || t > 1) throw new PaintFailure('path_range')
      const path = measure(line, sx, sy, curves?.frames(line))
      return path.sample(t * path.length)
    },
    section(line: unknown, a: number, b: number, n: number, offset = 0) {
      segments(n)
      if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b > 1 || a > b || !Number.isFinite(offset))
        throw new PaintFailure('path_range')
      const { length, sample } = measure(line, sx, sy, curves?.frames(line))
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
