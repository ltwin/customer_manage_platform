import type { AffineTransform } from '../engine/geometry.ts'
import type { Selection, SelectOp } from '../state/selection.ts'
import { CoverageMeter } from './measurement.ts'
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
  const meter = new CoverageMeter()
  for (let y = 0; y < s.height; y += EDGE) for (let x = 0; x < s.width; x += EDGE) {
    const cell = s.tiles.get((y / EDGE) * 64 + x / EDGE) ?? s.background
    if (!cell) continue
    meter.add({ x, y, width: Math.min(s.width - x, EDGE), height: Math.min(s.height - y, EDGE) }, cell, EDGE)
  }
  return meter.summary()
}
