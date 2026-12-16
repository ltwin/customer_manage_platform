export type IntRect = {
  x: number
  y: number
  width: number
  height: number
}

export type AffineTransform = {
  /** Translation in document pixels */
  tx: number
  ty: number
  /** Undo the previous rotation before scaling an already transformed mask. */
  inputRotationRad?: number
  /** Scale around pivot */
  scaleX: number
  scaleY: number
  /** Rotation in radians around pivot */
  rotationRad: number
  /** Pivot in document coordinates */
  pivotX: number
  pivotY: number
}

export type Matrix2x3 = {
  a: number
  b: number
  tx: number
  c: number
  d: number
  ty: number
}

export function isEmptyRect(r: IntRect | null | undefined): boolean {
  return !r || r.width <= 0 || r.height <= 0
}

export function intersectRect(a: IntRect, b: IntRect): IntRect | null {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.width, b.x + b.width)
  const y1 = Math.min(a.y + a.height, b.y + b.height)
  if (x1 <= x0 || y1 <= y0) return null
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

export function unionRect(a: IntRect | null, b: IntRect | null): IntRect | null {
  if (isEmptyRect(a)) return isEmptyRect(b) ? null : { ...b! }
  if (isEmptyRect(b)) return { ...a! }
  const x0 = Math.min(a!.x, b!.x)
  const y0 = Math.min(a!.y, b!.y)
  const x1 = Math.max(a!.x + a!.width, b!.x + b!.width)
  const y1 = Math.max(a!.y + a!.height, b!.y + b!.height)
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

export function expandRect(r: IntRect, pad: number): IntRect {
  if (pad <= 0) return { ...r }
  return {
    x: r.x - pad,
    y: r.y - pad,
    width: r.width + pad * 2,
    height: r.height + pad * 2,
  }
}

export function maskFeatherRadius(feather: number, step: number): number {
  return Math.ceil(3 * feather / step)
}

// A single in-flight fetch may serve several slots or layers. Include the
// filter support of every placement even if the first slot was a prefetch.
export function tileArrivalRect(tile: IntRect, feather: number, step: number, previous?: IntRect): IntRect {
  const current = feather ? expandRect(tile, maskFeatherRadius(feather, step) * step) : tile
  return previous ? unionRect(previous, current)! : current
}

/**
 * Computes the dirty region across mip levels for a layer change:
 * union(oldWorldRect, newWorldRect) expanded by the downsample filter
 * neighborhood at each mip level (1 << mip).
 */
export function computeCrossMipDirtyRects(
  oldRect: IntRect | null,
  newRect: IntRect | null,
  maxMip: number,
  extraFilterPad = 0,
): Map<number, IntRect> {
  const out = new Map<number, IntRect>()
  const base = unionRect(oldRect, newRect)
  if (!base) return out
  for (let mip = 0; mip <= maxMip; mip++) {
    const scale = 1 << mip
    const padded = expandRect(base, extraFilterPad + (mip > 0 ? scale : 0))
    const mx0 = Math.floor(padded.x / scale)
    const my0 = Math.floor(padded.y / scale)
    const mx1 = Math.ceil((padded.x + padded.width) / scale)
    const my1 = Math.ceil((padded.y + padded.height) / scale)
    out.set(mip, {
      x: mx0,
      y: my0,
      width: Math.max(1, mx1 - mx0),
      height: Math.max(1, my1 - my0),
    })
  }
  return out
}

/**
 * Forward affine transform mapping a source document point to a destination document point:
 *   dst = T(pivot + (tx, ty)) * R(rot) * S(sx, sy) * T(-pivot) * src
 */
export function forwardAffineMatrix(t: AffineTransform): Matrix2x3 {
  const cos = Math.cos(t.rotationRad)
  const sin = Math.sin(t.rotationRad)
  const ci = Math.cos(t.inputRotationRad ?? 0)
  const si = Math.sin(t.inputRotationRad ?? 0)
  const a = cos * t.scaleX * ci - sin * t.scaleY * si
  const b = -cos * t.scaleX * si - sin * t.scaleY * ci
  const c = sin * t.scaleX * ci + cos * t.scaleY * si
  const d = -sin * t.scaleX * si + cos * t.scaleY * ci
  const tx = t.pivotX + t.tx - (a * t.pivotX + b * t.pivotY)
  const ty = t.pivotY + t.ty - (c * t.pivotX + d * t.pivotY)
  return { a, b, tx, c, d, ty }
}

/** Inverse affine matrix mapping destination pixel center to source pixel center. */
export function inverseAffineMatrix(t: AffineTransform): Matrix2x3 {
  const m = forwardAffineMatrix(t)
  const det = m.a * m.d - m.b * m.c
  if (Math.abs(det) < 1e-10) {
    throw new Error('Degenerate transform matrix (zero scale)')
  }
  const invDet = 1 / det
  const a = m.d * invDet
  const b = -m.b * invDet
  const c = -m.c * invDet
  const d = m.a * invDet
  const tx = -(a * m.tx + b * m.ty)
  const ty = -(c * m.tx + d * m.ty)
  return { a, b, tx, c, d, ty }
}

// next × inverse(previous) maps the displayed mask back to the original
// source axes before applying the new (possibly non-uniform) scale.
export function relativeTransform(previous: AffineTransform, next: AffineTransform): AffineTransform {
  const pivotX = previous.pivotX + previous.tx
  const pivotY = previous.pivotY + previous.ty
  return {
    pivotX, pivotY, tx: next.pivotX + next.tx - pivotX, ty: next.pivotY + next.ty - pivotY,
    inputRotationRad: -previous.rotationRad, rotationRad: next.rotationRad,
    scaleX: next.scaleX / previous.scaleX, scaleY: next.scaleY / previous.scaleY,
  }
}

export function applyMatrix(m: Matrix2x3, x: number, y: number): [number, number] {
  return [m.a * x + m.b * y + m.tx, m.c * x + m.d * y + m.ty]
}

export function transformedBoundingRect(srcRect: IntRect, t: AffineTransform): IntRect {
  const m = forwardAffineMatrix(t)
  const corners: readonly [number, number][] = [
    [srcRect.x, srcRect.y],
    [srcRect.x + srcRect.width, srcRect.y],
    [srcRect.x, srcRect.y + srcRect.height],
    [srcRect.x + srcRect.width, srcRect.y + srcRect.height],
  ]
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [cx, cy] of corners) {
    const [dx, dy] = applyMatrix(m, cx, cy)
    if (dx < minX) minX = dx
    if (dy < minY) minY = dy
    if (dx > maxX) maxX = dx
    if (dy > maxY) maxY = dy
  }
  // Exact quarter turns can land a few ulps either side of an integer.
  const x = Math.floor(minX + 1e-9)
  const y = Math.floor(minY + 1e-9)
  return {
    x,
    y,
    width: Math.max(1, Math.ceil(maxX - 1e-9) - x),
    height: Math.max(1, Math.ceil(maxY - 1e-9) - y),
  }
}

