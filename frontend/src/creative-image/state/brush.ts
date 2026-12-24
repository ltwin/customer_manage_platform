export const MAX_BRUSH_DIAMETER = 5000

export type BrushTool = 'brush' | 'eraser' | 'dodge' | 'burn'
export type BrushPoint = { x: number; y: number; pressure: number }
type TimedInput = Omit<BrushPoint, 'pressure'> & { pressure?: number; time: number }
export type BrushDynamics = {
  interpolation?: 'smooth' | 'linear'
  hardness?: [number, number][]
  angle_deg?: [number, number][]
  aspect?: [number, number][]
  min_width_px?: number
  start_px?: number
  end_px?: number
  pressure_size?: boolean
  pressure_opacity?: boolean
  colors?: [number, number][]
  width?: [number, number][]
  opacity?: [number, number][]
}
type PresetRef = { id: string; version: number }
type Preset = PresetRef & { label: string } & (
  | { kind: 'computed'; hardness: number }
  | { kind: 'sampled' }
)
export const BRUSH_PRESETS = [
  { id: 'round-soft', version: 1, label: '柔边圆', kind: 'computed', hardness: 0 },
  { id: 'round-hard', version: 1, label: '硬边圆', kind: 'computed', hardness: 100 },
  { id: 'round-soft', version: 2, label: '柔边圆', kind: 'computed', hardness: 0 },
  { id: 'round-hard', version: 2, label: '硬边圆', kind: 'computed', hardness: 100 },
] as const satisfies readonly Preset[]

export type BrushSettings = {
  size: number
  hardness: number
  opacity: number
  flow: number
  spacing: number
  smoothing: number
  pressureSize: boolean
  pressureOpacity: boolean
  exposure: number
  range: 'shadows' | 'midtones' | 'highlights'
  protectTones: boolean
  preset?: PresetRef
  aspect?: number
  angle_deg?: number
  follow?: boolean
  contour?: boolean
  dynamics?: BrushDynamics
}

// Sources and page leases carry sets. Only canonical feature tuples are
// copied into the sandbox. P0 v2 programs retain their exact input shape.
export function paintingEnvironment(features: unknown) {
  if (features === undefined) return 'legacy'
  if (Array.isArray(features)) {
    if (features.length === 1 && features[0] === 'fine-v1') return 'fine'
    if (features.length === 3 && features.includes('fine-v1') && features.includes('studio-v1') &&
      features.includes('contour-v1')) return 'contour'
    if (features.length === 2 && features.includes('fine-v1') && features.includes('studio-v1')) return 'studio'
  }
  throw new Error('此版本的绘画来源暂不支持重画')
}

export function isBrushTool(tool?: string): tool is BrushTool {
  return tool === 'brush' || tool === 'eraser' || tool === 'dodge' || tool === 'burn'
}

export function resolveTip(ref: PresetRef, catalog: readonly Preset[] = BRUSH_PRESETS) {
  const tip = catalog.find((p) => p.id === ref.id && p.version === ref.version)
  if (!tip) throw new Error('找不到此笔尖版本，请重新选择画笔')
  if (tip.kind !== 'computed') throw new Error('此版本不支持采样笔尖，请使用圆形画笔')
  return tip
}

// Only explicitly picking a fine preset resets hardness. A size change
// alone keeps the artist's value, and frozen v1 inputs keep their old rules.
export function patchRunBrush(previous: BrushSettings, patch: Partial<BrushSettings>): BrushSettings {
  const preset = patch.preset
  const hardness = preset?.version === 2 ? resolveTip(preset).hardness : previous.hardness
  return { ...previous, hardness, ...patch }
}

// Hand tools opt in when a dynamic channel is active. Frozen program
// versions are resolved independently, including after reopening a source.
export function handTip(tip: BrushSettings & { preset: PresetRef }, paint: boolean) {
  const fine = paint && (tip.pressureSize || tip.pressureOpacity || tip.dynamics || (tip.aspect ?? 1) < 1)
  const { id, version } = resolveTip(fine ? { ...tip.preset, version: 2 } : tip.preset)
  return { ...tip, preset: { id, version } }
}

export function defaultBrush(tool: BrushTool): BrushSettings & { preset: PresetRef } {
  const erase = tool === 'eraser'
  return {
    preset: { id: erase ? 'round-hard' : 'round-soft', version: 1 },
    size: erase ? 80 : 160,
    hardness: erase ? 100 : 25,
    opacity: 100,
    flow: 100,
    spacing: 25,
    smoothing: 0,
    pressureSize: false,
    pressureOpacity: false,
    exposure: 10,
    range: 'midtones',
    protectTones: true,
  }
}

