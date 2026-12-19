// Camera-space normals encode right and up, regardless of which lamps are on.
// Vote only on paired, opposing silhouette edges. Flat, cropped, fragmentary
// or inconsistent data must not silently change handedness.
export type AxisCheck = { sign: 'keep' | 'reverse' | 'unknown'; pairs: number; agreement: number }
export type Orientation = { x: AxisCheck; y: AxisCheck }
export type Axes = { flipX: boolean; flipY: boolean }

export function checkOrientation(
  rgba: Uint8ClampedArray,
  mask: Uint8ClampedArray,
  w: number,
  h: number,
): Orientation {
  if (rgba.length !== mask.length || mask.length !== w * h * 4) throw Error('法线和轮廓不匹配')
  function axis(vertical: boolean): AxisCheck {
    const span = vertical ? h : w,
      lines = vertical ? w : h
    const step = vertical ? 4 * w : 4
    const band = Math.max(2, Math.round(span * 0.008))
    let positive = 0,
      negative = 0,
      eligible = 0
    for (let row = 0; row < lines; row++) {
      const start = (vertical ? row : row * w) * 4
      let l = 0,
        r = span - 1
      while (l < r && mask[start + l * step + 3] < 150) l++
      while (r > l && mask[start + r * step + 3] < 150) r--
      if (r - l < Math.max(band * 3, span * 0.09)) continue
      eligible++
      const slope = (edge: number, direction: number) => {
        let sum = 0,
          count = 0
        for (let k = 0; k < band; k++) {
          const i = start + (edge + k * direction) * step
          if (mask[i + 3] < 150 || rgba[i + 3] < 150 || rgba[i + 2] < 118) continue
          const length = Math.hypot(rgba[i] - 128, rgba[i + 1] - 128, rgba[i + 2] - 128)
          if (length < 80 || length > 175) continue
          sum += vertical ? 128 - rgba[i + 1] : rgba[i] - 128
          count++
        }
        return count >= band / 2 ? sum / count : 0
      }
      const a = slope(l, 1),
        b = slope(r, -1)
      if (a < -24 && b > 24) positive++
      if (a > 24 && b < -24) negative++
    }
    const pairs = positive + negative
    const agreement = pairs ? Math.max(positive, negative) / pairs : 0
    const clear = pairs >= Math.max(16, lines * 0.1, eligible * 0.28) && agreement >= 0.84
    return { sign: clear ? (negative > positive ? 'reverse' : 'keep') : 'unknown', pairs, agreement }
  }
  return { x: axis(false), y: axis(true) }
}
export function recommendedAxes(check?: Orientation): Axes {
  return { flipX: check?.x.sign === 'reverse', flipY: check?.y.sign === 'reverse' }
}
export function axisSummary(check?: Orientation) {
  if (!check) return '方向未检测'
  const text = { reverse: '建议翻转', keep: '方向一致', unknown: '待核对' }
  return 'X ' + text[check.x.sign] + ' · Y ' + text[check.y.sign]
}
