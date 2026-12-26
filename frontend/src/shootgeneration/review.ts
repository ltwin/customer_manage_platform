export const checkNames = {
  identity: '角色身份',
  views: '视角与比例',
  costume: '服装与左右',
  style: '目标画风',
  inference: '推演范围',
}
type Finding = { key: keyof typeof checkNames; result: Review['verdict']; evidence: string }
export type Review = {
  checks?: Finding[]
  output: string
  picture: string
  execution: string
  verdict: 'pass' | 'revise' | 'unsure'
  note: string
}
export function parseCheck(v: Record<string, unknown>): Review | undefined {
  const { output, picture, execution, verdict, note } = v
  if (
    typeof output !== 'string' ||
    !output.startsWith('cwnode_') ||
    typeof picture !== 'string' ||
    !picture.startsWith('ccrv_') ||
    typeof execution !== 'string' ||
    !execution.startsWith('cwexec_') ||
    typeof note !== 'string' ||
    !note.trim() ||
    (verdict !== 'pass' && verdict !== 'revise' && verdict !== 'unsure')
  )
    return
  const review: Review = { output, picture, execution, verdict, note }
  if (Array.isArray(v.checks)) {
    const checks = v.checks.filter(
      (x: unknown): x is Finding =>
        !!x &&
        typeof x === 'object' &&
        'key' in x &&
        typeof x.key === 'string' &&
        Object.hasOwn(checkNames, x.key) &&
        'evidence' in x &&
        typeof x.evidence === 'string' &&
        'result' in x &&
        (x.result === 'pass' || x.result === 'revise' || x.result === 'unsure'),
    )
    if (checks.length !== 5 || new Set(checks.map((c) => c.key)).size !== 5) return
    review.checks = checks
    if (checks.some((c) => c.result === 'revise')) review.verdict = 'revise'
    else if (verdict === 'pass' && checks.some((c) => c.result === 'unsure')) review.verdict = 'unsure'
  }
  return review
}
