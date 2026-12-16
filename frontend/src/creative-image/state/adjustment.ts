import type { components } from '../../api/schema'

// The wire schema describes integer arrays. Refine their arity at document,
// revision and draft boundaries before exposing editable channel tuples.
export type AdjustmentChannel = 'rgb' | 'red' | 'green' | 'blue'
export type CurvePoint = [input: number, output: number]
export type Levels = [black: number, gamma100: number, white: number, low: number, high: number]
export type HueRange = 'master' | 'reds' | 'yellows' | 'greens' | 'cyans' | 'blues' | 'magentas'
export type BalanceTone = 'shadows' | 'midtones' | 'highlights'
type Triple = [number, number, number]

type Wire = components['schemas']['CreativeImageAdjustment']
export type Stop = [position: number, color: number]
export const colorRanges = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas', 'whites', 'neutrals', 'blacks'] as const
type Settings = Omit<{ [A in Wire as A['type']]: A['settings'] },
  'curves' | 'levels' | 'hue_saturation' | 'color_balance' | 'gradient_map'> & {
  gradient_map: { stops: Stop[]; reverse: boolean; dither: boolean }
  curves: Record<AdjustmentChannel, CurvePoint[]>
  levels: Record<AdjustmentChannel, Levels>
  hue_saturation: Record<HueRange, Triple> & { colorize?: Triple }
  color_balance: Record<BalanceTone, Triple> & { preserve_luminosity: boolean }
}
export type AdjustmentType = keyof Settings
type ByType = { [K in AdjustmentType]: { type: K; version: 1; settings: Settings[K] } }
export type Adjustment = ByType[AdjustmentType]

const names = {
  curves: '曲线', levels: '色阶', hue_saturation: '色相/饱和度',
  brightness_contrast: '亮度/对比度', color_balance: '色彩平衡',
  exposure: '曝光度', vibrance: '颜色与自然饱和度', clarity_dehaze: '清晰度/去雾', grain: '颗粒',
  black_white: '黑白', photo_filter: '照片滤镜', channel_mixer: '通道混合器', color_lookup: '颜色查找',
  selective_color: '可选颜色', invert: '反相', posterize: '色调分离', threshold: '阈值', gradient_map: '渐变映射',
} satisfies Record<AdjustmentType, string>

export function adjustmentLabel(type: AdjustmentType): string {
  return names[type]
}

function channels<T>(make: () => T) {
  return { rgb: make(), red: make(), green: make(), blue: make() }
}

