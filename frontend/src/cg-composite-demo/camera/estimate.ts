import { loadDemoImage } from '../vfxCompositeMath.ts'
import { type Exif, type Signals } from './match.ts'

// Read just the focal-length tags before the plate is converted to PNG.
// JPEG APP1, WebP EXIF and PNG eXIf chunks all carry a TIFF header.
export function lensTags(bytes: ArrayBuffer): Exif {
  const view = new DataView(bytes)
  const u8 = (i: number) => view.getUint8(i)
  let start = 0
  try {
    if (view.getUint16(0) === 0xffd8) {
      let o = 2
      while (o + 10 < view.byteLength && u8(o) === 255) {
        const marker = u8(o + 1),
          length = view.getUint16(o + 2)
        if (marker === 225 && view.getUint32(o + 4) === 0x45786966) {
          start = o + 10
          break
        }
        if (marker === 218 || length < 2) return {}
        o += 2 + length
      }
    } else if (view.getUint32(0) === 0x89504e47) {
      for (let o = 8; o + 8 < view.byteLength; o += 12 + view.getUint32(o)) {
        if (view.getUint32(o + 4) === 0x65584966) {
          start = o + 8
          break
        }
      }
    } else if (view.getUint32(0) === 0x52494646) {
      for (let o = 12; o + 8 < view.byteLength; ) {
        if (view.getUint32(o) === 0x45584946) {
          start = o + 8 + (view.getUint32(o + 8) === 0x45786966 ? 6 : 0)
          break
        }
        const n = view.getUint32(o + 4, true)
        o += 8 + n + (n % 2)
      }
    }
    const le = view.getUint16(start) === 0x4949
    const short = (i: number) => view.getUint16(start + i, le)
    const long = (i: number) => view.getUint32(start + i, le)
    if ((!le && short(0) !== 0x4d4d) || short(2) !== 42) return {}
    function tag(dir: number, key: number, kind: number) {
      for (let i = 0, n = Math.min(1024, short(dir)); i < n; i++) {
        const off = dir + 2 + i * 12
        if (short(off) !== key || short(off + 2) !== kind || long(off + 4) !== 1) continue
        const p = long(off + 8)
        return kind === 5 ? long(p) / long(p + 4) : kind === 3 ? short(off + 8) : p
      }
    }
    const dir = tag(long(4), 0x8769, 4)
    if (!dir) return {}
    const focal = tag(dir, 0x920a, 5),
      equivalent = tag(dir, 0xa405, 3)
    return {
      ...(focal && focal >= 1 && focal <= 800 ? { focal } : {}),
      ...(equivalent && equivalent >= 8 && equivalent <= 800 ? { equivalent } : {}),
    }
  } catch {
    return {}
  }
}

// Fallback for hosts without Vision. Vote on strong image gradients modulo
// 90°. A broad peak, blank plate or weak support cannot establish gravity.
export function edgeRoll(rgba: Uint8ClampedArray, w: number, h: number) {
  const bins = new Float64Array(90)
  const lum = (i: number) => rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114
  let sum = 0,
    count = 0
  for (let y = 2; y < h - 2; y += 2)
    for (let x = 2; x < w - 2; x += 2) {
      const i = 4 * (y * w + x),
        v = w * 4
      const dx = lum(i + 8) - lum(i - 8),
        dy = lum(i + v * 2) - lum(i - v * 2)
      const length = Math.hypot(dx, dy)
      if (length < 45) continue
      const angle = Math.round((Math.atan2(dy, dx) * 180) / Math.PI)
      bins[(angle + 180) % 90] += length
      sum += length
      count++
    }
  let peak = 0,
    angle = 0
  for (let i = 0; i < 90; i++) {
    let score = 0
    for (let j = -3; j <= 3; j++) score += (bins[(i + j + 90) % 90] * (4 - Math.abs(j))) / 4
    if (score > peak) {
      peak = score
      angle = i
    }
  }
  return count > Math.max(75, w * h * 0.001) && peak > sum * 0.115 ? (angle > 45 ? angle - 90 : angle) : undefined
}

export async function previewPlate(url: string) {
  const img = await loadDemoImage(url)
  const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight))
  const c = document.createElement('canvas')
  c.width = Math.round(img.naturalWidth * scale)
  c.height = Math.round(img.naturalHeight * scale)
  const ctx = c.getContext('2d')!
  ctx.drawImage(img, 0, 0, c.width, c.height)
  return {
    image: c.toDataURL('image/jpeg', 0.87),
    edge: edgeRoll(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height),
  }
}
export async function detect(image: string, signal: AbortSignal): Promise<Signals> {
  const res = await fetch('/__cg-demo/camera/local', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image }),
    signal,
  })
  return res.ok ? await res.json() : {}
}

// A steeply tilted frame can be outside the horizon detector's range. Probe
// a levelled crop at several candidate angles and map only the residual
// angle back. Body points always come from the uncropped, original plate.
export async function localSignals(image: string, signal: AbortSignal) {
  const first = await detect(image, signal)
  if (first.angle !== undefined || !first.people) return first
  const img = await loadDemoImage(image)
  const { naturalWidth: w, naturalHeight: h } = img
  const c = document.createElement('canvas')
  c.width = Math.round(w * 0.72)
  c.height = Math.round(h * 0.72)
  const ctx = c.getContext('2d')!
  const person = first.people[0]
  const ankles = person?.ankles
  const guess =
    person && ankles?.length
      ? (Math.atan2(
          (person.nose.x - ankles.reduce((a, b) => a + b.x, 0) / ankles.length) * w,
          (ankles[0].y - person.nose.y) * h,
        ) *
          180) /
        Math.PI
      : 0
  const probes = [12, -12, 24, -24, 36, -36, 48, -48].sort((a, b) => Math.abs(guess - a) - Math.abs(guess - b))
  const hits: number[] = []
  for (const a of probes) {
    signal.throwIfAborted()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#808080'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.translate(c.width / 2, c.height / 2)
    ctx.rotate((-a * Math.PI) / 180)
    ctx.drawImage(img, -w / 2, -h / 2)
    const result = await detect(c.toDataURL('image/jpeg', 0.87), signal)
    if (result.angle === undefined) continue
    const tilt = a + result.angle
    const near = hits.find((v) => Math.abs(v - tilt) < 4)
    if (near !== undefined) return { ...first, angle: (near + tilt) / 2 }
    hits.push(tilt)
  }
  const plausible = hits.filter((v) => Math.abs(v - guess) < 16)
  if (person && plausible.length === 1) return { ...first, angle: plausible[0] }
  return first
}
