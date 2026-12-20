import { Box3, Euler, Matrix4, Vector3 } from 'three'
import type { Area } from '../../shot.ts'
import type { Silhouette } from '../subject/field.ts'
import { identityPose, type ModelAsset, type Part, type Pose } from './model.ts'

import { reposition } from './placement.ts'
const radians = Math.PI / 180
function rotation(yaw: number, pitch: number, roll: number) {
  return new Matrix4().makeRotationFromEuler(new Euler(pitch * radians, yaw * radians, roll * radians, 'ZXY'))
}
function apply(values: Float32Array, m: Matrix4) {
  const out = new Float32Array(values.length)
  const p = new Vector3()
  for (let i = 0; i < values.length; i += 3) p.fromArray(values, i).applyMatrix4(m).toArray(out, i)
  return out
}

// Static triangle footprints retain holes and islands. Used for fitting,
// preview overlap and the optional residual alpha card, never for lighting.
export function footprint(
  data: Float32Array,
  indices: Uint32Array,
  width: number,
  height: number,
  out = new Uint8Array(width * height),
  depth?: Float32Array,
) {
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      c = 3 * indices[i + 2]
    const x = data[a] * width,
      y = data[a + 1] * height,
      u = data[b] * width,
      v = data[b + 1] * height,
      r = data[c] * width,
      s = data[c + 1] * height
    const x0 = Math.max(0, Math.ceil(Math.min(x, u, r) - 0.5)),
      x1 = Math.min(width - 1, Math.floor(Math.max(x, u, r) - 0.5))
    const y0 = Math.max(0, Math.ceil(Math.min(y, v, s) - 0.5)),
      y1 = Math.min(height - 1, Math.floor(Math.max(y, v, s) - 0.5))
    const det = (u - x) * (s - y) - (v - y) * (r - x)
    if (x1 < x0 || y1 < y0 || Math.abs(det) < 1e-12) continue
    for (let j = y0; j <= y1; j++)
      for (let k = x0; k <= x1; k++) {
        const dx = k + 0.5 - x,
          dy = j + 0.5 - y
        const f = (dx * (s - y) - dy * (r - x)) / det,
          g = (dy * (u - x) - dx * (v - y)) / det
        if (f >= -1e-6 && g >= -1e-6 && f + g <= 1.000001) {
          const pixel = j * width + k
          out[pixel] = 1
          if (depth)
            depth[pixel] = Math.max(
              depth[pixel],
              data[a + 2] * (1 - f - g) + data[b + 2] * f + data[c + 2] * g,
            )
        }
      }
  }
  return out
}
// Normals are an optional shape cue only. Compare interior changes in
// direction, independent of global X/Y encoding and surface colour.
export function reliefEdges(depth: Float32Array, w: number, h: number) {
  const out = new Float32Array(w * h)
  for (let i = w + 1; i < depth.length - w - 1; i++) {
    const x = i % w
    if (x < 1 || x >= w - 1) continue
    const dx = depth[i + 1] + depth[i - 1] - 2 * depth[i],
      dy = depth[i + w] + depth[i - w] - 2 * depth[i]
    const k = Math.hypot(dx, dy) * Math.min(w, h)
    if (Number.isFinite(k)) out[i] = Math.min(1, k)
  }
  return out
}
export function normalEdges(rgba: Uint8ClampedArray, mask: Silhouette) {
  const { width: w, height: h, distance } = mask,
    out = new Float32Array(w * h)
  let amount = 0
  for (let i = w + 1; i < out.length - w - 1; i++) {
    if (distance[i] < 2 || rgba[4 * i + 3] < 96) continue
    let energy = 0
    for (let j = 4 * i; j < 4 * i + 3; j++)
      energy += (rgba[j + 4] - rgba[j - 4]) ** 2 + (rgba[j + 4 * w] - rgba[j - 4 * w]) ** 2
    out[i] = Math.min(1, Math.sqrt(energy) / 115)
    amount += out[i]
  }
  return amount > 4 ? out : undefined
}
function agreement(sample: Float32Array, target: Float32Array, mask: Silhouette) {
  let a = 0,
    b = 0,
    aa = 0,
    bb = 0,
    ab = 0,
    n = 0
  for (let i = 0; i < sample.length; i++) {
    if (mask.distance[i] < 2) continue
    const x = sample[i],
      y = target[i]
    a += x
    b += y
    aa += x * x
    bb += y * y
    ab += x * y
    n++
  }
  const varA = aa * n - a * a,
    varB = bb * n - b * b
  if (n < 16 || varA <= 1e-5 || varB <= 1e-5) return 0
  return Math.max(0, (ab * n - a * b) / Math.sqrt(varA * varB))
}
export function overlap(mask: Uint8Array, covered: Uint8Array) {
  let union = 0,
    shared = 0
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] || covered[i]) union++
    if (mask[i] && covered[i]) shared++
  }
  return shared / Math.max(1, union)
}
function bounds(s: Silhouette) {
  let l = s.width,
    r = 0,
    t = s.height,
    b = 0
  for (let y = 0; y < s.height; y++)
    for (let x = 0; x < s.width; x++) {
      if (!s.solid[y * s.width + x]) continue
      l = Math.min(x, l)
      r = Math.max(r, x + 1)
      t = Math.min(y, t)
      b = Math.max(b, y + 1)
    }
  if (r <= l || b <= t) throw Error('先为主体补画蒙版')
  return { x: l / s.width, y: t / s.height, w: (r - l) / s.width, h: (b - t) / s.height }
}

