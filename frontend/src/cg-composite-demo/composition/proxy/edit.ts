import type { Entry } from '../document.ts'
import type { Part, Rig, Influence, Handle } from './model.ts'
import type { Area } from '../../shot.ts'
import type { Pt } from '../../camera/match.ts'

export type SurfaceAdjust = Partial<
  Pick<Rig, 'fusion' | 'detail' | 'scale' | 'normals' | 'spatial' | 'protectPaint'>
>
export function setRig(e: Entry, patch: Partial<Rig>): Entry {
  const rig = e.subject?.rig
  if (!e.image || !rig) throw Error('请先采用模型代理')
  return { ...e, subject: { ...e.subject, rig: { ...rig, ...patch } } }
}
export function influence(e: Entry, stroke?: Influence, byArtist = false): Entry {
  const r = e.subject?.rig
  if (!r || !e.image) throw Error('请先采用模型代理')
  if (!byArtist && r.protectPaint) throw Error('手绘范围已锁定，请由创作者先解锁')
  if (stroke && e.subject?.normal !== 'map') throw Error('请启用主体法线贴图')
  return setRig(e, {
    influence: stroke ? [...(r.influence ?? []), { ...stroke, erase: stroke.prefer === 'reset' }] : undefined,
    protectPaint: !!stroke && byArtist,
  })
}

export function checkPart(p?: Part) {
  if (!p) throw Error('模型部件已改变')
  if (p.locked) throw Error('部件形状已锁定，请由创作者先解锁')
}
export function putPin(p: Part, index: number, pin?: Handle): Part {
  checkPart(p)
  if (!Number.isInteger(index) || index < 0 || index >= p.pins.length + (pin ? 1 : 0))
    throw Error('请重新选择控制点')
  const pins = p.pins.slice()
  if (pin) pins[index] = pin
  else pins.splice(index, 1)
  return { ...p, pins }
}
// Pins live in the original binding crop, even after trimming the image matte.
export function pinSpace(p: Pt, from: Area, to: Area): Pt {
  return {
    x: (from.x + p.x * from.width - to.x) / to.width,
    y: (from.y + p.y * from.height - to.y) / to.height,
  }
}
// Tool coordinates always refer to the visible crop. The immutable pin
// frame may be larger, offset or have a different aspect ratio.
export function remapHandle(pin: Handle, from: Area, to: Area): Handle {
  if (from === to) return pin
  return {
    ...pin,
    ...pinSpace(pin, from, to),
    dx: (pin.dx * from.width) / to.width,
    dy: (pin.dy * from.height) / to.height,
    dz: (pin.dz * Math.min(from.width, from.height)) / Math.min(to.width, to.height),
    radius: (pin.radius * Math.max(from.width, from.height)) / Math.max(to.width, to.height),
  }
}
export function partAt(r: Rig, index: number, part: Part) {
  const parts = r.parts.slice()
  parts[index] = part
  return { parts }
}
export function activePart(r: Rig, part?: number) {
  if (part !== undefined && r.parts[part]?.enabled) return part
  return r.parts.findLastIndex((p) => p.enabled)
}
