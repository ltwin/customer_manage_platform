import type { Base, Blend, Lens, Take } from './frame.ts'

// A baseline travels with the version, including when crossing an explicit
// Apply boundary, reloading the draft or opening a saved shot.
export type Look = {
  name: string
  description: string
  assetID?: string
  fromShot?: true
  take: Take
  original: Take
}
export type BoardShot = Look & { id: string }
export type Version = Look & { shots?: BoardShot[]; focusShot?: string }
export type Trial = {
  version: Version
  base: Base
  options: Blend
  noMatch: boolean
  manualLens?: Lens
}
export type EditKey = string | symbol
export type Ledger<T> = {
  past: T[]
  now: T
  future: T[]
  last?: { key: EditKey; time: number }
}
export const start = <T>(now: T): Ledger<T> => ({ past: [], now, future: [] })
const limit = 60

// A symbol identifies one pointer gesture even across a long pause. Only
// repeated discrete inputs such as wheel notches use a time window.
export function record<T>(h: Ledger<T>, next: T, key?: EditKey, time = Date.now()): Ledger<T> {
  if (h.now === next) return h
  const merge =
    key !== undefined && h.last?.key === key && (typeof key === 'symbol' || time - h.last.time < 650)
  return {
    past: merge ? h.past : [...h.past.slice(1 - limit), h.now],
    now: next,
    future: [],
    last: key === undefined ? undefined : { key, time },
  }
}
export function backward<T>(h: Ledger<T>): Ledger<T> {
  return h.past.length ? { past: h.past.slice(0, -1), now: h.past.at(-1)!, future: [h.now, ...h.future] } : h
}
export function forward<T>(h: Ledger<T>): Ledger<T> {
  return h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h
}
export const applicable = (trial: Trial) => !trial.noMatch && trial.options.amount > 0

// Browsing cards never commits them. When a joint/prop edit accepts a
// candidate implicitly, first checkpoint exactly what was on the screen.
// Preserve earlier adjustments on this card and avoid rolling back to a
// discarded preview or an incompatible part.
export function promote(
  h: Ledger<Version>,
  trial: Ledger<Trial>,
  store: (v: Version) => Version = (v) => v,
): Ledger<Version> {
  const versions = [...trial.past, trial.now].filter(applicable).map((step) => store(step.version))
  if (!versions.length) return h
  const now = versions.pop()!
  return { past: [...h.past, h.now, ...versions].slice(-limit), now, future: [] }
}
export function sameLens(a: Lens, b: Lens) {
  return (
    a === b ||
    (a.yaw === b.yaw &&
      a.elevation === b.elevation &&
      a.roll === b.roll &&
      a.mm === b.mm &&
      a.aspect === b.aspect &&
      a.distance === b.distance &&
      a.target.every((v, i) => v === b.target[i]) &&
      a.sensor?.[0] === b.sensor?.[0] &&
      a.sensor?.[1] === b.sensor?.[1])
  )
}
const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
export function sameTake(a: Take, b: Take) {
  return (
    a === b ||
    (a.body === b.body &&
      sameLens(a.lens, b.lens) &&
      equal(a.light, b.light) &&
      equal(a.gear, b.gear) &&
      equal(a.seat, b.seat) &&
      equal(a.pose, b.pose))
  )
}
