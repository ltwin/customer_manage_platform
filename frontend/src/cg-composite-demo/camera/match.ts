import { cameraDefaults } from '../../creative-scene/state/cameraDefaults.ts'
import { Euler, Quaternion, Vector3 } from 'three'
import type { SceneObject } from '../../creative-scene/api.ts'
import { principalOf } from '../../creative-scene/photoLens.ts'

export type Pt = { x: number; y: number }
export type Size = { width: number; height: number }
export type Lens = {
  roll: number
  pitch: number
  yaw: number
  focal: number
  sensor: number
  altitude: number
  cx: number
  cy: number
  anchor: Pt
}
export type Line = [Pt, Pt]
export type Guides = [Line, Line, Line, Line]
export type Calibration = { ruler: Line; meters: number; lines: Guides }
export type Signals = { angle?: number; people?: { nose: Pt; ankles: Pt[] }[] }
export type Exif = { focal?: number; equivalent?: number }
export type Locks = Partial<Record<keyof Lens, boolean>>
export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const rad = Math.PI / 180
export const pixel = (p: Pt, s: Size) => ({ x: p.x * s.width, y: p.y * s.height })
export const norm = (p: Pt, s: Size) => ({ x: p.x / s.width, y: p.y / s.height })
export const focalPixels = (m: Lens, s: Size) => (m.focal * Math.max(s.width, s.height)) / m.sensor
const orientation = (m: Lens) =>
  new Quaternion().setFromEuler(new Euler(m.pitch * rad, m.yaw * rad, m.roll * rad, 'YXZ'))
const center = (m: Lens, s: Size) => pixel({ x: m.cx, y: m.cy }, s)
const ray = (m: Lens, s: Size, p: Pt) =>
  new Vector3((p.x - m.cx) * s.width, (m.cy - p.y) * s.height, -focalPixels(m, s)).applyQuaternion(orientation(m))

// All editable points are fractions of the original plate, never CSS pixels.
// The document is Y up. The anchor is the projected origin of its Y=0 plane.
export function eye(m: Lens, s: Size) {
  const d = ray(m, s, m.anchor)
  if (d.y >= -1e-5) return null
  const pos = d.multiplyScalar(m.altitude / d.y)
  if (pos.length() > 1000 || pos.length() < 0.11) return null
  return pos
}
export function groundAt(m: Lens, s: Size, p: Pt) {
  const pos = eye(m, s),
    d = ray(m, s, p)
  if (!pos || d.y >= -1e-5) return null
  const foot = pos.clone().addScaledVector(d, -pos.y / d.y)
  return foot.distanceTo(pos) > 1000 ? null : foot.setY(0)
}
export function project(m: Lens, s: Size, point: Vector3, pos = eye(m, s)) {
  if (!pos) return null
  const v = point.clone().sub(pos).applyQuaternion(orientation(m).invert())
  if (v.z >= -0.1) return null
  const scale = -focalPixels(m, s) / v.z
  return { x: m.cx + (v.x * scale) / s.width, y: m.cy - (v.y * scale) / s.height }
}
export function gridLines(m: Lens, s: Size) {
  const pos = eye(m, s)
  if (!pos) return []
  const inverse = orientation(m).invert(),
    f = focalPixels(m, s)
  const point = (v: Vector3) => ({ x: m.cx - (f * v.x) / v.z / s.width, y: m.cy + (f * v.y) / v.z / s.height })
  const lines: { key: string; index: number; line: Line }[] = []
  // Clip against the near plane before projection. Only two points per line
  // are needed, even for a very long grid viewed at grazing incidence.
  for (let i = -12; i <= 12; i++) {
    for (const axis of ['x', 'z']) {
      const v = (d: number) =>
        new Vector3(axis === 'x' ? i * 0.5 : d, 0, axis === 'x' ? d : i * 0.5).sub(pos).applyQuaternion(inverse)
      const a = v(-15),
        b = v(15)
      if (a.z >= -0.1 && b.z >= -0.1) continue
      if (a.z >= -0.1) a.lerp(b, (-0.1 - a.z) / (b.z - a.z))
      if (b.z >= -0.1) b.lerp(a, (-0.1 - b.z) / (a.z - b.z))
      lines.push({ key: axis + i, index: i, line: [point(a), point(b)] })
    }
  }
  return lines
}

