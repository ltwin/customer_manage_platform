import type { TargetStyle } from './role.ts'
import type { Prompt } from '../creative-canvas/editor/generation.ts'
import { styleNames } from '../creative-canvas/assets/character.ts'

export type Art = Record<TargetStyle, string>
export function artOf(v: Record<string, unknown>): Art | undefined {
  const { art_cel: cel, art_cg: cg, art_realistic: realistic } = v
  if (typeof cel === 'string' && typeof cg === 'string' && typeof realistic === 'string')
    return { cel, cg, realistic }
}
const terms = {
  cel: /赛璐璐|赛露露|cel[ -]?shad|二次元比例|卡通描边|硬边平涂|动漫平涂/i,
  cg: /半写实|半寫實|semi[ -]?real|3d\s*渲染|cg\s*渲染/i,
  realistic: /真人摄影|写实摄影|照片级|真人实拍|photo[ -]?real/i,
}
export function directionIssue(text: string, style: TargetStyle) {
  const [first, ...lines] = text.split('\n')
  const body = lines.join('\n')
  if (first !== '设定图画风：' + styleNames[style] || body.includes('设定图画风') || !body.trim())
    return '请重新应用画风并检查正文。'
  for (const [key, pattern] of Object.entries(terms)) {
    if (key === style) continue
    const word = body.match(pattern)?.[0]
    if (word) return '正文中的「' + word + '」与' + styleNames[style] + '可能冲突，请编辑后再生成。'
  }
  return ''
}
// Only remove an exact previously issued direction, never a photographer's edits.
export function restyle(p: Prompt, style: TargetStyle, art: Art): Prompt {
  const previous = Object.values(art).find((s) => p.text === s || p.text.startsWith(s + '\n'))
  const content = previous
    ? p.text.slice(previous.length).replace(/^\n/, '')
    : p.text.replace(/^设定图画风[：:][^\n]*\n?/, '')
  return { ...p, text: art[style] + '\n' + content }
}

export const views = {
  front: '正面',
  side: '侧面',
  back: '背面',
  partial: '局部可见',
  detail: '细节',
  turnaround: '完整三面',
}
type Match = { revision: string; seen: string; view: keyof typeof views }
export type Inspection = { items: Match[]; gaps: string[]; supplement: string }
export function inspectionOf(v: Record<string, unknown>): Inspection | undefined {
  if (!Array.isArray(v.items) || !v.items.length) return
  const items = v.items.filter(
    (x: unknown): x is Match =>
      !!x &&
      typeof x === 'object' &&
      'revision' in x &&
      typeof x.revision === 'string' &&
      'seen' in x &&
      typeof x.seen === 'string' &&
      'status' in x &&
      x.status === 'match' &&
      'view' in x &&
      typeof x.view === 'string' &&
      Object.hasOwn(views, x.view),
  )
  if (items.length !== v.items.length) return
  return {
    items,
    gaps: Array.isArray(v.gaps) ? v.gaps.filter((s: unknown) => typeof s === 'string') : [],
    supplement: typeof v.supplement === 'string' ? v.supplement : '',
  }
}
export function coverage(report: Inspection | undefined, ids: string[]) {
  if (
    !report ||
    !ids.length ||
    ids.length !== report.items.length ||
    ids.some((id, i) => id !== report.items[i].revision)
  )
    return
  return report
}
