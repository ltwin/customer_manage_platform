import { isSharedBrush, type SharedBrush } from './brushHints.ts'

// The same settings can arrive through JSONB or the editor, in different key
// orders. A new variation with the same name must not overwrite the first.
export function brushPresetKey({ name, brush }: SharedBrush) {
  const { tool, settings: s, color, dynamics: d } = brush
  return JSON.stringify([name, tool, s.preset.id, s.preset.version, s.size, s.hardness, s.opacity, s.flow,
    s.spacing, s.smoothing, s.pressureSize, s.pressureOpacity, s.aspect ?? 1, s.angle_deg ?? 0, s.follow ?? false,
    d && [d.start_px ?? 0, d.end_px ?? 0, d.min_width_px ?? 0], color?.toUpperCase()])
}

// Read only on explicit save or when opening the tip panel. Storage can be
// disabled. Report that separately from taking a pen or applying a stroke.
export function brushPresets(account: string, storage: Pick<Storage, 'getItem' | 'setItem'> = window.localStorage) {
  if (!account) throw new Error('请先登录')
  const key = 'cc:brush-presets:v1:' + account
  function list(): SharedBrush[] {
    const raw = storage.getItem(key)
    if (raw === null) return []
    const items: unknown = JSON.parse(raw)
    if (!Array.isArray(items) || !items.every(isSharedBrush)) throw new Error('无法读取本机画笔预设')
    return items
  }
  function save(item: SharedBrush) {
    if (!isSharedBrush(item)) throw new Error('请检查画笔设置')
    const items = list()
    const id = brushPresetKey(item)
    if (items.some(b => brushPresetKey(b) === id)) return false
    storage.setItem(key, JSON.stringify([item, ...items]))
    return true
  }
  function remove(item: SharedBrush) {
    const id = brushPresetKey(item)
    const kept = list().filter(b => brushPresetKey(b) !== id)
    storage.setItem(key, JSON.stringify(kept))
    return kept
  }
  return { list, save, remove }
}
