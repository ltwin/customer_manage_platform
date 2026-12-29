import {
  compositionLabel,
  validFocal,
  framings,
  viewpoints,
  tilts,
  ratios,
  type Composition,
} from './optics.ts'
import { numberLabel, type Question } from './choices.ts'

export type Outline = {
  story?: string
  action?: string
  mood?: string
  link?: string
  size_hint?: string
  ideas?: string
  tags?: string
}
export type IntentRow = Outline & {
  id: string
  label: string
  method: string
  suggest?: string
  shot: Composition
  terms: string[]
  note: string
}
export type Brief = { mode: 'story' | 'free'; rows: IntentRow[]; adopted: boolean }
const reserved = new Set([...framings, ...viewpoints, ...tilts, ...ratios])
export function terms(text = '') {
  return Array.from(
    new Set(
      text
        .split(/[、，,\n]/)
        .map((s) => s.trim())
        .filter((s) => s && !reserved.has(s) && !/^\d+mm$/i.test(s)),
    ),
  )
}
export function prepare(q: Question): Brief {
  const story = q.mode === 'story'
  // Some older tool records contain the action in the group field.
  const group = q.rows.find((r) => r.story && r.story.length <= 28)?.story || '连续组'
  return {
    mode: q.mode ?? 'free',
    adopted: !story,
    rows: q.rows.map(
      ({ id, label, value, suggest, aspect, focal_mm, viewpoint, framing, tilt, ...context }) => ({
        ...context,
        id,
        label,
        method: value ?? '',
        suggest,
        shot: { aspect, focal_mm, viewpoint, framing, tilt },
        action:
          context.action || (story && context.story && context.story.length > 28 ? context.story : undefined),
        story: story ? (context.story && context.story.length <= 28 ? context.story : group) : context.story,
        terms: terms(context.tags),
        note: '',
      }),
    ),
  }
}
export function newRow(id: string): IntentRow {
  return { id, label: '', method: '', shot: {}, terms: [], note: '' }
}
export function shifted<T>(rows: T[], idx: number, by: number) {
  const result = rows.slice()
  if (idx + by >= 0 && idx + by < rows.length) result.splice(idx + by, 0, ...result.splice(idx, 1))
  return result
}
export function describe(row: IntentRow) {
  return [
    row.story ? '剧情 ' + row.story : '独立',
    /^\d+$/.test(row.label) ? '' : row.label,
    row.action,
    row.mood,
    row.link && '衔接 ' + row.link,
    row.terms.join('、'),
    row.note,
  ]
    .filter(Boolean)
    .map((v) => v?.replace(/[。，]+$/u, ''))
    .join('，')
}
export function receipt(brief: Brief, source: string) {
  if (!brief.adopted || !brief.rows.length || brief.rows.length > 8) throw Error('请先确认脚本与镜数')
  return [
    '开始规划 · 逐镜制作方式',
    ...brief.rows.map((r, i) => {
      if (!r.method || !validFocal(r.shot.focal_mm)) throw Error('请检查第 ' + numberLabel(i) + ' 镜')
      const desc = describe(r)
      if (/[\n\r<>|｜〔〕]|@\[/.test(desc) || Array.from(desc).length > 620)
        throw Error('第 ' + numberLabel(i) + ' 镜请用简短单行说明，勿填括号标记或分隔线')
      return (
        [numberLabel(i), r.method, compositionLabel(r.shot)].filter(Boolean).join(' · ') +
        ' 〔' +
        r.id +
        '〕' +
        desc
      )
    }),
    '选择单 ' + source,
  ].join('\n')
}

export function neighbors(rows: IntentRow[], i: number) {
  return [i - 1, i + 1].filter((n) => rows[i].story && rows[n]?.story === rows[i].story)
}
// Reconstruct the signed-off order even on a different browser. The local
// draft retains the richer per-field editing state on the original device.
export function fromAnswer(q: Question, answer?: import('./choices.ts').ChoiceState): Brief {
  const initial = prepare(q)
  if (!answer?.order?.length) return initial
  const rows = answer.order.map(({ id, text }, i) => {
    const row = initial.rows.find((r) => r.id === id) ?? newRow(id)
    const explicitStory = text.startsWith('剧情 ')
    const story = explicitStory ? text.split('，')[0].slice(3) : ''
    const label = !row.label || /^\d+$/.test(row.label) ? '' : row.label
    const rest = text.split('，').slice(1)
    if (rest[0] === label) rest.shift()
    return {
      ...row,
      label,
      story,
      shot: answer.shots[i],
      method: answer.values[i],
      terms: [],
      action: rest.join('，'),
      mood: '',
      link: '',
      note: '',
    }
  })
  return { rows, mode: rows.every((r) => r.story) ? 'story' : 'free', adopted: true }
}