const fits = new WeakMap<ModelAsset, { mask: Silhouette; area: Area; basis: number[] }>()
export function rememberFit(part: Part, mask: Silhouette, area: Area) {
  fits.set(part.asset, { mask, area, basis: part.basis })
}
// Principal axis of the visible mask in the photograph (Y points down).
// Seed an oblique hypothesis *before* choosing a dominant model face.
// Otherwise the end of a long tilted sword can score higher than its side.
function rollHint(mask: Silhouette) {
  let n = 0,
    x = 0,
    y = 0,
    xx = 0,
    yy = 0,
    xy = 0
  for (let i = 0; i < mask.solid.length; i++) {
    if (!mask.solid[i]) continue
    const u = i % mask.width,
      v = Math.floor(i / mask.width)
    x += u
    y += v
    xx += u * u
    yy += v * v
    xy += u * v
    n++
  }
  xx -= (x * x) / n
  yy -= (y * y) / n
  xy -= (x * y) / n
  if (Math.hypot(xx - yy, 2 * xy) < (xx + yy) * 0.13) return 0
  const angle = 90 - Math.atan2(2 * xy, xx - yy) / (2 * radians)
  return angle > 90 ? angle - 180 : angle
}
// A shot proxy, not a metric reconstruction. Search upright directions plus
// Z-up and horizontal poses, then fit projected size and contact to this matte.
export function fitModel(asset: ModelAsset, mask: Silhouette, area: Area, cue?: Float32Array): Part {
  const cached = fits.get(asset)
  if (!cue && cached?.mask === mask && cached.area === area)
    return {
      id: crypto.randomUUID(),
      asset,
      enabled: true,
      bounds: { ...area },
      basis: cached.basis,
      pose: { ...identityPose },
      pins: [],
    }
  const box = bounds(mask)
  const { width: w, height: h } = area
  const ratio = (w * box.w) / (h * box.h)
  const p = new Vector3()
  let best = -Infinity,
    winning = new Matrix4(),
    basis: number[] | undefined
  let upCost = 0,
    similarity = 0
  const limit = cue?.length ? 0.12 : 0
  function attempt(turn: Matrix4, prior: number) {
    const aabb = new Box3()
    for (let i = 0; i < asset.points.length; i += 3)
      aabb.expandByPoint(p.fromArray(asset.points, i).applyMatrix4(turn))
    const size = aabb.getSize(p)
    if (size.x < 1e-8 || size.y < 1e-8) return
    const cost = Math.min(1.5, Math.abs(Math.log(size.x / size.y / ratio))) * 0.22 + prior
    if (1 - cost + limit <= best + 0.0001) return
    const m = new Matrix4()
      .makeTranslation(box.x, box.y, 0)
      .multiply(
        new Matrix4().makeScale(box.w / size.x, -box.h / size.y, (box.h * h) / (Math.min(w, h) * size.y)),
      )
      .multiply(new Matrix4().makeTranslation(-aabb.min.x, -aabb.max.y, -(aabb.min.z + aabb.max.z) * 0.5))
      .multiply(turn)
    const depth = cue && new Float32Array(mask.solid.length).fill(-Infinity)
    const cover = footprint(apply(asset.points, m), asset.indices, mask.width, mask.height, undefined, depth)
    const structure = cue && depth ? agreement(reliefEdges(depth, mask.width, mask.height), cue, mask) : 0
    const score = overlap(mask.solid, cover) - cost + limit * structure
    if (score > best + 0.0001) {
      best = score
      similarity = structure
      basis = Array.from(m.elements)
      winning = turn
      upCost = prior
    }
  }
  // The service exports +X forward. Files have no common front, so the
  // original -Z view wins ties. Evaluate real triangles including holes.
  const angle = rollHint(mask)
  const turns = asset.source === 'file' ? [0, -90, 90, 180] : [-90, 90, 0, 180]
  for (const [tilt, roll] of [
    [0, 0],
    [90, 0],
    [-90, 0],
    [0, 90],
    [0, -90],
    [0, 180],
  ]) {
    for (const yaw of turns) {
      const m = new Matrix4().makeRotationY(yaw * radians).multiply(rotation(0, tilt, roll))
      // When the matte is symmetric prefer the provider's canonical front.
      // Minor noise in a normal map must not turn a model around.
      const prior = (tilt || roll ? 0.045 : 0) + (asset.source === 'file' || yaw === -90 ? 0 : 0.012)
      attempt(m, prior)
      if (Math.abs(angle) > 2 && best < 0.968) attempt(rotation(0, 0, angle).multiply(m), prior + 0.002)
    }
  }
  // Axis-aligned bounds alone turn an oblique prop into a broad slab.
  // Refine progressively in the camera frame; never move the scene camera.
  for (const step of [24, 12, 6, 3, 1.5]) {
    if (best > 0.973 + limit) break
    for (const axis of ['z', 'y', 'x'] as const) {
      const base = winning
      for (const sign of [-1, 1]) {
        const turn = rotation(
          axis === 'y' ? sign * step : 0,
          axis === 'x' ? sign * step : 0,
          axis === 'z' ? sign * step : 0,
        )
        attempt(turn.multiply(base), upCost)
      }
    }
  }
  if (!basis) throw Error('这个模型无法匹配主体，请检查几何尺寸')
  fits.set(asset, { mask, area, basis })
  return {
    id: crypto.randomUUID(),
    cue: similarity > 0,
    asset,
    enabled: true,
    bounds: { ...area },
    basis,
    pose: { ...identityPose },
    pins: [],
  }
}