const clamp = (n: number, lower: number, upper: number) => Math.max(lower, Math.min(upper, Math.round(n)))
const bands = [[1, 10, 1], [10, 50, 5], [50, 100, 10], [100, 250, 25], [250, 500, 50], [500, MAX_BRUSH_DIAMETER, 100]]

export function stepBrushSize(size: number, direction: -1 | 1) {
  for (const [from, to, step] of bands) {
    if (direction > 0 ? size < to : size <= to) return clamp(size + direction * step, from, to)
  }
  return MAX_BRUSH_DIAMETER
}

export function stepHardness(hardness: number, direction: -1 | 1) {
  return clamp(hardness + direction * 25, 0, 100)
}

export function adjustTip(from: Pick<BrushSettings, 'size' | 'hardness'>, dx: number, dy: number, zoom: number) {
  const travel = (v: number) => Math.sign(v) * Math.max(0, Math.abs(v) - 3)
  return {
    size: clamp(from.size + 2 * travel(dx) / zoom, 1, MAX_BRUSH_DIAMETER),
    hardness: clamp(from.hardness + travel(dy) / 2, 0, 100),
  }
}

type Digit = { digit: number; at: number }
export function brushPercent(digit: number, at: number, previous: Digit | null) {
  return previous && at - previous.at <= 700
    ? { value: previous.digit * 10 + digit, next: null }
    : { value: digit * 10 || 100, next: { digit, at } }
}

type Pointer = Pick<PointerEvent, 'button' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>

export function brushGesture(tool: BrushTool | 'eyedropper', e: Pointer, apple: boolean) {
  if (e.metaKey || (e.button !== 0 && e.button !== 2)) return null
  if (tool !== 'eyedropper' && e.altKey && (e.button === 2 || (apple && e.ctrlKey))) return 'adjust'
  if (e.button === 2) return tool === 'eyedropper' ? null : 'panel'
  if (e.ctrlKey) return null
  if (tool === 'eyedropper') return e.altKey ? 'background' : 'sample'
  if (!e.altKey) return tool
  return tool === 'dodge' ? 'burn' : tool === 'burn' ? 'dodge' : 'foreground'
}

const samePoint = (a: BrushPoint, b: BrushPoint) => a.x === b.x && a.y === b.y

/** Filter real input in sample time, independently of animation frames and coalescing. */
export class BrushInput {
  readonly start: BrushPoint
  private readonly pressure: boolean
  private readonly smoothing: number
  private readonly program: boolean
  private raw: Required<TimedInput>
  private filtered: BrushPoint

  constructor(first: TimedInput, pointerType: string, settings: BrushSettings) {
    this.program = pointerType === 'program'
    if (this.program) checkSample(first, -Infinity)
    this.pressure = pointerType === 'pen' && (settings.pressureOpacity || settings.pressureSize)
    this.smoothing = settings.smoothing
    this.start = { x: first.x, y: first.y, pressure: this.normalize(first.pressure, 1) }
    this.filtered = this.start
    this.raw = { ...this.start, time: first.time }
  }

  private normalize(pressure: number | undefined, fallback: number) {
    if (this.program) return pressure ?? 1
    if (pressure === undefined) return fallback
    return this.pressure && pressure > 0 && pressure <= 1 ? pressure : fallback
  }

  get endpoint(): BrushPoint {
    const { x, y, pressure } = this.raw
    return { x, y, pressure }
  }

  predict(batch: TimedInput[]) {
    return this.filter(batch, false, false)
  }

  read(batch: TimedInput[], final = false) {
    return this.filter(batch, final, true)
  }

  private filter(batch: TimedInput[], final: boolean, real: boolean) {
    let raw = this.raw, filtered = this.filtered
    const result: BrushPoint[] = []
    for (const { x, y, time, pressure } of batch) {
      if (this.program) checkSample({ x, y, time, pressure }, raw.time)
      const p = this.normalize(pressure, raw.pressure)
      if (x !== raw.x || y !== raw.y) {
        const dt = Math.max(1, time - raw.time)
        const weight = this.smoothing ? 1 - Math.exp(-dt / this.smoothing) : 1
        filtered = weight === 1 ? { x, y, pressure: p } : {
          x: filtered.x + weight * (x - filtered.x),
          y: filtered.y + weight * (y - filtered.y),
          pressure: p,
        }
        result.push(filtered)
      } else if (this.program && real) {
        // A program can refine the pressure at its last knot without
        // depositing another dab. Device releases never rewrite that knot.
        filtered.pressure = p
      }
      raw = { x, y, time, pressure: p }
    }
    if (final && !samePoint(raw, filtered)) {
      filtered = { x: raw.x, y: raw.y, pressure: raw.pressure }
      result.push(filtered)
    }
    if (real) {
      this.raw = raw
      this.filtered = filtered
    }
    return result
  }
}

