import { intentStudio } from '../shootbinding/version.ts'
import { useId, useState } from 'react'
import { Check, ArrowRight, Image, Undo2, WandSparkles, ChevronDown, Aperture } from 'lucide-react'
import { fillGaps, keep, saved, type Question, type ChoiceState } from './choices.ts'
import { compositionLabel, lensLabel, validFocal, type Composition } from './optics.ts'
import { FrameFields, LensFields } from './LensFields.tsx'
import './set.css'

type Props = {
  question: Question
  storage: string
  submit: (values: string[], shots: Composition[], note?: string) => void
  beforeAction?: React.ReactNode
  manual?: boolean
  locked?: boolean
  action?: string
  images?: string[]
  confirmed?: ChoiceState
  unit?: string
}
export function ChoiceCard({
  question: q,
  storage,
  submit,
  locked,
  images,
  confirmed,
  manual,
  beforeAction,
  action = '确认选择',
  unit = '项',
}: Props) {
  const id = useId()
  const [note, writeNote] = useState(() => saved(storage + '.note', ''))
  const production = q.kind === 'production'
  const settingsLabel = intentStudio ? lensLabel : compositionLabel
  const [state, set] = useState<ChoiceState>(() => {
    if (confirmed?.values.length === q.rows.length) return confirmed
    const draft = saved<string[] | ChoiceState>(storage, [])
    if (
      !Array.isArray(draft) &&
      draft?.values?.length === q.rows.length &&
      draft.shots?.length === q.rows.length
    )
      return draft
    return {
      values:
        Array.isArray(draft) && draft.length === q.rows.length ? draft : q.rows.map((r) => r.value ?? ''),
      shots: q.rows.map(({ focal_mm, aspect, framing, viewpoint, tilt }) => ({
        focal_mm,
        aspect,
        framing,
        viewpoint,
        tilt,
      })),
    }
  })
  const { values, shots } = state
  const [expanded, expand] = useState(-1)
  const [history, stack] = useState<ChoiceState[]>([])
  const [show, toggle] = useState(intentStudio && !production && !!q.examples)
  const [summary, fold] = useState(() => !!confirmed || saved(storage + '.sent', false))
  const [error, fail] = useState('')
  const remaining = values.filter((x) => !x).length
  const invalid = production ? shots.findIndex((s) => !validFocal(s.focal_mm)) : -1
  function update(next: string[], nextShots = shots, undo = false) {
    const draft = { values: next, shots: nextShots }
    stack(undo ? history.slice(0, -1) : [...history.slice(-16), state])
    set(draft)
    fail(keep(storage, draft) ? '' : '未能保存草稿')
  }
  function patch(i: number, shot: Composition) {
    update(
      values,
      shots.map((s, j) => (j === i ? shot : s)),
    )
  }
  const help = q.rows.some((r, i) => !values[i] && r.suggest)
  if (summary || locked)
    return (
      <div className="rs-summary">
        <span>
          {q.title} · {values.map((v) => v || '待选').join(' / ')}
          {production &&
            shots.map(
              (s, i) =>
                compositionLabel(s) && (
                  <small key={q.rows[i].id}>
                    {q.rows[i].label}　{compositionLabel(s)}
                  </small>
                ),
            )}
        </span>
        {!locked && (
          <button type="button" onClick={() => fold(false)}>
            修改
          </button>
        )}
      </div>
    )
  return (
    <section className="rs-question" aria-label={q.title}>
      <header>
        <strong>{q.title}</strong>
        {(images || q.examples) && (
          <button type="button" onClick={() => toggle(!show)} aria-expanded={show}>
            <Image size={13} />
            {show ? '收起' : '看示例'}
          </button>
        )}
        {q.rows.length > 1 && (
          <select
            aria-label="统一设置"
            value=""
            onChange={(e) => {
              if (e.target.value) update(values.map(() => e.target.value))
            }}
          >
            <option value="" disabled>
              统一设置
            </option>
            {q.options.map((v) => (
              <option key={v} value={v}>
                全部{v}
              </option>
            ))}
          </select>
        )}
      </header>
      {show && (
        <div className="rs-examples">
          {q.options.map((v, i) => (
            <figure key={v}>
              {images?.[i] && <img src={images[i]} alt="" />}
              <figcaption>
                <b>{v}</b>
                {q.examples?.[i]}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {q.rows.map((row, i) => (
        <div key={row.id} className={production ? 'rs-shot-choice' : undefined}>
          <div className="rs-row">
            <b>{row.label}</b>
            <div role="radiogroup" aria-label={row.label}>
              {q.options.map((v) => (
                <label key={v}>
                  <input
                    type="radio"
                    name={id + '-' + i}
                    checked={values[i] === v}
                    value={v}
                    onChange={() => update(values.map((x, k) => (k === i ? v : x)))}
                  />
                  <span>
                    {values[i] === v && <Check size={12} />}
                    {v}
                  </span>
                </label>
              ))}
            </div>
          </div>
          {production && (
            <div className="rs-shot-spec">
              {intentStudio && (
                <FrameFields
                  shot={shots[i]}
                  change={(delta) => patch(i, { ...shots[i], ...delta })}
                  auto={manual ? '待定' : '交给助手'}
                />
              )}
              <button
                type="button"
                aria-expanded={expanded === i}
                aria-label={row.label + ' 镜头与构图'}
                aria-controls={id + '-shot-' + i}
                onClick={() => expand(expanded === i ? -1 : i)}
              >
                <Aperture size={14} />
                <span>{settingsLabel(shots[i]) || '镜头与构图'}</span>
                {!settingsLabel(shots[i]) && <small>{manual ? '可选' : '交给 Agent'}</small>}
                <ChevronDown size={14} />
              </button>
              <div hidden={expanded !== i} id={id + '-shot-' + i}>
                <LensFields
                  lensOnly={intentStudio}
                  shot={shots[i]}
                  change={(p) => patch(i, { ...shots[i], ...p })}
                  auto={manual ? '待定' : '自动'}
                />
                <div className="rs-bar">
                  <small>{manual ? '各项均可留空' : '未指定的由 Agent 设计'}</small>
                  <button
                    type="button"
                    className="rs-end"
                    disabled={!settingsLabel(shots[i])}
                    onClick={() =>
                      patch(i, intentStudio ? { framing: shots[i].framing, aspect: shots[i].aspect } : {})
                    }
                  >
                    {intentStudio ? '清空镜头' : '清空本镜参数'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ))}
      {intentStudio && !production && (
        <input
          className="rs-extra"
          aria-label="补充说明"
          placeholder="补充道具、条件或自定义要求（可选）"
          value={note}
          maxLength={180}
          onChange={(e) => {
            writeNote(e.target.value)
            keep(storage + '.note', e.target.value)
          }}
        />
      )}
      {beforeAction}
      <footer>
        {help ? (
          <button type="button" onClick={() => update(fillGaps(q, values))}>
            <WandSparkles size={14} />
            {remaining === values.length ? '帮我搭配' : '帮我补齐'}
          </button>
        ) : (
          <small>
            {remaining ? '还差 ' + remaining + ' ' + unit : values.length + ' ' + unit + '已选好'}
          </small>
        )}
        {!!history.length && (
          <button
            type="button"
            aria-label="撤销选择"
            title="撤销"
            onClick={() => update(history.at(-1)!.values, history.at(-1)!.shots, true)}
          >
            <Undo2 size={14} />
          </button>
        )}
        <button
          type="button"
          disabled={!!remaining || invalid >= 0}
          className="rs-primary"
          onClick={() => {
            try {
              submit(values, shots, note.trim())
              keep(storage + '.sent', true)
              fold(true)
            } catch (e) {
              fail((e as Error).message)
            }
          }}
        >
          {action}
          <ArrowRight size={15} />
        </button>
      </footer>
      {invalid >= 0 && expanded !== invalid && (
        <small role="alert">请检查第 {q.rows[invalid].label} 镜焦距，填写 8–800 mm 的整数或留空。</small>
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  )
}
