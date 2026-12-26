import type { Plan, Shot } from './data.ts'

// A scene and its views always travel together. An upload only has a final view.
export function edition(s: Shot) {
  return {
    scene: s.scene,
    marker: s.marker,
    adopted: s.adopted,
    still: s.still || '',
    clay: s.clay || '',
    lit: s.lit || '',
    facts: s.facts,
  }
}
export const sameEdition = (a: Shot, b: Shot) => equal(edition(a), edition(b))
export function editionName(s: Shot) {
  return (
    [
      s.scene ? (s.adopted ? '场景 v' + s.adopted : '跟随场景') : '',
      s.clay ? '结构图' : '',
      s.lit ? '试灯图' : '',
      s.still ? '采用图' : '',
    ]
      .filter(Boolean)
      .join(' · ') || '待构图'
  )
}
export function replaceEdition(p: Plan, prior: Shot, source: Shot): Plan {
  const now = p.shots.find((x) => x.id === prior.id)
  if (!now || now.protected || !sameEdition(prior, now))
    throw Error('目标镜已移除、锁定或换版，请核对后重新选择')
  return { ...p, shots: p.shots.map((s) => (s === now ? { ...s, ...edition(source) } : s)) }
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => equal(left[k], right[k]))
}
function mergeFields<T extends object>(base: T, next: T, remote: T, label: string): T {
  const out = { ...remote }
  for (const key of Object.keys(next) as Array<keyof T>) {
    if (equal(next[key], base[key])) continue
    if (!equal(remote[key], base[key]) && !equal(remote[key], next[key]))
      throw Error(label + '也在另一处修改过，请核对后重试')
    out[key] = next[key]
  }
  return out
}

// Diff against the revision displayed when the editor action began. Never
// combine the latest optimistic lock with an older whole-document body.
// Simultaneous structural edits require review; unrelated fields merge by ID.
export function mergePlan(base: Plan, next: Plan, remote: Plan): Plan {
  if (base === remote) return next
  if (equal(next, remote)) return remote
  const { shots: from, ...initial } = base,
    { shots: to, ...target } = next,
    { shots: latest, ...current } = remote
  const fields = mergeFields(initial, target, current, '策划')
  const ids = (a: Shot[]) => a.map((s) => s.id)
  const reorders = !equal(ids(from), ids(to))
  if (reorders && !equal(ids(from), ids(latest))) throw Error('两端都改动了镜头顺序，请重新核对')
  const original = new Map(from.map((s) => [s.id, s])),
    pending = new Map(to.map((s) => [s.id, s]))
  const live = new Map(latest.map((s) => [s.id, s]))
  const conflict = (s: Shot) => {
    throw Error('「' + s.name + '」已换版、删除或锁定，原稿已保留，请核对后重试')
  }
  for (const old of from) {
    const delta = pending.get(old.id),
      now = live.get(old.id)
    if (equal(old, delta)) continue
    if (
      !now ||
      (!delta && !equal(old, now)) ||
      (delta && !sameEdition(old, delta) && !sameEdition(old, now)) ||
      now.protected !== old.protected
    )
      conflict(old)
  }
  const shots = (reorders ? to : latest).map((s) => {
    const a = original.get(s.id),
      b = pending.get(s.id),
      c = live.get(s.id)
    if (!a || !b || !c) return s
    return mergeFields(a, b, c, '「' + s.name + '」')
  })
  return { ...fields, shots }
}

export type PreviewPatch = { base: Shot; patch: Partial<Shot> }
export function applyPreviews(plan: Plan, updates: PreviewPatch[]) {
  return updates.reduce((p, { base, patch }) => replaceEdition(p, base, { ...base, ...patch }), plan)
}