function checkSample(p: TimedInput, previousTime: number) {
  if (![p.x, p.y, p.time].every(Number.isFinite) || p.time < previousTime ||
    (p.pressure !== undefined && (!Number.isFinite(p.pressure) || p.pressure < 0 || p.pressure > 1)))
    throw new Error('笔迹坐标、压力或采样时间无效')
}

export function maxBrushWidth(s: Pick<BrushSettings, 'size' | 'dynamics'>) {
  let max = s.dynamics?.width?.length ? 0 : s.size
  for (const [, n] of s.dynamics?.width ?? []) max = Math.max(max, n)
  return max
}

// A dispatch consumes four vec4s per round segment, seven with colour, nine for a flat tip. Preflight and the
// renderer use the same bound, including repeat visits to the same tile.
export const FINE_SEGMENTS_PER_PASS = 32

// Estimate the actual region of the 8x8 compute dispatch on this grid.
// This score selects splits and submission checkpoints. It is never a per-document quota.
export function passWork(parts: readonly FineSegment[], tile: { x: number; y: number; width: number; height: number }) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, diameter = 0
  for (const { a, b } of parts) {
    left = Math.min(left, a.x, b.x)
    right = Math.max(right, a.x, b.x)
    top = Math.min(top, a.y, b.y)
    bottom = Math.max(bottom, a.y, b.y)
    diameter = Math.max(diameter, a.base, b.base)
  }
  const pad = diameter / 2 + 1
  const span = (lo: number, hi: number, start: number, size: number) => {
    const length = Math.min(start + size, Math.ceil(hi + pad)) - Math.max(start, Math.floor(lo - pad))
    return 8 * Math.ceil(Math.max(0, length) / 8)
  }
  return span(left, right, tile.x, tile.width) * span(top, bottom, tile.y, tile.height) * parts.length
}

export function brushTracks(d?: BrushDynamics) {
  return [d?.width,d?.opacity,d?.colors,d?.hardness,d?.aspect,d?.angle_deg]
}

export function trackCount(d?: BrushDynamics) {
  return brushTracks(d).reduce((n,k)=>n+(k?.length ?? 0),0)
}

// A uniform track can still override pressure or the selected preset.
// Evaluate its value at each endpoint, without splitting the geometry.
function splitsPath(d: BrushDynamics | undefined, keys: [number, number][], contour?: boolean) {
  return !contour || (keys !== d?.colors && keys.some(([, value]) => value !== keys[0][1]))
}

// Subdivide only changing channels. Keep this bound identical in preflight.
function subdivisions(d: BrushDynamics | undefined, keys: [number,number][], i: number) {
  if (!i || keys[i-1][1] === keys[i][1]) return 1
  if (keys === d?.angle_deg) return Math.max(1,Math.ceil(Math.abs(keys[i-1][1]-keys[i][1])/5))
  return d?.interpolation === 'smooth' && keys.length > 2 ? 12 : 1
}
export function fineSegmentBudget(points: number, d?: BrushDynamics, contour = false) {
  let n = Math.max(1, points - 1) + Number(!!d?.start_px) + Number(!!d?.end_px)
  for (const keys of brushTracks(d)) if (keys) {
    if (!splitsPath(d, keys, contour)) continue
    for (let i=0; i<keys.length; i++) n += subdivisions(d,keys,i)
  }
  return n
}

