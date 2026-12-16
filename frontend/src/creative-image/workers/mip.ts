// Same alpha-weighted integer rounding as downsample.wgsl. Preview quality
// must not depend on whether the full resolution texture is already resident.
export function downsampleRgbaToMip(
  rgba: Uint8Array,
  width: number,
  height: number,
  mipLevel: number,
): { pixels: Uint8Array; width: number; height: number } {
  let cur = rgba
  let w = width
  let h = height
  for (let m = 0; m < mipLevel; m++) {
    const nw = Math.max(1, Math.ceil(w / 2))
    const nh = Math.max(1, Math.ceil(h / 2))
    const next = new Uint8Array(nw * nh * 4)
    for (let y = 0; y < nh; y++) {
      const sy0 = y * 2
      const sy1 = Math.min(h - 1, sy0 + 1)
      for (let x = 0; x < nw; x++) {
        const sx0 = x * 2
        const sx1 = Math.min(w - 1, sx0 + 1)
        const i00 = (sy0 * w + sx0) * 4
        const i10 = (sy0 * w + sx1) * 4
        const i01 = (sy1 * w + sx0) * 4
        const i11 = (sy1 * w + sx1) * 4
        const o = (y * nw + x) * 4
        const a = cur[i00 + 3]!, b = cur[i10 + 3]!, c = cur[i01 + 3]!, d = cur[i11 + 3]!
        const sum = a + b + c + d
        if (!sum) continue
        next[o + 3] = (sum + 2) >> 2
        if (sum === 1020) {
          for (let k = 0; k < 3; k++) {
            next[o + k] = (cur[i00 + k]! + cur[i10 + k]! + cur[i01 + k]! + cur[i11 + k]! + 2) >> 2
          }
        } else {
          for (let k = 0; k < 3; k++) {
            const rgb = cur[i00 + k]! * a + cur[i10 + k]! * b + cur[i01 + k]! * c + cur[i11 + k]! * d
            next[o + k] = Math.floor((rgb + (sum >> 1)) / sum)
          }
        }
      }
    }
    cur = next
    w = nw
    h = nh
  }
  return { pixels: cur, width: w, height: h }
}

// Opaque R8 coverage has the same 2x2 filter and clamped edges as the R
// channel of the expanded mask. Round at every level, including half ties.
export function downsampleR8ToMip(pixels: Uint8Array, width: number, height: number, mipLevel: number) {
  for (let level = 0; level < mipLevel && (width > 1 || height > 1); level++) {
    const w = (width + 1) >> 1
    const h = (height + 1) >> 1
    const next = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) {
      const top = 2 * y * width
      const bottom = Math.min(2 * y + 1, height - 1) * width
      for (let x = 0; x < w; x++) {
        const left = 2 * x
        const right = Math.min(left + 1, width - 1)
        const a = pixels[top + left]! + pixels[top + right]!
        const b = pixels[bottom + left]! + pixels[bottom + right]!
        next[y * w + x] = (a + b + 2) >> 2
      }
    }
    width = w
    height = h
    pixels = next
  }
  return { pixels, width, height }
}