/**
 * Given a destination tile rectangle and inverse affine matrix, computes the
 * exact minimal source rectangle (+1px bilinear filter neighborhood) required
 * to resample that destination tile identically to a full-image transform.
 */
export function sourceSupportRectForDestTile(
  destTile: IntRect,
  inv: Matrix2x3,
  layerBounds: IntRect,
): IntRect | null {
  const corners: readonly [number, number][] = [
    [destTile.x + 0.5, destTile.y + 0.5],
    [destTile.x + destTile.width - 0.5, destTile.y + 0.5],
    [destTile.x + 0.5, destTile.y + destTile.height - 0.5],
    [destTile.x + destTile.width - 0.5, destTile.y + destTile.height - 0.5],
  ]
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [dx, dy] of corners) {
    const [sx, sy] = applyMatrix(inv, dx, dy)
    if (sx < minX) minX = sx
    if (sy < minY) minY = sy
    if (sx > maxX) maxX = sx
    if (sy > maxY) maxY = sy
  }
  const support: IntRect = {
    x: Math.floor(minX - 0.5),
    y: Math.floor(minY - 0.5),
    width: Math.ceil(maxX + 0.5) - Math.floor(minX - 0.5) + 1,
    height: Math.ceil(maxY + 0.5) - Math.floor(minY - 0.5) + 1,
  }
  return intersectRect(support, layerBounds)
}