function nextKey(keys: [number, number][], at: number) {
  let lo = 0, hi = keys.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (keys[mid][0] < at) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Hermite interpolation with a monotone, bounded tangent at shared knots.
// No ringing through zero at a tip or overshoot across opacity/colour extrema.
function smoothValue(keys: [number,number][], i: number, f: number, channel = (v: number) => v) {
  const x = channel(keys[i][1]), y = channel(keys[i+1][1]), delta = y-x
  if (!delta) return x
  const h = keys[i+1][0]-keys[i][0]
  const slope = (j: number, k: number) => {
    if (!keys[k]) return delta
    const adj = channel(keys[k][1])-channel(keys[j][1])
    if (Math.sign(adj)*Math.sign(k-j) !== Math.sign(delta)) return 0
    const ratio = Math.abs(keys[k][0]-keys[j][0])/h
    return delta * 2 / (1 + Math.abs(delta/adj)*ratio)
  }
  return x + delta*f*f*(3-2*f) + f*(1-f)*((1-f)*slope(i,i-1)-f*slope(i+1,i+2))
}

function track(keys: BrushDynamics['width'], at: number, fallback: number, smooth = false) {
  if (!keys?.length) return fallback
  const lo = nextKey(keys, at)
  if (lo === 0) return keys[0][1]
  if (lo === keys.length) return keys[lo - 1][1]
  const [x, y] = keys[lo - 1], [u, v] = keys[lo]
  const t = (at - x) / (u - x)
  return smooth ? smoothValue(keys,lo-1,t) : y + (v-y)*t
}

// Tangent is constant on a straight run. A turn sweeps the shortest
// half-turn-equivalent arc at the shared vertex, without advancing the
// brush or depositing a row of separate dabs.
type Axis = [number, number]

function orientation(a: BrushPoint, b: BrushPoint, s: BrushSettings): Axis {
  const angle = ((s.angle_deg ?? 0) % 180) * Math.PI / 180 +
    (s.follow ? Math.atan2(b.y - a.y, b.x - a.x) : 0)
  return [Math.cos(angle), Math.sin(angle)]
}

// Interpolate colour and pressure through turns while the shared
// tangent fits inside each nib. At a tighter corner the two projected
// strips separate, so retain both caps and sweep the angular gap.
function forwardJoin(a: BrushPoint | undefined, b: BrushPoint, c: BrushPoint | undefined, ratio: number) {
  if (!a || !c) return false
  const x = b.x - a.x, y = b.y - a.y, u = c.x - b.x, v = c.y - b.y
  const dot = x*u + y*v
  const cross = Math.abs(x*v - y*u)
  return dot > 0 && cross <= ratio * (dot + Math.hypot(x, y) * Math.hypot(u, v))
}

// An ellipse projects onto the path in its own metric. Both sides of
// a bend must use the same plane, oriented at the shared tangent.
function projectionPlane(dx: number, dy: number, s: BrushSettings): Axis {
  const angle = ((s.angle_deg ?? 0) % 180) * Math.PI / 180 + (s.follow ? Math.atan2(dy, dx) : 0)
  const x = Math.cos(angle), y = Math.sin(angle)
  const along = (x*dx + y*dy) * (s.aspect ?? 1) ** 2
  const across = -y*dx + x*dy
  return [x*along - y*across, y*along + x*across]
}

// Keep fractional channels across artificial subdivisions. The shader
// rounds once at actual contact, never at the end of a dispatch.
export function strokeColor(keys: NonNullable<BrushDynamics['colors']>, t: number, smooth = false) {
  const hi = nextKey(keys, t)
  const [a, first] = keys[Math.max(0, hi-1)], [b, last] = keys[Math.min(hi, keys.length-1)]
  const f = a === b ? 0 : (t-a)/(b-a)
  return [16, 8, 0].map(shift => {
    if (smooth && a !== b) return smoothValue(keys,hi-1,f,v=>(v>>shift)&255)
    const x = (first >> shift) & 255, y = (last >> shift) & 255
    return x + (y-x)*f
  })
}

// Resolve constant shape tracks once before planning and dispatch. A
// hardness ramp changes pigment, never the swept shape of a static ellipse.
export function resolveTipGeometry(s: BrushSettings): BrushSettings {
  if (!s.contour || !s.dynamics) return s
  let next = s
  for (const key of ['aspect','angle_deg'] as const) {
    const track = s.dynamics[key]
    if (track?.length && track.every(([,value])=>value === track[0][1])) {
      next = { ...next, [key]:track[0][1], dynamics:{ ...next.dynamics, [key]:undefined } }
    }
  }
  return next
}

export function usesContour(s: BrushSettings) {
  return !!s.contour && ((s.aspect ?? 1) === 1 || !!(s.dynamics?.aspect || s.dynamics?.angle_deg))
}

export function tipHardness(s: BrushSettings,t: number) {
  return track(s.dynamics?.hardness,t,s.hardness/100,s.dynamics?.interpolation==='smooth')
}

export function contourTip(s: BrushSettings, t: number, x: number, y: number) {
  const d = s.dynamics, smooth = d?.interpolation === 'smooth'
  const ratio = track(d?.aspect,t,s.aspect ?? 1,smooth)
  const angle = (track(d?.angle_deg,t,s.angle_deg ?? 0,smooth)%360)*Math.PI/180 + (s.follow ? Math.atan2(y,x) : 0)
  return [Math.cos(angle),Math.sin(angle),ratio,tipHardness(s,t)]
}

export type FinePoint = { x: number; y: number; width: number; opacity: number; base: number; taper: number }
export type FineSegment = {
  a: FinePoint; b: FinePoint; end: number
  // Uncut centreline segment. Attribute knots are not physical caps.
  span?: readonly [BrushPoint,BrushPoint]
  tip?: { axis: Axis; previous?: Axis; next?: Axis; span?: [BrushPoint, BrushPoint]; clipStart: boolean; clipEnd: boolean }
  start: number; remaining: number; enterX: number; enterY: number; exitX: number; exitY: number
}

function taperPeak(start: number, end: number, length: number) {
  if (start + end <= length) return start
  if (Number.isFinite(start + end)) return length * (start / (start + end))
  return length * ((start / 2) / (start / 2 + end / 2))
}

export function finePoint(s: BrushSettings, p: BrushPoint, distance: number, length: number): FinePoint {
  const d = s.dynamics
  const m = d?.min_width_px ?? 0
  const start = d?.start_px ?? 0, end = d?.end_px ?? 0
  const t = length ? distance / length : 0
  const base = track(d?.width, t, s.pressureSize ? m + (s.size - m) * p.pressure : s.size, d?.interpolation === 'smooth')
  const limit = s.opacity / 100
  const opacity = Math.min(limit, track(d?.opacity, t, limit * (s.pressureOpacity ? p.pressure : 1), d?.interpolation === 'smooth'))
  const pivot = taperPeak(start, end, length)
  const taper = !length ? 1 : Math.min(1, pivot > 0 ? distance / pivot : 1,
    end ? (length - distance) / (start + end > length ? length - pivot || end : end) : 1)
  const width = Math.min(m, base) + (base - Math.min(m, base)) * taper
  return { x: p.x, y: p.y, width, opacity, base, taper }
}

// Adjacent forward sections share one half-open bisecting plane, computed
// from the original knots even if a frame, dispatch or track splits a section.
// On a fold the return pass must accumulate, so keep both projections.
function join(path: readonly BrushPoint[], i: number) {
  const a = path[i - 1], b = path[i], c = path[i + 1]
  if (!a || !c) return [0, 0]
  const x = b.x - a.x, y = b.y - a.y, u = c.x - b.x, v = c.y - b.y
  if (x * u + y * v < 0) return [u, v]
  const n = Math.hypot(x, y), m = Math.hypot(u, v)
  return [x * m + u * n, y * m + v * n]
}

// One identical clipping plane on both sides, including the f32 rounding
// when dispatched separately. An intentional fold gets two open ends.
function contourJoin(path: readonly BrushPoint[], i: number) {
  const a=path[i-1], b=path[i], c=path[i+1]
  if (!a || !c || (b.x-a.x)*(c.x-b.x)+(b.y-a.y)*(c.y-b.y)<0) return [0,0]
  const [x,y] = join(path,i)
  const length = Math.hypot(x,y)
  return length ? [x/length,y/length] : [0,0]
}

// Cumulative document distances survive frame and tile boundaries. Interactive
// callers supply the accumulated distances and skip the sealed prefix.
export function fineSegments(path: readonly BrushPoint[], s: BrushSettings, arcs?: readonly number[], first = 0) {
  const result: FineSegment[] = []
  if (!path.length) return result
  s = resolveTipGeometry(s)
  const distances = [0]
  if (!arcs) {
    for (let i = 1; i < path.length; i++) distances.push(distances[i - 1] +
      Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y))
    arcs = distances
  }
  const total = arcs.at(-1)!
  const contour = usesContour(s)
  const flat = !contour && (s.aspect ?? 1) < 1
  if (!total) {
    const a = finePoint(s, path[0], 0, 0)
    if (a.width > 0) result.push({ a, b: a,
      tip: flat ? { axis: orientation(path[0],path[0],s), clipStart: false, clipEnd: false } : undefined, end: 0, start: 0, remaining: 0, enterX: 0, enterY: 0, exitX: 0, exitY: 0 })
    return result
  }
  const d = s.dynamics
  const start = d?.start_px ?? 0, end = d?.end_px ?? 0
  const pivot = taperPeak(start, end, total)
  const cuts = start + end > total ? [pivot] : [start, total - end]
  for (const keys of brushTracks(d)) if (keys) {
    if (!splitsPath(d, keys, s.contour)) continue
    for (let i=0; i<keys.length; i++) {
      // Studio's legacy color path used a boundary only on changing ramps.
      const [u, value] = keys[i]
      if (keys !== d?.colors || (keys[i-1]?.[1] ?? value) !== value || (keys[i+1]?.[1] ?? value) !== value)
        cuts.push(u * total)
      const n = subdivisions(d,keys,i)
      for (let j=1; j<n; j++) {
        const a = keys[i-1][0], b = keys[i][0]
        cuts.push((a+(b-a)*j/n)*total)
      }
    }
  }
  cuts.sort((a,b) => a - b)
  // A bend's clipping plane may intersect more than the last tiny
  // interval. Preserve it across collinear samples and all track cuts.
  let from = first, to = first
  const straight = (n: number) => {
    const a = path[n-1], b = path[n], c = path[n+1]
    const x = b.x-a.x, y = b.y-a.y, u = c.x-b.x, v = c.y-b.y
    const dot = x*u + y*v
    return dot > 0 && Math.abs(x*v-y*u) <= dot * 1e-12
  }
  let k = 0
  for (let i = first + 1; i < path.length; i++) {
    const p = path[i - 1], q = path[i]
    const span = contour ? [p,q] as const : undefined
    const left = arcs[i - 1], right = arcs[i]
    if (left === right) continue
    const axis = flat ? orientation(p, q, s) : undefined
    if (flat && to < i) {
      from = i - 1
      to = i
      if (from === first && first > 0) {
        while (from > 0 && arcs[first]-arcs[from] <= s.size + 2 && straight(from)) from--
      }
      while (to + 1 < path.length && straight(to)) to++
    }
    const follows = flat && forwardJoin(path[from-1], path[from], path[from+1], s.aspect!)
    const continues = flat && forwardJoin(path[to-1], path[to], path[to+1], s.aspect!)
    const previous = flat && s.follow && i === from+1 && i > 1 ? orientation(path[i-2], p, s) : undefined
    const next = continues && s.follow && i === to ? orientation(q, path[to+1], s) : undefined
    let a = finePoint(s, p, left, total)
    let last = left
    const plane = (index: number, shared: boolean) => {
      if (!shared) return flat ? [0,0] : [q.x-p.x, q.y-p.y]
      const [x,y] = join(path, index)
      return flat ? projectionPlane(x, y, s) : [x,y]
    }
    const section = (at: number) => {
      if (at === left) return contourJoin(path,i-1)
      if (at === right) return contourJoin(path,i)
      const x=q.x-p.x, y=q.y-p.y, length=Math.hypot(x,y)
      const slope = (index: number) => {
        const [u,v] = contourJoin(path,index)
        const along = u*x+v*y
        return along > 0 ? (v*x-u*y)/along : 0
      }
      const u=slope(i-1), v=slope(i)
      const k = u+(v-u)*((at-left)/(right-left))
      return [(x-y*k)/length,(y+x*k)/length]
    }
    let [enterX, enterY] = contour ? section(left) : plane(flat ? from : i - 1, !flat || follows)
    const add = (b: FinePoint, distance: number) => {
      const [exitX, exitY] = contour ? section(distance) : plane(flat ? to : i, flat ? continues : distance === right)
      if (a.base || b.base) result.push({ a, b, span, end: distance, start: last, remaining: total - distance,
        ...(axis && { tip: { axis, previous: last === left ? previous : undefined, next: distance === right ? next : undefined,
          span: [path[from], path[to]] as [BrushPoint, BrushPoint],
          clipStart: last > left || i > from+1, clipEnd: distance < right || i < to } }),
        enterX, enterY, exitX, exitY })
      if (!flat) { enterX = exitX; enterY = exitY }
      a = b
      last = distance
    }
    while (k < cuts.length && cuts[k] < right) {
      const at = cuts[k++]
      if (at <= last) continue
      const t = (at - left) / (right - left)
      add(finePoint(s, { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t,
        pressure: p.pressure + (q.pressure - p.pressure) * t }, at, total), at)
    }
    add(finePoint(s, q, right, total), right)
  }
  return result
}
