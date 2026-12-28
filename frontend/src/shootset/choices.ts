import { compositionLabel, parseComposition, type Composition } from './optics.ts'

export type ChoiceState = { order?: { id: string; text: string }[]; values: string[]; shots: Composition[] }
export type Question = {
  mode?: 'free' | 'story'
  kind: string
  title: string
  options: string[]
  rows: (Composition &
    import('./intent.ts').Outline & { id: string; label: string; value?: string; suggest?: string })[]
  examples?: string[]
}
export const numberLabel = (i: number) => String(i + 1).padStart(2, '0')
export function fillGaps(q: Question, answers: string[]) {
  return q.rows.map((row, i) => answers[i] || row.suggest || '')
}
export function choiceMessage(q: Question, source: string, answers: string[], shots: Composition[] = q.rows) {
  if (q.rows.length !== answers.length || answers.some((a) => !q.options.includes(a)))
    throw Error('请完成每一行选择')
  const production = q.kind === 'production'
  return [
    production ? '开始规划 · 逐镜制作方式' : q.title,
    ...q.rows.map((r, i) => {
      if (!production) return r.label + ' · ' + answers[i]
      const label = compositionLabel(shots[i] ?? {})
      if (!parseComposition(label)) throw Error('请检查第 ' + numberLabel(i) + ' 镜的镜头参数')
      return [numberLabel(i), answers[i], label].filter(Boolean).join(' · ')
    }),
    '选择单 ' + source,
  ].join('\n')
}
export const researchLines = {
  xiaohongshu: '视觉调研 · 允许小红书公开搜图与看图，先交我选图',
  pinterest: '视觉调研 · 允许 Pinterest 公开搜图与看图，先交我选图',
  both: '视觉调研 · 允许小红书和 Pinterest 公开搜图与看图，先交我选图',
  manual: '视觉调研 · 只列待搜词，我自己挑图',
  offline: '视觉调研 · 本次离线',
}
export function readChoices(text: string) {
  const lines = text.trim().split('\n')
  const source = lines.pop()?.match(/^选择单 (ccrn_[\w-]+)$/)?.[1]
  if (!source || lines.shift() !== '开始规划 · 逐镜制作方式' || !lines.length || lines.length > 9) return
  if (Object.values(researchLines).includes(lines.at(-1) ?? '')) lines.pop()
  if (!lines.length || lines.length > 8) return
  const state: ChoiceState = { values: [], shots: [] }
  for (const [i, line] of lines.entries()) {
    const intent = line.match(/ 〔([^〔〕]+)〕(.+)$/)
    if (intent) {
      state.order ??= []
      if (state.order.length !== i || state.order.some((x) => x.id === intent[1])) return
      state.order.push({ id: intent[1], text: intent[2] })
    } else if (state.order) return
    const [index, value, ...tokens] = line.split(' 〔', 1)[0].split(' · ')
    const shot = parseComposition(tokens.join(' · '))
    if (index !== numberLabel(i) || !value || !shot) return
    state.values.push(value)
    state.shots.push(shot)
  }
  return { source, ...state }
}
export function saved<T>(key: string, initial: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? initial
  } catch {
    return initial
  }
}
export function keep(key: string, data: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(data))
    return true
  } catch {
    return false
  }
}
