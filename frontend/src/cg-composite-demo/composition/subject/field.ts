import { newCanvas } from '../../shotImages.ts'
import { defaultShape, unit, type Volume } from './types.ts'

export type Silhouette = {
  width: number
  height: number
  solid: Uint8Array
  distance: Float32Array
  radius: number
  coverage: number
}

// Two chamfer sweeps on a padded grid. Distance includes the perimeter of the
// cutout and inner contours. No assumption about the number or kind of objects.
export function silhouette(rgba: Uint8ClampedArray, width: number, height: number): Silhouette {
  if (width < 1 || height < 1 || rgba.length !== width * height * 4) throw Error('轮廓尺寸无效')
  const solid = new Uint8Array(width * height),
    distance = new Float32Array(width * height)
  const stride = width + 2
  const padded = new Float32Array(stride * (height + 2))
  let maxAlpha = 0
  for (let i = 3; i < rgba.length && maxAlpha < 128; i += 4) maxAlpha = Math.max(maxAlpha, rgba[i])
  const threshold = Math.max(1, Math.min(64, Math.round(maxAlpha * 0.5)))
  let count = 0
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const k = y * width + x
      if (rgba[k * 4 + 3] < threshold) continue
      solid[k] = 1
      count++
      padded[(y + 1) * stride + x + 1] = Infinity
    }
  if (!count) throw Error('没有可用的实心轮廓，请补画蒙版或使用平面投影')
  for (let y = 1; y <= height; y++)
    for (let x = 1; x <= width; x++) {
      const i = y * stride + x
      if (padded[i])
        padded[i] = Math.min(
          padded[i - 1] + 1,
          padded[i - stride] + 1,
          Math.min(padded[i - stride - 1], padded[i - stride + 1]) + Math.SQRT2,
        )
    }
  let radius = 0
  for (let y = height; y >= 1; y--)
    for (let x = width; x >= 1; x--) {
      const i = y * stride + x
      if (!padded[i]) continue
      padded[i] = Math.min(
        padded[i],
        padded[i + 1] + 1,
        padded[i + stride] + 1,
        Math.min(padded[i + stride - 1], padded[i + stride + 1]) + Math.SQRT2,
      )
      const d = padded[i] - 0.5
      distance[(y - 1) * width + x - 1] = d
      radius = Math.max(radius, d)
    }
  return { width, height, solid, distance, radius, coverage: count / solid.length }
}

const fields = new WeakMap<HTMLCanvasElement, Map<number, Silhouette>>()
export function readSilhouette(pixels: HTMLCanvasElement, side = 144) {
  let cache = fields.get(pixels)
  if (!cache) {
    cache = new Map()
    fields.set(pixels, cache)
  }
  const known = cache.get(side)
  if (known) return known
  const ratio = side / Math.max(pixels.width, pixels.height)
  const width = Math.max(1, Math.round(pixels.width * ratio)),
    height = Math.max(1, Math.round(pixels.height * ratio))
  const c = newCanvas(width, height)
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(pixels, 0, 0, width, height)
  const result = silhouette(ctx.getImageData(0, 0, width, height).data, width, height)
  cache.set(side, result)
  return result
}

export function fitVolume(mask: Silhouette): Volume {
  const short = Math.min(mask.width, mask.height)
  // A narrow attachment should not inflate to the full width of an outstretched
  // silhouette. Use the largest inscribed disc as a first estimate of bulk.
  const depth = Math.max(0.075, Math.min(1, ((mask.radius + 0.5) * 2) / short)) * 0.86
  return { ...defaultShape, depth: Math.round(depth * 100) / 100, pins: [] }
}

// Values are fractions of the short edge. The same field drives the closed
// caster and the optional local normals, including every user control point.
export function reliefField(mask: Silhouette, shape: Volume) {
  const { width: w, height: h, distance, radius } = mask
  const front = new Float32Array(w * h),
    back = new Float32Array(w * h)
  const { depth, roundness, shift } = shape
  for (let i = 0; i < distance.length; i++) {
    const d = distance[i]
    if (!d) continue
    const t = unit(d / radius)
    const round = Math.sqrt(t * (2 - t))
    const half = 0.5 * depth * (1 - roundness * (1 - round))
    front[i] = depth * shift + half
    back[i] = depth * shift - half
  }
  for (const pin of shape.pins) {
    const u = w * pin.x - 0.5,
      v = h * pin.y - 0.5,
      r = Math.max(0.5, Math.max(w, h) * pin.radius)
    for (let y = Math.max(0, Math.ceil(v - r)); y <= Math.min(h - 1, Math.floor(v + r)); y++)
      for (let x = Math.max(0, Math.ceil(u - r)); x <= Math.min(w - 1, Math.floor(u + r)); x++) {
        const i = y * w + x
        if (!distance[i]) continue
        const t = unit(1 - ((x - u) ** 2 + (y - v) ** 2) / (r * r))
        if (!t) continue
        const influence = t * t * (3 - 2 * t)
        const z = (front[i] + back[i]) * 0.5 + influence * pin.shift * depth
        const size = Math.min(
          1.5,
          Math.max(0.0001, (front[i] - back[i]) * 0.5 * (1 + influence * (pin.depth - 1))),
        )
        front[i] = z + size
        back[i] = z - size
      }
  }
  return { front, back }
}

// Smooth only within the matte. A second, outside sample of zero keeps the
// silhouette curved without adding photograph colours to the data channel.
export function fieldNormals(mask: Silhouette, shape: Volume) {
  const { width: w, height: h, solid } = mask
  let { front } = reliefField(mask, shape)
  const radius = Math.max(1, Math.round(Math.max(w, h) * 0.008))
  for (const axis of [0, 1, 0, 1]) {
    const smooth = new Float32Array(w * h)
    const span = axis ? w : h,
      count = axis ? h : w
    for (let row = 0; row < count; row++) {
      const base = axis ? row * w : row,
        step = axis ? 1 : w
      let sum = 0,
        n = 0
      for (let a = -radius; a < span; a++) {
        if (a + radius < span) {
          const index = base + (a + radius) * step
          sum += front[index]
          n += solid[index]
        }
        if (a - radius - 1 >= 0) {
          const index = base + (a - radius - 1) * step
          sum -= front[index]
          n -= solid[index]
        }
        const i = base + a * step
        if (a >= 0 && solid[i] && n) smooth[i] = sum / n
      }
    }
    front = smooth
  }
  const out = new Uint8ClampedArray(w * h * 4)
  const scale = 0.5 * Math.min(w, h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        k = i * 4
      if (!solid[i]) {
        out[k] = out[k + 1] = 128
        out[k + 2] = 255
        out[k + 3] = 255
        continue
      }
      const slope = (a: number, b: number) => {
        if (a < 0 || !solid[a]) return shape.roundness > 0 ? -2.6 : 0
        if (b < 0 || !solid[b]) return shape.roundness > 0 ? 2.6 : 0
        return (front[a] - front[b]) * scale
      }
      const nx = slope(x ? i - 1 : -1, x + 1 < w ? i + 1 : -1)
      const ny = slope(y + 1 < h ? i + w : -1, y ? i - w : -1)
      const len = Math.hypot(nx, ny, 1)
      out[k] = 127.5 * (1 + nx / len)
      out[k + 1] = 127.5 * (1 + ny / len)
      out[k + 2] = 127.5 * (1 + 1 / len)
      out[k + 3] = 255
    }
  return out
}
