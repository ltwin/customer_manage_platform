export const MAX_BRUSH_DIAMETER = 5000

export type BrushTool = 'brush' | 'eraser' | 'dodge' | 'burn'
export type BrushPoint = { x: number; y: number; pressure: number }
type TimedInput = Omit<BrushPoint, 'pressure'> & { pressure?: number; time: number }
export type BrushDynamics = {
  min_width_px?: number
  start_px?: number
  end_px?: number
  pressure_size?: boolean
  pressure_opacity?: boolean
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
  dynamics?: BrushDynamics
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
  const fine = paint && (tip.pressureSize || tip.pressureOpacity || tip.dynamics)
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

// A dispatch consumes four vec4s per segment. Preflight and the
// renderer use the same bound, including repeat visits to the same tile.
export const FINE_SEGMENTS_PER_PASS = 32

// A linear track adds at most one cut per knot. The envelope adds two.
export function fineSegmentBudget(points: number, d?: BrushDynamics) {
  return Math.max(1, points - 1) + (d?.width?.length ?? 0) + (d?.opacity?.length ?? 0) +
    Number(!!d?.start_px) + Number(!!d?.end_px)
}

function track(keys: BrushDynamics['width'], at: number, fallback: number) {
  if (!keys?.length) return fallback
  let lo = 0, hi = keys.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (keys[mid][0] < at) lo = mid + 1
    else hi = mid
  }
  if (lo === 0) return keys[0][1]
  if (lo === keys.length) return keys[lo - 1][1]
  const [x, y] = keys[lo - 1], [u, v] = keys[lo]
  return y + (v - y) * ((at - x) / (u - x))
}

export type FinePoint = { x: number; y: number; width: number; opacity: number; base: number; taper: number }
export type FineSegment = {
  a: FinePoint; b: FinePoint; end: number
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
  const base = track(d?.width, t, s.pressureSize ? m + (s.size - m) * p.pressure : s.size)
  const limit = s.opacity / 100
  const opacity = Math.min(limit, track(d?.opacity, t, limit * (s.pressureOpacity ? p.pressure : 1)))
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

// Cumulative document distances survive frame and tile boundaries. Interactive
// callers supply the accumulated distances and skip the sealed prefix.
export function fineSegments(path: readonly BrushPoint[], s: BrushSettings, arcs?: readonly number[], first = 0) {
  const result: FineSegment[] = []
  if (!path.length) return result
  const distances = [0]
  if (!arcs) {
    for (let i = 1; i < path.length; i++) distances.push(distances[i - 1] +
      Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y))
    arcs = distances
  }
  const total = arcs.at(-1)!
  if (!total) {
    const a = finePoint(s, path[0], 0, 0)
    if (a.width > 0) result.push({ a, b: a, end: 0, start: 0, remaining: 0, enterX: 0, enterY: 0, exitX: 0, exitY: 0 })
    return result
  }
  const d = s.dynamics
  const start = d?.start_px ?? 0, end = d?.end_px ?? 0
  const pivot = taperPeak(start, end, total)
  const cuts = start + end > total ? [pivot] : [start, total - end]
  for (const keys of [d?.width, d?.opacity]) if (keys) for (const [u] of keys) cuts.push(u * total)
  cuts.sort((a,b) => a - b)
  let k = 0
  for (let i = first + 1; i < path.length; i++) {
    const p = path[i - 1], q = path[i]
    const left = arcs[i - 1], right = arcs[i]
    if (left === right) continue
    let a = finePoint(s, p, left, total)
    let last = left
    let [enterX, enterY] = join(path, i - 1)
    const add = (b: FinePoint, distance: number) => {
      const [exitX, exitY] = distance < right ? [q.x - p.x, q.y - p.y] : join(path, i)
      if (a.base || b.base) result.push({ a, b, end: distance, start: last, remaining: total - distance,
        enterX, enterY, exitX, exitY })
      enterX = exitX
      enterY = exitY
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
