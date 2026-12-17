import type { ImageRunDecision, ImageRunPage } from '../api.ts'
import type { ViewportCamera } from '../engine/compositor.ts'

// Never mix pages from two projections, even across an event without a revision.
export async function collectRunPages(first: ImageRunPage, read: (cursor: string) => Promise<ImageRunPage>): Promise<ImageRunPage> {
  const seen = new Set<string>()
  const keys = new Set<string>()
  const entries: ImageRunPage['entries'] = []
  let page = first
  for (;;) {
    if (page.type_key !== 'layered_image' || page.document_id !== first.document_id || page.run_id !== first.run_id ||
      page.plan_id !== first.plan_id || page.event_seq !== first.event_seq || page.current_revision !== first.current_revision)
      throw new Error('本轮改动已更新，请刷新清单')
    for (const item of page.entries) {
      if (keys.has(item.key)) throw new Error('清单条目重复，请刷新')
      keys.add(item.key)
      entries.push(item)
    }
    if (!page.next_cursor) return { ...first, entries, next_cursor: undefined }
    if (seen.has(page.next_cursor) || seen.size > 100) throw new Error('清单分页异常，请刷新')
    seen.add(page.next_cursor)
    page = await read(page.next_cursor)
  }
}

export function runSummary(plan: ImageRunPage) {
  const active = new Set<string>()
  const restoring = new Set(plan.entries.flatMap(e => e.status === 'reverted' && e.revision ? [e.revision] : []))
  let applied = 0, reverted = 0, conflicts = 0, redoConflicts = 0
  for (const e of plan.entries) {
    if (e.status === 'pending') {
      if (e.target.layer_id) active.add(e.target.layer_id)
      continue
    }
    const blocked = e.blocked && e.blocked.reason !== 'later_action'
    if (e.status === 'reverted') {
      reverted++
      // A newer edit that is still applied cannot be cleared by this reapply.
      if (e.blocked && (blocked || !restoring.has(e.blocked.revision))) redoConflicts++
    } else {
      applied++
      if (blocked || e.status === 'conflict') conflicts++
    }
  }
  return { active, applied, reverted, conflicts, redoConflicts }
}

export function decisionFor(plan: ImageRunPage, action: ImageRunDecision['action'], key?: string): ImageRunDecision {
  const keys = action === 'seal' ? [] : plan.entries.filter(e =>
    e.status !== 'pending' && (key === undefined || key === e.key) &&
    (e.status === 'reverted') === (action === 'reapply')).map(e => e.key)
  if (action !== 'seal' && (plan.truncated || plan.next_cursor ||
    (!keys.length && (action !== 'revert' || key || !plan.pending_count)) ||
    (action === 'reapply' && (key ? plan.entries.find(e => e.key === key)?.blocked : runSummary(plan).redoConflicts)) ||
    (!key && action === 'revert' && keys.length && !plan.undo_all))) throw new Error('无法完整应用本次决定，请刷新清单')
  return {
    run_id: plan.run_id, keys, scope: key === undefined ? 'run' : 'entries',
    action, at_revision: plan.current_revision, event_seq: plan.event_seq, plan_id: plan.plan_id,
  }
}

export function zoomComparison(camera: ViewportCamera, x: number, y: number, width: number, height: number, split: boolean, factor: number): ViewportCamera {
  const zoom = Math.max(.001, Math.min(16, camera.zoom * factor))
  const dx = x - width * (split ? x < width / 2 ? .25 : .75 : .5)
  const dy = y - height / 2
  return { zoom, panX: dx - (dx - camera.panX) * zoom / camera.zoom, panY: dy - (dy - camera.panY) * zoom / camera.zoom }
}
