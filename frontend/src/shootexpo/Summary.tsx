import type { Doc, Plan, Board } from '../shootdemo/data.ts'
import { Checklist, Note, Picture } from '../shootdemo/Elements.tsx'
import { Sparkles } from 'lucide-react'

export function Summary({
  doc,
  board,
  update,
  ask,
  handoff,
}: {
  doc: Doc
  board: Board
  update: (patch: Partial<Plan>) => void
  ask: () => void
  handoff?: boolean
}) {
  const plan = doc.plan
  const needs = new Map<string, string[]>()
  for (const [i, s] of plan.shots.entries()) {
    for (const line of s.need
      .split(/[\n；]/)
      .map((v) => v.trim())
      .filter(Boolean)) {
      if (!needs.has(line)) needs.set(line, [])
      needs.get(line)!.push(String(i + 1).padStart(2, '0'))
    }
  }
  return (
    <div className="v8-scroll sp-page">
      <div className="sp-paper">
        <div className="sp-title">
          <div>
            <small>
              {board.category || '拍摄策划'}　/　{plan.shots.length} 镜
            </small>
            <h1>{doc.title}</h1>
          </div>
          <button className="v8-border" onClick={ask}>
            <Sparkles size={15} />
            {handoff ? '请助手整理策划' : '请助手整理清单'}
          </button>
        </div>
        <div className="ex-summary">
          <div>
            {(
              [
                ['story', '创作概要', '这一组想讲什么？'],
                ['character', '角色与造型', '补充角色、造型或关键道具'],
                ['place', '拍摄点位', '确定实际拍摄位置'],
                ['limits', '时间与限制', '记录拍摄时长和现场约束'],
              ] as const
            ).map(([key, label, hint]) => (
              <article key={key}>
                <h3>{label}</h3>
                <Note label={label} value={plan[key]} hint={hint} change={(v) => update({ [key]: v })} />
              </article>
            ))}
            {!!board.refs.length && (
              <article>
                <h3>精选参考</h3>
                {board.refs.map((r) => (
                  <Picture key={r.id} item={r} />
                ))}
              </article>
            )}
          </div>
          <div>
            <Checklist board={board} plan={plan} update={update} />
            {needs.size > 0 && (
              <article>
                <h3>额外素材</h3>
                {Array.from(needs, ([line, ids]) => (
                  <div className="sp-need" key={line}>
                    <small>{ids.join(' · ')}</small>
                    <span>{line}</span>
                  </div>
                ))}
              </article>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
