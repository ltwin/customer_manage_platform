import type { AffineTransform, IntRect } from '../engine/geometry.ts'
import { placementRect, type Size } from './placement.ts'

export const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type Handle = typeof handles[number]
export type Point = { x: number; y: number }

export function direction(handle: Handle): Point {
  return {
    x: handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0,
    y: handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0,
  }
}

export function resizeCursor(handle: Handle, rotation: number) {
  const step = Math.round(rotation / (Math.PI / 4))
  return ['nwse', 'ns', 'nesw', 'ew'][(handles.indexOf(handle) + step % 4 + 4) % 4] + '-resize'
}

// The arc starts at the top of the layer. Its apex stays at the cursor hotspot
// as it turns clockwise. Cache 5° steps so a sweep only loads 72 cursor images.
const rotationCursors = new Map<number, string>()
const rotationPath = 'M4 19a12.5 12.5 0 0 1 20 0M4 13v6l6-1M18 18l6 1v-6'

export function rotationCursor(dx: number, dy: number): string {
  const degrees = dx || dy ? Math.round(Math.atan2(dx, -dy) * 36 / Math.PI) * 5 : 0
  const angle = (degrees + 360) % 360
  let cursor = rotationCursors.get(angle)
  if (!cursor) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" fill="none" stroke-linejoin="round" stroke-linecap="round">
      <g transform="rotate(${angle} 14 14)">
        <path d="${rotationPath}" stroke="#111" stroke-width="3.5"/>
        <path d="${rotationPath}" stroke="white" stroke-width="1.5"/>
      </g></svg>`
    cursor = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 14 14, crosshair`
    rotationCursors.set(angle, cursor)
  }
  return cursor
}

export function constrainedMove(dx: number, dy: number, shift: boolean): Point {
  if (shift) {
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
    const distance = dx * Math.cos(angle) + dy * Math.sin(angle)
    dx = distance * Math.cos(angle)
    dy = distance * Math.sin(angle)
  }
  return { x: Math.round(dx) || 0, y: Math.round(dy) || 0 }
}

export function rotateDraft(start: AffineTransform, from: Point, to: Point, snap: boolean) {
  // The vectors are relative to the displayed centre, in screen pixels.
  if (Math.hypot(to.x, to.y) < 1) return start
  const delta = Math.atan2(from.x * to.y - from.y * to.x, from.x * to.x + from.y * to.y)
  const angle = start.rotationRad + delta
  const step = Math.PI / 12
  const rotationRad = snap ? Math.round(angle / step) * step : angle
  return { ...start, rotationRad: Math.atan2(Math.sin(rotationRad), Math.cos(rotationRad)) }
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

export function scaleBy(start: AffineTransform, factor: number) {
  const { scaleX, scaleY } = start
  const f = clamp(factor, 0.00005 / Math.min(scaleX, scaleY), 20 / Math.max(scaleX, scaleY))
  return { ...start, scaleX: scaleX * f, scaleY: scaleY * f }
}

export function resizeTransform(
  start: AffineTransform, image: Size, handle: Handle, dx: number, dy: number,
  proportional: boolean, fromCenter: boolean,
): AffineTransform {
  if (!image.width || !image.height || (!dx && !dy)) return start
  const axis = direction(handle)
  const cos = Math.cos(start.rotationRad)
  const sin = Math.sin(start.rotationRad)
  const mult = fromCenter ? 2 : 1
  // Project the gesture onto the rotated layer axes, without accumulating rounding
  // error across pointer events. A linked edge drives the other axis symmetrically.
  const dw = (dx * cos + dy * sin) * axis.x * mult
  const dh = (dy * cos - dx * sin) * axis.y * mult
  const before = placementRect(image, start)
  const w = axis.x ? before.width : 0
  const h = axis.y ? before.height : 0
  const next = proportional
    ? scaleBy(start, 1 + (dw * w + dh * h) / (w * w + h * h))
    : {
        ...start,
        scaleX: clamp(start.scaleX + dw / image.width, 0.00005, 20),
        scaleY: clamp(start.scaleY + dh / image.height, 0.00005, 20),
      }
  if (fromCenter) return next
  const after = placementRect(image, next)
  const shiftX = axis.x * (after.width - before.width) / 2
  const shiftY = axis.y * (after.height - before.height) / 2
  // Anchor the opposite handle in world space. Match placementRect's integer grid
  // even when an odd pixel count changes the centre by half a pixel.
  return {
    ...next,
    tx: next.tx + Math.round(before.x - after.x + (before.width - after.width) / 2 + shiftX * cos - shiftY * sin),
    ty: next.ty + Math.round(before.y - after.y + (before.height - after.height) / 2 + shiftX * sin + shiftY * cos),
  }
}

export function cropSize(width: number, height: number, ratio: number | null, axis: 'width' | 'height'): Size {
  if (ratio) {
    width = clamp(axis === 'width' ? width : height * ratio, Math.max(1, ratio), 20000 * Math.min(1, ratio))
    height = width / ratio
  }
  return { width: clamp(Math.round(width), 1, 20000), height: clamp(Math.round(height), 1, 20000) }
}

export function fitCrop(rect: IntRect, ratio: number): IntRect {
  const size = cropSize(rect.width, rect.height, ratio, rect.width / rect.height > ratio ? 'height' : 'width')
  return {
    x: rect.x + Math.round((rect.width - size.width) / 2),
    y: rect.y + Math.round((rect.height - size.height) / 2),
    ...size,
  }
}

export function resizeCrop(
  start: IntRect, handle: Handle, dx: number, dy: number, ratio: number | null, fromCenter: boolean,
): IntRect {
  const axis = direction(handle)
  const mult = fromCenter ? 2 : 1
  const dw = axis.x * dx * mult
  const dh = axis.y * dy * mult
  // Project corner motion onto the constrained diagonal. Picking whichever
  // component is currently larger makes the box jump on a tangent drag.
  const project = ratio && axis.x && axis.y && start.width > 0
  const width = start.width + (project ? (dw * ratio + dh) * ratio / (ratio * ratio + 1) : dw)
  const driveWidth = project || !axis.y || (axis.x && Math.abs(dw) >= Math.abs(dh) * (ratio ?? 1))
  const size = cropSize(width, start.height + dh, ratio, driveWidth ? 'width' : 'height')
  return {
    x: start.x + Math.round((start.width - size.width) * (fromCenter ? 1 : 1 - axis.x) / 2),
    y: start.y + Math.round((start.height - size.height) * (fromCenter ? 1 : 1 - axis.y) / 2),
    ...size,
  }
}

// A single CSS pixel can span several document pixels at fit zoom. Snap
// only moving edges, so a pointer drag can restore the exact original extent.
export function snapCropEdges(rect: IntRect, handle: Handle, bounds: IntRect, tolerance: number): IntRect {
  const axis = direction(handle)
  const dx = axis.x < 0 ? bounds.x - rect.x : bounds.x + bounds.width - rect.x - rect.width
  const dy = axis.y < 0 ? bounds.y - rect.y : bounds.y + bounds.height - rect.y - rect.height
  return resizeCrop(rect, handle, Math.abs(dx) <= tolerance ? dx : 0, Math.abs(dy) <= tolerance ? dy : 0, null, false)
}

export function drawCrop(origin: Point, dx: number, dy: number, ratio: number | null, fromCenter: boolean): IntRect {
  const handle = dy < 0 ? (dx < 0 ? 'nw' : 'ne') : (dx < 0 ? 'sw' : 'se')
  return resizeCrop({ ...origin, width: 0, height: 0 }, handle, dx, dy, ratio, fromCenter)
}