export function readLens(o: SceneObject, s: Size): Lens {
  const t = o.transform,
    c = { ...cameraDefaults, ...o.camera },
    pos = new Vector3().fromArray(t.position)
  const rot = new Euler().setFromQuaternion(new Quaternion().fromArray(t.rotation).normalize(), 'YXZ')
  const p = principalOf(c) ?? { x: 0.5, y: 0.5 }
  const lens = {
    roll: rot.z / rad,
    pitch: rot.x / rad,
    yaw: rot.y / rad,
    focal: c.focal_mm,
    sensor: Math.max(...c.sensor_mm),
    cx: p.x,
    cy: p.y,
    altitude: Math.max(0.05, pos.y),
    anchor: { x: 0.5, y: 0.85 },
  }
  return { ...lens, anchor: project(lens, s, new Vector3(), pos) ?? lens.anchor }
}
export function toCamera(m: Lens, s: Size, o: SceneObject) {
  const pos = eye(m, s)
  if (!pos) return null
  const old = { ...cameraDefaults, ...o.camera }
  const sensor = old.sensor_mm.map((v) => (v * m.sensor) / Math.max(...old.sensor_mm))
  const camera = {
    ...old,
    focal_mm: m.focal,
    sensor_mm: sensor,
    aspect: s.width + ':' + s.height,
    photoCenter: { x: m.cx, y: m.cy },
  }
  return {
    object_id: o.id,
    camera,
    transform: { ...o.transform, position: pos.toArray(), rotation: orientation(m).toArray() },
  }
}
export function horizonPoint(m: Lens, s: Size, t = 0) {
  const c = center(m, s),
    a = m.roll * rad,
    d = focalPixels(m, s) * Math.tan(m.pitch * rad)
  return norm({ x: c.x - d * Math.sin(a) + t * Math.cos(a), y: c.y + d * Math.cos(a) + t * Math.sin(a) }, s)
}
export function pitchAt(m: Lens, s: Size, p: Pt) {
  const d = (p.y - m.cy) * s.height * Math.cos(m.roll * rad) - (p.x - m.cx) * s.width * Math.sin(m.roll * rad)
  return clamp(Math.atan2(d, focalPixels(m, s)) / rad, -85, 85)
}
export function applyUnlocked(m: Lens, patch: Partial<Lens>, locks: Locks) {
  const out = { ...m }
  for (const k of Object.keys(patch) as (keyof Lens)[]) {
    if (!locks[k] && patch[k] !== undefined) Object.assign(out, { [k]: patch[k] })
  }
  return out
}
export function rulerHeight(m: Lens, s: Size, foot: Pt, top: Pt, meters: number) {
  const unit = { ...m, altitude: 1 }
  const base = groundAt(unit, s, foot),
    pos = eye(unit, s)
  if (!base || !pos) return null
  const dir = ray(m, s, top)
  const depth = base.sub(pos)
  const t = (depth.x * dir.x + depth.z * dir.z) / (dir.x ** 2 + dir.z ** 2)
  const h = meters / (1 + t * dir.y)
  return t > 0 && h >= 0.05 && h <= 100 && Number.isFinite(h) ? h : null
}
function meet([a, b]: Line, [c, d]: Line) {
  const u = b.x - a.x,
    v = b.y - a.y,
    x = d.x - c.x,
    y = d.y - c.y
  const cross = u * y - v * x
  if (Math.abs(cross) < 1e-6) return null
  const t = ((c.x - a.x) * y - (c.y - a.y) * x) / cross
  return { x: a.x + t * u, y: a.y + t * v }
}
// For orthogonal world directions (v1-c)·(v2-c)=-f². The vanishing
// points can be far outside frame, so edit the four finite lines instead.
export function solveVP(lines: Guides, m: Lens, s: Size, locks: Locks): Lens | null {
  let a = meet(lines[0], lines[1]),
    b = meet(lines[2], lines[3])
  if (!a || !b) return null
  if (a.x > b.x) [a, b] = [b, a]
  const f2 = -(a.x - m.cx) * (b.x - m.cx) * s.width ** 2 - (a.y - m.cy) * (b.y - m.cy) * s.height ** 2
  if (!(f2 > 0)) return null
  const focal = (Math.sqrt(f2) * m.sensor) / Math.max(s.width, s.height)
  if (!locks.focal && (focal < 8 || focal > 800)) return null
  let next = applyUnlocked(
    m,
    { focal, roll: Math.atan2((b.y - a.y) * s.height, (b.x - a.x) * s.width) / rad },
    locks,
  )
  next = applyUnlocked(next, { pitch: pitchAt(next, s, a) }, locks)
  const x = ray({ ...next, yaw: 0 }, s, b)
  return applyUnlocked(next, { yaw: Math.atan2(x.z, x.x) / rad }, locks)
}
export function initGuides(m: Lens, s: Size): Guides {
  // The closest point on the horizon is f·tan(pitch) from the
  // principal point. Distances along it therefore scale by sec(pitch).
  const f = focalPixels(m, s) / Math.cos(m.pitch * rad)
  const heading = (m.yaw < -8 && m.yaw > -82 ? m.yaw : -45) * rad
  const segment = (van: Pt, u: number, v: number): Line => {
    const p = { x: u, y: v },
      t = Math.min(0.6, 0.28 / Math.max(0.001, Math.abs(van.x - u), Math.abs(van.y - v)))
    return [p, { x: u + t * (van.x - u), y: v + t * (van.y - v) }]
  }
  const a = horizonPoint(m, s, f * Math.tan(heading)),
    b = horizonPoint(m, s, -f / Math.tan(heading))
  return [segment(a, 0.5, 0.65), segment(a, 0.48, 0.9), segment(b, 0.53, 0.65), segment(b, 0.55, 0.9)]
}
export function localEstimate(m: Lens, s: Size, exif: Exif, signals: Signals, edge?: number, meters = 1.7) {
  const notes: string[] = []
  const lens = { ...m }
  if (exif.equivalent) {
    lens.focal = exif.equivalent
    lens.sensor = 36
    notes.push('EXIF 等效 ' + lens.focal + ' mm')
  } else if (exif.focal) notes.push('EXIF 实际 ' + exif.focal + ' mm，画幅未知')
  if (!exif.equivalent) notes.push('沿用 ' + lens.focal.toFixed(1) + ' mm')
  const angle = signals.angle ?? edge
  if (angle !== undefined) {
    lens.roll = clamp(angle, -89, 89)
    notes.push((signals.angle !== undefined ? '本机视觉' : '边缘估计') + ' ' + lens.roll.toFixed(1) + '°')
  } else notes.push('倾角线索不足')
  let span = 0
  let ruler: Line | undefined
  for (const person of signals.people ?? []) {
    if (!person.ankles.length) continue
    const foot = person.ankles.reduce((a, b) => (a.y > b.y ? a : b))
    const dx = foot.x - person.nose.x,
      dy = foot.y - person.nose.y
    if (dy < 0.15 || Math.hypot(dx, dy) <= span) continue
    span = Math.hypot(dx, dy)
    const sole = { x: clamp(foot.x + 0.055 * dx, 0, 1), y: Math.min(1, foot.y + 0.065 * dy) }
    const top = { x: clamp(person.nose.x - 0.1 * dx, 0, 1), y: Math.max(0, person.nose.y - 0.1 * dy) }
    ruler = [sole, top]
  }
  if (ruler) {
    const [foot, top] = ruler
    lens.anchor = foot
    if (!eye(lens, s)) lens.pitch = pitchAt(lens, s, { x: (foot.x + top.x) / 2, y: (foot.y + top.y) / 2 })
    const h = rulerHeight(lens, s, foot, top, meters)
    if (h) lens.altitude = h
    notes.push('脚点估计 · 参考身高 ' + meters.toFixed(2) + ' m')
  } else {
    lens.anchor = { x: 0.5, y: 0.82 }
    notes.push('请确认地面与比例')
  }
  notes.push('俯仰与朝向待校对')
  return { lens, notes, ruler }
}
