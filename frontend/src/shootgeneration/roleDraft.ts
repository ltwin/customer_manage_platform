import { currentAccount } from '../creative-canvas/editor/api.ts'
import type { Research } from '../shootroom/study.ts'
import type { Character } from '../creative-canvas/assets/character.ts'

// The native node owns the prompt and parameters. Keep only the editor's
// three corrected fields with the proposal in this tab until acceptance.
function slot(canvas: string, r: Research) {
  const account = currentAccount()
  return account && r.turn
    ? ['shoot16-correction', account, canvas, r.turn, r.originalCard ?? ''].join('/')
    : undefined
}
export function saveCorrection(canvas: string, r: Research, card: Character) {
  const key = slot(canvas, r)
  if (!key) return
  try {
    sessionStorage.setItem(
      key,
      JSON.stringify({ name: card.name, variant: card.variant ?? '', appearance: card.appearance }),
    )
  } catch {
    /* The draft remains editable in memory. */
  }
}
export function corrected(canvas: string, r: Research): Research {
  const key = slot(canvas, r)
  if (!key) return r
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (
      !v ||
      typeof v !== 'object' ||
      !('name' in v) ||
      typeof v.name !== 'string' ||
      !v.name.trim() ||
      !('variant' in v) ||
      typeof v.variant !== 'string' ||
      !('appearance' in v) ||
      typeof v.appearance !== 'string' ||
      !v.appearance.trim()
    )
      return r
    return { ...r, name: v.name, variant: v.variant, appearance: v.appearance }
  } catch {
    return r
  }
}
