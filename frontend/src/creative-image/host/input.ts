import type { AffineTransform, IntRect } from '../engine/geometry.ts'
import type { Selection, SelectOp } from '../state/selection.ts'
import { EDGE } from '../state/selection.ts'

export type Input = Record<string, unknown>

export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('图像任务参数无效，请重新读取文档')
}

export function object(v: unknown): Input {
  check(v !== null && typeof v === 'object' && !Array.isArray(v))
  return { ...v }
}

export function str(v: unknown) {
  check(typeof v === 'string' && !!v)
  return v
}

export function num(v: unknown) {
  check(typeof v === 'number' && Number.isFinite(v))
  return v
}

export function rect(v: unknown) {
  const { x, y, width, height } = object(v)
  const r = { x: num(x), y: num(y), width: num(width), height: num(height) }
  check(Object.values(r).every(Number.isSafeInteger) && r.width > 0 && r.height > 0)
  return r
}

export function point(v: unknown) {
  const { x, y } = object(v)
  return { x: num(x), y: num(y) }
}

export function face(v: unknown) {
  check(v === undefined || v === 'image' || v === 'mask')
  return v ?? 'image'
}

export function mode(v: unknown): SelectOp {
  check(v === undefined || v === 'add' || v === 'subtract' || v === 'replace' || v === 'intersect')
  return v ?? 'replace'
}

export function draftFromInput(start: AffineTransform, input: Input) {
  const { pivotX, pivotY } = start
  const pivot = input.pivot ?? [pivotX, pivotY]
  check(Array.isArray(pivot) && pivot.length === 2)
  const x = pivotX - num(pivot[0]), y = pivotY - num(pivot[1])
  const sx = num(input.scale_x ?? 1), sy = num(input.scale_y ?? 1)
  const angle = num(input.rotation_deg ?? 0) * Math.PI / 180
  check(sx > 0 && sy > 0)
  return { pivotX, pivotY,
    rotationRad: start.rotationRad + angle,
    scaleX: start.scaleX * sx, scaleY: start.scaleY * sy,
    tx: num(input.dx ?? 0) - x + Math.cos(angle) * sx * x - Math.sin(angle) * sy * y,
    ty: num(input.dy ?? 0) - y + Math.sin(angle) * sx * x + Math.cos(angle) * sy * y }
}

// Empty coverage is still a selection. Uniform tiles do not require per-pixel scans.
export function selectionSummary(s: Selection) {
  if (!s.max) return { empty: true }
  let x = s.width, y = s.height, right = 0, bottom = 0
  for (let top = 0; top < s.height; top += EDGE) for (let left = 0; left < s.width; left += EDGE) {
    const cell = s.tiles.get((top / EDGE) * 64 + left / EDGE) ?? s.background
    if (!cell) continue
    const w = Math.min(s.width - left, EDGE), h = Math.min(s.height - top, EDGE)
    if (typeof cell === 'number') {
      x = Math.min(x, left)
      y = Math.min(y, top)
      right = Math.max(right, left + w)
      bottom = Math.max(bottom, top + h)
      continue
    }
    for (let j = 0; j < h; j++) {
      let first = 0, last = w
      while (first < w && !cell[j * EDGE + first]) first++
      if (first === w) continue
      while (last > first && !cell[j * EDGE + last - 1]) last--
      x = Math.min(x, left + first)
      y = Math.min(y, top + j)
      right = Math.max(right, left + last)
      bottom = Math.max(bottom, top + j + 1)
    }
  }
  const bounds: IntRect = { x, y, width: right - x, height: bottom - y }
  return { empty: false, bounds }
}
