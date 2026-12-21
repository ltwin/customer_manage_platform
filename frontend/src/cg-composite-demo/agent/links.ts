import { blockedReason, linkSummary, eligible, type SyncScope } from '../composition/passGraph.ts'
import type { PreviousPass } from '../composition/delivery.ts'
import type { EditorHost } from './host.ts'
import { keys, bool, type Args } from './args.ts'

// Both editors expose the same status and layer aliases. Changes are input
// differences, not evidence that an occluded pass changed the visible image.
export function describeLinks(host: EditorHost, rows: PreviousPass[]) {
  const summary = linkSummary(rows)
  return {
    sceneUpdates: summary,
    sceneLinks: rows.map((row) => {
      const blocked = blockedReason(row) ?? (summary.needRebuild ? '请重新分层' : undefined)
      const source = row.objectId ? host.id('o', row.objectId) : undefined
      return {
        layer: host.id('i', row.id),
        name: row.name.slice(0, 60),
        mode: row.mode,
        source,
        subject: source,
        channel: row.channelId ? host.id(row.grouped ? 'g' : 'o', row.channelId) : undefined,
        changes: row.pending ?? [],
        visible: !row.hidden && !row.autoHidden,
        hiddenBy: row.hidden ?? (row.autoHidden ? 'empty' : undefined),
        empty: row.receipt?.vacant,
        blocked,
        protected: row.locked ? 'locked' : blocked,
        update: !row.pending?.length
          ? 'current'
          : blocked
            ? 'blocked'
            : eligible(row, 'visible')
              ? 'default'
              : eligible(row, 'all')
                ? 'include_hidden'
                : 'single',
      }
    }),
  }
}

export function linkedScope(host: EditorHost, rows: PreviousPass[], a: Args): SyncScope {
  keys(a, 'passes', 'include_hidden', 'target')
  if (!rows.length) throw Error('没有动态关联的输出。需要新图层时请先明确回传范围。')
  if (a.target !== undefined) {
    if (a.include_hidden !== undefined) throw Error('单层更新不能同时指定批量范围')
    const row = rows.find((p) => host.id('i', p.id) === a.target)
    if (!row) throw Error('请选择 sceneLinks 中的关联图层')
    return { layer: row.id }
  }
  return a.include_hidden !== undefined && bool(a, 'include_hidden') ? 'all' : 'visible'
}
