import type { IntRect } from '../engine/geometry.ts'

// Half-open document bounds. Pixel centres, including partially covered
// pixels, carry their actual coverage. Keep only the running moments.
export class CoverageMeter {
  private left = Infinity
  private top = Infinity
  private right = -Infinity
  private bottom = -Infinity
  private weight = 0
  private xSum = 0
  private ySum = 0

  private include(x: number, y: number, w: number, h: number, weight: number, cx: number) {
    if (!weight) return
    this.left = Math.min(this.left, x)
    this.top = Math.min(this.top, y)
    this.right = Math.max(this.right, x + w)
    this.bottom = Math.max(this.bottom, y + h)
    this.xSum += cx
    this.ySum += (y + h / 2) * weight
    this.weight += weight
  }

  add({ x, y, width, height }: IntRect, data: number | Uint8Array, rowWidth = width, stride = 1, channel = 0) {
    if (typeof data === 'number') {
      const weight = data * width * height
      this.include(x, y, width, height, weight, weight * (x + width / 2))
      return
    }
    for (let j = 0; j < height; j++) {
      let first = width, last = 0, sum = 0, moment = 0
      for (let i = 0, at = j * rowWidth * stride + channel; i < width; i++, at += stride) {
        const a = data[at]
        if (!a) continue
        if (!sum) first = i
        last = i
        sum += a
        moment += i * a
      }
      if (sum) this.include(x + first, y + j, last - first + 1, 1, sum, moment + (x + .5) * sum)
    }
  }

  summary() {
    if (!this.weight) return { empty: true }
    const bounds = { x: this.left, y: this.top, width: this.right - this.left, height: this.bottom - this.top }
    return { empty: false, bounds, centroid: { x: this.xSum / this.weight, y: this.ySum / this.weight } }
  }
}
