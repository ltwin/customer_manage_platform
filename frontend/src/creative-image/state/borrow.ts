import { isBrushHint, type BrushHint } from '../../creative-canvas/editor/brushHints.ts'
import { defaultBrush, handTip } from './brush.ts'

export function borrowTip(hint: BrushHint) {
  if (!isBrushHint(hint)) throw new Error('此版本无法取用这支笔')
  const tool = hint.tool === 'erase' ? 'eraser' : 'brush'
  const { settings, dynamics } = structuredClone(hint)
  return { tool, tip: { ...defaultBrush(tool), ...settings, dynamics }, color: hint.color } as const
}

// The artist can attach or save these controls without exposing the live tool.
// Programs, their sampled points and their colors never pass through here.
export function currentBrush(tool: string, tip: ReturnType<typeof defaultBrush>, color: string) {
  if (tool !== 'brush' && tool !== 'eraser') return
  const s = handTip(tip, true)
  const { preset, hardness, pressureSize, pressureOpacity, smoothing, spacing, dynamics: d } = s
  if ((preset.id !== 'round-soft' && preset.id !== 'round-hard') || (preset.version !== 1 && preset.version !== 2)) return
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
  if (tool === 'brush' && color) hint.color = color.toUpperCase()
  if (isBrushHint(hint)) return hint
}
