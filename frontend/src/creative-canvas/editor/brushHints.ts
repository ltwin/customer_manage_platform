import type { components } from '../../api/schema'

export type BrushHint = components['schemas']['CreativeBrushHint']

function record(value: unknown, fields: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => fields.includes(k))
}

const finite = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
const integer = (n: unknown, min = 0, max = 100) => finite(n, min, max) && Number.isInteger(n)

// Only typed task receipts and explicit per-message drafts reach the picker.
// Reject old or foreign payloads before they can enter an editor's tool state.
export function isBrushHint(value: unknown): value is BrushHint {
  if (!record(value, ['tool', 'settings', 'color', 'dynamics'])) return false
  const { tool, settings: s, dynamics: d, color } = value
  if (tool !== 'brush' && tool !== 'erase') return false
  if (color !== undefined && (tool !== 'brush' || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color))) return false
  if (!record(s, ['preset', 'size', 'hardness', 'spacing', 'flow', 'opacity', 'smoothing', 'pressureSize',
    'pressureOpacity', 'aspect', 'angle_deg', 'follow'])) return false
  const p = s.preset
  if (!record(p, ['id', 'version']) || p.id !== 'round-soft' && p.id !== 'round-hard' ||
      p.version !== 1 && p.version !== 2 || (p.version === 1 && (d !== undefined || (s.aspect ?? 1) !== 1))) return false
  if (!integer(s.size, 1, 5000) || !integer(s.spacing, 1) ||
      ![s.flow, s.opacity, s.hardness, s.smoothing].every(n => integer(n)) ||
      typeof s.pressureSize !== 'boolean' || typeof s.pressureOpacity !== 'boolean' ||
      (s.aspect !== undefined && !finite(s.aspect, Number.MIN_VALUE, 1)) ||
      (s.angle_deg !== undefined && !Number.isFinite(s.angle_deg)) ||
      (s.follow !== undefined && typeof s.follow !== 'boolean')) return false
  return d === undefined || record(d, ['min_width_px', 'start_px', 'end_px']) && Object.keys(d).length > 0 &&
    Object.entries(d).every(([k, v]) => finite(v, 0, k === 'min_width_px' ? Number(s.size) : 10000))
}

export type SharedBrush = components['schemas']['CreativeSharedBrush']

export function isSharedBrush(value: unknown): value is SharedBrush {
  return record(value, ['name', 'brush', 'approximate']) && typeof value.name === 'string' &&
    value.name.trim().length > 0 && Array.from(value.name).length <= 48 && !/\p{Cc}/u.test(value.name) &&
    (value.approximate === undefined || typeof value.approximate === 'boolean') && isBrushHint(value.brush)
}

export function brushName(hint: BrushHint, showColor = true) {
  const s = hint.settings
  return [hint.tool === 'erase' ? '橡皮' : (s.aspect ?? 1) < 1 ? '扁笔' : s.preset.id === 'round-soft' ? '柔边圆' : '硬边圆',
    s.size + ' px', hint.dynamics && '收锋', s.pressureSize && '压感', showColor && hint.color].filter(Boolean).join(' · ')
}

export function withBrushColor(hint: BrushHint, color?: string): BrushHint {
  const copy = structuredClone(hint)
  delete copy.color
  if (copy.tool === 'brush' && color) copy.color = color
  return copy
}
