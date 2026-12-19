import { useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Eye, Scan, Sparkles } from 'lucide-react'
import type { CompositionTools } from '../useComposition.ts'
import { inspectSubjects, subjectScope, type SubjectReport } from './requests.ts'
import { describeTool, runTools } from './tools.ts'
import { localPlan, type DraftOptions } from './estimate.ts'
import type { Plan } from './contract.ts'

export function SubjectAssistant({ c, ids }: { c: CompositionTools; ids: string[] }) {
  const jobs = c.jobs!
  const reply = jobs.agent
  const [prompt, setPrompt] = useState(
    reply?.prompt ?? '按每个主体的轮廓拟合投影体积，估计厚度并调整突出的局部。保留已有灯光和投影开关。',
  )
  const [ready, prepare] = useState<SubjectReport>()
  const [local, setLocal] = useState<Plan>()
  const [options, setOptions] = useState<DraftOptions>({
    volume: ids.some((id) => c.doc.entries[id].flags.cast),
    relight: ids.some((id) => c.doc.entries[id].image?.aligned),
  })
  const [skipped, setSkipped] = useState<number[]>([])
  const [error, warn] = useState('')
  const report = reply?.report ?? ready
  const plan = reply?.plan ?? local
  const sending = !!reply && !reply.plan && !reply.error
  const locked = ids.some(c.locked)
  const { scope } = subjectScope(c.scene!, c.doc, ids)
  const aliases = [...scope.subjects, ...scope.lights, ...(scope.receivers ?? [])]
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
      throw Error('主体或灯光已改变，请重新检查发送范围')
    return next
  }
  function clear() {
    jobs.resetAgent()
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
      jobs.resetAgent()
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
        c.setReview({ base: c.doc, document: next.document, label: local ? '本机建议' : '助手方案' })
        return
      }
      if (next.requests.some((id) => jobs.tasks[id])) throw Error('该主体已有法线任务，请先处理候选或取消对应建议')
      for (const id of next.requests) jobs.prepare(id, next.document.entries[id])
      if (next.changed) c.change(next.document, local ? '本机建议 · 主体光影' : '助手建议 · 主体光影')
      c.show()
      const target = next.requests[0]
      const volume = tools.some((t) => t.name === 'fit_volume' || t.name === 'set_shadow')
      clear()
      if (target) {
        c.choose([target])
        c.openSubject('light', [target])
      } else if (ids.length === 1) c.openSubject(volume ? 'volume' : 'light')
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
          <div className="sx-intro">
            <Sparkles />
            <strong>云端视觉助手</strong>
          </div>
          <textarea
            aria-label="主体光影指令"
            rows={4}
            value={prompt}
            maxLength={1600}
            onKeyDown={(e) => e.stopPropagation()}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="sx-prompts">
            <button
              onClick={() => setPrompt('根据主体形状估计厚度和局部前后，调整体积代理并开启投影。保留现有受光。')}
            >
              侧光投影
            </button>
            <button
              onClick={() =>
                setPrompt('保留照片已有阴影，关闭主体对外投影。用已有法线或轮廓法线，选择一盏合适的灯柔和补光。')
              }
            >
              原位补光
            </button>
            <button onClick={() => setPrompt('只分析所选主体的体积与光向，告诉我有哪些风险。不要提出工具操作。')}>
              只分析
            </button>
          </div>
          <details>
            <summary>插入主体、灯光或接影物件编号</summary>
            <div className="sx-targets">
              {aliases.map(({ name, alias }) => (
                <button key={alias} onClick={() => setPrompt((old) => (old + ' ' + alias + ' ').slice(0, 1600))}>
                  <b>{alias}</b>
                  {name}
                </button>
              ))}
            </div>
          </details>
          <button
            className="cx-wide"
            disabled={!prompt.trim() || locked}
            onClick={() => run(() => prepare(current()))}
          >
            <Scan />
            检查发送范围
          </button>
          <p>多选图像可一次分析。只使用勾选的建议，生成法线需另外确认。</p>
        </>
      ) : (
        <>
          <div className="sx-thumbs">
            {report.images.map((src, i) => (
              <div key={i}>
                <img src={src} alt={'发送主体 ' + (i + 1)} />
                <small>
                  {report.scope.subjects[i].alias} · {report.scope.subjects[i].name}
                </small>
              </div>
            ))}
          </div>
          {mismatch && (
            <p className="sx-warning">
              选择或主体版本已变，方案不会覆盖当前编辑。可重新选择原对象，或取消后重新分析。
            </p>
          )}
          {!reply && !local && (
            <>
              <small>{prompt}</small>
              <details>
                <summary>发送参数 · {report.scope.lights.length} 盏灯</summary>
                <pre>{JSON.stringify(report.context, null, 2)}</pre>
              </details>
              <p>
                将以上裁片、参数和指令发至 Krill
                视觉模型。仅按编号关联物件和灯，裁片外画面留在本机。可能计费，金额未知。
              </p>
              <div className="cx-row cx-equal">
                <button onClick={clear}>
                  <ChevronLeft />
                  修改
                </button>
                <button
                  className="sx-commit"
                  disabled={!!mismatch}
                  onClick={() =>
                    run(() => {
                      current()
                      void jobs.analyze(report, prompt)
                    })
                  }
                >
                  确认分析
                  <ChevronRight />
                </button>
              </div>
            </>
          )}
          {sending && (
            <>
              <span className="sx-running" role="status">
                正在分析所选轮廓和灯光…
              </span>
              <small>可继续编辑。停止等待无法撤回已经送出的请求。</small>
              <button onClick={clear}>停止等待</button>
            </>
          )}
          {reply?.error && (
            <>
              <small role="alert">{reply.error}</small>
              <button disabled={!!mismatch || (!options.volume && !options.relight)} onClick={estimate}>
                改用本机估算
              </button>
              <button onClick={clear}>返回修改</button>
            </>
          )}
          {plan && (
            <>
              <strong>{local ? '本机建议 · 未外发' : '云端视觉建议'}</strong>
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
                  <small>本地操作可一起撤销。准备法线不会提交生成。</small>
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
