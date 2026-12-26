export type Review = {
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
  return { output, picture, execution, verdict, note }
}
