export type Question = {
  question: string
  options?: { label: string; description?: string; recommended?: boolean }[]
}
export type Answer = { choice?: string; text: string }

export function responseFor(q: Question, a: Answer) {
  const value = q.options?.find((o) => o.label === a.choice)?.label
  return [value, a.text.trim()].filter(Boolean).join('，')
}
export function answerText(questions: Question[], answers: Answer[]) {
  if (!questions.length || answers.length !== questions.length) throw Error('请核对问题数量。')
  const lines = questions.map((q, i) => {
    const response = responseFor(q, answers[i])
    if (!response) throw Error('请选择或填写答案。')
    if (response.includes('@[') || /[\r\n]/.test(response)) throw Error('请使用单行文字。')
    return q.question + '　' + response
  })
  return ['我的回答', ...lines].join('\n')
}
