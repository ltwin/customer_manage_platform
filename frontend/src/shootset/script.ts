import { directionMessage } from '../shootstudio/direction.ts'
import type { SetDraft } from './group.ts'

// The audition skill sees only this turn. Number attached revisions once in
// their new order and keep the per-shot mapping beside the approved action.
export function rehearsal(g: SetDraft, review = false) {
  const ids = [...new Set(g.rows.flatMap((r) => r.pick_revisions ?? []))]
  const lines = directionMessage({ subject: g.subject, shots: g.rows }, !review).split('\n')
  g.rows.forEach((r, i) => {
    const nums = r.pick_revisions?.map((id) => ids.indexOf(id) + 1)
    const fields = lines[i + 2].split('｜')
    if (fields.length === 7) fields.push('')
    fields.push(r.method + (nums?.length ? ' · 图 ' + nums.join('、') : ''))
    lines[i + 2] = fields.join('｜')
  })
  return { text: lines.join('\n'), ids }
}
