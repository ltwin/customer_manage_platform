import type { Gear } from '../shootpose/props.ts'
import { validFocal } from './optics.ts'
import type { DirectionBrief, ShotDirection } from '../shootstudio/direction.ts'
export const methods = ['实拍', 'CG 半合成', 'CG 全合成']
export type Picture = {
  source: string
  label: string
  origin: string
  revision: number
  width?: number
  height?: number
  note?: string
}
export type Row = ShotDirection & {
  id: string
  method: string
  revision: number
  pictures: Picture[]
  handProp?: Pick<Gear, 'kind' | 'side' | 'size'>
  chosen?: string
  recommended?: string
  borrow?: string
  stale?: boolean
  reviewPrompt?: boolean
}
export type Job = {
  id: string
  revision: number
  node: string
  execution?: string
  resume?: boolean
  submitted?: boolean
  operation?: string
  modelKey?: string
  // A replacement may exist before it gets its own execution receipt.
  replacementNode?: string
  quote?: import('../shootgeneration/parameters.ts').Quote
  parameters?: Record<string, unknown>
  outcome?: 'ready' | 'failed' | 'partial' | 'cancelled' | 'unknown'
  error?: string
  done?: boolean
  label: string
  aspect: string
  quantity: number
  model: string
  estimate: number | null
  prompt: string
}
export type SetDraft = {
  subject: string
  rows: Row[]
  stage: 'plan' | 'pick'
  jobs?: Job[]
  replay?: boolean
  scene?: { doc: string; markers: Record<string, string> }
  filedOrder?: string[]
  plan?: string
  filed?: Record<string, { id: string; ref: string; source: string; revision: number; borrow?: string }>
  removed?: Row[]
}
export function fromProposal(d: DirectionBrief): SetDraft {
  return {
    subject: d.subject,
    stage: 'plan',
    rows: d.shots.map((s) => ({
      ...s,
      id: s.id || crypto.randomUUID(),
      method: s.method ?? '',
      pictures: [],
      revision: 1,
    })),
  }
}
export function changeRow(
  g: SetDraft,
  id: string,
  patch: Partial<ShotDirection>,
  storyboard = false,
): SetDraft {
  return {
    ...g,
    rows: g.rows.map((r) => {
      if (r.id !== id) return r
      const next = { ...r, ...patch }
      if (JSON.stringify(next) === JSON.stringify(r)) return r
      // A different view can expose the other side of every subject and prop.
      // Neither part of a previous MJ description is safe to silently reuse.
      const keys = Object.keys(patch)
      const invalidated = storyboard
        ? keys.some((k) => !['title', 'story'].includes(k))
        : keys.some((k) => !['aspect', 'viewpoint', 'focal_mm', 'tilt'].includes(k))
      return {
        ...next,
        revision: r.revision + 1,
        stale: r.stale || r.method !== next.method,
        prompt: invalidated ? undefined : next.prompt,
        ...(invalidated && storyboard ? { projection: undefined, reviewPrompt: true } : {}),
      }
    }),
  }
}
export function reorder(g: SetDraft, i: number, to: number) {
  if (to < 0 || to >= g.rows.length) return g
  const rows = g.rows.slice()
  rows.splice(to, 0, ...rows.splice(i, 1))
  return { ...g, rows }
}
export const chosen = (s: Row) => s.pictures.find((p) => p.source === s.chosen)
export function receive(g: SetDraft, id: string, revision: number, pictures: Picture[], pick = 0) {
  return {
    ...g,
    rows: g.rows.map((r) => {
      if (r.id !== id || r.revision !== revision) return r
      const fresh = pictures.filter(
        (p) => p.revision === revision && !r.pictures.some((item) => item.source === p.source),
      )
      if (!fresh.length) return r
      const recommended = pictures[pick]?.source ?? fresh[0].source
      return {
        ...r,
        pictures: [...r.pictures, ...fresh],
        chosen: r.chosen ?? recommended,
        recommended: r.recommended ?? recommended,
      }
    }),
  }
}
export function replaceRow(g: SetDraft, id: string, patch: Partial<Row>): SetDraft {
  return { ...g, rows: g.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) }
}
export function selection(g: SetDraft) {
  return g.rows.map((r) => [r.id, r.revision, r.chosen ?? '', r.borrow ?? ''])
}
export const ready = (g: SetDraft) =>
  g.rows.length > 0 &&
  g.rows.every(
    (r) =>
      validFocal(r.focal_mm) &&
      methods.includes(r.method) &&
      r.title.trim() &&
      r.beat.trim() &&
      r.framing.trim() &&
      r.aspect &&
      !r.stale,
  )
