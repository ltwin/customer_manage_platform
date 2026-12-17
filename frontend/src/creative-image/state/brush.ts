export const MAX_BRUSH_DIAMETER = 5000

export type BrushTool = 'brush' | 'eraser' | 'dodge' | 'burn'
export type BrushPoint = { x: number; y: number; pressure: number }
type TimedInput = BrushPoint & { time: number }
type PresetRef = { id: string; version: number }
type Preset = PresetRef & { label: string } & (
  | { kind: 'computed'; hardness: number }
  | { kind: 'sampled' }
)
export const BRUSH_PRESETS = [
  { id: 'round-soft', version: 1, label: '柔边圆', kind: 'computed', hardness: 0 },
  { id: 'round-hard', version: 1, label: '硬边圆', kind: 'computed', hardness: 100 },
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
  private raw: TimedInput
  private filtered: BrushPoint

  constructor(first: TimedInput, pointerType: string, settings: BrushSettings) {
    this.pressure = pointerType === 'pen' && (settings.pressureOpacity || settings.pressureSize)
    this.smoothing = settings.smoothing
    this.start = { x: first.x, y: first.y, pressure: this.normalize(first.pressure, 1) }
    this.filtered = this.start
    this.raw = { ...this.start, time: first.time }
  }

  private normalize(pressure: number, fallback: number) {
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