function placement(p: Pose, w: number, h: number) {
  const unit = Math.min(w, h)
  return new Matrix4()
    .makeTranslation(0.5 + p.x, 0.5 + p.y, p.z)
    .multiply(new Matrix4().makeScale(unit / w, -unit / h, 1))
    .multiply(rotation(p.yaw, p.pitch, p.roll))
    .multiply(
      new Matrix4().makeScale(
        (p.scale * p.width * w) / unit,
        (-p.scale * p.height * h) / unit,
        p.scale * p.depth,
      ),
    )
    .multiply(new Matrix4().makeTranslation(-0.5, -0.5, 0))
}
const placed = new WeakMap<ModelAsset, { part: Part; area: Area; values: Float32Array }>()
export function mappedPoints(part: Part, area: Area) {
  const known = placed.get(part.asset)
  if (known?.part === part && known.area === area) return known.values
  const b = part.bounds
  const w = b.width,
    h = b.height,
    unit = Math.min(w, h)
  const values = apply(
    part.asset.points,
    placement(part.pose, w, h).multiply(new Matrix4().fromArray(part.basis)),
  )
  const layers = [{ placement: part.placement, pins: part.pins }]
  while (layers[0].placement?.prior) {
    const { placement, pins } = layers[0].placement.prior
    layers.unshift({ placement, pins })
  }
  for (const layer of layers) {
    if (layer.placement) reposition(values, layer.placement, b)
    if (!layer.pins.length) continue
    const anchors = layer.pins.filter((p) => p.fixed)
    const movers = layer.pins.filter((p) => !p.fixed)
    for (let i = 0; i < values.length; i += 3) {
      const x = values[i],
        y = values[i + 1]
      // A fixed point pins the undeformed surface, independently of the
      // order in which neighbouring controls were placed.
      let free = 1
      for (const pin of anchors) {
        const t = Math.min(1, Math.hypot((x - pin.x) * w, (y - pin.y) * h) / (Math.max(w, h) * pin.radius))
        free = Math.min(free, t * t * (3 - 2 * t))
      }
      for (const pin of movers) {
        const distance = Math.hypot((x - pin.x) * w, (y - pin.y) * h) / (Math.max(w, h) * pin.radius)
        if (distance >= 1) continue
        const weight = free * (1 - distance) ** 2 * (1 + 2 * distance)
        values[i] += weight * pin.dx
        values[i + 1] += weight * pin.dy
        values[i + 2] += weight * pin.dz
      }
    }
  }
  for (let i = 0; i < values.length; i += 3) {
    values[i] = (values[i] * w + b.x - area.x) / area.width
    values[i + 1] = (values[i + 1] * h + b.y - area.y) / area.height
    values[i + 2] *= unit / Math.min(area.width, area.height)
  }
  placed.set(part.asset, { part, area, values })
  return values
}
export function silhouetteOf(parts: Part[], area: Area, width: number, height: number) {
  const result = new Uint8Array(width * height)
  for (const p of parts)
    if (p.enabled) footprint(mappedPoints(p, area), p.asset.indices, width, height, result)
  return result
}
