export type Finding = {
  source: number
  fact: string
  quote: string
}
type Sources = {
  sources: string[]
  evidence: Finding[]
  unknown: string
}

export function childReport(data: Record<string, unknown>, run: string) {
  if (data.parent_run_id !== run || !data.task_id || !data.report || typeof data.report !== 'object') return
  if (data.agent === 'set-reviewer' && data.stages === 2) {
    const report = data.report as {
      sources: string[]
      observations: string[]
      items: { evidence: string; action: string; status: string }[]
      brief: string
    }
    if (
      Array.isArray(report.sources) &&
      report.sources.length === report.items?.length &&
      report.observations?.length === report.items.length
    )
      return { kind: 'group' as const, report }
  }
  if (data.agent === 'visual-reviewer' && data.stages === 2) {
    const row = data.report as Record<string, unknown>
    if (
      typeof row.study !== 'string' ||
      !Array.isArray(row.items) ||
      !Array.isArray(row.observations) ||
      row.items.length !== row.observations.length
    )
      return
    return { kind: 'visual' as const, report: row }
  }
  if ((data.agent === 'researcher' || data.agent === 'general') && data.stages === 1) {
    const report = data.report as Sources
    if (
      !Array.isArray(report.sources) ||
      !Array.isArray(report.evidence) ||
      typeof report.unknown !== 'string'
    )
      return
    return { kind: 'sources' as const, report }
  }
}
