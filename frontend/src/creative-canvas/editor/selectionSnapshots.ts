import { getAuthSnapshot } from '../../auth/session.ts'
import type { Selection } from '../../creative-image/state/selection.ts'

// Shared only by this page's composer and image job host. Never put pixel data
// in the persisted pending chain or conversation queue.
export const selectionPage = crypto.randomUUID()
type Source = { account: string; canvasID: string; nodeID: string; document: string; revision: string }
type Entry = Source & {
  value: Selection
  epoch: number
  run?: string
  bytes: number
  timer: ReturnType<typeof setTimeout>
}
const entries = new Map<string, Entry>()
const lifetime = 30 * 60_000

export function forgetSelection(key: string) {
  const entry = entries.get(key)
  if (entry) clearTimeout(entry.timer)
  entries.delete(key)
}

export function rememberSelection(source: Source, selection: Selection) {
  let bytes = 0
  for (const tile of selection.tiles.values()) if (typeof tile !== 'number') bytes += tile.byteLength
  let total = bytes
  for (const entry of entries.values()) total += entry.bytes
  for (const [key, old] of entries) {
    if (entries.size < 16 && total <= 192 * 1024 * 1024) break
    total -= old.bytes
    forgetSelection(key)
  }
  const key = selectionPage + ':' + crypto.randomUUID()
  entries.set(key, { ...source, bytes, value: structuredClone(selection), epoch: getAuthSnapshot().sessionEpoch,
    timer: setTimeout(() => forgetSelection(key), lifetime) })
  return key
}

export function readSelectionSnapshot(key: string, source: Source) {
  const entry = entries.get(key)
  if (entry && entry.epoch === getAuthSnapshot().sessionEpoch && entry.account === source.account &&
      entry.canvasID === source.canvasID && entry.document === source.document &&
      entry.nodeID === source.nodeID && entry.revision === source.revision) return entry.value
}

export function trackSelection(context: unknown, run?: string) {
  if (!context || typeof context !== 'object' || !('selection_snapshot' in context)) return
  const key = context.selection_snapshot
  if (typeof key !== 'string') return
  const entry = entries.get(key)
  if (!entry) return
  if (!run) forgetSelection(key)
  else entry.run = run
}

export function releaseRunSelection(run: string) {
  for (const [key, entry] of entries) if (entry.run === run) forgetSelection(key)
}
