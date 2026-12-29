import { useId, useState } from 'react'
import { ArrowRight, Check, ChevronRight } from 'lucide-react'
import { answerText, responseFor, type Answer, type Question } from './questions.ts'
import './questions.css'

type Props = {
  questions: Question[]
  disabled?: boolean
  history?: boolean
  initial?: Answer[]
  save?: (draft: Answer[]) => void
  submit: (message: string) => void
}

// This card can only produce a text reply. It never accepts an action, tool
// name, price or a target from the model.
export function QuestionCard({ questions, initial, disabled, history, save, submit }: Props) {
  const name = useId()
  const [answers, set] = useState<Answer[]>(() => questions.map((_, i) => initial?.[i] ?? { text: '' }))
  const [index, go] = useState(0)
  const [expanded, show] = useState(false)
  const [error, fail] = useState('')
  const q = questions[index]
  const answer = answers[index]
  function update(a: Answer) {
    const draft = answers.map((v, i) => (i === index ? a : v))
    set(draft)
    save?.(draft)
    fail('')
  }
  function next() {
    if (disabled) return
    if (index + 1 < questions.length) {
      go(index + 1)
      return
    }
    const missing = questions.findIndex((v, i) => !responseFor(v, answers[i]))
    if (missing !== -1) {
      go(missing)
      return
    }
    try {
      submit(answerText(questions, answers))
      show(false)
    } catch (e) {
      fail(e instanceof Error ? e.message : '请重试')
    }
  }
  if (history && !expanded)
    return (
      <button type="button" className="cc-question-summary" onClick={() => show(true)}>
        <span>
          {questions[0].question}
          {questions.length > 1 ? ' 等 ' + questions.length + ' 个问题' : ''}
        </span>
        查看选项
        <ChevronRight size={14} />
      </button>
    )
  const options = q.options ?? []
  const last = index === questions.length - 1
  return (
    <section className="cc-question" aria-label="回答助手" onKeyDown={(e) => e.stopPropagation()}>
      <header>
        <strong>{q.question}</strong>
        {questions.length > 1 && (
          <span>
            {index + 1} / {questions.length}
          </span>
        )}
        {history && (
          <button type="button" onClick={() => show(false)}>
            收起
          </button>
        )}
      </header>
      <div key={index}>
        {!!options.length && (
          <div role="radiogroup" aria-label={q.question}>
            {options.map((o) => (
              <label key={o.label}>
                <input
                  type="radio"
                  name={name}
                  disabled={disabled}
                  checked={answer.choice === o.label}
                  onChange={() => update({ ...answer, choice: o.label })}
                />
                <span>
                  {o.label}
                  {o.recommended && <em>推荐</em>}
                  {o.description && <small>{o.description}</small>}
                </span>
              </label>
            ))}
          </div>
        )}
        <div className="cc-question-write">
          <input
            type="text"
            aria-label="自己填写"
            value={answer.text}
            disabled={disabled}
            maxLength={240}
            placeholder={
              answer.choice ? '补充说明（可选）' : options.length ? '也可以直接写下你的想法' : '写下你的回答'
            }
            onChange={(e) => update({ ...answer, text: e.target.value })}
          />
          {answer.choice && (
            <button type="button" disabled={disabled} onClick={() => update({ text: answer.text })}>
              取消选择
            </button>
          )}
        </div>
      </div>
      {error && <small role="alert">{error}</small>}
      <footer>
        {index > 0 && (
          <button type="button" onClick={() => go(index - 1)}>
            上一题
          </button>
        )}
        <button
          type="button"
          className="cc-question-next"
          onClick={next}
          disabled={disabled || !responseFor(q, answer)}
        >
          {last ? '发送回答' : '下一题'}
          {last ? <Check size={15} /> : <ArrowRight size={15} />}
        </button>
      </footer>
    </section>
  )
}
