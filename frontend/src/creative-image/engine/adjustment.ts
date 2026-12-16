import { colorRanges, type Adjustment, type AdjustmentChannel, type CurvePoint, type Levels, type Stop } from '../state/adjustment.ts'

export type AdjustmentHistogram = Record<AdjustmentChannel, Uint32Array>

const clampByte = (x: number) => Math.max(0, Math.min(255, x))

// Natural cubic spline. Eliminate the tridiagonal system once, then evaluate
// at fractional inputs too: composing master and channel must round only once.
export function curveSampler(points: readonly CurvePoint[]): (input: number) => number {
  const n = points.length
  const upper = new Float64Array(n)
  const moments = new Float64Array(n)
  for (let i = 1; i < n - 1; i++) {
    const [x, y] = points[i]
    const [x0, y0] = points[i - 1]
    const [x1, y1] = points[i + 1]
    const left = x - x0, right = x1 - x
    const pivot = 2 * (left + right) - left * upper[i - 1]
    const rhs = 6 * ((y1 - y) / right - (y - y0) / left)
    upper[i] = right / pivot
    moments[i] = (rhs - left * moments[i - 1]) / pivot
  }
  for (let i = n - 2; i > 0; i--) moments[i] -= upper[i] * moments[i + 1]
  return (input) => {
    let i = 0
    while (i < n - 2 && points[i + 1][0] < input) i++
    const [x, y] = points[i], [nextX, nextY] = points[i + 1]
    const h = nextX - x, t = (clampByte(input) - x) / h, u = 1 - t
    return clampByte(y + t * (nextY - y) +
      (u * (u * u - 1) * moments[i] + t * (t * t - 1) * moments[i + 1]) * h * h / 6)
  }
}

function levelsSampler([black, gamma, white, low, high]: Levels) {
  return (input: number) => {
    const t = Math.min(1, Math.max(0, (input - black) / (white - black)))
    return low + (high - low) * Math.pow(t, 100 / gamma)
  }
}

// Version 1: a two-stop exposure exponent in either direction followed by a
// symmetric power curve. Peak contrast squares each half; -50 uses sqrt.
function brightnessSampler(brightness: number, contrast: number) {
  const exposure = 2 ** (-brightness / 75)
  const power = 2 ** (contrast / (contrast < 0 ? 50 : 100))
  return (input: number) => {
    const x = (input / 255) ** exposure
    return 255 * (x < 0.5 ? 0.5 * (2 * x) ** power : 1 - 0.5 * (2 * (1 - x)) ** power)
  }
}

type ByteSampler = (input: number) => number

function lut(master: ByteSampler, channels?: ByteSampler[]) {
  const data = new Uint8Array(256 * 4)
  for (let i = 0; i < 256; i++) {
    const value = master(i)
    for (let c = 0; c < 3; c++) data[4 * i + c] = Math.round(channels ? channels[c](value) : value)
    data[4 * i + 3] = 255
  }
  return data
}

function packedSigned(values: number[]) {
  return values.flatMap(n => [(n + 200) & 255, (n + 200) >> 8])
}

function rgbBytes(color: number) {
  return [color >> 16, (color >> 8) & 255, color & 255]
}

export function gradientColor(stops: Stop[], x: number) {
  if (x <= stops[0][0]) return stops[0][1]
  const last = stops[stops.length-1]
  if (x >= last[0]) return last[1]
  let i = 0
  while (i < stops.length - 2 && stops[i+1][0] < x) i++
  const [a, low] = stops[i], [b, high] = stops[i+1]
  const t = (x - a) / (b - a)
  const end = rgbBytes(high)
  return rgbBytes(low).reduce((c, v, k) => c * 256 + Math.round(v + t * (end[k] - v)), 0)
}

// One identity per immutable cube. Compare contents only on first use of
// a new array (including structured clones). Bounded interning avoids hash
// collisions and keeps large arrays out of per-frame signatures.
const cubeIDs = new WeakMap<number[], number>()
const recentCubes = new Map<number, WeakRef<number[]>>()
let nextCubeID = 0
function cubeID(cube: number[]) {
  const known = cubeIDs.get(cube)
  if (known !== undefined) return known
  let id = 0
  for (const [key, ref] of recentCubes) {
    const prior = ref.deref()
    if (!prior) recentCubes.delete(key)
    else if (prior.length === cube.length && prior.every((v,i) => v === cube[i])) {
      id = key
      break
    }
  }
  if (!id) id = ++nextCubeID
  cubeIDs.set(cube, id)
  recentCubes.delete(id)
  recentCubes.set(id, new WeakRef(cube))
  if (recentCubes.size > 32) recentCubes.delete(recentCubes.keys().next().value!)
  return id
}

export function adjustmentKey(value?: Adjustment, textureOnly = false): string {
  if (!value) return ''
  if (value.type !== 'color_lookup') return JSON.stringify(value)
  return 'cube:' + cubeID(value.settings.cube) + (textureOnly ? '' : ':' + value.settings.strength)
}

