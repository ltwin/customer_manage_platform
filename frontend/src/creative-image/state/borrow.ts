import { isBrushHint, type BrushHint } from '../../creative-canvas/editor/brushHints.ts'
import { defaultBrush, handTip, type BrushSettings, type BrushTool } from './brush.ts'

export function borrowTip(hint: BrushHint) {
  if (!isBrushHint(hint)) throw new Error('此版本无法取用这支笔')
  const tool = hint.tool === 'erase' ? 'eraser' : 'brush'
  const { settings, dynamics } = structuredClone(hint)
  return { tool, tip: { ...defaultBrush(tool), ...settings, dynamics }, color: hint.color } as const
}

type Used = { tool: BrushTool; settings: BrushSettings; color: string; mask: boolean }

// Project just the controls a human can actually set. Program paths,
// pressure samples and color ramps are never transferred.
function project({ tool, settings: s, color, mask }: Used) {
  const { preset, hardness, pressureSize, pressureOpacity, smoothing, spacing, dynamics: d } = s
  if (!preset || (preset.id !== 'round-soft' && preset.id !== 'round-hard') ||
      (preset.version !== 1 && preset.version !== 2)) return
  const size = Math.max(1, Math.round(s.size))
  const opacity = Math.round(s.opacity)
  const flow = Math.round(s.flow)
  const angle = s.angle_deg ?? 0
  const settings: BrushHint['settings'] = {
    preset: { id: preset.id, version: preset.version }, size, hardness: Math.round(hardness), pressureSize, pressureOpacity, smoothing, spacing,
    opacity, flow, aspect: s.aspect ?? 1, angle_deg: Math.abs(angle) <= 180 ? angle : angle % 180, follow: s.follow ?? false,
  }
  const hint: BrushHint = { tool: tool === 'eraser' ? 'erase' : 'brush', settings }
  if (d && [d.start_px, d.end_px, d.min_width_px].some(n => n !== undefined)) hint.dynamics = {
    start_px: Math.min(10000, d.start_px ?? 0), end_px: Math.min(10000, d.end_px ?? 0),
    min_width_px: Math.min(size, d.min_width_px ?? 0),
  }
  if (tool === 'brush' && !mask && !d?.colors && color) hint.color = color.toUpperCase()
  if (!isBrushHint(hint)) return
  const partial = !!(d?.hardness || d?.aspect || d?.angle_deg || hardness !== settings.hardness || d?.colors || d?.width || d?.opacity || size !== s.size || Math.abs(opacity - s.opacity) > 1e-8 ||
    Math.abs(flow - s.flow) > 1e-8 || (d?.min_width_px ?? 0) > size || (d?.start_px ?? 0) > 10000 ||
    (d?.end_px ?? 0) > 10000 || (preset.version === 1 && (pressureSize || pressureOpacity)))
  return { hint, partial }
}

export function currentBrush(tool: string, tip: ReturnType<typeof defaultBrush>, color: string) {
  if (tool !== 'brush' && tool !== 'eraser') return
  return project({ tool, settings: handTip(tip, true), color, mask: false })?.hint
}

export class UsedBrushes {
  private readonly groups = new Map<string, BrushHint>()
  private partial = false
  record(used: Used) {
    if (used.tool !== 'brush' && used.tool !== 'eraser') return
    const item = project(used)
    if (!item) { this.partial = true; return }
    this.partial ||= item.partial
    const key = JSON.stringify(item.hint)
    if (this.groups.has(key)) return
    this.groups.set(key, item.hint)
  }
  receipt() {
    // Sample across the whole drawing so the final detail pen is still
    // accessible when the first passes used many distinct shades.
    const all = [...this.groups.values()]
    const hints = all.length <= 16 ? all : Array.from({ length: 16 }, (_, i) => all[Math.round((all.length - 1) * i / 15)])
    return { ...(hints.length && { brush_hints: hints }),
      ...((this.partial || all.length > hints.length) && { brush_partial: true }) }
  }
}
