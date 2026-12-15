import type { IntRect } from '../engine/geometry.ts'

export const SAMPLE_SIZES = [1, 3, 5, 11, 31, 51, 101] as const
export type SampleSize = typeof SAMPLE_SIZES[number]

export function sampleBounds(x: number, y: number, size: SampleSize, canvas: { width: number; height: number }): IntRect | null {
  x = Math.floor(x)
  y = Math.floor(y)
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null
  const r = (size - 1) / 2
  const left = Math.max(0, x - r), top = Math.max(0, y - r)
  return { x: left, y: top, width: Math.min(canvas.width, x + r + 1) - left, height: Math.min(canvas.height, y + r + 1) - top }
}

const byte = (value: number) => Math.round(value).toString(16).padStart(2, '0')

// Straight sRGB input. Hidden RGB must not darken a sample across a transparent edge.
export function averageColor(rgba: Uint8Array) {
  let r = 0, g = 0, b = 0, weight = 0
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i+3]
    r += rgba[i] * a
    g += rgba[i+1] * a
    b += rgba[i+2] * a
    weight += a
  }
  return weight ? '#' + byte(r / weight) + byte(g / weight) + byte(b / weight) : null
}

// A sparse mask extends beyond its stored rectangle with its configured default.
export async function averageMask(
  area: IntRect, fill: number, edge: number,
  read: (tx: number, ty: number) => Promise<{ pixels: Uint8Array; width: number; height: number } | undefined>,
) {
  const count = area.width * area.height
  const right = area.x + area.width, bottom = area.y + area.height
  let sum = fill * count
  for (let y = Math.max(0, Math.floor(area.y / edge)) * edge; y < bottom; y += edge) {
    for (let x = Math.max(0, Math.floor(area.x / edge)) * edge; x < right; x += edge) {
      const tile = await read(x / edge, y / edge)
      if (!tile) continue
      for (let row = Math.max(y, area.y); row < Math.min(bottom, y + tile.height); row++) {
        let i = (row - y) * tile.width + Math.max(0, area.x - x)
        for (let col = Math.max(x, area.x); col < Math.min(right, x + tile.width); col++) sum += tile.pixels[i++] - fill
      }
    }
  }
  return '#' + byte(sum / count).repeat(3)
}