// Binding 5 is immutable for the lifetime of a command. The operation codes
// and byte layouts are decoded in composite.wgsl.
export function encodeAdjustment(value: Adjustment) {
  const rgb = ['red', 'green', 'blue'] as const
  switch (value.type) {
    case 'curves':
      return { operation: 4, data: lut(curveSampler(value.settings.rgb), rgb.map(c => curveSampler(value.settings[c]))) }
    case 'levels':
      return { operation: 4, data: lut(levelsSampler(value.settings.rgb), rgb.map(c => levelsSampler(value.settings[c]))) }
    case 'invert': return { operation: 4, data: lut(x => 255 - x) }
    case 'posterize': {
      const steps = value.settings.levels - 1
      return { operation: 4, data: lut(x => Math.round(x * steps / 255) * 255 / steps) }
    }
    case 'exposure': {
      const { exposure, offset, gamma } = value.settings
      return { operation: 4, data: lut(x => {
        const src = x / 255
        const linear = src <= 0.04045 ? src / 12.92 : ((src + 0.055) / 1.055) ** 2.4
        const result = Math.max(0, Math.min(1, linear * 2 ** (exposure / 100) + offset / 10000)) ** (100 / gamma)
        return clampByte(255 * (result <= 0.0031308 ? 12.92 * result : 1.055 * result ** (1 / 2.4) - 0.055))
      }) }
    }
    case 'brightness_contrast':
    case 'vibrance': {
      const { temperature = 0, tint = 0, saturation = 0 } = value.settings
      const tonal = value.type === 'brightness_contrast'
        ? brightnessSampler(value.settings.brightness, value.settings.contrast) : (x: number) => x
      const vibrance = value.type === 'vibrance' ? value.settings.vibrance : 0
      const data = lut(tonal)
      if (!temperature && !tint && !saturation && !vibrance) return { operation: 4, data }
      // Reuse four spare alpha bytes so tonal and white balance share a single pass.
      ;[temperature,tint,saturation,vibrance].forEach((n,i) => { data[i*4+3] = n + 100 })
      return { operation: 7, data }
    }
    case 'selective_color': {
      const data = new Uint8Array(40)
      colorRanges.forEach((range,i) => data.set(value.settings[range].map(x => x + 100), 4*i))
      data[36] = Number(value.settings.absolute)
      return { operation: 8, data }
    }
    case 'gradient_map': {
      const { stops, reverse, dither } = value.settings
      const data = new Uint8Array(1024)
      for (let i=0; i<256; i++) {
        data.set([...rgbBytes(gradientColor(stops, (reverse ? 255-i : i)*100/255)), Number(dither)], i*4)
      }
      return { operation: 9, data }
    }
    case 'threshold': return { operation: 10, data: Uint8Array.of(value.settings.level,0,0,0) }
    case 'photo_filter': {
      const { color, density, preserve_luminosity } = value.settings
      return { operation: 11, data: Uint8Array.of(...rgbBytes(color),density,Number(preserve_luminosity),0,0,0) }
    }
    case 'black_white': {
      const { weights, tint, color } = value.settings
      return { operation: 12, data: Uint8Array.of(...packedSigned(weights),...rgbBytes(color),Number(tint)) }
    }
    case 'channel_mixer': {
      const { red, green, blue, monochrome, gray = red } = value.settings
      return { operation: 13, data: Uint8Array.of(...packedSigned([...(monochrome ? gray : red),...green,...blue]),Number(monochrome),0,0,0) }
    }
    case 'grain': {
      const { amount, size, roughness } = value.settings
      return { operation: 14, data: Uint8Array.of(amount,size,roughness,0) }
    }
    case 'clarity_dehaze': {
      const { clarity, dehaze, sharpness = 0, masking = 0 } = value.settings
      return { operation: 15, data: Uint8Array.of(clarity+100,dehaze+100,sharpness,masking) }
    }
    case 'color_lookup': {
      const { cube } = value.settings
      if (!cube.length) return { operation: 4, data: lut(x => x) }
      const data = new Uint8Array(cube.length*4)
      cube.forEach((c,i) => data.set([...rgbBytes(c),255],i*4))
      return { operation: 16, data }
    }
    case 'hue_saturation': {
      const ranges = ['master', 'reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const
      const data = new Uint8Array(4 * ranges.length)
      ranges.forEach((range, i) => {
        const [h, s, l] = range === 'master' && value.settings.colorize ? value.settings.colorize : value.settings[range]
        data.set([(h + 180) & 255, (h + 180) >> 8, s + 100, l + 100], 4 * i)
      })
      return { operation: value.settings.colorize ? 17 : 5, data }
    }
    case 'color_balance': {
      const data = new Uint8Array(12)
      const tones = ['shadows', 'midtones', 'highlights'] as const
      tones.forEach((tone, i) => {
        const [r, g, b] = value.settings[tone]
        data.set([r + 100, g + 100, b + 100, value.settings.preserve_luminosity ? 255 : 0], 4 * i)
      })
      return { operation: 6, data }
    }
  }
}
