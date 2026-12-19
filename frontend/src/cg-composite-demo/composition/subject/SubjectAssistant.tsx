import { useContext, useState } from 'react'
import { Check, Eye } from 'lucide-react'
import { EditorContext } from '../../agent/host.ts'
import type { CompositionTools } from '../useComposition.ts'
import { inspectSubjects, type SubjectReport } from './requests.ts'
import { describeTool, runTools } from './tools.ts'
import { localPlan, type DraftOptions } from './estimate.ts'
import type { Plan } from './contract.ts'

export function SubjectAssistant({ c, ids }: { c: CompositionTools; ids: string[] }) {
  const host = useContext(EditorContext)
  const [ready, prepare] = useState<SubjectReport>()
  const [local, setLocal] = useState<Plan>()
  const [options, setOptions] = useState<DraftOptions>({
    volume: ids.some((id) => c.doc.entries[id].flags.cast),
    relight: ids.some((id) => c.doc.entries[id].image?.aligned),
  })
  const [skipped, setSkipped] = useState<number[]>([])
  const [error, warn] = useState('')
  const report = ready
  const plan = local
  const locked = ids.some(c.locked)
  const mismatch =
    report &&
    (report.scope.subjects.length !== ids.length ||
      report.scope.subjects.some(
        ({ entry, id }, i) => id !== ids[i] || c.doc.entries[id] !== entry || c.locked(id),
      ))
  function run(fn: () => void) {
    warn('')
    try {
      fn()
    } catch (e) {
      warn(e instanceof Error ? e.message : '无法处理请求')
    }
  }
  function current() {
    if (!c.scene || locked) throw Error('请先解锁所选图像')
    const next = inspectSubjects(c.scene, c.doc, ids)
    if (
      mismatch ||
      (report &&
        (JSON.stringify(report.context) !== JSON.stringify(next.context) ||
          report.scope.receivers?.some((r, i) => r.id !== next.scope.receivers?.[i]?.id) ||
          report.scope.lights.some((l, i) => l.id !== next.scope.lights[i]?.id)))
    )
      throw Error('主体或灯光已改变，请重新估算')
    return next
  }
  function clear() {
    prepare(undefined)
    setLocal(undefined)
    setSkipped([])
    c.end()
    warn('')
  }
  function estimate() {
    run(() => {
      const report = current()
      const plan = localPlan(report, options)
      prepare(report)
      setLocal(plan)
      setSkipped([])
    })
  }
  function act(preview: boolean) {
    run(() => {
      if (!report || !plan) return
      if (preview && c.reviewing) {
        c.end()
        return
      }
      current()
      const tools = plan.tools.filter((_, i) => !skipped.includes(i))
      const next = runTools(c.doc, report.scope, tools, c.locked)
      if (preview) {
        if (!next.changed) throw Error('没有可试看的本地改动')
        c.show(
          !tools.some((t) => t.name === 'set_light' || t.name === 'set_normals') &&
            tools.some((t) => t.name === 'fit_volume')
            ? 'guides'
            : 'composite',
        )
        c.setReview({ base: c.doc, document: next.document, label: '本机建议' })
        return
      }
      if (next.changed) c.change(next.document, '本机建议 · 主体光影')
      c.show()
      const volume = tools.some((t) => t.name === 'fit_volume' || t.name === 'set_shadow')
      clear()
      if (ids.length === 1) c.openSubject(volume ? 'volume' : 'light')
      else c.openSubject()
    })
  }
  return (
    <>
      {!report ? (
        <>
          <div className="sx-job">
            <strong>本机估算</strong>
            <div className="cx-row sx-title">
              <label className="cx-check">
                <input
                  type="checkbox"
                  checked={options.volume}
                  onChange={() => setOptions({ ...options, volume: !options.volume })}
                />
                投影体积
              </label>
              <label className="cx-check">
                <input
                  type="checkbox"
                  checked={options.relight}
                  onChange={() => setOptions({ ...options, relight: !options.relight })}
                />
                试补光
              </label>
            </div>
            <button
              className="cx-primary"
              disabled={locked || (!options.volume && !options.relight)}
              onClick={estimate}
            >
              查看本机建议
            </button>
          </div>
          <p>按蒙版估计厚度和现有灯的方向。想分析画面或连续改稿，可将当前主体交给创作助手。</p>
          <button
            className="cx-wide"
            onClick={() =>
              host?.open(
                ids.some((id) => c.doc.entries[id]?.subject?.proxyMode === 'mesh')
                  ? '保留已绑定的网格，检查选中主体的贴地、遮挡和光向，先给可选建议。'
                  : '按选中主体分别拟合投影体积并优化光向，保留未选物件。',
              )
            }
          >
            交给创作助手
          </button>
        </>
      ) : (
        <>
          {mismatch && <p className="sx-warning">选中对象已变化，请重新估算。</p>}
          {plan && (
            <>
              <strong>本机建议 · 未外发</strong>

              {plan.note && <p className="sx-note">{plan.note}</p>}
              {plan.tools.length > 0 && (
                <>
                  <strong>建议改动 · {plan.tools.length - skipped.length} 项</strong>
                  {plan.tools.map((t, i) => (
                    <label className="cx-check sx-call" key={i}>
                      <input
                        type="checkbox"
                        checked={!skipped.includes(i)}
                        onChange={() => {
                          c.setReview(undefined)
                          setSkipped((old) => (old.includes(i) ? old.filter((k) => k !== i) : [...old, i]))
                        }}
                      />
                      <span>{describeTool(report.scope, t)}</span>
                    </label>
                  ))}
                  <div className="cx-row cx-equal">
                    <button
                      disabled={!!mismatch || skipped.length === plan.tools.length}
                      onClick={() => act(true)}
                      aria-pressed={!!c.reviewing}
                    >
                      <Eye />
                      {c.reviewing ? '看原版' : '试看方案'}
                    </button>
                    <button
                      className="sx-commit"
                      disabled={!!mismatch || skipped.length === plan.tools.length}
                      onClick={() => act(false)}
                    >
                      <Check />
                      应用所选
                    </button>
                  </div>
                  <small>本地操作可一起撤销。</small>
                </>
              )}
              <button onClick={clear}>{plan.tools.length ? '放弃方案' : '返回'}</button>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}