// Keep each pinned source window bounded even when fitting a very large
// original into a thumbnail. Split the destination, never crop the support.
export function* transformPatches(dest: IntRect, inv: Matrix2x3, src: IntRect):
  Generator<{ patch: IntRect; support: IntRect }> {
  const support = sourceSupportRectForDestTile(dest, inv, src)
  if (!support) return
  if (Math.max(support.width, support.height) <= 2048) {
    yield { patch: dest, support }
    return
  }
  const splitX = dest.width > 1 && (dest.height === 1 ||
    dest.width * Math.hypot(inv.a, inv.c) >= dest.height * Math.hypot(inv.b, inv.d))
  if (splitX) {
    const width = Math.floor(dest.width / 2)
    yield* transformPatches({ ...dest, width }, inv, src)
    yield* transformPatches({ ...dest, x: dest.x + width, width: dest.width - width }, inv, src)
  } else {
    const height = Math.floor(dest.height / 2)
    yield* transformPatches({ ...dest, height }, inv, src)
    yield* transformPatches({ ...dest, y: dest.y + height, height: dest.height - height }, inv, src)
  }
}

export function tileCoordsInRect(
  worldRect: IntRect,
  layerOriginX: number,
  layerOriginY: number,
  bounds: IntRect,
  tileEdge: number,
): { tx: number; ty: number; tileWidth: number; tileHeight: number; docX: number; docY: number }[] {
  const layerWorld: IntRect = {
    x: layerOriginX + bounds.x,
    y: layerOriginY + bounds.y,
    width: bounds.width,
    height: bounds.height,
  }
  const clipped = intersectRect(worldRect, layerWorld)
  if (!clipped) return []
  const localX0 = clipped.x - layerWorld.x
  const localY0 = clipped.y - layerWorld.y
  const localX1 = localX0 + clipped.width
  const localY1 = localY0 + clipped.height
  const tx0 = Math.max(0, Math.floor(localX0 / tileEdge))
  const ty0 = Math.max(0, Math.floor(localY0 / tileEdge))
  const tx1 = Math.min(Math.floor((bounds.width - 1) / tileEdge), Math.floor((localX1 - 1) / tileEdge))
  const ty1 = Math.min(Math.floor((bounds.height - 1) / tileEdge), Math.floor((localY1 - 1) / tileEdge))
  const out: { tx: number; ty: number; tileWidth: number; tileHeight: number; docX: number; docY: number }[] = []
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const tileWidth = Math.min(tileEdge, bounds.width - tx * tileEdge)
      const tileHeight = Math.min(tileEdge, bounds.height - ty * tileEdge)
      out.push({
        tx,
        ty,
        tileWidth,
        tileHeight,
        docX: layerWorld.x + tx * tileEdge,
        docY: layerWorld.y + ty * tileEdge,
      })
    }
  }
  return out
}

export function selectMipLevel(zoom: number, maxMip: number): number {
  if (zoom >= 0.85) return 0
  const level = Math.round(Math.log2(1 / Math.max(zoom, 0.05)))
  return Math.max(0, Math.min(maxMip, level))
}

export function align256(bytes: number): number {
  return Math.ceil(bytes / 256) * 256
}

/** Deterministic FNV-1a string hash for cache keys / belowCache dependency signatures. */
export function fnv1aHex(input: string): string {
  let h = 2166136261 >>> 0
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}
