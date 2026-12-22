import type { RevisionItem } from '../api.ts'
import { layerIDOfUnit } from './apply.ts'

export type ImageHistoryGroup = {
  revisions: string[]
  latest: string
  actor: RevisionItem['actor_kind']
  runID: string | null
  from: string
  to: string
  layerCount: number
  label: string
}

const SAME_WINDOW_MS = 2 * 60 * 1000
const ACTOR_NAME: Record<string, string> = {
  photographer: '你',
  agent: '助手',
  system: '系统',
}

const isWhole = (item: RevisionItem) =>
  item.restored_from !== null || item.changed_units.includes('*')

const isMaterials = (item: RevisionItem) =>
  item.changed_units.length === 1 && item.changed_units[0] === 'cg:materials'

function joinsGroup(group: ImageHistoryGroup, prev: RevisionItem, item: RevisionItem): boolean {
  if (isWhole(prev) || isWhole(item) || isMaterials(prev) !== isMaterials(item)) return false
  if (prev.actor_kind !== item.actor_kind) return false
  if (item.actor_kind === 'photographer') {
    return Date.parse(prev.created_at) - Date.parse(item.created_at) <= SAME_WINDOW_MS
  }
  if (item.actor_kind === 'agent') {
    return Boolean(item.run_id && item.run_id === group.runID)
  }
  return false
}

function countLayers(items: readonly RevisionItem[]): number {
  const ids = new Set<string>()
  for (const item of items) {
    for (const u of [...item.changed_units, ...item.removed_units]) {
      const id = layerIDOfUnit(u)
      if (id) ids.add(id)
    }
  }
  return ids.size
}

function groupLabel(items: readonly RevisionItem[], actor: string): string {
  const only = items.length === 1 ? items[0] : null
  if (items.every(isMaterials)) return only?.restored_from != null
    ? '恢复了工程素材' : `${ACTOR_NAME[actor] ?? actor}更新了工程素材`
  if (only?.restored_from == null && only?.changed_units.includes('*')) return '新建图像文档'
  if (only?.restored_from != null) {
    return only.changed_units.includes('*')
      ? `恢复到第 ${only.restored_from} 版`
      : `恢复了 ${only.changed_units.length + only.removed_units.length} 处`
  }
  return `${ACTOR_NAME[actor] ?? actor}的修改`
}

export function groupImageRevisions(items: readonly RevisionItem[]): ImageHistoryGroup[] {
  const groups: { group: ImageHistoryGroup; items: RevisionItem[] }[] = []
  for (const item of items) {
    const last = groups.at(-1)
    if (last && joinsGroup(last.group, last.items.at(-1)!, item)) {
      last.items.push(item)
      last.group.revisions.push(item.revision)
      last.group.from = item.created_at
      continue
    }
    groups.push({
      items: [item],
      group: {
        revisions: [item.revision],
        latest: item.revision,
        actor: item.actor_kind,
        runID: item.run_id,
        from: item.created_at,
        to: item.created_at,
        layerCount: 0,
        label: '',
      },
    })
  }
  return groups.map(({ group, items: list }) => ({
    ...group,
    layerCount: countLayers(list),
    label: groupLabel(list, group.actor),
  }))
}
