import { useEffect, useState } from 'react'
import type { AgentBlock } from '../creative-canvas/editor/agentBlocks.ts'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { titleOf } from '../shootexpo/data.ts'
import { roomRecord } from '../shootroom/records.ts'
import { completed, result } from '../shootroom/takes.ts'
import { childReport } from './childReport.ts'

export function SourceNotes({ blocks, canvas }: ResultProps) {
  return completed(blocks, ['delegate_task']).map((b) => <SourceNote key={b.id} block={b} canvas={canvas} />)
}

function SourceNote({ block, canvas }: { block: AgentBlock; canvas: ResultProps['canvas'] }) {
  const [data, set] = useState<ReturnType<typeof childReport>>()
  const [attempt, retry] = useState(0)
  const [error, fail] = useState(false)
  useEffect(() => {
    let live = true
    fail(false)
    void roomRecord(block)
      .then((d) => {
        if (live) set(childReport(result(d), block.run_id))
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [block, attempt])
  if (error)
    return (
      <button className="sd-resume" onClick={() => retry((n) => n + 1)}>
        重新读取委托结果
      </button>
    )
  if (data?.kind === 'group')
    return (
      <details className="sd-review sd-source" aria-label="本版组图审片">
        <summary>独立审片 · 当时选择的 {data.report.sources.length} 张</summary>
        {data.report.items.map((item, i) => (
          <section key={i}>
            <strong>
              {i + 1} · {item.status === 'keep' ? '保留' : item.status === 'revise' ? '建议调整' : '待核对'}
            </strong>
            <p>{data.report.observations[i]}</p>
            <p>{item.evidence}</p>
            <b>{item.action}</b>
          </section>
        ))}
      </details>
    )
  if (data?.kind !== 'sources') return null
  const { sources, evidence, unknown } = data.report
  const names = sources.map((id) => {
    const node = canvas.nodes.find((n) => n.data.content_revision_id === id)
    return node ? titleOf(node) : '原版本已不在画布'
  })
  return (
    <details className="sd-review sd-source">
      <summary>画布资料核对 · {evidence.length} 条依据</summary>
      {evidence.map((row, i) => (
        <section key={i}>
          <strong>{row.fact}</strong>
          <p>「{row.quote}」</p>
          <small>取自 {names[row.source - 1]}</small>
        </section>
      ))}
      {unknown !== '无' && <section>待核实　{unknown}</section>}
    </details>
  )
}
