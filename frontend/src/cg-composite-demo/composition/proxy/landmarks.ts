import type { Area } from '../../shot.ts'
import type { Part, Handle } from './model.ts'
import { checkPart, pinSpace } from './edit.ts'
import { mappedPoints, footprint } from './match.ts'
import { newCanvas } from '../../shotImages.ts'
import type { ElementImage } from '../document.ts'

export type Pair = [number, number, number, number]
const kernel = (r: number) => (r >= 1 ? 0 : (1 - r) ** 2 * (1 + 2 * r))

// Solve all handles together. Independent drags double the displacement
// where brush footprints overlap. Fixed points constrain the same field.
export function registerPairs(p: Part, b: Area, pairs: Pair[], radius = 0.18): Part {
  checkPart(p)
  if (!pairs.length || pairs.length > 32 || !Number.isFinite(radius) || radius < 0.02 || radius > 1)
    throw Error('请提供 1 到 32 对特征点与有效范围')
  const a = p.bounds,
    unit = Math.max(a.width, a.height)
  const dist = (x: number, y: number, u: number, v: number) =>
    Math.hypot((x - u) * a.width, (y - v) * a.height) / unit
  const free = (x: number, y: number) =>
    p.pins.reduce((f, k) => (k.fixed ? Math.min(f, 1 - kernel(dist(x, y, k.x, k.y) / k.radius)) : f), 1)
  const nodes: Handle[] = pairs.map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 4 || pair.some((v) => !Number.isFinite(v) || v < 0 || v > 1))
      throw Error('特征点需要四个 0 到 1 的坐标值')
    const [x, y, u, v] = pair
    const from = pinSpace({ x, y }, b, a),
      to = pinSpace({ x: u, y: v }, b, a)
    let at = from
    // Existing artist pins move the apparent point. Invert their field
    // before appending new constraints. Never overwrite those pins.
    for (let i = 0; i < 14 && p.pins.length; i++) {
      let dx = 0,
        dy = 0
      const f = free(at.x, at.y)
      for (const k of p.pins)
        if (!k.fixed) {
          const t = kernel(dist(at.x, at.y, k.x, k.y) / k.radius) * f
          dx += k.dx * t
          dy += k.dy * t
        }
      const next = { x: from.x - dx, y: from.y - dy }
      if (dist(next.x, next.y, at.x, at.y) < 1e-6) break
      if (i === 13) throw Error('附近已有较强变形，请调整原有控制点')
      at = next
    }
    return {
      ...at,
      dx: to.x - from.x,
      dy: to.y - from.y,
      dz: 0,
      fixed: false,
      radius: (radius * Math.max(b.width, b.height)) / unit,
    }
  })
  const n = nodes.length
  const rows = nodes.map((k) => [
    ...nodes.map((j) => free(k.x, k.y) * kernel(dist(k.x, k.y, j.x, j.y) / j.radius)),
    k.dx,
    k.dy,
  ])
  for (let i = 0; i < n; i++) {
    let pivot = i
    for (let j = i + 1; j < n; j++) if (Math.abs(rows[j][i]) > Math.abs(rows[pivot][i])) pivot = j
    const scale = rows[pivot][i]
    if (Math.abs(scale) < 0.002) throw Error('特征点太近或落在固定点上，请重新标记')
    const tmp = rows[i]
    rows[i] = rows[pivot]
    rows[pivot] = tmp
    for (let j = i; j < n + 2; j++) rows[i][j] /= scale
    for (let k = 0; k < n; k++)
      if (k !== i) {
        const weight = rows[k][i]
        for (let j = i; j < n + 2; j++) rows[k][j] -= weight * rows[i][j]
      }
  }
  nodes.forEach((k, i) => {
    k.dx = rows[i][n]
    k.dy = rows[i][n + 1]
    if (!Number.isFinite(k.dx + k.dy) || Math.max(Math.abs(k.dx), Math.abs(k.dy)) > 1)
      throw Error('校正跨度太大，请先移动部件或加大点间距')
  })
  return { ...p, pins: p.pins.concat(nodes) }
}

// Orthographic relief of the registered triangles in exactly the photo's
// crop, including internal features absent from the silhouette.
export function relief(parts: Part[], image: ElementImage, side = 720) {
  const b = image.bounds,
    ratio = side / Math.max(b.width, b.height)
  const w = Math.max(1, Math.round(b.width * ratio)),
    h = Math.max(1, Math.round(b.height * ratio))
  const depth = new Float32Array(w * h).fill(-Infinity),
    covered = new Uint8Array(w * h)
  for (const p of parts) if (p.enabled) footprint(mappedPoints(p, b), p.asset.indices, w, h, covered, depth)
  const el = newCanvas(w, h),
    ctx = el.getContext('2d')!,
    pixels = ctx.createImageData(w, h)
  const unit = Math.min(w, h) * 0.5
  for (let i = 0; i < depth.length; i++)
    if (covered[i]) {
      const x = (depth[i + 1] - depth[i - 1]) * unit,
        y = (depth[i + w] - depth[i - w]) * unit
      const light = Number.isFinite(x + y)
        ? Math.max(0, (0.47 * x + 0.43 * y + 0.76) / Math.hypot(x, y, 1))
        : 0
      const v = 42 + light * 188
      const j = i * 4
      pixels.data[j] = v * 0.9
      pixels.data[j + 1] = v
      pixels.data[j + 2] = v * 1.06
      pixels.data[j + 3] = 255
    }
  ctx.putImageData(pixels, 0, 0)
  return el
}
export function featureProof(parts: Part[], image: ElementImage) {
  const tile = relief(parts, image, 640),
    w = tile.width,
    h = tile.height,
    el = newCanvas(2 * w, h),
    ctx = el.getContext('2d')!
  ctx.fillStyle = '#17191b'
  ctx.fillRect(0, 0, 2 * w, h)
  ctx.drawImage(tile, 0, 0)
  ctx.drawImage(image.pixels, w, 0, w, h)
  return el
}