const defaults: ByType = {
  exposure: { type: 'exposure', version: 1, settings: { exposure: 0, offset: 0, gamma: 100 } },
  vibrance: { type: 'vibrance', version: 1, settings: { temperature: 0, tint: 0, vibrance: 0, saturation: 0 } },
  clarity_dehaze: { type: 'clarity_dehaze', version: 1, settings: { clarity: 0, dehaze: 0 } },
  grain: { type: 'grain', version: 1, settings: { amount: 0, size: 25, roughness: 50 } },
  black_white: { type: 'black_white', version: 1, settings: { weights: [40,60,40,60,20,80], tint: false, color: 0xb58b58 } },
  photo_filter: { type: 'photo_filter', version: 1, settings: { color: 0xec8a00, density: 25, preserve_luminosity: true } },
  channel_mixer: { type: 'channel_mixer', version: 1, settings: {
    red: [100,0,0,0], green: [0,100,0,0], blue: [0,0,100,0], monochrome: false,
  } },
  color_lookup: { type: 'color_lookup', version: 1, settings: { cube: [], strength: 100 } },
  selective_color: { type: 'selective_color', version: 1, settings: {
    reds: [0,0,0,0], yellows: [0,0,0,0], greens: [0,0,0,0], cyans: [0,0,0,0], blues: [0,0,0,0],
    magentas: [0,0,0,0], whites: [0,0,0,0], neutrals: [0,0,0,0], blacks: [0,0,0,0], absolute: false,
  } },
  invert: { type: 'invert', version: 1, settings: {} },
  posterize: { type: 'posterize', version: 1, settings: { levels: 4 } },
  threshold: { type: 'threshold', version: 1, settings: { level: 128 } },
  gradient_map: { type: 'gradient_map', version: 1, settings: { stops: [[0,0],[100,0xffffff]], reverse: false, dither: false } },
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
  if (key === 'colorize') return Array.isArray(value) && value.length === 3 &&
    integer(value[0],0,359) && integer(value[1],0,100) && integer(value[2],-100,100)
  if (typeof (defaults[type].settings as Record<string, unknown>)[key] === 'boolean')
    return typeof value === 'boolean'
  if (type === 'brightness_contrast' && key === 'brightness') return integer(value, -150, 150)
  if (type === 'brightness_contrast' && key === 'contrast') return integer(value, -50, 100)
  if (type === 'exposure') {
    if (key === 'gamma') return integer(value, 1, 999)
    return key === 'offset' ? integer(value, -5000, 5000) : integer(value, -2000, 2000)
  }
  if (key === 'color') return integer(value, 0, 0xffffff)
  if (key === 'sharpness' || key === 'masking' || key === 'strength' || key === 'density' || type === 'grain') return integer(value, 0, 100)
  if (type === 'posterize' || type === 'threshold') return integer(value, type === 'posterize' ? 2 : 1, 255)
  if (type === 'brightness_contrast' || type === 'clarity_dehaze' || type === 'vibrance') return integer(value, -100, 100)
  if (!Array.isArray(value)) return false
  if (type === 'color_lookup') return (value.length === 0 || value.length === 4913) && value.every(x => integer(x, 0, 0xffffff))
  if (type === 'black_white') return value.length === 6 && value.every(x => integer(x, -200, 300))
  if (type === 'channel_mixer' || type === 'selective_color') {
    const limit = type === 'channel_mixer' ? 200 : 100
    return value.length === 4 && value.every(x => integer(x, -limit, limit))
  }
  if (type === 'curves' || type === 'gradient_map') {
    const end = type === 'curves' ? 255 : 100
    let previous = -1
    if (value.length < 2 || value.length > 16) return false
    for (const point of value) {
      if (!Array.isArray(point) || point.length !== 2 || !integer(point[0], previous + 1, end) ||
          !integer(point[1], 0, type === 'curves' ? 255 : 0xffffff)) return false
      previous = point[0]
    }
    return type === 'gradient_map' || (value[0][0] === 0 && previous === end)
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
  const required = defaults[type].settings
  const optional = type === 'brightness_contrast' ? ['temperature','saturation','tint']
    : type === 'clarity_dehaze' ? ['sharpness','masking']
    : type === 'hue_saturation' ? ['colorize'] : type === 'channel_mixer' ? ['gray'] : []
  return Object.keys(required).every(key => Object.hasOwn(settings, key)) &&
    Object.keys(settings).every(key => (Object.hasOwn(required, key) || optional.includes(key)) &&
      validSettings(type, key, settings[key]))
}

// Go may serialize object keys in a different order from the property editor.
export function sameAdjustment(a: Adjustment, b: Adjustment): boolean {
  if (a.type !== b.type || Object.keys(a.settings).length !== Object.keys(b.settings).length) return false
  const left: Record<string, unknown> = a.settings
  const right: Record<string, unknown> = b.settings
  return Object.keys(left).every((key) => JSON.stringify(left[key]) === JSON.stringify(right[key]))
}

export function extendedAdjustment(a: Adjustment): boolean {
  switch (a.type) {
    case 'curves': case 'levels': case 'color_balance': return false
    case 'brightness_contrast': return Object.keys(a.settings).length > 2
    case 'hue_saturation': return a.settings.colorize !== undefined
    default: return true
  }
}
