// A monitor is allowed to miss intermediate snapshots. The editor is not.
export const modes = [
  { value: 'auto', label: '自动' },
  { value: 'fast', label: '流畅优先' },
  { value: 'quality', label: '画质优先' },
] as const
export type Preference = (typeof modes)[number]['value']
const storageKey = 'photo.monitor.performance'
export function preference(): Preference {
  try {
    return modes.find((m) => m.value === localStorage.getItem(storageKey))?.value ?? 'auto'
  } catch {
    return 'auto'
  }
}
export function remember(mode: Preference) {
  try {
    localStorage.setItem(storageKey, mode)
  } catch {
    /* Private browsing: keep the current session. */
  }
}

export function frameBudget(mode: Preference, ms: number, side: number, dpr: number) {
  // Pick a stable tier at the start of a drag. Reallocating targets in the
  // middle of a move is much more expensive than dropping a preview frame.
  const stress = ms > 45 ? 2 : ms > 22 ? 1 : 0
  const tier = Math.min(3, stress + (mode === 'fast' ? 2 : mode === 'auto' ? 1 : 0))
  const steady = Math.min(
    dpr,
    mode === 'quality' ? 2 : mode === 'fast' ? 1 : 1.5,
    (mode === 'quality' ? 1600 : 1152) / Math.max(1, side),
  )
  return {
    steady,
    active: Math.min(steady, [1, 0.75, 0.5, 0.33][tier], [896, 640, 480, 320][tier] / Math.max(side, 1)),
    interval: [16, 32, 48, 66][tier],
    freezeIndirect: tier === 3,
  }
}
