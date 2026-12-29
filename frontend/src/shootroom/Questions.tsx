import { useContext, useEffect, useState } from 'react'
import { QuestionCard } from '../creative-canvas/editor/QuestionCard.tsx'
import type { Answer, Question } from '../creative-canvas/editor/questions.ts'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { saved, keep } from '../shootset/choices.ts'
import { scopeKey } from '../shootset/scope.ts'
import { RoomContext } from './host.ts'
import { roomRecord } from './records.ts'
import { completed, result } from './takes.ts'

export function Questions(props: ResultProps) {
  const b = completed(props.blocks, ['ask_user']).at(-1)
  return b ? <Prompt key={b.id} {...props} block={b} /> : null
}
function Prompt(p: ResultProps & { block: ResultProps['blocks'][number] }) {
  const [questions, set] = useState<Question[]>()
  const [attempt, retry] = useState(0)
  const [failed, fail] = useState(false)
  const block = p.block
  useEffect(() => {
    let live = true
    void roomRecord(block)
      .then((d) => {
        const list = result(d).questions
        if (!Array.isArray(list) || !list.length) throw Error()
        if (live) {
          set(list)
          fail(false)
        }
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [block, attempt])
  if (failed) return <button onClick={() => retry(attempt + 1)}>重新读取问题</button>
  if (!questions) return null
  return <ReplyQuestions {...p} questions={questions} blockID={block.id} />
}
export function ReplyQuestions(p: ResultProps & { questions: Question[]; blockID: string }) {
  const room = useContext(RoomContext)
  const storage = scopeKey(p) + '.question.' + p.blockID
  return (
    <QuestionCard
      questions={p.questions}
      disabled={p.readOnly || p.running}
      history={!p.latest}
      initial={saved<Answer[]>(storage, [])}
      save={(answers) => keep(storage, answers)}
      submit={(text) => {
        const current = room.current
        if (!current || current.host.canvas.id !== p.canvas.id || !p.conversation)
          throw Error('请回原对话回答。')
        if (current.host.agentState) throw Error('请等助手回复结束再发送。')
        // The skill comes from the initiating message, never from an option.
        const skill = p.request?.find((b) => b.type === 'skill_ref')?.skill?.skill_id
        current.follow(text, skill ?? '', true, undefined, p.conversation)
      }}
    />
  )
}
