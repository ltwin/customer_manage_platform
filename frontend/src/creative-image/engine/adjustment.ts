import type { Adjustment, AdjustmentChannel, CurvePoint, Levels } from '../state/adjustment.ts'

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

// Binding 5 is immutable for the lifetime of a command. A tonal operator
// stores an RGB table. Cross-channel operators use only 7 or 3 texels, with
// exact integer components encoded as bytes and decoded in composite.wgsl.
export function encodeAdjustment(value: Adjustment) {
  const rgb = ['red', 'green', 'blue'] as const
  switch (value.type) {
    case 'curves':
      return { operation: 4, data: lut(curveSampler(value.settings.rgb), rgb.map(c => curveSampler(value.settings[c]))) }
    case 'levels':
      return { operation: 4, data: lut(levelsSampler(value.settings.rgb), rgb.map(c => levelsSampler(value.settings[c]))) }
    case 'brightness_contrast':
      return { operation: 4, data: lut(brightnessSampler(value.settings.brightness, value.settings.contrast)) }
    case 'hue_saturation': {
      const ranges = ['master', 'reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const
      const data = new Uint8Array(4 * ranges.length)
      ranges.forEach((range, i) => {
        const [h, s, l] = value.settings[range]
        data.set([(h + 180) & 255, (h + 180) >> 8, s + 100, l + 100], 4 * i)
      })
      return { operation: 5, data }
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
