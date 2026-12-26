import { studioDemo } from '../shootbinding/version.ts'
import { useState } from 'react'
import { factsMatch } from './facts.ts'
import type { Shot } from './data.ts'
import type { TakeView } from './ShotModes.tsx'
export const viewID = (shot: Shot) =>
  [shot.id, shot.scene, shot.marker, shot.adopted, shot.still, shot.clay, shot.lit].join('/')
export const preferredMode = (shot?: Shot): TakeView =>
  shot?.still ? 'still' : shot?.lit || (studioDemo && shot && storedFacts(shot)?.lit) ? 'lit' : 'clay'
export function useShotMode(shot?: Shot) {
  const [choice, set] = useState<{ key: string; value: TakeView }>()
  const identity = shot ? viewID(shot) : ''
  const mode: TakeView = choice?.key === identity ? choice.value : preferredMode(shot)
  return [
    mode,
    (value: TakeView, target?: Shot) => set({ key: target ? viewID(target) : identity, value }),
  ] as const
}
export const storedFacts = (s: Shot) => (factsMatch(s.facts, s) ? s.facts : undefined)
