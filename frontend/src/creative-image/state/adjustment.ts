// The wire schema describes integer arrays. Refine their arity at document,
// revision and draft boundaries before exposing editable channel tuples.
export type AdjustmentChannel = 'rgb' | 'red' | 'green' | 'blue'
export type CurvePoint = [input: number, output: number]
export type Levels = [black: number, gamma100: number, white: number, low: number, high: number]
export type HueRange = 'master' | 'reds' | 'yellows' | 'greens' | 'cyans' | 'blues' | 'magentas'
export type BalanceTone = 'shadows' | 'midtones' | 'highlights'
type Triple = [number, number, number]

type Settings = {
  curves: Record<AdjustmentChannel, CurvePoint[]>
  levels: Record<AdjustmentChannel, Levels>
  hue_saturation: Record<HueRange, Triple>
  brightness_contrast: { brightness: number; contrast: number }
  color_balance: Record<BalanceTone, Triple> & { preserve_luminosity: boolean }
}
export type AdjustmentType = keyof Settings
type ByType = { [K in AdjustmentType]: { type: K; version: 1; settings: Settings[K] } }
export type Adjustment = ByType[AdjustmentType]

const names = {
  curves: '曲线', levels: '色阶', hue_saturation: '色相/饱和度',
  brightness_contrast: '亮度/对比度', color_balance: '色彩平衡',
} satisfies Record<AdjustmentType, string>

export function adjustmentLabel(type: AdjustmentType): string {
  return names[type]
}

function channels<T>(make: () => T) {
  return { rgb: make(), red: make(), green: make(), blue: make() }
}

const defaults: ByType = {
  curves: { type: 'curves', version: 1, settings: channels<CurvePoint[]>(() => [[0, 0], [255, 255]]) },
  levels: { type: 'levels', version: 1, settings: channels<Levels>(() => [0, 100, 255, 0, 255]) },
  hue_saturation: { type: 'hue_saturation', version: 1, settings: {
    master: [0, 0, 0], reds: [0, 0, 0], yellows: [0, 0, 0], greens: [0, 0, 0],
    cyans: [0, 0, 0], blues: [0, 0, 0], magentas: [0, 0, 0],
  } },
  brightness_contrast: { type: 'brightness_contrast', version: 1, settings: { brightness: 0, contrast: 0 } },
  color_balance: { type: 'color_balance', version: 1, settings: {
    shadows: [0, 0, 0], midtones: [0, 0, 0], highlights: [0, 0, 0], preserve_luminosity: true,
  } },
}

export function cloneAdjustment<T extends Adjustment>(value: T): T {
  return structuredClone(value)
}

export function defaultAdjustment<T extends AdjustmentType>(type: T): ByType[T] {
  return cloneAdjustment(defaults[type])
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function validSettings(type: AdjustmentType, key: string, value: unknown): boolean {
  if (type === 'brightness_contrast')
    return key === 'brightness' ? integer(value, -150, 150) : integer(value, -50, 100)
  if (key === 'preserve_luminosity') return typeof value === 'boolean'
  if (!Array.isArray(value)) return false
  if (type === 'curves') {
    let previous = -1
    if (value.length < 2 || value.length > 16) return false
    for (const point of value) {
      if (!Array.isArray(point) || point.length !== 2 || !integer(point[0], previous + 1, 255) ||
          !integer(point[1], 0, 255)) return false
      previous = point[0]
    }
    return value[0][0] === 0 && previous === 255
  }
  if (type === 'levels') {
    return value.length === 5 && integer(value[0], 0, 254) && integer(value[1], 10, 999) &&
      integer(value[2], value[0] + 1, 255) && integer(value[3], 0, 255) && integer(value[4], 0, 255)
  }
  const max = type === 'hue_saturation' ? 180 : 100
  return value.length === 3 && integer(value[0], -max, max) &&
    integer(value[1], -100, 100) && integer(value[2], -100, 100)
}

function knownType(type: unknown): type is AdjustmentType {
  return typeof type === 'string' && Object.hasOwn(defaults, type)
}

export function isAdjustment(value: unknown): value is Adjustment {
  if (!object(value) || value.version !== 1 || Object.keys(value).length !== 3) return false
  const { type, settings } = value
  if (!knownType(type) || !object(settings)) return false
  const keys = Object.keys(defaults[type].settings)
  return Object.keys(settings).length === keys.length &&
    keys.every((key) => Object.hasOwn(settings, key) && validSettings(type, key, settings[key]))
}

// Go may serialize object keys in a different order from the property editor.
export function sameAdjustment(a: Adjustment, b: Adjustment): boolean {
  if (a.type !== b.type) return false
  const left: Record<string, unknown> = a.settings
  const right: Record<string, unknown> = b.settings
  return Object.keys(left).every((key) => JSON.stringify(left[key]) === JSON.stringify(right[key]))
}
