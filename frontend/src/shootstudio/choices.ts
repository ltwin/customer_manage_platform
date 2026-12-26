import type { Reference } from './research.ts'

export const purposeLabels = {
  character: '角色设定',
  pose: '动作',
  composition: '分镜构图',
  lighting: '光影',
  location: '场地',
} as const
export type Purpose = keyof typeof purposeLabels
export type Selection = {
  selection_id: string
  purpose: Purpose
  items: { run: string; block: string; number: number; use: string }[]
}
export function purposeOf(k: unknown): Purpose | undefined {
  return typeof k === 'string' && Object.hasOwn(purposeLabels, k) ? (k as Purpose) : undefined
}
export function chosenGroups(refs: Reference[], selections: Selection[]) {
  const groups = new Map<Purpose, Reference[]>()
  for (const s of selections) {
    if (!purposeOf(s.purpose) || !Array.isArray(s.items)) continue
    const picks = s.items.flatMap((p) => {
      const candidates = refs.filter(
        (r) =>
          r.run === p.run &&
          r.block === p.block &&
          r.number === p.number &&
          r.available &&
          (!r.purpose || r.purpose === s.purpose),
      )
      const hit = candidates.find((r) => !r.region) ?? candidates[0]
      return hit ? [{ ...hit, purpose: s.purpose, use: p.use, selection: s.selection_id }] : []
    })
    groups.set(s.purpose, picks)
  }
  return groups
}
export function referenceGroups(refs: Reference[], selections: Selection[]) {
  const groups = chosenGroups(refs, selections)
  const purposes = new Set([...groups.keys(), ...refs.map((r) => r.purpose)])
  return Array.from(purposes).flatMap((purpose) => {
    const picks = purpose ? (groups.get(purpose) ?? []) : []
    const pool = refs.filter(
      (r) =>
        r.purpose === purpose &&
        !picks.some((p) => p.id === r.id) &&
        (purpose || ![...groups.values()].some((g) => g.some((p) => p.id === r.id))),
    )
    return picks.length || pool.length ? [{ purpose, picks, items: [...picks, ...pool] }] : []
  })
}
export function referenceHint(ids: string[], selection?: string) {
  if (ids.length)
    return '已确认画布参考修订（按顺序保留） ' + ids.join('、') + '。核对后逐张传 references 和 uses。'
  if (selection && /^ccst_[a-f0-9-]+$/.test(selection))
    return (
      '沿用刚才的角色设定推荐组 selection_id ' +
      selection +
      '，把选中的原图按顺序放到画布，核对后作为三视图输入。'
    )
  return '请你从已调研的同版造型中选好参考，原图放到画布再准备三视图。动作和构图另放，不用纯文字替代参考。'
}
