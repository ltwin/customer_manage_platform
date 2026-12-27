import { chosen, type SetDraft } from './group.ts'
import { compositionLabel } from './optics.ts'
import { numberLabel } from './choices.ts'
function plain(v: string, n: number) {
  return Array.from(
    v
      .replace(/[|｜<>\r\n]/g, ' ')
      .replaceAll('@[', '')
      .trim(),
  )
    .slice(0, n)
    .join('')
}
export function reviewMessage(g: SetDraft) {
  return [
    '请独立审阅当前组图',
    plain(g.subject, 300),
    ...g.rows.map((r, i) => {
      const pic = chosen(r)
      if (!pic) throw Error('请先选好参考')
      return (
        plain(
          [
            numberLabel(i),
            '修订 ' + r.revision,
            r.title,
            r.method,
            compositionLabel(r),
            r.mood,
            r.beat,
            r.borrow,
          ]
            .filter(Boolean)
            .join(' · '),
          260,
        ) +
        '｜' +
        pic.source
      )
    }),
  ].join('\n')
}
